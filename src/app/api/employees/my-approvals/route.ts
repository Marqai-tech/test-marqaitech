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

    return NextResponse.json(payload, { headers: corsHeaders() });
  } catch (error) {
    console.error('my-approvals GET error:', error);
    return NextResponse.json({ allowed: false, override: false, types: [], error: 'Failed to load approvals' }, { status: 500, headers: corsHeaders() });
  }
}
