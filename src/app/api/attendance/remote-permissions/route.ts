/**
 * Remote Check-In & Punch Permissions API — Task 108 (WFH pre-approval gating)
 * + Punch Configuration (per-employee punch method matrix)
 *
 * Mobile-app punches (method 'mobile') and browser punches (method 'web')
 * are REMOTE channels: they work from anywhere, so they are only available
 * to employees who received an explicit work-from-home pre-approval from
 * admin/management. Office employees mark attendance on the biometric device.
 *
 *  GET   /api/attendance/remote-permissions           — list employees + their punch flags (admin)
 *  PATCH /api/attendance/remote-permissions           — update one employee's flags (admin)
 *          body: { employeeId, wfhPreApproved?, mobileCheckInEnabled?, webCheckInEnabled?,
 *                  biometricPunchEnabled?, qrPunchEnabled?, selfieRequired? ('none'|'optional'|'mandatory') }
 *
 *  GET   /api/attendance/remote-permissions?me=1     — the CALLER's own punch
 *        flags (any signed-in employee; used by the Selfie Punch screen to
 *        show which channels are enabled before punching).
 *
 * Every change is written to the audit log with the acting admin's id.
 */
import { requireUser, isAdminRole, parseBody, ok, fail, OPTIONS } from '@/lib/attendance-leave-api';
import { getDb } from '@/lib/tenant-db';
import { safeAuditLog } from '@/lib/audit-safe';
import { ensureEmployeeRemoteColumns } from '@/lib/employee-remote-columns';

export { OPTIONS };

const SELFIE_LEVELS = ['none', 'optional', 'mandatory'] as const;

const EMPLOYEE_SELECT = {
  id: true,
  employeeId: true,
  firstName: true,
  lastName: true,
  email: true,
  status: true,
  userId: true,
  wfhPreApproved: true,
  mobileCheckInEnabled: true,
  webCheckInEnabled: true,
  holidayWeekendPunchEnabled: true,
  biometricPunchEnabled: true,
  qrPunchEnabled: true,
  selfieRequired: true,
  department: { select: { name: true } },
  designation: { select: { title: true } },
} as const;

function shapeRow(emp: Record<string, unknown>) {
  const department = emp.department as { name?: string } | null | undefined;
  const designation = emp.designation as { title?: string } | null | undefined;
  const selfie = typeof emp.selfieRequired === 'string' && (SELFIE_LEVELS as readonly string[]).includes(emp.selfieRequired)
    ? emp.selfieRequired
    : 'none';
  return {
    id: emp.id,
    employeeId: emp.employeeId,
    firstName: emp.firstName,
    lastName: emp.lastName,
    email: emp.email,
    status: emp.status,
    department: department?.name || null,
    designation: designation?.title || null,
    // Boolean-normalized: a DB without the new columns yields undefined →
    // false, so the UI shows the safe (disabled) state. biometricPunchEnabled
    // is the exception — undefined means the office device channel is ON
    // (the office terminal is the default channel).
    wfhPreApproved: emp.wfhPreApproved === true,
    mobileCheckInEnabled: emp.mobileCheckInEnabled === true,
    webCheckInEnabled: emp.webCheckInEnabled === true,
    holidayWeekendPunchEnabled: emp.holidayWeekendPunchEnabled === true,
    biometricPunchEnabled: emp.biometricPunchEnabled !== false,
    qrPunchEnabled: emp.qrPunchEnabled === true,
    selfieRequired: selfie,
  };
}

