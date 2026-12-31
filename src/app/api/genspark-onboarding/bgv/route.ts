/**
 * /api/genspark-onboarding/bgv — REAL "BGV Result" data for the
 * Pre Boarding & Onboarding module's onboarding BGV screen.
 *
 * The user-required onboarding BGV workflow:
 *   Preboarding: documents reviewed/verified by HR → ONLY then BGV initiation
 *   (gated server-side in /api/bgv/initiate — only approved documents can be
 *   shared with the vendor). HR creates the login credentials; the candidate
 *   logs into HRMS; preboarding hands off to onboarding.
 *   Onboarding: this screen waits for the vendor's BGV result —
 *     · passed   → nothing to do, onboarding continues normally;
 *     · in progress / pending → visible, waiting, never blocks onboarding;
 *     · failed  → HR requests "On hold" and/or "Revoke credentials".
 *
 * QA onboarding 5.11 — BGV Result approval workflow:
 *   Hold / Revoke are BUSINESS approval requests. HR raises the request; it
 *   stays PENDING until the designated approver (configured in
 *   /recruitment/workflow-config → BGV Action Approval) reviews it; only the
 *   final tier's approval applies the effect. The routing is configurable in
 *   Settings; when the chain is disabled HR Admin acts directly (legacy).
 *
 * GET  → every onboarding candidate with resolved BGV result, docs summary,
 *        portal access state, audit trail, the pending approval requests,
 *        the configured approval routing, and the viewer's rights.
 *
 * POST actions:
 *   { employeeId, action: 'hold'|'revoke_credentials', reason }
 *     · approval chain ENABLED  → creates a PENDING request (status='pending',
 *       currentTier=1), notifies the tier-1 approvers, NO immediate effect.
 *     · approval chain DISABLED → applies directly (legacy behavior).
 *   { employeeId, action: 'resume'|'restore_credentials', reason }  → direct
 *     HR remediation (undo), unchanged.
 *   { requestId, action: 'approve_request', decisionReason? }  → approver at
 *     the current tier advances the request; the final tier APPLIES the effect.
 *   { requestId, action: 'reject_request', decisionReason }  → approver
 *     rejects; request stays in the history as rejected.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  ensureOnboarding2Schema,
  canViewOnb2Module,
  canPerformBgvAccessAction,
  ONB2_HR_ADMIN_ROLES,
  resolveBgvForEmployees,
  type Onb2EmployeeRow,
} from '@/lib/onboarding2';
import { resolveBgvActionConfig, type BgvActionApprovalConfig, type RequisitionApprovalTier } from '@/lib/recruitment-workflow';
import { createNotification, sendNotificationEmail } from '@/lib/notifications';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

type Decoded = { userId?: string; role?: string; tenantId?: string; email?: string };

/** The tenant-scoped Prisma client (inferred — keeps full method typing). */
type TenantDb = Awaited<ReturnType<typeof getDb>>;
type BgvActionRow = Awaited<ReturnType<TenantDb['onboarding2BgvAction']['findMany']>>[number];

/** The onboarding population (mirrors /api/genspark-onboarding/state): active
 *  employees who came through preboarding (preboardingCandidateId) or have
 *  onboarding work (OnboardingTask rows). */
const POPULATION_SQL = `
  SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."email",
         e."dateOfJoining", e."onboardingStatus", e."credentialsStatus", e."userId",
         e."preboardingCandidateId" AS "pbcId",
         d."name" AS "dept", dg."title" AS "title"
    FROM "Employee" e
    LEFT JOIN "Department" d ON d."id" = e."departmentId"
    LEFT JOIN "Designation" dg ON dg."id" = e."designationId"
   WHERE e."status" = 'active'
     AND ( e."preboardingCandidateId" IS NOT NULL
           OR EXISTS (SELECT 1 FROM "OnboardingTask" t WHERE t."employeeId" = e."id") )
   ORDER BY e."dateOfJoining" ASC NULLS LAST
   LIMIT 400`;

