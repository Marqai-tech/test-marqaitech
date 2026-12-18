/**
 * /api/genspark-onboarding/my — Screen 14 My onboarding (employee portal).
 * GET  → the current employee's onboarding view (welcome, pending
 *        tasks, journey, people, coming-up, setup).
 * POST → toggle task completion (checkbox).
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
  const { db, userId } = scope;
  try {
    // resolve the logged-in user's GO row via their Employee record,
    // falling back to the first onboarding employee for HR/demo views.
    const emp = await db.employee.findFirst({
      where: { userId, status: 'active' },
      select: { id: true, firstName: true, lastName: true, email: true },
    });
    let goEmp = emp
      ? await db.gOEmployee.findFirst({
          where: { OR: [{ employeeRecordId: emp.id }, { email: emp.email }] },
        })
      : null;
    if (!goEmp) goEmp = await db.gOEmployee.findFirst({ orderBy: { goId: 'asc' } });
    if (!goEmp) return Response.json({ notOnboarding: true }, { headers: GO_CORS });

    const tasks = await db.gOTask.findMany({
      where: { employeeGoId: goEmp.goId, status: { not: 'Completed' } },
      orderBy: { dueDate: 'asc' },
      take: 8,
    });
    const completedCount = await db.gOTask.count({
      where: { employeeGoId: goEmp.goId, status: 'Completed' },
    });
    const reviews = await db.gOReview.findMany({
      where: { employeeGoId: goEmp.goId, status: 'Scheduled' },
      orderBy: { date: 'asc' },
      take: 4,
    });
    const sessions = await db.gOTrainingSession.findMany({
      where: { status: 'Scheduled' },
      orderBy: { date: 'asc' },
      take: 3,
    });

    return Response.json({
      employee: {
        goId: goEmp.goId, name: goEmp.name, role: goEmp.role, department: goEmp.department,
        day: goEmp.day, progress: goEmp.progress, buddy: goEmp.buddy, manager: goEmp.manager,
        overdue: goEmp.overdueTasks,
      },
      pendingCount: tasks.length,
      completedCount,
      tasks: tasks.map(t => ({
        goTaskId: t.goTaskId, title: t.title, category: t.category,
        dueDate: t.dueDate.toISOString(),
      })),
      journey: [
        { phase: 'Pre-boarding', desc: 'Accounts, laptop, documents', status: goEmp.stageIt === 'done' ? 'done' : 'progress' },
        { phase: 'Week 1', desc: 'Induction, team intro, buddy', status: goEmp.day > 7 ? 'done' : 'progress' },
        { phase: 'First 30 days', desc: 'Policies, training, 30-60-90 plan', status: goEmp.day > 30 ? 'done' : goEmp.day > 7 ? 'progress' : 'pending' },
        { phase: 'Day 31–90', desc: 'Reviews & probation', status: goEmp.day > 60 ? 'done' : 'pending' },
      ],
      people: [
        { name: goEmp.manager, relation: 'Manager' },
        { name: goEmp.buddy, relation: 'Buddy' },
        { name: 'Olivia Grant', relation: 'HR coordinator' },
      ].filter(p => p.name && p.name !== '—'),
      comingUp: [
        ...reviews.map(r => ({
          date: r.date.toISOString(),
          title: `${r.reviewType} (${r.reviewerType})`,
          time: '10:00',
        })),
        ...sessions.map(s => ({
          date: s.date.toISOString(),
          title: s.title,
          time: s.time.split('–')[0],
        })),
      ].slice(0, 4),
      setup: [
        { item: 'Work email & SSO', status: goEmp.stageIt === 'done' ? 'done' : 'progress' },
        { item: 'Laptop', status: goEmp.stageAsset === 'done' ? 'done' : goEmp.stageAsset === 'progress' ? 'progress' : 'pending' },
        { item: 'Access card', status: goEmp.stageAsset === 'done' ? 'done' : 'pending' },
        { item: 'Payroll & bank details', status: goEmp.stagePayroll === 'done' ? 'done' : 'pending' },
        { item: 'Policies', status: goEmp.stagePolicy === 'done' ? 'done' : 'progress' },
      ],
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-my GET]', err);
    return goErr('Failed to load my onboarding', 500);
  }
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as { goTaskId: string; completed: boolean };
    if (!body.goTaskId) return goErr('goTaskId is required');
    const task = await db.gOTask.findUnique({ where: { goTaskId: body.goTaskId } });
    if (!task) return goErr('Task not found', 404);
    await db.gOTask.update({
      where: { goTaskId: body.goTaskId },
      data: { status: body.completed ? 'Completed' : 'Not started' },
    });
    if (body.completed) {
      await db.gOEmployee.update({
        where: { goId: task.employeeGoId },
        data: {
          pendingTasks: { decrement: 1 },
          progress: { increment: 4 },
        },
      });
    }
    return Response.json({ ok: true }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-my POST]', err);
    return goErr('Failed to update task', 500);
  }
}
