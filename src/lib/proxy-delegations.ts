/* eslint-disable @typescript-eslint/no-explicit-any -- ApprovalProxy / LeaveProxyDelegation are runtime-ensured raw-SQL tables without Prisma types (engine pattern) */
/**
 * Proxy delegations — the ONE resolution layer behind both proxy APIs
 * (HRMS_BUG_267).
 *
 * Two stores existed side by side and never met:
 *   • "ApprovalProxy"          — written by /api/employees/proxies (the Proxy
 *                               Management page) and read by the employee
 *                               approval engine (approvalEngine.activeProxiesFor).
 *   • "LeaveProxyDelegation"   — written by /api/leave/proxy-delegations and
 *                               read by the leave workflow (leave-workflow.ts)
 *                               and /api/leave/my-proxy-status.
 * A delegation created on the Proxy Management page therefore never reached
 * the leave engine: the leave request stayed with the original approver even
 * while the approver was on leave and a proxy was configured.
 *
 * This module makes both stores one logical store:
 *   • ensureProxyStores()      — both tables + the rich columns the page needs
 *                                (activation condition, SLA hours, day limit,
 *                                permissions, reason) via IF NOT EXISTS DDL.
 *   • mirror*()                — every write through either API is mirrored
 *                                into the other store so both engines and both
 *                                APIs keep working (linked by approvalProxyId).
 *   • resolveLeaveProxyForApprover() — the leave engine's resolver: consults
 *                                LeaveProxyDelegation first, then ApprovalProxy
 *                                (legacy rows created before the mirror existed).
 *   • applyLeaveProxyEscalation()    — "After SLA of N hours" delegations move
 *                                stuck pending requests to the proxy.
 *   • routeLeaveToProxy()      — the Awaiting-action "Route" button / manual
 *                                re-route: re-assigns, records the hand-over in
 *                                the approval history and notifies the proxy.
 *   • listOverdueLeaveRequests()     — the Awaiting-action panel data.
 *
 * Activation conditions (persisted, HRMS_BUG_271):
 *   on_leave     — proxy steps in while the approver is on approved leave
 *                  today (or their Employee.status is 'on_leave').
 *   always       — proxy receives every new request during the period.
 *   sla_timeout  — request first goes to the approver; after slaHours without
 *                  a decision it moves to the proxy (applyLeaveProxyEscalation).
 */
export type ActivationCondition = 'on_leave' | 'always' | 'sla_timeout';

export const ACTIVATION_OPTIONS: Array<{ value: ActivationCondition; label: string }> = [
  { value: 'on_leave', label: 'When approver is on leave' },
  { value: 'always', label: 'Always during this period' },
  { value: 'sla_timeout', label: 'After SLA of N hours' },
];

export function activationLabel(cond: unknown, slaHours?: number | null): string {
  const c = String(cond || 'on_leave').toLowerCase();
  if (c === 'always') return 'always';
  if (c === 'sla_timeout') return `after ${Number(slaHours) || 24}h SLA`;
  return 'when on leave';
}

export function normalizeActivationCondition(v: unknown): ActivationCondition {
  const c = String(v || '').toLowerCase();
  return c === 'always' || c === 'sla_timeout' ? c : 'on_leave';
}

export const PERMISSION_KEYS = [
  'canApprove', 'canReject', 'canReturnForClarification', 'canModifyDates', 'canChangeLeaveType',
  'canPartiallyApprove', 'canCancelApproved', 'canRedelegate',
] as const;

export const PERMISSION_LABELS: Record<string, string> = {
  canApprove: 'Approve',
  canReject: 'Reject',
  canReturnForClarification: 'Send back for clarification',
  canModifyDates: 'Modify dates / duration',
  canChangeLeaveType: 'Change leave type',
  canPartiallyApprove: 'Partially approve',
  canCancelApproved: 'Cancel approved leave',
  canRedelegate: 'Re-delegate',
};

export const DEFAULT_PERMISSIONS: Record<string, boolean> = {
  canApprove: true, canReject: true, canReturnForClarification: true,
  canModifyDates: false, canChangeLeaveType: false, canPartiallyApprove: false, canCancelApproved: false, canRedelegate: false,
};

export function normalizePermissions(v: unknown): Record<string, boolean> {
  const src = (v && typeof v === 'object' && !Array.isArray(v)) ? v as Record<string, unknown> : {};
  const out: Record<string, boolean> = {};
  for (const k of PERMISSION_KEYS) out[k] = src[k] === undefined ? DEFAULT_PERMISSIONS[k] : Boolean(src[k]);
  return out;
}

type DbLike = Record<string, any>;

async function q<T = Record<string, unknown>>(db: DbLike, sql: string, ...vals: unknown[]): Promise<T[]> {
  return (await db.$queryRawUnsafe(sql, ...vals)) as T[];
}
async function x(db: DbLike, sql: string, ...vals: unknown[]): Promise<number> {
  return (await db.$executeRawUnsafe(sql, ...vals)) as number;
}

export function jsonArr(v: unknown): string[] {
  let val: unknown = v;
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch { return []; } }
  return Array.isArray(val) ? val.map(String) : [];
}