// ── Approver resolution for the bgv_action chain (mirrors requisition tiers) ──
// (Schema guard note: the Onboarding2BgvAction approval-workflow columns are
// ensured by ensureOnboarding2Schema() in src/lib/onboarding2.ts, called at the
// top of both handlers below.)

function rolesForBgvTier(tier: RequisitionApprovalTier): string[] {
  switch (tier.approverType) {
    case 'hr_admin': return ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];
    case 'finance': return ['super_admin', 'tenant_admin', 'ceo', 'admin', 'finance_admin', 'finance'];
    case 'tenant_admin': return ['super_admin', 'tenant_admin'];
    case 'ceo': return ['super_admin', 'ceo'];
    case 'department_head':
    case 'reporting_manager': return ['super_admin', 'tenant_admin', 'admin', 'hr_admin', 'company_hr_admin'];
    default: return [];
  }
}

/** Concrete approver users for a tier (for notifications + display). */
async function resolveBgvTierUsers(db: TenantDb, tenantId: string, tier: RequisitionApprovalTier) {
  if (tier.approverType === 'specific_user' && tier.approverUserId) {
    const u = await db.user.findUnique({ where: { id: tier.approverUserId }, select: { id: true, name: true, email: true, status: true } }).catch(() => null);
    return u ? [u] : [];
  }
  const roles = rolesForBgvTier(tier);
  if (!roles.length) return [];
  return (await db.user.findMany({
    where: { tenantId: tenantId || undefined, role: { in: roles }, status: 'active' },
    select: { id: true, name: true, email: true },
    take: 50,
  }).catch(() => [])) as Array<{ id: string; name: string; email: string }>;
}

/** Can this user approve at the given tier right now? */
function canDecideAtTier(tier: RequisitionApprovalTier, userRole: string, userId: string): boolean {
  if (tier.approverType === 'specific_user') return tier.approverUserId === userId;
  return rolesForBgvTier(tier).includes(userRole);
}

