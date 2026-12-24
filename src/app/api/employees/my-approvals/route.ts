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
 *
 * Every type the caller receives in `types` is exactly the set they may act on.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { APPROVAL_WORKFLOW_TYPES, loadUserApprovalScopes } from '@/lib/approvalScopes';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
// BUG_523 — the sequential approval engine feeds the reviewer inbox too.
import { listPendingForApprover, getRequestByNo, decideApprovalStep, type ApprovalRequestInfo } from '@/lib/approvalEngine';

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

const NOT_ADMIN_EDIT = { reason: { not: { startsWith: 'Admin edit via' } } };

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

const ENGINE_TYPE_LABELS: Record<string, string> = {
  transfer: 'Transfer',
  update_profile: 'Profile Update',
  probation_confirmation: 'Probation Confirmation',
  termination: 'Termination',
  resignation: 'Resignation',
  employee_activation: 'Employee Activation',
};

const UPDATE_REQUEST_REF_TABLES = ['employeeupdaterequest', 'employee_update_request', 'update_request', 'update-request', 'employeeupdaterequests'];

/** Resolve subject labels from the business rows — never raw ids or JSON. */
async function enrichEngineRequests(db: any, requests: ApprovalRequestInfo[]): Promise<void> {
  const userIds = new Set<string>();
  for (const q of requests) if (q.requesterUserId) userIds.add(q.requesterUserId);
  const byId = new Map<string, string>();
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
    (q as any).typeLabel = ENGINE_TYPE_LABELS[q.requestType] || q.requestType;
    (q as any).requesterName = q.requesterUserId ? (byId.get(q.requesterUserId) || null) : null;
  }
}

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const scopes = await loadUserApprovalScopes(db, {
      userId: auth.userId,
      role: auth.role,
      tenantId: auth.tenantId,
    });

    const types = scopes.override
      ? APPROVAL_WORKFLOW_TYPES
      : APPROVAL_WORKFLOW_TYPES.filter((t) => scopes.staticTypes.includes(t.type) || scopes.managerTypes.includes(t.type));

    if (!scopes.isApprover) {
      return NextResponse.json({ allowed: false, override: false, types: [] }, { headers: corsHeaders() });
    }

    const me = auth.userId;
    const myEmpId = scopes.employeeId;
    const isStatic = (t: string) => scopes.staticTypes.includes(t);
    const isManager = (t: string) => scopes.managerTypes.includes(t);

    const payload: Record<string, unknown> = {
      allowed: true,
      override: scopes.override,
      scopes: { staticTypes: scopes.staticTypes, managerTypes: scopes.managerTypes, employeeId: myEmpId },
      types: types.map(({ type, label, apiType }) => ({ type, label, apiType })),
    };

    // ─── Profile Update requests (approval steps bound at creation) ─────────
    try {
      let requests: any[] = [];
      if (scopes.override) {
        requests = await db.employeeUpdateRequest.findMany({
          where: { ...NOT_ADMIN_EDIT },
          include: {
            employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true, department: { select: { name: true } } } },
            approvalSteps: { orderBy: { tier: 'asc' } },
          },
          orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
          take: 150,
        });
      } else {
        const mySteps = await (db as any).employeeUpdateApprovalStep?.findMany({
          where: { approverUserId: me },
          select: { updateRequestId: true, status: true },
          take: 400,
        }) || [];
        const pendingIds = [...new Set(mySteps.filter((s: { status: string }) => s.status === 'pending').map((s: { updateRequestId: string }) => s.updateRequestId))];
        const decidedIds = [...new Set(mySteps.filter((s: { status: string }) => s.status !== 'pending').map((s: { updateRequestId: string }) => s.updateRequestId))];
        const include = {
          employee: { select: { id: true, firstName: true, lastName: true, employeeId: true, email: true, department: { select: { name: true } } } },
          approvalSteps: { orderBy: { tier: 'asc' } as const },
        };
        const [pendingRows, decidedRows] = await Promise.all([
          pendingIds.length ? db.employeeUpdateRequest.findMany({ where: { id: { in: pendingIds }, status: 'pending', ...NOT_ADMIN_EDIT }, include, orderBy: { createdAt: 'desc' }, take: 100 }) : Promise.resolve([]),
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
            return pend.length > 0 && pend[0].approverUserId === me;
          });
      }
      payload.updateRequests = requests;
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

    // Termination
    payload.terminations = await (async () => {
      if (!isStatic('termination') && !isManager('termination') && !scopes.override) return [];
      try {
        const sql = `SELECT r.*, ${nameCols} FROM "Termination" r ${empJoin}
          WHERE ${queueCondition('termination', `'pending'`)}
             OR ${completedCondition(`'approved','rejected','completed','processing'`)}
          ORDER BY r."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        return rows
          .map((r) => ({
            ...r,
            employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
            employeeCode: r.empCode || '—',
            currentTierIndex: currentTierOf(r.approvalHistory),
          }))
          .filter((r) => scopes.override || r.status === 'pending' || decidedByMe(r.approvalHistory, me));
      } catch { return []; }
    })();

    // Resignation
    payload.resignations = await (async () => {
      if (!isStatic('resignation') && !isManager('resignation') && !scopes.override) return [];
      try {
        const sql = `SELECT r.*, ${nameCols} FROM "Resignation" r ${empJoin}
          WHERE ${queueCondition('resignation', `'pending','pending_approval'`)}
             OR ${completedCondition(`'approved','rejected','cancelled'`)}
          ORDER BY r."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        return rows
          .map((r) => ({
            ...r,
            employeeName: r.employeeName || `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
            employeeCode: r.employeeCode || r.empCode || '—',
            currentTierIndex: currentTierOf(r.approvalHistory),
          }))
          .filter((r) => scopes.override || r.status === 'pending' || r.status === 'pending_approval' || decidedByMe(r.approvalHistory, me));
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
        return rows
          .map((r) => ({
            ...r,
            employeeName: `${r.empFirstName || ''} ${r.empLastName || ''}`.trim() || 'Unknown',
            employeeCode: r.empCode || '—',
            currentDepartment: r.fromDepartmentName || '—',
            newDepartment: r.toDepartmentName || '—',
            newDesignation: r.toDesignationTitle || '—',
            currentTierIndex: currentTierOf(r.approvalHistory),
          }))
          .filter((r) => scopes.override || r.status === 'pending' || decidedByMe(r.approvalHistory, me));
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
        const sql = `SELECT pr.*, ${nameCols}, d."name" AS "deptName", des."title" AS "desgTitle"
          FROM "PerformanceReview" pr
          ${empJoin}
          LEFT JOIN "Department" d ON d."id" = e."departmentId"
          LEFT JOIN "Designation" des ON des."id" = e."designationId"
          WHERE ${whereParts.join(' AND ')}
          ORDER BY pr."createdAt" DESC LIMIT 150`;
        const rows = await db.$queryRawUnsafe(sql) as any[];
        return rows
          .map((r) => {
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
            const tierDecisions = Array.isArray(probationData.tierDecisions) ? probationData.tierDecisions : [];
            const acted = tierDecisions.some((d: { by?: string }) => d?.by === me);
            const pendingStatuses = ['pending', 'in_progress'];
            if (!scopes.override && !pendingStatuses.includes(String(r.status)) && !acted) return null;
            return {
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
              currentTierIndex: Number(probationData.tierIndex) || tierDecisions.length || 0,
            };
          })
          .filter(Boolean);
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
        return out;
      } catch { return []; }
    })();

    // ─── Sequential approval engine requests (BUG_523) ───────────────
    // Requests waiting at their CURRENT level for this user (direct approver
    // or active proxy). Merged into the payload as `engineRequests`; the page
    // decides them through POST /api/employees/approval-requests. The existing
    // scope=inbox behaviour above is untouched.
    try {
      if (auth.tenantId) {
        const enginePending = await listPendingForApprover(db as any, auth.tenantId, me);
        await enrichEngineRequests(db, enginePending);
        payload.engineRequests = enginePending;
      } else {
        payload.engineRequests = [];
      }
    } catch (e) {
      console.error('my-approvals engine inbox error:', e);
      payload.engineRequests = [];
    }

    return NextResponse.json(payload, { headers: corsHeaders() });
  } catch (error) {
    console.error('my-approvals GET error:', error);
    return NextResponse.json({ allowed: false, override: false, types: [], error: 'Failed to load approvals' }, { status: 500, headers: corsHeaders() });
  }
}

/* ─── POST — decide an engine-driven approval request (BUG_523) ────────
 * Same contract as POST /api/employees/approval-requests (the canonical route
 * the page calls): verifies the caller is the current-level approver, an
 * active proxy of one, or an override admin, then lets the engine advance the
 * chain (approve → next level or finish; reject → chain stops).
 */
const OVERRIDE_ROLES_DECIDE = ['super_admin', 'tenant_admin', 'ceo'];

async function isActiveProxyForDecide(db: any, tenantId: string, principalIds: string[], requestType: string, proxyUserId: string): Promise<boolean> {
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
    const viaProxy = !isMember && await isActiveProxyForDecide(db, auth.tenantId, step.approverUserIds, reqInfo.requestType, auth.userId);
    const override = !isMember && !viaProxy && OVERRIDE_ROLES_DECIDE.includes(auth.role);
    if (!isMember && !viaProxy && !override) {
      return NextResponse.json({ ok: false, error: 'You are not the approver for the current level of this request' }, { status: 403, headers: corsHeaders() });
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
    const enriched: ApprovalRequestInfo[] = [result.request];
    await enrichEngineRequests(db, enriched);
    const r = enriched[0];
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
