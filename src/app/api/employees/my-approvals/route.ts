/* eslint-disable @typescript-eslint/no-explicit-any -- lifecycle tables are raw-SQL models without Prisma types (mirrors the sibling GET routes) */
/**
 * GET /api/employees/my-approvals — consolidated, assignment-scoped approval inbox.
 *
 * Driven by the approval workflows configured at /employees/approval-config
 * (EmployeeWorkflowConfig). A user sees the page and its request types ONLY
 * when they are an approver in at least one active workflow (role-based tier,
 * specific_user / specific_employee tier) or hold an override role
 * (super_admin / tenant_admin / ceo). Non-assigned users get
 * `{ allowed: false }` — the page renders an access-restricted state.
 *
 * Records are scoped per type:
 *   • Profile Update — approval steps assigned to me (pending) / decided by me
 *   • Probation / Transfer / Termination / Resignation — pending records of
 *     the types I am assigned to (+ my direct reports when the chain has a
 *     reporting_manager tier) and the records I decided (Completed tab)
 *   • Engine requests — requests waiting at their CURRENT level for me
 *     (sequential approval engine, BUG_523) or moved to me as proxy (BUG_524)
 *
 * BUG_523 — sequential visibility: a pending lifecycle record is "assigned to
 * me" ONLY when the record's CURRENT tier resolves to me (or I am an override
 * admin acting outside the chain). A later-level approver sees the record in
 * "Upcoming" until the earlier levels approve; a record I already decided
 * leaves my queues until it completes. Transfers driven by the approval engine
 * are shown once (engine row), never duplicated by the legacy queue.
 *
 * Every type the caller receives in `types` is exactly the set they may act on.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { assertEssActivated } from '@/lib/ess-gate';
import { getAuthInfo } from '@/lib/companyScope';
import { APPROVAL_WORKFLOW_TYPES, loadActiveWorkflowTiers, loadUserApprovalScopes, explicitTierMembership, laterExplicitTierIndex, mayDecideEngineStep, employeeIdOfUser } from '@/lib/approvalScopes';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
import { isUpdateStepAssignedToMe, updateStepApproverTypesForRole } from '@/lib/employee-update-request';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
// HRMS_BUG_285 — Exit Survey summary (answers, detailed reason, attachment) for resignation rows
import { exitSurveySummary } from '@/lib/exit-survey';
// BUG_523 — the sequential approval engine feeds the reviewer inbox too.
import {
  listPendingForApprover, openRequestsByRef, getRequestByNo, decideApprovalStep, refRequestNos, activeProxiesFor,
  APPROVAL_REQUEST_LABELS, type ApprovalRequestInfo,
} from '@/lib/approvalEngine';
// feat(promotion rating) — the promotion's 1–5 rating (details JSON) joins the subject line.
import { parsePromotionDetails } from '@/lib/promotion-effects';
import { ratingSummary, normalizeRatings, type RatingsResult } from '@/lib/promotion-rating';
// HRMS_BUG_268 — "On behalf of others": leave requests the user decides as a proxy
import { listOnBehalfLeaveRequests, type OnBehalfLeaveRequest } from '@/lib/proxy-delegations';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// BUG_407 — SQL three-valued logic: a plain `NOT LIKE` drops every row whose
// reason is NULL, so requests raised without a reason never reached this
// inbox. NULL reasons stay visible (same rule as GET /api/employees/update-requests).
const NOT_ADMIN_EDIT = { OR: [{ reason: null }, { reason: { not: { startsWith: 'Admin edit via' } } }] };

type HistoryEntry = { action?: string; userId?: string; actorId?: string; by?: string };

/* BUG_513 — raw-SQL JSONB cells may arrive as strings (driver variance):
   normalise to an array before any history read. */
