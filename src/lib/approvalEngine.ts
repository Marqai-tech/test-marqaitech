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
 *     viaProxy (BUG_524)
 *   • request numbers follow REQ-001, REQ-002 … per tenant (BUG_527)
 *
 * Tables are lazy-created with raw SQL (the established pattern for
 * runtime-ensured tables in this codebase) so no migration is required.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { loadActiveWorkflowTiers } from '@/lib/approvalScopes';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';

export const APPROVAL_REQUEST_TYPES = [
  'transfer', 'update_profile', 'probation_confirmation', 'termination', 'resignation', 'employee_activation',
];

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

async function ensureTables(db: DbLike): Promise<void> {
  await db.$executeRawUnsafe(`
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
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ApprovalRequest_tenant_requestNo_key" ON "ApprovalRequest"("tenantId","requestNo")`);
  await db.$executeRawUnsafe(`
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
      "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
  await db.$executeRawUnsafe(`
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
}

const uid = () => `apr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

/* ─── Config + options ─────────────────────────────────────────────── */

export async function getActiveWorkflow(
  db: DbLike,
  tenantId: string,
  requestType: string,
): Promise<{ tiers: WorkflowTier[]; options: WorkflowOptions } | null> {
  const tiers = await loadActiveWorkflowTiers(db, tenantId, requestType);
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

async function activeProxiesFor(db: DbLike, tenantId: string, principalIds: string[], requestType: string): Promise<string[]> {
  if (!principalIds.length) return [];
  try {
    const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT "proxyUserId", "requestTypes" FROM "ApprovalProxy"
       WHERE "tenantId" = $1 AND "active" = true AND "principalUserId" = ANY($2::text[])
         AND ("fromDate" IS NULL OR "fromDate" <= NOW()) AND ("toDate" IS NULL OR "toDate" >= NOW())`,
      tenantId, principalIds,
    );
    const proxies: string[] = [];
    for (const r of rows) {
      const types = Array.isArray(r.requestTypes) ? (r.requestTypes as string[]) : [];
      if (types.length && !types.includes(requestType)) continue;
      if (r.proxyUserId && !proxies.includes(String(r.proxyUserId))) proxies.push(String(r.proxyUserId));
    }
    return proxies;
  } catch { return []; }
}

/* ─── Notifications ────────────────────────────────────────────────── */

async function notifyUsers(db: DbLike, userIds: string[], title: string, message: string, type: string, opts: WorkflowOptions): Promise<void> {
  if (!opts.notifyInApp || !userIds.length) return;
  for (const uidv of [...new Set(userIds)]) {
    try {
      await db.notification.create({ data: { userId: uidv, title, message, type, category: 'approval', isRead: false, isEmailSent: false } });
    } catch { /* non-critical */ }
  }
}

/* ─── Step helpers ─────────────────────────────────────────────────── */

