/* eslint-disable @typescript-eslint/no-explicit-any -- engine tables are raw-SQL models without Prisma types (mirrors the sibling employee routes) */
/**
 * GET/POST /api/employees/approval-requests — sequential approval engine facade
 * (BUG_523 / BUG_527). All chain logic lives in src/lib/approvalEngine.ts —
 * this route only scopes, verifies and labels.
 *
 * GET
 *   ?view=inbox (default)   — engine.listPendingForApprover: requests waiting at
 *                             their CURRENT level for me (direct approver, or the
 *                             proxy the level was moved to — BUG_524)
 *   ?view=history           — BUG_527: EVERY request of the tenant in one list:
 *                             engine requests (ApprovalRequest) + the legacy
 *                             lifecycle records (transfer / termination /
 *                             resignation / probation / profile update /
 *                             activation) rebuilt with per-level steps from
 *                             their tier snapshots and decision history. Filters:
 *                             ?requestType= & ?status= & ?limit=. Every request
 *                             carries a REQ-001, REQ-002 … number per tenant.
 *   ?requestNo=REQ-001      — a single engine request (approver / proxy / requester /
 *                             admin override only)
 *
 * Every returned request is enriched with a human-readable subject and names
 * (approver / decider). Raw database ids and JSON blobs are never surfaced.
 *
 * POST { action: 'decide', requestNo, decision: 'approved' | 'rejected', comments }
 *   Verifies the caller is the CURRENT-level approver, an active proxy of one
 *   (while the workflow allows delegation), or an override admin
 *   (super_admin / tenant_admin / ceo), then delegates to the engine's
 *   decideApprovalStep — sequential advance on approve, the chain stops on
 *   reject, notifications fire per the workflow options.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { loadActiveWorkflowTiers, loadUserApprovalScopes, mayDecideEngineStep, employeeIdOfUser } from '@/lib/approvalScopes';
import type { WorkflowTier } from '@/lib/approverResolve';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import {
  listPendingForApprover, listRequestHistory, getRequestByNo, decideApprovalStep, activeProxiesFor, refRequestNos,
  APPROVAL_REQUEST_LABELS, defaultWorkflowOptions, type ApprovalRequestInfo, type ApprovalStepInfo,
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

const ENGINE_TYPE_LABELS = APPROVAL_REQUEST_LABELS;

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
    const meta = (q.meta && typeof q.meta === 'object' ? (q.meta as Record<string, unknown>) : {});
    const metaLabel = meta.label ? String(meta.label) : null;
    subject = metaLabel || ENGINE_TYPE_LABELS[q.requestType] || q.requestType;
    // legacy rows carry a short detail (type / date) next to the subject
    if (meta.detail) subjectSub = String(meta.detail);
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

/* ─── BUG_527 — legacy lifecycle records as approval requests ─────────
   The employee lifecycle routes (termination / resignation / probation /
   profile update / activation) run their own per-tier decisions on their own
   tables. Approval History rebuilds them in the engine's shape — per-level
   steps with approver, decision, comments and date — so every request of the
   tenant is listed with its status and current level, numbered REQ-nnn. */

function jsonbValue(v: unknown): unknown {
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return null; } }
  return v;
}

function parseTiers(v: unknown): WorkflowTier[] {
  const val = jsonbValue(v);
  return Array.isArray(val) ? (val as WorkflowTier[]).filter((t) => t && t.approverType) : [];
}

