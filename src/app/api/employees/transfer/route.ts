/* eslint-disable @typescript-eslint/no-explicit-any -- tenant-DB raw SQL + Prisma-with-schema-drift payloads are consumed as any (same pattern as src/lib/approvalEngine.ts and the other employees lifecycle routes) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { getEmpModuleRules, empDenyReason, nextEmployeeCode } from '@/lib/employee-module-rules';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { resolveTierApprovers, APPROVER_TYPE_LABELS, type WorkflowTier } from '@/lib/approverResolve';
import { loadActiveWorkflowTiers } from '@/lib/approvalScopes';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';
import { sendEmail } from '@/lib/email';
import {
  startApprovalRequest, decideApprovalStep, getRequestByRef, getActiveWorkflow, listRequestHistory,
  type ApprovalRequestInfo,
} from '@/lib/approvalEngine';
import { ensureLetterSchema } from '@/lib/hr-letters';
import { assignEmployeePolicies, applyLeaveBalanceRuleOnTransfer, attendanceCutOffDate, reroutePendingLeaveApprovals } from '@/lib/transfer-policies';
import { normalizeLeaveBalances } from '@/lib/leave-balance-rules';
import { renderTemplate, wrapWithLetterhead, type LetterheadLike } from '@/lib/hr-letters-catalog';
// BUG_310 — readable running request numbers (TRF-001) for every transfer row.
import { nextRequestNumber } from '@/lib/request-numbering';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

async function ensureTransferSchema(db: any) {
  const statements = [
    // QA cycle C — the base table must exist before the ALTERs below. The
    // CREATE only ran in the GET list handler, so on a tenant where nobody had
    // opened the Transfer page yet a direct POST / PATCH (Add Employee →
    // Transfer, API clients, a fresh QA tenant) failed with
    // "relation \"Transfer\" does not exist" (500). Same DDL as the GET sync.
    `CREATE TABLE IF NOT EXISTS "Transfer" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "fromDepartmentId" TEXT, "toDepartmentId" TEXT, "fromDesignationId" TEXT, "toDesignationId" TEXT, "fromBranchId" TEXT, "toBranchId" TEXT, "transferDate" TIMESTAMP(3), "transferType" TEXT, "reason" TEXT, "reportingManagerId" TEXT, "comments" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "submittedById" TEXT, "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id"))`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "approverId" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "currentApprovalLevel" INTEGER NOT NULL DEFAULT 0`,
    // Promotion with transfer — full promotion payload (grade, CTC, reason,
    // letter/notification flags) stored on the request row.
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "promotionDetails" JSONB`,
    // BUG_513 — snapshot of the configured approval chain on the row
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "approvalTiers" JSONB`,
    // BUG_522 — the engine request (REQ-xxx) this transfer is routed through.
    // Null on legacy rows (created before the approval engine) and on the
    // no-workflow direct-apply path.
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
    // BUG_519 — transfer letter produced on final approval (Letter row id +
    // rendered HTML copy so the row is self-contained).
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterId" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterHtml" TEXT`,
    // BUG_516 — the new cost centre picked on the form (applied on approval).
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "costCenter" TEXT`,
    // HRMS_BUG_296 — Project-to-Project transfer: from / to project (Project
    // rows), applied to ProjectAllocation on final approval.
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "fromProjectId" TEXT`,
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "toProjectId" TEXT`,
    // BUG_520 — policy/balance application deferred to a future effective
    // date (applied by the next list load once the date is due).
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "pendingPolicyApply" JSONB`,
    // BUG_519 — claim guard so the engine-completed side effects run exactly
    // once even when two clients load the list concurrently.
    `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "finalizeClaimedAt" TIMESTAMP(3)`,
    `CREATE INDEX IF NOT EXISTS "Transfer_employee_pending_idx" ON "Transfer"("employeeId", "status")`,
  ];
  for (const sql of statements) { try { await db.$executeRawUnsafe(sql); } catch { /* older databases are upgraded lazily */ } }
}

/* BUG_513 — tolerate JSONB cells that arrive as strings (raw driver variance);
   returns the parsed array or null (mirrors the termination route's pj). */
const pjT = (v: unknown): unknown[] | null => {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return null;
  try { const p = JSON.parse(v); return Array.isArray(p) ? p : null; } catch { return null; }
};

async function notifyTransfer(db: any, tenantId: string, userId: string | null, email: string | null, title: string, message: string, link = '/employees/transfer') {
  const withTimeout = <T>(promise: Promise<T>, fallback: T) => Promise.race([
    promise,
    new Promise<T>(resolve => setTimeout(() => resolve(fallback), 2500)),
  ]);
  const inApp = userId ? await withTimeout(createNotification({ tenantId, userId, title, message, type: 'info', category: 'workflow', link }).catch(() => null), null) : null;
  // Task 161: use sendNotificationEmail so isEmailSent is updated on success
  let emailSent = false;
  if (email && inApp?.id) {
    emailSent = await withTimeout((async () => {
      try {
        const html = await buildBrandedEmailForTenant(tenantId, { title, bodyText: message });
        return await sendNotificationEmail(db, tenantId, inApp, email, title, html);
      } catch { return false; }
    })().catch(() => false), false);
  }
  return { userId, email, inApp: !!inApp, emailSent };
}

/* ─── BUG_519 — audit + notification helpers ─────────────────────────── */

/** Every mutation writes an auditLog row whose details are READABLE TEXT
 *  (names only — no raw ids) per the bug sheet. */
async function addAudit(db: any, userId: string | null, action: string, details: string) {
  try {
    // 'system' is a sentinel for engine-completed runs — never a real user id (FK).
    await db.auditLog.create({ data: { userId: userId && userId !== 'system' ? userId : null, action, module: 'employees', details } });
  } catch { /* non-critical */ }
}

/* ─── HRMS_BUG_296 — Project-to-Project transfer ─────────────────────────
   The employee's project is the ACTIVE ProjectAllocation row (projectId +
   allocation %); a transfer of type "Project to Project" ends that allocation
   on the effective date and opens a new one for the target project. The
   Transfer row carries fromProjectId / toProjectId (inline schema sync, same
   pattern as costCenter / promotionDetails — no migration). */

const PROJECT_TRANSFER_TYPE = 'project to project';

type ActiveProjectAllocation = { id: string; projectId: string; projectName: string; allocationPct: number; role: string | null };

async function currentProjectAllocation(db: any, employeeId: string): Promise<ActiveProjectAllocation | null> {
  try {
    const rows = await db.$queryRawUnsafe(
      `SELECT a."id", a."projectId", a."allocationPct", a."role", p."name" AS "projectName"
       FROM "ProjectAllocation" a LEFT JOIN "Project" p ON p."id" = a."projectId"
       WHERE a."employeeId" = $1 AND a."status" = 'active'
       ORDER BY a."startDate" DESC NULLS LAST, a."createdAt" DESC LIMIT 1`,
      employeeId,
    ) as ActiveProjectAllocation[];
    return rows?.[0] || null;
  } catch {
    return null; // Project tables unavailable on a legacy tenant — never block a transfer
  }
}

async function projectNameMap(db: any, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = Array.from(new Set(ids.filter(Boolean).map(String)));
  const map = new Map<string, string>();
  if (!wanted.length) return map;
  try {
    const rows = await db.$queryRawUnsafe(
      `SELECT "id", "name" FROM "Project" WHERE "id" = ANY($1::text[])`, wanted,
    ) as Array<{ id: string; name: string }>;
    for (const r of rows || []) map.set(String(r.id), r.name);
  } catch { /* non-critical */ }
  return map;
}

/**
 * Applies an approved Project-to-Project transfer: the active allocation is
 * closed on the effective date (history kept) and a new 100 % allocation opens
 * for the target project. Returns a readable summary for the audit / letter.
 */
async function applyProjectTransfer(db: any, employeeId: string, fromProjectId: string | null, toProjectId: string, effectiveDate: Date): Promise<{ ok: boolean; summary: string }> {
  const names = await projectNameMap(db, [fromProjectId, toProjectId]);
  const fromName = fromProjectId ? (names.get(String(fromProjectId)) || 'previous project') : 'previous project';
  const toName = names.get(String(toProjectId)) || 'new project';
  try {
    await db.$executeRawUnsafe(
      `UPDATE "ProjectAllocation" SET "status" = 'ended', "endDate" = $1, "updatedAt" = NOW()
       WHERE "employeeId" = $2 AND "status" = 'active'`,
      effectiveDate, employeeId,
    );
    const allocationId = `alloc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "ProjectAllocation" ("id", "projectId", "employeeId", "role", "allocationPct", "startDate", "endDate", "billingStatus", "billingRate", "internalCostRate", "status", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, NULL, 100, $4, NULL, 'non_billable', 0, 0, 'active', NOW(), NOW())`,
      allocationId, toProjectId, employeeId, effectiveDate,
    );
    return { ok: true, summary: `Project ${fromName} to ${toName}` };
  } catch (e) {
    console.warn('[Transfer finalize] project allocation change failed:', e instanceof Error ? e.message : e);
    return { ok: false, summary: `Project ${fromName} to ${toName}` };
  }
}

/** In-app notification rows for the transfer lifecycle (BUG_519).
 *  NOTE: Notification.tenantId is REQUIRED by the schema — the task sheet's
 *  snippet omitted it, but without it Prisma rejects the create. */
async function transferInAppNotify(db: any, tenantId: string, userId: string | null, title: string, message: string, link = '/employees/transfer') {
  if (!userId) return null;
  try {
    return await db.notification.create({
      data: { tenantId, userId, title, message, type: 'transfer', category: 'transfer', link, isRead: false, isEmailSent: false },
    });
  } catch { return null; }
}