function jsonbArray(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** Workflow tier snapshot cells (approvalTiers) → tiers. */
function parseTiers(v: unknown): WorkflowTier[] {
  let val: unknown = v;
  if (typeof val === 'string') { try { val = JSON.parse(val); } catch { val = null; } }
  if (Array.isArray(val)) return (val as WorkflowTier[]).filter((t) => t && t.approverType);
  return [];
}

function decidedByMe(history: unknown, me: string): boolean {
  return jsonbArray(history).some((h) => {
    const e = h as HistoryEntry;
    const acted = ['approved', 'approve', 'rejected', 'reject'].includes(String(e?.action || ''));
    return acted && (e?.userId === me || e?.actorId === me || e?.by === me);
  });
}

/** 0-based index of the tier a lifecycle record is currently waiting on. */
function currentTierOf(history: unknown): number {
  return jsonbArray(history).filter((h) => ['approved', 'approve'].includes(String((h as HistoryEntry)?.action || ''))).length;
}

/* ─── BUG_523 — engine-driven requests: human-readable subjects ────── */

const ENGINE_TYPE_LABELS = APPROVAL_REQUEST_LABELS;

const UPDATE_REQUEST_REF_TABLES = ['employeeupdaterequest', 'employee_update_request', 'update_request', 'update-request', 'employeeupdaterequests'];

/** Resolve subject labels from the business rows — never raw ids or JSON. */
async function enrichEngineRequests(db: any, requests: ApprovalRequestInfo[]): Promise<void> {
  const userIds = new Set<string>();
  for (const q of requests) {
    if (q.requesterUserId) userIds.add(q.requesterUserId);
    for (const s of q.steps || []) if (s.decidedBy) userIds.add(s.decidedBy);
  }
  const byId = new Map<string, string>();
  // HRMS_BUG_299 — promotion parameter ratings per request id (filled while resolving subjects)
  const promotionRatings = new Map<string, RatingsResult>();
  if (userIds.size) {
    try {
      const users = await db.user.findMany({ where: { id: { in: [...userIds].slice(0, 200) } }, select: { id: true, name: true, email: true } });
      for (const u of users) byId.set(u.id, u.name || u.email || u.id);
    } catch { /* names stay unresolved */ }
  }
  for (const q of requests) {
    let subject: string | null = null;
    let subjectSub: string | null = null;
    try {
      const refTable = String(q.refTable || '').toLowerCase();
      const refId = String(q.refId || '');
      if (refTable === 'transfer' && refId) {
        const rows = (await db.$queryRawUnsafe(
          `SELECT e."firstName", e."lastName", e."employeeId", fd."name" AS "fromDept", td."name" AS "toDept"
             FROM "Transfer" r
             LEFT JOIN "Employee" e ON e."id" = r."employeeId"
             LEFT JOIN "Department" fd ON fd."id" = r."fromDepartmentId"
             LEFT JOIN "Department" td ON td."id" = r."toDepartmentId"
            WHERE r."id" = $1 LIMIT 1`, refId,
        )) as Array<Record<string, unknown>>;
        if (rows.length) {
          const r = rows[0] as Record<string, string | null>;
          const name = `${r.firstName || ''} ${r.lastName || ''}`.trim();
          if (name) subject = r.employeeId ? `${name} (${r.employeeId})` : name;
          subjectSub = [r.fromDept, r.toDept].filter(Boolean).join(' to ') || null;
        }
      } else if (refTable === 'promotion' && refId) {
        // HRMS_BUG_575 — Promotion chains: the employee + the move, never a bare id.
        const rows = (await db.$queryRawUnsafe(
          `SELECT e."firstName", e."lastName", e."employeeId", r."fromDesignation", r."toDesignation", r."requestNo", r."details"
             FROM "Promotion" r
             LEFT JOIN "Employee" e ON e."id" = r."employeeId"
            WHERE r."id" = $1 LIMIT 1`, refId,
        ).catch(() => [])) as Array<Record<string, unknown>>;
        const r = rows?.[0];
        if (r) {
          const name = `${r.firstName || ''} ${r.lastName || ''}`.trim();
          if (name) subject = r.employeeId ? `${name} (${r.employeeId})` : name;
          const move = [r.fromDesignation, r.toDesignation].filter(Boolean).join(' → ');
          // feat(promotion rating) — "· Rating: Excellent (4/5)" from the details JSON.
          const promoDetails = parsePromotionDetails(r.details);
          const ratingTxt = ratingSummary(promoDetails.rating);
          // HRMS_BUG_299 — parameter ratings (Behaviour, Attitude, …) + average / overall for the detail panel
          const ratings = normalizeRatings(promoDetails.ratings);
          promotionRatings.set(q.id, ratings);
          subjectSub = [move, r.requestNo ? `Ref. ${r.requestNo}` : null, ratingTxt ? `Rating: ${ratingTxt}` : null].filter(Boolean).join(' · ') || null;
        }
      } else if (UPDATE_REQUEST_REF_TABLES.includes(refTable) && refId) {
        const row = await db.employeeUpdateRequest?.findUnique({
          where: { id: refId },
          select: { employee: { select: { firstName: true, lastName: true, employeeId: true } }, fieldLabel: true },
        });
        if (row?.employee) {
          const name = `${row.employee.firstName || ''} ${row.employee.lastName || ''}`.trim();
          if (name) subject = row.employee.employeeId ? `${name} (${row.employee.employeeId})` : name;
          subjectSub = row.fieldLabel || null;
        }
      }
    } catch { /* fall through to meta.label */ }
    if (!subject) {
      const metaLabel = q.meta && typeof q.meta === 'object' && (q.meta as Record<string, unknown>).label
        ? String((q.meta as Record<string, unknown>).label) : null;
      subject = metaLabel || ENGINE_TYPE_LABELS[q.requestType] || q.requestType;
    }
    (q as any).subject = subject;
    (q as any).subjectSub = subjectSub;
    // HRMS_BUG_299 — the promotion's parameter ratings travel with the queue item (null for other types)
    (q as any).ratings = promotionRatings.get(q.id) ?? null;
    (q as any).typeLabel = ENGINE_TYPE_LABELS[q.requestType] || q.requestType;
    (q as any).requesterName = q.requesterUserId ? (byId.get(q.requesterUserId) || null) : null;
    for (const s of q.steps || []) {
      (s as any).decidedByName = s.decidedBy ? (byId.get(s.decidedBy) || null) : null;
    }
  }
}

/* ─── BUG_523 — level-aware bucketing of the legacy lifecycle queues ────
   Only the CURRENT tier decides whose queue a pending record belongs to. */

type Bucket = 'mine' | 'upcoming' | 'acted' | 'hide';

function bucketFor(opts: {
  audienceNow: string[]; laterAudiences: string[][]; acted: boolean; override: boolean; alreadyShown: boolean; me: string;
  /** HRMS_BUG_595 — explicit (not widened-audience) membership of the current tier / of a later tier */
  explicitNow?: boolean; laterExplicit?: boolean;
}): Bucket {
  if (opts.alreadyShown) return 'hide'; // engine inbox already lists this request
  // HRMS_BUG_595 — a later-level approver waits for their level EVEN when the current
  // hr_admin tier's widened audience (or the override role) would include them;
  // only an explicit member of the current tier acts now.
  if (opts.laterExplicit && !opts.explicitNow) return 'upcoming';
  if (opts.audienceNow.includes(opts.me)) return 'mine';
  if (!opts.override) return opts.acted ? 'acted' : 'upcoming';
  // Override admins: a later-level approver waits for their level; pure
  // admins (not in the chain at all) keep the override view of every queue.
  if (opts.laterAudiences.some((a) => a.includes(opts.me))) return 'upcoming';
  return 'mine';
}

// HRMS_BUG_566 — the tier / approver resolution caches are keyed by TENANT as
// well: the module-level maps outlived the request, so with per-tenant
// databases a tier resolved for tenant A was served to tenant B (wrong chain,
// wrong approver audience). Entries also expire (60 s), so a workflow HR just
// re-saved in Approval Config reaches the inbox within a minute.
const CACHE_TTL_MS = 60_000;
const resolveCache = new Map<string, { at: number; p: Promise<string[]> }>();
async function tierAudience(db: any, tenantKey: string, tier: WorkflowTier | undefined, employeeId: string | null): Promise<string[]> {
  if (!tier || !tier.approverType) return [];
  const perEmployee = tier.approverType === 'reporting_manager';
  const key = `${tenantKey}|${tier.approverType}|${tier.approverUserId || ''}|${tier.employeeId || ''}|${perEmployee ? employeeId || '' : ''}`;
  const hit = resolveCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.p;
  const p = resolveTierApprovers(db as Record<string, any>, {
    approverType: tier.approverType as WorkflowTier['approverType'],
    approverUserId: tier.approverUserId,
    approverName: tier.approverName,
    employeeId: tier.employeeId,
  }, perEmployee ? employeeId || '' : '').then((r) => r.userIds).catch(() => [] as string[]);
  resolveCache.set(key, { at: Date.now(), p });
  // Bounded: evict the oldest entries once the cache grows past one inbox load
  if (resolveCache.size > 400) resolveCache.delete(resolveCache.keys().next().value as string);
  return p;
}

const activeTiersCache = new Map<string, { at: number; p: Promise<WorkflowTier[]> }>();
async function activeTiers(db: any, tenantId: string | null, type: string): Promise<WorkflowTier[]> {
  const key = `${tenantId || ''}|${type}`;
  const hit = activeTiersCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.p;
  const p = loadActiveWorkflowTiers(db as unknown as Parameters<typeof loadActiveWorkflowTiers>[0], tenantId, type).then((t) => t || []).catch(() => [] as WorkflowTier[]);
  activeTiersCache.set(key, { at: Date.now(), p });
  if (activeTiersCache.size > 400) activeTiersCache.delete(activeTiersCache.keys().next().value as string);
  return p;
}

/** Human-readable chain for the Approval chain panel (current level marked).
 *  HRMS_BUG_566 — every level carries its own status (waiting / pending /
 *  approved / rejected) plus the recorded decision date and approver comment
 *  when the level was decided. */
function buildChain(tiers: WorkflowTier[], idx0: number, decided: string[] = [], history: unknown[] = [], actorNames: Map<string, string> = new Map()): Array<{ tier: number; approverName: string; status: string; actedAt: string | null; actedBy: string | null; comment: string | null }> {
  const entries = history.map((h) => (h && typeof h === 'object' ? h as Record<string, unknown> : {}));
  // Decisions in recorded order; a final approval carries no tier index.
  const decisions = entries.filter((h) => ['approved', 'approve', 'rejected', 'reject'].includes(String(h?.action || '')));
  let cursor = 0;
  return tiers.map((t, i) => {
    let hit: Record<string, unknown> | undefined;
    const cand = decisions[cursor];
    const isLast = i === tiers.length - 1;
    // HRMS_BUG_282 — entries carry the acting tier (1-based) since the fix;
    // legacy entries without one keep their recorded order (cursor), so an
    // approve-then-reject chain pairs each level with ITS OWN decision.
    const candTier = cand?.tier == null || cand?.tier === '' ? null : Number(cand.tier);
    if (cand && (candTier === i || candTier === i + 1 || (candTier == null && (cursor === i || isLast)))) {
      hit = cand;
      cursor++;
    }
    const actorId = hit?.actorId ? String(hit.actorId) : (hit?.userId ? String(hit.userId) : '');
    const actedBy = hit?.actorName ? String(hit.actorName) : (actorId ? (actorNames.get(actorId) || null) : null);
    return {
      tier: i + 1,
      approverName: t.approverName || t.employeeName || t.approverType,
      status: decided[i] || (i < idx0 ? 'approved' : i === idx0 ? 'pending' : 'waiting'),
      actedAt: hit?.at ? String(hit.at) : (hit?.decisionDate ? String(hit.decisionDate) : null),
      actedBy,
      comment: hit?.comments ? String(hit.comments) : (hit?.reason ? String(hit.reason) : null),
    };
  });
}

/** HRMS_BUG_282 — display names for the actors referenced by approval-history entries. */
async function actorNamesFor(db: { user?: { findMany: (args: { where: { id: { in: string[] } }; select: { id: true; name: true; email: true } }) => Promise<Array<{ id: string; name: string | null; email: string | null }>> } }, rows: Array<{ approvalHistory?: unknown }>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const ids = new Set<string>();
  for (const r of rows) {
    for (const h of jsonbArray(r.approvalHistory)) {
      const id = (h as { actorId?: unknown; userId?: unknown })?.actorId || (h as { userId?: unknown })?.userId;
      if (id && !(h as { actorName?: unknown })?.actorName) ids.add(String(id));
    }
  }
  if (ids.size) {
    try {
      const users = await db.user!.findMany({ where: { id: { in: [...ids].slice(0, 200) } }, select: { id: true, name: true, email: true } });
      for (const u of users) names.set(u.id, u.name || u.email || u.id);
    } catch { /* names stay unresolved — the chain then shows date + remarks only */ }
  }
  return names;
}

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot use this self-service module (403 NOT_ACTIVATED).
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], auth.userId, auth.role);
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status, headers: corsHeaders() });

    const scopes = await loadUserApprovalScopes(
      db as unknown as Parameters<typeof loadUserApprovalScopes>[0], {
      userId: auth.userId,
      role: auth.role,
      tenantId: auth.tenantId,
    });

    const types = scopes.override
      ? APPROVAL_WORKFLOW_TYPES
      : APPROVAL_WORKFLOW_TYPES.filter((t) => scopes.staticTypes.includes(t.type) || scopes.managerTypes.includes(t.type));

    // ─── HRMS_BUG_268 — proxy work ("On behalf of others") ───────────────
    // Leave requests the user decides as a proxy, plus engine levels moved to
    // them as proxy. A user with proxy work sees the page even when they are
    // not an approver in any employee workflow.
    const me = auth.userId;
    const tenantId = auth.tenantId || '';
    const onBehalfLeave: OnBehalfLeaveRequest[] = await listOnBehalfLeaveRequests(db as any, tenantId, me).catch(() => [] as OnBehalfLeaveRequest[]);
    let onBehalfEngine: ApprovalRequestInfo[] = [];
    try {
      onBehalfEngine = (await listPendingForApprover(db as any, tenantId, me)).filter((q) => {
        const cur = q.steps.find((s) => s.levelNo === q.currentLevel);
        return !!cur && !cur.approverUserIds.includes(me) && cur.proxyUserIds.includes(me);
      });
      await enrichEngineRequests(db, onBehalfEngine);
      for (const q of onBehalfEngine) (q as any).viaProxyInbox = true;
    } catch { /* engine inbox unavailable — leave rows still count */ }

    if (!scopes.isApprover) {
      if (!onBehalfLeave.length && !onBehalfEngine.length) {
        return NextResponse.json({ allowed: false, override: false, types: [] }, { headers: corsHeaders() });
      }
      // Proxy-only access: no workflow assignment, but requests waiting on them as proxy
      return NextResponse.json({
        allowed: true, override: false, proxyOnly: true, types: [],
        scopes: { staticTypes: [], managerTypes: [], employeeId: scopes.employeeId },
        engineRequests: onBehalfEngine,
        onBehalf: { leave: onBehalfLeave },
      }, { headers: corsHeaders() });
    }

    const myEmpId = scopes.employeeId;
    const isStatic = (t: string) => scopes.staticTypes.includes(t);
    const isManager = (t: string) => scopes.managerTypes.includes(t);
    const PENDING_STATUSES = ['pending', 'pending_approval'];

    const payload: Record<string, unknown> = {
      allowed: true,
      override: scopes.override,
      scopes: { staticTypes: scopes.staticTypes, managerTypes: scopes.managerTypes, employeeId: myEmpId },
      types: types.map(({ type, label, apiType }) => ({ type, label, apiType })),
    };

    // ─── Sequential approval engine (BUG_523/524) ───────────────────────
    // Requests waiting at their CURRENT level for this user (direct approver
    // or proxy the level was moved to) are merged into `engineRequests`; the
    // page decides them through POST /api/employees/approval-requests. The
    // open transfer requests are reused below so the legacy transfer queue
    // buckets by the engine's current level and never duplicates a row.
    let enginePending: ApprovalRequestInfo[] = [];
    const openTransfers = new Map<string, ApprovalRequestInfo>();
    try {
      enginePending = await listPendingForApprover(db as any, tenantId, me);
      for (const q of (await openRequestsByRef(db as any, tenantId, 'transfer')).values()) openTransfers.set(q.refId, q);
    } catch (e) {
      console.error('my-approvals engine inbox error:', e);
    }
    const engineShownRefIds = new Set(enginePending.map((q) => `${q.refTable}:${q.refId}`));
    await enrichEngineRequests(db, enginePending);
    for (const q of enginePending) {
      // BUG_524 — flag inbox rows I only receive as the (escalated) proxy of the current level
      const cur = q.steps.find((s) => s.levelNo === q.currentLevel);
      (q as any).viaProxyInbox = !!cur && !cur.approverUserIds.includes(me) && cur.proxyUserIds.includes(me);
    }
    /* HRMS_BUG_595 — the engine resolves every step audience with
       resolveTierApprovers(), which WIDENS an hr_admin level to the tenant_admin /
       ceo accounts as well. An approver explicitly assigned to a LATER level is
       therefore listed in the current step's audience: they stay out of the inbox
       until the chain reaches their level; the request is returned as upcoming
       (with the level number) instead. */
    const engineInbox: ApprovalRequestInfo[] = [];
    const engineUpcoming: ApprovalRequestInfo[] = [];
    const meAuth = { userId: me, role: auth.role, employeeId: myEmpId };
    for (const q of enginePending) {
      const cur = q.steps.find((s) => s.levelNo === q.currentLevel);
      let laterLevel: number | null = null;
      if (cur && !(q as any).viaProxyInbox) {
        const decision = await mayDecideEngineStep(db, meAuth, q);
        if (!decision.allowed) laterLevel = decision.laterLevel;
      }
      (q as any)._bucket = laterLevel ? 'upcoming' : 'mine';
      if (laterLevel) { (q as any)._laterLevel = laterLevel; engineUpcoming.push(q); } else engineInbox.push(q);
    }
    payload.engineRequests = engineInbox;
    payload.engineUpcoming = engineUpcoming;

    // ─── Profile Update requests (approval steps bound at creation) ─────────
    try {
      let requests: any[] = [];
      // BUG_443/444 — the requester can never act on their own request (PATCH
      // answers 403 "You cannot approve or reject your own request"), so it is
      // never listed as an approval waiting for them — they manage it (Withdraw)
      // from their own request list instead.
      const NOT_OWN = { OR: [{ requestedById: null }, { requestedById: { not: me } }] };
      if (scopes.override) {
        requests = await db.employeeUpdateRequest.findMany({
          where: { ...NOT_ADMIN_EDIT, ...NOT_OWN },
          include: {
            employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true, department: { select: { name: true } } } },
            approvalSteps: { orderBy: { tier: 'asc' } },
          },
          orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
          take: 150,
        });
      } else {
        // QA cycle B — my steps, plus pending steps of role-based tiers whose audience includes my role
        const myTierTypes = updateStepApproverTypesForRole(String((auth as { role?: string } | null)?.role || ''));
        const mySteps = await (db as any).employeeUpdateApprovalStep?.findMany({
          where: { OR: [{ approverUserId: me }, ...(myTierTypes.length ? [{ approverType: { in: myTierTypes } }] : [])] },
          select: { updateRequestId: true, status: true, approverUserId: true, approverType: true, tier: true },
          take: 400,
        }) || [];
        const pendingIds = [...new Set<string>(mySteps.filter((s: { status: string }) => s.status === 'pending').map((s: { updateRequestId: string }) => s.updateRequestId))];
        const decidedIds = [...new Set<string>(mySteps.filter((s: { status: string; approverUserId?: string | null }) => s.status !== 'pending' && s.approverUserId === me).map((s: { updateRequestId: string }) => s.updateRequestId))];
        const include = {
          employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true, department: { select: { name: true } } } },
          approvalSteps: { orderBy: { tier: 'asc' } as const },
        };
        const [pendingRows, decidedRows] = await Promise.all([
          pendingIds.length ? db.employeeUpdateRequest.findMany({ where: { id: { in: pendingIds }, status: 'pending', ...NOT_ADMIN_EDIT, ...NOT_OWN }, include, orderBy: { createdAt: 'desc' }, take: 100 }) : Promise.resolve([]),
          decidedIds.length ? db.employeeUpdateRequest.findMany({ where: { id: { in: decidedIds }, status: { not: 'pending' }, ...NOT_ADMIN_EDIT }, include, orderBy: { createdAt: 'desc' }, take: 50 }) : Promise.resolve([]),
        ]);
        requests = [...(pendingRows as any[]), ...(decidedRows as any[])]
          .filter((r) => {
            if (r.status !== 'pending') return true; // decided — keep for Completed tab
            // Only the CURRENT turn is assigned to me: the lowest pending tier
            // must be one of my steps (later tiers were pre-created as pending).
            const pend = (r.approvalSteps || [])
              .filter((s: { status: string }) => s.status === 'pending')
              .sort((a: { tier: number }, b: { tier: number }) => a.tier - b.tier);
            // QA cycle B — the stored approver or any member of the tier's role audience
            return isUpdateStepAssignedToMe(pend[0], { userId: me, role: auth.role });
          });
      }
      // BUG_527 — readable REQ-nnn reference for every profile-update request.
      payload.updateRequests = await withRequestNos(requests, 'update_request');
    } catch {
      payload.updateRequests = [];
    }

    // ─── Lifecycle queues (raw-SQL tables, same shapes as the GET routes) ───
    const empJoin = `LEFT JOIN "Employee" e ON e."id" = r."employeeId"`;
    const nameCols = `e."firstName" AS "empFirstName", e."lastName" AS "empLastName", e."employeeId" AS "empCode", e."reportingManagerId" AS "empManagerId"`;

    /** queue condition: pending rows where I am an assigned approver */
    function queueCondition(type: string, pendingStatuses: string, empAlias = 'e'): string {
      if (scopes.override) return `r."status" IN (${pendingStatuses})`;
      const parts: string[] = [];
      if (isStatic(type)) parts.push(`r."status" IN (${pendingStatuses})`);
      if (isManager(type) && myEmpId) parts.push(`(r."status" IN (${pendingStatuses}) AND ${empAlias}."reportingManagerId" = '${myEmpId}')`);
      return parts.length ? `(${parts.join(' OR ')})` : `1=0`;
    }

    /** completed condition: decided rows I acted on (override sees all) */
    function completedCondition(doneStatuses: string, historyCol = 'r."approvalHistory"'): string {
      if (scopes.override) return `r."status" IN (${doneStatuses})`;
      return `(r."status" IN (${doneStatuses}) AND ${historyCol}::text LIKE '%${me}%')`;
    }

    /** HRMS_BUG_595 — current-level bucket for a pending lifecycle record (override / later-level rule). */
    const lifecycleBucket = async (r: any, tiers: WorkflowTier[], tierIdx: number, acted: boolean): Promise<{ bucket: Bucket; laterLevel: number | null }> => {
      const audienceNow = await tierAudience(db, tenantId, tiers[tierIdx], r.employeeId);
      const later = await Promise.all(tiers.slice(tierIdx + 1).map((t) => tierAudience(db, tenantId, t, r.employeeId)));
      const meAuth = { userId: me, role: auth.role, employeeId: myEmpId };
      const laterIdx = await laterExplicitTierIndex(db as unknown as Parameters<typeof laterExplicitTierIndex>[0], meAuth, tiers, r.employeeId, tierIdx);
      const explicitNow = await explicitTierMembership(db as unknown as Parameters<typeof explicitTierMembership>[0], meAuth, tiers[tierIdx], r.employeeId);
      const bucket = bucketFor({ audienceNow, laterAudiences: later, acted, override: scopes.override, alreadyShown: false, me, explicitNow, laterExplicit: laterIdx >= 0 });
      return { bucket, laterLevel: laterIdx >= 0 ? laterIdx + 1 : null };
    };

    /** Attach the readable REQ-nnn number (BUG_527) to legacy rows. */
    async function withRequestNos<T extends { id: string; requestNo?: string | null }>(rows: T[], refTable: string): Promise<T[]> {
      const missing = rows.filter((r) => !r.requestNo).map((r) => String(r.id));
      const nos = await refRequestNos(db as any, tenantId, refTable, missing);
      return rows.map((r) => ({ ...r, requestNo: r.requestNo || nos.get(String(r.id)) || null }));
    }

    /* HRMS_BUG_565 — termination / resignation rows always show THEIR OWN
       readable number (TERM-nnn / RES-nnn, unique per tenant) in My Approvals
       and Approval History. Rows without one get it drawn and persisted here;
       the shared REQ-nnn engine fallback is used only when the type-specific
       numbering is unavailable, so one record never shows two references. */
    async function withTypeRequestNos<T extends { id: string; requestNo?: string | null }>(rows: T[], type: 'termination' | 'resignation', table: 'Termination' | 'Resignation'): Promise<T[]> {
      const { ensureRowRequestNo } = await import('@/lib/request-numbering');
      const out: T[] = [];
      for (const r of rows) {
        const no = await ensureRowRequestNo(db as any, tenantId || null, type, table, String(r.id), r.requestNo);
        out.push({ ...r, requestNo: no || null });
      }
      const missing = out.filter((r) => !r.requestNo).map((r) => String(r.id));
      if (missing.length) {
        const nos = await refRequestNos(db as any, tenantId, type, missing);
        for (const r of out) if (!r.requestNo) r.requestNo = nos.get(String(r.id)) || null;
      }
      return out;
    }

    // Termination
    payload.terminations = await (async () => {
      if (!isStatic('termination') && !isManager('termination') && !scopes.override) return [];
      try {
        const sql = `SELECT r.*, ${nameCols}, d."name" AS "deptName", des."title" AS "desgTitle", su."name" AS "submittedByName"
          FROM "Termination" r ${empJoin}
          LEFT JOIN "Department" d ON d."id" = e."departmentId"
          LEFT JOIN "Designation" des ON des."id" = e."designationId"
          LEFT JOIN "User" su ON su."id" = r."submittedById"
          WHERE ${queueCondition('termination', `'pending'`)}
             /* termination revoke flow — a revoked row leaves the pending queue (status is no longer
                'pending') but stays visible in the Completed tab for approvers who acted on it */
             OR ${completedCondition(`'approved','rejected','completed','processing','revoked'`)}
          ORDER BY r."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        const out: any[] = [];
        for (const r of rows) {
          const pending = r.status === 'pending';
          if (!scopes.override && !pending && !decidedByMe(r.approvalHistory, me)) continue;
          const idx0 = currentTierOf(r.approvalHistory);
          /* BUG_311 — a PENDING request follows the CURRENT configured chain
             (the decide gate resolves against it), so the panel shows every
             level of the live workflow instead of a stale 1-tier snapshot. */
          const snapshotTiers = parseTiers(r.approvalTiers);
          let tiers = snapshotTiers;
          if (pending) {
            const cfgTiers = await activeTiers(db, auth.tenantId, 'termination');
            tiers = cfgTiers.length >= snapshotTiers.length ? cfgTiers : snapshotTiers;
          }
          const tierIdx = tiers.length ? Math.min(idx0, tiers.length - 1) : 0;
          let bucket: Bucket = 'mine';
          let laterLevel: number | null = null;
          if (pending && tiers.length) {
            // HRMS_BUG_595 — only the CURRENT level's approver gets the record; an
            // approver who already decided sees it as acted (awaiting the next level).
            ({ bucket, laterLevel } = await lifecycleBucket(r, tiers, tierIdx, decidedByMe(r.approvalHistory, me)));
          }
          if (bucket === 'hide') continue;
          /* BUG_311 — per-level chain status: recorded approvals + the rejection
             level (waiting / pending / approved / rejected), not just the count */
          const histEntries = jsonbArray(r.approvalHistory) as HistoryEntry[];
          const decidedStatuses: string[] = tiers.map((_, i) => {
            const hit = histEntries.find((h) => ['approved', 'approve'].includes(String(h?.action || '')) && (Number((h as Record<string, unknown>)?.tier) === i || Number((h as Record<string, unknown>)?.tier) === i + 1));
            return hit ? 'approved' : '';
          });
          if (String(r.status) === 'rejected' && tiers.length) decidedStatuses[Math.min(idx0, tiers.length - 1)] = 'rejected';
          out.push({
            ...r,
            employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
            employeeCode: r.empCode || '—',
            // BUG_311 — department / designation / raised-by name for the detail panel
            department: r.deptName || '—',
            designation: r.desgTitle || '—',
            submittedBy: r.submittedByName || null,
            currentTierIndex: tierIdx,
            chain: tiers.length ? buildChain(tiers, tierIdx, decidedStatuses, histEntries) : undefined,
            // BUG_310 — the row's own TERM-nnn wins over the shared REQ-nnn ref
            requestNo: r.requestNo || null,
            _bucket: bucket,
            _laterLevel: laterLevel,
          });
        }
        return await withTypeRequestNos(out, 'termination', 'Termination');
      } catch { return []; }
    })();

    // Resignation
    payload.resignations = await (async () => {
      if (!isStatic('resignation') && !isManager('resignation') && !scopes.override) return [];
      try {
        const sql = `SELECT r.*, ${nameCols}, d."name" AS "deptName", des."title" AS "desgTitle", su."name" AS "submittedByName"
          FROM "Resignation" r ${empJoin}
          LEFT JOIN "Department" d ON d."id" = e."departmentId"
          LEFT JOIN "Designation" des ON des."id" = e."designationId"
          LEFT JOIN "User" su ON su."id" = r."submittedById"
          WHERE ${queueCondition('resignation', `'pending','pending_approval'`)}
             OR ${completedCondition(`'approved','rejected','cancelled'`)}
          ORDER BY r."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        const out: any[] = [];
        // HRMS_BUG_282 — names for legacy history entries that predate actorName
        const resActorNames = await actorNamesFor(db as unknown as Parameters<typeof actorNamesFor>[0], rows);
        for (const r of rows) {
          const pending = PENDING_STATUSES.includes(String(r.status));
          if (!scopes.override && !pending && !decidedByMe(r.approvalHistory, me)) continue;
          const idx0 = currentTierOf(r.approvalHistory);
          /* BUG_311 — pending resignations follow the live configured chain too */
          const resSnapshot = parseTiers(r.approvalTiers);
          let tiers = resSnapshot;
          if (pending) {
            const cfgTiers = await activeTiers(db, auth.tenantId, 'resignation');
            tiers = cfgTiers.length >= resSnapshot.length ? cfgTiers : resSnapshot;
          }
          const tierIdx = tiers.length ? Math.min(idx0, tiers.length - 1) : 0;
          let bucket: Bucket = 'mine';
          let laterLevel: number | null = null;
          if (pending && tiers.length) {
            // HRMS_BUG_595 — only the CURRENT level's approver gets the record; an
            // approver who already decided sees it as acted (awaiting the next level).
            ({ bucket, laterLevel } = await lifecycleBucket(r, tiers, tierIdx, decidedByMe(r.approvalHistory, me)));
          }
          if (bucket === 'hide') continue;
          /* BUG_311 — per-level chain status (waiting / pending / approved / rejected);
             resignation history entries use action 'approve' / 'reject' with actorId */
          const resHist = jsonbArray(r.approvalHistory) as HistoryEntry[];
          const resDecided: string[] = tiers.map((_, i) => {
            const hit = resHist.find((h) => ['approved', 'approve'].includes(String(h?.action || '')) && (Number((h as Record<string, unknown>)?.tier) === i || Number((h as Record<string, unknown>)?.tier) === i + 1));
            return hit ? 'approved' : '';
          });
          if (String(r.status) === 'rejected' && tiers.length) resDecided[Math.min(idx0, tiers.length - 1)] = 'rejected';
          out.push({
            ...r,
            employeeName: r.employeeName || `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
            employeeCode: r.employeeCode || r.empCode || '—',
            // BUG_311 — department / designation / raised-by name for the detail panel
            department: r.deptName || r.department || '—',
            designation: r.desgTitle || r.designation || '—',
            submittedBy: r.submittedByName || null,
            currentTierIndex: tierIdx,
            chain: tiers.length ? buildChain(tiers, tierIdx, resDecided, resHist, resActorNames) : undefined,
            // BUG_310 — the row's own RES-nnn wins over the shared REQ-nnn ref
            requestNo: r.requestNo || null,
            // HRMS_BUG_285 — Exit Survey for the approver: every question's answer,
            // the detailed reason and the attachment (page renders the section)
            exitSurvey: exitSurveySummary(r.surveyAnswers, r.detailedReason, r.attachmentName),
            _bucket: bucket,
            _laterLevel: laterLevel,
          });
        }
        return await withTypeRequestNos(out, 'resignation', 'Resignation');
      } catch { return []; }
    })();

    // Transfer
    payload.transfers = await (async () => {
      if (!isStatic('transfer') && !isManager('transfer') && !scopes.override) return [];
      try {
        const sql = `SELECT r.*, ${nameCols},
            fd."name" AS "fromDepartmentName", td."name" AS "toDepartmentName",
            fdes."title" AS "fromDesignationTitle", tdes."title" AS "toDesignationTitle"
          FROM "Transfer" r
          ${empJoin}
          LEFT JOIN "Department" fd ON fd."id" = r."fromDepartmentId"
          LEFT JOIN "Department" td ON td."id" = r."toDepartmentId"
          LEFT JOIN "Designation" fdes ON fdes."id" = r."fromDesignationId"
          LEFT JOIN "Designation" tdes ON tdes."id" = r."toDesignationId"
          WHERE ${queueCondition('transfer', `'pending'`)}
             OR ${completedCondition(`'approved','rejected','completed'`)}
          ORDER BY r."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        const out: any[] = [];
        for (const r of rows) {
          const pending = r.status === 'pending';
          if (!scopes.override && !pending && !decidedByMe(r.approvalHistory, me)) continue;
          const engine = pending ? openTransfers.get(String(r.id)) : undefined;
          const idx0 = engine ? engine.currentLevel - 1 : currentTierOf(r.approvalHistory);
          const tiers = engine
            ? engine.steps.map((s) => ({ approverType: s.approverType as WorkflowTier['approverType'], approverName: s.approverLabel } as WorkflowTier))
            : (parseTiers(r.approvalTiers).length ? parseTiers(r.approvalTiers) : (pending ? await activeTiers(db, auth.tenantId, 'transfer') : []));
          const tierIdx = tiers.length ? Math.min(idx0, tiers.length - 1) : 0;
          let bucket: Bucket = 'mine';
          let laterLevel: number | null = null;
          if (pending && tiers.length && engine) {
            const current = engine.steps.find((s) => s.levelNo === engine.currentLevel);
            const audienceNow = current ? current.approverUserIds : await tierAudience(db, tenantId, tiers[tierIdx], r.employeeId);
            const later = engine.steps.filter((s) => s.levelNo > engine.currentLevel).map((s) => s.approverUserIds);
            bucket = bucketFor({ audienceNow, laterAudiences: later, acted: decidedByMe(r.approvalHistory, me), override: scopes.override, alreadyShown: engineShownRefIds.has(`transfer:${r.id}`), me });
          } else if (pending && tiers.length) {
            // HRMS_BUG_595 — same current-level rule as termination / resignation
            ({ bucket, laterLevel } = await lifecycleBucket(r, tiers, tierIdx, decidedByMe(r.approvalHistory, me)));
          }
          if (bucket === 'hide') continue;
          const decidedStatuses = engine ? engine.steps.map((s) => s.status === 'waiting' ? '' : s.status) : [];
          out.push({
            ...r,
            employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
            employeeCode: r.empCode || '—',
            currentDepartment: r.fromDepartmentName || '—',
            newDepartment: r.toDepartmentName || '—',
            newDesignation: r.toDesignationTitle || '—',
            currentTierIndex: tierIdx,
            chain: tiers.length ? buildChain(tiers, tierIdx, decidedStatuses) : undefined,
            requestNo: engine?.requestNo || r.requestNo || null,
            _bucket: bucket,
            _laterLevel: laterLevel,
          });
        }
        return await withRequestNos(out, 'transfer');
      } catch { return []; }
    })();

    // Probation (PerformanceReview rows; decisions live in comments JSON)
    payload.probations = await (async () => {
      if (!isStatic('probation_confirmation') && !isManager('probation_confirmation') && !scopes.override) return [];
      try {
        const whereParts: string[] = [
          `pr."reviewCycle" = 'Probation'`,
          // BUG_488 — not-yet-joined employees must not appear in the
          // approval queue (no joining date, future joining date, or still
          // in a pre-joining lifecycle status).
          `(e."id" IS NOT NULL AND e."dateOfJoining" IS NOT NULL AND e."dateOfJoining" <= NOW() AND (e."lifecycleStatus" IS NULL OR e."lifecycleStatus" NOT IN ('pending_joining')))`,
        ];
        if (!scopes.override) {
          const sub: string[] = [];
          if (isStatic('probation_confirmation')) sub.push(`pr."status" IN ('pending','in_progress')`);
          if (isManager('probation_confirmation') && myEmpId) sub.push(`(pr."status" IN ('pending','in_progress') AND e."reportingManagerId" = '${myEmpId}')`);
          const decided = `pr."status" NOT IN ('pending','in_progress') AND pr."comments"::text LIKE '%${me}%'`;
          whereParts.push(`(${[...sub, decided].join(' OR ')})`);
        }
        // QA cycle E — this queue's FROM alias is `pr`, not `r`: the shared
        // empJoin (r."employeeId") made Postgres fail the whole statement
        // ("missing FROM-clause entry for table r") and the catch below
        // returned an EMPTY probation queue — pending probation reviews never
        // reached the approver's My Approvals page.
        const sql = `SELECT pr.*, ${nameCols}, d."name" AS "deptName", des."title" AS "desgTitle"
          FROM "PerformanceReview" pr
          LEFT JOIN "Employee" e ON e."id" = pr."employeeId"
          LEFT JOIN "Department" d ON d."id" = e."departmentId"
          LEFT JOIN "Designation" des ON des."id" = e."designationId"
          WHERE ${whereParts.join(' AND ')}
          ORDER BY pr."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        // Effective chain: the Probation & Notice "Confirmation approval by"
        // preset wins over the persisted tiers (mirrors probation/[id]).
        let effTiers: WorkflowTier[] = await activeTiers(db, auth.tenantId, 'probation_confirmation');
        try {
          const rules = await getEmpModuleRules(db as any, auth.tenantId);
          const confirmBy = String(rules?.probationNotice?.confirmBy || '').trim();
          const presets: Record<string, WorkflowTier[]> = {
            'Manager + HR': [
              { approverType: 'reporting_manager', approverName: 'Reporting Manager' },
              { approverType: 'hr_admin', approverName: 'HR Admin' },
            ],
            'Manager': [{ approverType: 'reporting_manager', approverName: 'Reporting Manager' }],
            'HR': [{ approverType: 'hr_admin', approverName: 'HR Admin' }],
          };
          if (presets[confirmBy]) effTiers = presets[confirmBy];
        } catch { /* config tiers stay */ }
        const out: any[] = [];
        for (const r of rows) {
          let probationData: any = {};
          try { if (r.comments && String(r.comments).startsWith('{')) probationData = JSON.parse(r.comments); } catch { /* plain comment */ }
          const employeeName = `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown';
          const employeeCode = r.empCode || '—';
          let endDate: string | null = null;
          const startDateStr = probationData.probationStartDate || null;
          if (startDateStr && probationData.probationPeriod) {
            try {
              const start = new Date(startDateStr);
              const end = new Date(start);
              end.setMonth(end.getMonth() + Number(probationData.probationPeriod) + Number(probationData.extensionPeriod || 0));
              endDate = end.toISOString();
            } catch { /* invalid date */ }
          }
          const tierDecisions: any[] = Array.isArray(probationData.tierDecisions) ? probationData.tierDecisions : [];
          const acted = tierDecisions.some((d: { by?: string }) => d?.by === me);
          const pendingStatuses = ['pending', 'in_progress'];
          if (!scopes.override && !pendingStatuses.includes(String(r.status)) && !acted) continue;
          const stage = String(probationData.workflowStage || 'hr_review');
          const tierIdx1 = Number(probationData.tierIndex) || (stage === 'hr_review' ? 1 : stage === 'md_review' ? 2 : tierDecisions.length + 1);
          const idx0 = Math.max(0, Math.min(tierIdx1, Math.max(1, effTiers.length)) - 1);
          const pending = pendingStatuses.includes(String(r.status));
          let bucket: Bucket = 'mine';
          let laterLevel: number | null = null;
          if (pending && effTiers.length) {
            // HRMS_BUG_595 — same current-level rule: a later-level approver (even an
            // override admin) waits; the earlier level's approver sees it as acted.
            ({ bucket, laterLevel } = await lifecycleBucket(r, effTiers, Math.min(idx0, effTiers.length - 1), acted));
          }
          if (bucket === 'hide') continue;
          out.push({
            id: r.id,
            employeeId: r.employeeId,
            employee: {
              id: r.employeeId,
              firstName: r.empFirstName || '',
              lastName: r.empLastName || '',
              employeeId: employeeCode,
            },
            employeeName,
            employeeCode,
            startDate: startDateStr,
            endDate,
            probationPeriod: Number(probationData.probationPeriod) || 0,
            probationStartDate: probationData.probationStartDate || null,
            extensionPeriod: probationData.extensionPeriod || 0,
            reviewComments: probationData.reviewComments || '',
            notes: probationData.reviewComments || '',
            recommendation: probationData.decision || '',
            workflowStage: probationData.workflowStage || 'hr_review',
            department: r.deptName || '—',
            designation: r.desgTitle || '—',
            status: r.status,
            reviewDate: r.reviewDate,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
            currentTierIndex: Math.min(idx0, Math.max(0, effTiers.length - 1)),
            chain: effTiers.length ? buildChain(effTiers, idx0, tierDecisions.map((d: any) => d?.action || 'approved')) : undefined,
            _laterLevel: laterLevel,
            requestNo: null as string | null,
            _bucket: bucket,
          });
        }
        return await withRequestNos(out, 'probation');
      } catch { return []; }
    })();

    // ─── Employee Activation (EmployeeActivationApproval rows, per-tier) ────
    // BUG_513 — pending tier rows of the employee-activation chain where the
    // CURRENT tier's resolved audience includes me (or override sees every
    // pending tier), plus tiers I already decided (Completed tab). The queue
    // only loads for users assigned to the employee_activation workflow — the
    // non-approver { allowed: false } semantics above are untouched.
    payload.activations = await (async () => {
      if (!isStatic('employee_activation') && !isManager('employee_activation') && !scopes.override) return [];
      try {
        const rows = await (db as any).employeeActivationApproval?.findMany({
          include: {
            employee: {
              select: {
                id: true, firstName: true, lastName: true, employeeId: true, email: true, lifecycleStatus: true,
                department: { select: { name: true } },
                designation: { select: { title: true } },
              },
            },
          },
          orderBy: [{ employeeId: 'asc' }, { tier: 'asc' }],
          take: 400,
        }) || [];
        if (!rows.length) return [];
        // Group by employee; the CURRENT tier is the lowest tier still pending.
        const byEmp = new Map<string, any[]>();
        for (const r of rows) {
          const list = byEmp.get(r.employeeId) || [];
          list.push(r);
          byEmp.set(r.employeeId, list);
        }
        const out: any[] = [];
        for (const [empId, list] of byEmp) {
          const pend = list.filter((r: any) => r.status === 'pending').sort((a: any, b: any) => a.tier - b.tier);
          const currentTier = pend.length ? pend[0].tier : null;
          const chain = [...list]
            .sort((a: any, b: any) => a.tier - b.tier)
            .map((r: any) => ({ tier: r.tier, approverName: r.approverName || r.approverType || 'Approver', status: r.status }));
          for (const r of list) {
            const isPendingNow = r.status === 'pending' && r.tier === currentTier;
            const decidedByMeRow = r.status !== 'pending' && r.actorUserId === me;
            if (!isPendingNow && !decidedByMeRow) continue;
            if (isPendingNow && !scopes.override) {
              // I must be in the current tier's resolved audience
              let inAudience = false;
              try {
                const resolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, {
                  approverType: r.approverType as WorkflowTier['approverType'],
                  approverUserId: r.approverUserId,
                  approverName: r.approverName,
                }, empId);
                inAudience = (resolved.userIds || []).includes(me);
              } catch { inAudience = false; }
              if (!inAudience) continue;
            }
            out.push({
              ...r,
              employeeName: `${r.employee?.firstName || ''} ${r.employee?.lastName || ''}`.trim() || 'Unknown',
              employeeCode: r.employee?.employeeId || '—',
              currentTierIndex: Math.max(0, (currentTier || 1) - 1),
              chain,
            });
          }
        }
        const nos = await refRequestNos(db as any, tenantId, 'employee_activation', [...new Set(out.map((r: any) => String(r.employeeId)))]);
        return out.map((r: any) => ({ ...r, requestNo: nos.get(String(r.employeeId)) || null }));
      } catch { return []; }
    })();

    payload.onBehalf = { leave: onBehalfLeave, engine: onBehalfEngine.map((q) => q.requestNo) };
    return NextResponse.json(payload, { headers: corsHeaders() });
  } catch (error) {
    console.error('my-approvals GET error:', error);
    return NextResponse.json({ allowed: false, override: false, types: [], error: 'Failed to load approvals' }, { status: 500, headers: corsHeaders() });
  }
}

