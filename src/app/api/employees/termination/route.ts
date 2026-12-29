/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle, raw SQL rows and lifecycle JSON payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import { resolveTierApprovers } from '@/lib/approverResolve';
import { loadActiveWorkflowTiers } from '@/lib/approvalScopes';
/* BUG_310 — readable running request numbers per tenant (TERM-001 …) */
import { nextRequestNumber } from '@/lib/request-numbering';
import { canEditEmployeeRecords } from '@/lib/roleAccess';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };
const defaults = { enabled: true, allowedRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'], notificationRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'], finalStatus: 'terminated', deactivateAccount: true, finalSettlementRequired: true, notifyReportingManager: true };
export async function OPTIONS() { return NextResponse.json({}, { headers }); }
let schemaReady: Promise<void> | null = null;
async function schema(db: any) { const ss = [
  `CREATE TABLE IF NOT EXISTS "Termination" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "terminationType" TEXT, "terminationDate" TIMESTAMP(3), "lastWorkingDate" TIMESTAMP(3), "noticePeriodServed" BOOLEAN NOT NULL DEFAULT false, "reasonCategory" TEXT, "detailedReason" TEXT, "assetsToReturn" TEXT, "finalSettlementRequired" BOOLEAN NOT NULL DEFAULT true, "status" TEXT NOT NULL DEFAULT 'pending', "submittedById" TEXT, "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "rejectionReason" TEXT, "decisionDate" TIMESTAMP(3), "settlementStatus" TEXT, "settlementAmount" NUMERIC, "settlementDeductions" NUMERIC, "clearanceStatus" TEXT, "approvalHistory" JSONB, "notificationHistory" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "Termination_pkey" PRIMARY KEY ("id"))`,
  `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "settlementStatus" TEXT`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "settlementAmount" NUMERIC`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "settlementDeductions" NUMERIC`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "clearanceStatus" TEXT`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`, /* BUG_487 — persisted approval tiers + exit checklist */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "approvalTiers" JSONB`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "exitChecklist" JSONB`, /* BUG_310 — readable display number (TERM-nnn); the cuid-style id stays the DB key */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`, /* BUG_311 — evidence attachment name the form already collects */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "attachmentName" TEXT`, /* HRMS_BUG_298 — employee-requested revocation (status / reason / requestedAt / decision) */ `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "revokeRequest" JSONB`, `CREATE INDEX IF NOT EXISTS "Termination_employeeId_idx" ON "Termination"("employeeId")`, `CREATE INDEX IF NOT EXISTS "Termination_status_idx" ON "Termination"("status")`]; for (const s of ss) { try { await db.$executeRawUnsafe(s); } catch {} } }
async function ensureSchema(db: any) { if (!schemaReady) schemaReady = schema(db).catch(() => undefined); await schemaReady; }
async function session(request: Request, db: any) { const token = getTokenFromHeaders(request); if (!token) return null; const decoded = await verifyToken(token); if (!decoded) return null; const lifecycle = await loadEmployeeSetting(db, request, 'employee_termination_config', defaults); return { decoded, lifecycle: { ...defaults, ...lifecycle } }; }

/* BUG_487 — tolerate JSONB cells that arrive as strings (raw driver variance) */
const pj = (v: unknown) => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return null; } };

/* BUG_310 — lazily give legacy rows a readable number: every row with a NULL
   requestNo draws the next TERM-nnn, oldest first, so the running numbers
   follow submission order. The column is created here because GET does not
   run the full ensureSchema (mirrors the [id] route's column guard). */
async function backfillRequestNos(db: any, tenantId: string | null | undefined): Promise<void> {
  try {
    await db.$executeRawUnsafe(`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`);
    const missing = (await db.$queryRawUnsafe(`SELECT "id" FROM "Termination" WHERE "requestNo" IS NULL ORDER BY "createdAt" ASC LIMIT 200`) as any[]) || [];
    for (const row of missing) {
      const requestNo = await nextRequestNumber(db, tenantId || null, 'termination');
      await db.$executeRawUnsafe(`UPDATE "Termination" SET "requestNo"=$1 WHERE "id"=$2 AND "requestNo" IS NULL`, requestNo, String(row.id));
    }
  } catch { /* numbering stays unassigned — the UI falls back to the record id */ }
}

