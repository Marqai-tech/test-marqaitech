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

/* Resolve an Employee id by full name (used for manager + buddy links). */
async function mgrByName(db: { $queryRawUnsafe: (q: string, ...v: unknown[]) => Promise<unknown> }, name: string): Promise<string | null> {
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
}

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
  tplId?: string;
  tplName?: string;
  duration?: number;
  loc?: string;
  dayOne?: Record<string, string>;
  itNow?: boolean;
  apps?: string[];
  docs?: string[];
  pendingApproval?: boolean;
  tasks?: StartTask[];
}

/* Wizard → DB column sync. The Start Onboarding wizard collects fields the
   Employee table historically had no columns for (template, duration, IT /
   payroll owner, requisition, recruiter, Day-1 instructions, document
   checklist). They are schema-sync columns: created here on demand, read
   back by /api/genspark-onboarding/state so nothing the HR entered is
   lost after a reload or on another device. */
const OB_EMP_COLUMNS: Array<[string, string]> = [
  ['onboardingTplId', 'TEXT'],
  ['onboardingTplName', 'TEXT'],
  ['onboardingDuration', 'INTEGER'],
  ['onboardingItOwner', 'TEXT'],
  ['onboardingPayrollOwner', 'TEXT'],
  ['onboardingReq', 'TEXT'],
  ['onboardingRecruiter', 'TEXT'],
  ['onboardingDayOne', 'TEXT'],
  ['onboardingDocs', 'TEXT'],
  ['onboardingStartedAt', 'TIMESTAMPTZ'],
];
async function ensureObColumns(db: { $executeRawUnsafe: (q: string, ...v: unknown[]) => Promise<unknown> }) {
  for (const [col, typ] of OB_EMP_COLUMNS) {
    await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "${col}" ${typ}`).catch(() => 0);
  }
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db, userId, companyId } = scope;

  try {
    const body = (await request.json()) as StartBody;
    if (!body?.name || !body?.doj) return goErr('name and doj are required');
    await ensureObColumns(db);

    /* ── 0. Who is saving (their name is assignedBy / the owning HR) ── */
    const meRows = (await db.$queryRawUnsafe(
      `SELECT ("firstName" || ' ' || "lastName") AS name FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
      userId,
    ).catch(() => [])) as Array<{ name?: string }>;
    const hrName = (body.hr || meRows[0]?.name || 'HR Admin').trim();

    /* ── 1. Resolve or create the Employee record ── */
    let emp = null as null | { id: string; employeeId: string };
    /* ── Company / Entity wiring: the wizard sends the company NAME the HR
       picked (live from the Company master). Resolve it to the Company row
       so the joiner's entity survives re-hydration instead of silently
       falling back to the first active company. ── */
    let bodyCompanyId: string | null = null;
    if (String(body.company || '').trim()) {
      const cRows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Company" WHERE LOWER("name") = LOWER($1) ORDER BY "createdAt" ASC LIMIT 1`,
        String(body.company).trim(),
      ).catch(() => [])) as Array<{ id: string }>;
      bodyCompanyId = cRows[0]?.id || null;
    }
    if (body.employeeDbId) {
      const rows = await db.$queryRawUnsafe(
        `SELECT "id", "employeeId" FROM "Employee" WHERE "id" = $1 LIMIT 1`,
        body.employeeDbId,
      ).catch(() => []) as Array<{ id: string; employeeId: string }>;
      if (!rows.length) return goErr('Joiner employee record not found', 404);
      emp = rows[0];
    } else {
      // Manual joiner — create the Employee row (formal MarqNNN code).
      // Company first (a new Department row needs its companyId). The HR's
      // wizard choice wins; scope/default fallbacks only fill the gap.
      let companyIdFinal: string | null = bodyCompanyId || companyId || null;
      if (!companyIdFinal) {
        const cRows = (await db.$queryRawUnsafe(
          `SELECT "id" FROM "Company" WHERE LOWER(COALESCE("status",'active')) = 'active' ORDER BY "createdAt" ASC LIMIT 1`,
        ).catch(() => []) as Array<{ id: string }>);
        companyIdFinal = cRows[0]?.id || null;
      }

      // Department / Designation: resolve from the masters, auto-create when
      // the HR typed a value that is not in the master yet (a manual joiner
      // must never be rejected because of a missing master row).
      const deptRows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Department" WHERE LOWER("name") = LOWER($1) ${companyIdFinal ? 'AND "companyId" = $2' : ''} ORDER BY "name" LIMIT 1`,
        ...(companyIdFinal ? [String(body.dept || ''), companyIdFinal] : [String(body.dept || '')]),
      ).catch(() => [])) as Array<{ id: string }>;
      let deptId = deptRows[0]?.id || null;
      if (!deptId) {
        if (!String(body.dept || '').trim()) return goErr('Department is required', 422);
        const newDeptId = `dep-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        if (!companyIdFinal) return goErr(`Department "${body.dept}" not found and no company scope to create it in`, 422);
        await db.$executeRawUnsafe(
          `INSERT INTO "Department" ("id","name","companyId","status","createdAt","updatedAt")
           VALUES ($1,$2,$3,'active',NOW(),NOW())`,
          newDeptId, String(body.dept).trim(), companyIdFinal,
        ).catch((e: Error & { message?: string }) => { throw new Error(`Department create failed: ${e.message}`); });
        deptId = newDeptId;
      }
      const desigRows = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Designation" WHERE LOWER("title") = LOWER($1) AND "departmentId" = $2 ORDER BY "title" LIMIT 1`,
        String(body.title || ''), deptId,
      ).catch(() => [])) as Array<{ id: string }>;
      let desigId = desigRows[0]?.id || null;
      if (!desigId) {
        if (!String(body.title || '').trim()) return goErr('Designation is required', 422);
        const newDesigId = `des-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        await db.$executeRawUnsafe(
          `INSERT INTO "Designation" ("id","title","departmentId","level","status","createdAt","updatedAt")
           VALUES ($1,$2,$3,1,'active',NOW(),NOW())`,
          newDesigId, String(body.title).trim(), deptId,
        ).catch((e: Error & { message?: string }) => { throw new Error(`Designation create failed: ${e.message}`); });
        desigId = newDesigId;
      }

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
        mgrId = await mgrByName(db, body.manager);
      }

      const empType = /intern/i.test(String(body.type || '')) ? 'intern' : /contract/i.test(String(body.type || '')) ? 'contract' : 'full_time';
      const newId = `emp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const nameParts = String(body.name).trim().split(/\s+/);
      const firstName = nameParts[0] || body.name;
      const lastName = nameParts.slice(1).join(' ') || nameParts[0];
      // Runtime column safety (onboardingStatus is a schema-sync column)
      await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "onboardingStatus" TEXT`).catch(() => 0);
      const buddyIdNew = body.buddy && body.buddy !== '__later' ? await mgrByName(db, body.buddy) : null;
      await db.$executeRawUnsafe(
        `INSERT INTO "Employee"
           ("id","employeeId","firstName","lastName","email","personalEmail","phone",
            "departmentId","designationId","companyId","reportingManagerId","buddyEmployeeId",
            "dateOfJoining","employeeType","salary","status","onboardingStatus","city",
            "onboardingTplId","onboardingTplName","onboardingDuration","onboardingItOwner",
            "onboardingPayrollOwner","onboardingReq","onboardingRecruiter","onboardingDayOne",
            "onboardingDocs","onboardingStartedAt",
            "createdAt","updatedAt")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',$16,$17,
                 $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,NOW(),NOW())`,
        newId, empCode, firstName, lastName,
        String(body.workEmail || body.email || '').toLowerCase(),
        String(body.email || '') || null,
        String(body.phone || '') || null,
        deptId, desigId, companyIdFinal, mgrId, buddyIdNew,
        new Date(String(body.doj)),
        empType, Number(body.ctc) || null,
        body.pendingApproval ? 'pending_approval' : 'in_progress',
        String(body.loc || '') || null,
        String(body.tplId || '') || null,
        String(body.tplName || '') || null,
        Number(body.duration) || null,
        String(body.itOwner || '') || null,
        String(body.payrollOwner || '') || null,
        String(body.req || '') || null,
        String(body.recruiter || '') || null,
        JSON.stringify(body.dayOne || {}),
        JSON.stringify(Array.isArray(body.docs) ? body.docs : []),
        new Date(),
      ).catch((e: Error & { message?: string }) => { throw new Error(`Employee create failed: ${e.message}`); });
      emp = { id: newId, employeeId: empCode };
    }

    /* ── 2. Link manager / buddy / status / wizard fields on the joiner ──
       (both paths: preboarding-complete link AND the freshly created row) */
    const mgrId = await mgrByName(db, body.manager || '');
    const buddyId = body.buddy && body.buddy !== '__later' ? await mgrByName(db, body.buddy) : null;

    const sets: string[] = [`"onboardingStatus" = $1`, `"updatedAt" = NOW()`];
    const vals: unknown[] = [body.pendingApproval ? 'pending_approval' : 'in_progress'];
    let p = 2;
    if (bodyCompanyId) { sets.push(`"companyId" = $${p++}`); vals.push(bodyCompanyId); }
    if (mgrId) { sets.push(`"reportingManagerId" = $${p++}`); vals.push(mgrId); }
    if (buddyId) { sets.push(`"buddyEmployeeId" = $${p++}`); vals.push(buddyId); }
    if (Number(body.ctc) > 0) { sets.push(`"salary" = $${p++}`); vals.push(Number(body.ctc)); }
    if (String(body.loc || '').trim()) { sets.push(`"city" = $${p++}`); vals.push(String(body.loc).trim()); }
    // Wizard fields — persisted so /state can read them back verbatim
    sets.push(`"onboardingTplId" = $${p++}`); vals.push(String(body.tplId || '') || null);
    sets.push(`"onboardingTplName" = $${p++}`); vals.push(String(body.tplName || '') || null);
    sets.push(`"onboardingDuration" = $${p++}`); vals.push(Number(body.duration) || null);
    sets.push(`"onboardingItOwner" = $${p++}`); vals.push(String(body.itOwner || '') || null);
    sets.push(`"onboardingPayrollOwner" = $${p++}`); vals.push(String(body.payrollOwner || '') || null);
    sets.push(`"onboardingReq" = $${p++}`); vals.push(String(body.req || '') || null);
    sets.push(`"onboardingRecruiter" = $${p++}`); vals.push(String(body.recruiter || '') || null);
    sets.push(`"onboardingDayOne" = $${p++}`); vals.push(JSON.stringify(body.dayOne || {}));
    sets.push(`"onboardingDocs" = $${p++}`); vals.push(JSON.stringify(Array.isArray(body.docs) ? body.docs : []));
    sets.push(`"onboardingStartedAt" = $${p++}`); vals.push(new Date());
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