/** Calendar day (YYYY-MM-DD) of a DATE/TIMESTAMP cell — pg returns Date objects for DATE columns. */
export function dateOnlyStr(d: unknown): string | null {
  if (!d) return null;
  const dt = d instanceof Date ? d : new Date(String(d));
  if (isNaN(dt.getTime())) return null;
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/* ─── Store ensurement ─────────────────────────────────────────────── */

const storesEnsured = new WeakSet<object>();

/** Both proxy tables + every column the page / engines read (idempotent). */
export async function ensureProxyStores(db: DbLike): Promise<void> {
  try {
    await x(db, `
      CREATE TABLE IF NOT EXISTS "ApprovalProxy" (
        "id" TEXT PRIMARY KEY,
        "tenantId" TEXT NOT NULL,
        "principalUserId" TEXT NOT NULL,
        "proxyUserId" TEXT NOT NULL,
        "fromDate" TIMESTAMPTZ(6),
        "toDate" TIMESTAMPTZ(6),
        "requestTypes" JSONB,
        "active" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
  } catch { /* fresh tenant without the engine tables yet — the engine creates them */ }
  // HRMS_BUG_271/272/275 — rich delegation fields persisted on the ApprovalProxy row
  // (the engine's CREATE above predates them; ADD COLUMN IF NOT EXISTS keeps old rows).
  for (const ddl of [
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "activationCondition" TEXT`,
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "slaHours" INTEGER NOT NULL DEFAULT 24`,
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "maxLeaveDays" INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "permissions" JSONB`,
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "reason" TEXT`,
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "leaveTypeIds" JSONB`,
    `ALTER TABLE "ApprovalProxy" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ(6)`,
  ]) {
    await x(db, ddl).catch(() => {});
  }
  try {
    await x(db, `
      CREATE TABLE IF NOT EXISTS "LeaveProxyDelegation" (
        "id" TEXT NOT NULL,
        "tenantId" TEXT NOT NULL,
        "approverId" TEXT NOT NULL,
        "proxyId" TEXT NOT NULL,
        "startDate" DATE NOT NULL,
        "endDate" DATE NOT NULL,
        "activationCondition" TEXT NOT NULL DEFAULT 'sla_timeout',
        "slaHours" INTEGER NOT NULL DEFAULT 24,
        "leaveTypeIds" TEXT,
        "maxLeaveDays" INTEGER NOT NULL DEFAULT 0,
        "branchIds" TEXT,
        "departmentIds" TEXT,
        "designationIds" TEXT,
        "canApprove" BOOLEAN NOT NULL DEFAULT true,
        "canReject" BOOLEAN NOT NULL DEFAULT true,
        "canReturnForClarification" BOOLEAN NOT NULL DEFAULT true,
        "canModifyDates" BOOLEAN NOT NULL DEFAULT false,
        "canChangeLeaveType" BOOLEAN NOT NULL DEFAULT false,
        "canPartiallyApprove" BOOLEAN NOT NULL DEFAULT false,
        "canCancelApproved" BOOLEAN NOT NULL DEFAULT false,
        "canRedelegate" BOOLEAN NOT NULL DEFAULT false,
        "reason" TEXT,
        "notifyOriginalApprover" BOOLEAN NOT NULL DEFAULT true,
        "showProxyNameToEmployee" BOOLEAN NOT NULL DEFAULT true,
        "isEnabled" BOOLEAN NOT NULL DEFAULT true,
        "status" TEXT NOT NULL DEFAULT 'active',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
        CONSTRAINT "LeaveProxyDelegation_pkey" PRIMARY KEY ("id")
      )`);
  } catch { /* leave route creates it on first use */ }
  // Link column: the leave-engine mirror of an ApprovalProxy row (and vice versa).
  await x(db, `ALTER TABLE "LeaveProxyDelegation" ADD COLUMN IF NOT EXISTS "approvalProxyId" TEXT`).catch(() => {});
  await x(db, `CREATE INDEX IF NOT EXISTS "LeaveProxyDelegation_approvalProxyId_idx" ON "LeaveProxyDelegation"("approvalProxyId")`).catch(() => {});
  storesEnsured.add(db);
}

/** LeaveRequest columns used for proxy routing history (idempotent). */
export async function ensureLeaveRequestProxyColumns(db: DbLike): Promise<void> {
  for (const ddl of [
    `ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "currentApproverAssignedAt" TIMESTAMP(3)`,
    `ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "proxyForApproverId" TEXT`,
    `ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "proxyDelegationId" TEXT`,
    `ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "proxyRoutedAt" TIMESTAMP(3)`,
    `ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "proxyRoutedByUserId" TEXT`,
    `ALTER TABLE "LeaveRequest" ADD COLUMN IF NOT EXISTS "proxyRouteReason" TEXT`,
    `ALTER TABLE "LeaveApprovalStep" ADD COLUMN IF NOT EXISTS "onBehalfOfUserId" TEXT`,
    `ALTER TABLE "LeaveApprovalStep" ADD COLUMN IF NOT EXISTS "viaProxy" BOOLEAN NOT NULL DEFAULT false`,
  ]) {
    await x(db, ddl).catch(() => {});
  }
}

/* ─── Availability ─────────────────────────────────────────────────── */

/**
 * An approver is unavailable while an approved leave covers today OR their
 * employee record is marked 'on_leave' (HRMS set the status manually).
 */
export async function employeeAvailability(db: DbLike, employeeId: string): Promise<{ unavailable: boolean; reason: string | null }> {
  try {
    const rows = await q(db, `SELECT status FROM "Employee" WHERE "id" = $1 LIMIT 1`, employeeId);
    if (rows[0]?.status === 'on_leave') return { unavailable: true, reason: 'approver is on leave' };
  } catch { /* employee lookup failed — fall through to the leave check */ }
  try {
    const onLeave = await q(db, `
      SELECT 1 FROM "LeaveRequest" lr
       WHERE lr."employeeId" = $1 AND lr.status = 'approved'
         AND lr."startDate" <= CURRENT_DATE AND lr."endDate" >= CURRENT_DATE
       LIMIT 1`, employeeId);
    if (onLeave.length) return { unavailable: true, reason: 'approver is on approved leave' };
  } catch { /* leave table unavailable */ }
  return { unavailable: false, reason: null };
}

/* ─── Resolution ───────────────────────────────────────────────────── */

export interface ResolvedLeaveProxy {
  userId: string;
  proxyEmployeeId: string;
  delegationId: string;
  source: 'leave' | 'approval';
  approverUserId: string;
  approverEmployeeId: string;
  activationCondition: ActivationCondition;
  slaHours: number;
  maxLeaveDays: number;
  leaveTypeIds: string[];
  branchIds: string[];
  departmentIds: string[];
  permissions: Record<string, boolean>;
  notifyOriginalApprover: boolean;
  startDate: string | null;
  endDate: string | null;
}

function inWindow(start: unknown, end: unknown, today: string): boolean {
  const s = dateOnlyStr(start);
  const e = dateOnlyStr(end);
  if (s && today < s) return false;
  if (e && today > e) return false;
  return true;
}

/**
 * The proxy currently acting for an approver (by userId), or null.
 * LeaveProxyDelegation rows win (they carry the leave scope); ApprovalProxy
 * rows created before the mirror existed are honoured with their own
 * activation condition (legacy rows default to "when the approver is on leave",
 * the semantics the Proxy Management page documents).
 */
export async function resolveLeaveProxyForApprover(db: DbLike, approverUserId: string, tenantId?: string, onlyCondition?: ActivationCondition): Promise<ResolvedLeaveProxy | null> {
  if (!approverUserId) return null;
  try {
    await ensureProxyStores(db);
    const emp = await q<{ id: string }>(db, `SELECT id FROM "Employee" WHERE "userId" = $1 LIMIT 1`, approverUserId);
    const approverEmployeeId = emp[0]?.id || '';
    const today = todayStr();

    // 1. Leave store (Employee-id based).
    if (approverEmployeeId) {
      const rows = await q(db, `
        SELECT * FROM "LeaveProxyDelegation"
         WHERE "approverId" = $1 AND "isEnabled" = true ${tenantId ? `AND "tenantId" = $2` : ''}
         ORDER BY "startDate" ASC`, ...(tenantId ? [approverEmployeeId, tenantId] : [approverEmployeeId])).catch(() => []);
      for (const r of rows) {
        if (onlyCondition && normalizeActivationCondition(r.activationCondition) !== onlyCondition) continue;
        const resolved = await fromLeaveRow(db, r, approverUserId, approverEmployeeId, today);
        if (resolved) return resolved;
      }
    }

    // 2. Approval store (user-id based) — HRMS_BUG_267: rows the Proxy
    //    Management page wrote before the mirror existed are still honoured.
    const apRows = await q(db, `
      SELECT * FROM "ApprovalProxy"
       WHERE "principalUserId" = $1 AND "active" = true ${tenantId ? `AND "tenantId" = $2` : ''}
       ORDER BY "createdAt" ASC`, ...(tenantId ? [approverUserId, tenantId] : [approverUserId])).catch(() => []);
    for (const r of apRows) {
      // Date bounds are inclusive calendar days (the page's "from"/"to" dates).
      if (!inWindow(r.fromDate, r.toDate, today)) continue;
      const proxyEmp = await q<{ id: string; userId: string; status: string }>(db,
        `SELECT id, "userId", status FROM "Employee" WHERE "userId" = $1 LIMIT 1`, String(r.proxyUserId)).catch(() => []);
      const pe = proxyEmp[0];
      if (!pe?.userId) continue;
      if (pe.status && pe.status !== 'active' && pe.status !== 'on_leave') continue;
      const cond = normalizeActivationCondition(r.activationCondition);
      if (onlyCondition && cond !== onlyCondition) continue;
      if (cond === 'on_leave') {
        const avail = await employeeAvailability(db, approverEmployeeId);
        if (!avail.unavailable) continue;
      }
      const perms = normalizePermissions(r.permissions);
      return {
        userId: pe.userId,
        proxyEmployeeId: pe.id,
        delegationId: String(r.id),
        source: 'approval',
        approverUserId,
        approverEmployeeId,
        activationCondition: cond,
        slaHours: Number(r.slaHours) || 24,
        maxLeaveDays: Number(r.maxLeaveDays) || 0,
        leaveTypeIds: jsonArr(r.leaveTypeIds).filter((t) => t && t !== 'all'),
        branchIds: [],
        departmentIds: [],
        permissions: perms,
        notifyOriginalApprover: true,
        startDate: dateOnlyStr(r.fromDate),
        endDate: dateOnlyStr(r.toDate),
      };
    }
  } catch { /* no proxy */ }
  return null;
}

/** Evaluate one LeaveProxyDelegation row for "active now" (dates + condition + proxy status). */
async function fromLeaveRow(db: DbLike, r: Record<string, unknown>, approverUserId: string, approverEmployeeId: string, today: string): Promise<ResolvedLeaveProxy | null> {
  if (!inWindow(r.startDate, r.endDate, today)) return null;
  const proxyEmp = await q<{ id: string; userId: string; status: string }>(db,
    `SELECT id, "userId", status FROM "Employee" WHERE "id" = $1 LIMIT 1`, String(r.proxyId)).catch(() => []);
  const pe = proxyEmp[0];
  if (!pe?.userId) return null;
  if (pe.status && pe.status !== 'active' && pe.status !== 'on_leave') return null;
  const cond = normalizeActivationCondition(r.activationCondition);
  if (cond === 'on_leave') {
    const avail = await employeeAvailability(db, approverEmployeeId);
    if (!avail.unavailable) return null;
  }
  return {
    userId: pe.userId,
    proxyEmployeeId: pe.id,
    delegationId: String(r.id),
    source: 'leave',
    approverUserId,
    approverEmployeeId,
    activationCondition: cond,
    slaHours: Number(r.slaHours) || 0,
    maxLeaveDays: Number(r.maxLeaveDays) || 0,
    leaveTypeIds: jsonArr(r.leaveTypeIds).filter((t) => t && t !== 'all'),
    branchIds: jsonArr(r.branchIds),
    departmentIds: jsonArr(r.departmentIds),
    permissions: {
      canApprove: r.canApprove !== false,
      canReject: r.canReject !== false,
      canReturnForClarification: r.canReturnForClarification !== false,
      canModifyDates: r.canModifyDates === true,
      canChangeLeaveType: r.canChangeLeaveType === true,
      canPartiallyApprove: r.canPartiallyApprove === true,
      canCancelApproved: r.canCancelApproved === true,
      canRedelegate: r.canRedelegate === true,
    },
    notifyOriginalApprover: r.notifyOriginalApprover !== false,
    startDate: dateOnlyStr(r.startDate),
    endDate: dateOnlyStr(r.endDate),
  };
}

/**
 * Should a NEW request be routed straight to the proxy? Yes for "always" and
 * for "on leave" (the resolver already checked availability). "After SLA of N
 * hours" keeps the request with the approver first — it moves later through
 * applyLeaveProxyEscalation().
 */
export function substitutesAtSubmission(proxy: ResolvedLeaveProxy | null): boolean {
  return !!proxy && proxy.activationCondition !== 'sla_timeout';
}

/* ─── Mirroring between the two stores ─────────────────────────────── */

async function employeeIdOfUser(db: DbLike, userId: string): Promise<string> {
  const rows = await q<{ id: string }>(db, `SELECT id FROM "Employee" WHERE "userId" = $1 ORDER BY "createdAt" ASC LIMIT 1`, userId).catch(() => []);
  return rows[0]?.id || '';
}

/**
 * Mirror an ApprovalProxy row into the leave store so the leave workflow and
 * /api/leave/my-proxy-status honour it. Skipped when either side has no
 * Employee record (the leave engine resolves proxies through Employee ids).
 */
export async function mirrorApprovalProxyToLeave(db: DbLike, tenantId: string, apId: string): Promise<string | null> {
  try {
    await ensureProxyStores(db);
    const rows = await q(db, `SELECT * FROM "ApprovalProxy" WHERE "id" = $1 AND "tenantId" = $2 LIMIT 1`, apId, tenantId);
    const r = rows[0];
    if (!r) return null;
    // A row that merely mirrors a LeaveProxyDelegation (id = "apx_" + leave row id)
    // already has its counterpart.
    if (String(r.id).startsWith('apx_')) {
      const orig = await q<{ id: string }>(db, `SELECT id FROM "LeaveProxyDelegation" WHERE "id" = $1 LIMIT 1`, String(r.id).slice('apx_'.length)).catch(() => []);
      if (orig[0]) return orig[0].id;
    }
    const approverEmployeeId = await employeeIdOfUser(db, String(r.principalUserId));
    const proxyEmployeeId = await employeeIdOfUser(db, String(r.proxyUserId));
    if (!approverEmployeeId || !proxyEmployeeId) return null;
    const today = todayStr();
    const start = dateOnlyStr(r.fromDate) || today;
    const end = dateOnlyStr(r.toDate) || '9999-12-31';
    const perms = normalizePermissions(r.permissions);
    const cond = normalizeActivationCondition(r.activationCondition);
    const existing = await q<{ id: string }>(db, `SELECT id FROM "LeaveProxyDelegation" WHERE "approvalProxyId" = $1 LIMIT 1`, apId);
    const id = existing[0]?.id || `lpd-${apId}`;
    const types = jsonArr(r.leaveTypeIds);
    await x(db, `
      INSERT INTO "LeaveProxyDelegation"
        ("id","tenantId","approverId","proxyId","startDate","endDate","activationCondition","slaHours","leaveTypeIds","maxLeaveDays",
         "branchIds","departmentIds","designationIds","canApprove","canReject","canReturnForClarification","canModifyDates","canChangeLeaveType",
         "canPartiallyApprove","canCancelApproved","canRedelegate","reason","notifyOriginalApprover","showProxyNameToEmployee","isEnabled",
         "status","createdAt","updatedAt","approvalProxyId")
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'[]','[]','[]',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'active',NOW(),NOW(),$23)
      ON CONFLICT ("id") DO UPDATE SET
        "approverId" = EXCLUDED."approverId", "proxyId" = EXCLUDED."proxyId", "startDate" = EXCLUDED."startDate", "endDate" = EXCLUDED."endDate",
        "activationCondition" = EXCLUDED."activationCondition", "slaHours" = EXCLUDED."slaHours", "leaveTypeIds" = EXCLUDED."leaveTypeIds",
        "maxLeaveDays" = EXCLUDED."maxLeaveDays", "canApprove" = EXCLUDED."canApprove", "canReject" = EXCLUDED."canReject",
        "canReturnForClarification" = EXCLUDED."canReturnForClarification", "canModifyDates" = EXCLUDED."canModifyDates",
        "canChangeLeaveType" = EXCLUDED."canChangeLeaveType", "canPartiallyApprove" = EXCLUDED."canPartiallyApprove",
        "canCancelApproved" = EXCLUDED."canCancelApproved", "canRedelegate" = EXCLUDED."canRedelegate", "reason" = EXCLUDED."reason",
        "isEnabled" = EXCLUDED."isEnabled", "updatedAt" = NOW()`,
      id, tenantId, approverEmployeeId, proxyEmployeeId, start, end, cond, Number(r.slaHours) || 24, JSON.stringify(types.length ? types : ['all']),
      Number(r.maxLeaveDays) || 0, perms.canApprove, perms.canReject, perms.canReturnForClarification, perms.canModifyDates, perms.canChangeLeaveType,
      perms.canPartiallyApprove, perms.canCancelApproved, perms.canRedelegate, r.reason ? String(r.reason) : null, true, true, Boolean(r.active), apId,
    );
    return id;
  } catch (e) {
    console.warn('[proxy-delegations] mirror ApprovalProxy → LeaveProxyDelegation failed (non-fatal):', (e as Error).message);
    return null;
  }
}

/** Mirror a LeaveProxyDelegation row into the approval store (user-id based) so the
 *  employee approval engine and the Proxy Management page honour it. */
export async function mirrorLeaveDelegationToApprovalProxy(db: DbLike, tenantId: string, lpdId: string): Promise<string | null> {
  try {
    await ensureProxyStores(db);
    const rows = await q(db, `SELECT * FROM "LeaveProxyDelegation" WHERE "id" = $1 AND "tenantId" = $2 LIMIT 1`, lpdId, tenantId);
    const r = rows[0];
    if (!r) return null;
    // A row that merely mirrors an ApprovalProxy delegation already has its counterpart.
    if (r.approvalProxyId) return String(r.approvalProxyId);
    const users = await q<{ id: string; userId: string }>(db, `SELECT id, "userId" FROM "Employee" WHERE "id" = ANY($1::text[])`, [String(r.approverId), String(r.proxyId)]);
    const byEmp = new Map(users.map((u) => [u.id, u.userId]));
    const principalUserId = byEmp.get(String(r.approverId)) || '';
    const proxyUserId = byEmp.get(String(r.proxyId)) || '';
    if (!principalUserId || !proxyUserId) return null;
    const existing = await q<{ id: string }>(db, `SELECT id FROM "ApprovalProxy" WHERE "id" = $1 LIMIT 1`, `apx_${lpdId}`);
    const id = existing[0]?.id || `apx_${lpdId}`;
    const perms = {
      canApprove: r.canApprove !== false, canReject: r.canReject !== false, canReturnForClarification: r.canReturnForClarification !== false,
      canModifyDates: r.canModifyDates === true, canChangeLeaveType: r.canChangeLeaveType === true, canPartiallyApprove: r.canPartiallyApprove === true,
      canCancelApproved: r.canCancelApproved === true, canRedelegate: r.canRedelegate === true,
    };
    await x(db, `
      INSERT INTO "ApprovalProxy" ("id","tenantId","principalUserId","proxyUserId","fromDate","toDate","requestTypes","active","createdAt","updatedAt",
        "activationCondition","slaHours","maxLeaveDays","permissions","reason","leaveTypeIds")
      VALUES ($1,$2,$3,$4,$5,$6,'[]'::jsonb,$7,NOW(),NOW(),$8,$9,$10,$11::jsonb,$12,$13::jsonb)
      ON CONFLICT ("id") DO UPDATE SET
        "principalUserId" = EXCLUDED."principalUserId", "proxyUserId" = EXCLUDED."proxyUserId", "fromDate" = EXCLUDED."fromDate", "toDate" = EXCLUDED."toDate",
        "active" = EXCLUDED."active", "updatedAt" = NOW(), "activationCondition" = EXCLUDED."activationCondition", "slaHours" = EXCLUDED."slaHours",
        "maxLeaveDays" = EXCLUDED."maxLeaveDays", "permissions" = EXCLUDED."permissions", "reason" = EXCLUDED."reason", "leaveTypeIds" = EXCLUDED."leaveTypeIds"`,
      id, tenantId, principalUserId, proxyUserId,
      r.startDate ? new Date(String(r.startDate)) : null, r.endDate ? new Date(String(r.endDate)) : null, r.isEnabled !== false,
      normalizeActivationCondition(r.activationCondition), Number(r.slaHours) || 24, Number(r.maxLeaveDays) || 0,
      JSON.stringify(perms), r.reason ? String(r.reason) : null, JSON.stringify(jsonArr(r.leaveTypeIds)),
    );
    // Link both ways: the leave row points at its ApprovalProxy mirror, so the
    // back-fill below never creates a second leave-store copy of this delegation.
    await x(db, `UPDATE "LeaveProxyDelegation" SET "approvalProxyId" = $1 WHERE "id" = $2 AND "approvalProxyId" IS NULL`, id, lpdId).catch(() => {});
    return id;
  } catch (e) {
    console.warn('[proxy-delegations] mirror LeaveProxyDelegation → ApprovalProxy failed (non-fatal):', (e as Error).message);
    return null;
  }
}

/** Back-fill mirrors for rows written before the two stores were bridged. */
export async function backfillProxyMirrors(db: DbLike, tenantId: string): Promise<void> {
  try {
    await ensureProxyStores(db);
    // 0. Delegations-API rows that already have their ApprovalProxy mirror
    //    (apx_<id>) but no link: link them and drop the duplicate leave-store copy
    //    (lpd-apx_<id>) an earlier back-fill created before the link existed.
    await x(db, `
      UPDATE "LeaveProxyDelegation" o SET "approvalProxyId" = 'apx_' || o."id"
        FROM "ApprovalProxy" a
       WHERE a."id" = 'apx_' || o."id" AND o."approvalProxyId" IS NULL AND o."tenantId" = $1 AND a."tenantId" = $1`, tenantId).catch(() => {});
    await x(db, `
      DELETE FROM "LeaveProxyDelegation" d
        USING "ApprovalProxy" a, "LeaveProxyDelegation" o
       WHERE d."id" = 'lpd-' || a."id" AND a."id" = 'apx_' || o."id" AND d."tenantId" = $1 AND o."tenantId" = $1`, tenantId).catch(() => {});
    // 1. Page-API rows (ApprovalProxy) without a leave-store counterpart.
    const apRows = await q<{ id: string }>(db, `
      SELECT a."id" FROM "ApprovalProxy" a
       LEFT JOIN "LeaveProxyDelegation" l ON l."approvalProxyId" = a."id"
      WHERE a."tenantId" = $1 AND a."id" NOT LIKE 'apx\\_lpd-%' AND l."id" IS NULL`, tenantId).catch(() => []);
    for (const r of apRows) await mirrorApprovalProxyToLeave(db, tenantId, r.id);
    const lpdRows = await q<{ id: string }>(db, `
      SELECT l."id" FROM "LeaveProxyDelegation" l
       LEFT JOIN "ApprovalProxy" a ON a."id" = 'apx_' || l."id"
      WHERE l."tenantId" = $1 AND l."approvalProxyId" IS NULL AND a."id" IS NULL`, tenantId).catch(() => []);
    for (const r of lpdRows) await mirrorLeaveDelegationToApprovalProxy(db, tenantId, r.id);
  } catch { /* non-fatal */ }
}

/* ─── Pending requests waiting on an approver ──────────────────────── */

export interface OverdueLeaveRequest {
  id: string;
  requestNo: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  leaveTypeId: string;
  leaveTypeName: string;
  days: number;
  status: string;
  currentApproverId: string | null;
  approverName: string | null;
  approverEmployeeId: string | null;
  assignedAt: string;
  hoursWaiting: number;
  /** SLA applied (hours): the delegation's own SLA when one applies, else the tenant default. */
  slaHours: number;
  overdue: boolean;
  proxyUserId: string | null;
  proxyName: string | null;
  proxyDelegationId: string | null;
}

function hoursSince(v: unknown, now: number): number {
  const d = v ? new Date(v as Date) : null;
  if (!d || isNaN(d.getTime())) return 0;
  return Math.max(0, Math.floor((now - d.getTime()) / 3600000));
}

/**
 * Pending leave requests currently waiting on an approver, enriched with the
 * employee / leave type / waiting time and the proxy configured for that
 * approver. `overdue` = waiting longer than `slaHours` (per-request: the
 * delegation's own SLA when one applies, else the tenant default).
 */
export async function listOverdueLeaveRequests(db: DbLike, tenantId: string, defaultSlaHours = 24): Promise<OverdueLeaveRequest[]> {
  await ensureProxyStores(db).catch(() => {});
  await ensureLeaveRequestProxyColumns(db).catch(() => {});
  const now = Date.now();
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await q(db, `
      SELECT lr."id", lr."employeeId", lr."leaveTypeId", lr.status, lr."chargeableDays", lr."halfDay", lr."currentApproverId",
             lr."createdAt", lr."updatedAt", lr."currentApproverAssignedAt", lr."proxyForApproverId", lr."proxyDelegationId",
             e."firstName" AS "empFirstName", e."lastName" AS "empLastName", e."employeeId" AS "empCode", e.id AS "empId",
             lt."name" AS "leaveTypeName", lt."code" AS "leaveTypeCode",
             au."name" AS "approverName", ae."id" AS "approverEmployeeId", ae."firstName" AS "approverFirstName", ae."lastName" AS "approverLastName"
        FROM "LeaveRequest" lr
        JOIN "Employee" e ON e."id" = lr."employeeId"
        LEFT JOIN "LeaveType" lt ON lt."id" = lr."leaveTypeId"
        LEFT JOIN "User" au ON au."id" = lr."currentApproverId"
        LEFT JOIN "Employee" ae ON ae."userId" = lr."currentApproverId"
       WHERE lr."status" = 'pending' AND lr."currentApproverId" IS NOT NULL
       ORDER BY COALESCE(lr."currentApproverAssignedAt", lr."createdAt") ASC
       LIMIT 200`);
  } catch { return []; }
  const out: OverdueLeaveRequest[] = [];
  for (const r of rows) {
    const approverId = r.currentApproverId ? String(r.currentApproverId) : null;
    let proxy: ResolvedLeaveProxy | null = null;
    if (approverId) proxy = await resolveLeaveProxyForApprover(db, approverId, tenantId).catch(() => null);
    const assignedAt = (r.currentApproverAssignedAt || r.createdAt) as Date;
    const hours = hoursSince(assignedAt, now);
    const sla = proxy && proxy.activationCondition === 'sla_timeout' ? Math.max(1, proxy.slaHours || defaultSlaHours) : defaultSlaHours;
    const daysRaw = Number(r.chargeableDays) || 0;
    out.push({
      id: String(r.id),
      requestNo: String(r.id).slice(-6).toUpperCase(),
      employeeId: String(r.employeeId),
      employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
      employeeCode: r.empCode ? String(r.empCode) : '',
      leaveTypeId: String(r.leaveTypeId || ''),
      leaveTypeName: (r.leaveTypeName ? String(r.leaveTypeName) : (r.leaveTypeCode ? String(r.leaveTypeCode) : 'Leave')),
      days: daysRaw || (r.halfDay ? 0.5 : 1),
      status: String(r.status),
      currentApproverId: approverId,
      approverName: r.approverName ? String(r.approverName) : (r.approverFirstName || r.approverLastName ? `${r.approverFirstName || ''} ${r.approverLastName || ''}`.trim() : null),
      approverEmployeeId: r.approverEmployeeId ? String(r.approverEmployeeId) : null,
      assignedAt: assignedAt ? new Date(assignedAt).toISOString() : new Date(now).toISOString(),
      hoursWaiting: hours,
      slaHours: sla,
      overdue: hours >= sla,
      proxyUserId: proxy?.userId || null,
      proxyName: null,
      proxyDelegationId: proxy?.delegationId || null,
    });
  }
  // Proxy display names (one lookup for the whole panel).
  const ids = [...new Set(out.map((o) => o.proxyUserId).filter(Boolean) as string[])];
  if (ids.length) {
    try {
      const users = await q<{ id: string; name: string; email: string }>(db, `SELECT id, name, email FROM "User" WHERE "id" = ANY($1::text[])`, ids);
      const byId = new Map(users.map((u) => [u.id, u.name || u.email]));
      for (const o of out) if (o.proxyUserId) o.proxyName = byId.get(o.proxyUserId) || null;
    } catch { /* names stay unresolved */ }
  }
  return out;
}

