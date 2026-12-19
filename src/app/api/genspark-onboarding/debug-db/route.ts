/**
 * TEMPORARY debug endpoint — diagnoses which reports-route query fails.
 * REMOVE after the reports 500 is resolved.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  const steps: Record<string, string> = {};
  const q = async (name: string, fn: () => Promise<unknown>) => {
    try {
      const r = await fn();
      steps[name] = Array.isArray(r) ? `OK (${r.length} rows)` : 'OK';
    } catch (e) {
      steps[name] = `FAIL: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`;
    }
  };
  await q('gOEmployee', () => db.gOEmployee.findMany({ orderBy: { goId: 'asc' } }));
  await q('gOTask', () => db.gOTask.findMany({ orderBy: { goTaskId: 'asc' } }));
  await q('gOITProvision', () => db.gOITProvision.findMany());
  await q('gOAssetAllocation', () => db.gOAssetAllocation.findMany());
  await q('gOPayrollSetup', () => db.gOPayrollSetup.findMany());
  await q('gOPolicyItem', () => db.gOPolicyItem.findMany({ where: { inOnboardingPack: true } }));
  await q('gOReview', () => db.gOReview.findMany());
  await q('gOManagerSession', () => db.gOManagerSession.findMany({ orderBy: { dueDate: 'asc' } }));
  await q('employee-relation-select', () => db.employee.findMany({
    where: { status: 'active' },
    select: {
      id: true, employeeId: true, firstName: true, lastName: true, departmentId: true,
      designation: { select: { title: true } },
      department: { select: { name: true } },
    },
    take: 5,
  }));
  await q('employee-reportingManager', () => db.employee.findMany({
    where: { reportingManagerId: { not: null } },
    select: { reportingManagerId: true },
    take: 5,
  }));
  return Response.json({ steps }, { headers: GO_CORS });
}
