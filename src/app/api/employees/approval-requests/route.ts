/* eslint-disable @typescript-eslint/no-explicit-any -- engine tables are raw-SQL models without Prisma types (mirrors the sibling employee routes) */
/**
 * GET/POST /api/employees/approval-requests — sequential approval engine facade
 * (BUG_523 / BUG_527). All chain logic lives in src/lib/approvalEngine.ts —
 * this route only scopes, verifies and labels.
 *
 * GET
 *   ?view=inbox (default)   — engine.listPendingForApprover: requests waiting at
 *                             their CURRENT level for me (direct approver, or the
 *                             active proxy of one)
 *   ?view=history           — engine.listRequestHistory with filters
 *                             (?requestType= & ?status= & ?limit=) — requestNo
 *                             follows REQ-001, REQ-002 … per tenant
 *   ?requestNo=REQ-001      — a single request (approver / proxy / requester /
 *                             admin override only)
 *
 * Every returned request is enriched with a human-readable subject:
 *   refTable 'transfer'              → Transfer row (employee name + code, depts)
 *   update-request rows              → EmployeeUpdateRequest (employee name)
 *   anything else                    → meta.label, else the type label
 * Raw database ids and JSON blobs are never surfaced (BUG_527).
 *
 * POST { action: 'decide', requestNo, decision: 'approved' | 'rejected', comments }
 *   Verifies the caller is the CURRENT-level approver, an active proxy of one,
 *   or an override admin (super_admin / tenant_admin / ceo), then delegates to
 *   the engine's decideApprovalStep — sequential advance on approve, the chain
 *   stops on reject, notifications fire per the workflow options.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { loadUserApprovalScopes } from '@/lib/approvalScopes';
import {
  listPendingForApprover, listRequestHistory, getRequestByNo, decideApprovalStep,
  type ApprovalRequestInfo,
} from '@/lib/approvalEngine';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const OVERRIDE_ROLES = ['super_admin', 'tenant_admin', 'ceo'];
const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const ENGINE_TYPE_LABELS: Record<string, string> = {
  transfer: 'Transfer',
  update_profile: 'Profile Update',
  probation_confirmation: 'Probation Confirmation',
  termination: 'Termination',
  resignation: 'Resignation',
  employee_activation: 'Employee Activation',
};

/* ─── Human-readable subject (BUG_527) ─────────────────────────────── */

const UPDATE_REQUEST_REF_TABLES = ['employeeupdaterequest', 'employee_update_request', 'update_request', 'update-request', 'employeeupdaterequests'];