export async function GET(request: Request) {
  const db = await getDb(request); const token = getTokenFromHeaders(request); const decoded = token ? await verifyToken(token) : null; if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers }); const u = new URL(request.url);
  // Fresh tenant DBs have no "Termination" table until the first POST — the
  // list GET must create it too (it returned 500 / an empty picker otherwise).
  await ensureSchema(db);
  // The termination register (every employee's separation records) is HR-only —
  // a plain employee must never list it (own notice is served by [id] / the
  // notice page with an own-record check).
  const listRole = String((decoded as any).role || 'employee').toLowerCase();
  if (!canEditEmployeeRecords(listRole)) {
    return NextResponse.json({ error: 'Only HR / admins can view the termination register' }, { status: 403, headers });
  }
  /* BUG_314 / HRMS_BUG_569 / HRMS_BUG_577 / HRMS_BUG_578 — Select Employee list
     for the termination form: only ACTIVE employees (status active / on_leave,
     lifecycle active, DOJ <= today) with no pending / approved / completed
     termination or resignation in flight, de-duplicated
     by employee code, searchable by name / ID (partial, case-insensitive).
     Each row carries the snapshot the form shows: department, designation,
     reporting manager, branch, joining date, tenure, employment status (probation),
     pending requests and asset count. */
  if (u.searchParams.get('selectEmployees') === '1') {
    try {
      const q = String(u.searchParams.get('q') || '').trim();
      // The Resignation table is also created lazily — skip that exclusion on a
      // tenant DB that does not have it yet instead of failing the whole picker.
      let resignationClause = '';
      try {
        const reg = (await db.$queryRawUnsafe(`SELECT to_regclass('"Resignation"') AS r`)) as Array<{ r: string | null }>;
        if (reg?.[0]?.r) resignationClause = `AND NOT EXISTS (SELECT 1 FROM "Resignation" rs WHERE rs."employeeId" = e."id" AND rs."status" IN ('pending','pending_approval','approved','notice_period','completed'))`;
      } catch { /* no Resignation table yet */ }
      const rows = (await db.$queryRawUnsafe(
        `SELECT e."id", e."firstName", e."lastName", e."employeeId" AS "code", e."status", e."employeeStatus", e."dateOfJoining",
                d."name" AS "department", des."title" AS "designation", b."name" AS "branch",
                mgr."firstName" AS "mgrFirstName", mgr."lastName" AS "mgrLastName"
           FROM "Employee" e
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" des ON des."id" = e."designationId"
           LEFT JOIN "Branch" b ON b."id" = e."branchId"
           LEFT JOIN "Employee" mgr ON mgr."id" = e."reportingManagerId"
          WHERE e."status" IN ('active','on_leave')
            AND (e."lifecycleStatus" IS NULL OR e."lifecycleStatus" = 'active')
            AND e."dateOfJoining" IS NOT NULL AND e."dateOfJoining" <= NOW()
            AND NOT EXISTS (SELECT 1 FROM "Termination" t WHERE t."employeeId" = e."id" AND t."status" IN ('pending','approved','processing','completed'))
            ${resignationClause}
            AND ($1::text = '' OR e."firstName" ILIKE '%' || $1 || '%' OR e."lastName" ILIKE '%' || $1 || '%' OR CONCAT(e."firstName", ' ', e."lastName") ILIKE '%' || $1 || '%' OR e."employeeId" ILIKE '%' || $1 || '%')
          ORDER BY e."firstName" ASC, e."lastName" ASC LIMIT 500`,
        q,
      )) as any[];
      // Pending requests (transfer / promotion in flight) and asset count are
      // best-effort side lookups so a tenant DB without one of those tables
      // never empties the whole picker.
      const ids = rows.map((r) => String(r.id)).filter(Boolean);
      const pendingByEmp = new Map<string, number>();
      const assetsByEmp = new Map<string, number>();
      if (ids.length) {
        for (const [table, statuses] of [["Transfer", ['pending','pending_approval','approved']], ["Promotion", ['pending','pending_approval','approved']]] as const) {
          try {
            const prs = (await db.$queryRawUnsafe(`SELECT "employeeId", COUNT(*)::int AS c FROM "${table}" WHERE "employeeId" = ANY($1::text[]) AND "status" = ANY($2::text[]) GROUP BY "employeeId"`, ids, statuses)) as any[];
            for (const x of prs) pendingByEmp.set(String(x.employeeId), (pendingByEmp.get(String(x.employeeId)) || 0) + Number(x.c));
          } catch { /* table absent on this tenant — optional */ }
        }
        try {
          const assets = (await db.$queryRawUnsafe(`SELECT "employeeId", COUNT(*)::int AS c FROM "AssetAssignment" WHERE "employeeId" = ANY($1::text[]) AND "status" <> 'returned' GROUP BY "employeeId"`, ids)) as any[];
          for (const x of assets) assetsByEmp.set(String(x.employeeId), Number(x.c));
        } catch { /* assets optional */ }
      }
      const seen = new Set<string>(); const employees: any[] = [];
      const now = Date.now();
      for (const r of rows) {
        const code = String(r.code || '');
        if (code && seen.has(code)) continue; // BUG_314 — de-duplicate by employee ID
        if (code) seen.add(code);
        const doj = r.dateOfJoining ? new Date(r.dateOfJoining) : null;
        let tenure = '';
        if (doj && !isNaN(doj.getTime())) {
          const months = Math.max(0, Math.floor((now - doj.getTime()) / (365.25 * 24 * 3600 * 1000 / 12)));
          const y = Math.floor(months / 12); const m = months % 12;
          tenure = y ? `${y} yr${y > 1 ? 's' : ''}${m ? ` ${m} mo` : ''}` : `${m} mo`;
        }
        employees.push({
          id: String(r.id), employeeId: code, name: `${r.firstName || ''} ${r.lastName || ''}`.trim(),
          status: r.status || 'active', employeeStatus: r.employeeStatus || null,
          department: r.department || '—', designation: r.designation || '—', branch: r.branch || null,
          reportingManager: r.mgrFirstName || r.mgrLastName ? `${r.mgrFirstName || ''} ${r.mgrLastName || ''}`.trim() : null,
          dateOfJoining: r.dateOfJoining, tenure,
          pendingRequests: pendingByEmp.get(String(r.id)) || 0, assetCount: assetsByEmp.get(String(r.id)) || 0,
        });
      }
      return NextResponse.json({ employees }, { headers });
    } catch (e) {
      console.warn('[Termination GET] selectEmployees failed:', e);
      return NextResponse.json({ employees: [] }, { headers });
    }
  }
  /* BUG_310 — legacy rows get their TERM-nnn on first list read (oldest first) */
  await backfillRequestNos(db, (decoded as any).tenantId);
  const conditions: string[] = []; const params: any[] = [];
  for (const [key, col] of [['status','status'], ['employeeId','employeeId']] as const) { const value = u.searchParams.get(key); if (value) { params.push(value); conditions.push(`r."${col}"=$${params.length}`); } }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.$queryRawUnsafe(`SELECT r.*,e."firstName" AS "empFirstName",e."lastName" AS "empLastName",e."employeeId" AS "empCode",d."name" AS "deptName",des."title" AS "desgTitle" FROM "Termination" r LEFT JOIN "Employee" e ON e."id"=r."employeeId" LEFT JOIN "Department" d ON d."id"=e."departmentId" LEFT JOIN "Designation" des ON des."id"=e."designationId" ${where} ORDER BY r."createdAt" DESC`, ...params) as any[];
  return NextResponse.json({ terminations: rows.map(r => ({ ...r, requestNo: r.requestNo || null, employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown', employeeCode: r.empCode || '—', department: r.deptName || '—', designation: r.desgTitle || '—', finalSettlementRequired: r.finalSettlementRequired === true, approvalHistory: pj(r.approvalHistory), approvalTiers: pj(r.approvalTiers), exitChecklist: pj(r.exitChecklist), revokeRequest: pj(r.revokeRequest) })) }, { headers });
}

export async function POST(request: Request) { const db = await getDb(request); const s = await session(request, db); if (!s) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers }); const { decoded, lifecycle } = s; if (!lifecycle.enabled) return NextResponse.json({ error: 'Terminations are disabled in Employee Settings' }, { status: 409, headers }); if (!(lifecycle.allowedRoles || defaults.allowedRoles).includes(decoded.role as string)) return NextResponse.json({ error: 'Only administrators can submit employee terminations' }, { status: 403, headers }); await ensureSchema(db); const body = await request.json(); const { employeeId, terminationType, terminationDate, lastWorkingDate, noticePeriodServed, reasonCategory, detailedReason, assetsToReturn, finalSettlementRequired } = body; /* HRMS_BUG_564 — termination type must come from the Involuntary list of the exit-reason master (clean list: Performance, Misconduct, Redundancy / Restructuring, Absconding, Non-performance during probation, Other + HR's own involuntary entries); voluntary resignation grounds and 'Unknown' are rejected server-side */ let finalTerminationType = String(terminationType || '').trim(); try { const { validateExitReason, matchExitReason } = await import('@/lib/exit-reasons'); const masterItems = await db.employeeMasterItem.findMany({ where: { type: 'exit_reason', status: 'active' }, select: { name: true, code: true, extra: true, status: true }, take: 200 }).catch(() => []) as Array<{ name: string; code: string | null; extra: string | null; status: string | null }>; const denyType = validateExitReason('termination', finalTerminationType, masterItems); if (denyType) return NextResponse.json({ error: denyType }, { status: 400, headers }); finalTerminationType = matchExitReason(masterItems, finalTerminationType) || finalTerminationType; } catch (typeErr) { console.warn('[Termination POST] exit-type validation skipped (non-fatal):', typeErr); if (!finalTerminationType || ['unknown', 'n/a', 'none'].includes(finalTerminationType.toLowerCase())) return NextResponse.json({ error: 'Termination type is required' }, { status: 400, headers }); } if (!employeeId) return NextResponse.json({ error: 'Employee ID is required' }, { status: 400, headers }); if (!terminationDate) return NextResponse.json({ error: 'Termination Date is required' }, { status: 400, headers }); if (lastWorkingDate && new Date(lastWorkingDate) < new Date(terminationDate)) return NextResponse.json({ error: 'Last Working Date cannot be earlier than the Termination Date.' }, { status: 400, headers }); /* termination: remove Last Working Day field + revoke flow — the form no longer collects a separate last working day; the data model keeps the column, so every reader (lists, letters, exit sweep, account deactivation) still gets a date: default it to the termination date. */ const effectiveLastWorkingDate = lastWorkingDate || terminationDate; const { sanitizeMultiLineText } = await import('@/lib/sanitize'); const reason = sanitizeMultiLineText(detailedReason, 5000); const assets = sanitizeMultiLineText(Array.isArray(assetsToReturn) ? assetsToReturn.join(', ') : assetsToReturn, 500); const emp = (await db.$queryRawUnsafe(`SELECT e.*,u."id" AS "userId" FROM "Employee" e LEFT JOIN "User" u ON u."id"=e."userId" WHERE e."id"=$1 LIMIT 1`, employeeId) as any[])[0]; if (!emp) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers }); /* HRMS_BUG_571 — a separated record (terminated / resigned / inactive / relieved, or an exited lifecycle) can never receive a new termination */ if (['terminated','inactive','resigned','relieved'].includes(String(emp.status || '').toLowerCase()) || String(emp.lifecycleStatus || '').toLowerCase() === 'exited') return NextResponse.json({ error: 'Employee is already inactive, resigned or terminated' }, { status: 400, headers }); /* Employee Module rules - Onboarding & Separation settings (DB-backed) */ let exitInterviewRequired = false; try { const sepTenantId = (decoded as any).tenantId; if (sepTenantId) { const sepRules = await getEmpModuleRules(db as any, sepTenantId); exitInterviewRequired = String(sepRules.onboardingSeparation.exitInterview || '').toLowerCase() === 'mandatory'; const dob = emp.dateOfBirth ? new Date(emp.dateOfBirth) : null; if (dob && !isNaN(dob.getTime()) && sepRules.onboardingSeparation.retirementAge > 0) { const age = Math.floor((Date.now() - dob.getTime()) / (365.25 * 24 * 3600 * 1000)); if (age >= sepRules.onboardingSeparation.retirementAge && !/retire/i.test(String(terminationType || ''))) { return NextResponse.json({ error: `Employee is ${age} years old - at or above the retirement age (${sepRules.onboardingSeparation.retirementAge}) configured in Onboarding & Separation settings. Use the Retirement separation type.` }, { status: 400, headers }); } } if (sepRules.loginCredentials.disableOnLWD) { /* approval flow deactivates the account when disableOnLWD is set */ } } } catch (sepErr) { console.warn('[Termination POST] separation rules check failed (non-fatal):', sepErr); } const duplicate = (await db.$queryRawUnsafe(`SELECT 1 FROM "Termination" WHERE "employeeId"=$1 AND "status" IN ('pending','approved','processing') LIMIT 1`, employeeId) as any[])[0]; if (duplicate) return NextResponse.json({ error: 'An active termination request already exists for this employee.' }, { status: 409, headers }); const id = `term-${Date.now()}-${Math.random().toString(36).slice(2,8)}`; const userId = decoded.userId as string; const settlement = finalSettlementRequired === undefined ? lifecycle.finalSettlementRequired : Boolean(finalSettlementRequired); /* BUG_513 — honest workflow gate: no auto-seed. Termination must be configured (and Active) in Approval Workflow Settings before a request can start; the configured tiers are snapshotted onto the row so the records page and the [id] gate match. */ const wfTenantId = String((decoded as any).tenantId || ''); const wfTiers = wfTenantId ? await loadActiveWorkflowTiers(db as unknown as Record<string, unknown>, wfTenantId, 'termination').catch(() => null) : null; if (!wfTiers || !wfTiers.length) return NextResponse.json({ error: 'Termination workflow is not configured - set it up in Approval Workflow Settings' }, { status: 409, headers }); const tierList = wfTiers; /* BUG_310 — readable running number for every user-facing surface; the cuid-style id stays the DB key */ const requestNo = await nextRequestNumber(db, wfTenantId || null, 'termination'); const attachmentName = body.evidenceFileName ? String(body.evidenceFileName).slice(0, 255) : null; await db.$executeRawUnsafe(`INSERT INTO "Termination" ("id","requestNo","employeeId","terminationType","terminationDate","lastWorkingDate","noticePeriodServed","reasonCategory","detailedReason","assetsToReturn","finalSettlementRequired","status","submittedById","settlementStatus","clearanceStatus","approvalHistory","notificationHistory","approvalTiers","attachmentName") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',$12,$13,$14,$15::jsonb,$16::jsonb,$17::jsonb,$18)`, id, requestNo, employeeId, finalTerminationType || null, new Date(terminationDate), new Date(effectiveLastWorkingDate), Boolean(noticePeriodServed), reasonCategory || null, reason || null, assets || null, settlement, userId, settlement ? 'pending_payroll_review' : 'not_required', assets ? 'pending' : 'not_required', JSON.stringify([{ action: 'submitted', userId, at: new Date().toISOString() }]), JSON.stringify([]), JSON.stringify(tierList), attachmentName); const tenantId = (decoded as any).tenantId; if (tenantId) { /* BUG_513 — notify the resolved tier-1 approvers; fall back to the configured notification roles only when the resolution is empty */ let notifyUsers: { id: string; email: string | null }[] = []; try { const t1 = await resolveTierApprovers(db as unknown as Record<string, unknown>, tierList[0], employeeId); if (t1.userIds.length) notifyUsers = await db.user.findMany({ where: { id: { in: t1.userIds }, status: 'active' }, select: { id: true, email: true } }).catch(() => []); } catch {} if (!notifyUsers.length) notifyUsers = await db.user.findMany({ where: { tenantId, role: { in: lifecycle.notificationRoles || defaults.notificationRoles }, status: 'active' }, select: { id: true, email: true } }).catch(() => []); for (const u of notifyUsers) { /* BUG_310/BUG_313 — reference the readable number, never the raw id */ const n = await createNotification({ tenantId, userId: u.id, title: 'Termination Request Pending Approval', message: `Termination request ${requestNo} is pending approval.`, type: 'warning', category: 'employee_lifecycle', link: '/employees/termination' }).catch(() => null); if (n?.id && u.email) await sendNotificationEmail(db, tenantId, n, u.email, 'Termination Request Pending Approval', `<p>Termination request ${requestNo} is pending approval.</p>`).catch(() => {}); } } try { await db.auditLog.create({ data: { userId, action: 'CREATE_TERMINATION_REQUEST', module: 'employees', details: `Termination request ${requestNo} submitted for ${employeeId}` } }); } catch {} return NextResponse.json({ success: true, message: `Termination request ${requestNo} submitted and is pending approval.`, exitInterviewRequired, termination: { id, requestNo, employeeId, terminationType: finalTerminationType, status: 'pending', terminationDate, lastWorkingDate: effectiveLastWorkingDate } }, { status: 201, headers }); }
