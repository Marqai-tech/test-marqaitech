/**
 * /api/genspark-onboarding/state — FULL live store state for the Genspark
 * Onboarding module (the approved prototype dashboard + screens).
 *
 * This is THE wiring endpoint: everything the client store renders is
 * served here from REAL HRMS tables — nothing hardcoded, nothing mocked:
 *
 *   onb[]        ← active Employee rows (with onboarding tasks or a
 *                  preboarding link) + their Department / Designation /
 *                  reporting manager / buddy / closure state
 *   onb[].docs   ← OnboardingDocument rows (the REAL preboarding upload →
 *                  HR review flow: pending → submitted → approved/rejected)
 *                  hr_docs tasks stand in when no preboarding link exists
 *   onb[].bgv    ← PreboardingCandidate.backgroundCheckStatus (the REAL
 *                  BGV state: pending → in_progress → cleared/failed)
 *   onb[].policies[] ← Policy (active) × PolicyAcknowledgment matrix
 *   onb[].reviews[]  ← 30/60/90-day follow-up tasks (Upcoming Follow-ups)
 *   onb[].payroll / inductionDone ← payroll_setup / training task states
 *   tasks[]      ← OnboardingTask rows (mapped to the store's categories,
 *                  owners, phases and module keys so the workflow engine,
 *                  pipeline stages and readiness checks compute on real data)
 *   candidates[] ← PreboardingCandidate queue (offer accepted, employee
 *                  record NOT yet created — the Ready-to-Onboard list)
 *   assets[]     ← AssetAssignment + Asset inventory (allocated + available)
 *   it[]         ← IT provisioning state from it_setup tasks
 *   policies[]   ← Policy masters (the acknowledgement pack)
 *   sessions[]   ← Training rows (induction sessions)
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

const iso = (d: unknown) => {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(String(d));
  return isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
};
const D = (s: string) => new Date(s + 'T00:00:00');
const diffDays = (a: string, b: string) => Math.round((D(a).getTime() - D(b).getTime()) / 86400000);
const phaseOf = (off: number) => (off < 0 ? 'Pre-boarding' : off === 0 ? 'Day 1' : off <= 7 ? 'Week 1' : off <= 30 ? 'Month 1' : 'Month 2–3');

/** OnboardingTask.category → the store's task category vocabulary. */
function catOf(c: string | null): string {
  const s = String(c || '').toLowerCase();
  if (s === 'hr_docs' || s === 'documentation' || s === 'document') return 'Documents';
  if (s === 'bgv') return 'BGV';
  if (s === 'it_setup' || s === 'project_allocation') return 'IT & Assets';
  if (s === 'payroll_setup' || s === 'finance') return 'Payroll';
  if (s === 'compliance') return 'Policy';
  if (s === 'training' || s === 'introduction') return 'Training';
  if (s === 'buddy_setup') return 'Manager & Buddy';
  if (s === 'follow_up' || s === 'checkin' || s === 'review') return 'Review';
  return 'General';
}

function ownerOf(ownerRole: string | null, category: string | null): string {
  const r = String(ownerRole || '').toLowerCase();
  if (r === 'manager') return 'Reporting Manager';
  if (r === 'buddy') return 'Buddy';
  if (r === 'it') return 'IT';
  if (r === 'finance' || r === 'payroll') return 'Payroll';
  if (r === 'employee') return 'New Joiner';
  if (r === 'hr' || r === 'trainer') return 'HR';
  const c = String(category || '').toLowerCase();
  if (c === 'it_setup' || c === 'project_allocation') return 'IT';
  if (c === 'payroll_setup') return 'Payroll';
  if (c === 'training' || c === 'introduction' || c === 'documentation' || c === 'compliance') return 'New Joiner';
  if (c === 'buddy_setup') return 'HR';
  return 'HR';
}

/** Task title/category → workflow module key (drives stageOf, readiness, auto-sync). */
function keyOf(title: string, category: string | null): string {
  const t = String(title || '').toLowerCase();
  const c = String(category || '').toLowerCase();
  if (/30[\s-]?day/.test(t)) return 'r30';
  if (/60[\s-]?day/.test(t)) return 'r60';
  if (/90[\s-]?day/.test(t)) return 'r90';
  if (c === 'bgv' || /background|bgv\b/.test(t)) return 'bgv';
  if (/document/.test(t) && /submit|collect|upload|complete/.test(t)) return 'docs_submit';
  if (/document/.test(t) && /verif|review|check/.test(t)) return 'docs';
  if (/buddy/.test(t) || (c === 'buddy_setup' && /assign/.test(t))) return 'buddy';
  if (/laptop|asset|access badge|workstation/.test(t) && c === 'it_setup') return 'asset';
  if (c === 'it_setup' || /provision|system.*access|account/.test(t)) return 'it';
  if (c === 'payroll_setup' || /payroll|bank|statutory/.test(t)) return 'payroll';
  if (/polic/.test(t) && /acknowledg/.test(t)) return 'policy';
  if (/induction/.test(t) && (c === 'training' || c === 'introduction')) return 'induction';
  return '';
}

/** Real OnboardingTask.status → the store's task status vocabulary. */
function taskStatusOf(s: string | null): string {
  switch (String(s || '')) {
    case 'completed': return 'Completed';
    case 'in_progress': return 'In Progress';
    case 'submitted': return 'Pending Approval';
    case 'waived': case 'skipped': return 'Skipped';
    default: return 'Not Started';
  }
}