/** Resolve the request subject from its business row — never ids or JSON. */
async function resolveSubject(db: any, q: ApprovalRequestInfo): Promise<{ subject: string | null; subjectSub: string | null }> {
  let subject: string | null = null;
  let subjectSub: string | null = null;
  try {
    const refTable = String(q.refTable || '').toLowerCase();
    const refId = String(q.refId || '');
    if (refTable === 'transfer' && refId) {
      const rows = (await db.$queryRawUnsafe(
        `SELECT e."firstName", e."lastName", e."employeeId",
                fd."name" AS "fromDept", td."name" AS "toDept"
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
  return { subject, subjectSub };
}

/** Attach names (requestedBy / decidedBy) so no raw user ids leak to the UI. */
async function enrichRequests(db: any, requests: ApprovalRequestInfo[]): Promise<void> {
  const userIds = new Set<string>();
  for (const q of requests) {
    if (q.requesterUserId) userIds.add(q.requesterUserId);
    for (const s of q.steps || []) if (s.decidedBy) userIds.add(s.decidedBy);
  }
  const byId = new Map<string, string>();
  if (userIds.size) {
    try {
      const users = await db.user.findMany({
        where: { id: { in: [...userIds].slice(0, 200) } },
        select: { id: true, name: true, email: true },
      });
      for (const u of users) byId.set(u.id, u.name || u.email || u.id);
    } catch { /* names stay unresolved */ }
  }
  for (const q of requests) {
    const { subject, subjectSub } = await resolveSubject(db, q);
    (q as any).subject = subject;
    (q as any).subjectSub = subjectSub;
    (q as any).typeLabel = ENGINE_TYPE_LABELS[q.requestType] || q.requestType;
    (q as any).requesterName = q.requesterUserId ? (byId.get(q.requesterUserId) || null) : null;
    for (const s of q.steps || []) {
      (s as any).decidedByName = s.decidedBy ? (byId.get(s.decidedBy) || null) : null;
    }
  }
}

/* ─── Proxy check (mirrors the engine's activeProxiesFor semantics) ── */

async function isActiveProxyFor(db: any, tenantId: string, principalIds: string[], requestType: string, proxyUserId: string): Promise<boolean> {
  if (!principalIds.length) return false;
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT "requestTypes" FROM "ApprovalProxy"
        WHERE "tenantId" = $1 AND "active" = true AND "proxyUserId" = $2
          AND "principalUserId" = ANY($3::text[])
          AND ("fromDate" IS NULL OR "fromDate" <= NOW())
          AND ("toDate" IS NULL OR "toDate" >= NOW())`,
      tenantId, proxyUserId, principalIds,
    )) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const types = Array.isArray(r.requestTypes) ? (r.requestTypes as string[]) : [];
      if (types.length && !types.includes(requestType)) continue;
      return true;
    }
    return false;
  } catch { return false; }
}

/* ─── Decide (shared contract with POST /api/employees/my-approvals) ── */

interface DecideEngineArgs {
  requestNo: string;
  decision: 'approved' | 'rejected';
  comments?: string | null;
}

async function decideEngineRequest(
  db: any,
  auth: { userId: string; role: string; tenantId: string },
  args: DecideEngineArgs,
): Promise<{ ok: boolean; status: number; error?: string; request?: ApprovalRequestInfo }> {
  // (db, requestNo, tenantId) — the arguments were swapped, which 404'd every decide call.
  const reqInfo = await getRequestByNo(db as any, args.requestNo, auth.tenantId);
  if (!reqInfo) return { ok: false, status: 404, error: `Approval request ${args.requestNo} not found` };
  if (reqInfo.status !== 'in_progress') {
    return { ok: false, status: 409, error: `Request ${args.requestNo} is already ${reqInfo.status}` };
  }
  const step = reqInfo.steps.find((s) => s.levelNo === reqInfo.currentLevel && s.status === 'pending');
  if (!step) return { ok: false, status: 409, error: `No pending approval level on request ${args.requestNo}` };

  const isMember = step.approverUserIds.includes(auth.userId);
  let viaProxy = false;
  if (!isMember) {
    viaProxy = await isActiveProxyFor(db, auth.tenantId, step.approverUserIds, reqInfo.requestType, auth.userId);
  }
  const override = !isMember && !viaProxy && OVERRIDE_ROLES.includes(auth.role);
  if (!isMember && !viaProxy && !override) {
    return { ok: false, status: 403, error: 'You are not the approver for the current level of this request' };
  }

  const result = await decideApprovalStep(db as any, auth.tenantId, {
    requestNo: args.requestNo,
    approverUserId: auth.userId,
    decision: args.decision,
    comments: args.comments,
    viaProxy,
    override,
    label: ENGINE_TYPE_LABELS[reqInfo.requestType] || reqInfo.requestType,
  });
  if (!result.ok || !result.request) {
    return { ok: false, status: 409, error: result.error || 'Decision failed' };
  }
  await enrichRequests(db, [result.request]);
  return { ok: true, status: 200, request: result.request };
}