export async function GET(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  try {
    // Tenant DBs are provisioned without the Task 108 columns — create them
    // on first use (idempotent, cached per client).
    await ensureEmployeeRemoteColumns(db);

    // ?me=1 — any signed-in employee reads their OWN punch configuration
    // (used by the Selfie Punch screen). Non-admins can only see themselves.
    // The JWT carries `userId` (not `id`), and fallbacks keep the lookup
    // strict: undefined must never match a random employee row.
    const url = new URL(request.url);
    if (url.searchParams.get('me') === '1' || url.searchParams.get('self') === '1') {
      const myUserId = (user.userId || user.id) as string | undefined;
      if (!myUserId) return fail('Token has no user id', 401);
      const me = await db.employee.findFirst({
        where: { userId: myUserId },
        select: EMPLOYEE_SELECT,
      });
      if (!me) return fail('No employee record linked to this user', 404);
      return ok({ employee: shapeRow(me as unknown as Record<string, unknown>) });
    }

    if (!isAdminRole(user.role)) return fail('Admin only', 403);
    const employees = await db.employee.findMany({
      where: { status: 'active' },
      select: EMPLOYEE_SELECT,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 1000,
    });
    return ok({ employees: employees.map(e => shapeRow(e as unknown as Record<string, unknown>)) });
  } catch (e: unknown) {
    // Column-missing on a lagging DB — degrade to a plain list so the page
    // still renders (all flags shown as off) instead of erroring.
    const msg = e instanceof Error ? e.message : String(e);
    if (/does not exist/i.test(msg)) {
      try {
        const url = new URL(request.url);
        if (url.searchParams.get('me') === '1' || url.searchParams.get('self') === '1') {
          const myUserId = (user.userId || user.id) as string | undefined;
          if (!myUserId) return fail('Token has no user id', 401);
          const me = await db.employee.findFirst({
            where: { userId: myUserId },
            select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, status: true, userId: true,
              department: { select: { name: true } }, designation: { select: { title: true } } },
          });
          if (!me) return fail('No employee record linked to this user', 404);
          return ok({ employee: { ...shapeRow(me as unknown as Record<string, unknown>), biometricPunchEnabled: true, selfieRequired: 'none' }, degraded: true });
        }
        const employees = await db.employee.findMany({
          where: { status: 'active' },
          select: {
            id: true, employeeId: true, firstName: true, lastName: true, email: true, status: true, userId: true,
            department: { select: { name: true } }, designation: { select: { title: true } },
          },
          orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
          take: 1000,
        });
        return ok({
          employees: employees.map((emp: Record<string, unknown>) => ({
            ...shapeRow(emp),
            wfhPreApproved: false, mobileCheckInEnabled: false, webCheckInEnabled: false, holidayWeekendPunchEnabled: false,
            biometricPunchEnabled: true, selfieRequired: 'none',
          })),
          degraded: true,
        });
      } catch (e2: unknown) {
        return fail(e2 instanceof Error ? e2.message : 'Failed to load', 500);
      }
    }
    return fail(msg, 500);
  }
}

export async function PATCH(request: Request) {
  const db = await getDb(request);
  const { user, response } = await requireUser(request);
  if (!user) return response;
  if (!isAdminRole(user.role)) return fail('Admin only — punch permissions can only be changed by admin/management.', 403);
  const body = await parseBody(request);
  if (!body) return fail('Invalid JSON');
  try {
    await ensureEmployeeRemoteColumns(db);
    const employeeId = typeof body.employeeId === 'string' ? body.employeeId.trim() : '';
    if (!employeeId) return fail('employeeId is required', 422);

    const updates: Record<string, boolean | string> = {};
    for (const key of ['wfhPreApproved', 'mobileCheckInEnabled', 'webCheckInEnabled', 'holidayWeekendPunchEnabled', 'biometricPunchEnabled', 'qrPunchEnabled'] as const) {
      if (typeof body[key] === 'boolean') updates[key] = body[key];
    }
    if (typeof body.selfieRequired === 'string') {
      const level = body.selfieRequired.trim().toLowerCase();
      if (!(SELFIE_LEVELS as readonly string[]).includes(level)) {
        return fail('selfieRequired must be one of: none, optional, mandatory', 422);
      }
      updates.selfieRequired = level;
    }
    if (Object.keys(updates).length === 0) {
      return fail('Nothing to update — provide wfhPreApproved / mobileCheckInEnabled / webCheckInEnabled / biometricPunchEnabled / qrPunchEnabled / selfieRequired', 422);
    }

    const existing = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, employeeId: true, firstName: true, lastName: true } });
    if (!existing) return fail('Employee not found', 404);

    const updated = await db.employee.update({
      where: { id: employeeId },
      data: updates,
      select: EMPLOYEE_SELECT,
    });

    const changes = Object.entries(updates).map(([k, v]) => `${k}=${v}`).join(', ');
    await safeAuditLog(db, {
      userId: user.id,
      action: 'REMOTE_CHECKIN_PERMISSION_UPDATED',
      module: 'attendance',
      details: `Punch permissions for ${existing.firstName} ${existing.lastName} (${existing.employeeId}): ${changes}`,
    }).catch(() => null);

    return ok({ employee: shapeRow(updated as unknown as Record<string, unknown>) });
  } catch (e: unknown) {
    return fail(e instanceof Error ? e.message : 'Failed to update', 500);
  }
}
