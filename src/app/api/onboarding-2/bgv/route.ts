/**
 * /api/onboarding-2/bgv — BGV Cases (screen 5).
 *
 * BGV is a PARALLEL process: pending/in-progress checks never block routine
 * onboarding work — this screen is visibility + the failed-case HR actions.
 *
 * GET → every Onboarding 2 employee with resolved BGV status (BgvRequest by
 *       preboardingCandidateId/email, falling back to the preboarding
 *       record), portal access state, and the audit history of access
 *       actions. Visible to HR (all) + IT Admin (view only).
 *
 * POST { employeeId, action: 'hold'|'revoke_portal'|'resume'|'restore_portal', reason }
 *   - ONLY HR Admin tier (super_admin/tenant_admin/ceo/admin) may act.
 *   - 'hold' / 'revoke_portal' REQUIRE the resolved BGV status to be FAILED.
 *     The check runs server-side on fresh data — a crafted request with any
 *     other status gets 409 and no state change.
 *   - 'reason' is mandatory and is stored with actor, role and timestamp in
 *     Onboarding2BgvAction + the project-wide AuditLog.
 *   - Effects reuse existing mechanisms: hold → Employee.onboardingStatus
 *     'on_hold'; revoke → the existing User.status = 'inactive' gate that
 *     blocks login. No parallel auth system.
 *   - HR/admin users and the affected employee are notified (in-app + email).
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  ensureOnboarding2Schema,
  canViewOnb2Module,
  canPerformBgvAccessAction,
  ONB2_HR_ADMIN_ROLES,
  onboarding2EmployeeWhere,
  ONB2_EMPLOYEE_SELECT,
  resolveBgvForEmployees,
  onb2EmailHtml,
  type Onb2EmployeeRow,
} from '@/lib/onboarding2';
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

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    if (!canViewOnb2Module(role)) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin/IT access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const employees = (await db.employee.findMany({
      where: onboarding2EmployeeWhere(),
      select: ONB2_EMPLOYEE_SELECT,
      orderBy: { dateOfJoining: 'asc' },
      take: 300,
    })) as unknown as Onb2EmployeeRow[];

    const [bgvMap, actions, users] = await Promise.all([
      resolveBgvForEmployees(db, employees),
      db.onboarding2BgvAction.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }),
      db.user.findMany({
        where: { id: { in: employees.map((e) => e.userId).filter(Boolean) as string[] } },
        select: { id: true, status: true },
      }),
    ]);
    const userStatusById = new Map(users.map((u) => [u.id, u.status]));
    const actionsByEmp = new Map<string, typeof actions>();
    for (const a of actions) {
      const list = actionsByEmp.get(a.employeeId) || [];
      list.push(a);
      actionsByEmp.set(a.employeeId, list);
    }

    const cases = employees.map((e) => {
      const bgv = bgvMap.get(e.id) || { status: 'pending' as const, source: 'none' as const, caseNumber: null, updatedAt: null };
      const userStatus = e.userId ? userStatusById.get(e.userId) || 'active' : 'active';
      const accessState = userStatus !== 'active' ? 'revoked' : (e.onboardingStatus === 'on_hold' ? 'held' : 'active');
      return {
        id: e.id,
        code: e.employeeId,
        name: `${e.firstName} ${e.lastName}`.trim(),
        email: e.email,
        department: e.department?.name || null,
        joiningDate: e.dateOfJoining ? e.dateOfJoining.toISOString() : null,
        onboardingStatus: e.onboardingStatus,
        accessState,
        bgv,
        actions: (actionsByEmp.get(e.id) || []).map((a) => ({
          id: a.id,
          action: a.action,
          reason: a.reason,
          bgvStatusAtAction: a.bgvStatusAtAction,
          actorName: a.actorName,
          actorRole: a.actorRole,
          createdAt: a.createdAt.toISOString(),
        })),
      };
    });

    const stats = {
      total: cases.length,
      inProgress: cases.filter((c) => c.bgv.status === 'in_progress').length,
      passed: cases.filter((c) => c.bgv.status === 'passed').length,
      failed: cases.filter((c) => c.bgv.status === 'failed').length,
      pending: cases.filter((c) => c.bgv.status === 'pending').length,
    };

    return NextResponse.json({ cases, stats, viewer: { role, canAct: canPerformBgvAccessAction(role) } }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/bgv] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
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

    if (!canPerformBgvAccessAction(role)) {
      return NextResponse.json({ error: 'Forbidden — only HR Admin can perform BGV access actions' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const employeeId = String(body.employeeId || '');
    const action = String(body.action || '');
    const reason = String(body.reason || '').trim();
    if (!employeeId || !action) return NextResponse.json({ error: 'employeeId and action are required' }, { status: 400, headers: CORS });
    if (!['hold', 'revoke_portal', 'resume', 'restore_portal'].includes(action)) {
      return NextResponse.json({ error: 'action must be hold, revoke_portal, resume or restore_portal' }, { status: 400, headers: CORS });
    }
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
    if (!employee.preboardingCandidateId) {
      return NextResponse.json({ error: 'Employee is not part of the Onboarding 2 journey (no Preboarding handoff)' }, { status: 409, headers: CORS });
    }

    // Fresh, server-side BGV resolution — the Failed gate cannot be bypassed
    // from the client because the status is re-derived from BgvRequest /
    // PreboardingCandidate here, not taken from the request body.
    const bgvMap = await resolveBgvForEmployees(db, [employee as unknown as Onb2EmployeeRow]);
    const bgvStatus = (bgvMap.get(employee.id) || { status: 'pending' as const }).status;

    if ((action === 'hold' || action === 'revoke_portal') && bgvStatus !== 'failed') {
      return NextResponse.json({
        error: `BGV status is "${bgvStatus}". Hold / revoke portal access is only available when the linked BGV status is Failed.`,
        code: 'BGV_NOT_FAILED',
        bgvStatus,
      }, { status: 409, headers: CORS });
    }

    const actor = await db.user.findUnique({ where: { id: actorUserId }, select: { name: true } });
    const actorName = actor?.name || 'HR Admin';
    const empName = `${employee.firstName} ${employee.lastName}`.trim();

    let message = '';
    if (action === 'hold') {
      await db.employee.update({ where: { id: employeeId }, data: { onboardingStatus: 'on_hold' } });
      message = `${empName} placed on hold. Onboarding work is paused for this employee.`;
    } else if (action === 'resume') {
      await db.employee.update({ where: { id: employeeId }, data: { onboardingStatus: 'in_progress' } });
      message = `${empName} resumed. Onboarding work continues.`;
    } else if (action === 'revoke_portal') {
      if (!employee.userId) return NextResponse.json({ error: 'Employee has no linked login account to revoke' }, { status: 409, headers: CORS });
      await db.user.update({ where: { id: employee.userId }, data: { status: 'inactive' } });
      await db.employee.update({ where: { id: employeeId }, data: { credentialsStatus: 'inactive' } }).catch(() => 0);
      message = `${empName}'s HRMS portal access has been revoked. The existing login gate (User.status = inactive) blocks further sign-ins.`;
    } else if (action === 'restore_portal') {
      if (!employee.userId) return NextResponse.json({ error: 'Employee has no linked login account' }, { status: 409, headers: CORS });
      await db.user.update({ where: { id: employee.userId }, data: { status: 'active' } });
      await db.employee.update({ where: { id: employeeId }, data: { credentialsStatus: 'invited' } }).catch(() => 0);
      message = `${empName}'s HRMS portal access has been restored.`;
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
      },
    });
    await db.auditLog.create({
      data: {
        userId: actorUserId,
        action: `onboarding2.bgv.${action}`,
        module: 'onboarding2',
        details: `Employee ${employee.employeeId || employeeId} (${empName}) · BGV ${bgvStatus} · Reason: ${reason}`,
      },
    }).catch(() => 0);

    // Notify HR/admin users (in-app) + the affected employee (in-app if their
    // account is still active, and email either way).
    const admins = await db.user.findMany({
      where: { tenantId: tenantId || undefined, role: { in: ONB2_HR_ADMIN_ROLES }, status: 'active', id: { not: actorUserId } },
      select: { id: true, email: true },
      take: 50,
    });
    const actionLabel = action === 'hold' ? 'placed on hold' : action === 'resume' ? 'resumed' : action === 'revoke_portal' ? 'portal access revoked' : 'portal access restored';
    for (const admin of admins) {
      await createNotification({
        tenantId,
        userId: admin.id,
        title: `Onboarding 2: ${empName} ${actionLabel}`,
        message: `BGV status: ${bgvStatus}. Reason: ${reason}. Action by ${actorName}.`,
        type: action === 'hold' || action === 'revoke_portal' ? 'warning' : 'info',
        category: 'alert',
        link: '/onboarding-2/bgv',
      }).catch(() => 0);
    }
    if (employee.userId && action !== 'revoke_portal') {
      await createNotification({
        tenantId,
        userId: employee.userId,
        title: action === 'hold' ? 'Your onboarding has been placed on hold' : action === 'resume' ? 'Your onboarding has resumed' : 'Your HRMS portal access has been restored',
        message: action === 'hold' ? `Reason: ${reason}. Please contact HR for details.` : 'You can continue your onboarding journey.',
        type: action === 'hold' ? 'warning' : 'info',
        category: 'system',
        link: '/onboarding-2/bgv',
      }).catch(() => 0);
    }
    if (employee.email) {
      const rows: [string, string][] = [
        ['Employee', `${empName}${employee.designation?.title ? ` (${employee.designation.title})` : ''}`],
        ['Action', actionLabel],
        ['BGV status', bgvStatus],
        ['Reason', reason],
        ['Action by', `${actorName} (HR)`],
      ];
      await sendNotificationEmail(db, tenantId, null, employee.email, `Onboarding update · Onboarding 2`, onb2EmailHtml(`Onboarding update for ${empName}`, action === 'hold' ? 'Your onboarding has been placed on hold pending BGV review. Please contact HR.' : 'An update was applied to your onboarding record.', rows)).catch(() => 0);
    }

    return NextResponse.json({ action: actionRow, message, bgvStatus }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/bgv] POST failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
