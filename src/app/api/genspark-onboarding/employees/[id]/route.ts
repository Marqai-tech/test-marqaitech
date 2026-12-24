/**
 * /api/genspark-onboarding/employees/[id] — Employee onboarding profile
 * (drawer). GET → employee + tasks + workstreams + people + details.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { id } = await params;
  try {
    const e = await scope.db.gOEmployee.findUnique({ where: { goId: id } });
    if (!e) return goErr('Employee not found', 404);
    const tasks = await scope.db.gOTask.findMany({
      where: { employeeGoId: id },
      orderBy: { dueDate: 'asc' },
    });
    const reviews = await scope.db.gOReview.findMany({
      where: { employeeGoId: id },
      orderBy: { date: 'asc' },
    });
    return Response.json({
      employee: {
        goId: e.goId, name: e.name, role: e.role, department: e.department, location: e.location,
        employmentType: e.employmentType, manager: e.manager, buddy: e.buddy,
        joinDate: e.joinDate.toISOString(), day: e.day, progress: e.progress, status: e.status,
        pendingTasks: e.pendingTasks, overdueTasks: e.overdueTasks,
        stages: {
          it: e.stageIt, asset: e.stageAsset, payroll: e.stagePayroll, policy: e.stagePolicy,
          training: e.stageTraining, buddy: e.stageBuddy, review: e.stageReview,
        },
        email: e.email, template: e.template,
      },
      tasks: tasks.map(t => ({
        goTaskId: t.goTaskId, title: t.title, category: t.category, owner: t.owner,
        dueDate: t.dueDate.toISOString(), status: t.status, priority: t.priority,
      })),
      reviews: reviews.map(r => ({
        reviewType: r.reviewType, reviewerType: r.reviewerType, reviewer: r.reviewer,
        date: r.date.toISOString(), status: r.status,
      })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-employee-detail]', err);
    return goErr('Failed to load employee', 500);
  }
}
