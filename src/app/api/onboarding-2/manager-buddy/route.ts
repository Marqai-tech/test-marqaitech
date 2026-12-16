/**
 * /api/onboarding-2/manager-buddy — Manager & Buddy assignments (screen 3).
 *
 * Reuses the existing Employee.reportingManagerId / Employee.buddyEmployeeId
 * fields (no duplicate assignment data). On save, the assigned manager,
 * buddy and the employee receive in-app + email notifications through the
 * project's notification channels.
 *
 * GET  → onboarding employees + current manager/buddy + latest welcome meeting
 * POST { employeeId, reportingManagerId?, buddyEmployeeId? } → save + notify
 *
 * Roles: GET — HR (all). POST — HR Admin tier + hrhead (canManageOnb2).
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  ensureOnboarding2Schema,
  canViewOnb2Hr,
  canManageOnb2,
  onboarding2EmployeeWhere,
  ONB2_EMPLOYEE_SELECT,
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

type Decoded = { userId?: string; role?: string; tenantId?: string };

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as Decoded | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    if (!canViewOnb2Hr(role)) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const employees = (await db.employee.findMany({
      where: onboarding2EmployeeWhere(),
      select: ONB2_EMPLOYEE_SELECT,
      orderBy: { dateOfJoining: 'asc' },
      take: 300,
    })) as unknown as Onb2EmployeeRow[];

    const managerIds = Array.from(new Set(employees.flatMap((e) => [e.reportingManagerId, e.buddyEmployeeId]).filter(Boolean))) as string[];
    const people = managerIds.length ? await db.employee.findMany({
      where: { id: { in: managerIds } },
      select: { id: true, firstName: true, lastName: true, designation: { select: { title: true } } },
    }) : [];
    const nameById = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()]));

    const ids = employees.map((e) => e.id);
    const meetings = ids.length ? await db.onboarding2Meeting.findMany({
      where: { employeeId: { in: ids } },
      orderBy: { scheduledAt: 'desc' },
    }) : [];
    const latestMeetingByEmp = new Map<string, (typeof meetings)[number]>();
    for (const m of meetings) {
      if (!latestMeetingByEmp.has(m.employeeId)) latestMeetingByEmp.set(m.employeeId, m);
    }

    // Manager/buddy picker options — active employees with a name.
    const options = await db.employee.findMany({
      where: { status: { notIn: ['terminated', 'resigned'] } },
      select: { id: true, firstName: true, lastName: true, employeeId: true, designation: { select: { title: true } } },
      orderBy: { firstName: 'asc' },
      take: 500,
    });

    return NextResponse.json({
      employees: employees.map((e) => ({
        id: e.id,
        code: e.employeeId,
        name: `${e.firstName} ${e.lastName}`.trim(),
        department: e.department?.name || null,
        joiningDate: e.dateOfJoining ? e.dateOfJoining.toISOString() : null,
        reportingManagerId: e.reportingManagerId,
        buddyEmployeeId: e.buddyEmployeeId,
        managerName: e.reportingManagerId ? nameById.get(e.reportingManagerId) || null : null,
        buddyName: e.buddyEmployeeId ? nameById.get(e.buddyEmployeeId) || null : null,
        meeting: latestMeetingByEmp.get(e.id) || null,
      })),
      options: options.map((o) => ({ id: o.id, name: `${o.firstName} ${o.lastName}`.trim(), code: o.employeeId, designation: o.designation?.title || null })),
      viewer: { role, canManage: canManageOnb2(role) },
    }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/manager-buddy] GET failed:', error);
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
    if (!canManageOnb2(role)) {
      return NextResponse.json({ error: 'Forbidden — only HR Admin can assign manager & buddy' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    const body = await request.json().catch(() => ({}));
    const employeeId = String(body.employeeId || '');
    if (!employeeId) return NextResponse.json({ error: 'employeeId is required' }, { status: 400, headers: CORS });

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, firstName: true, lastName: true, email: true, userId: true, preboardingCandidateId: true, reportingManagerId: true, buddyEmployeeId: true, dateOfJoining: true, designation: { select: { title: true } } },
    });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: CORS });

    const newManagerId = body.reportingManagerId !== undefined ? (body.reportingManagerId ? String(body.reportingManagerId) : null) : employee.reportingManagerId;
    const newBuddyId = body.buddyEmployeeId !== undefined ? (body.buddyEmployeeId ? String(body.buddyEmployeeId) : null) : employee.buddyEmployeeId;
    if (newManagerId && newManagerId === employeeId) return NextResponse.json({ error: 'An employee cannot be their own manager' }, { status: 400, headers: CORS });
    if (newBuddyId && newBuddyId === employeeId) return NextResponse.json({ error: 'An employee cannot be their own buddy' }, { status: 400, headers: CORS });

    const [manager, buddy] = await Promise.all([
      newManagerId ? db.employee.findUnique({ where: { id: newManagerId }, select: { id: true, firstName: true, lastName: true, email: true, userId: true } }) : null,
      newBuddyId ? db.employee.findUnique({ where: { id: newBuddyId }, select: { id: true, firstName: true, lastName: true, email: true, userId: true } }) : null,
    ]);
    if (newManagerId && !manager) return NextResponse.json({ error: 'Selected manager not found' }, { status: 404, headers: CORS });
    if (newBuddyId && !buddy) return NextResponse.json({ error: 'Selected buddy not found' }, { status: 404, headers: CORS });

    await db.employee.update({
      where: { id: employeeId },
      data: { reportingManagerId: newManagerId, buddyEmployeeId: newBuddyId, onboardingStatus: employee.dateOfJoining && employee.onboardingStatus === 'not_started' ? 'in_progress' : employee.onboardingStatus },
    });

    const empName = `${employee.firstName} ${employee.lastName}`.trim();
    const managerName = manager ? `${manager.firstName} ${manager.lastName}`.trim() : null;
    const buddyName = buddy ? `${buddy.firstName} ${buddy.lastName}`.trim() : null;
    const joinDate = employee.dateOfJoining ? employee.dateOfJoining.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

    const notifications: string[] = [];
    const notify = async (recipient: { userId?: string | null; email?: string | null; name: string; kind: string }, subjectTitle: string, rows: [string, string][]) => {
      const intro = `You are the ${recipient.kind} for ${empName} (joining ${joinDate}). Please support their onboarding journey.`;
      const html = onb2EmailHtml(subjectTitle, intro, rows);
      if (recipient.userId) {
        await createNotification({
          tenantId,
          userId: recipient.userId,
          title: subjectTitle,
          message: `${intro}${managerName && recipient.kind !== 'manager' ? ` Manager: ${managerName}.` : ''}${buddyName && recipient.kind !== 'buddy' ? ` Buddy: ${buddyName}.` : ''}`,
          type: 'info',
          category: 'system',
          link: '/onboarding-2/manager-buddy',
        });
        notifications.push(`in-app:${recipient.kind}`);
      }
      if (recipient.email) {
        const notif = recipient.userId ? { id: 'email-only' } : null;
        await sendNotificationEmail(db, tenantId, notif, recipient.email, `${subjectTitle} · Onboarding 2`, html);
        notifications.push(`email:${recipient.kind}`);
      }
    };

    const commonRows = (kind: string): [string, string][] => [
      ['New hire', `${empName} (${employee.designation?.title || '—'})`],
      ['Joining date', joinDate],
      ['Your role', kind],
      ['Manager', managerName || 'Not yet assigned'],
      ['Buddy', buddyName || 'Not yet assigned'],
    ];

    if (manager && newManagerId !== employee.reportingManagerId) {
      await notify({ userId: manager.userId, email: manager.email, name: managerName || '', kind: 'manager' }, 'You are assigned as onboarding manager', commonRows('Manager'));
    }
    if (buddy && newBuddyId !== employee.buddyEmployeeId) {
      await notify({ userId: buddy.userId, email: buddy.email, name: buddyName || '', kind: 'buddy' }, 'You are assigned as onboarding buddy', commonRows('Buddy'));
    }
    if (employee.userId && (manager || buddy)) {
      await notify({ userId: employee.userId, email: employee.email, name: empName, kind: 'employee' }, 'Your onboarding manager & buddy are assigned', [
        ['Manager', managerName || 'Not yet assigned'],
        ['Buddy', buddyName || 'Not yet assigned'],
        ['Joining date', joinDate],
      ]);
    }

    return NextResponse.json({
      message: 'Assignments saved. Email and in-app notifications sent to the assigned manager, buddy and the employee.',
      notifications,
    }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/manager-buddy] POST failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