/** Email via sendEmail — status recorded, failures never thrown (BUG_518/519). */
async function transferEmail(tenantId: string, to: string | null | undefined, subject: string, bodyText: string): Promise<{ sent: boolean; error?: string }> {
  if (!to) return { sent: false, error: 'No email address on record' };
  try {
    const html = await buildBrandedEmailForTenant(tenantId, { title: subject, bodyText });
    const res = await sendEmail({ to, subject, html });
    return res.success ? { sent: true } : { sent: false, error: res.error || 'Email provider reported failure' };
  } catch (e) {
    return { sent: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/* ─── Name resolution (readable audit text / letter merge data) ──────── */

interface NameMaps {
  dept: Map<string, string>;
  desig: Map<string, string>;
  branch: Map<string, string>;
  emp: Map<string, string>; // employee id → "First Last"
  empEmail: Map<string, string>;
  empUserId: Map<string, string>;
}

const empName = (r: { firstName?: string | null; lastName?: string | null }) =>
  `${String(r.firstName || '').trim()} ${String(r.lastName || '').trim()}`.trim();

async function idNameMaps(
  db: any,
  lists: { departments?: Array<string | null>; designations?: Array<string | null>; branches?: Array<string | null>; employees?: Array<string | null> },
): Promise<NameMaps> {
  const uniq = (a?: Array<string | null>) => Array.from(new Set((a || []).filter((x): x is string => typeof x === 'string' && x.length > 0)));
  const out: NameMaps = { dept: new Map(), desig: new Map(), branch: new Map(), emp: new Map(), empEmail: new Map(), empUserId: new Map() };
  try {
    const deptIds = uniq(lists.departments);
    if (deptIds.length) {
      const rows = await db.$queryRawUnsafe(`SELECT "id","name" FROM "Department" WHERE "id" = ANY($1::text[])`, deptIds) as Array<{ id: string; name: string }>;
      rows.forEach(r => out.dept.set(r.id, r.name));
    }
    const desigIds = uniq(lists.designations);
    if (desigIds.length) {
      const rows = await db.$queryRawUnsafe(`SELECT "id","title" AS "name" FROM "Designation" WHERE "id" = ANY($1::text[])`, desigIds) as Array<{ id: string; name: string }>;
      rows.forEach(r => out.desig.set(r.id, r.name));
    }
    const branchIds = uniq(lists.branches);
    if (branchIds.length) {
      const rows = await db.$queryRawUnsafe(`SELECT "id","name" FROM "Branch" WHERE "id" = ANY($1::text[])`, branchIds) as Array<{ id: string; name: string }>;
      rows.forEach(r => out.branch.set(r.id, r.name));
    }
    const empIds = uniq(lists.employees);
    if (empIds.length) {
      const rows = await db.$queryRawUnsafe(
        `SELECT "id","firstName","lastName","email","userId" FROM "Employee" WHERE "id" = ANY($1::text[])`, empIds,
      ) as Array<{ id: string; firstName: string; lastName: string; email: string | null; userId: string | null }>;
      rows.forEach(r => { out.emp.set(r.id, empName(r)); if (r.email) out.empEmail.set(r.id, r.email); if (r.userId) out.empUserId.set(r.id, r.userId); });
    }
  } catch { /* best-effort — audit text falls back to '—' */ }
  return out;
}

const nm = (m: Map<string, string>, id: string | null | undefined) => (id && m.get(id)) || '—';

/* ─── Policy lookups (BUG_519/BUG_520) ───────────────────────────────── */

/** The name of the policy an id points at. Employee.leavePolicyId /
 *  attendancePolicyId may reference a Policy row (the documented storage —
 *  see /api/employees/[id]/policies) or, for policy cards created in Leave
 *  Setup, a LeavePolicyRule row; both are tried. */
async function policyTitleFor(db: any, id: string | null | undefined): Promise<string | null> {
  if (!id) return null;
  try {
    const p = await db.$queryRawUnsafe(`SELECT "title" FROM "Policy" WHERE "id" = $1 LIMIT 1`, id) as Array<{ title: string }>;
    if (p?.[0]?.title) return String(p[0].title);
  } catch { /* try the rule table */ }
  try {
    const r = await db.$queryRawUnsafe(`SELECT "name" FROM "LeavePolicyRule" WHERE "id" = $1 LIMIT 1`, id) as Array<{ name: string }>;
    if (r?.[0]?.name) return String(r[0].name);
  } catch { /* not a policy id */ }
  return null;
}

/* ─── Engine view helpers (BUG_522) ──────────────────────────────────── */

export interface ApprovalStepView {
  levelNo: number;
  approverLabel: string;
  status: string;
  comments: string | null;
  decidedAt: string | null;
  viaProxy: boolean;
}

export interface ApprovalView {
  requestNo: string;
  status: string;
  currentLevel: number;
  totalLevels: number;
  steps: ApprovalStepView[];
}

function approvalView(req: ApprovalRequestInfo | null): ApprovalView | null {
  if (!req) return null;
  return {
    requestNo: req.requestNo,
    status: req.status,
    currentLevel: req.currentLevel,
    totalLevels: req.totalLevels,
    steps: req.steps.map(s => ({
      levelNo: s.levelNo, approverLabel: s.approverLabel, status: s.status,
      comments: s.comments, decidedAt: s.decidedAt, viaProxy: s.viaProxy,
    })),
  };
}

/** The status text the UI shows for a transfer row. Engine truth wins for
 *  rows routed through the workflow; legacy rows keep their own status. */
function transferStatusLabel(row: Record<string, unknown>, req: ApprovalRequestInfo | null): string {
  if (req) {
    if (req.status === 'in_progress') return `Pending approval — level ${req.currentLevel}/${req.totalLevels} (${req.requestNo})`;
    return req.status.charAt(0).toUpperCase() + req.status.slice(1);
  }
  const s = String(row.status || 'pending');
  if (s === 'pending') {
    const lvl = Number(row.currentApprovalLevel || 0);
    return lvl > 0 ? `Pending approval — level ${lvl + 1}` : 'Pending approval';
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ─── BUG_516 — shared validation ────────────────────────────────────── */

/** yyyy-mm-dd of "today" in the server timezone. */
function todayStr(): string {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** yyyy-mm-dd of a Date/value in the server's local calendar. */
function localDateStr(v: unknown): string {
  const d = new Date(v as string | number | Date);
  if (isNaN(d.getTime())) return todayStr();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function validateEffectiveDate(transferDate: unknown): string | null {
  const s = String(transferDate || '').slice(0, 10);
  if (!s) return 'Effective date is required.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(`${s}T00:00:00`).getTime())) return 'Effective date is invalid.';
  if (s < todayStr()) return 'Effective date must be today or a future date.';
  return null;
}

/* ─── BUG_519 side effects — shared by the direct-apply fallback and the
       engine's final-approval path ─────────────────────────────────────── */

interface FinalizeCtx {
  tenantId: string;
  actorId: string;
  actorRole: string;
  transferId: string;
  requestNo?: string | null;
  /** the Transfer row (t.* with the employee join columns) */
  transfer: Record<string, any>;
  options: { generateLetter: boolean; notifyOldNewManager: boolean; applyPolicies: boolean; moveReportees: boolean };
  reporteePlan: Array<{ reporteeId: string; reporteeName?: string; newManagerId: string | null; newManagerName?: string }>;
  reporteeOptions: { movePendingApprovals: boolean; notifyReportees: boolean };
  policies: { leavePolicyId?: string | null; attendancePolicyId?: string | null; balanceOnTransfer?: string; attendanceCutOff?: string; pendingLeaveHandling?: string };
}

/** Update the Employee record with the new assignment. Prisma first, raw SQL
 *  fallback (Task 160 pattern — tenant DBs have schema drift). */
async function applyTransferAssignment(db: any, ctx: FinalizeCtx): Promise<boolean> {
  const t = ctx.transfer;
  const data: Record<string, unknown> = {};
  if (t.toDepartmentId) data.departmentId = t.toDepartmentId;
  if (t.toDesignationId) data.designationId = t.toDesignationId;
  if (t.toBranchId) data.branchId = t.toBranchId;
  if (t.reportingManagerId) data.reportingManagerId = t.reportingManagerId;
  if (t.costCenter) data.costCenter = String(t.costCenter);
  try {
    if (Object.keys(data).length > 0) {
      await db.employee.update({ where: { id: t.employeeId }, data });
    }
    return true;
  } catch (prismaErr) {
    console.warn('[Transfer finalize] Prisma employee.update failed, RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
    try {
      const sets: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      for (const [col, val] of [['departmentId', data.departmentId], ['designationId', data.designationId], ['branchId', data.branchId], ['reportingManagerId', data.reportingManagerId], ['costCenter', data.costCenter]] as Array<[string, unknown]>) {
        if (val === null || val === undefined) continue;
        sets.push(`"${col}" = $${p++}`);
        params.push(val);
      }
      if (sets.length) {
        params.push(t.employeeId);
        await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${p}`, ...params);
      }
      return true;
    } catch (rawErr) {
      console.error('[Transfer finalize] employee update failed (both paths):', rawErr);
      return false;
    }
  }
}

/** BUG_518 — move reportees to their chosen new managers + re-route their
 *  pending approvals. Returns readable "name → new manager" lines for audit. */
async function moveReporteesNow(db: any, ctx: FinalizeCtx): Promise<string[]> {
  const lines: string[] = [];
  const plan = (ctx.reporteePlan || []).filter(r => r && r.reporteeId && r.newManagerId);
  if (!plan.length) return lines;

  const maps = await idNameMaps(db, { employees: [...plan.map(r => r.reporteeId), ...plan.map(r => r.newManagerId)] });
  // The transferring employee's userId — their pending approvals are the ones
  // that must move when a reportee changes manager (BUG_518).
  const selfRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, ctx.transfer.employeeId) as Array<{ userId: string | null }>;
  const oldApproverUserId = selfRows?.[0]?.userId || null;

  for (const r of plan) {
    try {
      await db.employee.update({ where: { id: r.reporteeId }, data: { reportingManagerId: r.newManagerId } });
      const line = `${nm(maps.emp, r.reporteeId)} now reports to ${nm(maps.emp, r.newManagerId)}`;
      lines.push(line);
      await addAudit(db, ctx.actorId, 'TRANSFER_REPORTEE_REASSIGNED', line + (ctx.requestNo ? ` (${ctx.requestNo})` : ''));
    } catch {
      try {
        await db.$executeRawUnsafe(`UPDATE "Employee" SET "reportingManagerId" = $1, "updatedAt" = NOW() WHERE "id" = $2`, r.newManagerId, r.reporteeId);
        lines.push(`${nm(maps.emp, r.reporteeId)} now reports to ${nm(maps.emp, r.newManagerId)}`);
      } catch (e2) {
        console.error('[Transfer finalize] reportee move failed:', e2);
      }
    }
    // Transfer pending approvals of reportees (BUG_518 option): the reportee's
    // pending leave approvals move to whoever their CURRENT tier resolves to now
    // (the new reporting manager) through the leave workflow's own resolver,
    // and pending approval-engine steps whose audience was the transferring
    // manager are re-pointed to the new manager.
    if (ctx.reporteeOptions.movePendingApprovals) {
      const newMgrUserId = maps.empUserId.get(String(r.newManagerId)) || null;
      const moved = await reroutePendingLeaveApprovals(db, {
        employeeId: r.reporteeId, tenantId: ctx.tenantId,
        onlyIfApproverWasUserId: oldApproverUserId, reason: 'reportee manager changed on transfer',
      });
      for (const line of moved) lines.push(`${line} — ${nm(maps.emp, r.reporteeId)} → ${nm(maps.emp, r.newManagerId)}`);
      if (oldApproverUserId && newMgrUserId && oldApproverUserId !== newMgrUserId) {
        try {
          // Approval-engine steps (profile update / activation etc.) still waiting on
          // the transferring manager for THIS reportee → the new manager acts.
          const res = await db.$executeRawUnsafe(
            `UPDATE "ApprovalStep" s SET "approverUserIds" = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN v #>> '{}' = $1 THEN to_jsonb($2::text) ELSE v END ORDER BY ord), '[]'::jsonb)
                 FROM jsonb_array_elements(s."approverUserIds"::jsonb) WITH ORDINALITY AS t(v, ord)
               )
             FROM "ApprovalRequest" q
             WHERE q."id" = s."requestId" AND q."requesterEmployeeId" = $3
               AND s."status" = 'pending' AND s."approverUserIds"::jsonb @> to_jsonb($1::text)`,
            oldApproverUserId, newMgrUserId, r.reporteeId,
          );
          if (res && Number(res) > 0) lines.push(`${Number(res)} pending approval step(s) of ${nm(maps.emp, r.reporteeId)} re-routed to ${nm(maps.emp, r.newManagerId)}`);
        } catch (e) {
          console.warn('[Transfer finalize] approval-step re-route skipped (engine tables optional):', e instanceof Error ? e.message : e);
        }
      }
    }
  }
  return lines;
}

/**
 * BUG_519/BUG_520 — "Apply new leave & attendance policy": assigns the chosen
 * policies exactly the way /api/employees/[id]/policies stores them (shared
 * helper src/lib/transfer-policies: mapped ids + multi-policy column + Leave
 * Setup policy-card sync), applies the "Leave balance on transfer" rule when
 * the leave policy actually changes, records the attendance cut-off and
 * re-routes / cancels the employee's pending leave requests. Returns readable
 * audit lines (empty when nothing was to be applied).
 */
async function assignPoliciesNow(db: any, ctx: FinalizeCtx, emp?: { leavePolicyId?: string | null; attendancePolicyId?: string | null } | null): Promise<string[]> {
  const empId = ctx.transfer.employeeId;
  const leaveId = ctx.policies.leavePolicyId || null;
  const attId = ctx.policies.attendancePolicyId || null;
  const lines: string[] = [];
  if (leaveId || attId) {
    const applied = await assignEmployeePolicies(db, empId, { leavePolicyId: leaveId, attendancePolicyId: attId });
    const [leaveName, attName] = await Promise.all([policyTitleFor(db, leaveId), policyTitleFor(db, attId)]);
    lines.push(`Leave policy: ${leaveName || 'unchanged'}`);
    lines.push(`Attendance policy: ${attName || 'unchanged'}`);
    if (applied.ruleCardsAdded.length) lines.push(`${applied.ruleCardsAdded.length} Leave Setup policy card(s) now include the employee`);
    if (applied.ruleCardsRemoved.length) lines.push(`${applied.ruleCardsRemoved.length} earlier policy card assignment(s) released`);
  }
  // Attendance cut-off (BUG_520) — from when attendance counts under the new branch/policy.
  const cutOff = attendanceCutOffDate(ctx.policies.attendanceCutOff, ctx.transfer.transferDate || null);
  lines.push(`Attendance cut-off: ${cutOff.label} (${cutOff.date})`);
  // Leave balance rule (BUG_520) — only meaningful when the leave policy changes.
  const previousLeave = emp?.leavePolicyId ? String(emp.leavePolicyId) : null;
  const leaveChanged = !!leaveId && leaveId !== previousLeave;
  if (leaveChanged) {
    const balanceLines = await applyLeaveBalanceRuleOnTransfer(db, {
      employeeId: empId, rule: ctx.policies.balanceOnTransfer || 'Carry forward (pro-rated)',
      actorId: ctx.actorId, transferId: ctx.transferId,
    });
    lines.push(`Leave balance on transfer (${ctx.policies.balanceOnTransfer || 'Carry forward (pro-rated)'}): ${balanceLines.join('; ')}`);
  }
  // Pending leave requests of the transferring employee: re-route or cancel (BUG_520).
  // Re-routing goes through the leave workflow's tier resolver, so a tier that
  // resolves to the (new) reporting manager moves while an HR / specific-user
  // tier keeps its audience.
  const handling = String(ctx.policies.pendingLeaveHandling || '');
  if (handling === 'Re-route to new approver') {
    const moved = await reroutePendingLeaveApprovals(db, {
      employeeId: empId, tenantId: ctx.tenantId, reason: 'employee transferred',
    });
    lines.push(...moved);
    if (!moved.length) lines.push('Pending leave requests stay with their current approver (no reporting-manager tier pending)');
  } else if (handling === 'Auto-cancel') {
    try {
      const res = await db.$executeRawUnsafe(
        `UPDATE "LeaveRequest" SET "status" = 'cancelled', "cancellationReason" = $1, "updatedAt" = NOW() WHERE "employeeId" = $2 AND "status" = 'pending'`,
        'Cancelled automatically — employee transferred', empId,
      );
      lines.push(`Pending leave requests auto-cancelled (${Number(res) || 0} request(s))`);
    } catch { /* best-effort */ }
  }
  return lines;
}

/** Plain-text version of the letter for the PDF (BUG_519). */
function transferLetterPlainText(merged: Record<string, unknown>): string {
  return [
    'TRANSFER LETTER',
    `Date: ${merged.date || ''}`,
    '',
    `Dear ${merged.employeeName || 'Employee'},`,
    '',
    `You are hereby transferred from ${merged.currentBranch || '—'} to ${merged.newBranch || '—'} in the capacity of ${merged.newDesignation || '—'} (from your current role of ${merged.currentDesignation || '—'}), effective ${merged.effectiveDate || '—'}.`,
    '',
    `Your department changes from ${merged.currentDepartment || '—'} to ${merged.newDepartment || '—'} and you will report to ${merged.newReportingManager || '—'} from the effective date.`,
    '',
    'All other terms and conditions of your employment remain unchanged. Please report to the new location on or before the effective date.',
    '',
    `Sincerely,`,
    `${merged.signatoryName || 'Human Resources'}${merged.signatoryTitle ? `, ${merged.signatoryTitle}` : ''}`,
    `Company: ${merged.companyName || ''}`,
  ].join('\n');
}

/** BUG_519 — build the transfer letter HTML with the shared letter engine
 *  (renderTemplate + wrapWithLetterhead), persist a Letter row (sourceModule
 *  'employees', sourceId = transferId — the same pipeline as POST
 *  /api/hr-letters/letters) AND store the PDF as an employee document with a
 *  version row (EmployeeDocumentVersion v1) so it is listed in the
 *  employee's Documents. Returns the letter id + html + document id. */
async function generateTransferLetterDoc(db: any, ctx: FinalizeCtx, letterData: Record<string, string>): Promise<{ id: string | null; html: string | null; title: string | null; documentId: string | null }> {
  try {
    await ensureLetterSchema(db);
    // company + letterhead for the letterhead wrap
    const empRows = await db.$queryRawUnsafe(`SELECT "companyId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, ctx.transfer.employeeId) as Array<{ companyId: string | null }>;
    const companyId = empRows?.[0]?.companyId || null;
    let lh: Record<string, any> | null = null;
    let companyName = '';
    if (companyId) {
      try {
        const lhRows = await db.$queryRawUnsafe(`SELECT * FROM "CompanyLetterhead" WHERE "companyId" = $1 AND "isActive" = true ORDER BY "updatedAt" DESC LIMIT 1`, companyId) as Array<Record<string, any>>;
        lh = lhRows?.[0] || null;
        const cRows = await db.$queryRawUnsafe(`SELECT "name" FROM "Company" WHERE "id" = $1 LIMIT 1`, companyId) as Array<{ name: string }>;
        companyName = cRows?.[0]?.name || '';
      } catch { /* letterhead is optional */ }
    }
    const data: Record<string, unknown> = { ...letterData, companyName: lh?.companyName || companyName || 'the Company', date: new Date().toISOString().slice(0, 10) };
    const body = [
      `<p>Dear {{employeeName}},</p>`,
      `<p>You are hereby transferred from {{currentBranch}} to <strong>{{newBranch}}</strong> in the capacity of <strong>{{newDesignation}}</strong> (from your current role of {{currentDesignation}}), effective {{effectiveDate}}.</p>`,
      `<p>Your department changes from {{currentDepartment}} to <strong>{{newDepartment}}</strong> and you will report to <strong>{{newReportingManager}}</strong> from the effective date.</p>`,
      `<p>All other terms and conditions of your employment remain unchanged. Please report to the new location on or before the effective date.</p>`,
      `<p>Sincerely,</p><p><strong>{{signatoryName}}</strong><br/>{{signatoryTitle}}</p>`,
    ].join('');
    const merged: Record<string, unknown> = { ...data, signatoryName: lh?.signatureName || '', signatoryTitle: lh?.signatureTitle || '' };
    const rendered = renderTemplate(body, merged);
    const content = wrapWithLetterhead(rendered, lh as LetterheadLike, String(merged.companyName || ''));
    const title = `Transfer Letter — ${letterData.employeeName || 'Employee'}`;
    const id = `ltr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "Letter" ("id","companyId","templateId","type","title","content","employeeId","recipientName","recipientEmail","sourceModule","sourceId","dataSnapshot","status","generatedById")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'generated',$13)`,
      id, companyId || null, null, 'transfer_letter', title, content, ctx.transfer.employeeId,
      letterData.employeeName || null, letterData.employeeEmail || null, 'employees', ctx.transferId,
      JSON.stringify(data), ctx.actorId,
    );
    await db.$executeRawUnsafe(`UPDATE "Transfer" SET "letterId" = $1, "letterHtml" = $2, "updatedAt" = NOW() WHERE "id" = $3`, id, content, ctx.transferId);

    // PDF copy stored in the employee's Documents (v1) — best-effort.
    let documentId: string | null = null;
    try {
      const { jsPDF } = await import('jspdf');
      const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(11);
      pdf.text(pdf.splitTextToSize(transferLetterPlainText(merged), 490), 52, 70);
      // jsPDF emits "data:application/pdf;filename=...;base64,…" — keep the
      // strict data-URL shape the documents API validates.
      const fileUrl = String(pdf.output('datauristring')).replace(/;filename=[^;]+/i, '');
      const fileName = `Transfer Letter - ${letterData.effectiveDate || todayStr()}.pdf`;
      const doc = await db.document.create({
        data: {
          employeeId: ctx.transfer.employeeId,
          name: fileName,
          type: 'transfer_letter',
          category: 'lifecycle',
          fileUrl,
          status: 'active',
          description: `Transfer letter generated on approval (${ctx.requestNo || 'direct'}). ${letterData.currentDepartment || ''} → ${letterData.newDepartment || ''}; ${letterData.currentBranch || ''} → ${letterData.newBranch || ''}; effective ${letterData.effectiveDate || ''}.`,
          uploadedById: (ctx.actorId && ctx.actorId !== 'system' ? ctx.actorId : null),
        },
      });
      documentId = doc?.id || null;
      if (documentId) {
        try {
          await db.employeeDocumentVersion.create({
            data: {
              documentId, employeeId: ctx.transfer.employeeId, versionNumber: 1,
              fileName, fileUrl, mimeType: 'application/pdf',
              fileSize: Math.floor((fileUrl.split(',')[1]?.length || 0) * 3 / 4),
              uploadedById: (ctx.actorId && ctx.actorId !== 'system' ? ctx.actorId : null), uploadedByName: 'HRMS — Transfer approval', status: 'active',
              remarks: 'Generated automatically on final approval of the transfer request',
            },
          });
        } catch (verErr) {
          console.warn('[Transfer finalize] document version row skipped:', verErr instanceof Error ? verErr.message : verErr);
        }
      }
    } catch (pdfErr) {
      console.warn('[Transfer finalize] letter PDF copy failed (non-fatal):', pdfErr instanceof Error ? pdfErr.message : pdfErr);
    }
    return { id, html: content, title, documentId };
  } catch (e) {
    console.error('[Transfer finalize] letter generation failed (non-fatal):', e);
    return { id: null, html: null, title: null, documentId: null };
  }
}

/** BUG_519 — notify employee + old manager + new manager (+ reportees) about
 *  the approved transfer. In-app via Notification rows (type/category
 *  'transfer'), email via sendEmail with the status recorded. */
async function sendFinalNotifications(db: any, ctx: FinalizeCtx, who: {
  employeeUserId: string | null; employeeEmail: string | null; employeeName: string;
  oldManagerUserId: string | null; oldManagerEmail: string | null; oldManagerName: string;
  newManagerUserId: string | null; newManagerEmail: string | null; newManagerName: string;
  effectiveDate: string; summary: string;
}, letterTitle: string | null): Promise<Array<Record<string, unknown>>> {
  const recorded: Array<Record<string, unknown>> = [];
  const eff = who.effectiveDate;

  // 1. Employee
  if (who.employeeUserId || who.employeeEmail) {
    const title = 'Transfer Approved';
    const message = `Your transfer has been approved${ctx.requestNo ? ` (${ctx.requestNo})` : ''}. Effective ${eff}: ${who.summary}.${letterTitle ? ` Your transfer letter "${letterTitle}" is available in the transfer module.` : ''}`;
    const inApp = await transferInAppNotify(db, ctx.tenantId, who.employeeUserId, title, message);
    const mail = await transferEmail(ctx.tenantId, who.employeeEmail, title, message);
    recorded.push({ to: 'employee', userId: who.employeeUserId, email: who.employeeEmail, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
  }

  // 2. Old manager
  if (ctx.options.notifyOldNewManager && (who.oldManagerUserId || who.oldManagerEmail)) {
    const title = 'Reportee Transferred';
    const message = `${who.employeeName} has been transferred effective ${eff} and will now report to ${who.newManagerName}. ${who.summary}.`;
    const inApp = await transferInAppNotify(db, ctx.tenantId, who.oldManagerUserId, title, message);
    const mail = await transferEmail(ctx.tenantId, who.oldManagerEmail, title, message);
    recorded.push({ to: 'old-manager', userId: who.oldManagerUserId, email: who.oldManagerEmail, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
  }

  // 3. New manager
  if (ctx.options.notifyOldNewManager && (who.newManagerUserId || who.newManagerEmail)) {
    const title = 'New Reportee Assigned';
    const message = `${who.employeeName} now reports to you effective ${eff}. ${who.summary}.`;
    const inApp = await transferInAppNotify(db, ctx.tenantId, who.newManagerUserId, title, message);
    const mail = await transferEmail(ctx.tenantId, who.newManagerEmail, title, message);
    recorded.push({ to: 'new-manager', userId: who.newManagerUserId, email: who.newManagerEmail, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
  }

  // 4. Reportees — BUG_518 "Notify reportees by email"
  if (ctx.reporteeOptions.notifyReportees) {
    const plan = ctx.reporteePlan || [];
    for (const r of plan) {
      const email = r.reporteeId ? (await db.employee.findUnique({ where: { id: r.reporteeId }, select: { email: true } }).catch(() => null))?.email || null : null;
      const userId = r.reporteeId ? (await db.employee.findUnique({ where: { id: r.reporteeId }, select: { userId: true } }).catch(() => null))?.userId || null : null;
      const title = 'Reporting Manager Updated';
      const message = r.newManagerId
        ? `Your reporting manager has been updated effective ${eff}. ${who.summary}.`
        : `You continue to report to ${who.employeeName}, who has been transferred effective ${eff}.`;
      const inApp = await transferInAppNotify(db, ctx.tenantId, userId, title, message);
      const mail = await transferEmail(ctx.tenantId, email, title, message);
      recorded.push({ to: 'reportee', reporteeId: r.reporteeId, email, inApp: !!inApp, emailSent: mail.sent, emailError: mail.error || null });
    }
  }
  return recorded;
}

/** Full finalize: apply assignment, move reportees, assign policies, generate
 *  the letter, notify everyone, sync the Transfer row and write an audit row
 *  for EVERY action. Used by the engine's final-approval path (PATCH decide,
 *  the auto-completed chain and the My Approvals self-heal). */
async function finalizeTransfer(db: any, ctx: FinalizeCtx): Promise<{ employeeUpdateOk: boolean; letterId: string | null; letterDocumentId: string | null; notifications: Array<Record<string, unknown>> }> {
  const t = ctx.transfer;
  // Pre-update names (old manager BEFORE the employee record changes)
  const emp = await db.employee.findUnique({
    where: { id: t.employeeId },
    select: { id: true, firstName: true, lastName: true, email: true, userId: true, companyId: true, reportingManagerId: true, costCenter: true, employeeId: true },
  }).catch(() => null);
  const employeeName = emp ? empName(emp) : `${String(t.firstName || '')} ${String(t.lastName || '')}`.trim() || 'the employee';
  const employeeCode = emp?.employeeId || t.employeeCode || '';
  const oldManagerId = emp?.reportingManagerId || null;
  const maps = await idNameMaps(db, {
    departments: [t.fromDepartmentId, t.toDepartmentId],
    designations: [t.fromDesignationId, t.toDesignationId],
    branches: [t.fromBranchId, t.toBranchId],
    employees: [t.employeeId, oldManagerId, t.reportingManagerId, ...(ctx.reporteePlan || []).map(r => r.reporteeId), ...(ctx.reporteePlan || []).map(r => r.newManagerId)],
  });

  const changes: string[] = [];
  if (t.toDepartmentId && String(t.toDepartmentId) !== String(t.fromDepartmentId || '')) changes.push(`Department ${nm(maps.dept, t.fromDepartmentId)} to ${nm(maps.dept, t.toDepartmentId)}`);
  if (t.toDesignationId && String(t.toDesignationId) !== String(t.fromDesignationId || '')) changes.push(`Designation ${nm(maps.desig, t.fromDesignationId)} to ${nm(maps.desig, t.toDesignationId)}`);
  if (t.toBranchId && String(t.toBranchId) !== String(t.fromBranchId || '')) changes.push(`Branch ${nm(maps.branch, t.fromBranchId)} to ${nm(maps.branch, t.toBranchId)}`);
  if (t.reportingManagerId && String(t.reportingManagerId) !== String(oldManagerId || '')) changes.push(`Reporting Manager ${nm(maps.emp, oldManagerId)} to ${nm(maps.emp, t.reportingManagerId)}`);
  if (t.costCenter && String(t.costCenter) !== String(emp?.costCenter || '')) changes.push(`Cost Centre to ${t.costCenter}`);
  // HRMS_BUG_296 — Project-to-Project: readable from → to project (names resolved below).
  const projectMove = String(t.transferType || '').toLowerCase() === PROJECT_TRANSFER_TYPE && t.toProjectId
    ? { fromProjectId: (t.fromProjectId || null) as string | null, toProjectId: String(t.toProjectId) }
    : null;
  if (projectMove) {
    const projectNames = await projectNameMap(db, [projectMove.fromProjectId, projectMove.toProjectId]);
    changes.push(`Project ${projectMove.fromProjectId ? (projectNames.get(String(projectMove.fromProjectId)) || 'previous') : 'previous'} to ${projectNames.get(projectMove.toProjectId) || 'new'}`);
  }
  const summary = changes.length ? changes.join('; ') : 'Assignment updated';
  // Local calendar date (toISOString would shift a local-midnight date a day
  // in positive UTC offsets such as IST).
  const effDate = t.transferDate ? localDateStr(t.transferDate) : todayStr();
  const reqTag = ctx.requestNo ? ` (request ${ctx.requestNo})` : '';

  // 1. Employee record update
  const employeeUpdateOk = await applyTransferAssignment(db, ctx);
  // HRMS_BUG_296 — Project-to-Project: close the active allocation on the effective
  //    date and open the new one (history kept on ProjectAllocation).
  if (projectMove) {
    const applied = await applyProjectTransfer(db, t.employeeId, projectMove.fromProjectId, projectMove.toProjectId, t.transferDate ? new Date(t.transferDate) : new Date());
    await addAudit(db, ctx.actorId, 'TRANSFER_PROJECT_APPLIED',
      `Project allocation for ${employeeName}${employeeCode ? ` (${employeeCode})` : ''} changed: ${applied.summary}, effective ${effDate}.${applied.ok ? '' : ' WARNING: the project allocation could not be updated.'}${reqTag}`);
  }
  await addAudit(db, ctx.actorId, 'TRANSFER_APPLIED',
    `Transfer applied for ${employeeName}${employeeCode ? ` (${employeeCode})` : ''}: ${summary}. Effective ${effDate}.${employeeUpdateOk ? '' : ' WARNING: the employee record could not be updated.'}${reqTag}`);

  /* ─── HRMS_BUG_589 — Growth Path History entry for the transfer ───
     date, from → to (department · branch · designation), reason and the
     approver who completed the chain — never the transfer type. A transfer
     that only changed the designation is recorded as a designation change. */
  try {
    const { recordGrowthEvent } = await import('@/lib/growth-history');
    const label = (id: string | null | undefined) => (id && maps.desig.get(id)) || null;
    const dept = (id: string | null | undefined) => (id && maps.dept.get(id)) || null;
    const branch = (id: string | null | undefined) => (id && maps.branch.get(id)) || null;
    const actorRow = ctx.actorId ? await db.user.findUnique({ where: { id: ctx.actorId }, select: { name: true } }).catch(() => null) : null;
    await recordGrowthEvent(db, {
      employeeId: t.employeeId,
      eventType: changes.length === 1 && /^Designation /.test(changes[0]) ? 'designation_change' : 'transfer',
      eventDate: t.transferDate ? new Date(t.transferDate) : new Date(),
      fromLabel: [dept(t.fromDepartmentId), branch(t.fromBranchId), label(t.fromDesignationId)].filter(Boolean).join(' · ') || null,
      toLabel: [dept(t.toDepartmentId) || dept(t.fromDepartmentId), branch(t.toBranchId) || branch(t.fromBranchId), label(t.toDesignationId)].filter(Boolean).join(' · ') || null,
      reason: t.reason || null,
      approvedBy: (actorRow as { name?: string | null } | null)?.name || 'HR',
      sourceTable: 'transfer',
      sourceId: ctx.transferId || t.id,
      requestNo: ctx.requestNo || t.requestNo || null,
      createdBy: ctx.actorId,
    });
  } catch (e) {
    console.warn('[Transfer finalize] growth-history entry skipped:', e instanceof Error ? e.message : e);
  }

  // 2. Employee code regeneration on department change (existing Employee Code setting)
  if (employeeUpdateOk && t.toDepartmentId && String(t.toDepartmentId) !== String(t.fromDepartmentId || '')) {
    try {
      const rules = await getEmpModuleRules(db, ctx.tenantId || 'shared');
      if (rules.employeeCode.regenerateOnTransfer) {
        const dep = await db.department.findUnique({ where: { id: t.toDepartmentId }, select: { code: true, name: true } }).catch(() => null);
        const deptCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
        const gen = await nextEmployeeCode(db, ctx.tenantId || 'shared', { employmentType: null, departmentCode: deptCode, manualId: null });
        if (gen?.code) {
          await db.employee.update({ where: { id: t.employeeId }, data: { employeeId: gen.code } }).catch(() => null);
          await db.$executeRawUnsafe(`UPDATE "EmployeeCompanyMapping" SET "employeeCode"=$1 WHERE "employeeId"=$2 AND "isPrimary"=true`, gen.code, t.employeeId).catch(() => null);
          await addAudit(db, ctx.actorId, 'TRANSFER_EMPLOYEE_CODE_REGENERATED', `Employee code of ${employeeName} re-issued as ${gen.code} (series ${gen.seriesName}) after department change.`);
        }
      }
    } catch (e) {
      console.warn('[Transfer finalize] code regeneration skipped:', e);
    }
  }

  // 3. Move reportees (BUG_518)
  if (ctx.options.moveReportees && ctx.reporteePlan?.length) {
    const moved = await moveReporteesNow(db, ctx);
    if (moved.length) await addAudit(db, ctx.actorId, 'TRANSFER_REPORTEES_MOVED', `Reportees of ${employeeName} re-assigned: ${moved.join('; ')}.${reqTag}`);
  }

  // 4. Leave & attendance policy assignment (BUG_519) — from the EFFECTIVE date:
  //    approved today → applied now; approved for a future date → stored on the
  //    row and applied by the next transfer-list load once the date is due.
  const empPolicies = await db.employee.findUnique({ where: { id: t.employeeId }, select: { leavePolicyId: true, attendancePolicyId: true } }).catch(() => null);
  if (ctx.options.applyPolicies) {
    const isFutureDated = effDate > todayStr();
    if (isFutureDated) {
      try {
        await db.$executeRawUnsafe(
          `UPDATE "Transfer" SET "pendingPolicyApply" = $1::jsonb, "updatedAt" = NOW() WHERE "id" = $2`,
          JSON.stringify({ policies: ctx.policies, actorId: ctx.actorId, actorRole: ctx.actorRole, requestNo: ctx.requestNo || null, scheduledFor: effDate }), ctx.transferId,
        );
      } catch (e) { console.warn('[Transfer finalize] deferred policy apply could not be stored:', e); }
      await addAudit(db, ctx.actorId, 'TRANSFER_POLICIES_SCHEDULED',
        `Policies for ${employeeName} after transfer — Leave: ${ctx.policies.leavePolicyId ? 'new policy' : 'unchanged'}, Attendance: ${ctx.policies.attendancePolicyId ? 'new policy' : 'unchanged'} — will be applied from the effective date ${effDate} (balance handling: ${ctx.policies.balanceOnTransfer || 'carry forward (pro-rated)'}; attendance cut-off: ${ctx.policies.attendanceCutOff || 'effective date'}; pending leave: ${ctx.policies.pendingLeaveHandling || 're-route to new approver'}).${reqTag}`);
    } else {
      const applied = await assignPoliciesNow(db, ctx, empPolicies);
      if (applied.length) {
        await addAudit(db, ctx.actorId, 'TRANSFER_POLICIES_ASSIGNED',
          `Policies applied for ${employeeName} after transfer effective ${effDate}: ${applied.join(' · ')}.${reqTag}`);
      }
    }
  }

  // 5. Transfer letter (BUG_519)
  let letterId: string | null = null;
  let letterTitle: string | null = null;
  let letterDocumentId: string | null = null;
  if (ctx.options.generateLetter) {
    const letter = await generateTransferLetterDoc(db, ctx, {
      employeeName, employeeEmail: emp?.email || '', employeeCode,
      currentDesignation: nm(maps.desig, t.fromDesignationId),
      newDesignation: nm(maps.desig, t.toDesignationId),
      currentDepartment: nm(maps.dept, t.fromDepartmentId),
      newDepartment: nm(maps.dept, t.toDepartmentId),
      currentBranch: nm(maps.branch, t.fromBranchId),
      newBranch: nm(maps.branch, t.toBranchId),
      newReportingManager: nm(maps.emp, t.reportingManagerId),
      effectiveDate: effDate,
    });
    letterId = letter.id;
    letterTitle = letter.title;
    letterDocumentId = letter.documentId || null;
    if (letter.id) await addAudit(db, ctx.actorId, 'TRANSFER_LETTER_GENERATED', `Transfer letter "${letter.title}" generated for ${employeeName}${letterDocumentId ? ' and stored in the employee Documents (PDF v1)' : ''}.`);
    else await addAudit(db, ctx.actorId, 'TRANSFER_LETTER_FAILED', `Transfer letter for ${employeeName} could not be generated (logged server-side).`);
  }

  // 6. Notifications — employee + old manager + new manager (+ reportees)
  const oldMgrEmail = maps.empEmail.get(String(oldManagerId)) || null;
  const newMgrEmail = maps.empEmail.get(String(t.reportingManagerId || '')) || null;
  const notifications = await sendFinalNotifications(db, ctx, {
    employeeUserId: emp?.userId || t.employeeUserId || null,
    employeeEmail: emp?.email || t.email || null,
    employeeName,
    oldManagerUserId: maps.empUserId.get(String(oldManagerId)) || null,
    oldManagerEmail: oldMgrEmail,
    oldManagerName: nm(maps.emp, oldManagerId),
    newManagerUserId: maps.empUserId.get(String(t.reportingManagerId || '')) || null,
    newManagerEmail: newMgrEmail,
    newManagerName: nm(maps.emp, t.reportingManagerId),
    effectiveDate: effDate,
    summary,
  }, letterTitle);
  await addAudit(db, ctx.actorId, 'TRANSFER_NOTIFICATIONS_SENT',
    `Notifications for ${employeeName}'s transfer: ${notifications.map(n => `${String(n.to)}${n.emailSent ? ' emailed' : n.emailError ? ` email failed (${String(n.emailError)})` : ' in-app only'}`).join('; ')}.${reqTag}`);
  try {
    await db.$executeRawUnsafe(`UPDATE "Transfer" SET "notificationHistory" = $1::jsonb, "updatedAt" = NOW() WHERE "id" = $2`, JSON.stringify(notifications), ctx.transferId);
  } catch { /* non-critical */ }

  // 7. Transfer row → approved
  const decisionDate = new Date();
  const history = (pjT(t.approvalHistory) || []) as Array<Record<string, unknown>>;
  history.push({ action: 'approve', actorId: ctx.actorId, role: ctx.actorRole, level: 'final', requestNo: ctx.requestNo || null, decisionDate: decisionDate.toISOString(), note: 'Transfer approved — side effects applied' });
  try {
    await db.$executeRawUnsafe(
      `UPDATE "Transfer" SET "status"='approved', "approvedById"=$1, "approverId"=$1, "approvedAt"=$2, "decisionDate"=$2, "currentApprovalLevel" = GREATEST("currentApprovalLevel", 1), "approvalHistory"=$3::jsonb, "updatedAt"=NOW() WHERE "id"=$4`,
      ctx.actorId, decisionDate, JSON.stringify(history), ctx.transferId,
    );
  } catch (e) {
    console.error('[Transfer finalize] Transfer row update failed:', e);
  }
  await addAudit(db, ctx.actorId, 'TRANSFER_APPROVED',
    `Transfer approved for ${employeeName}${employeeCode ? ` (${employeeCode})` : ''}: ${summary}. Effective ${effDate}.${letterId ? ' Transfer letter generated.' : ''}${employeeUpdateOk ? '' : ' WARNING: employee record not updated.'}${reqTag}`);

  return { employeeUpdateOk, letterId, letterDocumentId, notifications };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/**
 * GET /api/employees/transfer
 *
 * Returns transfer request records stored in the `Transfer` table.
 *
 * Query params:
 *   ?employeeId=<id>   — filter transfers by employee; ALSO returns the
 *                        employee's real current assignment (names resolved
 *                        from ids), leave balance and direct reportees
 *                        (BUG_517/BUG_518)
 *   ?status=<status>   — filter by status (pending, approved, rejected, cancelled)
 *   ?page=<n>          — pagination (default 1)
 *   ?limit=<n>         — page size (default 20)
 *   ?workflow=1        — include the CONFIGURED transfer approval workflow
 *                        tiers for the Approval Flow panel (BUG_522)
 *   ?letterOf=<id>     — return the generated transfer letter for a row
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // HRMS_BUG_296 — the list joins the project columns; make sure they exist
    // (tenants whose Transfer table predates the inline sync).
    await ensureTransferSchema(db).catch(() => null);

    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const employeeId = searchParams.get('employeeId');
    const status = searchParams.get('status');
    const wantWorkflow = searchParams.get('workflow') === '1';
    const letterOf = searchParams.get('letterOf');
    const tenantId = String((decoded as { tenantId?: string }).tenantId || '');

    /* ─── ?letterOf=<transferId> — the generated transfer letter ─── */
    if (letterOf) {
      let letter: { id: string | null; title: string; content: string } | null = null;
      try {
        const tRows = await db.$queryRawUnsafe(`SELECT "letterId", "letterHtml" FROM "Transfer" WHERE "id" = $1 LIMIT 1`, letterOf) as Array<{ letterId: string | null; letterHtml: string | null }>;
        const row = tRows?.[0];
        if (row?.letterId) {
          const lRows = await db.$queryRawUnsafe(`SELECT "id","title","content" FROM "Letter" WHERE "id" = $1 LIMIT 1`, row.letterId) as Array<{ id: string; title: string; content: string }>;
          if (lRows?.[0]) letter = { id: lRows[0].id, title: lRows[0].title, content: lRows[0].content };
        }
        if (!letter && row?.letterHtml) letter = { id: null, title: 'Transfer Letter', content: String(row.letterHtml) };
      } catch { /* no letter yet */ }
      return NextResponse.json({ letter }, { headers: corsHeaders() });
    }

    // ─── Inline schema-sync for Transfer table ───
    try {
      const syncStatements = [
        `CREATE TABLE IF NOT EXISTS "Transfer" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "fromDepartmentId" TEXT, "toDepartmentId" TEXT, "fromDesignationId" TEXT, "toDesignationId" TEXT, "fromBranchId" TEXT, "toBranchId" TEXT, "transferDate" TIMESTAMP(3), "transferType" TEXT, "reason" TEXT, "reportingManagerId" TEXT, "comments" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "submittedById" TEXT, "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "Transfer_pkey" PRIMARY KEY ("id"))`,
        `CREATE INDEX IF NOT EXISTS "Transfer_employeeId_idx" ON "Transfer"("employeeId")`,
        `CREATE INDEX IF NOT EXISTS "Transfer_status_idx" ON "Transfer"("status")`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "promotionDetails" JSONB`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterId" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "letterHtml" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "costCenter" TEXT`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "pendingPolicyApply" JSONB`,
        `ALTER TABLE "Transfer" ADD COLUMN IF NOT EXISTS "finalizeClaimedAt" TIMESTAMP(3)`,
      ];
      for (const sql of syncStatements) {
        try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
      }
    } catch { /* non-fatal */ }

    /* ─── ?employeeId=<id> — current assignment, reportees, policies ───
       (extras are merged into the list response below so callers that filter
       the list by employeeId still get their transfers back) */
    const responseExtras: Record<string, unknown> = {};

    if (employeeId) {
      try {
        const curRows = await db.$queryRawUnsafe(
          `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."costCenter", e."departmentId", e."designationId", e."branchId", e."reportingManagerId", e."leavePolicyId", e."attendancePolicyId", e."companyId", e."employeeStatus",
                  d."name" AS "departmentName", ds."title" AS "designationTitle", b."name" AS "branchName",
                  m."firstName" AS "mgrFirst", m."lastName" AS "mgrLast"
           FROM "Employee" e
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" ds ON ds."id" = e."designationId"
           LEFT JOIN "Branch" b ON b."id" = e."branchId"
           LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"
           WHERE e."id" = $1 LIMIT 1`, employeeId,
        ) as Array<Record<string, any>>;
        const cur = curRows?.[0] || null;

        // Leave balance (BUG_517) — the same source + display rules as
        // /api/leave/balance (current-year LeaveBalance rows normalized through
        // lib/leave-balance-rules: gender-appropriate types, probation zeroing).
        let leaveBalanceLabel = 'Not available';
        let leaveBalanceBreakdown: Array<{ type: string; remaining: number }> = [];
        try {
          const year = new Date().getFullYear();
          const balances = await db.leaveBalance.findMany({
            where: { employeeId, year },
            include: { leaveType: { select: { id: true, name: true, code: true, probationRestricted: true } } },
          });
          const onProbation = String(cur?.employeeStatus || '').toLowerCase() === 'probation';
          const normalized = normalizeLeaveBalances(balances as any[], { probation: onProbation });
          const total = normalized.reduce((sum, b) => sum + (Number((b as any).remaining) || 0), 0);
          leaveBalanceBreakdown = normalized.map(b => ({ type: (b as any).leaveType?.name || (b as any).leaveType?.code || 'Leave', remaining: Number((b as any).remaining) || 0 }));
          leaveBalanceLabel = onProbation
            ? 'Probation — leave restricted until confirmation'
            : normalized.length ? `${total} day${total === 1 ? '' : 's'}` : 'Not available';
        } catch { /* stays 'Not available' */ }

        // Policy names — mapped on the employee record (BUG_520 current side).
        const [leavePolicyName, attendancePolicyName] = await Promise.all([
          policyTitleFor(db, cur?.leavePolicyId),
          policyTitleFor(db, cur?.attendancePolicyId),
        ]);

        // Policy masters for the after-transfer mapping (BUG_520) — the same
        // storage the employee-policies route uses (Policy category rows).
        let leaveMasters: Array<{ id: string; name: string; description: string | null }> = [];
        let attendanceMasters: Array<{ id: string; name: string; description: string | null }> = [];
        try {
          const lp = await db.policy.findMany({ where: { category: 'leave', status: 'active' }, select: { id: true, title: true, description: true, companyId: true }, orderBy: { title: 'asc' } });
          leaveMasters = (lp as Array<{ id: string; title: string; description: string | null; companyId: string | null }>).map(p => ({ id: p.id, name: p.title, description: p.description || null }));
          const ap = await db.policy.findMany({ where: { category: 'attendance', status: 'active' }, select: { id: true, title: true, description: true, companyId: true }, orderBy: { title: 'asc' } });
          attendanceMasters = (ap as Array<{ id: string; title: string; description: string | null; companyId: string | null }>).map(p => ({ id: p.id, name: p.title, description: p.description || null }));
        } catch { /* masters stay empty — the UI shows 'No policy configured' */ }
        const pick = (list: Array<{ id: string; name: string; description?: string | null; companyId?: string | null }>) =>
          list.find(p => p.companyId && cur?.companyId && String(p.companyId) === String(cur.companyId)) || list[0] || null;
        const sugLeave = pick(leaveMasters);
        const sugAtt = pick(attendanceMasters);

        responseExtras.current = {
          departmentId: cur?.departmentId || null,
          department: cur?.departmentName || '—',
          designationId: cur?.designationId || null,
          designation: cur?.designationTitle || '—',
          branchId: cur?.branchId || null,
          branch: cur?.branchName || '—',
          reportingManagerId: cur?.reportingManagerId || null,
          reportingManager: cur?.mgrFirst ? `${String(cur.mgrFirst).trim()} ${String(cur.mgrLast || '').trim()}`.trim() : '—',
          costCenter: cur?.costCenter || '',
          leaveBalanceLabel,
          leaveBalanceBreakdown,
          leavePolicyName: leavePolicyName || 'Not recorded',
          attendancePolicyName: attendancePolicyName || 'Not recorded',
        };
        // HRMS_BUG_296 — the employee's current project (active allocation) for the From-Project field.
        try {
          const activeProject = await currentProjectAllocation(db, employeeId);
          responseExtras.currentProject = activeProject
            ? { id: activeProject.projectId, name: activeProject.projectName || '—', allocationPct: activeProject.allocationPct, role: activeProject.role || null }
            : null;
        } catch { responseExtras.currentProject = null; }
        // Open projects for the To-Project picker (draft / active / on_hold).
        try {
          const projectRows = await db.$queryRawUnsafe(
            `SELECT "id", "name", "code", "status" FROM "Project" WHERE COALESCE("status", '') NOT IN ('completed', 'cancelled', 'closed') ORDER BY "name" ASC LIMIT 500`,
          ).catch(() => []) as Array<{ id: string; name: string; code: string | null; status: string }>;
          responseExtras.projects = (projectRows || []).map((p) => ({ id: p.id, name: p.name, code: p.code || null, status: p.status }));
        } catch { responseExtras.projects = []; }
        responseExtras.policies = {
          leave: leaveMasters.map(p => ({ id: p.id, name: p.name })),
          attendance: attendanceMasters.map(p => ({ id: p.id, name: p.name })),
          suggestedLeave: sugLeave ? { id: sugLeave.id, name: sugLeave.name } : null,
          suggestedAttendance: sugAtt ? { id: sugAtt.id, name: sugAtt.name } : null,
          leaveNotes: [sugLeave?.description || null, sugAtt?.description || null].filter(Boolean).map(s => String(s).slice(0, 240)),
        };
      } catch (e) {
        console.error('[Transfer GET] current-assignment load failed:', e);
      }

      // BUG_518 — actual direct reports of the selected employee
      try {
        const repRows = await db.$queryRawUnsafe(
          `SELECT r."id", r."firstName", r."lastName", r."employeeId" AS "code", ds."title" AS "designation"
           FROM "Employee" r
           LEFT JOIN "Designation" ds ON ds."id" = r."designationId"
           WHERE r."reportingManagerId" = $1 AND r."status" NOT IN ('terminated', 'resigned')
           ORDER BY r."firstName" ASC`, employeeId,
        ) as Array<Record<string, any>>;
        responseExtras.reportees = repRows.map(r => ({
          id: r.id,
          name: `${String(r.firstName || '').trim()} ${String(r.lastName || '').trim()}`.trim() || '—',
          code: r.code || '',
          designation: r.designation || '',
        }));
      } catch (e) {
        console.error('[Transfer GET] reportees query failed:', e);
        responseExtras.reportees = [];
      }
    }

    // BUG_522 — the CONFIGURED workflow for the Approval Flow panel
    if (wantWorkflow) {
      try {
          const wf = await getActiveWorkflow(db, tenantId, 'transfer');
          responseExtras.approvalFlow = wf
            ? {
                configured: true,
                tiers: wf.tiers.map((t: WorkflowTier) => ({
                  label: t.approverName || APPROVER_TYPE_LABELS[t.approverType] || t.approverType,
                  approverType: t.approverType,
                })),
                options: wf.options,
              }
            : { configured: false, tiers: [], options: null };
      } catch { responseExtras.approvalFlow = { configured: false, tiers: [], options: null }; }
    }

    /* ─── BUG_316 — active employees only for the Select Employee picker ───
       status active + joined (DOJ <= today) + NO pending/approved (or
       processing) Termination and NO pending/approved/notice-period
       Resignation (NOT EXISTS — separated staff never appear as movable
       people). The page falls back to a client-side filter of the same rule.
       BUG-TRANSFER-PICKER-NULL — on databases without the Termination or
       Resignation tables (Postgres 42P01) the query threw and the catch
       silently delivered an EMPTY eligible list, so the picker could render
       nothing. Detect that case and retry the same rule without the
       separation NOT EXISTS clauses instead of giving up. */
    const mapEligRows = (rows: Array<Record<string, unknown>> | null | undefined) => (rows || []).map((e) => ({
      id: e.id,
      code: e.code || '',
      name: `${String(e.firstName || '').trim()} ${String(e.lastName || '').trim()}`.trim(),
      designation: e.designation || '',
      designationLevel: e.designationLevel ?? null,
      department: e.department || '',
      branch: e.branch || '',
      salary: e.salary != null ? Number(e.salary) : null,
      dateOfJoining: e.dateOfJoining,
      employeeStatus: e.employeeStatus || '',
    }));
    try {
      const eligRows = await db.$queryRawUnsafe(
        `SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."dateOfJoining", e."salary", e."employeeStatus",
                d."name" AS "department", des."title" AS "designation", des."level" AS "designationLevel", b."name" AS "branch"
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" des ON des."id" = e."designationId"
         LEFT JOIN "Branch" b ON b."id" = e."branchId"
         WHERE e."status" = 'active'
           AND (e."dateOfJoining" IS NULL OR e."dateOfJoining" <= NOW())
           AND (e."employeeStatus" IS NULL OR e."employeeStatus" NOT IN ('terminated','resigned','exited','relieved'))
           AND NOT EXISTS (SELECT 1 FROM "Termination" t WHERE t."employeeId" = e."id" AND t."status" IN ('pending','approved','processing'))
           AND NOT EXISTS (SELECT 1 FROM "Resignation" r WHERE r."employeeId" = e."id" AND r."status" IN ('pending','pending_approval','notice_period','approved'))
         ORDER BY e."firstName" ASC, e."lastName" ASC
         LIMIT 500`,
      ) as Array<Record<string, unknown>>;
      responseExtras.eligibleEmployees = mapEligRows(eligRows);
    } catch (err) {
      const msg = String((err as any)?.message || '');
      const pgCode = String((err as any)?.meta?.code || (err as any)?.code || '');
      if (pgCode.includes('42P01') || msg.includes('42P01') || /relation "(Termination|Resignation)" does not exist/i.test(msg)) {
        try {
          const rows2 = await db.$queryRawUnsafe(
            `SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."dateOfJoining", e."salary", e."employeeStatus",
                    d."name" AS "department", des."title" AS "designation", des."level" AS "designationLevel", b."name" AS "branch"
             FROM "Employee" e
             LEFT JOIN "Department" d ON d."id" = e."departmentId"
             LEFT JOIN "Designation" des ON des."id" = e."designationId"
             LEFT JOIN "Branch" b ON b."id" = e."branchId"
             WHERE e."status" = 'active'
               AND (e."dateOfJoining" IS NULL OR e."dateOfJoining" <= NOW())
               AND (e."employeeStatus" IS NULL OR e."employeeStatus" NOT IN ('terminated','resigned','exited','relieved'))
             ORDER BY e."firstName" ASC, e."lastName" ASC
             LIMIT 500`,
          ) as Array<Record<string, unknown>>;
          responseExtras.eligibleEmployees = mapEligRows(rows2);
        } catch { responseExtras.eligibleEmployees = []; }
      } else {
        console.error('[Transfer GET] eligible employees query failed:', err);
        responseExtras.eligibleEmployees = [];
      }
    }

    /* ─── Recent transfers list (+ engine approval status, BUG_522) ─── */
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (employeeId) {
      params.push(employeeId);
      // Qualified with t. — the query joins Employee (which also has an
      // "employeeId" column) and Postgres raises 42702 "ambiguous" otherwise.
      conditions.push(`t."employeeId" = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conditions.push(`t."status" = $${params.length}`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    let total = 0;
    try {
      const countRows = await db.$queryRawUnsafe(
        `SELECT COUNT(*)::int AS count FROM "Transfer" t ${whereClause}`,
        ...params,
      ) as any[];
      total = countRows?.[0]?.count || 0;
    } catch (err) {
      console.error('[Transfer GET] count failed:', err);
    }

    let rows: any[] = [];
    try {
      const offset = (page - 1) * limit;
      const queryParams = [...params, limit, offset];
      rows = await db.$queryRawUnsafe(
        `SELECT t.*,
           e."firstName" AS "employeeFirstName",
           e."lastName"  AS "employeeLastName",
           e."employeeId" AS "employeeCode",
           fd."name" AS "fromDepartmentName",
           td."name" AS "toDepartmentName",
           fdes."title" AS "fromDesignationTitle",
           tdes."title" AS "toDesignationTitle",
           fb."name" AS "fromBranchName",
           tb."name" AS "toBranchName",
           fp."name" AS "fromProjectName",
           tp."name" AS "toProjectName"
         FROM "Transfer" t
         LEFT JOIN "Employee" e ON e."id" = t."employeeId"
         LEFT JOIN "Department" fd ON fd."id" = t."fromDepartmentId"
         LEFT JOIN "Department" td ON td."id" = t."toDepartmentId"
         LEFT JOIN "Designation" fdes ON fdes."id" = t."fromDesignationId"
         LEFT JOIN "Designation" tdes ON tdes."id" = t."toDesignationId"
         LEFT JOIN "Branch" fb ON fb."id" = t."fromBranchId"
         LEFT JOIN "Branch" tb ON tb."id" = t."toBranchId"
         LEFT JOIN "Project" fp ON fp."id" = t."fromProjectId"
         LEFT JOIN "Project" tp ON tp."id" = t."toProjectId"
         ${whereClause}
         ORDER BY t."createdAt" DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        ...queryParams,
      ) as any[];
    } catch (err) {
      console.error('[Transfer GET] query failed:', err);
      // Keep the computed ?employeeId=/workflow extras AND surface a short
      // debug marker so a broken Transfer table never blanks the form data.
      return NextResponse.json({
        transfers: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        ...responseExtras,
        debugError: String((err as Error)?.message || err).slice(0, 220),
      }, { headers: corsHeaders() });
    }

    // BUG_522 — live engine status per row (one engine query, then map by refId)
    let engineByRef = new Map<string, ApprovalRequestInfo>();
    try {
      const reqs = await listRequestHistory(db, tenantId, { requestType: 'transfer', limit: 300 });
      engineByRef = new Map(reqs.map(r => [r.refId, r]));
    } catch { /* engine tables may not exist yet — rows fall back to their own status */ }

    /* ─── BUG_519/522 — self-heal for requests decided from My Approvals.
       The approval ENGINE completes the request there (POST
       /api/employees/approval-requests), but the module side effects live in
       THIS route: employee record, reportees, policies, transfer letter and the
       employee / old manager / new manager notifications. Every engine-APPROVED
       request whose Transfer row is still pending is finalized here — once
       (claim on finalizeClaimedAt), by the last approver as actor. Engine-
       REJECTED requests are mirrored to the row and the employee is told.
       Deferred policy application (future effective date at approval time) is
       applied once the date is due. ─── */
    let healed = false;
    const actorRoleOf = async (userId: string | null | undefined): Promise<string> => {
      if (!userId) return 'system';
      try { return String((await db.user.findUnique({ where: { id: userId }, select: { role: true } }))?.role || 'system'); } catch { return 'system'; }
    };
    for (const r of rows) {
      try {
        const req = engineByRef.get(r.id) || null;
        if (req && req.status === 'approved' && String(r.status || '') === 'pending') {
          const claimed = await db.$executeRawUnsafe(
            `UPDATE "Transfer" SET "finalizeClaimedAt" = NOW(), "updatedAt" = NOW() WHERE "id" = $1 AND "finalizeClaimedAt" IS NULL`, r.id,
          ).catch(() => 0);
          if (Number(claimed) === 1) {
            const finalStep = [...req.steps].filter(st => st.status === 'approved').sort((a, b) => b.levelNo - a.levelNo)[0];
            const actorId = finalStep?.decidedBy || req.requesterUserId || String((decoded as any).userId || '') || null;
            const ctx: FinalizeCtx = {
              tenantId, actorId: actorId || 'system', actorRole: await actorRoleOf(actorId), transferId: r.id,
              transfer: r, requestNo: req.requestNo,
              options: metaOptions(req.meta), reporteePlan: metaReporteePlan(req.meta),
              reporteeOptions: metaReporteeOptions(req.meta), policies: metaPolicies(req.meta),
            };
            await finalizeTransfer(db, ctx);
            r.status = 'approved';
            await addAudit(db, actorId, 'TRANSFER_ENGINE_APPROVAL_APPLIED',
              `Approval request ${req.requestNo} was completed from My Approvals — transfer side effects (employee record, reportees, policies, letter, notifications) applied for ${r.employeeFirstName || ''} ${r.employeeLastName || ''}.`.replace(/\s+/g, ' '));
            healed = true;
          }
        } else if (req && req.status === 'rejected' && String(r.status || '') === 'pending') {
          const rejectedStep = [...req.steps].filter(st => st.status === 'rejected').sort((a, b) => b.levelNo - a.levelNo)[0];
          const actorId = rejectedStep?.decidedBy || null;
          const reason = rejectedStep?.comments || 'Rejected by the approver';
          const decisionDate = rejectedStep?.decidedAt ? new Date(rejectedStep.decidedAt) : new Date();
          const history = (pjT(r.approvalHistory) || []) as Array<Record<string, unknown>>;
          history.push({ action: 'reject', actorId, role: await actorRoleOf(actorId), level: req.currentLevel, requestNo: req.requestNo, decisionDate: decisionDate.toISOString(), rejectionReason: reason });
          await db.$executeRawUnsafe(
            `UPDATE "Transfer" SET "status"='rejected', "rejectionReason"=$1, "approvedById"=$2, "approverId"=$2, "approvedAt"=$3, "decisionDate"=$3, "currentApprovalLevel"=$4, "approvalHistory"=$5::jsonb, "updatedAt"=NOW() WHERE "id"=$6`,
            reason, actorId, decisionDate, req.currentLevel, JSON.stringify(history), r.id,
          );
          const employeeName = `${r.employeeFirstName || ''} ${r.employeeLastName || ''}`.trim() || 'the employee';
          await addAudit(db, actorId, 'TRANSFER_ENGINE_REJECTION_APPLIED',
            `Approval request ${req.requestNo} was rejected from My Approvals at level ${req.currentLevel}/${req.totalLevels} — transfer of ${employeeName} rejected. Reason: ${reason}`);
          const empMaps = await idNameMaps(db, { employees: [r.employeeId] });
          const empUserId = empMaps.empUserId.get(String(r.employeeId)) || null;
          const empEmail = empMaps.empEmail.get(String(r.employeeId)) || null;
          if (empUserId || empEmail) {
            await notifyTransfer(db, tenantId, empUserId, empEmail, 'Transfer Request Rejected',
              `Your transfer request (${req.requestNo}) has been rejected at approval level ${req.currentLevel}. Reason: ${reason}`);
          }
          r.status = 'rejected'; r.rejectionReason = reason; r.decisionDate = decisionDate;
          healed = true;
        }
        // Deferred policy application (future effective date) now due
        if (String(r.status || '') === 'approved' && r.pendingPolicyApply && localDateStr(r.transferDate) <= todayStr()) {
          const pending = (typeof r.pendingPolicyApply === 'string' ? JSON.parse(r.pendingPolicyApply) : r.pendingPolicyApply) as { policies?: FinalizeCtx['policies']; actorId?: string; actorRole?: string; requestNo?: string | null } | null;
          const actorId = pending?.actorId || String((decoded as any).userId || '') || null;
          const empPol = await db.employee.findUnique({ where: { id: r.employeeId }, select: { leavePolicyId: true, attendancePolicyId: true } }).catch(() => null);
          const ctx: FinalizeCtx = {
            tenantId, actorId: actorId || 'system', actorRole: pending?.actorRole || await actorRoleOf(actorId), transferId: r.id, transfer: r,
            requestNo: pending?.requestNo || r.requestNo || null,
            options: { generateLetter: false, notifyOldNewManager: false, applyPolicies: true, moveReportees: false },
            reporteePlan: [], reporteeOptions: { movePendingApprovals: false, notifyReportees: false },
            policies: { ...(pending?.policies || {}) },
          };
          const applied = await assignPoliciesNow(db, ctx, empPol);
          await db.$executeRawUnsafe(`UPDATE "Transfer" SET "pendingPolicyApply" = NULL, "updatedAt" = NOW() WHERE "id" = $1`, r.id);
          await addAudit(db, actorId, 'TRANSFER_POLICIES_APPLIED_FROM_EFFECTIVE_DATE',
            `Deferred policy application for ${r.employeeFirstName || ''} ${r.employeeLastName || ''} executed on the effective date ${localDateStr(r.transferDate)}: ${applied.join(' · ')}.`);
          r.pendingPolicyApply = null;
          healed = true;
        }
      } catch (healErr) {
        console.warn('[Transfer GET] self-heal skipped for', r.id, ':', healErr instanceof Error ? healErr.message : healErr);
      }
    }
    if (healed) {
      // Refresh the healed rows so the response reflects the final state.
      try {
        const fresh = await db.$queryRawUnsafe(
          `SELECT "id","status","rejectionReason","decisionDate","approvedAt","letterId","pendingPolicyApply" FROM "Transfer" WHERE "id" = ANY($1::text[])`,
          rows.map((x: any) => x.id),
        ) as Array<Record<string, any>>;
        for (const f of fresh) {
          const row = rows.find((x: any) => x.id === f.id);
          if (row) Object.assign(row, f);
        }
      } catch { /* non-critical */ }
    }

    /* ─── BUG_310 — backfill readable TRF-xxx request numbers lazily: rows
       created before the numbering rollout (requestNo NULL) draw the next
       number on the first list load. Engine-routed rows keep their REQ-xxx
       engine number — the engine request is always resolved by refId, never
       by this column, so the snapshot below never collides with it. ─── */
    try {
      const missing = rows.filter((r: any) => !r.requestNo).slice(0, 25);
      for (const r of missing) {
        const no = await nextRequestNumber(db, tenantId, 'transfer');
        await db.$executeRawUnsafe(`UPDATE "Transfer" SET "requestNo" = $1, "updatedAt" = NOW() WHERE "id" = $2 AND "requestNo" IS NULL`, no, r.id).catch(() => undefined);
        r.requestNo = r.requestNo || no;
      }
    } catch { /* numbering is cosmetic — never block the list */ }

    const transfers = rows.map((r: any) => {
      const req = engineByRef.get(r.id) || null;
      return {
        id: r.id,
        requestNo: r.requestNo || null, // BUG_310 — TRF-001 shown in the pages/lists
        employeeId: r.employeeId,
        employeeName: `${r.employeeFirstName || ''} ${r.employeeLastName || ''}`.trim() || 'Unknown',
        employeeCode: r.employeeCode || '—',
        fromDepartment: r.fromDepartmentName || '—',
        toDepartment: r.toDepartmentName || '—',
        fromDesignation: r.fromDesignationTitle || '—',
        toDesignation: r.toDesignationTitle || '—',
        fromLocation: r.fromBranchName || '—',
        toLocation: r.toBranchName || '—',
        // HRMS_BUG_296 — Project-to-Project transfer
        fromProjectId: r.fromProjectId || null,
        toProjectId: r.toProjectId || null,
        fromProject: r.fromProjectName || null,
        toProject: r.toProjectName || null,
        transferDate: r.transferDate,
        transferType: r.transferType || 'permanent',
        reason: r.reason || '',
        status: r.status,
        statusLabel: transferStatusLabel(r, req),
        approval: approvalView(req),
        comments: r.comments || '',
        reportingManagerId: r.reportingManagerId || null,
        approverId: r.approverId || r.approvedById || null,
        decisionDate: r.decisionDate || r.approvedAt || null,
        rejectionReason: r.rejectionReason || null,
        promotionDetails: r.promotionDetails || null,
        letterId: r.letterId || null,
        // BUG_520 — policies approved for a future effective date are applied on it
        policyApplyScheduledFor: r.pendingPolicyApply ? localDateStr(r.transferDate) : null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

    return NextResponse.json(
      { transfers, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }, ...responseExtras },
      { headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Get transfers error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/**
 * POST /api/employees/transfer
 *
 * BUG_516 — validates that at least ONE assignment changed and the effective
 * date is today or later (per-field 400). BUG_522 — the request is routed
 * through the shared approval engine (startApprovalRequest). BUG_513 — with no
 * Active transfer workflow the request is refused with a clear 409 BEFORE any
 * row is inserted (no direct apply).
 */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // ─── Employee Module rules — Access matrix: "Transfer" → Create ───
    const rulesTenantId = (decoded as any).tenantId || null;
    if (rulesTenantId) {
      const rules = await getEmpModuleRules(db as any, rulesTenantId);
      const deny = empDenyReason(rules, String(decoded.role ?? ''), 'Transfer', 'Create');
      if (deny) return NextResponse.json({ error: deny }, { status: 403, headers: corsHeaders() });
    }

    const body = await request.json();
    const configuredTransfer = await loadEmployeeSetting(db as Record<string, any>, request, 'employee_transfer_config', {
      enabled: true,
      defaultTransferType: 'permanent',
      approvalRoles: ['tenant_admin', 'ceo', 'admin'],
      notifyReportingManager: true,
    });
    // Merge defaults for older partial tenant settings. Missing `enabled`
    // must not turn a previously configured workflow off.
    Object.assign(configuredTransfer as Record<string, any>, {
      enabled: true,
      defaultTransferType: 'permanent',
      approvalRoles: ['tenant_admin', 'ceo', 'admin'],
      notifyReportingManager: true,
    }, configuredTransfer);
    if (!configuredTransfer.enabled) return NextResponse.json({ error: 'Employee transfers are disabled in Employee Settings' }, { status: 409, headers: corsHeaders() });
    const {
      employeeId,
      newDepartment,
      newDesignation,
      newLocation,
      transferDate,
      transferType,
      reason,
      reportingManager,
      comments,
      promotionDetails,
      costCenter,
      // HRMS_BUG_296 — Project-to-Project transfer
      fromProjectId: fromProjectIdRaw,
      toProjectId: toProjectIdRaw,
    } = body;

    // ─── Promotion with transfer (kept from the previous flow: applied by HR
    // on submission, no approval chain) ───
    const isPromotion = String(transferType || body.type || '').trim() === 'Promotion with transfer';
    const promotion = promotionDetails && typeof promotionDetails === 'object' ? promotionDetails : null;
    // HRMS_BUG_296 — "Project to Project": the employee moves from one project
    // to another (ProjectAllocation), department / branch / designation stay.
    const isProjectTransfer = String(transferType || '').trim().toLowerCase() === PROJECT_TRANSFER_TYPE;
    const toProjectId = typeof toProjectIdRaw === 'string' ? toProjectIdRaw.trim() : '';
    const fromProjectId = typeof fromProjectIdRaw === 'string' ? fromProjectIdRaw.trim() : '';

    if (!employeeId) {
      return NextResponse.json(
        { error: 'Employee ID is required', fieldErrors: { employee: 'Employee ID is required.' } },
        { status: 400, headers: corsHeaders() }
      );
    }

    // BUG_517 — the CURRENT assignment comes from the DB record, never from
    // what the client claims (that mismatch produced the wrong "Current" data).
    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      // BUG_316 — status columns are read so separated staff are refused below.
      select: { id: true, firstName: true, lastName: true, email: true, userId: true, employeeId: true, departmentId: true, designationId: true, branchId: true, reportingManagerId: true, costCenter: true, status: true, employeeStatus: true },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });

    // ─── BUG_316 — terminated / resigned / exiting employees cannot be moved ───
    const empStatus = String((employee as any).employeeStatus || (employee as any).status || '').toLowerCase();
    if (['terminated', 'resigned', 'exited', 'relieved', 'inactive'].includes(empStatus)) {
      return NextResponse.json({ error: 'This employee has left the company or is separated — transfers and promotions are blocked' }, { status: 400, headers: corsHeaders() });
    }
    try {
      const sepRows = await db.$queryRawUnsafe(
        `SELECT
           (SELECT 1 FROM "Termination" t WHERE t."employeeId" = $1 AND t."status" IN ('pending','approved','processing') LIMIT 1) AS has_term,
           (SELECT 1 FROM "Resignation" r WHERE r."employeeId" = $1 AND r."status" IN ('pending','pending_approval','notice_period','approved') LIMIT 1) AS has_resig`,
        employeeId,
      ) as Array<{ has_term?: unknown; has_resig?: unknown }>;
      if (sepRows?.[0]?.has_term || sepRows?.[0]?.has_resig) {
        return NextResponse.json({ error: 'A termination or resignation is already in progress for this employee — transfers and promotions are blocked' }, { status: 400, headers: corsHeaders() });
      }
    } catch { /* separation tables may not exist on a legacy tenant */ }

    /* ─── HRMS_BUG_572 — server enforcement of the lateral rule ───
       The picker offers same-level designations only (transfer-move-rules);
       the API re-checks the Designations master so a crafted payload cannot
       move a Junior Tester into Senior Tester through a transfer. A
       "Promotion with transfer" must go to a higher (or same) level. */
    if (newDesignation && String(newDesignation) !== String(employee.designationId || '')) {
      const { validateDesignationMove } = await import('@/lib/move-validation');
      const move = await validateDesignationMove(db, {
        mode: isPromotion ? 'promotion' : 'lateral',
        currentDesignationId: employee.designationId,
        employeeDepartmentId: employee.departmentId,
        proposedId: newDesignation,
        promotionType: 'Promotion with transfer',
      });
      if (!move.ok) {
        return NextResponse.json(
          { error: move.error, fieldErrors: move.fieldErrors },
          { status: 400, headers: corsHeaders() },
        );
      }
    }

    // ─── BUG_516 — validation with per-field messages ───
    const fieldErrors: Record<string, string> = {};
    const dateErr = validateEffectiveDate(transferDate);
    if (dateErr) fieldErrors.transferDate = dateErr;

    if (isPromotion) {
      const hasChange = !!(newDesignation || newDepartment || newLocation || reportingManager || promotion?.newGrade || promotion?.revisedCtc);
      if (!hasChange) {
        fieldErrors.assignments = 'Select at least one change for the promotion — designation, grade, department, branch, reporting manager or revised CTC.';
      }
    } else if (isProjectTransfer) {
      // HRMS_BUG_296 — a project move is the change itself; the target project
      // must exist, be open (not completed / cancelled) and differ from the
      // project the employee is allocated to today.
      if (!toProjectId) {
        fieldErrors.toProject = 'Select the project the employee moves to.';
      } else {
        const projects = await db.$queryRawUnsafe(
          `SELECT "id", "name", "status" FROM "Project" WHERE "id" = $1 LIMIT 1`, toProjectId,
        ).catch(() => []) as Array<{ id: string; name: string; status: string }>;
        const target = projects?.[0];
        if (!target) {
          fieldErrors.toProject = 'Selected project was not found.';
        } else if (['completed', 'cancelled', 'closed'].includes(String(target.status || '').toLowerCase())) {
          fieldErrors.toProject = `Project "${target.name}" is ${target.status} — choose an active project.`;
        } else {
          const active = await currentProjectAllocation(db, employeeId);
          const currentProjectId = fromProjectId || active?.projectId || null;
          if (currentProjectId && String(currentProjectId) === String(toProjectId)) {
            fieldErrors.toProject = 'The employee is already allocated to this project.';
          }
        }
      }
    } else {
      // At least ONE changed assignment — compared against the DB record.
      const diff = (a: unknown, b: unknown) => typeof a === 'string' && String(a).trim() !== '' && String(a).trim() !== String(b ?? '').trim();
      const changed = {
        department: diff(newDepartment, employee.departmentId),
        designation: diff(newDesignation, employee.designationId),
        branch: diff(newLocation, employee.branchId),
        manager: diff(reportingManager, employee.reportingManagerId),
        costCenter: diff(costCenter, employee.costCenter),
      };
      if (!Object.values(changed).some(Boolean)) {
        fieldErrors.assignments = 'Select at least one new assignment — department, designation, branch, reporting manager or cost centre must change.';
      }
      // A picked manager must exist (only validated when it actually differs).
      if (changed.manager) {
        const mgr = await db.employee.findUnique({ where: { id: reportingManager }, select: { id: true } }).catch(() => null);
        if (!mgr) fieldErrors.reportingManager = 'Selected reporting manager is invalid.';
      }
    }
    if (Object.keys(fieldErrors).length > 0) {
      return NextResponse.json(
        { error: Object.values(fieldErrors)[0], fieldErrors },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ─── BUG_513 — honest workflow gate (no direct apply): a transfer must be
    // configured (and Active) in Approval Workflow Settings before a request
    // can start. The check runs BEFORE the Transfer row is inserted so no
    // pending row is left behind to block the employee (same contract as
    // termination / resignation / activation). Promotions keep their own
    // HR-applied flow.
    const tenantId = String(rulesTenantId || '');
    if (!isPromotion) {
      const transferWorkflow = await getActiveWorkflow(db, tenantId, 'transfer').catch(() => null);
      if (!transferWorkflow) {
        await addAudit(db, (decoded.userId as string) || null, 'TRANSFER_BLOCKED_NO_WORKFLOW',
          `Transfer for ${empName(employee)} was not started: no Active transfer workflow is configured (Approval Workflow Settings).`);
        return NextResponse.json(
          { error: 'Transfer workflow is not configured - set it up in Approval Workflow Settings (Employees > Approval Workflow Settings > Transfer) before submitting a transfer', code: 'WORKFLOW_NOT_CONFIGURED' },
          { status: 409, headers: corsHeaders() }
        );
      }
    }

    // ─── Inline schema-sync for Transfer table ───
    await ensureTransferSchema(db);

    const pending = await db.$queryRawUnsafe(`SELECT "id" FROM "Transfer" WHERE "employeeId" = $1 AND "status" = 'pending' LIMIT 1`, employeeId) as any[];
    if (pending?.length) {
      return NextResponse.json({ error: 'An active transfer request is already pending for this employee.' }, { status: 409, headers: corsHeaders() });
    }

    const transferId = `trf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const submittedById = decoded.userId as string;
    const now = new Date();
    const actorRole = String((decoded as any).role || '');

    // Form options (BUG_518/519/520) — persisted in the engine request meta
    // so the approvers' decisions can apply them.
    const opts = body.transferOptions && typeof body.transferOptions === 'object' ? body.transferOptions : {};
    const transferOptions = {
      generateLetter: opts.generateLetter !== false,
      notifyOldNewManager: opts.notifyOldNewManager !== false,
      applyPolicies: opts.applyPolicies !== false,
      moveReportees: opts.moveReportees !== false,
    };
    const reporteePlanIn = Array.isArray(body.reporteePlan) ? body.reporteePlan : [];
    const reporteePlan = reporteePlanIn
      .filter((r: any) => r && typeof r.reporteeId === 'string' && r.reporteeId)
      .map((r: any) => ({
        reporteeId: String(r.reporteeId),
        reporteeName: r.reporteeName ? String(r.reporteeName) : undefined,
        newManagerId: r.newManagerId && typeof r.newManagerId === 'string' ? String(r.newManagerId) : null,
        newManagerName: r.newManagerName ? String(r.newManagerName) : undefined,
      }));
    const reporteeOptions = {
      movePendingApprovals: body.movePendingApprovals !== false,
      notifyReportees: body.notifyReportees !== false,
    };
    const policiesIn = body.policies && typeof body.policies === 'object' ? body.policies : {};
    const policies = {
      leavePolicyId: policiesIn.leavePolicyId ? String(policiesIn.leavePolicyId) : null,
      attendancePolicyId: policiesIn.attendancePolicyId ? String(policiesIn.attendancePolicyId) : null,
      balanceOnTransfer: policiesIn.balanceOnTransfer ? String(policiesIn.balanceOnTransfer) : 'Carry forward (pro-rated)',
      attendanceCutOff: policiesIn.attendanceCutOff ? String(policiesIn.attendanceCutOff) : 'Effective date',
      pendingLeaveHandling: policiesIn.pendingLeaveHandling ? String(policiesIn.pendingLeaveHandling) : 'Re-route to new approver',
    };
    const [leavePolicyName, attendancePolicyName] = await Promise.all([
      policyTitleFor(db, policies.leavePolicyId), policyTitleFor(db, policies.attendancePolicyId),
    ]);

    // HRMS_BUG_296 — from project defaults to the employee's active allocation.
    const activeProject = isProjectTransfer ? await currentProjectAllocation(db, employeeId) : null;
    const resolvedFromProjectId = isProjectTransfer ? (fromProjectId || activeProject?.projectId || null) : null;
    const engineMeta: Record<string, unknown> = {
      transferType: transferType || configuredTransfer.defaultTransferType,
      reason: sanitizeMultiLineText(reason, 2000) || null,
      comments: sanitizeMultiLineText(comments, 5000) || null,
      options: transferOptions,
      reporteePlan,
      reporteeOptions,
      policies: { ...policies, leavePolicyName, attendancePolicyName },
    };
    // HRMS_BUG_296 — project move shown in the approval detail / letter summary.
    if (isProjectTransfer) {
      const projectNames = await projectNameMap(db, [fromProjectId, toProjectId]);
      engineMeta.projectTransfer = {
        fromProjectId: fromProjectId || activeProject?.projectId || null,
        fromProjectName: (fromProjectId ? projectNames.get(fromProjectId) : null) || activeProject?.projectName || null,
        toProjectId,
        toProjectName: projectNames.get(toProjectId) || null,
        effectiveDate: transferDate ? String(transferDate).slice(0, 10) : null,
      };
    }

    // Insert the transfer record — promotions are stored as 'approved'
    // (applied by HR on submit); everything else starts 'pending'.
    // BUG_310 — every row gets a readable running number (TRF-001, TRF-002…)
    // drawn from the per-tenant RequestSequence at creation time.
    let trfRequestNo = '';
    try { trfRequestNo = await nextRequestNumber(db, tenantId, 'transfer'); } catch { trfRequestNo = ''; }
    try {
      const cols: string[] = [
        '"id"', '"employeeId"', '"fromDepartmentId"', '"toDepartmentId"',
        '"fromDesignationId"', '"toDesignationId"', '"fromBranchId"', '"toBranchId"',
        '"transferDate"', '"transferType"', '"reason"', '"reportingManagerId"',
        '"comments"', '"status"', '"submittedById"', '"costCenter"', '"requestNo"',
        '"fromProjectId"', '"toProjectId"',
      ];
      const vals: unknown[] = [
        transferId,
        employeeId,
        employee.departmentId, // BUG_517 — from the DB record
        newDepartment || null,
        employee.designationId,
        newDesignation || null,
        employee.branchId,
        newLocation || null,
        transferDate ? new Date(String(transferDate).slice(0, 10) + 'T00:00:00') : new Date(),
        transferType || configuredTransfer.defaultTransferType,
        sanitizeMultiLineText(reason, 2000) || null,
        reportingManager || null,
        sanitizeMultiLineText(comments, 5000) || null,
        isPromotion ? 'approved' : 'pending',
        submittedById,
        costCenter ? String(costCenter).trim() : null,
        trfRequestNo || null,
        resolvedFromProjectId,
        isProjectTransfer ? toProjectId : null,
      ];
      // JSONB columns need an explicit Postgres cast when the parameter is a
      // plain JSON string (the PATCH endpoint uses the same $N::jsonb trick).
      const jsonbParams = new Set<number>();
      const pushParam = (v: unknown, jsonb = false) => {
        if (jsonb) jsonbParams.add(vals.length + 1);
        vals.push(v);
      };
      if (isPromotion) {
        cols.push('"approvedById"', '"approverId"', '"approvedAt"', '"decisionDate"', '"currentApprovalLevel"', '"approvalHistory"', '"promotionDetails"');
        pushParam(submittedById);
        pushParam(submittedById);
        pushParam(now);
        pushParam(now);
        pushParam(1);
        pushParam(JSON.stringify([{ action: 'approve', actorId: submittedById, role: actorRole, level: 0, decisionDate: now.toISOString(), note: 'Promotion with transfer — applied by HR on submission' }]), true);
        pushParam(JSON.stringify(promotion || {}), true);
      }
      const placeholders = vals.map((_, i) => `$${i + 1}${jsonbParams.has(i + 1) ? '::jsonb' : ''}`).join(', ');
      await db.$executeRawUnsafe(
        `INSERT INTO "Transfer" (${cols.join(', ')}, "createdAt", "updatedAt") VALUES (${placeholders}, NOW(), NOW())`,
        ...vals,
      );
    } catch (insertErr) {
      console.error('[Transfer POST] insert failed:', insertErr);
      return NextResponse.json(
        { error: 'Failed to create transfer record', details: String(insertErr) },
        { status: 500, headers: corsHeaders() }
      );
    }

    /* ─── Promotion path — applied immediately (unchanged behavior) ─── */
    let employeeUpdateOk = false;
    if (isPromotion) {
      try {
        const empData: Record<string, unknown> = {};
        if (newDepartment) empData.departmentId = newDepartment;
        if (newDesignation) empData.designationId = newDesignation;
        if (newLocation) empData.branchId = newLocation;
        if (reportingManager) empData.reportingManagerId = reportingManager;
        if (promotion?.costCenter) empData.costCenter = String(promotion.costCenter);
        const revisedCtc = parseFloat(promotion?.revisedCtc);
        if (promotion?.applyCtc !== false && promotion?.salaryRevision === 'Yes' && !isNaN(revisedCtc) && revisedCtc > 0) {
          empData.salary = revisedCtc;
        }
        try {
          if (Object.keys(empData).length > 0) {
            await db.employee.update({ where: { id: employeeId }, data: empData });
          }
          employeeUpdateOk = true;
        } catch (prismaErr) {
          console.warn('[Transfer POST] Prisma employee.update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
          const sets: string[] = [];
          const params: unknown[] = [];
          let pIdx = 1;
          const colsMap: Array<[string, unknown]> = [
            ['departmentId', empData.departmentId],
            ['designationId', empData.designationId],
            ['branchId', empData.branchId],
            ['reportingManagerId', empData.reportingManagerId],
            ['costCenter', empData.costCenter],
            ['salary', empData.salary],
          ];
          for (const [col, val] of colsMap) {
            if (val !== null && val !== undefined) {
              sets.push(`"${col}" = $${pIdx++}`);
              params.push(val);
            }
          }
          if (sets.length > 0) {
            params.push(employeeId);
            await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${pIdx}`, ...params);
          }
          employeeUpdateOk = true;
        }
        // Grade lives in a lazily-added raw column (not in the Prisma schema) —
        // ensure it exists, then update it directly.
        if (promotion?.newGrade) {
          try {
            await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "grade" TEXT`);
            await db.$executeRawUnsafe(`UPDATE "Employee" SET "grade" = $1, "updatedAt" = NOW() WHERE "id" = $2`, String(promotion.newGrade), employeeId);
          } catch (gradeErr) {
            console.warn('[Transfer POST] grade update skipped:', gradeErr);
          }
        }
        // BUG_318 — the revised CTC is recorded as a real compensation row
        // (EmployeeCompensation, source 'transfer') so the CTC history and the
        // Promotion / Transfer screens show the real value, not ₹0.
        const revisedCtcForComp = parseFloat(promotion?.revisedCtc);
        if (promotion?.applyCtc !== false && promotion?.salaryRevision === 'Yes' && Number.isFinite(revisedCtcForComp) && revisedCtcForComp > 0) {
          try {
            const { upsertCompensation } = await import('@/lib/employee-compensation');
            await upsertCompensation(db as unknown as Parameters<typeof upsertCompensation>[0], {
              employeeId,
              ctc: revisedCtcForComp,
              effectiveFrom: transferDate ? new Date(String(transferDate).slice(0, 10) + 'T00:00:00') : new Date(),
              source: 'transfer',
              note: `Promotion with transfer${trfRequestNo ? ` ${trfRequestNo}` : ''}`,
              createdById: submittedById,
            });
          } catch (compErr) {
            console.warn('[Transfer POST] compensation row skipped:', compErr instanceof Error ? compErr.message : compErr);
          }
        }
      } catch (empErr) {
        console.error('[Transfer POST] Promotion employee update failed:', empErr);
      }
      /* ─── HRMS_BUG_589 — Growth Path History entry for "Promotion with transfer" ─── */
      try {
        const { recordGrowthEvent } = await import('@/lib/growth-history');
        const names = await idNameMaps(db, { designations: [employee.designationId, newDesignation] });
        const actorRow = submittedById ? await db.user.findUnique({ where: { id: submittedById }, select: { name: true } }).catch(() => null) : null;
        const fromTitle = names.desig.get(String(employee.designationId || '')) || null;
        const toTitle = names.desig.get(String(newDesignation || '')) || promotion?.designationTitle || null;
        await recordGrowthEvent(db, {
          employeeId,
          eventType: 'promotion',
          eventDate: transferDate ? new Date(String(transferDate).slice(0, 10) + 'T00:00:00') : new Date(),
          fromLabel: [fromTitle, promotion?.currentGrade].filter(Boolean).join(' · ') || null,
          toLabel: [toTitle, promotion?.newGrade].filter(Boolean).join(' · ') || null,
          reason: (promotion?.reason ? String(promotion.reason) : (typeof reason === 'string' ? reason : null)) || null,
          approvedBy: (actorRow as { name?: string | null } | null)?.name || 'HR',
          sourceTable: 'transfer',
          sourceId: transferId,
          requestNo: trfRequestNo || null,
          createdBy: submittedById,
        });
      } catch (e) {
        console.warn('[Transfer POST] growth-history entry skipped:', e instanceof Error ? e.message : e);
      }
      await addAudit(db, submittedById, 'APPLY_PROMOTION_TRANSFER',
        `Promotion with transfer applied for ${empName(employee)} → designation ${promotion?.designationTitle || 'N/A'}, grade ${promotion?.newGrade || 'N/A'} (employee record updated: ${employeeUpdateOk}).`);
    }

    /* ─── BUG_522 — route through the shared approval engine ─── */
    let engineRequest: ApprovalRequestInfo | null = null;
    if (!isPromotion) {
      try {
        engineRequest = await startApprovalRequest(db, {
          tenantId,
          requestType: 'transfer',
          refTable: 'transfer',
          refId: transferId,
          requesterUserId: submittedById,
          requesterEmployeeId: employeeId,
          employeeIdForManagerTiers: employeeId, // reporting-manager tiers resolve against the transferring employee
          meta: engineMeta,
          label: 'Employee Transfer',
        });
      } catch (e) {
        console.error('[Transfer POST] startApprovalRequest failed:', e);
        engineRequest = null;
      }
    }

    // BUG_513 — the gate above guarantees a configured workflow, so a null
    // here means the workflow was deactivated between the check and the start
    // (or the engine could not persist the request). Never apply directly:
    // remove the row that was just inserted and answer with the same 409.
    if (!isPromotion && !engineRequest) {
      try {
        // The row was created milliseconds ago in THIS request and the engine
        // never picked it up (approvalTiers is only written by the engine path)
        // — BUG_310: requestNo is now set at insert, so the old
        // `"requestNo" IS NULL` guard no longer identifies unstarted rows.
        await db.$executeRawUnsafe(`DELETE FROM "Transfer" WHERE "id" = $1 AND "status" = 'pending' AND "approvalTiers" IS NULL`, transferId);
      } catch (e) {
        console.error('[Transfer POST] could not remove the unstarted transfer row:', e);
      }
      await addAudit(db, submittedById, 'TRANSFER_BLOCKED_NO_WORKFLOW',
        `Transfer for ${empName(employee)} was not started: the approval engine could not start the request (workflow deactivated or engine unavailable).`);
      return NextResponse.json(
        { error: 'Transfer workflow is not configured - set it up in Approval Workflow Settings (Employees > Approval Workflow Settings > Transfer) before submitting a transfer', code: 'WORKFLOW_NOT_CONFIGURED' },
        { status: 409, headers: corsHeaders() }
      );
    }

    if (engineRequest) {
      // Persist the tier snapshot on the row (the snapshot keeps PATCH gates
      // working if the config changes later). BUG_310 — the readable TRF-xxx
      // number drawn at insert stays in "requestNo"; the engine's own REQ-xxx
      // number keeps living in the engine tables and is resolved by refId.
      try {
        const wf = await getActiveWorkflow(db, tenantId, 'transfer');
        await db.$executeRawUnsafe(
          `UPDATE "Transfer" SET "currentApprovalLevel" = 0, "approvalTiers" = $1::jsonb, "updatedAt" = NOW() WHERE "id" = $2`,
          JSON.stringify(wf?.tiers || []), transferId,
        );
      } catch { /* non-critical — the engine tables remain the source of truth */ }

      // Every level was skipped (empty audience / requester-only chain) — the
      // engine completed the chain instantly: apply the transfer now instead
      // of parking it in "pending approval" forever.
      if (engineRequest.status === 'approved') {
        try {
          const rows = await db.$queryRawUnsafe(
            `SELECT t.*, e."firstName", e."lastName", e."email", e."userId" AS "employeeUserId", e."employeeId" AS "employeeCode"
             FROM "Transfer" t LEFT JOIN "Employee" e ON e."id" = t."employeeId" WHERE t."id" = $1 LIMIT 1`, transferId,
          ) as Array<Record<string, any>>;
          const row = rows?.[0];
          if (row) {
            await db.$executeRawUnsafe(
              `UPDATE "Transfer" SET "status" = 'approved', "approvedById" = $2, "approvedAt" = NOW(), "decisionDate" = NOW(), "currentApprovalLevel" = $3 WHERE "id" = $1`,
              transferId, submittedById, engineRequest.totalLevels,
            );
            const ctx: FinalizeCtx = {
              tenantId, actorId: submittedById, actorRole, transferId,
              transfer: row,
              requestNo: engineRequest.requestNo,
              options: transferOptions,
              reporteePlan,
              reporteeOptions,
              policies,
            };
            const res = await finalizeTransfer(db, ctx);
            await addAudit(db, submittedById, 'TRANSFER_APPLIED_AUTO',
              `Transfer ${engineRequest.requestNo} auto-completed — every configured approval level was skipped (empty audience / requester-only chain). Applied for ${empName(employee)}.`);
            return NextResponse.json(
              {
                success: true,
                message: `Transfer applied — every configured approval level was skipped (${engineRequest.requestNo}).`,
                transfer: {
            id: transferId,
            requestNo: trfRequestNo || null, // BUG_310
            employeeId,
            employeeName: empName(employee),
            status: 'approved', transferDate, transferType: transferType || configuredTransfer.defaultTransferType, letterId: res.letterId },
                approval: approvalView(engineRequest),
              },
              { status: 201, headers: corsHeaders() }
            );
          }
        } catch (autoErr) {
          console.error('[Transfer POST] auto-complete apply failed:', autoErr);
          // fall through to the pending response — PATCH recovery can apply later
        }
      }

      // Email the level-1 approvers (the engine sent the in-app notifications).
      try {
        const lvl1 = engineRequest.steps.find(s => s.levelNo === engineRequest!.currentLevel && s.status === 'pending');
        if (lvl1?.approverUserIds?.length) {
          const users = await db.user.findMany({ where: { id: { in: lvl1.approverUserIds }, status: 'active' }, select: { id: true, email: true } }).catch(() => [] as Array<{ id: string; email: string | null }>);
          for (const u of users) {
            const mail = await transferEmail(tenantId, u.email, 'Transfer Request — Your Approval Is Required',
              `Transfer request ${engineRequest.requestNo} is waiting for your approval at level ${lvl1.levelNo} (${lvl1.approverLabel}). Open Employees > Transfer to act on it.`);
            if (!mail.sent && mail.error) console.warn('[Transfer POST] approver email failed:', mail.error);
          }
        }
      } catch { /* non-critical */ }

      const empDisplayName = empName(employee);
      const empCode = employee.employeeId || '';
      await addAudit(db, submittedById, 'CREATE_TRANSFER_REQUEST',
        `Transfer request submitted for ${empDisplayName}${empCode ? ` (${empCode})` : ''} — effective ${String(transferDate).slice(0, 10)}. Approval request ${engineRequest.requestNo} started (level 1/${engineRequest.totalLevels}).`);

      // Employee acknowledgment notification
      if (employee.userId || employee.email) {
        await notifyTransfer(db, tenantId, employee.userId, employee.email,
          'Transfer Request Submitted',
          `Your transfer request for ${String(transferDate).slice(0, 10)} was submitted and is ${transferStatusLabel({ status: 'pending' }, engineRequest)}.`).catch(() => {});
      }

      return NextResponse.json(
        {
          success: true,
          message: `Transfer request submitted. Pending approval — level ${engineRequest.currentLevel}/${engineRequest.totalLevels} (${engineRequest.requestNo}).`,
          transfer: {
            id: transferId,
            requestNo: trfRequestNo || null, // BUG_310
            employeeId,
            employeeName: empDisplayName,
            employeeCode: empCode,
            fromDepartment: employee.departmentId,
            toDepartment: newDepartment,
            transferDate,
            transferType: transferType || configuredTransfer.defaultTransferType,
            reason: reason || '',
            promotionDetails: promotion,
            status: 'pending',
            createdAt: new Date().toISOString(),
          },
          approval: approvalView(engineRequest),
        },
        { status: 201, headers: corsHeaders() }
      );
    }

    /* ─── Promotion response (legacy shape) ─── */
    let transferRow: any = null;
    try {
      const rows = await db.$queryRawUnsafe(
        `SELECT t.*, e."firstName", e."lastName", e."employeeId" AS "employeeCode"
         FROM "Transfer" t LEFT JOIN "Employee" e ON e."id" = t."employeeId" WHERE t."id" = $1`,
        transferId,
      ) as any[];
      if (rows?.[0]) transferRow = rows[0];
    } catch { /* non-critical */ }

    return NextResponse.json(
      {
        success: true,
        message: employeeUpdateOk
          ? 'Promotion applied — employee record updated with the new details'
          : 'Promotion recorded, but the employee record could not be updated. Please edit the employee manually or retry.',
        transfer: {
          id: transferId,
          requestNo: trfRequestNo || null, // BUG_310
          employeeId,
          employeeName: transferRow ? `${transferRow.firstName || ''} ${transferRow.lastName || ''}`.trim() : '',
          employeeCode: transferRow?.employeeCode || '',
          fromDepartment: employee.departmentId || null,
          toDepartment: newDepartment,
          transferDate,
          transferType: transferType || configuredTransfer.defaultTransferType,
          reason: reason || '',
          promotionDetails: promotion,
          status: 'approved',
          createdAt: new Date().toISOString(),
        },
      },
      { status: 201, headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Create transfer error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/** Approve or reject a pending transfer. Employee data is changed only when
 *  the approval ENGINE chain completes (BUG_522) — or on the legacy path for
 *  rows created before the engine existed. */
export async function PATCH(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    const decoded = token ? await verifyToken(token) : null;
    if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const body = await request.json();
    const transferId = String(body.transferId || body.id || '');
    const action = String(body.action || '').toLowerCase();
    const rejectionReason = sanitizeMultiLineText(body.rejectionReason || body.reason, 2000);
    if (!transferId || !['approve', 'reject'].includes(action)) return NextResponse.json({ error: 'transferId and action (approve/reject) are required' }, { status: 400, headers: corsHeaders() });
    if (action === 'reject' && !rejectionReason) return NextResponse.json({ error: 'A rejection reason is required.' }, { status: 400, headers: corsHeaders() });
    await ensureTransferSchema(db);

    const tenantId = String((decoded as { tenantId?: string }).tenantId || '');
    const actorId = String((decoded as any).userId);
    const role = String((decoded as any).role || '');
    const isOverride = ['super_admin', 'tenant_admin', 'ceo'].includes(role);
    const decisionDate = new Date();

    const rows = await db.$queryRawUnsafe(`SELECT t.*, e."firstName", e."lastName", e."email", e."userId" AS "employeeUserId", e."employeeId" AS "employeeCode" FROM "Transfer" t LEFT JOIN "Employee" e ON e."id"=t."employeeId" WHERE t."id"=$1 LIMIT 1`, transferId) as any[];
    const transfer = rows?.[0];
    if (!transfer) return NextResponse.json({ error: 'Transfer request not found.' }, { status: 404, headers: corsHeaders() });

    /* ═══ BUG_522 — ENGINE path: the request is routed through the shared
       approval engine. The transfer is approved ONLY when the engine chain
       completes; side effects run exactly then. ═══ */
    const engineReq = await getRequestByRef(db, 'transfer', transferId).catch(() => null);
    if (engineReq) {
      if (engineReq.status !== 'in_progress') {
        // Sync the row to engine truth (a row can be left pending if a crash
        // interrupted an earlier finalize) and answer honestly.
        if (engineReq.status === 'approved' && transfer.status !== 'approved') {
          // Claim the finalize so a concurrent list load (which also applies
          // engine-approved requests) cannot run the side effects twice.
          const claimed = await db.$executeRawUnsafe(
            `UPDATE "Transfer" SET "finalizeClaimedAt" = NOW(), "updatedAt" = NOW() WHERE "id" = $1 AND "finalizeClaimedAt" IS NULL`, transferId,
          ).catch(() => 1);
          if (Number(claimed) !== 1) {
            return NextResponse.json({ success: true, status: 'approved', transferId, requestNo: engineReq.requestNo, decisionDate, message: 'Transfer already approved — side effects were applied by another request.' }, { headers: corsHeaders() });
          }
          const ctx: FinalizeCtx = {
            tenantId, actorId, actorRole: role, transferId,
            transfer, requestNo: engineReq.requestNo,
            options: metaOptions(engineReq.meta),
            reporteePlan: metaReporteePlan(engineReq.meta),
            reporteeOptions: metaReporteeOptions(engineReq.meta),
            policies: metaPolicies(engineReq.meta),
          };
          const res = await finalizeTransfer(db, ctx);
          return NextResponse.json({ success: true, status: 'approved', transferId, requestNo: engineReq.requestNo, employeeUpdateOk: res.employeeUpdateOk, letterId: res.letterId, decisionDate, message: 'Transfer approved — employee record, reportees, policies, letter and notifications applied.' }, { headers: corsHeaders() });
        }
        return NextResponse.json({ error: `Transfer request is already ${engineReq.status}.` }, { status: 409, headers: corsHeaders() });
      }

      const decide = await decideApprovalStep(db, tenantId, {
        requestNo: engineReq.requestNo,
        approverUserId: actorId,
        decision: action === 'approve' ? 'approved' : 'rejected',
        comments: action === 'reject' ? rejectionReason : (sanitizeMultiLineText(body.comments, 2000) || 'Approved'),
        viaProxy: false,
        override: isOverride,
        label: 'Employee Transfer',
      });
      if (!decide.ok || !decide.request) {
        return NextResponse.json({ error: decide.error || 'You are not the approver for the current level of this request' }, { status: decide.error && /not the approver/i.test(decide.error) ? 403 : 409, headers: corsHeaders() });
      }
      const req = decide.request;
      const actedLevel = engineReq.currentLevel;
      const history = (pjT(transfer.approvalHistory) || []) as Array<Record<string, unknown>>;
      history.push({ action, actorId, role, level: actedLevel, requestNo: req.requestNo, decisionDate: decisionDate.toISOString(), rejectionReason: action === 'reject' ? rejectionReason : null, viaProxy: engineReq.steps.find(s => s.levelNo === actedLevel)?.viaProxy === true });

      if (req.status === 'rejected') {
        await db.$executeRawUnsafe(
          `UPDATE "Transfer" SET "status"='rejected', "rejectionReason"=$1, "approvedById"=$2, "approverId"=$2, "approvedAt"=$3, "decisionDate"=$3, "currentApprovalLevel"=$4, "approvalHistory"=$5::jsonb, "updatedAt"=NOW() WHERE "id"=$6`,
          rejectionReason, actorId, decisionDate, actedLevel, JSON.stringify(history), transferId,
        );
        const employeeName = `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim() || 'the employee';
        await addAudit(db, actorId, 'TRANSFER_REJECTED',
          `Transfer request for ${employeeName} rejected at level ${actedLevel}/${req.totalLevels}${transfer.requestNo ? ` (${transfer.requestNo})` : ''}. Reason: ${rejectionReason}`);
        if (transfer.employeeUserId || transfer.email) {
          await notifyTransfer(db, tenantId, transfer.employeeUserId, transfer.email,
            'Transfer Request Rejected',
            `Your transfer request has been rejected at approval level ${actedLevel}. Reason: ${rejectionReason}`);
        }
        return NextResponse.json({ success: true, status: 'rejected', transferId, requestNo: req.requestNo, employeeName, decisionDate, rejectionReason }, { headers: corsHeaders() });
      }

      if (req.status === 'approved') {
        // ─── Engine chain complete — run ALL side effects (BUG_519) ───
        const ctx: FinalizeCtx = {
          tenantId, actorId, actorRole: role, transferId,
          transfer, requestNo: req.requestNo,
          options: metaOptions(req.meta),
          reporteePlan: metaReporteePlan(req.meta),
          reporteeOptions: metaReporteeOptions(req.meta),
          policies: metaPolicies(req.meta),
        };
        const res = await finalizeTransfer(db, ctx);
        return NextResponse.json({
          success: true,
          status: 'approved',
          transferId,
          requestNo: req.requestNo,
          employeeName: `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim(),
          employeeUpdateOk: res.employeeUpdateOk,
          letterId: res.letterId,
          decisionDate,
          message: 'Transfer approved — employee record, reportees, policies and notifications updated.',
        }, { headers: corsHeaders() });
      }

      // Intermediate approval — still pending at the next level.
      await db.$executeRawUnsafe(
        `UPDATE "Transfer" SET "currentApprovalLevel"=$1, "approvalHistory"=$2::jsonb, "updatedAt"=NOW() WHERE "id"=$3`,
        req.currentLevel, JSON.stringify(history), transferId,
      );
      const nextStep = req.steps.find(s => s.levelNo === req.currentLevel && s.status === 'pending');
      // Email the next-level approvers (the engine already notified in-app).
      try {
        if (nextStep?.approverUserIds?.length) {
          const users = await db.user.findMany({ where: { id: { in: nextStep.approverUserIds }, status: 'active' }, select: { id: true, email: true } }).catch(() => [] as Array<{ id: string; email: string | null }>);
          for (const u of users) {
            await transferEmail(tenantId, u.email, 'Transfer Request — Your Approval Is Required',
              `Transfer request ${req.requestNo} moved to level ${req.currentLevel} (${nextStep.approverLabel}). Open Employees > Transfer to act on it.`);
          }
        }
      } catch { /* non-critical */ }
      const employeeName = `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim() || 'the employee';
      await addAudit(db, actorId, 'TRANSFER_APPROVAL_LEVEL',
        `Transfer request for ${employeeName} approved at level ${actedLevel}/${req.totalLevels} — awaiting ${nextStep?.approverLabel || 'the next approver'} (${req.requestNo}).`);
      return NextResponse.json({
        success: true,
        status: 'pending',
        transferId,
        requestNo: req.requestNo,
        approvalLevel: req.currentLevel,
        totalLevels: req.totalLevels,
        decisionDate,
        message: `Pending approval — level ${req.currentLevel}/${req.totalLevels} (${req.requestNo})`,
      }, { headers: corsHeaders() });
    }

    /* ═══ LEGACY path — rows created before the approval engine. Kept so old
       records stay decidable (backwards compatibility). ═══ */
    if (transfer.status !== 'pending') return NextResponse.json({ error: `Transfer request is already ${transfer.status}.` }, { status: 409, headers: corsHeaders() });
    const approvalLevel = Number(transfer.currentApprovalLevel || 0);
    const configured = await loadEmployeeSetting(db as Record<string, any>, request, 'employee_transfer_config', { approvalRoles: ['tenant_admin', 'ceo', 'admin'] });
    const approvalRoles = Array.isArray(configured.approvalRoles) && configured.approvalRoles.length ? configured.approvalRoles : ['tenant_admin', 'ceo', 'admin'];
    // ─── Dynamic approver gate (Employees > Approval Config) ───
    const snapshotTiers = pjT(transfer.approvalTiers) as WorkflowTier[] | null;
    const wfTiers = snapshotTiers && snapshotTiers.length
      ? snapshotTiers
      : await loadActiveWorkflowTiers(db as unknown as Parameters<typeof loadActiveWorkflowTiers>[0], tenantId, 'transfer');
    if (wfTiers && wfTiers.length) {
      const tierIdx = Math.min(approvalLevel, wfTiers.length - 1);
      let resolved: { userIds: string[]; label: string } = { userIds: [], label: 'the configured approver' };
      try { resolved = await resolveTierApprovers(db as unknown as Record<string, any>, wfTiers[tierIdx] as WorkflowTier, transfer.employeeId); } catch { /* empty */ }
      if (!isOverride && !resolved.userIds.includes(actorId)) {
        return NextResponse.json({ error: `This transfer is awaiting approval from: ${resolved.label}. You are not an approver at this stage.` }, { status: 403, headers: corsHeaders() });
      }
      const decisionDateWf = new Date();
      const historyWf = (pjT(transfer.approvalHistory) || []) as Array<Record<string, unknown>>;
      historyWf.push({ action, actorId, role, level: approvalLevel, tier: tierIdx + 1, decisionDate: decisionDateWf.toISOString(), rejectionReason: rejectionReason || null });
      if (action === 'approve' && approvalLevel < wfTiers.length - 1) {
        await db.$executeRawUnsafe(`UPDATE "Transfer" SET "currentApprovalLevel"=$1, "approvalHistory"=$2::jsonb, "updatedAt"=NOW() WHERE "id"=$3`, approvalLevel + 1, JSON.stringify(historyWf), transferId);
        try {
          const nextResolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, wfTiers[approvalLevel + 1] as WorkflowTier, transfer.employeeId);
          for (const uid of nextResolved.userIds) {
            const u = await db.user.findUnique({ where: { id: uid }, select: { email: true } }).catch(() => null);
            await notifyTransfer(db, tenantId, uid, u?.email || null, 'Transfer Request Awaiting Approval', `Transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} is awaiting your approval.`);
          }
        } catch { /* best-effort */ }
        await addAudit(db, actorId, 'APPROVE_TRANSFER_LEVEL',
          `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} approved at level ${tierIdx + 1}/${wfTiers.length} — awaiting the next tier.`);
        const nextLabel = String(wfTiers[approvalLevel + 1]?.approverName || resolved.label);
        return NextResponse.json({ success: true, status: 'pending', transferId, approvalLevel: approvalLevel + 1, message: `Approved — awaiting ${nextLabel} (level ${approvalLevel + 2})`, decisionDate: decisionDateWf }, { headers: corsHeaders() });
      }
    } else {
      const expectedRole = approvalRoles[approvalLevel] || approvalRoles[approvalRoles.length - 1];
      if (role !== 'super_admin' && role !== expectedRole) return NextResponse.json({ error: `This request is awaiting approval from role: ${expectedRole}.` }, { status: 403, headers: corsHeaders() });
    }

    const approvalHistory = (pjT(transfer.approvalHistory) || []) as Array<Record<string, unknown>>;
    approvalHistory.push({ action, actorId, role, level: approvalLevel, decisionDate: decisionDate.toISOString(), rejectionReason: rejectionReason || null });
    if (!wfTiers && action === 'approve' && approvalLevel < approvalRoles.length - 1) {
      const nextRole = approvalRoles[approvalLevel + 1];
      await db.$executeRawUnsafe(`UPDATE "Transfer" SET "currentApprovalLevel"=$1, "approvalHistory"=$2::jsonb, "updatedAt"=NOW() WHERE "id"=$3`, approvalLevel + 1, JSON.stringify(approvalHistory), transferId);
      const nextApprovers = await db.user.findMany({ where: { tenantId, role: nextRole, status: 'active' }, select: { id: true, email: true } }).catch(() => []);
      for (const next of nextApprovers) await notifyTransfer(db, tenantId, next.id, next.email, 'Transfer Request Awaiting Approval', `Transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} is awaiting your approval.`);
      await addAudit(db, actorId, 'APPROVE_TRANSFER_LEVEL',
        `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} approved at role level ${nextRole}.`);
      return NextResponse.json({ success: true, status: 'pending', transferId, approvalLevel: approvalLevel + 1, nextApproverRole: nextRole, decisionDate }, { headers: corsHeaders() });
    }
    if (action === 'approve') {
      // Legacy rows: the pre-engine behavior — apply the assignment on final
      // approval (no reportee/policy/letter side effects were part of that
      // flow; those exist only for engine-routed requests).
      let employeeUpdateOk = false;
      try {
        try {
          await db.employee.update({
            where: { id: transfer.employeeId },
            data: {
              departmentId: transfer.toDepartmentId,
              designationId: transfer.toDesignationId,
              branchId: transfer.toBranchId,
              reportingManagerId: transfer.reportingManagerId,
            },
          });
          employeeUpdateOk = true;
        } catch (prismaErr) {
          console.warn('[Transfer PATCH] Prisma employee.update failed, trying RAW SQL fallback:', prismaErr instanceof Error ? prismaErr.message : prismaErr);
          const sets: string[] = [];
          const params: unknown[] = [];
          let pIdx = 1;
          const cols: Array<[string, unknown]> = [
            ['departmentId', transfer.toDepartmentId],
            ['designationId', transfer.toDesignationId],
            ['branchId', transfer.toBranchId],
            ['reportingManagerId', transfer.reportingManagerId],
          ];
          for (const [col, val] of cols) {
            if (val !== null && val !== undefined) {
              sets.push(`"${col}" = $${pIdx++}`);
              params.push(val);
            } else {
              sets.push(`"${col}" = NULL`);
            }
          }
          params.push(transfer.employeeId);
          await db.$executeRawUnsafe(
            `UPDATE "Employee" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE "id" = $${pIdx}`,
            ...params,
          );
          employeeUpdateOk = true;
        }
      } catch (empErr) {
        console.error('[Transfer PATCH] Employee update failed (both Prisma + RAW SQL):', empErr);
      }

      // ─── Employee Code settings — regenerate the code on transfer ───
      if (employeeUpdateOk && transfer.toDepartmentId && String(transfer.toDepartmentId) !== String(transfer.fromDepartmentId || '')) {
        try {
          const rules = await getEmpModuleRules(db as any, tenantId || 'shared');
          if (rules.employeeCode.regenerateOnTransfer) {
            const dep = await db.department.findUnique({ where: { id: transfer.toDepartmentId }, select: { code: true, name: true } }).catch(() => null);
            const deptCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
            const gen = await nextEmployeeCode(db as any, tenantId || 'shared', {
              employmentType: null,
              departmentCode: deptCode,
              manualId: null,
            });
            if (gen?.code) {
              await db.employee.update({ where: { id: transfer.employeeId }, data: { employeeId: gen.code } }).catch(() => null);
              await db.$executeRawUnsafe(`UPDATE "EmployeeCompanyMapping" SET "employeeCode"=$1 WHERE "employeeId"=$2 AND "isPrimary"=true`, gen.code, transfer.employeeId).catch(() => null);
              console.log(`[Transfer PATCH] employee code regenerated: ${gen.code} (series: ${gen.seriesName})`);
            }
          }
        } catch (regenErr) {
          console.warn('[Transfer PATCH] code regeneration skipped:', regenErr);
        }
      }

      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(`UPDATE "Transfer" SET "status"='approved', "approvedById"=$1, "approverId"=$1, "approvedAt"=$2, "decisionDate"=$2, "updatedAt"=NOW() WHERE "id"=$3`, actorId, decisionDate, transferId);
        await tx.auditLog.create({ data: { userId: actorId, action: 'APPROVE_TRANSFER_REQUEST', module: 'employees', details: `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} approved effective ${new Date(transfer.transferDate).toISOString().slice(0, 10)}.` } }).catch(() => null);
      });
    } else {
      await db.$executeRawUnsafe(`UPDATE "Transfer" SET "status"='rejected', "rejectionReason"=$1, "approvedById"=$2, "approverId"=$2, "approvedAt"=$3, "decisionDate"=$3, "updatedAt"=NOW() WHERE "id"=$4`, rejectionReason, actorId, decisionDate, transferId);
      await addAudit(db, actorId, 'REJECT_TRANSFER_REQUEST',
        `Legacy transfer request for ${transfer.firstName || ''} ${transfer.lastName || ''} rejected. Reason: ${rejectionReason}`);
    }
    const employeeName = `${transfer.firstName || ''} ${transfer.lastName || ''}`.trim();
    const message = action === 'approve'
      ? `Your transfer request has been approved. Effective ${new Date(transfer.transferDate).toLocaleDateString('en-IN')}, your new department, designation, location, and Reporting Manager will be updated.`
      : `Your transfer request has been rejected. Reason: ${rejectionReason}`;
    const notification = await notifyTransfer(db, tenantId, transfer.employeeUserId, transfer.email, action === 'approve' ? 'Transfer Request Approved' : 'Transfer Request Rejected', message);
    await db.$executeRawUnsafe(`UPDATE "Transfer" SET "notificationHistory"=$1::jsonb, "approvalHistory"=$2::jsonb WHERE "id"=$3`, JSON.stringify([{ action, actorId, decisionDate: decisionDate.toISOString(), rejectionReason: rejectionReason || null, notification }]), JSON.stringify(approvalHistory), transferId).catch(() => null);
    return NextResponse.json({ success: true, status: action === 'approve' ? 'approved' : 'rejected', transferId, employeeName, decisionDate, rejectionReason: rejectionReason || null, notification }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Transfer decision error:', error);
    return NextResponse.json({ error: 'Failed to process transfer decision', details: error instanceof Error ? error.message : 'Unknown' }, { status: 500, headers: corsHeaders() });
  }
}

/* ─── Engine meta accessors — the options picked on the form at submission
       time (stored by startApprovalRequest in the request's meta JSONB). ─── */

function metaOptions(meta: Record<string, unknown> | null): FinalizeCtx['options'] {
  const o = (meta?.options || {}) as Record<string, unknown>;
  return {
    generateLetter: o.generateLetter !== false,
    notifyOldNewManager: o.notifyOldNewManager !== false,
    applyPolicies: o.applyPolicies !== false,
    moveReportees: o.moveReportees !== false,
  };
}

function metaReporteePlan(meta: Record<string, unknown> | null): FinalizeCtx['reporteePlan'] {
  const plan = Array.isArray(meta?.reporteePlan) ? (meta!.reporteePlan as Array<Record<string, unknown>>) : [];
  return plan
    .filter(r => r && typeof r.reporteeId === 'string' && r.reporteeId)
    .map(r => ({
      reporteeId: String(r.reporteeId),
      reporteeName: r.reporteeName ? String(r.reporteeName) : undefined,
      newManagerId: r.newManagerId ? String(r.newManagerId) : null,
      newManagerName: r.newManagerName ? String(r.newManagerName) : undefined,
    }));
}

function metaReporteeOptions(meta: Record<string, unknown> | null): FinalizeCtx['reporteeOptions'] {
  const o = (meta?.reporteeOptions || {}) as Record<string, unknown>;
  return { movePendingApprovals: o.movePendingApprovals !== false, notifyReportees: o.notifyReportees !== false };
}

function metaPolicies(meta: Record<string, unknown> | null): FinalizeCtx['policies'] {
  const p = (meta?.policies || {}) as Record<string, unknown>;
  return {
    leavePolicyId: p.leavePolicyId ? String(p.leavePolicyId) : null,
    attendancePolicyId: p.attendancePolicyId ? String(p.attendancePolicyId) : null,
    balanceOnTransfer: p.balanceOnTransfer ? String(p.balanceOnTransfer) : undefined,
    attendanceCutOff: p.attendanceCutOff ? String(p.attendanceCutOff) : undefined,
    pendingLeaveHandling: p.pendingLeaveHandling ? String(p.pendingLeaveHandling) : undefined,
  };
}