/* ─── POST — decide an engine-driven approval request (BUG_523) ────────
 * Same contract as POST /api/employees/approval-requests (the canonical route
 * the page calls): verifies the caller is the current-level approver, an
 * active proxy of one (while the workflow allows delegation), or an override
 * admin, then lets the engine advance the chain (approve → next level or
 * finish; reject → chain stops).
 */
const OVERRIDE_ROLES_DECIDE = ['super_admin', 'tenant_admin', 'ceo'];

export async function POST(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });

    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    if (body.action !== 'decide') {
      return NextResponse.json({ error: 'Unsupported action — use { action: "decide" }' }, { status: 400, headers: corsHeaders() });
    }
    const requestNo = String(body.requestNo || '').trim();
    if (!requestNo) return NextResponse.json({ error: 'requestNo is required' }, { status: 400, headers: corsHeaders() });
    const decision = body.decision === 'approved' ? 'approved' as const : body.decision === 'rejected' ? 'rejected' as const : null;
    if (!decision) return NextResponse.json({ error: 'decision must be "approved" or "rejected"' }, { status: 400, headers: corsHeaders() });
    const comments = body.comments ? String(body.comments).slice(0, 2000) : null;

    const reqInfo = await getRequestByNo(db as any, requestNo, auth.tenantId);
    if (!reqInfo) return NextResponse.json({ ok: false, error: `Approval request ${requestNo} not found` }, { status: 404, headers: corsHeaders() });
    if (reqInfo.status !== 'in_progress') {
      return NextResponse.json({ ok: false, error: `Request ${requestNo} is already ${reqInfo.status}` }, { status: 409, headers: corsHeaders() });
    }
    const step = reqInfo.steps.find((s) => s.levelNo === reqInfo.currentLevel && s.status === 'pending');
    if (!step) return NextResponse.json({ ok: false, error: `No pending approval level on request ${requestNo}` }, { status: 409, headers: corsHeaders() });

    const isMember = step.approverUserIds.includes(auth.userId);
    // BUG_524/525 — proxies act only while the workflow allows delegation.
    const viaProxy = !isMember && reqInfo.options.allowDelegation !== false
      && (await activeProxiesFor(db as any, auth.tenantId, step.approverUserIds, reqInfo.requestType)).includes(auth.userId);
    const override = !isMember && !viaProxy && OVERRIDE_ROLES_DECIDE.includes(auth.role);
    if (!isMember && !viaProxy && !override) {
      return NextResponse.json({ ok: false, error: 'You are not the approver for the current level of this request' }, { status: 403, headers: corsHeaders() });
    }
    // HRMS_BUG_595 — sequential chain: a later-level approver (a member only via the
    // widened hr_admin audience, or an override admin) waits for the earlier levels.
    if (!viaProxy) {
      const meAuth = { userId: auth.userId, role: auth.role, employeeId: await employeeIdOfUser(db as unknown as Parameters<typeof employeeIdOfUser>[0], auth.userId) };
      const gate = await mayDecideEngineStep(db as unknown as Parameters<typeof mayDecideEngineStep>[0], meAuth, reqInfo);
      if (!gate.allowed) {
        return NextResponse.json({ ok: false, error: `This request is awaiting approval at level ${reqInfo.currentLevel}; you are assigned to level ${gate.laterLevel}. You are not an approver at this stage.`, laterLevel: gate.laterLevel || undefined }, { status: 403, headers: corsHeaders() });
      }
    }

    const result = await decideApprovalStep(db as any, auth.tenantId, {
      requestNo,
      approverUserId: auth.userId,
      decision,
      comments,
      viaProxy,
      override,
      label: ENGINE_TYPE_LABELS[reqInfo.requestType] || reqInfo.requestType,
    });
    if (!result.ok || !result.request) {
      return NextResponse.json({ ok: false, error: result.error || 'Decision failed' }, { status: 409, headers: corsHeaders() });
    }
    /* BUG_312 — lean decide path: the row update + status are committed by the
       engine above; the response only needs the raw request shape (status,
       currentLevel, totalLevels, requestNo). The per-request enrichment
       (subject / name lookups) is skipped here — the inbox reloads anyway. */
    const r = result.request;
    const message = r.status === 'in_progress'
      ? `Request ${r.requestNo} approved — moved to level ${r.currentLevel} of ${r.totalLevels}`
      : r.status === 'rejected'
        ? `Request ${r.requestNo} rejected — the approval chain stopped`
        : `Request ${r.requestNo} approved — all levels complete`;
    return NextResponse.json({ ok: true, request: r, message }, { headers: corsHeaders() });
  } catch (error) {
    console.error('my-approvals POST error:', error);
    return NextResponse.json({ error: 'Failed to record the approval decision' }, { status: 500, headers: corsHeaders() });
  }
}
