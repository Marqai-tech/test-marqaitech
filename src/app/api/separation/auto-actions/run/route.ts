/**
 * Exit Auto-actions runner — Notice Period Tracker (BUG_541)
 *
 *   POST|GET /api/separation/auto-actions/run[?secret=<CRON_SECRET>]
 *
 *   Admin JWT   → runs for the caller's tenant only (triggered by the tracker)
 *   CRON secret → sweeps every active tenant (daily cron / manual trigger)
 *
 * For every approved resignation the tenant's auto-actions (Setting
 * employee/exit_auto_actions, merged with the per-exit override on the row) are
 * applied, each once and logged on the row (Resignation.autoRun JSONB):
 *
 *   1. remindOwners    — notify the configured step owners when a clearance
 *                        step is due within N days (default 2) or overdue
 *   2. itRevocation     — on the last working day: notify IT/HR and deactivate
 *                        the login (Login Credentials > disable on LWD)
 *   3. startFnf        — once every clearance step is done, create the pending
 *                        Full & Final settlement record
 *   4. raiseBackfill   — once the exit is approved, raise a Replacement
 *                        requisition in Recruitment for the same position
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPlatformDb, getDbForTenantById } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification } from '@/lib/notifications';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import {
  clearanceStatusOf,
  effectiveExitAutoActions,
  matchStepOwnerUsers,
  normalizeExitAutoActions,
  parseExitAutoRunLog,
  parseExitChecklist,
  parseJsonObject,
  addUtcDays,
  EXIT_AUTO_ACTIONS_KEY,
  EXIT_AUTO_ACTIONS_DEFAULT,
  RESIGNATION_SYNC_STATEMENTS,
} from '@/lib/notice-period';
import type { ExitAutoActions, ExitAutoRunLog, ExitChecklistStep } from '@/lib/notice-period';

const CRON_SECRET = process.env.CRON_SECRET || '3boxes-hrms-cron-2026';
const RUN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'manager'];
const DAY_MS = 86400000;

function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() { return NextResponse.json({}, { headers: cors() }); }

function utcDay(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function todayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function fmtDay(v: string | Date | null | undefined): string {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

interface ExitRow {
  id: string;
  employeeId: string;
  employeeName: string | null;
  employeeCode: string | null;
  designation: string | null;
  department: string | null;
  status: string;
  resignationDate: string | null;
  lastWorkingDate: string | null;
  exitChecklist: unknown;
  autoActions: unknown;
  autoRun: unknown;
  reportingManagerId: string | null;
  employeeUserId: string | null;
  companyId: string | null;
  branchId: string | null;
  departmentId: string | null;
  designationId: string | null;
  employeeType: string | null;
  desigTitle: string | null;
}

interface OwnerRow {
  employeeId: string;
  userId: string | null;
  role: string | null;
  designation: string | null;
  department: string | null;
}

async function readTenantDefaults(db: any, tenantId: string | null): Promise<ExitAutoActions> {
  if (!tenantId) return { ...EXIT_AUTO_ACTIONS_DEFAULT };
  try {
    const row = await db.setting.findFirst({ where: { category: 'employee', key: EXIT_AUTO_ACTIONS_KEY, tenantId } });
    if (!row) return { ...EXIT_AUTO_ACTIONS_DEFAULT };
    return normalizeExitAutoActions(JSON.parse(row.value));
  } catch {
    return { ...EXIT_AUTO_ACTIONS_DEFAULT };
  }
}

async function generateRequisitionId(db: any): Promise<string> {
  try {
    const lastReq = await db.requisition.findFirst({ orderBy: { createdAt: 'desc' }, select: { requisitionId: true } });
    let nextNum = 1;
    if (lastReq?.requisitionId) {
      const match = String(lastReq.requisitionId).match(/REQ-(\d+)/);
      if (match) nextNum = parseInt(match[1], 10) + 1;
    }
    return `REQ-${nextNum.toString().padStart(4, '0')}`;
  } catch {
    return `REQ-${Date.now().toString().slice(-6)}`;
  }
}

/** Employment-type label used by Requisition.employmentType. */
function requisitionEmploymentType(employeeType: string | null): string {
  const v = String(employeeType || '').toLowerCase().replace(/[\s_-]+/g, '-');
  if (['full-time', 'part-time', 'contract', 'internship'].includes(v)) return v;
  if (v === 'full_time' || v === 'permanent') return 'full-time';
  if (v === 'part_time') return 'part-time';
  if (v === 'intern' || v === 'internship') return 'internship';
  if (v === 'contract' || v === 'consultant') return 'contract';
  return 'full-time';
}

