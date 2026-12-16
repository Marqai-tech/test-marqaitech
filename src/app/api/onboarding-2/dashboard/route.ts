/**
 * /api/onboarding-2/dashboard — Onboarding 2 Dashboard (screen 1).
 *
 * Lists employees produced by the real Preboarding → employee-account
 * handoff (Employee.preboardingCandidateId set by convert-to-employee AND
 * a User login account linked). Shows job title, department, joining date,
 * manager/buddy, computed onboarding progress and the current BGV status
 * (parallel process — pending BGV never blocks onboarding work).
 *
 * GET → { employees[], stats, viewer } — HR (all) + IT Admin.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  ensureOnboarding2Schema,
  canViewOnb2Module,
  canManageOnb2,
  canAssignOnb2Assets,
  canPerformBgvAccessAction,
  onboarding2EmployeeWhere,
  onboarding2ScopedEmployeeWhere,
  ONB2_EMPLOYEE_SELECT,
  resolveBgvForEmployees,
  computeOnb2Progress,
  deriveOnb2NextAction,
  type Onb2EmployeeRow,
} from '@/lib/onboarding2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: CORS });
    const decoded = await verifyToken(token).catch(() => null) as { userId?: string; role?: string; tenantId?: string } | null;
    if (!decoded?.userId) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: CORS });

    const role = String(decoded.role || '');
    if (!canViewOnb2Module(role)) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin/IT access only' }, { status: 403, headers: CORS });
    }
    await ensureOnboarding2Schema(db);

    // scope=policies → ONLY employees with an active onboarding journey
    // (owner request: the Policies screen must not list the whole company —
    // preboarding handoff hires, active onboarding status, recent joiners
    // inside the onboarding window, or employees with Onboarding 2 work in
    // flight). Default scope (dashboard/assets) keeps showing ALL employees.
    const scope = new URL(request.url).searchParams.get('scope') || '';
    const employeeWhere = scope === 'policies' ? onboarding2ScopedEmployeeWhere() : onboarding2EmployeeWhere();
    const employees = (await db.employee.findMany({
      where: employeeWhere,
      select: ONB2_EMPLOYEE_SELECT,
      orderBy: { dateOfJoining: 'asc' },
      take: 300,
    })) as unknown as Onb2EmployeeRow[];

    const ids = employees.map((e) => e.id);
    type CountRow = { employeeId: string; _count: { _all: number } };
    type EmployeeIdRow = { employeeId: string };
    type PersonRow = { id: string; firstName: string; lastName: string };
    const [assets, assetsDone, meetings, policyTotals, policyAcks, people, bgvMap] = await Promise.all([
      ids.length ? db.onboarding2AssetAssignment.groupBy({
        by: ['employeeId'],
        where: { employeeId: { in: ids } },
        _count: { _all: true },
      }).catch(() => [] as CountRow[]) : Promise.resolve([] as CountRow[]),
      ids.length ? db.onboarding2AssetAssignment.groupBy({
        by: ['employeeId'],
        where: { employeeId: { in: ids }, status: 'completed' },
        _count: { _all: true },
      }).catch(() => [] as CountRow[]) : Promise.resolve([] as CountRow[]),
      ids.length ? db.onboarding2Meeting.findMany({
        where: { employeeId: { in: ids }, status: { in: ['scheduled', 'rescheduled', 'completed'] } },
        select: { employeeId: true },
      }).catch(() => [] as EmployeeIdRow[]) : Promise.resolve([] as EmployeeIdRow[]),
      ids.length ? db.onboarding2PolicyAssignment.groupBy({
        by: ['employeeId'],
        where: { employeeId: { in: ids } },
        _count: { _all: true },
      }).catch(() => [] as CountRow[]) : Promise.resolve([] as CountRow[]),
      ids.length ? db.onboarding2PolicyAssignment.groupBy({
        by: ['employeeId'],
        where: { employeeId: { in: ids }, status: 'acknowledged' },
        _count: { _all: true },
      }).catch(() => [] as CountRow[]) : Promise.resolve([] as CountRow[]),
      ids.length ? db.employee.findMany({
        where: { id: { in: employees.flatMap((e) => [e.reportingManagerId, e.buddyEmployeeId]).filter(Boolean) as string[] } },
        select: { id: true, firstName: true, lastName: true },
      }).catch(() => [] as PersonRow[]) : Promise.resolve([] as PersonRow[]),
      resolveBgvForEmployees(db, employees),
    ]);

    const totalByEmp = new Map(assets.map((a) => [a.employeeId, a._count._all]));
    const doneByEmp = new Map(assetsDone.map((a) => [a.employeeId, a._count._all]));
    const policyTotalByEmp = new Map(policyTotals.map((p) => [p.employeeId, p._count._all]));
    const policyAckByEmp = new Map(policyAcks.map((p) => [p.employeeId, p._count._all]));
    const meetingEmpIds = new Set(meetings.map((m) => m.employeeId));
    const nameById = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()]));

    const employeePayload = employees.map((e) => {
      const assetsTotal = totalByEmp.get(e.id) || 0;
      const assetsCompleted = doneByEmp.get(e.id) || 0;
      const policiesTotal = policyTotalByEmp.get(e.id) || 0;
      const policiesAcknowledged = policyAckByEmp.get(e.id) || 0;
      const hasManager = Boolean(e.reportingManagerId);
      const hasBuddy = Boolean(e.buddyEmployeeId);
      const hasMeeting = meetingEmpIds.has(e.id);
      const progressInput = { hasManager, hasBuddy, hasMeeting, assetsTotal, assetsCompleted, policiesTotal, policiesAcknowledged };
      const progress = computeOnb2Progress(progressInput);
      const bgv = bgvMap.get(e.id) || { status: 'pending' as const, source: 'none' as const, caseNumber: null as string | null, updatedAt: null as string | null };
      const accessState = e.onboardingStatus === 'on_hold' ? 'held' : 'active';
      return {
        id: e.id,
        code: e.employeeId,
        name: `${e.firstName} ${e.lastName}`.trim(),
        email: e.email,
        jobTitle: e.designation?.title || null,
        department: e.department?.name || null,
        joiningDate: e.dateOfJoining ? e.dateOfJoining.toISOString() : null,
        manager: e.reportingManagerId ? { id: e.reportingManagerId, name: nameById.get(e.reportingManagerId) || null } : null,
        buddy: e.buddyEmployeeId ? { id: e.buddyEmployeeId, name: nameById.get(e.buddyEmployeeId) || null } : null,
        onboardingStatus: e.onboardingStatus,
        accessState,
        credentialsStatus: e.credentialsStatus,
        bgv,
        progress,
        nextAction: deriveOnb2NextAction(e, progressInput, assetsTotal - assetsCompleted, policiesTotal - policiesAcknowledged),
      };
    });

    const stats = {
      ready: employeePayload.length,
      inProgress: employeePayload.filter((e) => e.accessState === 'active' && e.progress.percent > 0 && e.progress.percent < 100).length,
      bgvPassed: employeePayload.filter((e) => e.bgv.status === 'passed').length,
      bgvAttention: employeePayload.filter((e) => e.bgv.status === 'failed').length,
    };

    return NextResponse.json({
      employees: employeePayload,
      stats,
      scope: scope || 'all',
      viewer: {
        role,
        canManage: canManageOnb2(role),
        canAssignAssets: canAssignOnb2Assets(role),
        canBgvAccessAction: canPerformBgvAccessAction(role),
      },
    }, { headers: CORS });
  } catch (error) {
    console.error('[onboarding-2/dashboard] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