function iso(v: unknown): string | null {
  if (!v) return null;
  const d = new Date(v as Date);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function emptyStep(levelNo: number, tier: WorkflowTier | undefined): ApprovalStepInfo {
  return {
    levelNo,
    approverType: String(tier?.approverType || ''),
    approverLabel: String(tier?.approverName || tier?.approverType || `Level ${levelNo}`),
    approverUserIds: [],
    status: 'waiting',
    decidedAt: null,
    decidedBy: null,
    comments: null,
    viaProxy: false,
    pendingSince: null,
    proxyUserIds: [],
    escalatedToProxyAt: null,
    escalationReason: null,
  };
}

interface LegacyDecision { levelNo?: number; userId?: string | null; at?: string | null; comments?: string | null; reject?: boolean }

/** Build steps from a tier chain + the decisions recorded on the record. */
function stepsFromDecisions(tiers: WorkflowTier[], decisions: LegacyDecision[]): ApprovalStepInfo[] {
  const steps = tiers.map((t, i) => emptyStep(i + 1, t));
  let rejectedAt = -1;
  for (const d of decisions) {
    const idx = (d.levelNo ? d.levelNo - 1 : steps.findIndex((s) => s.status === 'waiting'));
    if (idx < 0 || idx >= steps.length) continue;
    steps[idx] = { ...steps[idx], status: d.reject ? 'rejected' : 'approved', decidedAt: d.at || null, decidedBy: d.userId || null, comments: d.comments || null };
    if (d.reject) { rejectedAt = idx; break; }
  }
  const firstWaiting = steps.findIndex((s) => s.status === 'waiting');
  if (rejectedAt < 0 && firstWaiting >= 0) steps[firstWaiting] = { ...steps[firstWaiting], status: 'pending' };
  return steps;
}

function legacyRequest(partial: Partial<ApprovalRequestInfo> & Pick<ApprovalRequestInfo, 'id' | 'requestType' | 'refTable' | 'refId' | 'steps'>): ApprovalRequestInfo {
  const steps = partial.steps;
  const decided = steps.filter((s) => s.status === 'approved').length;
  const rejectedIdx = steps.findIndex((s) => s.status === 'rejected');
  const pendingIdx = steps.findIndex((s) => s.status === 'pending');
  const currentLevel = rejectedIdx >= 0 ? rejectedIdx + 1 : pendingIdx >= 0 ? pendingIdx + 1 : Math.max(1, decided || steps.length);
  return {
    id: partial.id,
    requestNo: '',
    tenantId: partial.tenantId || '',
    requestType: partial.requestType,
    refTable: partial.refTable,
    refId: partial.refId,
    requesterUserId: partial.requesterUserId ?? null,
    requesterEmployeeId: partial.requesterEmployeeId ?? null,
    currentLevel,
    totalLevels: Math.max(1, steps.length),
    status: partial.status ?? 'in_progress',
    options: defaultWorkflowOptions(),
    meta: partial.meta ?? null,
    createdAt: partial.createdAt || new Date().toISOString(),
    updatedAt: partial.updatedAt || partial.createdAt || new Date().toISOString(),
    steps,
  };
}

function mapStatus(raw: string | undefined, pendingWords: string[], approvedWords: string[], rejectedWords: string[], cancelledWords: string[]): ApprovalRequestInfo['status'] {
  const s = String(raw || '').toLowerCase();
  if (s && cancelledWords.some((w) => s.includes(w))) return 'cancelled';
  if (rejectedWords.some((w) => s.includes(w))) return 'rejected';
  if (approvedWords.some((w) => s.includes(w))) return 'approved';
  if (pendingWords.some((w) => s.includes(w)) || !s) return 'in_progress';
  return 'in_progress';
}

async function legacyHistory(db: any, tenantId: string): Promise<ApprovalRequestInfo[]> {
  const out: ApprovalRequestInfo[] = [];
  const activeCfg = async (type: string): Promise<WorkflowTier[]> => (await loadActiveWorkflowTiers(db as any, tenantId, type).catch(() => null)) || [];

  // ── Termination ── approvalTiers snapshot + approvalHistory decisions
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT r.*, e."userId" AS "employeeUserId", e."firstName", e."lastName", e."employeeId" AS "empCode"
         FROM "Termination" r LEFT JOIN "Employee" e ON e."id" = r."employeeId"
        ORDER BY r."createdAt" DESC LIMIT 200`,
    )) as any[];
    const cfgTiers = await activeCfg('termination');
    const list: ApprovalRequestInfo[] = [];
    for (const r of rows) {
      const history = (jsonbValue(r.approvalHistory) as Array<Record<string, unknown>> | null) || [];
      const decisions: LegacyDecision[] = [];
      for (const h of history) {
        const a = String(h.action || '').toLowerCase();
        if (a === 'approved' || a === 'approve') decisions.push({ levelNo: Number(h.tier) || undefined, userId: h.userId ? String(h.userId) : null, at: iso(h.at as Date), comments: null });
        else if (a === 'rejected' || a === 'reject') decisions.push({ levelNo: Number(h.tier) || undefined, userId: h.userId ? String(h.userId) : null, at: iso(h.at as Date), comments: h.reason ? String(h.reason) : null, reject: true });
      }
      const tiers = parseTiers(r.approvalTiers).length ? parseTiers(r.approvalTiers) : cfgTiers;
      const steps = stepsFromDecisions(tiers, decisions);
      const name = `${r.firstName || ''} ${r.lastName || ''}`.trim();
      list.push(legacyRequest({
        id: `termination:${r.id}`, requestType: 'termination', refTable: 'termination', refId: String(r.id), tenantId,
        requesterUserId: r.submittedById ? String(r.submittedById) : null, requesterEmployeeId: r.employeeId,
        // termination revoke flow — a revoked request is a closed (cancelled) request in Approval History, never "pending"
        status: mapStatus(r.status, ['pending'], ['approved', 'completed', 'processing'], ['rejected'], ['cancelled', 'withdrawn', 'revoked']),
        createdAt: iso(r.createdAt) || undefined, updatedAt: iso(r.updatedAt) || undefined,
        meta: { legacy: true, label: name ? `${name}${r.empCode ? ` (${r.empCode})` : ''}` : 'Termination', detail: r.terminationType ? `${r.terminationType} · ${iso(r.terminationDate)?.slice(0, 10) || ''}` : '' },
        steps,
      }));
    }
    /* BUG_310 / HRMS_BUG_565 — every termination shows its own TERM-nnn (drawn + persisted when the row predates the numbering); the shared REQ-nnn reference is only the last resort */
    const { ensureRowRequestNo } = await import('@/lib/request-numbering');
    const termRowNos = new Map<string, string>();
    for (const r of rows) { termRowNos.set(String(r.id), String(await ensureRowRequestNo(db as any, tenantId, 'termination', 'Termination', String(r.id), r.requestNo) || '')); }
    const nos = await refRequestNos(db as any, tenantId, 'termination', list.filter((q) => !termRowNos.get(q.refId)).map((q) => q.refId));
    for (const q of list) out.push({ ...q, requestNo: termRowNos.get(q.refId) || nos.get(q.refId) || '' });
  } catch (e) { console.error('approval-requests history (termination):', e); }

  // ── Resignation ── approvalTiers snapshot + approvalHistory (approve/reject)
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT r.*, e."firstName", e."lastName", e."employeeId" AS "empCode"
         FROM "Resignation" r LEFT JOIN "Employee" e ON e."id" = r."employeeId"
        ORDER BY r."createdAt" DESC LIMIT 200`,
    )) as any[];
    const cfgTiers = await activeCfg('resignation');
    const list: ApprovalRequestInfo[] = [];
    for (const r of rows) {
      const history = (jsonbValue(r.approvalHistory) as Array<Record<string, unknown>> | null) || [];
      const decisions: LegacyDecision[] = [];
      for (const h of history) {
        const a = String(h.action || '').toLowerCase();
        if (a === 'approved' || a === 'approve') decisions.push({ userId: h.actorId ? String(h.actorId) : null, at: iso(h.decisionDate as Date), comments: h.comments ? String(h.comments) : null });
        else if (a === 'rejected' || a === 'reject') decisions.push({ userId: h.actorId ? String(h.actorId) : null, at: iso(h.decisionDate as Date), comments: h.comments ? String(h.comments) : null, reject: true });
      }
      const tiers = parseTiers(r.approvalTiers).length ? parseTiers(r.approvalTiers) : cfgTiers;
      const steps = stepsFromDecisions(tiers, decisions);
      const name = `${r.firstName || ''} ${r.lastName || ''}`.trim();
      list.push(legacyRequest({
        id: `resignation:${r.id}`, requestType: 'resignation', refTable: 'resignation', refId: String(r.id), tenantId,
        requesterUserId: r.submittedById ? String(r.submittedById) : null, requesterEmployeeId: r.employeeId,
        status: mapStatus(r.status, ['pending'], ['approved'], ['rejected'], ['cancelled', 'withdrawn']),
        createdAt: iso(r.createdAt) || undefined, updatedAt: iso(r.updatedAt) || undefined,
        meta: { legacy: true, label: name ? `${name}${r.empCode ? ` (${r.empCode})` : ''}` : 'Resignation', detail: iso(r.resignationDate)?.slice(0, 10) || '' },
        steps,
      }));
    }
    /* BUG_310 / HRMS_BUG_565 — every resignation shows its own RES-nnn (drawn + persisted when the row predates the numbering); the shared REQ-nnn reference is only the last resort */
    const { ensureRowRequestNo: ensureResNo } = await import('@/lib/request-numbering');
    const resRowNos = new Map<string, string>();
    for (const r of rows) { resRowNos.set(String(r.id), String(await ensureResNo(db as any, tenantId, 'resignation', 'Resignation', String(r.id), r.requestNo) || '')); }
    const nos = await refRequestNos(db as any, tenantId, 'resignation', list.filter((q) => !resRowNos.get(q.refId)).map((q) => q.refId));
    for (const q of list) out.push({ ...q, requestNo: resRowNos.get(q.refId) || nos.get(q.refId) || '' });
  } catch (e) { console.error('approval-requests history (resignation):', e); }

  // ── Probation (PerformanceReview) ── tiers + tierDecisions in comments JSON
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT pr.*, e."firstName", e."lastName", e."employeeId" AS "empCode"
         FROM "PerformanceReview" pr LEFT JOIN "Employee" e ON e."id" = pr."employeeId"
        WHERE pr."reviewCycle" = 'Probation' ORDER BY pr."createdAt" DESC LIMIT 200`,
    )) as any[];
    let cfgTiers = await activeCfg('probation_confirmation');
    try {
      const rules = await getEmpModuleRules(db as any, tenantId);
      const confirmBy = String(rules?.probationNotice?.confirmBy || '').trim();
      const presets: Record<string, WorkflowTier[]> = {
        'Manager + HR': [{ approverType: 'reporting_manager', approverName: 'Reporting Manager' }, { approverType: 'hr_admin', approverName: 'HR Admin' }],
        'Manager': [{ approverType: 'reporting_manager', approverName: 'Reporting Manager' }],
        'HR': [{ approverType: 'hr_admin', approverName: 'HR Admin' }],
      };
      if (presets[confirmBy]) cfgTiers = presets[confirmBy];
    } catch { /* config tiers stay */ }
    const list: ApprovalRequestInfo[] = [];
    for (const r of rows) {
      let data: Record<string, unknown> = {};
      try { if (typeof r.comments === 'string' && r.comments.trim().startsWith('{')) data = JSON.parse(r.comments); } catch { /* plain comment */ }
      const tierDecisions = Array.isArray(data.tierDecisions) ? (data.tierDecisions as Array<Record<string, unknown>>) : [];
      const tiers = cfgTiers;
      const steps = tiers.map((t, i) => emptyStep(i + 1, t));
      let rejected = false;
      for (const d of tierDecisions) {
        const idx = Math.max(0, Math.min((Number(d.tier) || 1) - 1, steps.length - 1));
        const action = String(d.action || '').toLowerCase();
        rejected = action === 'reject' || action === 'terminate';
        steps[idx] = { ...steps[idx], status: rejected ? 'rejected' : 'approved', decidedAt: iso(d.at as Date), decidedBy: d.by ? String(d.by) : null, comments: d.comments ? String(d.comments) : null, approverLabel: String(d.approverName || steps[idx].approverLabel) };
        if (rejected) break;
      }
      if (!rejected) {
        const firstWaiting = steps.findIndex((s) => s.status === 'waiting');
        if (firstWaiting >= 0) steps[firstWaiting] = { ...steps[firstWaiting], status: 'pending' };
      }
      const name = `${r.firstName || ''} ${r.lastName || ''}`.trim();
      const extended = String(r.status) === 'extended';
      const status: ApprovalRequestInfo['status'] = rejected ? 'rejected' : ['confirmed', 'completed'].includes(String(r.status)) ? 'approved' : 'in_progress';
      list.push(legacyRequest({
        id: `probation:${r.id}`, requestType: 'probation_confirmation', refTable: 'probation', refId: String(r.id), tenantId,
        requesterUserId: r.reviewerId ? String(r.reviewerId) : null, requesterEmployeeId: r.employeeId,
        status: extended && !rejected ? 'in_progress' : status,
        createdAt: iso(r.createdAt) || undefined, updatedAt: iso(r.updatedAt) || undefined,
        meta: { legacy: true, label: name ? `${name}${r.empCode ? ` (${r.empCode})` : ''}` : 'Probation review', detail: data.probationStartDate ? `Probation from ${String(data.probationStartDate).slice(0, 10)}` : '', decision: data.decision || null },
        steps,
      }));
    }
    const nos = await refRequestNos(db as any, tenantId, 'probation', list.map((q) => q.refId));
    for (const q of list) out.push({ ...q, requestNo: nos.get(q.refId) || '' });
  } catch (e) { console.error('approval-requests history (probation):', e); }

  // ── Profile update requests — approvalSteps rows bound at creation
  try {
    const rows = await db.employeeUpdateRequest?.findMany({
      include: { approvalSteps: { orderBy: { tier: 'asc' } as const }, employee: { select: { firstName: true, lastName: true, employeeId: true } } },
      orderBy: { requestedAt: 'desc' },
      take: 200,
    }) || [];
    const list: ApprovalRequestInfo[] = [];
    for (const r of rows) {
      const stepRows = Array.isArray(r.approvalSteps) ? r.approvalSteps : [];
      const steps: ApprovalStepInfo[] = stepRows.map((s: any) => {
        const raw = String(s.status || 'pending');
        const st = raw === 'auto_approved' ? 'approved' : (['pending', 'approved', 'rejected', 'skipped'].includes(raw) ? raw : 'pending');
        return {
          levelNo: Number(s.tier) || 1,
          approverType: String(s.approverType || ''),
          approverLabel: String(s.approverName || s.approverType || `Level ${s.tier}`),
          approverUserIds: s.approverUserId ? [String(s.approverUserId)] : [],
          status: st as ApprovalStepInfo['status'],
          decidedAt: st === 'pending' ? null : iso(s.actedAt),
          decidedBy: st === 'approved' || st === 'rejected' ? (s.approverUserId ? String(s.approverUserId) : null) : null,
          comments: s.comments ? String(s.comments) : null,
          viaProxy: false,
          pendingSince: null,
          proxyUserIds: [],
          escalatedToProxyAt: null,
          escalationReason: null,
        };
      });
      const name = `${r.employee?.firstName || ''} ${r.employee?.lastName || ''}`.trim();
      const stepStatus = mapStatus(r.status, ['pending', 'resubmitted'], ['applied', 'approved'], ['rejected'], ['cancelled', 'admin']);
      list.push(legacyRequest({
        id: `update_request:${r.id}`, requestType: 'update_profile', refTable: 'employeeupdaterequest', refId: String(r.id), tenantId,
        requesterUserId: r.requestedById ? String(r.requestedById) : null, requesterEmployeeId: r.employeeId,
        status: steps.some((s) => s.status === 'rejected') ? 'rejected' : stepStatus,
        createdAt: iso(r.requestedAt) || undefined, updatedAt: iso(r.approvedAt) || iso(r.appliedAt) || iso(r.requestedAt) || undefined,
        meta: { legacy: true, label: name || 'Profile update', fieldLabel: r.fieldLabel || null },
        steps,
      }));
    }
    const nos = await refRequestNos(db as any, tenantId, 'update_request', list.map((q) => q.refId));
    for (const q of list) out.push({ ...q, requestNo: nos.get(q.refId) || '' });
  } catch (e) { console.error('approval-requests history (profile update):', e); }

  // ── Employee activation — one chain per employee (EmployeeActivationApproval tiers)
  try {
    const rows = await (db as any).employeeActivationApproval?.findMany({
      orderBy: [{ employeeId: 'asc' }, { tier: 'asc' }],
      take: 500,
      include: { employee: { select: { firstName: true, lastName: true, employeeId: true } } },
    }) || [];
    const byEmp = new Map<string, any[]>();
    for (const r of rows) {
      const list = byEmp.get(String(r.employeeId)) || [];
      list.push(r);
      byEmp.set(String(r.employeeId), list);
    }
    const list: ApprovalRequestInfo[] = [];
    for (const [empId, chain] of byEmp) {
      const first = chain[0];
      const steps: ApprovalStepInfo[] = chain.map((r: any) => {
        const raw = String(r.status || 'pending');
        const st = raw === 'auto_approved' ? 'approved' : (['pending', 'approved', 'rejected', 'skipped'].includes(raw) ? raw : 'pending');
        return {
          levelNo: Number(r.tier) || 1,
          approverType: String(r.approverType || ''),
          approverLabel: String(r.approverName || r.approverType || `Level ${r.tier}`),
          approverUserIds: r.approverUserId ? [String(r.approverUserId)] : [],
          status: st as ApprovalStepInfo['status'],
          decidedAt: st === 'pending' ? null : iso(r.actedAt),
          decidedBy: st === 'approved' || st === 'rejected' ? (r.actorUserId ? String(r.actorUserId) : null) : null,
          comments: r.comments ? String(r.comments) : null,
          viaProxy: false,
          pendingSince: null,
          proxyUserIds: [],
          escalatedToProxyAt: null,
          escalationReason: null,
        };
      });
      const name = `${first?.employee?.firstName || ''} ${first?.employee?.lastName || ''}`.trim();
      const status: ApprovalRequestInfo['status'] = steps.some((s) => s.status === 'rejected') ? 'rejected' : steps.every((s) => s.status !== 'pending') ? 'approved' : 'in_progress';
      list.push(legacyRequest({
        id: `employee_activation:${empId}`, requestType: 'employee_activation', refTable: 'employee_activation', refId: String(empId), tenantId,
        requesterUserId: null, requesterEmployeeId: String(empId),
        status,
        createdAt: iso(first?.createdAt) || undefined, updatedAt: iso(chain[chain.length - 1]?.createdAt) || undefined,
        meta: { legacy: true, label: name || 'Employee activation' },
        steps,
      }));
    }
    const nos = await refRequestNos(db as any, tenantId, 'employee_activation', list.map((q) => q.refId));
    for (const q of list) out.push({ ...q, requestNo: nos.get(q.refId) || '' });
  } catch (e) { console.error('approval-requests history (activation):', e); }

  // ── Legacy transfers (promotions / rows that never entered the engine)
  try {
    // r.* keeps the query valid on tenants whose Transfer table still lacks
    // the lazily-added requestNo column (no such column → legacy row).
    const rows = (await db.$queryRawUnsafe(
      `SELECT r.*, e."firstName", e."lastName", e."employeeId" AS "empCode"
         FROM "Transfer" r LEFT JOIN "Employee" e ON e."id" = r."employeeId"
        ORDER BY r."createdAt" DESC LIMIT 300`,
    )) as any[];
    const cfgTiers = await activeCfg('transfer');
    const list: ApprovalRequestInfo[] = [];
    for (const r of rows.filter((x: any) => !x.requestNo)) {
      const history = (jsonbValue(r.approvalHistory) as Array<Record<string, unknown>> | null) || [];
      const decisions: LegacyDecision[] = [];
      for (const h of history) {
        const a = String(h.action || '').toLowerCase();
        if (a === 'approved' || a === 'approve') decisions.push({ levelNo: Number(h.tier) || undefined, userId: h.actorId ? String(h.actorId) : null, at: iso(h.decisionDate as Date), comments: null });
        else if (a === 'rejected' || a === 'reject') decisions.push({ levelNo: Number(h.tier) || undefined, userId: h.actorId ? String(h.actorId) : null, at: iso(h.decisionDate as Date), comments: h.rejectionReason ? String(h.rejectionReason) : null, reject: true });
      }
      const tiers = parseTiers(r.approvalTiers).length ? parseTiers(r.approvalTiers) : cfgTiers;
      const steps = stepsFromDecisions(tiers, decisions);
      const name = `${r.firstName || ''} ${r.lastName || ''}`.trim();
      list.push(legacyRequest({
        id: `transfer:${r.id}`, requestType: 'transfer', refTable: 'transfer', refId: String(r.id), tenantId,
        requesterUserId: r.submittedById ? String(r.submittedById) : null, requesterEmployeeId: r.employeeId,
        status: mapStatus(r.status, ['pending'], ['approved', 'completed'], ['rejected'], ['cancelled']),
        createdAt: iso(r.createdAt) || undefined, updatedAt: iso(r.updatedAt) || undefined,
        meta: { legacy: true, label: name ? `${name}${r.empCode ? ` (${r.empCode})` : ''}` : 'Transfer', detail: r.promotionDetails ? 'Promotion' : '' },
        steps,
      }));
    }
    const nos = await refRequestNos(db as any, tenantId, 'transfer', list.map((q) => q.refId));
    for (const q of list) out.push({ ...q, requestNo: nos.get(q.refId) || '' });
  } catch (e) { console.error('approval-requests history (legacy transfers):', e); }

  return out;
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
  // BUG_524/525 — proxies act only while the workflow allows delegation.
  const viaProxy = !isMember && reqInfo.options.allowDelegation !== false
    && (await activeProxiesFor(db as any, auth.tenantId, step.approverUserIds, reqInfo.requestType)).includes(auth.userId);
  const override = !isMember && !viaProxy && OVERRIDE_ROLES.includes(auth.role);
  if (!isMember && !viaProxy && !override) {
    return { ok: false, status: 403, error: 'You are not the approver for the current level of this request' };
  }
  // HRMS_BUG_595 — sequential chain: a later-level approver (a member only via the
  // widened hr_admin audience, or an override admin) waits for the earlier levels.
  if (!viaProxy) {
    const me = { userId: auth.userId, role: auth.role, employeeId: await employeeIdOfUser(db as unknown as Parameters<typeof employeeIdOfUser>[0], auth.userId) };
    const gate = await mayDecideEngineStep(db as unknown as Parameters<typeof mayDecideEngineStep>[0], me, reqInfo);
    if (!gate.allowed) {
      return { ok: false, status: 403, error: `This request is awaiting approval at level ${reqInfo.currentLevel}; you are assigned to level ${gate.laterLevel}. You are not an approver at this stage.` };
    }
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
  /* BUG_312 — lean decide path: the engine has committed the step + status;
     skip the enrichment lookups (subject / requester / decider names) so the
     response returns quickly. The inbox / history re-enrich on load. */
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
      // HRMS_BUG_595 — a later-level approver (listed in the current step only through
      // the widened hr_admin audience) is not served until the chain reaches their level.
      const me = { userId: auth.userId, role: auth.role, employeeId: await employeeIdOfUser(db as unknown as Parameters<typeof employeeIdOfUser>[0], auth.userId) };
      const kept: ApprovalRequestInfo[] = [];
      for (const q of requests) {
        const cur = q.steps.find((s) => s.levelNo === q.currentLevel);
        const viaProxy = !!cur && !cur.approverUserIds.includes(auth.userId) && cur.proxyUserIds.includes(auth.userId);
        const decision = viaProxy ? { allowed: true, laterLevel: null } : await mayDecideEngineStep(db as unknown as Parameters<typeof mayDecideEngineStep>[0], me, q);
        if (decision.allowed) kept.push(q);
      }
      await enrichRequests(db, kept);
      return NextResponse.json({ requests: kept }, { headers: corsHeaders() });
    }

    // Full audit trail — every request of the tenant, REQ-nnn, per-step rows (BUG_527).
    if (view === 'history') {
      // Approvers and HR / admin roles may open the audit trail; nobody else.
      const scopes = await loadUserApprovalScopes(db as any, {
        userId: auth.userId, role: auth.role, tenantId: auth.tenantId,
      });
      if (!scopes.isApprover && !ADMIN_ROLES.includes(auth.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });

      const requestType = url.searchParams.get('requestType') || undefined;
      const status = url.searchParams.get('status') || undefined;
      const limit = Math.min(300, Number(url.searchParams.get('limit')) || 100);
      let requests: ApprovalRequestInfo[] = [];
      try {
        const engineRequests = await listRequestHistory(db as any, auth.tenantId, { limit: 200 });
        // BUG_527 — the legacy lifecycle records join the same list so the
        // history shows EVERY request, not only engine-driven transfers.
        const legacy = await legacyHistory(db as any, auth.tenantId);
        requests = [...engineRequests, ...legacy];
        if (requestType) requests = requests.filter((q) => q.requestType === requestType);
        if (status) requests = requests.filter((q) => q.status === status);
        requests.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        requests = requests.slice(0, limit);
        await enrichRequests(db, requests);
      } catch (e) {
        console.error('approval-requests history error:', e);
        requests = [];
      }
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
        || (q.options.allowDelegation !== false && cur ? (await activeProxiesFor(db as any, auth.tenantId, cur.approverUserIds, q.requestType)).includes(auth.userId) : false);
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