/** Human label for an approver type (display). */
const APPROVER_TYPE_LABELS: Record<string, string> = {
  reporting_manager: 'Reporting Manager', department_head: 'Department Head',
  hr_admin: 'HR Admin', tenant_admin: 'Tenant Admin', ceo: 'CEO',
  finance: 'Finance', specific_user: 'Specific User',
};

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    if (!canViewOnb2Module(role)) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);
    const tenantId = String(decoded.tenantId || '');
    const userId = String(decoded.userId);

    type EmpRow = {
      id: string; code: string; firstName: string; lastName: string; email: string;
      dateOfJoining: string | Date | null; onboardingStatus: string | null;
      credentialsStatus: string | null; userId: string | null; pbcId: string | null;
      dept: string | null; title: string | null;
    };
    const empRows = (await db.$queryRawUnsafe(POPULATION_SQL).catch(() => [])) as EmpRow[];
    const employees = empRows.map(r => ({
      ...r,
      // POPULATION_SQL aliases the column as "pbcId" — restore the model
      // property name so resolveBgvForEmployees (which reads
      // preboardingCandidateId) can join BGV cases by candidate id.
      preboardingCandidateId: r.pbcId ?? null,
      designation: { title: r.title },
      department: { name: r.dept },
    })) as unknown as Onb2EmployeeRow[];

    const pbcIds = empRows.map(r => r.pbcId).filter(Boolean) as string[];
    const [bgvMap, docRows, actions, users, approvalCfg] = await Promise.all([
      resolveBgvForEmployees(db, employees),
      pbcIds.length
        ? db.$queryRawUnsafe(
            `SELECT "preboardingCandidateId", "status", COUNT(*)::int AS n
               FROM "OnboardingDocument"
              WHERE "preboardingCandidateId" = ANY($1::text[])
              GROUP BY "preboardingCandidateId", "status"`,
            pbcIds,
          ).catch(() => [] as Array<{ preboardingCandidateId: string; status: string; n: number }>)
        : Promise.resolve([] as Array<{ preboardingCandidateId: string; status: string; n: number }>),
      db.onboarding2BgvAction.findMany({ orderBy: { createdAt: 'desc' }, take: 300 }).catch(() => []),
      db.user.findMany({
        where: { id: { in: (empRows.map(r => r.userId).filter(Boolean) as string[]) } },
        select: { id: true, status: true },
      }).catch(() => [] as Array<{ id: string; status: string }>),
      resolveBgvActionConfig(db, tenantId, null) as Promise<BgvActionApprovalConfig>,
    ]);

    /* Document verification summary per preboarding candidate */
    const docsByPbc = new Map<string, { approved: number; submitted: number; rejected: number; total: number }>();
    for (const d of docRows as Array<{ preboardingCandidateId: string; status: string; n: number }>) {
      const cur = docsByPbc.get(d.preboardingCandidateId) || { approved: 0, submitted: 0, rejected: 0, total: 0 };
      if (d.status === 'approved' || d.status === 'verified') cur.approved += Number(d.n);
      else if (d.status === 'submitted' || d.status === 'submitted_for_review') cur.submitted += Number(d.n);
      else if (d.status === 'rejected') cur.rejected += Number(d.n);
      cur.total += Number(d.n);
      docsByPbc.set(d.preboardingCandidateId, cur);
    }

    const userStatusById = new Map(users.map(u => [u.id, u.status]));
    const actionsByEmp = new Map<string, typeof actions>();
    for (const a of actions) {
      const list = actionsByEmp.get(a.employeeId) || [];
      list.push(a);
      actionsByEmp.set(a.employeeId, list);
    }

    // Build the response from the RAW rows + the resolved BGV map.
    const cases = empRows.map((r) => {
      const bgv = bgvMap.get(r.id) || { status: 'pending' as const, source: 'none' as const, caseNumber: null, updatedAt: null };
      const userStatus = r.userId ? userStatusById.get(r.userId) || 'active' : 'active';
      const accessState = userStatus !== 'active' ? 'revoked' : (r.onboardingStatus === 'on_hold' ? 'held' : 'active');
      const docs = r.pbcId ? docsByPbc.get(r.pbcId) || { approved: 0, submitted: 0, rejected: 0, total: 0 } : { approved: 0, submitted: 0, rejected: 0, total: 0 };
      return {
        id: r.id,
        code: r.code,
        name: `${r.firstName} ${r.lastName}`.trim(),
        email: r.email,
        department: r.dept || null,
        title: r.title || null,
        joiningDate: r.dateOfJoining ? new Date(r.dateOfJoining).toISOString() : null,
        onboardingStatus: r.onboardingStatus,
        accessState,
        bgv,
        docs,
        actions: (actionsByEmp.get(r.id) || []).map(a => ({
          id: a.id,
          action: a.action,
          reason: a.reason,
          bgvStatusAtAction: a.bgvStatusAtAction,
          actorName: a.actorName,
          actorRole: a.actorRole,
          createdAt: a.createdAt.toISOString(),
          status: a.status,
          currentTier: a.currentTier,
          decidedByName: a.decidedByName,
          decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
          decisionReason: a.decisionReason,
          appliedAt: a.appliedAt ? a.appliedAt.toISOString() : null,
        })),
      };
    });

    const empById = new Map(cases.map(c => [c.id, c]));

    /* Pending approval requests (join employee details for display) */
    const pendingRows: BgvActionRow[] = actions.filter((a) => a.status === 'pending');
    const currentTierByRequest = new Map(pendingRows.map((a) => [a.id, a.currentTier || 1]));
    let canDecide = false;
    for (const a of pendingRows) {
      const tier = approvalCfg?.tiers?.[(a.currentTier || 1) - 1];
      if (tier && canDecideAtTier(tier, role, userId)) { canDecide = true; break; }
    }
    const approvalRequests = pendingRows.map((a) => {
      const c = empById.get(a.employeeId);
      const tier = approvalCfg?.tiers?.[(a.currentTier || 1) - 1];
      return {
        id: a.id,
        employeeId: a.employeeId,
        employeeName: c?.name || 'Employee',
        employeeCode: c?.code || '',
        department: c?.department || null,
        caseNumber: c?.bgv?.caseNumber || null,
        bgvStatus: a.bgvStatusAtAction,
        requestedAction: a.action,
        reason: a.reason,
        requestedBy: a.actorName,
        requestedAt: a.createdAt.toISOString(),
        currentTier: a.currentTier || 1,
        currentTierLabel: tier?.label || `Tier ${a.currentTier || 1}`,
        currentApproverType: tier ? (tier.approverType === 'specific_user' && tier.approverUserId ? 'Specific User' : APPROVER_TYPE_LABELS[tier.approverType] || tier.approverType) : '—',
      };
    });

    /* Routing summary for the header/tooltip + viewer rights */
    const approvalRouting = {
      enabled: approvalCfg?.enabled !== false,
      tiers: (approvalCfg?.tiers || []).map((t: RequisitionApprovalTier) => ({
        tier: t.tier,
        label: t.label || APPROVER_TYPE_LABELS[t.approverType] || t.approverType,
        approverType: t.approverType,
        approverUserId: t.approverUserId || null,
      })),
    };

    const stats = {
      total: cases.length,
      pending: cases.filter(c => c.bgv.status === 'pending').length,
      inProgress: cases.filter(c => c.bgv.status === 'in_progress').length,
      passed: cases.filter(c => c.bgv.status === 'passed').length,
      failed: cases.filter(c => c.bgv.status === 'failed').length,
    };

    return NextResponse.json({
      cases, stats,
      approvalRequests,
      approvalRouting,
      viewer: {
        role,
        canAct: canPerformBgvAccessAction(role),
        canDecide,
        currentTierByRequest: Object.fromEntries(currentTierByRequest),
      },
    }, { headers: CORS });
  } catch (error) {
    console.error('[genspark-onboarding/bgv] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}

/** Apply the actual hold / revoke effect to the employee (used by both the
 *  direct path and the approved-request path). */
async function applyBgvEffect(db: TenantDb, employee: { id: string; firstName: string; lastName: string; userId: string | null }, action: 'hold' | 'revoke_credentials'): Promise<string> {
  const empName = `${employee.firstName} ${employee.lastName}`.trim();
  if (action === 'hold') {
    await db.employee.update({ where: { id: employee.id }, data: { onboardingStatus: 'on_hold' } });
    return `${empName} placed on hold. Onboarding work is paused for this employee.`;
  }
  if (!employee.userId) throw Object.assign(new Error('Employee has no linked login account to revoke'), { status: 409 });
  await db.user.update({ where: { id: employee.userId }, data: { status: 'inactive' } });
  await db.employee.update({ where: { id: employee.id }, data: { credentialsStatus: 'inactive' } }).catch(() => 0);
  return `${empName}'s HRMS login credentials have been revoked. The existing login gate (User.status = inactive) blocks further sign-ins.`;
}

export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    const tenantId = String(decoded.tenantId || '');
    const actorUserId = String(decoded.userId);

    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const employeeId = String(body.employeeId || '');
    const action = String(body.action || '');
    const reason = String(body.reason || '').trim();
    const decisionReason = String(body.decisionReason || '').trim();
    const requestId = String(body.requestId || '');

    if (!['hold', 'revoke_credentials', 'resume', 'restore_credentials', 'approve_request', 'reject_request'].includes(action)) {
      return NextResponse.json({ error: 'action must be hold, revoke_credentials, resume, restore_credentials, approve_request or reject_request' }, { status: 400, headers: CORS });
    }

    const actor = await db.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
    const actorName = actor?.name || 'HR Admin';

    /* ── Approver decisions on pending requests ───────────────────── */
    if (action === 'approve_request' || action === 'reject_request') {
      if (!requestId) return NextResponse.json({ error: 'requestId is required' }, { status: 400, headers: CORS });
      if (action === 'reject_request' && !decisionReason) {
        return NextResponse.json({ error: 'A decision reason is required to reject a request' }, { status: 400, headers: CORS });
      }
      const cfg = await resolveBgvActionConfig(db, tenantId, null) as BgvActionApprovalConfig;
      const req = await db.onboarding2BgvAction.findUnique({ where: { id: requestId } });
      if (!req) return NextResponse.json({ error: 'Approval request not found' }, { status: 404, headers: CORS });
      if (req.status !== 'pending') {
        return NextResponse.json({ error: `This request is already ${req.status === 'approved' ? 'approved' : req.status}` }, { status: 409, headers: CORS });
      }
      const tierIdx = (req.currentTier || 1) - 1;
      const tier = cfg?.tiers?.[tierIdx];
      if (!tier) return NextResponse.json({ error: 'The approval chain has no tier at this level — re-raise the request' }, { status: 409, headers: CORS });
      if (!canDecideAtTier(tier, role, actorUserId)) {
        return NextResponse.json({
          error: `Only the designated approver for Tier ${req.currentTier} (${tier.label || APPROVER_TYPE_LABELS[tier.approverType] || tier.approverType}) can decide this request.`,
          code: 'NOT_TIER_APPROVER',
        }, { status: 403, headers: CORS });
      }

      const employee = await db.employee.findUnique({
        where: { id: req.employeeId },
        select: { id: true, firstName: true, lastName: true, email: true, userId: true, onboardingStatus: true, preboardingCandidateId: true },
      });
      const empName = employee ? `${employee.firstName} ${employee.lastName}`.trim() : 'Employee';
      const actionLabel = req.action === 'hold' ? 'on hold' : 'credentials revocation';

      if (action === 'reject_request') {
        await db.onboarding2BgvAction.update({
          where: { id: requestId },
          data: {
            status: 'rejected',
            decidedByUserId: actorUserId,
            decidedByName: actorName,
            decidedAt: new Date(),
            decisionReason,
          },
        });
        await db.auditLog.create({
          data: {
            userId: actorUserId,
            action: `genspark-onboarding.bgv.request_rejected`,
            module: 'onboarding',
            details: `Request ${requestId} (${req.action} for ${empName}) rejected by ${actorName}. Reason: ${decisionReason}`,
          },
        }).catch(() => 0);
        // Notify the requester (HR).
        if (req.actorUserId) {
          await createNotification({
            tenantId,
            userId: req.actorUserId,
            title: `BGV result request rejected — ${empName}`,
            message: `Your "${req.action.replace('_', ' ')}" request was rejected by ${actorName} (Tier ${req.currentTier}). Reason: ${decisionReason}`,
            type: 'warning', category: 'alert', link: '/genspark-onboarding?tab=bgv',
          }).catch(() => 0);
        }
        return NextResponse.json({ message: `Request rejected. ${empName}'s ${actionLabel} was NOT applied. The decision is recorded in the approval history.`, status: 'rejected' }, { headers: CORS });
      }

      // approve_request — advance the tier; apply on the final tier.
      const isFinalTier = tierIdx + 1 >= (cfg?.tiers?.length || 1);
      if (!isFinalTier) {
        const nextTier = tierIdx + 2;
        await db.onboarding2BgvAction.update({
          where: { id: requestId },
          data: { currentTier: nextTier },
        });
        const nextTierCfg = cfg?.tiers?.[tierIdx + 1];
        const approvers = await resolveBgvTierUsers(db, tenantId, nextTierCfg);
        for (const ap of approvers) {
          if (ap.id === actorUserId) continue;
          await createNotification({
            tenantId, userId: ap.id,
            title: `BGV result approval needed — ${empName} (Tier ${nextTier})`,
            message: `Tier ${req.currentTier} approved. Your approval is now required for the "${req.action.replace('_', ' ')}" request. Reason: ${req.reason}`,
            type: 'warning', category: 'workflow', link: '/genspark-onboarding?tab=bgv',
          }).catch(() => 0);
        }
        return NextResponse.json({
          message: `Tier ${req.currentTier} approved. The request now waits on Tier ${nextTier} (${nextTierCfg?.label || APPROVER_TYPE_LABELS[nextTierCfg?.approverType || ''] || 'approver'}).`,
          status: 'pending', currentTier: nextTier,
        }, { headers: CORS });
      }

      // Final tier — apply the effect.
      if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });
      // Re-verify the Failed gate on fresh data at decision time.
      const bgvMap = await resolveBgvForEmployees(db, [employee as unknown as Onb2EmployeeRow]);
      const bgvStatus = (bgvMap.get(employee.id) || { status: 'pending' as const }).status;
      if (bgvStatus !== 'failed') {
        await db.onboarding2BgvAction.update({
          where: { id: requestId },
          data: { status: 'rejected', decidedByUserId: actorUserId, decidedByName: actorName, decidedAt: new Date(), decisionReason: `Auto-rejected: BGV result changed to "${bgvStatus}" before approval` },
        }).catch(() => 0);
        return NextResponse.json({ error: `BGV result is now "${bgvStatus}" — the request was auto-rejected (On hold / Revoke is only available on a Failed result).`, code: 'BGV_NOT_FAILED', bgvStatus }, { status: 409, headers: CORS });
      }
      const message = await applyBgvEffect(db, employee, req.action as 'hold' | 'revoke_credentials');
      await db.onboarding2BgvAction.update({
        where: { id: requestId },
        data: {
          status: 'approved',
          decidedByUserId: actorUserId,
          decidedByName: actorName,
          decidedAt: new Date(),
          decisionReason: decisionReason || `Approved at final tier (${tier.label || 'Tier ' + (tierIdx + 1)})`,
          appliedAt: new Date(),
        },
      });
      await db.auditLog.create({
        data: {
          userId: actorUserId,
          action: `genspark-onboarding.bgv.request_approved`,
          module: 'onboarding',
          details: `Request ${requestId} (${req.action} for ${empName}) approved by ${actorName} (Tier ${req.currentTier}); effect applied.`,
        },
      }).catch(() => 0);
      // Notify the requester + the employee.
      if (req.actorUserId && req.actorUserId !== actorUserId) {
        await createNotification({
          tenantId, userId: req.actorUserId,
          title: `BGV result request approved — ${empName}`,
          message: `Your "${req.action.replace('_', ' ')}" request was approved by ${actorName}. ${message}`,
          type: 'info', category: 'system', link: '/genspark-onboarding?tab=bgv',
        }).catch(() => 0);
      }
      if (employee.userId && req.action !== 'revoke_credentials') {
        await createNotification({
          tenantId, userId: employee.userId,
          title: 'Your onboarding has been placed on hold',
          message: `Reason: ${req.reason}. Please contact HR for details.`,
          type: 'warning', category: 'system', link: '/onboarding-portal',
        }).catch(() => 0);
      }
      return NextResponse.json({ message: `Request approved and applied. ${message}`, status: 'approved' }, { headers: CORS });
    }

    /* ── HR raises / applies actions ──────────────────────────────── */
    // USER RULE: hold / revoke are requested by the RECRUITER (or HR Admin);
    // they always go through the dynamic approval chain, so recruiters may
    // raise the request but never apply it directly. Direct actions
    // (resume / restore_credentials) remain HR-Admin only.
    const isRequestAction = action === 'hold' || action === 'revoke_credentials';
    const isRecruiterActor = ['recruiter', 'recruiter_admin'].includes(role);
    const allowedToAct = canPerformBgvAccessAction(role) || (isRequestAction && isRecruiterActor);
    if (!allowedToAct) {
      return NextResponse.json({ error: 'Forbidden — only HR Admin (or Recruiter, for hold/revoke requests) can perform BGV access actions' }, { status: 403, headers: CORS });
    }
    if (!employeeId) return NextResponse.json({ error: 'employeeId is required' }, { status: 400, headers: CORS });
    if (!reason) return NextResponse.json({ error: 'A reason is required for this action' }, { status: 400, headers: CORS });

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true, firstName: true, lastName: true, email: true, userId: true,
        preboardingCandidateId: true, onboardingStatus: true,
        designation: { select: { title: true } },
      },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });

    // Fresh, server-side BGV resolution — the Failed gate cannot be bypassed.
    const bgvMap = await resolveBgvForEmployees(db, [employee as unknown as Onb2EmployeeRow]);
    const bgvStatus = (bgvMap.get(employee.id) || { status: 'pending' as const }).status;

    if ((action === 'hold' || action === 'revoke_credentials') && bgvStatus !== 'failed') {
      return NextResponse.json({
        error: `BGV status is "${bgvStatus}". On hold / Revoke credentials is only available when the vendor BGV result is Failed.`,
        code: 'BGV_NOT_FAILED',
        bgvStatus,
      }, { status: 409, headers: CORS });
    }

    const empName = `${employee.firstName} ${employee.lastName}`.trim();
    const cfg = await resolveBgvActionConfig(db, tenantId, null) as BgvActionApprovalConfig;

    /* Request path — hold / revoke go through the configured chain (5.11).
     * Recruiter-raised requests ALWAYS go through the chain (a recruiter can
     * never apply the effect directly), even when the chain is disabled for
     * HR Admins. */
    if ((action === 'hold' || action === 'revoke_credentials') && (cfg?.enabled !== false || isRecruiterActor)) {
      const open = await db.onboarding2BgvAction.findFirst({
        where: { employeeId, status: 'pending' },
      }).catch(() => null);
      if (open) {
        return NextResponse.json({
          error: `A "${open.action.replace('_', ' ')}" request for ${empName} is already pending approval (Tier ${open.currentTier}). It stays pending until the designated approver reviews it.`,
          code: 'REQUEST_ALREADY_PENDING',
        }, { status: 409, headers: CORS });
      }
      const tier1 = cfg?.tiers?.[0];
      if (!tier1) {
        return NextResponse.json({ error: 'The BGV action approval chain is enabled but has no tiers — configure it under Recruitment → Workflow Configuration → BGV Action Approval.' }, { status: 409, headers: CORS });
      }
      const requestRow = await db.onboarding2BgvAction.create({
        data: {
          tenantId: tenantId || null,
          employeeId,
          action,
          reason,
          bgvStatusAtAction: bgvStatus,
          actorUserId,
          actorName,
          actorRole: role,
          status: 'pending',
          currentTier: 1,
        },
      });
      await db.auditLog.create({
        data: {
          userId: actorUserId,
          action: `genspark-onboarding.bgv.request_raised`,
          module: 'onboarding',
          details: `HR ${actorName} requested "${action}" for ${empName} (BGV ${bgvStatus}) — pending Tier 1 (${tier1.label || APPROVER_TYPE_LABELS[tier1.approverType] || tier1.approverType}). Reason: ${reason}`,
        },
      }).catch(() => 0);
      const approvers = await resolveBgvTierUsers(db, tenantId, tier1);
      for (const ap of approvers) {
        await createNotification({
          tenantId, userId: ap.id,
          title: `BGV result approval needed — ${empName}`,
          message: `HR (${actorName}) requested "${action.replace('_', ' ')}" after a Failed vendor BGV result. Your review is required. Reason: ${reason}`,
          type: 'warning', category: 'workflow', link: '/genspark-onboarding?tab=bgv',
        }).catch(() => 0);
      }
      const tierLabel = tier1.label || APPROVER_TYPE_LABELS[tier1.approverType] || 'approver';
      return NextResponse.json({
        action: requestRow,
        status: 'pending',
        message: `Request sent for approval — it stays PENDING until the ${tierLabel} reviews it. ${approvers.length ? `${approvers.length} approver${approvers.length === 1 ? '' : 's'} notified.` : ''} Nothing is applied to ${empName} yet.`,
      }, { headers: CORS });
    }

    /* Direct path — approval chain disabled (legacy) + resume / restore. */
    let message = '';
    if (action === 'hold') {
      message = await applyBgvEffect(db, employee, 'hold');
    } else if (action === 'resume') {
      await db.employee.update({ where: { id: employeeId }, data: { onboardingStatus: 'in_progress' } });
      message = `${empName} resumed. Onboarding work continues.`;
    } else if (action === 'revoke_credentials') {
      message = await applyBgvEffect(db, employee, 'revoke_credentials');
    } else if (action === 'restore_credentials') {
      if (!employee.userId) return NextResponse.json({ error: 'Employee has no linked login account' }, { status: 409, headers: CORS });
      await db.user.update({ where: { id: employee.userId }, data: { status: 'active' } });
      await db.employee.update({ where: { id: employeeId }, data: { credentialsStatus: 'invited' } }).catch(() => 0);
      message = `${empName}'s HRMS login credentials have been restored.`;
    }

    // Audit trail — module record + the project-wide AuditLog.
    const actionRow = await db.onboarding2BgvAction.create({
      data: {
        tenantId: tenantId || null,
        employeeId,
        action,
        reason,
        bgvStatusAtAction: bgvStatus,
        actorUserId,
        actorName,
        actorRole: role,
        status: 'applied',
        appliedAt: new Date(),
      },
    });
    await db.auditLog.create({
      data: {
        userId: actorUserId,
        action: `genspark-onboarding.bgv.${action}`,
        module: 'onboarding',
        details: `Employee ${employeeId} (${empName}) · BGV ${bgvStatus} · Reason: ${reason}`,
      },
    }).catch(() => 0);

    // Notify the other HR/admin users (in-app) + the affected employee.
    const admins = await db.user.findMany({
      where: { tenantId: tenantId || undefined, role: { in: ONB2_HR_ADMIN_ROLES }, status: 'active', id: { not: actorUserId } },
      select: { id: true, email: true },
      take: 50,
    }).catch(() => [] as Array<{ id: string; email: string }>);
    const actionLabel = action === 'hold' ? 'placed on hold'
      : action === 'resume' ? 'resumed'
      : action === 'revoke_credentials' ? 'credentials revoked'
      : 'credentials restored';
    for (const admin of admins) {
      await createNotification({
        tenantId,
        userId: admin.id,
        title: `Onboarding: ${empName} ${actionLabel}`,
        message: `BGV status: ${bgvStatus}. Reason: ${reason}. Action by ${actorName}.`,
        type: action === 'hold' || action === 'revoke_credentials' ? 'warning' : 'info',
        category: 'alert',
        link: '/genspark-onboarding?tab=bgv',
      }).catch(() => 0);
    }
    if (employee.userId && action !== 'revoke_credentials') {
      await createNotification({
        tenantId,
        userId: employee.userId,
        title: action === 'hold' ? 'Your onboarding has been placed on hold'
          : action === 'resume' ? 'Your onboarding has resumed'
          : 'Your HRMS login credentials have been restored',
        message: action === 'hold' ? `Reason: ${reason}. Please contact HR for details.` : 'You can continue your onboarding journey.',
        type: action === 'hold' ? 'warning' : 'info',
        category: 'system',
        link: '/onboarding-portal',
      }).catch(() => 0);
    }
    if (employee.email) {
      const rows: Array<[string, string]> = [
        ['Employee', `${empName}${employee.designation?.title ? ` (${employee.designation.title})` : ''}`],
        ['Action', actionLabel],
        ['BGV status', bgvStatus],
        ['Reason', reason],
        ['Action by', `${actorName} (HR)`],
      ];
      const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
        <h2 style="font-size:16px;color:#0f172a">Onboarding update for ${empName}</h2>
        <p style="font-size:13px;color:#475569">${action === 'hold' ? 'Your onboarding has been placed on hold pending BGV review. Please contact HR.' : 'An update was applied to your onboarding record.'}</p>
        <table style="width:100%;border-collapse:collapse;margin-top:12px">${rows.map(([k, v]) => `<tr><td style="padding:7px 10px;background:#f1f5f9;font-size:11px;font-weight:700;color:#334155;width:140px">${k}</td><td style="padding:7px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a">${v}</td></tr>`).join('')}</table>
      </div>`;
      await sendNotificationEmail(db, tenantId, null, employee.email, `Onboarding update · ${empName}`, html).catch(() => 0);
    }

    return NextResponse.json({ action: actionRow, message, bgvStatus }, { headers: CORS });
  } catch (error) {
    const err = error as { status?: number; message?: string };
    if (err?.status && err?.message) {
      return NextResponse.json({ error: err.message }, { status: err.status, headers: CORS });
    }
    console.error('[genspark-onboarding/bgv] POST failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
