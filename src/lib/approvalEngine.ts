/**
 * Generic sequential approval engine (BUG_523-527, BUG_519, BUG_522).
 *
 * Every employee-module process (transfer, profile_update, probation,
 * termination, resignation, activation) starts its request from the ACTIVE
 * EmployeeWorkflowConfig of its type:
 *   • all steps are created when the request starts; only the current level
 *     is 'pending' — Level 2 receives the request only after Level 1 approves
 *     (BUG_523). A rejection at any level stops the request.
 *   • skip level if the approver IS the requester (workflow option)
 *   • proxy routing: when the current approver is covered by an active
 *     ApprovalProxy row, the proxy user can act and the decision is logged
 *     viaProxy (BUG_524). When the current level has been waiting longer than
 *     the workflow's proxy timeout, or every assigned approver is on approved
 *     leave, the level is "moved to the proxy": the step is stamped with the
 *     proxy audience + reason, the escalation is written to the audit log, the
 *     proxies are notified, and the request shows in the proxy's My Approvals.
 *   • allowDelegation off → ApprovalProxy delegations are ignored (BUG_525)
 *   • notifyEmail / notifyInApp → per-level in-app + email notifications
 *     (BUG_525)
 *   • request numbers follow REQ-001, REQ-002 … per tenant (BUG_527). The same
 *     per-tenant sequence also numbers the legacy lifecycle records
 *     (termination / resignation / probation / profile-update rows) through
 *     refRequestNos(), so every request in Approval History reads REQ-nnn.
 *
 * Tables are lazy-created with raw SQL (the established pattern for
 * runtime-ensured tables in this codebase) so no migration is required.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { loadActiveWorkflowTiers } from '@/lib/approvalScopes';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
// HRMS_BUG_575 — business-row sync after an engine decision (type-dispatch, additive).
import { afterEngineDecision } from '@/lib/approval-decision-hooks';

export const APPROVAL_REQUEST_TYPES = [
  'transfer', 'update_profile', 'probation_confirmation', 'termination', 'resignation', 'employee_activation', 'promotion',
];

/** BUG_527 — human-readable type labels (mirrored by the API routes / pages). */
export const APPROVAL_REQUEST_LABELS: Record<string, string> = {
  transfer: 'Transfer',
  update_profile: 'Profile Update',
  probation_confirmation: 'Probation Confirmation',
  termination: 'Termination',
  resignation: 'Resignation',
  employee_activation: 'Employee Activation',
  // HRMS_BUG_575 — Promotion runs on the engine; My Approvals shows the readable label.
  promotion: 'Promotion',
};

export interface WorkflowOptions {
  skipIfRequester: boolean;
  allowDelegation: boolean;
  notifyEmail: boolean;
  notifyInApp: boolean;
  proxyTimeoutHours: number;
}

const DEFAULT_OPTIONS: WorkflowOptions = {
  skipIfRequester: true,
  allowDelegation: true,
  notifyEmail: true,
  notifyInApp: true,
  proxyTimeoutHours: 48,
};

export function defaultWorkflowOptions(): WorkflowOptions {
  return { ...DEFAULT_OPTIONS };
}

export interface ApprovalStepInfo {
  levelNo: number;
  approverType: string;
  approverLabel: string;
  approverUserIds: string[];
  status: 'pending' | 'waiting' | 'approved' | 'rejected' | 'skipped';
  decidedAt: string | null;
  decidedBy: string | null;
  comments: string | null;
  viaProxy: boolean;
  /** BUG_524 — when the level became the pending one (escalation clock). */
  pendingSince: string | null;
  /** BUG_524 — proxies the level was moved to (empty until escalated). */
  proxyUserIds: string[];
  escalatedToProxyAt: string | null;
  escalationReason: string | null;
}

export interface ApprovalRequestInfo {
  id: string;
  requestNo: string;
  tenantId: string;
  requestType: string;
  refTable: string;
  refId: string;
  requesterUserId: string | null;
  requesterEmployeeId: string | null;
  currentLevel: number;
  totalLevels: number;
  status: 'in_progress' | 'approved' | 'rejected' | 'cancelled';
  options: WorkflowOptions;
  meta: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  steps: ApprovalStepInfo[];
}

type DbLike = Record<string, any>;

/* ─── Table ensurement ─────────────────────────────────────────────── */

/** db handles the BUG_524 step columns were added to (one ALTER set per client). */
const stepColumnsEnsured = new WeakSet<object>();