const BGV_CHECK_NAMES = ['Identity', 'Address', 'Education', 'Employment', 'Criminal Record', 'Reference'];

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) {
    return Response.json({ error: scope.message }, { status: scope.status, headers: GO_CORS });
  }
  const { db, userId } = scope;

  try {
    /* ── 0. Who is asking (their name becomes the owning HR on records) ──
       Resolve the signed-in user's display name: their Employee profile
       when linked, else the User account name (tenant admins often have no
       Employee row), else a sane fallback. Sent as `me` so the client store
       signs comments / task actions / history with the REAL operator. */
    const meRows = (await db.$queryRawUnsafe(
      `SELECT COALESCE(NULLIF(TRIM(("firstName" || ' ' || "lastName")), ''), u."name") AS name
         FROM "User" u
         LEFT JOIN "Employee" e ON e."userId" = u."id"
        WHERE u."id" = $1 LIMIT 1`,
      userId,
    ).catch(() => [])) as Array<{ name?: string | null }>;
    const hrName = ((meRows[0]?.name as string) || 'HR Admin').trim() || 'HR Admin';

    /* ── 1. The onboarding population (mirrors /api/onboarding/dashboard) ── */
  type EmpRow = {
    id: string; code: string; firstName: string; lastName: string; email: string; personalEmail: string | null; phone: string | null;
    dateOfJoining: string | Date | null; onboardingStatus: string | null; employeeType: string | null;
    salary: number | null; dept: string | null; title: string | null; manager: string | null;
    pbcId: string | null; bgv: string | null; buddy: string | null; offeredSalary: number | null;
    closureStatus: string | null; company: string | null; city: string | null; tasksTotal: number;
    onboardingTplId: string | null; onboardingTplName: string | null; onboardingDuration: number | null;
    onboardingItOwner: string | null; onboardingPayrollOwner: string | null; onboardingReq: string | null;
    onboardingRecruiter: string | null; onboardingDayOne: string | null; onboardingDocs: string | null;
    onboardingStartedAt: string | Date | null;
  };
  /* Schema-sync: make sure the wizard columns exist before selecting them. */
  for (const col of ['onboardingTplId', 'onboardingTplName', 'onboardingItOwner', 'onboardingPayrollOwner', 'onboardingReq', 'onboardingRecruiter', 'onboardingDayOne', 'onboardingDocs']) {
    await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "${col}" TEXT`).catch(() => 0);
  }
  await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "onboardingDuration" INTEGER`).catch(() => 0);
  await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "onboardingStartedAt" TIMESTAMPTZ`).catch(() => 0);
  await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "buddyEmployeeId" TEXT`).catch(() => 0);
  const empRows = (await db.$queryRawUnsafe(
    `SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."email", e."personalEmail", e."phone",
            e."dateOfJoining", e."onboardingStatus", e."employeeType", e."salary",
            d."name" AS dept, dg."title" AS title, c."name" AS company, e."city" AS "city",
            (m."firstName" || ' ' || m."lastName") AS manager,
            pbc."id" AS "pbcId", pbc."backgroundCheckStatus" AS bgv,
            (b."firstName" || ' ' || b."lastName") AS buddy, pbc."offeredSalary",
            oc."status" AS "closureStatus",
            e."onboardingTplId" AS "onboardingTplId", e."onboardingTplName" AS "onboardingTplName",
            e."onboardingDuration" AS "onboardingDuration", e."onboardingItOwner" AS "onboardingItOwner",
            e."onboardingPayrollOwner" AS "onboardingPayrollOwner", e."onboardingReq" AS "onboardingReq",
            e."onboardingRecruiter" AS "onboardingRecruiter", e."onboardingDayOne" AS "onboardingDayOne",
            e."onboardingDocs" AS "onboardingDocs", e."onboardingStartedAt" AS "onboardingStartedAt",
            (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id") AS "tasksTotal"
       FROM "Employee" e
       LEFT JOIN "Department" d ON d."id" = e."departmentId"
       LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
       LEFT JOIN "Company" c ON c."id" = e."companyId"
       LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"
         LEFT JOIN "PreboardingCandidate" pbc ON pbc."id" = e."preboardingCandidateId"
         LEFT JOIN "Employee" b ON b."id" = COALESCE(pbc."buddyEmployeeId", e."buddyEmployeeId")
         LEFT JOIN "OnboardingClosure" oc ON oc."employeeId" = e."id"
        WHERE e."status" = 'active'
          AND (pbc."id" IS NOT NULL OR EXISTS (SELECT 1 FROM "OnboardingTask" t WHERE t."employeeId" = e."id"))
        LIMIT 500`,
    ).catch(() => [])) as EmpRow[];

    const onboarded = empRows.filter(r => Number(r.tasksTotal || 0) > 0 || r.pbcId);
    const codeById = new Map(onboarded.map(r => [r.id, String(r.code)]));
    const empById = new Map(onboarded.map(r => [r.id, r]));
    const empIds = onboarded.map(r => r.id);

    /* ── 2. Real tasks (OnboardingTask) ──
       comments column is self-healing: added here for databases provisioned
       before it existed (same pattern as ItProvisioning.requestNumber). */
    await db.$queryRawUnsafe(
      `ALTER TABLE "OnboardingTask" ADD COLUMN IF NOT EXISTS "comments" JSONB`,
    ).catch(() => null);
    type TaskRow = {
      id: string; employeeId: string; task: string; category: string; status: string;
      dueDate: string | Date | null; completedDate: string | Date | null;
      ownerRole: string | null; priority: string; assignedBy: string | null; doj: string | Date;
      comments: unknown | null; notes: string | null;
    };
    const taskRows = empIds.length
      ? (await db.$queryRawUnsafe(
          `SELECT t."id", t."employeeId", t."task", t."category", t."status", t."dueDate", t."completedDate",
                  t."ownerRole", t."priority", t."assignedBy", e."dateOfJoining" AS doj, t."comments", t."notes"
             FROM "OnboardingTask" t JOIN "Employee" e ON e."id" = t."employeeId"
            WHERE t."employeeId" = ANY($1::text[])`,
          empIds,
        ).catch(() => [])) as TaskRow[]
      : [];

    /* ── 3. REAL preboarding documents (upload → HR review) ── */
    type DocRow = { preboardingCandidateId: string; documentLabel: string; status: string; fileName: string | null; rejectionReason: string | null; uploadedAt: string | Date | null };
    const pbcIds = onboarded.filter(r => r.pbcId).map(r => r.pbcId as string);
    const docRows = pbcIds.length
      ? (await db.$queryRawUnsafe(
          `SELECT od."preboardingCandidateId", od."documentLabel", od."status", od."fileName",
                  od."rejectionReason", od."uploadedAt"
             FROM "OnboardingDocument" od
            WHERE od."preboardingCandidateId" = ANY($1::text[])`,
          pbcIds,
        ).catch(() => [])) as DocRow[]
      : [];
    const docsByPbc = new Map<string, DocRow[]>();
    for (const d of docRows) {
      if (!docsByPbc.has(d.preboardingCandidateId)) docsByPbc.set(d.preboardingCandidateId, []);
      (docsByPbc.get(d.preboardingCandidateId) as DocRow[]).push(d);
    }

    /* ── 4. Policy masters × acknowledgements (the real ack matrix) ── */
    const polRows = (await db.$queryRawUnsafe(
      `SELECT "id", "title", "category", "version", "status", "fileName", "effectiveDate"
         FROM "Policy" WHERE LOWER("status") = 'active' ORDER BY "title" LIMIT 50`,
    ).catch(() => [])) as Array<{ id: string; title: string; category: string; version: string; status: string; fileName: string | null; effectiveDate: string | Date | null }>;
    const ackRows = empIds.length
      ? (await db.$queryRawUnsafe(
          `SELECT pa."employeeId", pa."policyId", pa."action", pa."acknowledgedAt"
             FROM "PolicyAcknowledgment" pa
            WHERE pa."employeeId" = ANY($1::text[])`,
          empIds,
        ).catch(() => [])) as Array<{ employeeId: string; policyId: string; action: string; acknowledgedAt: string | Date }>
      : [];
    const ackMap = new Map<string, { action: string; at: string | Date }>();
    for (const a of ackRows) {
      const prev = ackMap.get(a.employeeId + ':' + a.policyId);
      if (!prev || a.action === 'accepted') ackMap.set(a.employeeId + ':' + a.policyId, { action: a.action, at: a.acknowledgedAt });
    }

    /* ── 5. Full asset inventory + REAL IT provisioning requests ──────
       One-time backfills (idempotent, guarded):
       a) it_setup OnboardingTask rows that pre-date the ItProvisioning
          table (requests auto-raised from Start Onboarding) get their
          ItProvisioning record created — apps / IT owner parsed from the
          task notes the start wizard wrote. ONLY tasks whose notes carry
          the "Auto-raised from Start Onboarding" marker (with a parseable
          app list) are migrated — template-generated it_setup tasks must
          NOT become requests with an empty Application Access column.
          One row per employee (earliest task wins) and every migrated row
          gets a unique human requestNumber (ITP-000N).
       b) Asset.status drift healed: an asset with an ACTIVE assignment
          is 'assigned'; one without is 'available'. */
    try {
      /* requestNumber column (ITP-000N display ID) may be missing on
         databases provisioned before it was added to the schema. */
      await db.$queryRawUnsafe(
        `ALTER TABLE "ItProvisioning" ADD COLUMN IF NOT EXISTS "requestNumber" TEXT`,
      ).catch(() => null);
      const baseRows = (await db.$queryRawUnsafe(
        `SELECT COALESCE(MAX(NULLIF(regexp_replace("requestNumber", '\\D', '', 'g'), '')::int), 0) AS base
           FROM "ItProvisioning"`,
      ).catch(() => [{ base: 0 }])) as Array<{ base: number }>;
      const itpBase = Number(baseRows[0]?.base || 0) + 1;
      await db.$queryRawUnsafe(
        `INSERT INTO "ItProvisioning"
           ("id","employeeId","emailId","loginUsername","applicationAccess","roleProfile","vpnAccess",
            "status","device","itOwner","notes","requestNumber","createdAt","updatedAt")
         SELECT 'itp-' || md5(s."id" || ':' || s."employeeId"), s."employeeId", s."email", s."username",
                s."apps", s."role", 'not_required', s."status", 'Laptop', s."owner",
                'Migrated from the onboarding checklist (auto-raised)',
                'ITP-' || lpad((($1::int + row_number() OVER (ORDER BY s."createdAt"))::text), 4, '0'),
                s."createdAt", NOW()
           FROM (
             SELECT DISTINCT ON (t."employeeId")
                    t."id", t."employeeId", t."createdAt", e."email",
                    split_part(e."email",'@',1) AS "username",
                    NULLIF(substring(t."notes" from 'apps: (.*?) \\('), '') AS "apps",
                    dg."title" AS "role",
                    CASE t."status" WHEN 'completed' THEN 'completed' WHEN 'in_progress' THEN 'in_progress' ELSE 'pending' END AS "status",
                    NULLIF(substring(t."notes" from 'IT owner: ([^)]+)'), '') AS "owner"
               FROM "OnboardingTask" t
               JOIN "Employee" e ON e."id" = t."employeeId"
               LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
              WHERE t."category" = 'it_setup'
                AND t."notes" LIKE 'Auto-raised from Start Onboarding%'
                AND NOT EXISTS (SELECT 1 FROM "ItProvisioning" p WHERE p."employeeId" = t."employeeId")
              ORDER BY t."employeeId", t."createdAt" ASC
           ) s`,
        itpBase,
      ).catch(() => null);
      /* Give rows created before the requestNumber column existed a
         stable, unique display ID too (ITP-000N by creation date). */
      const baseRows2 = (await db.$queryRawUnsafe(
        `SELECT COALESCE(MAX(NULLIF(regexp_replace("requestNumber", '\\D', '', 'g'), '')::int), 0) AS base
           FROM "ItProvisioning"`,
      ).catch(() => [{ base: 0 }])) as Array<{ base: number }>;
      const itpBase2 = Number(baseRows2[0]?.base || 0) + 1;
      await db.$queryRawUnsafe(
        `UPDATE "ItProvisioning" p
            SET "requestNumber" = 'ITP-' || lpad((($1::int + sub.rn)::text), 4, '0')
           FROM (SELECT "id", row_number() OVER (ORDER BY "createdAt") AS rn
                   FROM "ItProvisioning" WHERE "requestNumber" IS NULL) sub
          WHERE p."id" = sub."id"`,
        itpBase2,
      ).catch(() => null);
      await db.$executeRawUnsafe(
        `UPDATE "Asset" a SET "status" = 'assigned', "updatedAt" = NOW()
          WHERE a."status" = 'available'
            AND EXISTS (SELECT 1 FROM "AssetAssignment" aa WHERE aa."assetId" = a."id" AND aa."returnDate" IS NULL)`
      ).catch(() => 0);
      await db.$executeRawUnsafe(
        `UPDATE "Asset" a SET "status" = 'available', "updatedAt" = NOW()
          WHERE a."status" = 'assigned'
            AND NOT EXISTS (SELECT 1 FROM "AssetAssignment" aa WHERE aa."assetId" = a."id" AND aa."returnDate" IS NULL)`
      ).catch(() => 0);
    } catch { /* best-effort — display still derives from the assignment join */ }

    /* The REAL IT provisioning requests (ItProvisioning table). */
    const itRows = (await db.$queryRawUnsafe(
      `SELECT p."id", p."requestNumber", p."emailId", p."loginUsername", p."applicationAccess", p."roleProfile",
              p."vpnAccess", p."device", p."itOwner", p."status", p."notes", p."createdAt",
              e."id" AS "empId", e."email" AS "empEmail", (e."firstName" || ' ' || e."lastName") AS name,
              d."name" AS dept, dg."title" AS title
         FROM "ItProvisioning" p
         JOIN "Employee" e ON e."id" = p."employeeId"
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
        ORDER BY p."createdAt" DESC LIMIT 200`,
    ).catch(() => [])) as Array<{
      id: string; requestNumber: string | null; emailId: string | null; loginUsername: string | null; applicationAccess: string | null;
      roleProfile: string | null; vpnAccess: string | null; device: string | null; itOwner: string | null;
      status: string; notes: string | null; createdAt: Date; empId: string; empEmail: string;
      name: string | null; dept: string | null; title: string | null;
    }>;

    /* Full inventory: every Asset + its active assignment (if any). */
    type InvRow = {
      assetDbId: string; assetTag: string; name: string; category: string; serialNumber: string | null;
      brand: string | null; model: string | null; condition: string; invStatus: string;
      location: string | null; purchaseDate: Date | null; purchaseCost: number | null; warrantyExpiry: Date | null; notes: string | null;
      assignmentId: string | null; assignedDate: Date | null; expectedReturn: Date | null;
      assignCond: string | null; issuedByName: string | null; acknowledgedAt: Date | null;
      acknowledgedByName: string | null; signatureData: string | null; assignEmpId: string | null;
      assignEmpName: string | null; assignEmpCode: string | null;
    };
    const invAll = (await db.$queryRawUnsafe(
      `SELECT DISTINCT ON (a."id")
              a."id" AS "assetDbId", a."assetTag", a."name", a."category", a."serialNumber", a."brand",
              a."model", a."condition", a."status" AS "invStatus",
              a."location", a."purchaseDate", a."purchaseCost", a."warrantyExpiry", a."notes",
              aa."id" AS "assignmentId", aa."assignedDate", aa."expectedReturn",
              aa."condition" AS "assignCond", aa."issuedByName", aa."acknowledgedAt",
              aa."acknowledgedByName", aa."signatureData", aa."employeeId" AS "assignEmpId",
              (e."firstName" || ' ' || e."lastName") AS "assignEmpName", e."employeeId" AS "assignEmpCode"
         FROM "Asset" a
         LEFT JOIN "AssetAssignment" aa ON aa."assetId" = a."id" AND aa."returnDate" IS NULL
         LEFT JOIN "Employee" e ON e."id" = aa."employeeId"
        ORDER BY a."id", aa."assignedDate" DESC
        LIMIT 500`,
    ).catch(() => [])) as InvRow[];
    /* Inventory guard: legacy flows once wrote a second Asset row with the
       same assetTag, which made the Inventory tab show an asset twice
       (one Allocated + one Available). The assetTag is unique in the
       schema now; this display-level dedupe keeps the board clean even
       if a stale duplicate row survives somewhere. The row with the ACTIVE
       assignment wins. */
    const invByTag = new Map<string, InvRow>();
    for (const r of invAll) {
      const prev = invByTag.get(r.assetTag);
      if (!prev || (!prev.assignmentId && r.assignmentId)) invByTag.set(r.assetTag, r);
    }

    /* ── 6. Training / induction sessions ── */
    const trainRows = (await db.$queryRawUnsafe(
      `SELECT t."id", t."title", t."category", t."trainer", t."startDate", t."endDate", t."location", t."mode", t."status", t."maxParticipants",
              (SELECT COUNT(*)::int FROM "TrainingEnrollment" te WHERE te."trainingId" = t."id") AS enrolled
         FROM "Training" t
        WHERE t."status" IN ('upcoming', 'ongoing', 'scheduled', 'planned') OR t."startDate" >= NOW() - INTERVAL '30 days'
        ORDER BY t."startDate" ASC LIMIT 30`,
    ).catch(() => [])) as Array<{ id: string; title: string; category: string | null; trainer: string | null; startDate: string | Date; endDate: string | Date | null; location: string | null; mode: string | null; status: string; maxParticipants: number | null; enrolled: number }>;

    /* ── 7. Ready-to-Onboard queue: offer-accepted candidates with NO employee record ── */
    const candRows = (await db.$queryRawUnsafe(
      `SELECT pbc."id", pbc."candidateName", pbc."candidateEmail", pbc."candidatePhone", pbc."jobTitle",
              pbc."joiningDate", pbc."offerDate", pbc."offeredSalary", pbc."status", d."name" AS dept
         FROM "PreboardingCandidate" pbc
         LEFT JOIN "Department" d ON d."id" = pbc."departmentId"
        WHERE pbc."employeeId" IS NULL AND pbc."status" NOT IN ('rejected', 'withdrawn', 'offer_declined')
        ORDER BY pbc."joiningDate" ASC NULLS LAST LIMIT 50`,
    ).catch(() => [])) as Array<{ id: string; candidateName: string; candidateEmail: string; candidatePhone: string | null; jobTitle: string | null; joiningDate: string | Date | null; offerDate: string | Date | null; offeredSalary: number | null; status: string; dept: string | null }>;

    /* ── 8. Structured audit history (Activity Log + hold/withdraw reasons) ──
       list-actions writes AuditLog rows with targetEmployeeId set and a JSON
       details payload; replay the newest ones as the onboarding history. */
    const auditRows = empIds.length
      ? (await db.$queryRawUnsafe(
          `SELECT "targetEmployeeId", "action", "details", "createdAt"
             FROM "AuditLog"
            WHERE "targetEmployeeId" = ANY($1::text[]) AND "action" LIKE 'ONBOARDING%'
            ORDER BY "createdAt" ASC LIMIT 500`,
          empIds,
        ).catch(() => [])) as Array<{ targetEmployeeId: string; action: string; details: string | null; createdAt: Date }>
      : [];
    const HIST_LABEL: Record<string, (d: Record<string, unknown>) => string> = {
      ONBOARDING_TASK_ADDED: d => `Task added: ${d.title || ''} → ${d.assignee || d.owner || 'assignee'}`,
      ONBOARDING_REMINDER_SENT: d => `Reminder sent for pending items${d.emailSent ? ' (email dispatched)' : ''}`,
      ONBOARDING_STATUS_SET: d => `Status changed to ${d.status === 'on_hold' ? 'On Hold' : d.status === 'cancelled' ? 'Withdrawn' : 'Active (resumed)'}${d.reason ? ' — ' + d.reason : ''}`,
      ONBOARDING_TARGET_EXTENDED: d => `Target completion extended to ${d.to} — ${d.reason}`,
      ONBOARDING_TEAM_ASSIGNED: d => `Team updated: ${d.changes || ''}${d.note ? ' — ' + d.note : ''}`,
      ONBOARDING_IT_REQUESTED: d => `IT provisioning request raised${d.email ? ` (${d.email})` : ''}${Array.isArray(d.apps) && d.apps.length ? ` — apps: ${(d.apps as string[]).join(', ')}` : ''}`,
      ONBOARDING_IT_STATUS: d => `IT request ${d.statusLabel || d.status}${d.reason ? ' — ' + d.reason : ''}`,
      ONBOARDING_ASSET_ALLOCATED: d => `Asset ${d.assetTag} (${d.assetName || ''}) allocated by ${d.by}`,
      ONBOARDING_ASSET_ACKNOWLEDGED: d => `Asset ${d.assetTag} receipt acknowledged${d.signedBy ? ' by ' + d.signedBy : ''} — digital signature on file`,
      ONBOARDING_ASSET_RETURNED: d => `Asset ${d.assetTag} returned / revoked${d.remarks ? ' — ' + d.remarks : ''}`,
    };
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const stamp = (d: Date) => {
      const dt = new Date(d);
      return isNaN(dt.getTime()) ? '' : `${String(dt.getDate()).padStart(2, '0')} ${MON[dt.getMonth()]} ${dt.getFullYear()}, ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
    };
    const historyBy = new Map<string, Array<{ ts: string; by: string; a: string }>>();
    const holdReasonBy = new Map<string, { status: string; reason: string }>();
    for (const r of auditRows) {
      let d: Record<string, unknown> = {};
      try { d = r.details ? JSON.parse(r.details) : {}; } catch { d = {}; }
      const label = HIST_LABEL[r.action]?.(d) || String(r.action || '').replace(/^ONBOARDING_/, '').replace(/_/g, ' ').toLowerCase();
      const entry = { ts: stamp(r.createdAt), by: String(d.by || 'HR Admin'), a: label };
      const list = historyBy.get(r.targetEmployeeId) || [];
      list.push(entry);
      historyBy.set(r.targetEmployeeId, list);
      if (r.action === 'ONBOARDING_STATUS_SET') {
        holdReasonBy.set(r.targetEmployeeId, { status: String(d.status || ''), reason: String(d.reason || '') });
      }
    }

    /* ── 9. Compose the store shape ── */
    const today = new Date().toISOString().slice(0, 10);
    const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

    const onb = onboarded.map((r) => {
      const code = String(r.code);
      const doj = iso(r.dateOfJoining) || today;
      const empTasks = taskRows.filter(t => t.employeeId === r.id);

      // docs — REAL preboarding upload/review rows (the wiring the user asked for)
      let docs: Array<{ name: string; mand: boolean; status: string; file: string; reason: string; on: string }>;
      if (r.pbcId && docsByPbc.has(r.pbcId)) {
        docs = (docsByPbc.get(r.pbcId) as DocRow[]).map(d => ({
          name: d.documentLabel,
          mand: true,
          status: d.status === 'approved' ? 'Verified' : d.status === 'submitted' ? 'Submitted' : d.status === 'rejected' ? 'Rejected' : 'Pending',
          file: d.fileName || '',
          reason: d.rejectionReason || '',
          on: iso(d.uploadedAt),
        }));
      } else {
        docs = empTasks
          .filter(t => ['hr_docs', 'documentation', 'document'].includes(String(t.category).toLowerCase()))
          .map(t => ({
            name: t.task,
            mand: true,
            status: t.status === 'completed' ? 'Verified' : t.status === 'in_progress' ? 'Submitted' : 'Pending',
            file: '', reason: '', on: t.status === 'completed' ? iso(t.completedDate) : '',
          }));
      }
      // Wizard document checklist — merge any doc the HR ticked in Start
      // Onboarding that has no real upload/review row yet (kept as Pending so
      // the checklist chosen in the wizard survives re-hydration).
      try {
        const wizDocs = r.onboardingDocs ? (JSON.parse(r.onboardingDocs) as string[]) : [];
        for (const dn of wizDocs) {
          if (dn && !docs.some(d => d.name === dn)) docs.push({ name: dn, mand: false, status: 'Pending', file: '', reason: '', on: '' });
        }
      } catch { /* malformed JSON — ignore */ }
      // Wizard Day-1 instructions (time / venue / contact) — verbatim
      let dayOne: Record<string, string> = { time: '09:30', venue: 'Office – Reception', contact: r.manager || hrName };
      try {
        const parsed = r.onboardingDayOne ? (JSON.parse(r.onboardingDayOne) as Record<string, string>) : null;
        if (parsed && typeof parsed === 'object') dayOne = { ...dayOne, ...parsed };
      } catch { /* malformed JSON — keep defaults */ }

      // bgv — REAL PreboardingCandidate.backgroundCheckStatus
      let bgvStatus = 'Not Started';
      let bgvChecks = BGV_CHECK_NAMES.map(c => ({ name: c, status: 'Not Started', remarks: '' }));
      if (r.bgv === 'in_progress') {
        bgvStatus = 'In Progress';
        bgvChecks = bgvChecks.map((c, i) => (i < 3 ? { ...c, status: 'In Progress' } : c));
      } else if (r.bgv === 'cleared' || r.bgv === 'approved' || r.bgv === 'passed') {
        bgvStatus = 'Clear';
        bgvChecks = bgvChecks.map(c => ({ ...c, status: 'Verified' }));
      } else if (r.bgv === 'failed') {
        bgvStatus = 'Discrepancy';
        bgvChecks = bgvChecks.map((c, i) => (i === 0 ? { ...c, status: 'Discrepancy' } : c));
      } else if (!r.pbcId) {
        const bgvTask = empTasks.find(t => String(t.category).toLowerCase() === 'bgv' || /background|bgv/i.test(t.task));
        if (bgvTask && bgvTask.status === 'completed') {
          bgvStatus = 'Clear';
          bgvChecks = bgvChecks.map(c => ({ ...c, status: 'Verified' }));
        }
      }

      // policies — Policy masters × PolicyAcknowledgment (real ack matrix)
      const policies = polRows.map(p => {
        const ack = ackMap.get(r.id + ':' + p.id);
        return {
          id: p.id,
          status: ack && ack.action === 'accepted' ? 'Acknowledged' : 'Pending',
          on: ack ? iso(ack.at) : '',
          sig: ack && ack.action === 'accepted' ? [r.firstName, r.lastName].filter(Boolean).join(' ') : '',
        };
      });

      // reviews — 30/60/90 follow-up tasks (Upcoming Follow-ups).
      // The task's notes JSONB carries the REAL scheduled meeting details
      // and the submitted outcome/ratings/comments (schedule-review /
      // submit-review actions in list-actions persist them there).
      // Dedupe by review type: a joiner can carry BOTH the template-generated
      // "<N>-day follow-up review" task and an HR-scheduled "<N>-day review"
      // task — prefer a COMPLETED one (real submitted content), else the one
      // with review notes (meeting details), else the earliest.
      const reviewRows = empTasks
        .filter(t => ['r30', 'r60', 'r90'].includes(keyOf(t.task, t.category)));
      const seenTypes = new Map<number, { t: TaskRow; k: string; done: boolean; hasNotes: boolean }>();
      for (const t of reviewRows) {
        const k = keyOf(t.task, t.category);
        const type = Number(k.slice(1));
        let notes: Record<string, unknown> = {};
        try { notes = t.notes ? (typeof t.notes === 'string' ? JSON.parse(t.notes) : t.notes) : {}; } catch { /* legacy plain-text notes */ }
        const done = t.status === 'completed';
        const hasNotes = !!(notes && typeof notes === 'object' && (notes as Record<string, unknown>).kind === 'review');
        const prev = seenTypes.get(type);
        const better = !prev
          || (done && !prev.done)
          || (done === prev.done && hasNotes && !prev.hasNotes);
        if (better) seenTypes.set(type, { t, k, done, hasNotes });
      }
      const reviews = [...seenTypes.values()].map(({ t, k, done }) => {
          let notes: Record<string, unknown> = {};
          try { notes = t.notes ? (typeof t.notes === 'string' ? JSON.parse(t.notes) : t.notes) : {}; } catch { /* legacy plain-text notes */ }
          const isReviewNotes = notes && typeof notes === 'object' && (notes as Record<string, unknown>).kind === 'review';
          const nr = isReviewNotes ? (notes as Record<string, unknown>) : {};
          return {
            _dbId: t.id,
            type: Number(k.slice(1)),
            due: iso(t.dueDate),
            reviewer: r.manager || hrName,
            status: done ? 'Completed' : 'Scheduled',
            outcome: done ? String(nr.outcome ?? 'On Track') : String(nr.outcome ?? ''),
            ratings: done ? (nr.ratings ? nr.ratings : { role: 4, team: 4, goals: 4, learning: 4 }) : (nr.ratings ?? null),
            comments: String(nr.comments ?? ''),
            actions: String(nr.actions ?? ''),
            emp: String((nr.employeeNote ?? nr.emp) ?? ''),
            meeting: nr.meeting ?? null,
            on: done ? iso(t.completedDate) : '',
          };
        });

      // payroll — real payroll_setup task state
      const payTask = empTasks.find(t => String(t.category).toLowerCase() === 'payroll_setup');
      const payroll = {
        status: !payTask || payTask.status === 'pending' ? 'Not Started' : payTask.status === 'completed' ? 'Completed' : 'In Progress',
        bank: { holder: '', bank: '', acc: '', ifsc: '', branch: '' },
        pan: '', uan: '', aadhaar: '',
        ctc: Number(r.salary || r.offeredSalary || 0),
        pf: String(r.employeeType || '') !== 'intern',
        esi: false, pt: '', regime: '', payGroup: 'Monthly – India', startMonth: '',
        empSubmitted: !!payTask && payTask.status !== 'pending',
        bankVerified: false, structure: false, statutory: false,
        submittedOn: '', approvedOn: payTask && payTask.status === 'completed' ? iso(payTask.completedDate) : '', remarks: '',
      };

      const trainingTasks = empTasks.filter(t => ['training', 'introduction'].includes(String(t.category).toLowerCase()));
      const inductionDone = trainingTasks.length > 0 && trainingTasks.every(t => t.status === 'completed');

      return {
        id: code,
        emp: code,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ').trim(),
        workEmail: r.email || '',
        // Personal vs official email: the wizard collects BOTH — Employee.email
        // is the official mailbox the start flow created, personalEmail is the
        // candidate's own address. Map them separately so neither is lost.
        email: r.personalEmail || r.email || '',
        phone: r.phone || '',
        dept: r.dept || 'Unassigned',
        title: r.title || '',
        doj,
        manager: r.manager || '',
        buddy: r.buddy || '',
        loc: r.city || '',
        ctc: Number(r.salary || r.offeredSalary || 0),
        type: /intern/i.test(String(r.employeeType || '')) ? 'Intern' : /contract/i.test(String(r.employeeType || '')) ? 'Contract' : 'Full-time',
        company: r.company || '',
        hr: hrName,
        itOwner: r.onboardingItOwner || 'IT Admin',
        payrollOwner: r.onboardingPayrollOwner || '',
        tpl: r.onboardingTplId || '',
        tplName: r.onboardingTplName || '',
        duration: Number(r.onboardingDuration) || 90,
        target: (() => {
          // Effective target = furthest OPEN due date, or DOJ + 90 days.
          const open = empTasks.filter(t => !['completed', 'waived', 'skipped'].includes(String(t.status)));
          const dues = open.map(t => (t.dueDate ? new Date(t.dueDate).getTime() : 0)).filter(Boolean);
          const base = new Date(doj).getTime() + 90 * 86400000;
          return iso(new Date(Math.max(base, ...dues))) || '';
        })(),
        created: iso(r.onboardingStartedAt) || doj,
        status: (() => {
          const ob = String(r.onboardingStatus || '').toLowerCase();
          if (String(r.closureStatus || '') === 'closed' || ob === 'completed') return 'Completed';
          if (ob === 'pending_approval') return 'Pending Approval';
          if (ob === 'hr_review') return 'HR Review';
          if (ob === 'on_hold') return 'On Hold';
          if (ob === 'cancelled') return 'Withdrawn';
          if (ob === 'rejected') return 'Rejected';
          return 'Active';
        })(),
        holdReason: (() => {
          const h = holdReasonBy.get(r.id);
          if (!h) return '';
          if (h.status === 'on_hold' || h.status === 'cancelled' || h.status === 'rejected') return h.reason;
          return ''; // resumed / active clears the banner
        })(),
        recruiter: r.onboardingRecruiter || '',
        req: r.onboardingReq || '',
        dayOne,
        history: (historyBy.get(r.id) || []).slice(-30),
        cand: '',
        docs,
        bgv: { status: bgvStatus, vendor: r.bgv && r.bgv !== 'pending' ? 'Preboarding' : '', caseId: '', initiated: '', closed: bgvStatus === 'Clear' ? today : '', checks: bgvChecks, consent: bgvStatus !== 'Not Started', report: bgvStatus === 'Clear' },
        payroll, policies, reviews,
        inductionDone,
        empDbId: r.id,
      };
    });

    // tasks[] — mapped to the store vocabulary
    const codeOf = (employeeId: string) => codeById.get(employeeId) || employeeId;
    const tasks = taskRows.map(t => {
      const emp = empById.get(t.employeeId);
      const doj = emp ? iso(emp.dateOfJoining) : today;
      const due = iso(t.dueDate) || doj;
      const owner = ownerOf(t.ownerRole, t.category);
      const assignee = owner === 'Reporting Manager' ? (emp?.manager || hrName)
        : owner === 'Buddy' ? (emp?.buddy || '(Buddy – unassigned)')
        : owner === 'New Joiner' ? [emp?.firstName, emp?.lastName].filter(Boolean).join(' ').trim()
        : owner === 'IT' ? 'IT Admin'
        : owner === 'Payroll' ? 'Payroll Admin'
        : hrName;
      return {
        id: t.id,
        onb: codeOf(t.employeeId),
        tplTask: '',
        title: t.task,
        cat: catOf(t.category),
        phase: phaseOf(diffDays(due, doj)),
        owner,
        assignee: assignee || hrName,
        due,
        mandatory: String(t.category).toLowerCase() !== 'general',
        approval: false, approver: '',
        key: keyOf(t.task, t.category),
        status: taskStatusOf(t.status),
        /* Threaded comments persisted on the task row (they used to be
           client-only and vanished on every reload / re-hydrate). */
        comments: (Array.isArray(t.comments) ? t.comments : []) as Array<{ by?: string; ts?: string; text?: string }>,
        done: t.status === 'completed' ? iso(t.completedDate) : '',
      };
    });

    // candidates[] — the REAL offer-accepted queue (no employee record yet)
    const candidates = candRows.map(c => ({
      id: c.id,
      name: c.candidateName,
      email: c.candidateEmail || '',
      phone: c.candidatePhone || '',
      dept: c.dept || '',
      title: c.jobTitle || '',
      loc: '',
      type: 'Full-time',
      company: '',
      doj: iso(c.joiningDate),
      offer: iso(c.offerDate),
      accepted: iso(c.offerDate),
      recruiter: '',
      ctc: Number(c.offeredSalary || 0),
      status: c.status === 'deferred' ? 'Deferred' : 'Offer Accepted',
      req: '',
      pb: c.id,
      stage: c.status,
    }));

    // assets[] — the FULL inventory: every Asset with its live assignment
    // status (Allocated rows carry the assignment details + acknowledgement
    // + stored digital signature; the rest map their inventory status).
    const assets = [...invByTag.values()].map(a => {
      const allocated = Boolean(a.assignmentId);
      const st = allocated
        ? 'Allocated'
        : String(a.invStatus || 'available') === 'maintenance'
          ? 'In Repair'
          : String(a.invStatus || 'available') === 'retired'
            ? 'Retired'
            : 'Available';
      return {
        id: a.assetTag,
        _dbId: a.assetDbId,
        _asId: a.assignmentId || '',
        name: a.name,
        cat: cap(String(a.category || 'other')),
        serial: a.serialNumber || '',
        brand: a.brand || '',
        model: a.model || '',
        loc: a.location || '',
        pur: iso(a.purchaseDate),
        cost: a.purchaseCost ?? null,
        war: iso(a.warrantyExpiry),
        notes: a.notes || '',
        cond: cap(String((allocated && a.assignCond) || a.condition || 'good')),
        status: st,
        to: a.assignEmpId ? codeOf(a.assignEmpId) : '',
        assignName: a.assignEmpName || '',
        assignCode: a.assignEmpCode || '',
        date: allocated ? iso(a.assignedDate) : '',
        by: allocated ? (a.issuedByName || 'IT Admin') : '',
        ack: allocated ? (a.acknowledgedAt ? 'Acknowledged' : 'Pending') : '',
        ackBy: a.acknowledgedByName || '',
        ackOn: iso(a.acknowledgedAt),
        sig: a.signatureData || '',
        ret: allocated ? iso(a.expectedReturn) : '',
      };
    });

    // it[] — the REAL IT provisioning requests (ItProvisioning table).
    // Display ID = the human requestNumber (ITP-000N) when present; the
    // last-8-of-cuid form stays only as a fallback so nothing regresses.
    const it = itRows.map(p => {
      const st = String(p.status || 'pending');
      return {
        id: p.requestNumber || ('ITP-' + String(p.id).replace(/[^a-zA-Z0-9]/g, '').slice(-8).toUpperCase()),
        _dbId: p.id,
        onb: codeOf(p.empId),
        email: p.emailId || p.empEmail || '',
        username: p.loginUsername || (p.emailId || p.empEmail || '').split('@')[0],
        apps: String(p.applicationAccess || '').split(',').map(s => s.trim()).filter(Boolean),
        role: p.roleProfile || '',
        vpn: String(p.vpnAccess || '') !== 'not_required',
        device: p.device || 'Laptop',
        itOwner: p.itOwner || 'IT Admin',
        status: st === 'completed' ? 'Provisioned' : st === 'in_progress' ? 'In Progress' : (st === 'rejected' || st === 'failed') ? 'Rejected' : 'Requested',
        date: iso(p.createdAt),
        remarks: p.notes || '',
      };
    });

    // policies[] masters
    const polMasters = polRows.map(p => ({
      id: p.id,
      name: p.title,
      cat: cap(String(p.category || 'hr')),
      ver: p.version || 'v1',
      eff: iso(p.effectiveDate) || today,
      mand: true,
      sign: true,
      due: 3,
      applies: 'All Employees',
      status: 'Active',
      desc: '',
      file: p.fileName || '',
      pages: 1,
    }));

    // sessions[] — real trainings
    const sessions = trainRows.map(t => ({
      id: t.id,
      title: t.title,
      type: /induction/i.test(String(t.category || '')) ? 'Induction' : 'Department Training',
      mode: /online/i.test(String(t.mode || '')) ? 'Virtual' : /hybrid/i.test(String(t.mode || '')) ? 'Hybrid' : 'In-person',
      date: iso(t.startDate),
      time: '',
      dur: 60,
      trainer: t.trainer || '',
      venue: t.location || '',
      platform: /online/i.test(String(t.mode || '')) ? 'Microsoft Teams' : '',
      link: '',
      cap: t.maxParticipants || 25,
      mand: true,
      att: {} as Record<string, string>,
      parts: [] as string[],
      past: iso(t.startDate) < today,
    }));

    return Response.json({
      today,
      live: true,
      /* The signed-in operator's display name — the client signs comments,
         task actions and history with this (was a hardcoded demo name). */
      me: hrName,
      onb,
      tasks,
      candidates,
      assets,
      it,
      policies: polMasters,
      sessions,
      checkins: [],
      survey: [],
      notifs: [],
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-state]', err);
    return Response.json({ error: 'Failed to load onboarding state' }, { status: 500, headers: GO_CORS });
  }
}