function mapStep(r: Record<string, unknown>): ApprovalStepInfo {
  return {
    levelNo: Number(r.levelNo) || 1,
    approverType: String(r.approverType || ''),
    approverLabel: String(r.approverLabel || ''),
    approverUserIds: Array.isArray(r.approverUserIds) ? (r.approverUserIds as string[]) : [],
    status: (String(r.status || 'waiting') as ApprovalStepInfo['status']),
    decidedAt: r.decidedAt ? new Date(r.decidedAt as Date).toISOString() : null,
    decidedBy: r.decidedBy ? String(r.decidedBy) : null,
    comments: r.comments ? String(r.comments) : null,
    viaProxy: Boolean(r.viaProxy),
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
    createdAt: new Date(r.createdAt as Date).toISOString(),
    updatedAt: new Date(r.updatedAt as Date).toISOString(),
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
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT * FROM "ApprovalRequest" WHERE ${conds.join(' AND ')} ORDER BY "createdAt" DESC LIMIT 1`, ...params,
  );
  if (!rows.length) return null;
  const reqRow = rows[0];
  const stepRows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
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

  // REQ-001 sequence per tenant
  let seq = 1;
  try {
    const maxRow = await db.$queryRawUnsafe<Array<{ m: string | null }>>(
      `SELECT MAX(NULLIF(regexp_replace("requestNo", '\\D', '', 'g'), '')::int) AS m FROM "ApprovalRequest" WHERE "tenantId" = $1`,
      opts.tenantId,
    );
    if (maxRow?.[0]?.m) seq = Number(maxRow[0].m) + 1;
  } catch { /* seq 1 */ }
  const requestNo = `REQ-${String(seq).padStart(3, '0')}`;

  await db.$executeRawUnsafe(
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
    await db.$executeRawUnsafe(
      `INSERT INTO "ApprovalStep" ("id","requestId","levelNo","approverType","approverLabel","approverUserIds","status","createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      `${requestId}_s${levelNo}`, requestId, levelNo, r.tier.approverType, r.label,
      JSON.stringify(r.userIds), skip ? 'skipped' : (levelNo === 1 ? 'pending' : 'waiting'), now,
    );
  }

  // currentLevel = the FIRST pending level; when every level was skipped
  // (empty audience / requester-only chain) the request completes instantly
  // with currentLevel past the last level so status/history read "done".
  const pendingRows = await db.$queryRawUnsafe<Array<{ levelNo: number }>>(
    `SELECT "levelNo" FROM "ApprovalStep" WHERE "requestId" = $1 AND "status" = 'pending' ORDER BY "levelNo" LIMIT 1`,
    requestId,
  );
  const firstPending = pendingRows?.[0]?.levelNo;
  if (firstPending) {
    if (Number(firstPending) !== 1) {
      await db.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "currentLevel"=$2 WHERE "id"=$1`, requestId, Number(firstPending));
    }
    // Notify the first real pending level
    await notifyUsers(db, (resolved[firstPending - 1]?.userIds || []),
      `${opts.label || 'Approval'} request ${requestNo} — your approval is required`,
      `${opts.label || opts.requestType} request ${requestNo} is waiting at level ${firstPending}.`, 'approval', wf.options);
  } else {
    await db.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "status"='approved', "currentLevel"=$2, "updatedAt"=$3 WHERE "id"=$1`, requestId, total, now);
  }

  const created = await loadRequest(db, { id: requestId });
  return created;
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
    // Proxy routing: the actor may be the proxy of an assigned approver.
    const proxies = await activeProxiesFor(db, tenantId, step.approverUserIds, req.requestType);
    if (!proxies.includes(args.approverUserId)) {
      return { ok: false, error: 'You are not the approver for the current level of this request' };
    }
    viaProxy = true;
  }

  const now = new Date();
  await db.$executeRawUnsafe(
    `UPDATE "ApprovalStep" SET "status"=$2, "decidedAt"=$3, "decidedBy"=$4, "comments"=$5, "viaProxy"=$6 WHERE "requestId"=$1 AND "levelNo"=$7`,
    req.id, args.decision, now, args.approverUserId, args.comments || null, viaProxy, step.levelNo,
  );

  if (args.decision === 'rejected') {
    await db.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "status"='rejected', "updatedAt"=$2 WHERE "id"=$1`, req.id, now);
    await notifyUsers(db, req.requesterUserId ? [req.requesterUserId] : [],
      `${args.label || 'Approval'} request ${req.requestNo} rejected`,
      `Request ${req.requestNo} was rejected at level ${step.levelNo}.${args.comments ? ` Comments: ${args.comments}` : ''}`, 'approval', req.options);
    return { ok: true, request: await loadRequest(db, { id: req.id }) };
  }

  // Approved — advance to the next non-skipped level or finish.
  const next = req.steps.find(s => s.levelNo > step.levelNo && s.status === 'waiting');
  if (!next) {
    await db.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "status"='approved', "updatedAt"=$2 WHERE "id"=$1`, req.id, now);
    return { ok: true, request: await loadRequest(db, { id: req.id }) };
  }
  await db.$executeRawUnsafe(`UPDATE "ApprovalStep" SET "status"='pending' WHERE "id"=$1`, `${req.id}_s${next.levelNo}`);
  await db.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "currentLevel"=$2, "updatedAt"=$3 WHERE "id"=$1`, req.id, next.levelNo, now);
  const proxies = await activeProxiesFor(db, tenantId, next.approverUserIds, req.requestType);
  await notifyUsers(db, [...next.approverUserIds, ...proxies],
    `${args.label || 'Approval'} request ${req.requestNo} — level ${next.levelNo} approval required`,
    `Request ${req.requestNo} moved to level ${next.levelNo} (${next.approverLabel}).`, 'approval', req.options);
  return { ok: true, request: await loadRequest(db, { id: req.id }) };
}

/* ─── Inbox / history (BUG_523/527) ────────────────────────────────── */

export async function listPendingForApprover(db: DbLike, tenantId: string, userId: string): Promise<ApprovalRequestInfo[]> {
  await ensureTables(db);
  // Inbox: current-level pending requests where the user is an assigned
  // approver OR the ACTIVE proxy of one (type-scoped proxies honored per
  // request below — a '*' filter here would drop type-scoped proxies).
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT r.*
     FROM "ApprovalRequest" r JOIN "ApprovalStep" s ON s."requestId" = r."id"
     WHERE r."tenantId" = $1 AND r."status" = 'in_progress' AND s."status" = 'pending'
       AND s."levelNo" = r."currentLevel"
       AND s."approverUserIds" @> $2::jsonb
     ORDER BY r."updatedAt" DESC`,
    tenantId, JSON.stringify([userId]),
  );
  const out: ApprovalRequestInfo[] = [];
  for (const r of rows) {
    const stepRows = await db.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT * FROM "ApprovalStep" WHERE "requestId"=$1 ORDER BY "levelNo"`, r.id);
    const info = mapRequest(r, stepRows.map(mapStep));
    const cur = info.steps.find(s => s.levelNo === info.currentLevel);
    if (!cur) continue;
    if (!cur.approverUserIds.includes(userId)) {
      const proxies = await activeProxiesFor(db, tenantId, cur.approverUserIds, info.requestType);
      if (!proxies.includes(userId)) continue;
    }
    out.push(info);
  }
  return out;
}

export async function listRequestHistory(db: DbLike, tenantId: string, filters?: { requestType?: string; status?: string; limit?: number }): Promise<ApprovalRequestInfo[]> {
  await ensureTables(db);
  const conds = ['"tenantId" = $1'];
  const params: unknown[] = [tenantId];
  if (filters?.requestType) { params.push(filters.requestType); conds.push(`"requestType" = $${params.length}`); }
  if (filters?.status) { params.push(filters.status); conds.push(`"status" = $${params.length}`); }
  const rows = await db.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT * FROM "ApprovalRequest" WHERE ${conds.join(' AND ')} ORDER BY "updatedAt" DESC LIMIT ${Number(filters?.limit) || 100}`,
    ...params,
  );
  const out: ApprovalRequestInfo[] = [];
  for (const r of rows) {
    const stepRows = await db.$queryRawUnsafe<Record<string, unknown>[]>(`SELECT * FROM "ApprovalStep" WHERE "requestId"=$1 ORDER BY "levelNo"`, r.id);
    out.push(mapRequest(r, stepRows.map(mapStep)));
  }
  return out;
}
