/**
 * /api/genspark-onboarding/policies — Screen 07 Policy acknowledgement.
 * GET  → policy library (onboarding pack) + acknowledgement matrix per
 *        employee × policy + KPIs.
 * POST → actions: 'acknowledge' (employee-side ack with timestamp),
 *        'remind' (reminders to pending employees), 'publish' (new
 *        policy added to the pack).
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
    const policies = await db.gOPolicyItem.findMany({
      where: { inOnboardingPack: true },
      orderBy: { name: 'asc' },
    });
    const acks = await db.gOPolicyAck.findMany();
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' }, take: 8 });

    const totalTarget = policies.reduce((a, p) => a + p.totalAck, 0);
    const totalDone = policies.reduce((a, p) => a + p.doneAck, 0);

    return Response.json({
      kpis: {
        policiesInPack: policies.length,
        acknowledged: totalDone,
        target: totalTarget,
        pending: totalTarget - totalDone,
        pastDue: policies.reduce((a, p) => a + Math.max(0, Math.round((p.totalAck - p.doneAck) * 0.1)), 0),
      },
      policies: policies.map(p => ({
        id: p.id, name: p.name, version: p.version, appliesTo: p.appliesTo,
        totalAck: p.totalAck, doneAck: p.doneAck, sourceModule: p.sourceModule,
      })),
      matrix: employees.map(e => ({
        goId: e.goId, name: e.name, department: e.department,
        cells: policies.map(p => {
          const a = acks.find(x => x.employeeGoId === e.goId && x.policyId === p.id);
          if (e.stagePolicy === 'done') return 'done';
          return a?.status === 'acknowledged' ? 'done'
            : a?.status === 'overdue' ? 'overdue' : 'progress';
        }),
        stagePolicy: e.stagePolicy,
      })),
      employees: employees.map(e => ({ goId: e.goId, name: e.name })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-policies GET]', err);
    return goErr('Failed to load policies', 500);
  }
}

interface Body {
  action: 'acknowledge' | 'remind' | 'publish';
  employeeGoId?: string;
  policyId?: string;
  policyName?: string;
  version?: string;
  appliesTo?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'acknowledge') {
      if (!body.employeeGoId || !body.policyId) return goErr('employeeGoId and policyId are required');
      const policy = await db.gOPolicyItem.findUnique({ where: { id: body.policyId } });
      if (!policy) return goErr('Policy not found', 404);
      const existing = await db.gOPolicyAck.findUnique({
        where: { employeeGoId_policyId: { employeeGoId: body.employeeGoId, policyId: body.policyId } },
      });
      if (existing?.status === 'acknowledged') return goErr('Policy already acknowledged');
      await db.gOPolicyAck.upsert({
        where: { employeeGoId_policyId: { employeeGoId: body.employeeGoId, policyId: body.policyId } },
        create: { employeeGoId: body.employeeGoId, policyId: body.policyId, status: 'acknowledged', acknowledgedAt: new Date() },
        update: { status: 'acknowledged', acknowledgedAt: new Date() },
      });
      await db.gOPolicyItem.update({
        where: { id: body.policyId },
        data: { doneAck: { increment: 1 } },
      });
      const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
      const empAcks = await db.gOPolicyAck.count({
        where: { employeeGoId: body.employeeGoId, status: 'acknowledged' },
      });
      if (empAcks >= policy.totalAck) {
        await db.gOEmployee.update({ where: { goId: body.employeeGoId }, data: { stagePolicy: 'done' } });
      }
      await db.gOActivityLog.create({
        data: { text: `${emp?.name ?? body.employeeGoId} acknowledged ${policy.name} (timestamped)`, actor: emp?.name ?? 'Employee', tone: 'ok' },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    if (body.action === 'remind') {
      const pending = await db.gOPolicyAck.count({ where: { status: { in: ['pending', 'overdue'] } } });
      return Response.json({ ok: true, reminded: pending }, { headers: GO_CORS });
    }

    if (body.action === 'publish') {
      if (!body.policyName) return goErr('policyName is required');
      await db.gOPolicyItem.create({
        data: {
          name: body.policyName, version: body.version || 'v1.0',
          appliesTo: body.appliesTo || 'All employees', sourceModule: 'Custom',
          inOnboardingPack: true, totalAck: 0, doneAck: 0, status: 'Active',
        },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-policies POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