/* ─── Routing a request to a proxy ─────────────────────────────────── */

export interface RouteResult { ok: boolean; error?: string; moved?: number; leaveRequestId?: string; }

/**
 * Move a pending leave request from its current approver to a proxy: stamps
 * the request (proxyForApproverId keeps the original approver so decisions
 * are recorded "on behalf of"), appends a 'routed' entry to the approval
 * history, audits the hand-over and notifies the proxy. Used by the lazy SLA
 * escalation, the Awaiting-action Route button and /api/leave/[id] route_to_proxy.
 */
export async function routeLeaveToProxy(
  db: DbLike,
  tenantId: string,
  leaveRequestId: string,
  proxyUserId: string,
  opts: { actorUserId?: string | null; reason?: string; notify?: boolean } = {},
): Promise<RouteResult> {
  try {
    await ensureLeaveRequestProxyColumns(db);
    const rows = await q(db, `SELECT "id", "status", "currentApproverId", "employeeId", "workflowStage" FROM "LeaveRequest" WHERE "id" = $1 LIMIT 1`, leaveRequestId);
    const lr = rows[0];
    if (!lr) return { ok: false, error: 'Leave request not found' };
    if (lr.status !== 'pending') return { ok: false, error: 'Only pending requests can be routed to a proxy' };
    const current = lr.currentApproverId ? String(lr.currentApproverId) : '';
    if (current === proxyUserId) return { ok: false, error: 'The request is already with this approver' };
    // The target must be an active colleague of the tenant (HR may pick a proxy other than the configured one).
    const target = await q<{ id: string; status: string }>(db, `SELECT id, status FROM "User" WHERE "id" = $1 AND "tenantId" = $2 LIMIT 1`, proxyUserId, tenantId);
    if (!target[0]) return { ok: false, error: 'The chosen proxy is not a user of this tenant' };
    if (target[0].status && target[0].status !== 'active') return { ok: false, error: 'The chosen proxy account is inactive' };
    const ownerRows = await q(db, `SELECT "userId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, String(lr.employeeId));
    if (ownerRows[0]?.userId && String(ownerRows[0].userId) === proxyUserId) return { ok: false, error: 'The proxy cannot be the employee who requested the leave' };

    const now = new Date();
    const tierNum = Number(String(lr.workflowStage || '').match(/tier_(\d+)_/)?.[1]) || 1;
    const reason = opts.reason || 'routed manually from the Awaiting action panel';
    await x(db, `
      UPDATE "LeaveRequest"
         SET "currentApproverId" = $1, "currentApproverAssignedAt" = $2, "proxyForApproverId" = COALESCE($3, "proxyForApproverId"),
             "proxyRoutedAt" = $2, "proxyRoutedByUserId" = $4, "proxyRouteReason" = $5, "updatedAt" = NOW()
       WHERE "id" = $6`,
      proxyUserId, now, current || null, opts.actorUserId || null, reason, leaveRequestId);
    // History: a 'routed' step entry so the chain shows the hand-over (approver stays recorded).
    await x(db, `
      INSERT INTO "LeaveApprovalStep" ("id","leaveRequestId","tier","approverType","approverUserId","actionByUserId","action","comments","actionAt","onBehalfOfUserId","viaProxy","createdAt")
      VALUES ($1,$2,$3,'proxy_route',$4,$5,'routed',$6,NOW(),$7,true,NOW())`,
      `las-${leaveRequestId}-route-${now.getTime().toString(36)}`, leaveRequestId, tierNum, proxyUserId, opts.actorUserId || current || null,
      `Routed to proxy — ${reason}`, current || null);
    await x(db, `UPDATE "LeaveApprovalStep" SET "approverUserId" = $1 WHERE "leaveRequestId" = $2 AND "tier" = $3 AND "action" IS NULL`,
      proxyUserId, leaveRequestId, tierNum).catch(() => {});
    try {
      await db.auditLog.create({
        data: {
          userId: opts.actorUserId || current || null,
          action: 'LEAVE_ROUTED_TO_PROXY',
          module: 'leave',
          details: `Leave request ${leaveRequestId} routed from user ${current || '—'} to proxy ${proxyUserId} — ${reason}`,
        },
      });
    } catch { /* audit is non-critical */ }

    if (opts.notify !== false) {
      const names = await q<{ id: string; name: string; email: string }>(db, `SELECT id, name, email FROM "User" WHERE "id" = ANY($1::text[])`, [proxyUserId, current].filter(Boolean));
      const label = (id: string) => { const u = names.find((n) => n.id === id); return u ? (u.name || u.email) : ''; };
      const approverLabel = label(current) || 'the assigned approver';
      try {
        await db.notification.create({
          data: {
            tenantId, userId: proxyUserId,
            title: `Leave request routed to you as proxy — on behalf of ${approverLabel}`,
            message: `You are acting on behalf of ${approverLabel}. A pending leave request is now waiting for your decision. Reason: ${reason}.`,
            type: 'warning', category: 'leave', link: ON_BEHALF_LINK, isRead: false, isEmailSent: false,
          },
        });
      } catch { /* in-app notification is non-critical */ }
    }
    return { ok: true, moved: 1, leaveRequestId };
  } catch (e) {
    return { ok: false, error: (e as Error).message || 'Failed to route the request' };
  }
}

/** Deep link the proxy's "On behalf of others" list (HRMS_BUG_268). */
export const ON_BEHALF_LINK = '/employees/my-approvals?tab=on-behalf';

export interface OnBehalfLeaveRequest {
  id: string;
  requestNo: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  leaveTypeId: string;
  leaveTypeName: string;
  days: number;
  startDate: string;
  endDate: string;
  halfDay: boolean;
  reason: string;
  status: string;
  workflowStage: string | null;
  /** The approver whose behalf the user acts on. */
  approverUserId: string;
  approverName: string | null;
  delegationId: string | null;
  assignedAt: string;
  hoursWaiting: number;
  permissions: { canApprove: boolean; canReject: boolean; canReturnForClarification: boolean };
  allowHold: boolean;
  allowDateProposal: boolean;
}

/**
 * HRMS_BUG_268 — pending leave requests the given user may decide ON BEHALF of
 * another approver: requests routed to them as proxy (proxyForApproverId set)
 * plus requests still shown under an approver for whom they are the active
 * proxy (the proxy may act before the hand-over is stamped).
 */
export async function listOnBehalfLeaveRequests(db: DbLike, tenantId: string, userId: string): Promise<OnBehalfLeaveRequest[]> {
  await ensureProxyStores(db).catch(() => {});
  await ensureLeaveRequestProxyColumns(db).catch(() => {});
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await q(db, `
      SELECT lr."id", lr."employeeId", lr."leaveTypeId", lr.status, lr."chargeableDays", lr."halfDay", lr."startDate", lr."endDate", lr.reason,
             lr."currentApproverId", lr."proxyForApproverId", lr."proxyDelegationId", lr."workflowStage",
             lr."createdAt", lr."currentApproverAssignedAt",
             e."firstName" AS "empFirstName", e."lastName" AS "empLastName", e."employeeId" AS "empCode",
             lt."name" AS "leaveTypeName", au."name" AS "approverName"
        FROM "LeaveRequest" lr
        JOIN "Employee" e ON e."id" = lr."employeeId"
        LEFT JOIN "LeaveType" lt ON lt."id" = lr."leaveTypeId"
        LEFT JOIN "User" au ON au."id" = COALESCE(lr."proxyForApproverId", lr."currentApproverId")
       WHERE lr."status" = 'pending' AND lr."currentApproverId" = $1
       ORDER BY COALESCE(lr."currentApproverAssignedAt", lr."createdAt") ASC
       LIMIT 100`, userId);
  } catch { return []; }
  const out: OnBehalfLeaveRequest[] = [];
  for (const r of rows) {
    const principal = r.proxyForApproverId ? String(r.proxyForApproverId) : String(r.currentApproverId || '');
    if (!principal || principal === userId) continue;
    const delegation = await resolveLeaveProxyForApprover(db, principal, tenantId).catch(() => null);
    if (!delegation || delegation.userId !== userId) continue;
    const owner = await q<{ userId: string | null }>(db, `SELECT "userId" FROM "Employee" WHERE "id" = $1 LIMIT 1`, String(r.employeeId)).catch(() => []);
    if (owner[0]?.userId && String(owner[0].userId) === userId) continue; // PM020 — never approve your own leave
    const assignedAt = (r.currentApproverAssignedAt || r.createdAt) as Date;
    out.push({
      id: String(r.id),
      requestNo: String(r.id).slice(-6).toUpperCase(),
      employeeId: String(r.employeeId),
      employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
      employeeCode: r.empCode ? String(r.empCode) : '',
      leaveTypeId: String(r.leaveTypeId || ''),
      leaveTypeName: r.leaveTypeName ? String(r.leaveTypeName) : 'Leave',
      days: Number(r.chargeableDays) || (r.halfDay ? 0.5 : 1),
      startDate: r.startDate ? new Date(r.startDate as Date).toISOString().slice(0, 10) : '',
      endDate: r.endDate ? new Date(r.endDate as Date).toISOString().slice(0, 10) : '',
      halfDay: !!r.halfDay,
      reason: r.reason ? String(r.reason) : '',
      status: String(r.status),
      workflowStage: r.workflowStage ? String(r.workflowStage) : null,
      approverUserId: principal,
      approverName: r.approverName ? String(r.approverName) : null,
      delegationId: r.proxyDelegationId ? String(r.proxyDelegationId) : delegation.delegationId,
      assignedAt: assignedAt ? new Date(assignedAt).toISOString() : new Date().toISOString(),
      hoursWaiting: hoursSince(assignedAt, Date.now()),
      permissions: {
        canApprove: delegation.permissions.canApprove !== false,
        canReject: delegation.permissions.canReject !== false,
        canReturnForClarification: delegation.permissions.canReturnForClarification !== false,
      },
      allowHold: true,
      allowDateProposal: true,
    });
  }
  return out;
}

/**
 * Lazy "After SLA of N hours" escalation (HRMS_BUG_271): pending requests that
 * have waited with their approver for at least the delegation's SLA move to
 * the configured proxy. Evaluated whenever a proxy inbox / panel is read.
 */
export async function applyLeaveProxyEscalation(db: DbLike, tenantId: string): Promise<number> {
  const pending = await listOverdueLeaveRequests(db, tenantId, 24).catch(() => []);
  let moved = 0;
  for (const p of pending) {
    if (!p.currentApproverId || !p.overdue) continue;
    // Only an "After SLA of N hours" delegation escalates here; "on leave" /
    // "always" delegations already received the request at submission time.
    const proxy = await resolveLeaveProxyForApprover(db, p.currentApproverId, tenantId, 'sla_timeout').catch(() => null);
    if (!proxy || proxy.activationCondition !== 'sla_timeout') continue;
    if (p.hoursWaiting < Math.max(1, proxy.slaHours || 24)) continue;
    const res = await routeLeaveToProxy(db, tenantId, p.id, proxy.userId, {
      actorUserId: null,
      reason: `no decision within the ${proxy.slaHours}-hour SLA — moved to the configured proxy`,
    });
    if (res.ok) moved++;
  }
  return moved;
}