async function ensureTables(db: DbLike): Promise<void> {
  await x(db, `
    CREATE TABLE IF NOT EXISTS "ApprovalRequest" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL,
      "requestNo" TEXT NOT NULL,
      "requestType" TEXT NOT NULL,
      "refTable" TEXT NOT NULL DEFAULT '',
      "refId" TEXT NOT NULL DEFAULT '',
      "requesterUserId" TEXT,
      "requesterEmployeeId" TEXT,
      "currentLevel" INTEGER NOT NULL DEFAULT 1,
      "totalLevels" INTEGER NOT NULL DEFAULT 1,
      "status" TEXT NOT NULL DEFAULT 'in_progress',
      "options" JSONB,
      "meta" JSONB,
      "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
  await x(db, `CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalRequest_tenant_requestNo_key" ON "ApprovalRequest"("tenantId","requestNo")`);
  await x(db, `
    CREATE TABLE IF NOT EXISTS "ApprovalStep" (
      "id" TEXT PRIMARY KEY,
      "requestId" TEXT NOT NULL,
      "levelNo" INTEGER NOT NULL DEFAULT 1,
      "approverType" TEXT NOT NULL DEFAULT '',
      "approverLabel" TEXT NOT NULL DEFAULT '',
      "approverUserIds" JSONB NOT NULL DEFAULT '[]'::jsonb,
      "status" TEXT NOT NULL DEFAULT 'waiting',
      "decidedAt" TIMESTAMPTZ(6),
      "decidedBy" TEXT,
      "comments" TEXT,
      "viaProxy" BOOLEAN NOT NULL DEFAULT false,
      "pendingSince" TIMESTAMPTZ(6),
      "proxyUserIds" JSONB NOT NULL DEFAULT '[]'::jsonb,
      "escalatedToProxyAt" TIMESTAMPTZ(6),
      "escalationReason" TEXT,
      "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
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
  // BUG_524 — escalation columns on tables created before this change.
  if (db && typeof db === 'object' && !stepColumnsEnsured.has(db)) {
    try {
      await x(db, `ALTER TABLE "ApprovalStep" ADD COLUMN IF NOT EXISTS "pendingSince" TIMESTAMPTZ(6)`);
      await x(db, `ALTER TABLE "ApprovalStep" ADD COLUMN IF NOT EXISTS "proxyUserIds" JSONB NOT NULL DEFAULT '[]'::jsonb`);
      await x(db, `ALTER TABLE "ApprovalStep" ADD COLUMN IF NOT EXISTS "escalatedToProxyAt" TIMESTAMPTZ(6)`);
      await x(db, `ALTER TABLE "ApprovalStep" ADD COLUMN IF NOT EXISTS "escalationReason" TEXT`);
    } catch { /* the CREATE above already carries the columns on fresh tables */ }
    stepColumnsEnsured.add(db);
  }
}

/** Typed raw-SQL helpers — the tenant db handle is loosely typed, so generic
 *  calls on it are routed through these wrappers. */
async function q<T = Record<string, unknown>>(db: DbLike, sql: string, ...vals: unknown[]): Promise<T[]> {
  return (await db.$queryRawUnsafe(sql, ...vals)) as T[];
}
async function x(db: DbLike, sql: string, ...vals: unknown[]): Promise<number> {
  return (await db.$executeRawUnsafe(sql, ...vals)) as number;
}

const uid = () => `apr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/* ─── Request numbers (BUG_527 — REQ-001, REQ-002 … per tenant) ───── */

async function ensureRefTables(db: DbLike): Promise<void> {
  await x(db, `CREATE TABLE IF NOT EXISTS "ApprovalSequence" ("tenantId" TEXT PRIMARY KEY, "n" INTEGER NOT NULL DEFAULT 0)`);
  await x(db, `
    CREATE TABLE IF NOT EXISTS "ApprovalRefNo" (
      "tenantId" TEXT NOT NULL,
      "refTable" TEXT NOT NULL,
      "refId" TEXT NOT NULL,
      "requestNo" TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY ("tenantId","refTable","refId")
    )`);
  await x(db, `CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalRefNo_tenant_requestNo_key" ON "ApprovalRefNo"("tenantId","requestNo")`);
}

/**
 * Seed the tenant counter from the highest REQ number the engine table holds.
 *
 * QA cycle D/E — two defects made the ATOMIC path dead on every call, so the
 * engine always fell back to the non-atomic MAX+1 query (duplicate REQ numbers
 * under concurrency; the counter row never advanced):
 *   1. `'\D'` in a JS template literal is the string "D" (the backslash is an
 *      escape character), so Postgres received regexp_replace(.., 'D', ..) and
 *      "REQ-001"::int raised "invalid input syntax for type integer";
 *   2. ON CONFLICT DO NOTHING never repaired a counter that had fallen behind
 *      the numbers already handed out (e.g. by the fallback path). The upsert
 *      now raises the stored value to the highest existing number — never
 *      lowers it — so the sequence stays collision-free and self-heals.
 */
async function seedSequence(db: DbLike, tenantId: string): Promise<void> {
  await db.$executeRawUnsafe(
    `INSERT INTO "ApprovalSequence"("tenantId","n")
     SELECT $1, COALESCE(MAX(NULLIF(regexp_replace("requestNo", '\\D', '', 'g'), '')::int), 0)
       FROM "ApprovalRequest" WHERE "tenantId" = $1
     ON CONFLICT ("tenantId") DO UPDATE SET "n" = GREATEST("ApprovalSequence"."n", EXCLUDED."n")`,
    tenantId,
  );
}

/** Next `count` numbers of the tenant-wide REQ sequence (atomic increment). */
async function nextNumbers(db: DbLike, tenantId: string, count = 1): Promise<string[]> {
  await ensureRefTables(db);
  // Seed the counter once from the highest REQ number the engine table already
  // holds, so pre-existing requests keep their numbers and the sequence stays
  // collision-free after the upgrade.
  await seedSequence(db, tenantId);
  const rows = await q<{ n: number | string }>(db,
    `UPDATE "ApprovalSequence" SET "n" = "n" + $2 WHERE "tenantId" = $1 RETURNING "n"`, tenantId, Math.max(1, count),
  );
  const top = Number(rows?.[0]?.n);
  if (!Number.isFinite(top) || top <= 0) throw new Error('approval sequence unavailable');
  const start = top - Math.max(1, count) + 1;
  return Array.from({ length: Math.max(1, count) }, (_, i) => `REQ-${String(start + i).padStart(3, '0')}`);
}

/** Next number of the tenant-wide REQ sequence (engine + legacy rows share it). */
export async function nextRequestNo(db: DbLike, tenantId: string): Promise<string> {
  return (await nextNumbers(db, tenantId, 1))[0];
}

/**
 * Stable REQ-nnn numbers for legacy lifecycle records (BUG_527). The first
 * call assigns numbers to the records that do not have one yet (one atomic
 * block of the tenant sequence, then one batched insert); the mapping is
 * persisted in ApprovalRefNo so a record keeps its number forever.
 */
export async function refRequestNos(db: DbLike, tenantId: string, refTable: string, refIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(refIds.filter(Boolean))];
  if (!ids.length) return out;
  try {
    await ensureRefTables(db);
    const existing = await q<{ refId: string; requestNo: string }>(db,
      `SELECT "refId", "requestNo" FROM "ApprovalRefNo" WHERE "tenantId" = $1 AND "refTable" = $2 AND "refId" = ANY($3::text[])`,
      tenantId, refTable, ids,
    );
    for (const r of existing) out.set(String(r.refId), String(r.requestNo));
    const missing = ids.filter((id) => !out.has(id));
    if (missing.length) {
      const numbers = await nextNumbers(db, tenantId, missing.length);
      try {
        await db.$executeRawUnsafe(
          `INSERT INTO "ApprovalRefNo"("tenantId","refTable","refId","requestNo")
           SELECT $1, $2, r."refId", r."requestNo" FROM unnest($3::text[], $4::text[]) AS r("refId", "requestNo")
           ON CONFLICT DO NOTHING`,
          tenantId, refTable, missing, numbers,
        );
      } catch { /* concurrent assignment below re-reads the persisted numbers */ }
      missing.forEach((id, i) => out.set(id, numbers[i]));
      // A concurrent caller may have persisted different numbers first: its
      // numbers win so every reader shows the same reference.
      const again = await q<{ refId: string; requestNo: string }>(db,
        `SELECT "refId", "requestNo" FROM "ApprovalRefNo" WHERE "tenantId" = $1 AND "refTable" = $2 AND "refId" = ANY($3::text[])`,
        tenantId, refTable, missing,
      );
      for (const r of again) out.set(String(r.refId), String(r.requestNo));
    }
  } catch { /* numbers stay unassigned — callers fall back to the record id */ }
  return out;
}

/* ─── Config + options ─────────────────────────────────────────────── */

export async function getActiveWorkflow(
  db: DbLike,
  tenantId: string,
  requestType: string,
): Promise<{ tiers: WorkflowTier[]; options: WorkflowOptions } | null> {
  const tiers = await loadActiveWorkflowTiers(db as unknown as Parameters<typeof loadActiveWorkflowTiers>[0], tenantId, requestType);
  if (!tiers || !tiers.length) return null;
  let options: WorkflowOptions = { ...DEFAULT_OPTIONS };
  try {
    const cfg = await db.employeeWorkflowConfig?.findFirst({
      where: { tenantId, workflowType: requestType, isActive: true },
      orderBy: { updatedAt: 'desc' },
    });
    const parsed = cfg?.config ? JSON.parse(String(cfg.config)) : {};
    const o = parsed.options || {};
    options = {
      skipIfRequester: o.skipIfRequester !== undefined ? Boolean(o.skipIfRequester) : DEFAULT_OPTIONS.skipIfRequester,
      allowDelegation: o.allowDelegation !== undefined ? Boolean(o.allowDelegation) : DEFAULT_OPTIONS.allowDelegation,
      notifyEmail: o.notifyEmail !== undefined ? Boolean(o.notifyEmail) : DEFAULT_OPTIONS.notifyEmail,
      notifyInApp: o.notifyInApp !== undefined ? Boolean(o.notifyInApp) : DEFAULT_OPTIONS.notifyInApp,
      proxyTimeoutHours: Number(o.proxyTimeoutHours) > 0 ? Number(o.proxyTimeoutHours) : DEFAULT_OPTIONS.proxyTimeoutHours,
    };
  } catch { /* defaults */ }
  return { tiers, options };
}

/* ─── Proxy resolution (BUG_524) ───────────────────────────────────── */

/** Active proxies of the given principals for a request type (date + type scoped). */
export async function activeProxiesFor(db: DbLike, tenantId: string, principalIds: string[], requestType: string): Promise<string[]> {
  if (!principalIds.length) return [];
  try {
    const rows = await q<Record<string, unknown>>(db, 
      `SELECT "proxyUserId", "requestTypes" FROM "ApprovalProxy"
       WHERE "tenantId" = $1 AND "active" = true AND "principalUserId" = ANY($2::text[])
         AND ("fromDate" IS NULL OR "fromDate" <= NOW()) AND ("toDate" IS NULL OR "toDate" >= NOW())`,
      tenantId, principalIds,
    );
    const proxies: string[] = [];
    for (const r of rows) {
      let types: unknown = r.requestTypes;
      if (typeof types === 'string') { try { types = JSON.parse(types); } catch { types = []; } }
      if (Array.isArray(types) && types.length && !types.includes(requestType)) continue;
      if (r.proxyUserId && !proxies.includes(String(r.proxyUserId))) proxies.push(String(r.proxyUserId));
    }
    return proxies;
  } catch { return []; }
}

/** Users among `userIds` whose employee record has an approved leave covering today. */
async function usersOnLeave(db: DbLike, userIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!userIds.length) return out;
  try {
    const rows = await q(db, `SELECT DISTINCT e."userId" FROM "Employee" e
         JOIN "LeaveRequest" lr ON lr."employeeId" = e."id"
        WHERE e."userId" = ANY($1::text[]) AND lr."status" = 'approved'
          AND lr."startDate" <= NOW() AND lr."endDate"::date >= CURRENT_DATE`,
      userIds,
    );
    for (const r of rows) if (r.userId) out.add(String(r.userId));
  } catch { /* leave table unavailable → nobody counted as on leave */ }
  return out;
}

/* ─── Notifications (BUG_525 — per the workflow options) ─────────── */

const MY_APPROVALS_LINK = '/employees/my-approvals';

async function notifyUsers(
  db: DbLike,
  tenantId: string,
  userIds: string[],
  title: string,
  message: string,
  opts: WorkflowOptions,
): Promise<void> {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (!unique.length || (!opts.notifyInApp && !opts.notifyEmail)) return;
  const emails = new Map<string, string>();
  if (opts.notifyEmail) {
    try {
      const users = await db.user.findMany({ where: { id: { in: unique }, status: 'active' }, select: { id: true, email: true } });
      for (const u of users) if (u.email) emails.set(u.id, u.email);
    } catch { /* email lookup failed — in-app only */ }
  }
  for (const uidv of unique) {
    let notification: { id: string } | null = null;
    if (opts.notifyInApp) {
      try {
        // tenantId is required on Notification — the earlier tenantId-less
        // insert was rejected by Prisma and no in-app notification was written.
        notification = await db.notification.create({
          data: { tenantId, userId: uidv, title, message, type: 'warning', category: 'workflow', link: MY_APPROVALS_LINK, isRead: false, isEmailSent: false },
        });
      } catch { /* non-critical */ }
    }
    const email = emails.get(uidv);
    if (opts.notifyEmail && email) {
      try {
        const { sendNotificationEmail } = await import('@/lib/notifications');
        await sendNotificationEmail(db, tenantId, notification, email, title, `<p>${message}</p><p>Open <b>Employees &gt; My Approvals</b> to act on it.</p>`);
      } catch { /* non-critical */ }
    }
  }
}

/* ─── Step helpers ─────────────────────────────────────────────────── */

function jsonbStringArray(v: unknown): string[] {
  let val: unknown = v;
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch { return []; } }
  return Array.isArray(val) ? val.map(String) : [];
}

