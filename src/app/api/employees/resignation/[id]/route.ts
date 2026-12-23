/**
 * §11.3 / §11.4 — Resignation approval chain + tracking.
 *
 *   PATCH /api/employees/resignation/[id]
 *     { action: 'approve', comments }  — current-tier approver (or admin)
 *     { action: 'reject', comments }   — any tier approver (or admin) — reason required
 *     { action: 'cancel' }             — employee self-withdrawal
 *
 * §11.3 — The approval chain is read from EmployeeWorkflowConfig (workflowType =
 * 'resignation').  Each tier must approve in sequence before the resignation is
 * finalized.
 *
 * §11.4 — Per the Functional Document: "The employee's employment status
 * should NOT automatically change to Exited merely because a resignation
 * request is submitted."  We no longer set Employee.status='resigned' on
 * approval — the final exit process follows the company's configured
 * separation workflow.  We only record the approval decision.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getAuthInfo } from '@/lib/companyScope';
import { sanitizeMultiLineText } from '@/lib/sanitize';
import { createNotification } from '@/lib/notifications';
import { writeAuditLog, transitionLifecycle } from '@/lib/employee-lifecycle';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
import { ensureSchemaSynced } from '@/lib/schema-sync';

interface ResignationRow {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  designation: string;
  resignationDate: string | Date;
  lastWorkingDate: string | Date | null;
  reasonCategory: string;
  detailedReason: string;
  noticePeriodDays: number;
  status: string;
  submittedById: string;
  approvedById: string | null;
  approvedAt: Date | null;
  rejectionReason: string | null;
  decisionDate: Date | null;
  approvalHistory: unknown;
  notificationHistory: unknown;
  surveyAnswers: unknown;
  personalEmail: string | null;
  personalPhone: string | null;
  attachmentName: string | null;
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureSchemaSynced();
    const auth = await getAuthInfo(request);
    if (!auth) {
      // Fallback to the legacy token check for backward compat
      const token = getTokenFromHeaders(request);
      const decoded = token ? await verifyToken(token) : null;
      if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { id } = await context.params;
    const body = await request.json();
    const action = String(body.action || '').toLowerCase();
    const comments = sanitizeMultiLineText(body.comments || body.rejectionReason, 2000);

    if (!['approve', 'reject', 'cancel'].includes(action)) {
      return NextResponse.json({ error: 'Action must be approve, reject, or cancel.' }, { status: 400 });
    }
    if (action === 'reject' && !comments) {
      return NextResponse.json({ error: 'A rejection reason is required.' }, { status: 400 });
    }

    const rows = await db.$queryRawUnsafe(`SELECT * FROM "Resignation" WHERE "id"=$1 LIMIT 1`, id) as ResignationRow[];
    const resignation = rows[0];
    if (!resignation) return NextResponse.json({ error: 'Resignation request not found.' }, { status: 404 });

    // 'cancel' — employee self-withdrawal
    if (action === 'cancel') {
      const empRows = await db.$queryRawUnsafe(`SELECT "userId" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null }>;
      if (!empRows[0] || empRows[0].userId !== auth?.userId) {
        return NextResponse.json({ error: 'You can only cancel your own resignation request.' }, { status: 403 });
      }
    }

    if (!['pending', 'pending_approval'].includes(resignation.status)) {
      return NextResponse.json({ error: `Resignation request is already ${resignation.status}.` }, { status: 409 });
    }

    const actorId = auth?.userId || '';
    const isAdmin = auth ? ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'].includes(auth.role) : false;
    const decisionDate = new Date();
    const history = Array.isArray(resignation.approvalHistory) ? resignation.approvalHistory : [];
    history.push({ action, actorId, comments: comments || null, decisionDate: decisionDate.toISOString() });

    // ─── §11.3 — Load the configurable resignation approval workflow ───
    let tiers: { approverType: string; approverUserId?: string; employeeId?: string; employeeName?: string; approverName?: string }[] = [];
    if (auth?.tenantId) {
      const config = await db.employeeWorkflowConfig.findFirst({
        where: { tenantId: auth.tenantId, workflowType: 'resignation', isActive: true },
      });
      if (config?.config) {
        try {
          const parsed = JSON.parse(config.config);
          tiers = (parsed.tiers || []).map((t: { approverType: string; approverUserId?: string; employeeId?: string; employeeName?: string; approverName?: string }) => ({
            approverType: t.approverType,
            approverUserId: t.approverUserId,
            employeeId: t.employeeId,
            employeeName: t.employeeName,
            approverName: t.approverName,
          }));
        } catch { /* fall through to single-step */ }
      }
    }

    // If no workflow config exists, default to a single-tier HR approval
    if (tiers.length === 0) {
      tiers = [{ approverType: 'hr_admin' }];
    }

    // Determine the current tier from the approval history (count prior approvals)
    const priorApprovals = history.filter((h: unknown) => {
      const entry = h as { action?: string };
      return entry?.action === 'approve';
    }).length;
    const currentTierIndex = priorApprovals; // 0-indexed
    const currentTier = tiers[currentTierIndex];

    // ─── Dynamic approver gate — only the CURRENT tier's resolved approver
    // (or the super_admin/tenant_admin/ceo override audience) may decide.
    // Without this check any authenticated user could approve/reject.
    let tierApproverIds: string[] = [];
    let tierLabel = String(currentTier?.approverName || 'the configured approver');
    try {
      const resolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, currentTier as WorkflowTier, resignation.employeeId);
      tierApproverIds = resolved.userIds || [];
      tierLabel = resolved.label || tierLabel;
    } catch { /* role fallback below */ }
    const isOverrideAudience = auth ? ['super_admin', 'tenant_admin', 'ceo'].includes(auth.role) : false;
    if (action !== 'cancel' && !isOverrideAudience && !tierApproverIds.includes(actorId)) {
      return NextResponse.json({ error: `This resignation is awaiting approval from: ${tierLabel}. You are not an approver at this stage.` }, { status: 403 });
    }

    // ─── Cancel ───
    if (action === 'cancel') {
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "status"='cancelled',"rejectionReason"=$1,"approvalHistory"=$2::jsonb,"updatedAt"=NOW() WHERE "id"=$3`,
        comments || 'Withdrawn by employee',
        JSON.stringify(history),
        id,
      );
      await writeAuditLog(db, {
        userId: actorId,
        action: 'CANCEL_RESIGNATION_REQUEST',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, comments }),
        targetEmployeeId: resignation.employeeId,
        reason: comments || null,
        approvalStatus: 'cancelled',
      });
      return NextResponse.json({ success: true, status: 'cancelled', decisionDate });
    }

    // ─── Reject ───
    if (action === 'reject') {
      const status = 'rejected';
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "status"=$1,"approvedById"=$2,"approvedAt"=$3,"decisionDate"=$3,"rejectionReason"=$4,"approvalHistory"=$5::jsonb,"updatedAt"=NOW() WHERE "id"=$6`,
        status, actorId, decisionDate, comments, JSON.stringify(history), id,
      );
      // §11.4 — Do NOT change Employee.status.  The doc explicitly says employment
      // status should not auto-change on resignation submission or rejection.
      const empRows = await db.$queryRawUnsafe(`SELECT "userId","email" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null; email: string }>;
      const recipient = empRows[0];
      let notification = null;
      if (recipient) {
        notification = await createNotification({
          tenantId: auth?.tenantId || '',
          userId: recipient.userId,
          title: 'Resignation Rejected',
          message: `Your resignation was rejected. Reason: ${comments}`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => null);
      }
      await writeAuditLog(db, {
        userId: actorId,
        action: 'REJECT_RESIGNATION_REQUEST',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, comments, decisionDate, tier: currentTierIndex + 1 }),
        targetEmployeeId: resignation.employeeId,
        reason: comments,
        approvalStatus: 'rejected',
      });
      return NextResponse.json({ success: true, status, decisionDate, rejectionReason: comments, notification });
    }

    // ─── Approve ───
    // Check if there are more tiers to go
    const isFinalTier = currentTierIndex >= tiers.length - 1;

    if (isFinalTier || isAdmin) {
      // Final approval
      const status = 'approved';
      await db.$executeRawUnsafe(
        `UPDATE "Resignation" SET "status"=$1,"approvedById"=$2,"approvedAt"=$3,"decisionDate"=$3,"approvalHistory"=$4::jsonb,"updatedAt"=NOW() WHERE "id"=$5`,
        status, actorId, decisionDate, JSON.stringify(history), id,
      );

      // §11.4 — Do NOT auto-change Employee.status to 'resigned'.
      // The final exit process follows the company's configured separation workflow.
      // We only record the approval decision + optionally transition lifecycle.
      try {
        await transitionLifecycle(db, resignation.employeeId, 'exited', {
          actorUserId: actorId,
          actorName: auth?.email || null,
          reason: 'Resignation approved — final exit pending separation workflow',
          remarks: comments || null,
        });
      } catch {
        // Non-fatal — employee might not be in a state that allows this transition
      }

      const empRows = await db.$queryRawUnsafe(`SELECT "userId","email" FROM "Employee" WHERE "id"=$1 LIMIT 1`, resignation.employeeId) as Array<{ userId: string | null; email: string }>;
      const recipient = empRows[0];
      let notification = null;
      if (recipient) {
        notification = await createNotification({
          tenantId: auth?.tenantId || '',
          userId: recipient.userId,
          title: 'Resignation Approved',
          message: `Your resignation was approved. Last working date: ${resignation.lastWorkingDate ? new Date(resignation.lastWorkingDate).toLocaleDateString('en-IN') : 'TBD'}.`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => null);
      }
      await writeAuditLog(db, {
        userId: actorId,
        action: 'APPROVE_RESIGNATION_REQUEST',
        module: 'employees',
        details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, comments, decisionDate, tier: currentTierIndex + 1, finalTier: true }),
        targetEmployeeId: resignation.employeeId,
        reason: comments || null,
        approvalStatus: 'approved',
      });
      return NextResponse.json({ success: true, status, decisionDate, notification, finalized: true });
    }

    // Intermediate tier approval — advance to next tier, keep status as pending_approval
    await db.$executeRawUnsafe(
      `UPDATE "Resignation" SET "status"='pending_approval',"approvalHistory"=$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`,
      JSON.stringify(history), id,
    );

    // Notify the next-tier approver
    const nextTier = tiers[currentTierIndex + 1];
    try {
      const nextResolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, nextTier as WorkflowTier, resignation.employeeId);
      for (const uid of nextResolved.userIds) {
        await createNotification({
          tenantId: auth?.tenantId || '',
          userId: uid,
          title: 'Resignation approval required',
          message: `Resignation request from ${resignation.employeeName} (${resignation.employeeCode}) requires your approval (Tier ${currentTierIndex + 2}).`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => null);
      }
    } catch { /* notification is best-effort */ }

    await writeAuditLog(db, {
      userId: actorId,
      action: 'APPROVE_RESIGNATION_TIER',
      module: 'employees',
      details: JSON.stringify({ resignationId: id, employeeId: resignation.employeeId, comments, decisionDate, tier: currentTierIndex + 1, advancedTo: currentTierIndex + 2 }),
      targetEmployeeId: resignation.employeeId,
      reason: comments || null,
      approvalStatus: 'pending',
    });

    return NextResponse.json({
      success: true,
      status: 'pending_approval',
      decisionDate,
      finalized: false,
      message: `Approved — advanced to Tier ${currentTierIndex + 2}`,
    });
  } catch (error) {
    console.error('Resignation decision error:', error);
    return NextResponse.json({ error: 'Failed to process resignation decision' }, { status: 500 });
  }
}
