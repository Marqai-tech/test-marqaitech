/**
 * /api/genspark-onboarding/start-record — LIVE WIRING for Start Onboarding.
 *
 * The Start Onboarding wizard (ob-pages1 StartWizard → OB.startOnboarding)
 * previously kept the started onboarding in browser localStorage only, so it
 * vanished for every other user/device as soon as the store re-hydrated from
 * /api/genspark-onboarding/state. This route persists the start:
 *
 *   • Joiner with employeeDbId (preboarding-complete) → Employee row is
 *     linked: reportingManagerId, onboardingStatus, salary/employeeType.
 *   • Manual joiner (direct hire / referral, no Employee row) → Employee row
 *     created here (formal MarqNNN code, dept/designation/manager resolved
 *     by name), status active.
 *   • PreboardingCandidate.buddyEmployeeId set when the joiner has a
 *     preboarding link (drives the Buddy column in the live state).
 *   • One OnboardingTask row per generated plan task
 *     (due = DOJ + offset, ownerRole mapped, assignedBy = HR SPOC).
 *
 * The onboarding then appears in /api/genspark-onboarding/state for everyone.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

/* store category → OnboardingTask.category vocabulary (mirrors catOf in state route) */
const CAT_MAP: Record<string, string> = {
  'Documents': 'hr_docs',
  'BGV': 'bgv',
  'IT & Assets': 'it_setup',
  'Payroll': 'payroll_setup',
  'Policy': 'compliance',
  'Training': 'training',
  'Manager & Buddy': 'buddy_setup',
  'Review': 'follow_up',
  'General': 'general',
};

/* store owner role → OnboardingTask.ownerRole vocabulary (mirrors ownerOf) */
const OWNER_MAP: Record<string, string> = {
  'HR': 'hr',
  'IT': 'it',
  'Reporting Manager': 'manager',
  'Buddy': 'buddy',
  'Payroll': 'payroll',
  'Facilities': 'facilities',
  'New Joiner': 'employee',
};

const D = (s: string) => new Date(s + 'T00:00:00');
const addDays = (s: string, n: number) => { const d = D(s); d.setDate(d.getDate() + n); return d; };

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

