import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { processActivationApproval, writeAuditLog, createActivationApprovalChain } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';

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
          lifecycleStatus: true,
          activatedAt: true,
          onboardingCompletedAt: true,
          department: { select: { name: true } },
          designation: { select: { name: true } },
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

    // If the approval chain hasn't been created yet, create it now
    const existing = await db.employeeActivationApproval.findMany({ where: { employeeId } });
    if (existing.length === 0 && auth.tenantId) {
      await createActivationApprovalChain(db, employeeId, auth.tenantId);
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