/* ─── GET ──────────────────────────────────────────────────────────── */

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });

    const url = new URL(req.url);
    const view = url.searchParams.get('view') || 'inbox';

    // Reviewer inbox — requests waiting at their current level for me.
    if (view === 'inbox') {
      let requests: ApprovalRequestInfo[] = [];
      try { requests = await listPendingForApprover(db as any, auth.tenantId, auth.userId); } catch { requests = []; }
      await enrichRequests(db, requests);
      return NextResponse.json({ requests }, { headers: corsHeaders() });
    }

    // Full audit trail — REQ-xxx with per-step rows (BUG_527).
    if (view === 'history') {
      const scopes = await loadUserApprovalScopes(db as any, {
        userId: auth.userId, role: auth.role, tenantId: auth.tenantId,
      });
      if (!scopes.isApprover) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });

      const requestType = url.searchParams.get('requestType') || undefined;
      const status = url.searchParams.get('status') || undefined;
      const limit = Math.min(300, Number(url.searchParams.get('limit')) || 100);
      let requests: ApprovalRequestInfo[] = [];
      try {
        requests = await listRequestHistory(db as any, auth.tenantId, {
          ...(requestType ? { requestType } : {}),
          ...(status ? { status } : {}),
          limit,
        });
      } catch { requests = []; }
      await enrichRequests(db, requests);
      return NextResponse.json({ requests }, { headers: corsHeaders() });
    }

    // Single request — approvers, their proxies, the requester or admins.
    if (view === 'request') {
      const requestNo = String(url.searchParams.get('requestNo') || '').trim();
      if (!requestNo) return NextResponse.json({ error: 'requestNo is required' }, { status: 400, headers: corsHeaders() });
      const q = await getRequestByNo(db as any, requestNo, auth.tenantId);
      if (!q) return NextResponse.json({ error: `Approval request ${requestNo} not found` }, { status: 404, headers: corsHeaders() });
      const cur = q.steps.find((s) => s.levelNo === q.currentLevel);
      const allowed = ADMIN_ROLES.includes(auth.role)
        || q.requesterUserId === auth.userId
        || q.steps.some((s) => s.approverUserIds.includes(auth.userId))
        || await isActiveProxyFor(db, auth.tenantId, cur ? cur.approverUserIds : [], q.requestType, auth.userId);
      if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
      await enrichRequests(db, [q]);
      return NextResponse.json({ request: q }, { headers: corsHeaders() });
    }

    return NextResponse.json({ error: `Unknown view: ${view}. Use inbox | history | request` }, { status: 400, headers: corsHeaders() });
  } catch (error) {
    console.error('approval-requests GET error:', error);
    return NextResponse.json({ error: 'Failed to load approval requests' }, { status: 500, headers: corsHeaders() });
  }
}

/* ─── POST — decide (BUG_523) ──────────────────────────────────────── */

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
    const decision = body.decision === 'approved' ? 'approved' : body.decision === 'rejected' ? 'rejected' : null;
    if (!decision) return NextResponse.json({ error: 'decision must be "approved" or "rejected"' }, { status: 400, headers: corsHeaders() });
    const comments = body.comments ? String(body.comments).slice(0, 2000) : null;

    const result = await decideEngineRequest(db, { userId: auth.userId, role: auth.role, tenantId: auth.tenantId }, { requestNo, decision, comments });
    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error }, { status: result.status, headers: corsHeaders() });
    }
    const r = result.request!;
    const message = r.status === 'in_progress'
      ? `Request ${r.requestNo} approved — moved to level ${r.currentLevel} of ${r.totalLevels}`
      : r.status === 'rejected'
        ? `Request ${r.requestNo} rejected — the approval chain stopped`
        : `Request ${r.requestNo} approved — all levels complete`;
    return NextResponse.json({ ok: true, request: r, message }, { headers: corsHeaders() });
  } catch (error) {
    console.error('approval-requests POST error:', error);
    return NextResponse.json({ error: 'Failed to record the approval decision' }, { status: 500, headers: corsHeaders() });
  }
}