/**
 * BUG_541 (4) — raise a backfill (Replacement) requisition in Recruitment for
 * the exiting employee's position. Returns the requisition id, or null when the
 * employee has no company/department (the requisition needs both) or one
 * already exists for this employee.
 */
async function raiseBackfill(db: any, row: ExitRow): Promise<string | null> {
  const existing = (await db.$queryRawUnsafe(
    `SELECT "id" FROM "Requisition" WHERE "replacementEmployeeId"=$1 LIMIT 1`,
    row.employeeId,
  ).catch(() => []) as Array<{ id: string }>);
  if (existing.length) return existing[0].id;
  if (!row.companyId || !row.departmentId) return null;
  try {
    for (const sql of [
      `ALTER TABLE "Requisition" ADD COLUMN IF NOT EXISTS "positionTitle" TEXT`,
      `ALTER TABLE "Requisition" ADD COLUMN IF NOT EXISTS "reason" TEXT`,
    ]) {
      try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
    }
    const id = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const requisitionId = await generateRequisitionId(db);
    const lwd = row.lastWorkingDate ? new Date(row.lastWorkingDate) : null;
    const expectedJoining = lwd && !isNaN(lwd.getTime()) ? addUtcDays(lwd, 30) : null;
    const managerUser = row.reportingManagerId
      ? ((await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id"=$1 LIMIT 1`, row.reportingManagerId).catch(() => []) as Array<{ userId: string | null }>))[0]?.userId || null
      : null;
    const title = row.desigTitle || row.designation || 'Backfill position';
    await db.$executeRawUnsafe(
      `INSERT INTO "Requisition" ("id","requisitionId","companyId","branchId","departmentId","designationId","hiringManagerId",
         "positionType","replacementEmployeeId","numberOfOpenings","employmentType","priority","expectedJoiningDate",
         "approvalStatus","status","positionTitle","reason","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,'replacement',$8,1,$9,'high',$10,'pending','open',$11,$12,NOW(),NOW())`,
      id, requisitionId, row.companyId, row.branchId || null, row.departmentId, row.designationId || null, managerUser,
      row.employeeId, requisitionEmploymentType(row.employeeType),
      expectedJoining ? expectedJoining.toISOString() : null,
      title,
      `Backfill for ${row.employeeName || row.employeeCode || row.employeeId} — resignation approved, LWD ${fmtDay(row.lastWorkingDate)}`,
    );
    try {
      await db.auditLog.create({ data: { userId: null, action: 'AUTO_BACKFILL_REQUISITION', module: 'requisitions', details: `Raised backfill requisition ${requisitionId} for ${row.employeeCode || row.employeeId} (resignation ${row.id})` } });
    } catch { /* non-critical */ }
    return id;
  } catch (err) {
    console.warn('[ExitAutoActions] backfill failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** BUG_541 (2) — IT access revocation on the last working day. */
async function revokeItAccess(db: any, tenantId: string, row: ExitRow, notify: (uid: string, title: string, message: string, type: 'info' | 'warning' | 'error') => Promise<void>, disableOnLwd: boolean, itUsers: string[]): Promise<void> {
  const name = row.employeeName || row.employeeCode || row.employeeId;
  const hrUsers = (await db.user.findMany({ where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin', 'admin'] }, status: 'active' }, select: { id: true }, take: 10 }).catch(() => []) as Array<{ id: string }>).map((u) => u.id);
  const recipients = new Set<string>([...itUsers, ...hrUsers]);
  if (row.employeeUserId) recipients.add(row.employeeUserId);
  for (const uid of recipients) {
    await notify(uid, 'IT access revocation due — last working day', `${name}${row.employeeCode ? ` (${row.employeeCode})` : ''} is on the last working day today (${fmtDay(row.lastWorkingDate)}). Disable email, system and asset access per the exit checklist.`, 'warning');
  }
  let deactivated = false;
  if (disableOnLwd && row.employeeUserId) {
    try {
      await db.$executeRawUnsafe(`UPDATE "User" SET "status"='inactive',"updatedAt"=NOW() WHERE "id"=$1`, row.employeeUserId);
      deactivated = true;
    } catch { /* non-critical */ }
  }
  try {
    await db.auditLog.create({ data: { userId: null, action: 'EXIT_IT_ACCESS_REVOKED', module: 'employees', details: JSON.stringify({ resignationId: row.id, employeeId: row.employeeId, lastWorkingDate: row.lastWorkingDate, loginDeactivated: deactivated }) } });
  } catch { /* non-critical */ }
}

/** BUG_541 (3) — start F&F once every clearance step is done. */
async function startFnf(db: any, tenantId: string, row: ExitRow, notify: (uid: string, title: string, message: string, type: 'info' | 'warning' | 'error') => Promise<void>): Promise<string | null> {
  try {
    const existing = await db.fNFCalculation.findFirst({ where: { employeeId: row.employeeId }, select: { id: true } });
    if (existing) return existing.id;
    const created = await db.fNFCalculation.create({
      data: {
        employeeId: row.employeeId,
        status: 'pending',
        remarks: 'Auto-started by exit auto-actions — every clearance step is done',
        lwdDate: row.lastWorkingDate ? new Date(row.lastWorkingDate) : null,
        clearanceCleared: true,
      },
    });
    const payrollUsers = (await db.user.findMany({ where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin', 'admin', 'finance_admin'] }, status: 'active' }, select: { id: true }, take: 10 }).catch(() => []) as Array<{ id: string }>).map((u) => u.id);
    for (const uid of payrollUsers) {
      await notify(uid, 'F&F started — clearance complete', `${row.employeeName || row.employeeCode || row.employeeId}: all clearance steps are done. A pending Full & Final settlement was created (${created.id}).`, 'info');
    }
    return created.id;
  } catch (err) {
    console.warn('[ExitAutoActions] F&F start failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/* Row shape read by the termination sweep (finalizeDueTerminations). */
type TermSweepRow = { id: string; requestNo: string | null; terminationDate: string; lastWorkingDate: string | null; status: string; employeeId: string; employeeUserId: string | null; lifecycleStatus: string | null; empStatus: string; userStatus: string | null };

/** Structural DB shape the termination sweep needs (raw SQL + the few Prisma delegates). */
type TermSweepDb = {
  $executeRawUnsafe: (sql: string, ...p: unknown[]) => Promise<unknown>;
  $queryRawUnsafe: (sql: string, ...p: unknown[]) => Promise<unknown>;
  setting: { findFirst: (a: Record<string, unknown>) => Promise<{ value?: string | null } | null> };
  employeeLifecycleHistory: { create: (a: { data: Record<string, unknown> }) => Promise<unknown> };
  auditLog: { create: (a: { data: Record<string, unknown> }) => Promise<unknown> };
  user: { findMany: (a: Record<string, unknown>) => Promise<Array<{ id: string }>> };
};

/**
 * HRMS_BUG_571 / HRMS_BUG_579 — termination finalization on the effective date.
 *
 * The approval path finalizes a termination only when the effective date is
 * already reached; a FUTURE date left the employee Active until this sweep
 * runs. For every approved termination whose effective (termination) date has
 * arrived:
 *   1. Employee.status → finalStatus (terminated by tenant config), employeeStatus
 *      → the same value, lifecycleStatus → 'exited' (+ lifecycle history row):
 *      the employee drops out of the transfer / promotion / probation /
 *      termination / approval queues and every active-employee dropdown.
 *   2. Termination.status → 'completed' (approval history notes the finalize).
 *   3. Login deactivated at the END of the last working day when
 *      "Disable login on Last Working Day" is on (the account stays usable on
 *      the LWD itself).
 */
async function finalizeDueTerminations(db: TermSweepDb, tenantId: string, loginRules: { disableOnLwd: boolean }): Promise<{ finalized: number; deactivated: number }> {
  const out = { finalized: 0, deactivated: 0 };
  const notify = async (uid: string, title: string, message: string, type: 'info' | 'warning' | 'error') => {
    if (!uid || !tenantId) return;
    await createNotification({ tenantId, userId: uid, title, message, type, category: 'workflow', link: '/employees/termination' }).catch(() => null);
  };
  let finalStatus = 'terminated';
  let deactivateAccount = true;
  try {
    const cfg = await db.setting.findFirst({ where: { tenantId, category: 'employee', key: 'employee_termination_config' } });
    if (cfg?.value) {
      const parsed = JSON.parse(cfg.value);
      if (parsed && typeof parsed.finalStatus === 'string' && parsed.finalStatus) finalStatus = parsed.finalStatus;
      if (parsed && typeof parsed.deactivateAccount === 'boolean') deactivateAccount = parsed.deactivateAccount;
    }
  } catch { /* defaults stand */ }

  for (const sql of [`ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`, `ALTER TABLE "Termination" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`]) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
  const rows = (await db.$queryRawUnsafe(
    `SELECT t."id", t."requestNo", t."terminationDate", t."lastWorkingDate", t."status",
            e."id" AS "employeeId", e."userId" AS "employeeUserId", e."lifecycleStatus", e."status" AS "empStatus",
            u."status" AS "userStatus", e."employeeStatus"
       FROM "Termination" t
       JOIN "Employee" e ON e."id" = t."employeeId"
       LEFT JOIN "User" u ON u."id" = e."userId"
      WHERE t."terminationDate" IS NOT NULL AND t."terminationDate" <= NOW()
        -- termination revoke flow: ONLY approved / completed rows are finalized here; a 'revoked'
        -- request (status 'revoked') must never be swept, even when its date has passed
        AND t."status" IN ('approved','completed')
        AND (
          (e."lifecycleStatus" IS DISTINCT FROM 'exited' OR e."status" NOT IN ('terminated','inactive','resigned','relieved'))
          -- already finalized but the login is still active and its last working day is over
          OR (u."id" IS NOT NULL AND u."status" = 'active' AND COALESCE(t."lastWorkingDate", t."terminationDate") < DATE_TRUNC('day', NOW()))
        )
      ORDER BY t."terminationDate" ASC
      LIMIT 200`,
  ).catch(() => [])) as TermSweepRow[];
  const today = todayUtc().getTime();
  const now = new Date();
  for (const r of rows) {
    // Login deactivation at the END of the last working day (the day after
    // the LWD; the employee keeps access on the LWD itself). Shared by the
    // first finalize pass and the re-visit of already finalized records.
    const finalizeLoginStep = async (): Promise<boolean> => {
      const lastDay = utcDay(new Date(r.lastWorkingDate || r.terminationDate));
      const lwdOver = !isNaN(lastDay) ? lastDay < today : true;
      if (!(loginRules.disableOnLwd !== false && deactivateAccount && r.employeeUserId && lwdOver)) return false;
      if (String(r.userStatus || '') === 'active') {
        await db.$executeRawUnsafe(`UPDATE "User" SET "status"='inactive',"updatedAt"=NOW() WHERE "id"=$1 AND "status"='active'`, r.employeeUserId);
        // HRMS_BUG_579 — drop the cached /api/auth/me identity so the shell re-checks the account
        try { const { invalidateMeCacheForUser } = await import('@/lib/me-response-cache'); invalidateMeCacheForUser(String(r.employeeUserId)); } catch { /* cache is best-effort */ }
        // HRMS_BUG_579 — the still-stored session is rejected on every API (verifyToken registry)
        try { const { markAccountDeactivated } = await import('@/lib/exit-access'); markAccountDeactivated(String(r.employeeUserId)); } catch { /* registry is best-effort */ }
        await db.$executeRawUnsafe(`UPDATE "Termination" SET "approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$1::jsonb WHERE "id"=$2`, JSON.stringify([{ action: 'login_deactivated', at: now.toISOString(), by: 'exit-auto-actions' }]), r.id);
        out.deactivated++;
        try { await db.auditLog.create({ data: { userId: null, action: 'EXIT_LOGIN_DEACTIVATED', module: 'employees', details: `Login deactivated after the last working day (termination ${r.requestNo || r.id}, LWD ${fmtDay(r.lastWorkingDate || r.terminationDate)})` } }); } catch { /* non-critical */ }
        return true;
      }
      return false;
    };
    try {
      // 1. Employee separated — only when the record is not finalized yet; an
      //    already finalized record only needs its login deactivation pass.
      const alreadyFinalized = String(r.lifecycleStatus || '').toLowerCase() === 'exited'
        && ['terminated', 'inactive', 'resigned', 'relieved'].includes(String(r.empStatus || '').toLowerCase());
      if (alreadyFinalized) {
        await finalizeLoginStep();
        continue;
      }
      await db.$executeRawUnsafe(
        `UPDATE "Employee" SET "status"=$1, "employeeStatus"=$1, "lifecycleStatus"='exited', "updatedAt"=NOW() WHERE "id"=$2`,
        finalStatus, r.employeeId,
      );
      try {
        await db.employeeLifecycleHistory.create({ data: { employeeId: r.employeeId, status: 'exited', fromStatus: String(r.lifecycleStatus || '') || null, reason: 'Termination effective', remarks: `Termination ${r.requestNo || r.id} finalized by the exit auto-actions sweep`, actorUserId: null } });
      } catch { /* non-critical */ }
      if (r.status === 'approved') {
        await db.$executeRawUnsafe(
          `UPDATE "Termination" SET "status"='completed', "updatedAt"=NOW(), "approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$1::jsonb WHERE "id"=$2`,
          JSON.stringify([{ action: 'finalized', at: now.toISOString(), by: 'exit-auto-actions', effective: true }]), r.id,
        );
      }
      out.finalized++;
      try { await db.auditLog.create({ data: { userId: null, action: 'TERMINATION_FINALIZED', module: 'employees', details: `Termination ${r.requestNo || r.id} effective ${fmtDay(r.terminationDate)} — employee ${r.employeeId} set to ${finalStatus} (lifecycle exited)` } }); } catch { /* non-critical */ }

      // 2. Login deactivation after the LWD
      const deactivated = await finalizeLoginStep();

      // HR summary so the exit is visible without opening the record
      if (r.status === 'approved') {
        try {
          const hrUsers = (await db.user.findMany({ where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin', 'admin'] }, status: 'active' }, select: { id: true }, take: 10 }).catch(() => []) as Array<{ id: string }>).map((u) => u.id);
          for (const uid of hrUsers) {
            await notify(uid, 'Termination effective — employee separated', `Termination ${r.requestNo || r.id} took effect on ${fmtDay(r.terminationDate)}. The employee record is set to ${finalStatus} and removed from active-employee lists${deactivated ? '; login deactivated after the last working day' : ''}.`, 'warning');
          }
        } catch { /* non-critical */ }
      }
    } catch (err) {
      console.warn('[ExitAutoActions] termination finalize failed:', err instanceof Error ? err.message : err);
    }
  }
  return out;
}

async function sweepTenant(db: any, tenantId: string): Promise<Record<string, number>> {
  const counts = { scanned: 0, remindersSent: 0, itRevoked: 0, fnfStarted: 0, backfillsRaised: 0, logsUpdated: 0, terminationsFinalized: 0, loginsDeactivated: 0 };
  for (const sql of RESIGNATION_SYNC_STATEMENTS) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
  const defaults = await readTenantDefaults(db, tenantId);
  const rows = (await db.$queryRawUnsafe(
    `SELECT r."id", r."employeeId", r."employeeName", r."employeeCode", r."designation", r."department", r."status",
            r."resignationDate", r."lastWorkingDate", r."exitChecklist", r."autoActions", r."autoRun",
            e."reportingManagerId", e."userId" AS "employeeUserId", e."companyId", e."branchId", e."departmentId",
            e."designationId", e."employeeType", des."title" AS "desigTitle"
       FROM "Resignation" r
       LEFT JOIN "Employee" e ON e."id" = r."employeeId"
       LEFT JOIN "Designation" des ON des."id" = e."designationId"
      WHERE r."status" IN ('approved','notice_period')
      ORDER BY r."createdAt" ASC
      LIMIT 300`,
  ).catch(() => []) as ExitRow[]);

  const today = todayUtc().getTime();
  let loginRules: { disableOnLwd: boolean } = { disableOnLwd: true };
  try {
    loginRules = (await getEmpModuleRules(db as unknown as Parameters<typeof getEmpModuleRules>[0], tenantId)).loginCredentials as unknown as { disableOnLwd: boolean };
  } catch { /* defaults */ }

  // Owner candidates — linked users with designation / department (tenant-scoped).
  const ownerRows = (await db.$queryRawUnsafe(
    `SELECT e."id" AS "employeeId", e."userId", u."role", des."title" AS "designation", d."name" AS "department"
       FROM "Employee" e
       LEFT JOIN "User" u ON u."id" = e."userId"
       LEFT JOIN "Designation" des ON des."id" = e."designationId"
       LEFT JOIN "Department" d ON d."id" = e."departmentId"
      WHERE e."userId" IS NOT NULL AND e."userId" <> ''
        AND ($1::text IS NULL OR u."tenantId" = $1::text)
      LIMIT 600`,
    tenantId || null,
  ).catch(() => []) as OwnerRow[]);
  const itUsers = matchStepOwnerUsers('IT Admin', ownerRows.map((r) => ({
    userId: String(r.userId || ''), role: r.role, designation: r.designation, department: r.department,
  })));

  const notify = async (uid: string, title: string, message: string, type: 'info' | 'warning' | 'error') => {
    if (!uid || !tenantId) return;
    await createNotification({ tenantId, userId: uid, title, message, type, category: 'workflow', link: '/employees/notice-period' }).catch(() => null);
  };

  // ─── HRMS_BUG_571 / HRMS_BUG_579 — terminations whose effective date arrived ───
  try {
    const term = await finalizeDueTerminations(db as unknown as TermSweepDb, tenantId, loginRules);
    counts.terminationsFinalized = term.finalized;
    counts.loginsDeactivated = term.deactivated;
  } catch (err) {
    console.warn('[ExitAutoActions] termination sweep failed:', err instanceof Error ? err.message : err);
  }

  for (const row of rows) {
    counts.scanned++;
    const effective = effectiveExitAutoActions(defaults, parseJsonObject(row.autoActions));
    const log: ExitAutoRunLog = parseExitAutoRunLog(row.autoRun);
    let logChanged = false;
    const name = row.employeeName || row.employeeCode || row.employeeId;

    // (4) backfill requisition in Recruitment
    if (effective.raiseBackfill && !log.backfillRequisitionId) {
      const reqId = await raiseBackfill(db, row);
      if (reqId) {
        log.backfillRequisitionId = reqId;
        log.backfillRaisedAt = new Date().toISOString();
        logChanged = true;
        counts.backfillsRaised++;
      }
    }

    // (2) IT access revocation on the last working day
    if (effective.itRevocation && !log.itRevokedAt && row.lastWorkingDate) {
      const lwdDay = utcDay(new Date(row.lastWorkingDate));
      if (!isNaN(lwdDay) && lwdDay <= today) {
        await revokeItAccess(db, tenantId, row, notify, loginRules.disableOnLwd !== false, itUsers);
        log.itRevokedAt = new Date().toISOString();
        logChanged = true;
        counts.itRevoked++;
      }
    }

    // (3) F&F once every clearance step is done
    const steps: ExitChecklistStep[] = parseExitChecklist(row.exitChecklist);
    if (effective.startFnf && !log.fnfStartedAt && steps.length > 0 && clearanceStatusOf(steps) === 'completed') {
      const fnfId = await startFnf(db, tenantId, row, notify);
      if (fnfId) {
        log.fnfStartedAt = new Date().toISOString();
        logChanged = true;
        counts.fnfStarted++;
      }
    }

    // (1) remind step owners before the due date (and once when overdue)
    if (effective.remindOwners && steps.length > 0 && row.status === 'approved') {
      const windowEnd = today + Math.max(0, effective.remindBeforeDays) * DAY_MS;
      const reminded = { ...(log.remindedSteps || {}) };
      for (const step of steps) {
        if (step.done || !step.dueDate || reminded[step.item]) continue;
        const dueDay = utcDay(new Date(step.dueDate));
        if (isNaN(dueDay) || dueDay > windowEnd) continue;
        const daysLeft = Math.round((dueDay - today) / DAY_MS);
        const overdue = daysLeft < 0;
        const recipients = new Set<string>();
        if (step.owner) {
          for (const uid of matchStepOwnerUsers(step.owner, ownerRows.map((r) => ({
            userId: String(r.userId || ''),
            role: r.role,
            designation: r.designation,
            department: r.department,
            isReportingManager: Boolean(row.reportingManagerId && r.employeeId === row.reportingManagerId),
            isSelf: r.employeeId === row.employeeId,
          })))) recipients.add(uid);
        }
        try {
          const hrUsers = (await db.user.findMany({ where: { tenantId, role: { in: ['hr_admin', 'company_hr_admin'] }, status: 'active' }, select: { id: true }, take: 5 }).catch(() => []) as Array<{ id: string }>).map((u) => u.id);
          for (const uid of hrUsers) recipients.add(uid);
        } catch { /* non-critical */ }
        for (const uid of recipients) {
          await notify(
            uid,
            overdue ? `Overdue clearance step — ${name}` : `Clearance step due ${daysLeft === 0 ? 'today' : `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`} — ${name}`,
            `"${step.item}"${step.owner ? ` (owner: ${step.owner})` : ''} for ${name}${row.employeeCode ? ` (${row.employeeCode})` : ''} is due ${fmtDay(step.dueDate)}. Mark it done in the Notice Period Tracker.`,
            overdue ? 'error' : 'warning',
          );
          counts.remindersSent++;
        }
        reminded[step.item] = new Date().toISOString();
        log.remindedSteps = reminded;
        logChanged = true;
      }
    }

    if (logChanged) {
      await db.$executeRawUnsafe(`UPDATE "Resignation" SET "autoRun"=$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`, JSON.stringify(log), row.id).catch(() => null);
      counts.logsUpdated++;
    }
  }
  return counts;
}

export async function POST(request: NextRequest) {
  try {
    const searchParams = new URL(request.url).searchParams;
    const bearer = request.headers.get('authorization');
    const bearerToken = bearer?.startsWith('Bearer ') ? bearer.slice(7).trim() : null;
    const isCron = (searchParams.get('secret') === CRON_SECRET && Boolean(CRON_SECRET)) || bearerToken === CRON_SECRET;

    if (!isCron) {
      // Admin/manager JWT — single tenant
      const token = getTokenFromHeaders(request);
      const decoded = token ? await verifyToken(token) : null;
      if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: cors() });
      if (!RUN_ROLES.includes(String(decoded.role || ''))) {
        return NextResponse.json({ error: 'Only HR, admin or a manager can run the exit auto-actions.' }, { status: 403, headers: cors() });
      }
      const db = await getDb(request);
      if (!decoded.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: cors() });
      const counts = await sweepTenant(db, String(decoded.tenantId));
      return NextResponse.json({ success: true, mode: 'tenant', ...counts, ranAt: new Date().toISOString() }, { headers: cors() });
    }

    // CRON secret — every active tenant (same pattern as the other sweeps)
    const platformDb = getPlatformDb();
    const tenants = await platformDb.tenant.findMany({ where: { status: 'active' }, select: { id: true } });
    const results: Array<{ tenantId: string; ok: boolean; counts?: Record<string, number>; error?: string }> = [];
    for (const tenant of tenants) {
      try {
        const db = await getDbForTenantById(tenant.id);
        const counts = await sweepTenant(db, tenant.id);
        results.push({ tenantId: tenant.id, ok: true, counts });
      } catch (e) {
        results.push({ tenantId: tenant.id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return NextResponse.json({ success: results.every((r) => r.ok), mode: 'all-tenants', results, ranAt: new Date().toISOString() }, { headers: cors() });
  } catch (error) {
    console.error('[ExitAutoActions] run failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: cors() });
  }
}

export async function GET(request: NextRequest) {
  return POST(request);
}
