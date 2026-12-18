/**
 * /api/genspark-onboarding/config/policies — Configuration Settings tab:
 * Policy Configuration (from onboarding-configuration-suite.html).
 * GET  → policies grouped by source module (Leave Setup / Attendance
 *        Policy Rules / custom), custom fields, sync status, employee
 *        policy setup workspace.
 * POST → create custom policy / toggle status / assign policies to an
 *        onboarding employee.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const policies = await db.gOPolicyItem.findMany({ orderBy: [{ sourceModule: 'asc' }, { name: 'asc' }] });
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const acks = await db.gOPolicyAck.findMany();
    const leaveRules = await db.leavePolicyRule.count();
    const attendanceRules = await db.attendancePolicyRule.count();

    const modules = [...new Set(policies.map(p => p.sourceModule))].map(m => ({
      module: m,
      count: policies.filter(p => p.sourceModule === m).length,
      source: m === 'Leave' ? 'Leave Setup' : m === 'Attendance' ? 'Attendance Policy Rules' : 'Onboarding',
    }));

    const needsAssignment = employees.filter(e => e.stagePolicy === 'pending').length;

    return Response.json({
      kpis: {
        leavePolicies: policies.filter(p => p.sourceModule === 'Leave').length,
        attendancePolicies: policies.filter(p => p.sourceModule === 'Attendance').length,
        customFields: policies.reduce((a, p) => a + ((p.customFieldsJson as unknown[])?.length ?? 0), 0),
        syncStatus: 'Connected',
        leaveRulesLive: leaveRules,
        attendanceRulesLive: attendanceRules,
      },
      modules,
      policies: policies.map(p => {
        const empAcks = acks.filter(a => a.policyId === p.id);
        return {
          id: p.id, name: p.name, version: p.version, status: p.status,
          sourceModule: p.sourceModule, appliesTo: p.appliesTo,
          customFields: (p.customFieldsJson as Array<{ name: string; type: string; value: string }>) ?? [],
          inOnboardingPack: p.inOnboardingPack,
          updatedAt: p.updatedAt.toISOString(),
          assignedEmployees: empAcks.length,
          acknowledged: empAcks.filter(a => a.status === 'acknowledged').length,
        };
      }),
      employees: employees.map(e => ({
        goId: e.goId, name: e.name, department: e.department,
        assigned: acks.filter(a => a.employeeGoId === e.goId).length,
        acknowledged: acks.filter(a => a.employeeGoId === e.goId && a.status === 'acknowledged').length,
        needsAssignment: e.stagePolicy === 'pending',
      })),
      needsAssignmentCount: needsAssignment,
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-config-policies GET]', err);
    return goErr('Failed to load policy configuration', 500);
  }
}

interface Body {
  action: 'create_policy' | 'assign_policies' | 'set_status';
  name?: string; version?: string; appliesTo?: string; sourceModule?: string;
  customFields?: Array<{ name: string; type: string; value: string }>;
  employeeGoId?: string; policyIds?: string[];
  policyId?: string; status?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'create_policy') {
      if (!body.name) return goErr('name is required');
      const p = await db.gOPolicyItem.create({
        data: {
          name: body.name, version: body.version || 'v1.0',
          appliesTo: body.appliesTo || 'All employees',
          sourceModule: body.sourceModule || 'Custom',
          status: 'Active', inOnboardingPack: false,
          customFieldsJson: body.customFields ?? [],
        },
      });
      return Response.json({ ok: true, id: p.id }, { headers: GO_CORS });
    }

    if (body.action === 'set_status') {
      if (!body.policyId || !body.status) return goErr('policyId and status are required');
      await db.gOPolicyItem.update({ where: { id: body.policyId }, data: { status: body.status } });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    if (body.action === 'assign_policies') {
      if (!body.employeeGoId || !body.policyIds?.length) return goErr('employeeGoId and policyIds are required');
      for (const pid of body.policyIds) {
        await db.gOPolicyAck.upsert({
          where: { employeeGoId_policyId: { employeeGoId: body.employeeGoId, policyId: pid } },
          create: { employeeGoId: body.employeeGoId, policyId: pid, status: 'pending' },
          update: {},
        });
      }
      await db.gOEmployee.update({
        where: { goId: body.employeeGoId },
        data: { stagePolicy: 'progress' },
      });
      const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
      return Response.json({
        ok: true, assigned: body.policyIds.length, employee: emp?.name ?? body.employeeGoId,
      }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-config-policies POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
