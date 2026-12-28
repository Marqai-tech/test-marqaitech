import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { processActivationApproval, writeAuditLog, createActivationApprovalChain } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';

// §9.2 — GET the activation approval chain for an employee
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id: employeeId } = await params;
    const db = await getDb(request);
    await ensureSchemaSynced();

    const [approvals, employee, history] = await Promise.all([
      db.employeeActivationApproval.findMany({
        where: { employeeId },
        orderBy: { tier: 'asc' },
      }),
      db.employee.findUnique({
        where: { id: employeeId },
        select: {
          id: true,
          employeeId: true,
          firstName: true,
          lastName: true,
          email: true,
          personalEmail: true,
          // BUG_473 — mobile + invitation date for the Employee Summary card.
          phone: true,
          credentialsInvitedAt: true,
          dateOfJoining: true,
          lifecycleStatus: true,
          activatedAt: true,
          onboardingCompletedAt: true,
          department: { select: { name: true } },
          // BUG_473 — Designation has NO `name` column (only `title`); the old
          // `select: { name: true }` threw a Prisma validation error, this GET
          // answered 500 and the summary lost its email / manager / timeline.
          designation: { select: { title: true } },
          reportingManager: { select: { id: true, firstName: true, lastName: true, email: true } },
        },
      }),
      db.employeeLifecycleHistory.findMany({
        where: { employeeId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    return NextResponse.json({
      employee,
      approvals,
      lifecycleHistory: history,
      currentTierPending: approvals.find((a) => a.status === 'pending')?.tier || null,
      allApproved: approvals.length > 0 && approvals.every((a) => a.status === 'approved'),
      anyRejected: approvals.some((a) => a.status === 'rejected'),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[activation GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §9.2 — PATCH: approve / reject / send_back an activation approval tier
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'manager', 'ceo', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const { id: employeeId } = await params;
    const body = await request.json();
    const { tier, action, comments, actorName } = body as {
      tier: number;
      action: 'approve' | 'reject' | 'send_back';
      comments?: string;
      actorName?: string;
    };

    if (!tier || !action) {
      return NextResponse.json({ error: 'Missing tier or action' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    // If the approval chain hasn't been created yet, create it now.
    // BUG_513 — when the activation workflow is not configured the chain is
    // NOT auto-created with a silent HR fallback: the decision 409s instead.
    const existing = await db.employeeActivationApproval.findMany({ where: { employeeId } });
    if (existing.length === 0 && auth.tenantId) {
      const created = await createActivationApprovalChain(db, employeeId, auth.tenantId);
      if (!created) {
        return NextResponse.json({ error: 'Activation workflow is not configured - set it up in Approval Workflow Settings' }, { status: 409 });
      }
    }

    // BUG_513 — per-tier assignment gate: only the resolved approver of the
    // CURRENT tier (or the super_admin/tenant_admin/ceo override audience,
    // matching gateLifecycleDecision in approvalScopes.ts) may act on it.
    const tierRow = existing.find((a) => a.tier === tier) || null;
    if (tierRow && tierRow.status === 'pending') {
      const isOverride = ['super_admin', 'tenant_admin', 'ceo'].includes(auth.role);
      if (!isOverride) {
        let inAudience = false;
        let tierLabel = tierRow.approverName || 'the configured approver';
        try {
          const resolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, {
            approverType: tierRow.approverType as WorkflowTier['approverType'],
            approverUserId: tierRow.approverUserId,
            approverName: tierRow.approverName,
          }, employeeId);
          inAudience = (resolved.userIds || []).includes(auth.userId);
          tierLabel = resolved.label || tierLabel;
        } catch { /* unresolvable tier → not allowed */ }
        if (!inAudience) {
          return NextResponse.json({ error: `Tier ${tier} is awaiting approval from: ${tierLabel}. You are not an approver at this stage.` }, { status: 403 });
        }
      }
    }

    const result = await processActivationApproval(db, employeeId, tier, action, {
      actorUserId: auth.userId,
      actorName: actorName || auth.email || null,
      comments: comments || null,
    });

    await writeAuditLog(db, {
      userId: auth.userId,
      action: `EMPLOYEE_ACTIVATION_${action.toUpperCase()}`,
      module: 'employees',
      details: `Activation ${action} on tier ${tier}${result.activated ? ' — employee activated' : ''}`,
      targetEmployeeId: employeeId,
      reason: comments || null,
      approvalStatus: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'needs_correction',
    });

    return NextResponse.json({
      ok: true,
      activated: result.activated,
      message: result.activated
        ? 'Employee activated — ESS access enabled'
        : `Tier ${tier} ${action}d`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[activation PATCH] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
