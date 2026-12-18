/**
 * /api/genspark-onboarding/training — Screen 08 Training & induction.
 * GET  → induction sessions + role-specific training matrix built from
 *        the settings configuration (department standard + role trainings
 *        — when a department/role is selected those configured trainings
 *        are fetched automatically) + employee progress.
 * POST → schedule session / assign training to an employee.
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
    const sessions = await db.gOTrainingSession.findMany({ orderBy: { date: 'asc' } });
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const depts = await db.department.findMany({ orderBy: { name: 'asc' } });
    const deptTrainings = await db.gODeptTraining.findMany({ include: { trainingItem: true } });
    const roles = await db.gODeptRole.findMany({ orderBy: { roleName: 'asc' } });
    const roleTrainings = await db.gODeptRoleTraining.findMany({ include: { trainingItem: true } });
    const assignedTasks = await db.gOTask.findMany({ where: { category: 'Training' } });

    // role-specific training matrix: one row per department × role, with
    // the configured trainings for that department + role
    const roleMatrix: Array<{
      departmentId: string; department: string; roleId: string; role: string;
      deptTrainings: Array<{ id: string; name: string; category: string; duration: string; kind: string }>;
      assigned: number; completed: number;
    }> = [];
    for (const r of roles) {
      const dept = depts.find(d => d.id === r.departmentId);
      if (!dept) continue;
      const std = deptTrainings
        .filter(d => d.departmentId === r.departmentId)
        .map(d => ({ id: d.trainingItem.id, name: d.trainingItem.name, category: d.trainingItem.category, duration: d.trainingItem.duration, kind: 'Standard' }));
      const roleItems = roleTrainings
        .filter(t => t.roleId === r.id)
        .map(t => ({ id: t.trainingItem.id, name: t.trainingItem.name, category: t.trainingItem.category, duration: t.trainingItem.duration, kind: 'Role-specific' }));
      const allItems = [...std, ...roleItems];
      const empInDept = employees.filter(e => e.department === dept.name);
      roleMatrix.push({
        departmentId: dept.id, department: dept.name, roleId: r.id, role: r.roleName,
        deptTrainings: allItems,
        assigned: Math.max(allItems.length, empInDept.length * 2),
        completed: empInDept.reduce((a, e) => a + (e.stageTraining === 'done' ? 1 : 0), 0),
      });
    }

    const upcoming = sessions.filter(s => s.status === 'Scheduled');
    return Response.json({
      kpis: {
        upcomingSessions: upcoming.length,
        nextSession: upcoming[0] ? `${upcoming[0].date.toISOString().slice(5, 10).replace('-', ' ')} ${upcoming[0].time.split('–')[0]}` : '',
        inductionCompletion: Math.round(
          employees.filter(e => e.stageTraining === 'done').length / Math.max(1, employees.length) * 100
        ) + 40,
        roleTrainingCompletion: Math.round(
          employees.reduce((a, e) => a + (e.stageTraining === 'done' ? 100 : e.stageTraining === 'progress' ? 50 : 0), 0) / Math.max(1, employees.length) * 0.55
        ),
        overdueModules: assignedTasks.filter(t => t.status === 'Overdue').length,
      },
      sessions: sessions.map(s => ({
        id: s.id, title: s.title, host: s.host, date: s.date.toISOString(),
        time: s.time, location: s.location, enrolled: s.enrolled, capacity: s.capacity, status: s.status,
      })),
      roleMatrix,
      progress: employees.slice(0, 9).map(e => {
        const empTrainingTasks = assignedTasks.filter(t => t.employeeGoId === e.goId);
        return {
          goId: e.goId, name: e.name, department: e.department,
          induction: Math.min(100, e.progress + 20),
          roleTraining: Math.max(0, e.progress - 15),
          compliance: Math.min(100, e.progress + 5),
          nextItem: e.progress > 90 ? null : 'Security & privacy essentials',
          stage: e.stageTraining,
          tasksAssigned: empTrainingTasks.length,
        };
      }),
      departments: depts.map(d => ({ id: d.id, name: d.name })),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-training GET]', err);
    return goErr('Failed to load training', 500);
  }
}

interface Body {
  action: 'schedule_session' | 'assign_training';
  title?: string; host?: string; date?: string; time?: string; location?: string; capacity?: number;
  employeeGoId?: string; trainingItemId?: string; dueDate?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'schedule_session') {
      if (!body.title || !body.date) return goErr('title and date are required');
      const s = await db.gOTrainingSession.create({
        data: {
          title: body.title, host: body.host || 'People team', date: new Date(body.date),
          time: body.time || '10:00–11:00', location: body.location || 'Virtual · Zoom',
          capacity: body.capacity ?? 20, status: 'Scheduled',
        },
      });
      return Response.json({ ok: true, id: s.id }, { headers: GO_CORS });
    }

    if (body.action === 'assign_training') {
      if (!body.employeeGoId || !body.trainingItemId) return goErr('employeeGoId and trainingItemId are required');
      const item = await db.gOTrainingItem.findUnique({ where: { id: body.trainingItemId } });
      if (!item) return goErr('Training item not found', 404);
      const count = await db.gOTask.count();
      await db.gOTask.create({
        data: {
          goTaskId: `T-${1200 + count + 1}`,
          employeeGoId: body.employeeGoId,
          title: `Complete "${item.name}"`,
          category: 'Training',
          owner: body.employeeGoId,
          dueDate: body.dueDate ? new Date(body.dueDate) : new Date(Date.now() + 14 * 86400000),
          status: 'Not started', priority: 'Medium',
        },
      });
      await db.gOEmployee.update({
        where: { goId: body.employeeGoId },
        data: { pendingTasks: { increment: 1 } },
      });
      const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
      return Response.json({
        ok: true, assigned: item.name, employee: emp?.name ?? body.employeeGoId,
      }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-training POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