interface StartTask { title: string; cat: string; offset: number; owner: string; mandatory?: boolean; approval?: boolean; key?: string }
interface StartBody {
  employeeDbId?: string;
  empCode?: string;
  name?: string;
  email?: string;
  phone?: string;
  dept?: string;
  title?: string;
  type?: string;
  doj?: string;
  workEmail?: string;
  ctc?: number;
  manager?: string;
  buddy?: string;
  hr?: string;
  itOwner?: string;
  company?: string;
  req?: string;
  recruiter?: string;
  payrollOwner?: string;
  tplName?: string;
  duration?: number;
  dayOne?: Record<string, string>;
  itNow?: boolean;
  apps?: string[];
  pendingApproval?: boolean;
  tasks?: StartTask[];
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db, userId, companyId } = scope;

  try {
    const body = (await request.json()) as StartBody;
    if (!body?.name || !body?.doj) return goErr('name and doj are required');

    /* ── 0. Who is saving (their name is assignedBy / the owning HR) ── */
    const meRows = (await db.$queryRawUnsafe(
      `SELECT ("firstName" || ' ' || "lastName") AS name FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
      userId,
    ).catch(() => [])) as Array<{ name?: string }>;
    const hrName = (body.hr || meRows[0]?.name || 'HR Admin').trim();

    /* ── 1. Resolve or create the Employee record ── */
    let emp = null as null | { id: string; employeeId: string };
    if (body.employeeDbId) {
      const rows = await db.$queryRawUnsafe(
        `SELECT "id", "employeeId" FROM "Employee" WHERE "id" = $1 LIMIT 1`,
        body.employeeDbId,
      ).catch(() => []) as Array<{ id: string; employeeId: string }>;
      if (!rows.length) return goErr('Joiner employee record not found', 404);
      emp = rows[0];
    } else {
      // Manual joiner — create the Employee row (formal MarqNNN code).
      const deptRows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Department" WHERE LOWER("name") = LOWER($1) ORDER BY "name" LIMIT 1`,
        String(body.dept || ''),
      ).catch(() => [])) as Array<{ id: string }>;
      const desigRows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Designation" WHERE LOWER("title") = LOWER($1) ORDER BY "title" LIMIT 1`,
        String(body.title || ''),
      ).catch(() => [])) as Array<{ id: string }>;
      if (!deptRows.length) return goErr(`Department "${body.dept}" not found in the Department master`, 422);
      if (!desigRows.length) return goErr(`Designation "${body.title}" not found in the Designation master`, 422);
      const deptId = deptRows[0].id;
      const desigId = desigRows[0].id;

      // Sequential formal employee code (MarqNNN — same scheme as preboarding conversion)
      let empCode = body.empCode || 'Marq001';
      if (!body.empCode) {
        try {
          const existing = (await db.$queryRawUnsafe(
            `SELECT "employeeId" FROM "Employee" WHERE "employeeId" ~ '^Marq[0-9]+$'
              ORDER BY CAST(SUBSTRING("employeeId" FROM 'Marq([0-9]+)') AS INTEGER) DESC LIMIT 1`,
          ).catch(() => [])) as Array<{ employeeId: string }>;
          const m = existing[0]?.employeeId?.match(/^Marq(\d+)$/i);
          if (m) { const next = parseInt(m[1], 10) + 1; empCode = `Marq${next < 1000 ? String(next).padStart(3, '0') : String(next)}`; }
        } catch { /* keep default */ }
      }

      // Reporting manager (by full name) for the new row
      let mgrId: string | null = null;
      if (body.manager) {
        const parts = String(body.manager).trim().split(/\s+/);
        const mgrRows = (await db.$queryRawUnsafe(
          `SELECT "id" FROM "Employee"
            WHERE LOWER("firstName" || ' ' || "lastName") = LOWER($1)
               OR (LOWER("firstName") = LOWER($2) AND LOWER("lastName") = LOWER($3))
            ORDER BY "createdAt" ASC LIMIT 1`,
          String(body.manager).trim().toLowerCase(), parts[0]?.toLowerCase() || '', parts.slice(1).join(' ').toLowerCase() || '',
        ).catch(() => [])) as Array<{ id: string }>;
        mgrId = mgrRows[0]?.id || null;
      }

      // Company: explicit scope → else first active company (list/portal scoping)
      let companyIdFinal: string | null = companyId || null;
      if (!companyIdFinal) {
        const cRows = (await db.$queryRawUnsafe(
          `SELECT "id" FROM "Company" WHERE LOWER(COALESCE("status",'active')) = 'active' ORDER BY "createdAt" ASC LIMIT 1`,
        ).catch(() => [])) as Array<{ id: string }>;
        companyIdFinal = cRows[0]?.id || null;
      }

      const empType = /intern/i.test(String(body.type || '')) ? 'intern' : /contract/i.test(String(body.type || '')) ? 'contract' : 'full_time';
      const newId = `emp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const nameParts = String(body.name).trim().split(/\s+/);
      const firstName = nameParts[0] || body.name;
      const lastName = nameParts.slice(1).join(' ') || nameParts[0];
      // Runtime column safety (onboardingStatus is a schema-sync column)
      await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "onboardingStatus" TEXT`).catch(() => 0);
      await db.$executeRawUnsafe(
        `INSERT INTO "Employee"
           ("id","employeeId","firstName","lastName","email","personalEmail","phone",
            "departmentId","designationId","companyId","reportingManagerId",
            "dateOfJoining","employeeType","salary","status","onboardingStatus",
            "createdAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'active',$15,NOW(),NOW())`,
        newId, empCode, firstName, lastName,
        String(body.workEmail || body.email || '').toLowerCase(),
        String(body.email || '') || null,
        String(body.phone || '') || null,
        deptId, desigId, companyIdFinal, mgrId,
        new Date(String(body.doj)),
        empType, Number(body.ctc) || null,
        body.pendingApproval ? 'pending_approval' : 'in_progress',
      ).catch((e: Error & { message?: string }) => { throw new Error(`Employee create failed: ${e.message}`); });
      emp = { id: newId, employeeId: empCode };
    }

    /* ── 2. Link manager / buddy / status on the joiner ── */
    const mgrByName = async (name: string): Promise<string | null> => {
      if (!name) return null;
      const parts = String(name).trim().split(/\s+/);
      const rows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Employee"
          WHERE LOWER("firstName" || ' ' || "lastName") = LOWER($1)
             OR (LOWER("firstName") = LOWER($2) AND LOWER("lastName") = LOWER($3))
          ORDER BY "createdAt" ASC LIMIT 1`,
        String(name).trim().toLowerCase(), parts[0]?.toLowerCase() || '', parts.slice(1).join(' ').toLowerCase() || '',
      ).catch(() => [])) as Array<{ id: string }>;
      return rows[0]?.id || null;
    };
    const mgrId = await mgrByName(body.manager || '');
    const buddyId = await mgrByName(body.buddy || '');

    const sets: string[] = [`"onboardingStatus" = $1`, `"updatedAt" = NOW()`];
    const vals: unknown[] = [body.pendingApproval ? 'pending_approval' : 'in_progress'];
    let p = 2;
    if (mgrId) { sets.push(`"reportingManagerId" = $${p++}`); vals.push(mgrId); }
    if (Number(body.ctc) > 0) { sets.push(`"salary" = $${p++}`); vals.push(Number(body.ctc)); }
    vals.push(emp!.id);
    await db.$executeRawUnsafe(
      `UPDATE "Employee" SET ${sets.join(', ')} WHERE "id" = $${p}`,
      ...vals,
    ).catch((e: Error & { message?: string }) => console.error('[start-record] employee link failed:', e.message));

    // Buddy → the joiner's preboarding link (state route reads it for the Buddy column)
    if (buddyId) {
      await db.$executeRawUnsafe(
        `UPDATE "PreboardingCandidate" SET "buddyEmployeeId" = $1, "updatedAt" = NOW()
          WHERE "employeeId" = $2`,
        buddyId, emp!.id,
      ).catch(() => 0);
    }

    /* ── 3. Create the plan tasks (due = DOJ + offset) ── */
    const doj = String(body.doj);
    const tasks = Array.isArray(body.tasks) ? body.tasks : [];
    let created = 0;
    for (const t of tasks) {
      if (!t?.title) continue;
      const due = addDays(doj, Number(t.offset) || 0);
      const cat = CAT_MAP[t.cat] || 'general';
      const ownerRole = OWNER_MAP[t.owner] || 'hr';
      const notes = t.cat === 'IT & Assets' && body.itNow && body.apps?.length
        ? `Auto-raised from Start Onboarding — apps: ${body.apps.join(', ')} (IT owner: ${body.itOwner || 'IT Admin'})`
        : (t.approval ? `Approval required: ${t.key === 'r90' ? 'HR Manager' : 'HR'}` : null);
      await db.$queryRawUnsafe(
        `INSERT INTO "OnboardingTask"
           ("id","employeeId","task","category","status","dueDate","assignedBy","notes",
            "priority","ownerRole","preboardingCandidateId","remindersEnabled","createdAt","updatedAt")
         VALUES ($1,$2,$3,$4,'pending',$5,$6,$7,$8,$9,
                 (SELECT "id" FROM "PreboardingCandidate" WHERE "employeeId" = $10 LIMIT 1),
                 true,NOW(),NOW())`,
        `obt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${created}`,
        emp!.id, String(t.title), cat, due, hrName, notes,
        t.mandatory === false ? 'low' : 'medium', ownerRole, emp!.id,
      ).catch((e: Error & { message?: string }) => console.error('[start-record] task insert failed:', e.message));
      created++;
    }

    return Response.json({
      ok: true,
      employeeId: emp!.employeeId,
      employeeDbId: emp!.id,
      onboardingStatus: body.pendingApproval ? 'pending_approval' : 'in_progress',
      tasksCreated: created,
      managerLinked: !!mgrId,
      buddyLinked: !!buddyId,
    }, { headers: GO_CORS });
  } catch (err) {
    const e = err as Error & { message?: string };
    console.error('[genspark-onboarding/start-record]', e);
    return goErr(e.message || 'Failed to persist started onboarding', 500);
  }
}
