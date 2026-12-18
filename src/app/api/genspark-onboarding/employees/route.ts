/**
 * /api/genspark-onboarding/employees — Screen 03 Onboarding employees.
 * GET → all onboarding employees with the 7 workstream stage cells,
 *       progress and status (filterable client-side).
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
  try {
    const employees = await scope.db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    return Response.json({
      employees: employees.map(e => ({
        goId: e.goId, name: e.name, role: e.role, department: e.department, location: e.location,
        employmentType: e.employmentType, manager: e.manager, buddy: e.buddy,
        joinDate: e.joinDate.toISOString(), day: e.day, progress: e.progress, status: e.status,
        pendingTasks: e.pendingTasks, overdueTasks: e.overdueTasks,
        stages: {
          it: e.stageIt, asset: e.stageAsset, payroll: e.stagePayroll, policy: e.stagePolicy,
          training: e.stageTraining, buddy: e.stageBuddy, review: e.stageReview,
        },
        email: e.email, template: e.template,
      })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-employees]', err);
    return goErr('Failed to load employees', 500);
  }
}