function isoOrNull(v: unknown): string | null {
  if (!v) return null;
  const d = new Date(v as Date);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function mapStep(r: Record<string, unknown>): ApprovalStepInfo {
  return {
    levelNo: Number(r.levelNo) || 1,
    approverType: String(r.approverType || ''),
    approverLabel: String(r.approverLabel || ''),
    approverUserIds: jsonbStringArray(r.approverUserIds),
    status: (String(r.status || 'waiting') as ApprovalStepInfo['status']),
    decidedAt: isoOrNull(r.decidedAt),
    decidedBy: r.decidedBy ? String(r.decidedBy) : null,
    comments: r.comments ? String(r.comments) : null,
    viaProxy: Boolean(r.viaProxy),
    pendingSince: isoOrNull(r.pendingSince),
    proxyUserIds: jsonbStringArray(r.proxyUserIds),
    escalatedToProxyAt: isoOrNull(r.escalatedToProxyAt),
    escalationReason: r.escalationReason ? String(r.escalationReason) : null,
  };
}

function mapRequest(r: Record<string, unknown>, steps: ApprovalStepInfo[]): ApprovalRequestInfo {
  let options = { ...DEFAULT_OPTIONS };
  try { if (r.options) options = { ...DEFAULT_OPTIONS, ...(typeof r.options === 'string' ? JSON.parse(String(r.options)) : r.options) }; } catch { /* defaults */ }
  let meta: Record<string, unknown> | null = null;
  try { if (r.meta) meta = typeof r.meta === 'string' ? JSON.parse(String(r.meta)) : (r.meta as Record<string, unknown>); } catch { /* null */ }
  return {
    id: String(r.id), requestNo: String(r.requestNo), tenantId: String(r.tenantId),
    requestType: String(r.requestType), refTable: String(r.refTable || ''), refId: String(r.refId || ''),
    requesterUserId: r.requesterUserId ? String(r.requesterUserId) : null,
    requesterEmployeeId: r.requesterEmployeeId ? String(r.requesterEmployeeId) : null,
    currentLevel: Number(r.currentLevel) || 1,
    totalLevels: Number(r.totalLevels) || 1,
    status: (String(r.status) as ApprovalRequestInfo['status']),
    options, meta,
    createdAt: isoOrNull(r.createdAt) || new Date().toISOString(),
    updatedAt: isoOrNull(r.updatedAt) || isoOrNull(r.createdAt) || new Date().toISOString(),
    steps,
  };
}

async function loadRequest(db: DbLike, where: { id?: string; requestNo?: string; tenantId?: string; refTable?: string; refId?: string }): Promise<ApprovalRequestInfo | null> {
  await ensureTables(db);
  const conds: string[] = [];
  const params: unknown[] = [];
  const add = (clause: string, val: unknown) => { params.push(val); conds.push(clause.replace('$', `$${params.length}`)); };
  if (where.id) add('"id" = $', where.id);
  if (where.requestNo) add('"requestNo" = $', where.requestNo);
  if (where.tenantId) add('"tenantId" = $', where.tenantId);
  if (where.refTable) add('"refTable" = $', where.refTable);
  if (where.refId) add('"refId" = $', where.refId);
  if (!conds.length) return null;
  const rows = await q<Record<string, unknown>>(db, 
    `SELECT * FROM "ApprovalRequest" WHERE ${conds.join(' AND ')} ORDER BY "createdAt" DESC LIMIT 1`, ...params,
  );
  if (!rows.length) return null;
  const reqRow = rows[0];
  const stepRows = await q<Record<string, unknown>>(db, 
    `SELECT * FROM "ApprovalStep" WHERE "requestId" = $1 ORDER BY "levelNo" ASC`, reqRow.id,
  );
  return mapRequest(reqRow, stepRows.map(mapStep));
}

export async function getRequestByRef(db: DbLike, refTable: string, refId: string): Promise<ApprovalRequestInfo | null> {
  try { return await loadRequest(db, { refTable, refId }); } catch { return null; }
}

export async function getRequestByNo(db: DbLike, requestNo: string, tenantId?: string): Promise<ApprovalRequestInfo | null> {
  try { return await loadRequest(db, { requestNo, tenantId }); } catch { return null; }
}

/* ─── Start a request (BUG_523 — sequential levels) ────────────────── */

export interface StartApprovalOpts {
  tenantId: string;
  requestType: string;
  refTable?: string;
  refId?: string;
  requesterUserId?: string | null;
  requesterEmployeeId?: string | null;
  employeeIdForManagerTiers?: string | null;
  meta?: Record<string, unknown>;
  label?: string;
}

export async function startApprovalRequest(db: DbLike, opts: StartApprovalOpts): Promise<ApprovalRequestInfo | null> {
  const wf = await getActiveWorkflow(db, opts.tenantId, opts.requestType);
  // BUG_513/525 — no Active workflow for the type: the request does not start.
  if (!wf) return null;
  await ensureTables(db);
  const employeeIdForTiers = opts.employeeIdForManagerTiers || opts.requesterEmployeeId || null;

  // Resolve every tier up-front; a tier resolving to NOBODY is recorded with
  // an empty audience and auto-skipped so the chain never dead-ends.
  const resolved: { tier: WorkflowTier; label: string; userIds: string[] }[] = [];
  for (const tier of wf.tiers) {
    try {
      const r = await resolveTierApprovers(db, tier, employeeIdForTiers || '');
      resolved.push({ tier, label: r.label, userIds: r.userIds });
    } catch {
      resolved.push({ tier, label: tier.approverName || tier.approverType, userIds: [] });
    }
  }

  const total = resolved.length;
  const now = new Date();
  const requestId = uid();

  // REQ-001 sequence per tenant (BUG_527) — atomic counter, shared with the
  // legacy lifecycle records; the pre-upgrade MAX+1 logic stays as a fallback.
  let requestNo = '';
  try {
    await ensureRefTables(db);
    requestNo = await nextRequestNo(db, opts.tenantId);
  } catch {
    let seq = 1;
    try {
      const maxRow = await q(db, `SELECT MAX(NULLIF(regexp_replace("requestNo", '\\D', '', 'g'), '')::int) AS m FROM "ApprovalRequest" WHERE "tenantId" = $1`,
        opts.tenantId,
      );
      if (maxRow?.[0]?.m) seq = Number(maxRow[0].m) + 1;
    } catch { /* seq 1 */ }
    requestNo = `REQ-${String(seq).padStart(3, '0')}`;
  }

  await x(db, 
    `INSERT INTO "ApprovalRequest" ("id","tenantId","requestNo","requestType","refTable","refId","requesterUserId","requesterEmployeeId","currentLevel","totalLevels","status","options","meta","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'in_progress',$11,$12,$13,$13)`,
    requestId, opts.tenantId, requestNo, opts.requestType, opts.refTable || '', opts.refId || '',
    opts.requesterUserId || null, opts.requesterEmployeeId || null, 1, total,
    JSON.stringify(wf.options), opts.meta ? JSON.stringify(opts.meta) : null, now,
  );

  for (const [i, r] of resolved.entries()) {
    const levelNo = i + 1;
    const isRequester = !!opts.requesterUserId && r.userIds.length === 1 && r.userIds[0] === opts.requesterUserId;
    const skip = r.userIds.length === 0 || (wf.options.skipIfRequester && isRequester);
    await x(db, 
      `INSERT INTO "ApprovalStep" ("id","requestId","levelNo","approverType","approverLabel","approverUserIds","status","createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      `${requestId}_s${levelNo}`, requestId, levelNo, r.tier.approverType, r.label,
      JSON.stringify(r.userIds), skip ? 'skipped' : 'waiting', now,
    );
  }

  // BUG_523 — currentLevel = the FIRST level that is not skipped (level 1
  // may itself be skipped: empty audience / requester-only). Only that level
  // is 'pending'; every later level is 'waiting' until it is reached. When
  // every level was skipped the request completes instantly with
  // currentLevel past the last level so status/history read "done".
  const firstOpen = await q(db, `UPDATE "ApprovalStep" SET "status" = 'pending', "pendingSince" = $2
      WHERE "id" = (
        SELECT "id" FROM "ApprovalStep" WHERE "requestId" = $1 AND "status" = 'waiting' ORDER BY "levelNo" LIMIT 1 FOR UPDATE)
      RETURNING "levelNo"`,
    requestId, now,
  );
  const firstPending = Number(firstOpen?.[0]?.levelNo) || 0;
  if (firstPending) {
    await x(db, `UPDATE "ApprovalRequest" SET "currentLevel"=$2 WHERE "id"=$1`, requestId, firstPending);
    // Notify the first real pending level (in-app + email per the options).
    await notifyUsers(db, opts.tenantId, resolved[firstPending - 1]?.userIds || [],
      `${opts.label || APPROVAL_REQUEST_LABELS[opts.requestType] || 'Approval'} request ${requestNo} — your approval is required`,
      `${opts.label || opts.requestType} request ${requestNo} is waiting at level ${firstPending}.`, wf.options);
  } else {
    await x(db, `UPDATE "ApprovalRequest" SET "status"='approved', "currentLevel"=$2, "updatedAt"=$3 WHERE "id"=$1`, requestId, total, now);
  }

  const created = await loadRequest(db, { id: requestId });
  return created;
}

/* ─── Proxy escalation (BUG_524) ───────────────────────────────────── */

/**
 * Lazily move waiting levels to their proxies: evaluated whenever an inbox
 * is read (no cron needed). A level moves when it has been pending longer
 * than the workflow's proxy timeout, or when EVERY assigned approver is on
 * approved leave today, and an active ApprovalProxy covers one of them.
 * Each escalation is stamped on the step, written to the audit log and the
 * proxies are notified — the request then shows in the proxy's inbox.
 */
export async function applyProxyEscalation(db: DbLike, tenantId: string): Promise<number> {
  await ensureTables(db);
  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = await q<Record<string, unknown>>(db, 
      `SELECT r."id", r."requestNo", r."requestType", r."options", r."currentLevel", r."updatedAt", r."createdAt",
              s."levelNo", s."approverUserIds", s."approverLabel", s."pendingSince"
         FROM "ApprovalRequest" r JOIN "ApprovalStep" s ON s."requestId" = r."id"
        WHERE r."tenantId" = $1 AND r."status" = 'in_progress'
          AND s."status" = 'pending' AND s."levelNo" = r."currentLevel" AND s."escalatedToProxyAt" IS NULL`,
      tenantId,
    );
  } catch { return 0; }

  let escalated = 0;
  const now = new Date();
  for (const row of rows) {
    let options: WorkflowOptions = { ...DEFAULT_OPTIONS };
    try { if (row.options) options = { ...options, ...(typeof row.options === 'string' ? JSON.parse(String(row.options)) : row.options as Record<string, unknown>) }; } catch { /* defaults */ }
    // BUG_525 — "Allow delegation" off: proxies never receive the level.
    if (options.allowDelegation === false) continue;
    const approvers = jsonbStringArray(row.approverUserIds);
    if (!approvers.length) continue;
    const since = new Date((row.pendingSince || row.updatedAt || row.createdAt) as Date);
    const waitedHours = isNaN(since.getTime()) ? 0 : (now.getTime() - since.getTime()) / 3600000;
    let reason: string | null = null;
    if (waitedHours >= Math.max(0.1, Number(options.proxyTimeoutHours) || DEFAULT_OPTIONS.proxyTimeoutHours)) {
      reason = `no action within ${options.proxyTimeoutHours} hours`;
    } else {
      const onLeave = await usersOnLeave(db, approvers);
      if (onLeave.size && approvers.every((u) => onLeave.has(u))) reason = 'approver on approved leave';
    }
    if (!reason) continue;
    const proxies = await activeProxiesFor(db, tenantId, approvers, String(row.requestType));
    if (!proxies.length) continue;

    const requestNo = String(row.requestNo);
    const levelNo = Number(row.currentLevel);
    try {
      await x(db, 
        `UPDATE "ApprovalStep" SET "escalatedToProxyAt" = $1, "proxyUserIds" = $2::jsonb, "escalationReason" = $3
          WHERE "requestId" = $4 AND "levelNo" = $5 AND "escalatedToProxyAt" IS NULL`,
        now, JSON.stringify(proxies), reason, row.id, levelNo,
      );
    } catch { continue; }
    escalated++;
    // Logged: audit entry naming the request, level and receiving proxies.
    let proxyNames = proxies.join(', ');
    try {
      const users = await db.user.findMany({ where: { id: { in: proxies } }, select: { id: true, name: true, email: true } });
      if (users.length) proxyNames = users.map((u: { id: string; name?: string | null; email?: string | null }) => u.name || u.email || u.id).join(', ');
    } catch { /* ids in the log */ }
    try {
      await db.auditLog.create({
        data: {
          userId: approvers[0] || null,
          action: 'APPROVAL_ESCALATED_TO_PROXY',
          module: 'employees',
          details: `Approval request ${requestNo} (${APPROVAL_REQUEST_LABELS[String(row.requestType)] || row.requestType}) level ${levelNo} (${row.approverLabel}) moved to proxy ${proxyNames} — ${reason}.`,
        },
      });
    } catch { /* audit is non-critical */ }
    await notifyUsers(db, tenantId, proxies,
      `Approval request ${requestNo} — routed to you as proxy`,
      `Request ${requestNo} (${APPROVAL_REQUEST_LABELS[String(row.requestType)] || row.requestType}) waiting at level ${levelNo} (${row.approverLabel}) moved to you as proxy: ${reason}.`, options);
  }
  return escalated;
}

/* ─── Decide (BUG_523 — reject stops; approve advances) ────────────── */

export interface DecideArgs {
  requestNo: string;
  approverUserId: string;
  decision: 'approved' | 'rejected';
  comments?: string | null;
  /** true when the actor is the proxy of the assigned approver */
  viaProxy?: boolean;
  /** super_admin/tenant_admin/ceo override audience */
  override?: boolean;
  label?: string;
}

export async function decideApprovalStep(db: DbLike, tenantId: string, args: Readonly<DecideArgs>): Promise<{ ok: boolean; error?: string; request?: ApprovalRequestInfo }> {
  const req = await loadRequest(db, { requestNo: args.requestNo, tenantId });
  if (!req) return { ok: false, error: `Approval request ${args.requestNo} not found` };
  if (req.status !== 'in_progress') return { ok: false, error: `Request ${args.requestNo} is already ${req.status}` };
  const step = req.steps.find(s => s.levelNo === req.currentLevel && s.status === 'pending');
  if (!step) return { ok: false, error: `No pending approval level on request ${args.requestNo}` };

  const isMember = step.approverUserIds.includes(args.approverUserId);
  let viaProxy = args.viaProxy === true;
  if (!isMember && !args.override) {
    // BUG_525 — proxy routing only while "Allow delegation" is on for the workflow.
    if (req.options.allowDelegation === false) {
      return { ok: false, error: 'You are not the approver for the current level of this request (delegation is disabled for this workflow)' };
    }
    const proxies = await activeProxiesFor(db, tenantId, step.approverUserIds, req.requestType);
    if (!proxies.includes(args.approverUserId)) {
      return { ok: false, error: 'You are not the approver for the current level of this request' };
    }
    viaProxy = true;
  }

  const now = new Date();
  await x(db, 
    `UPDATE "ApprovalStep" SET "status"=$2, "decidedAt"=$3, "decidedBy"=$4, "comments"=$5, "viaProxy"=$6 WHERE "requestId"=$1 AND "levelNo"=$7`,
    req.id, args.decision, now, args.approverUserId, args.comments || null, viaProxy, step.levelNo,
  );

  if (args.decision === 'rejected') {
    await x(db, `UPDATE "ApprovalRequest" SET "status"='rejected', "updatedAt"=$2 WHERE "id"=$1`, req.id, now);
    await notifyUsers(db, tenantId, req.requesterUserId ? [req.requesterUserId] : [],
      `${args.label || 'Approval'} request ${req.requestNo} rejected`,
      `Request ${req.requestNo} was rejected at level ${step.levelNo}.${args.comments ? ` Comments: ${args.comments}` : ''}`, req.options);
    const rejectedReq = await loadRequest(db, { id: req.id });
    // HRMS_BUG_575 — the business row behind the request follows the chain outcome.
    if (rejectedReq) await afterEngineDecision(db, tenantId, rejectedReq, args.approverUserId);
    return { ok: true, request: rejectedReq ?? undefined };
  }

  // Approved — advance to the next non-skipped level or finish.
  const next = req.steps.find(s => s.levelNo > step.levelNo && s.status === 'waiting');
  if (!next) {
    await x(db, `UPDATE "ApprovalRequest" SET "status"='approved', "updatedAt"=$2 WHERE "id"=$1`, req.id, now);
    const approvedReq = await loadRequest(db, { id: req.id });
    // HRMS_BUG_575 — a completed chain applies the promotion side effects now
    // (employee record + CTC + growth history) instead of parking the row.
    if (approvedReq) await afterEngineDecision(db, tenantId, approvedReq, args.approverUserId);
    return { ok: true, request: approvedReq ?? undefined };
  }
  await x(db, `UPDATE "ApprovalStep" SET "status"='pending', "pendingSince"=$2 WHERE "id"=$1`, `${req.id}_s${next.levelNo}`, now);
  await x(db, `UPDATE "ApprovalRequest" SET "currentLevel"=$2, "updatedAt"=$3 WHERE "id"=$1`, req.id, next.levelNo, now);
  await notifyUsers(db, tenantId, next.approverUserIds,
    `${args.label || 'Approval'} request ${req.requestNo} — level ${next.levelNo} approval required`,
    `Request ${req.requestNo} moved to level ${next.levelNo} (${next.approverLabel}).`, req.options);
  return { ok: true, request: (await loadRequest(db, { id: req.id })) ?? undefined };
}

/* ─── Inbox / history (BUG_523/524/527) ─────────────────────────────── */

export async function listPendingForApprover(db: DbLike, tenantId: string, userId: string): Promise<ApprovalRequestInfo[]> {
  await ensureTables(db);
  // BUG_524 — evaluate proxy timeouts / leave before reading the inbox so a
  // level that just timed out is visible for its proxy on this very load.
  await applyProxyEscalation(db, tenantId);
  // Inbox: current-level pending requests where the user is an assigned
  // approver OR a proxy the level was moved to (proxyUserIds is only ever
  // written by an escalation, so it doubles as the "escalated" marker).
  const rows = await q<Record<string, unknown>>(db, 
    `SELECT r.*
     FROM "ApprovalRequest" r JOIN "ApprovalStep" s ON s."requestId" = r."id"
     WHERE r."tenantId" = $1 AND r."status" = 'in_progress' AND s."status" = 'pending'
       AND s."levelNo" = r."currentLevel"
       AND (s."approverUserIds" @> $2::jsonb OR s."proxyUserIds" @> $2::jsonb)
     ORDER BY r."updatedAt" DESC`,
    tenantId, JSON.stringify([userId]),
  );
  const out: ApprovalRequestInfo[] = [];
  for (const r of rows) {
    const stepRows = await q<Record<string, unknown>>(db, `SELECT * FROM "ApprovalStep" WHERE "requestId"=$1 ORDER BY "levelNo"`, r.id);
    out.push(mapRequest(r, stepRows.map(mapStep)));
  }
  return out;
}

/** Every in-progress engine request of a tenant keyed by its refId (refTable filter). */
export async function openRequestsByRef(db: DbLike, tenantId: string, refTable: string): Promise<Map<string, ApprovalRequestInfo>> {
  await ensureTables(db);
  const out = new Map<string, ApprovalRequestInfo>();
  try {
    const rows = await q<Record<string, unknown>>(db, 
      `SELECT * FROM "ApprovalRequest" WHERE "tenantId" = $1 AND "status" = 'in_progress' AND "refTable" = $2 ORDER BY "createdAt" DESC`, tenantId, refTable,
    );
    for (const r of rows) {
      const stepRows = await q<Record<string, unknown>>(db, `SELECT * FROM "ApprovalStep" WHERE "requestId"=$1 ORDER BY "levelNo"`, r.id);
      out.set(String(r.refId), mapRequest(r, stepRows.map(mapStep)));
    }
  } catch { /* none */ }
  return out;
}

export async function listRequestHistory(db: DbLike, tenantId: string, filters?: { requestType?: string; status?: string; limit?: number }): Promise<ApprovalRequestInfo[]> {
  await ensureTables(db);
  const conds = ['"tenantId" = $1'];
  const params: unknown[] = [tenantId];
  if (filters?.requestType) { params.push(filters.requestType); conds.push(`"requestType" = $${params.length}`); }
  if (filters?.status) { params.push(filters.status); conds.push(`"status" = $${params.length}`); }
  const rows = await q<Record<string, unknown>>(db, 
    `SELECT * FROM "ApprovalRequest" WHERE ${conds.join(' AND ')} ORDER BY "createdAt" DESC LIMIT ${Number(filters?.limit) || 100}`,
    ...params,
  );
  const out: ApprovalRequestInfo[] = [];
  for (const r of rows) {
    const stepRows = await q<Record<string, unknown>>(db, `SELECT * FROM "ApprovalStep" WHERE "requestId"=$1 ORDER BY "levelNo"`, r.id);
    out.push(mapRequest(r, stepRows.map(mapStep)));
  }
  return out;
}
