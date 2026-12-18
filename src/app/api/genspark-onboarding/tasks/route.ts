/**
 * /api/genspark-onboarding/tasks — Screen 04 Activity tracker.
 * GET  → every onboarding task + employee lookup.
 * POST → create a task (New task modal) — writes to DB, no fake toasts.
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
    const tasks = await scope.db.gOTask.findMany({ orderBy: { goTaskId: 'asc' } });
    const employees = await scope.db.gOEmployee.findMany({
      select: { goId: true, name: true, role: true, department: true },
    });
    return Response.json({
      tasks: tasks.map(t => ({
        goTaskId: t.goTaskId, title: t.title, employeeGoId: t.employeeGoId, category: t.category,
        owner: t.owner, dueDate: t.dueDate.toISOString(), status: t.status, priority: t.priority,
      })),
      employees,
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-tasks GET]', err);
    return goErr('Failed to load tasks', 500);
  }
}

interface CreateBody {
  title: string;
  employeeGoId: string;
  category: string;
  assignTo: string;
  dueDate: string;
  priority: string;
  description?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  try {
    const body = (await request.json()) as CreateBody;
    if (!body.title || !body.employeeGoId) return goErr('title and employeeGoId are required');
    const count = await scope.db.gOTask.count();
    const task = await scope.db.gOTask.create({
      data: {
        goTaskId: `T-${1200 + count + 1}`,
        title: body.title,
        employeeGoId: body.employeeGoId,
        category: body.category || 'Manager',
        owner: body.assignTo || 'HR',
        dueDate: body.dueDate ? new Date(body.dueDate) : new Date(),
        status: 'Not started',
        priority: body.priority || 'Medium',
      },
    });
    await scope.db.gOEmployee.update({
      where: { goId: body.employeeGoId },
      data: { pendingTasks: { increment: 1 } },
    });
    return Response.json({
      ok: true,
      task: { goTaskId: task.goTaskId, title: task.title, status: task.status },
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-tasks POST]', err);
    return goErr('Failed to create task', 500);
  }
}
