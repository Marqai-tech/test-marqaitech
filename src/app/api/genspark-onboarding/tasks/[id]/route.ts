/**
 * /api/genspark-onboarding/tasks/[id] — PATCH task status
 * (board drag/checkbox completion writes here).
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { id } = await params;
  try {
    const body = (await request.json()) as { status?: string };
    if (!body.status) return goErr('status is required');
    const existing = await scope.db.gOTask.findUnique({ where: { goTaskId: id } });
    if (!existing) return goErr('Task not found', 404);
    const task = await scope.db.gOTask.update({
      where: { goTaskId: id },
      data: { status: body.status },
    });
    // keep the employee's pending count in sync
    const wasPending = existing.status !== 'Completed';
    const isPending = body.status !== 'Completed';
    if (wasPending && !isPending) {
      await scope.db.gOEmployee.update({
        where: { goId: existing.employeeGoId },
        data: { pendingTasks: { decrement: 1 } },
      });
    } else if (!wasPending && isPending) {
      await scope.db.gOEmployee.update({
        where: { goId: existing.employeeGoId },
        data: { pendingTasks: { increment: 1 } },
      });
    }
    return Response.json({ ok: true, status: task.status }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-task PATCH]', err);
    return goErr('Failed to update task', 500);
  }
}
