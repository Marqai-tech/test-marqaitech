/**
 * /api/genspark-onboarding/training — Screen 08 Training & induction.
 * GET  → induction sessions (with scope + due date), role-specific matrix
 *        built from the SCOPE MODEL (general / department / designation
 *        items — when a department+designation is selected those configured
 *        trainings are fetched automatically) + employee progress.
 *        ?departmentId=&designationId= → selection preview.
 * POST → schedule_session (General OR department [+ designation], due date)
 *        / assign_training to an employee.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';
import { loadMasters, resolveScopedTrainings, validateScopeSelection, scopeLabel } from '@/lib/go-scope';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const { searchParams } = new URL(request.url);
    const selDeptId = searchParams.get('departmentId');
    const selDesigId = searchParams.get('designationId');

    const sessions = await db.gOTrainingSession.findMany({ orderBy: { date: 'asc' } });
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const masters = await loadMasters(db);
    const assignedTasks = await db.gOTask.findMany({ where: { category: 'Training' } });
    const scopedItems = await db.gOTrainingItem.findMany({
      where: { status: 'Active', scope: { in: ['department', 'designation'] } },
      orderBy: [{ departmentName: 'asc' }, { designationName: 'asc' }, { name: 'asc' }],
    });

    // role-specific matrix — one row per department × designation that has
    // scoped trainings (department items apply to all designations of the
    // department; designation items only to their own combination).
    const combos = new Map<string, { department: string; designation: string }>();
    for (const it of scopedItems) {
      if (!it.departmentName) continue;
      const key = `${it.departmentName}||${it.designationName ?? ''}`;
      if (!combos.has(key)) combos.set(key, { department: it.departmentName, designation: it.designationName ?? '' });
    }
    // also list department rows for department-scoped items (designation '')
    const roleMatrix = [...combos.entries()].map(([, combo]) => {
      const deptId = masters.departments.find(d => d.name === combo.department)?.id ?? '';
      const desigId = masters.designations.find(x => x.departmentId === deptId && x.title === combo.designation)?.id ?? null;
      const items = scopedItems.filter(it =>
        it.departmentName === combo.department &&
        (it.scope === 'department' || it.designationName === combo.designation),
      );
      const empInDept = employees.filter(e => e.department === combo.department &&
        (!combo.designation || e.role === combo.designation));
      return {
        departmentId: deptId,
        department: combo.designation ? combo.department : `${combo.department} (all designations)`,
        roleId: desigId ?? '',
        role: combo.designation,
        deptTrainings: items.map(t => ({
          id: t.id, name: t.name, duration: t.duration,
          kind: t.scope === 'department' ? 'Department' : 'Designation',
        })),
        assigned: Math.max(items.length, empInDept.length * 2),
        completed: empInDept.reduce((a, e) => a + (e.stageTraining === 'done' ? 1 : 0), 0),
      };
    });

    // selection preview (department + designation → auto-fetched trainings)
    let selection: Awaited<ReturnType<typeof resolveScopedTrainings>> | null = null;
    if (selDeptId) {
      selection = await resolveScopedTrainings(db, selDeptId, selDesigId);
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
        scope: s.scope,
        scopeLabel: scopeLabel(s.scope, s.departmentName, s.designationName),
      })),
      roleMatrix,
      selection,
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
      departments: masters.departments,
      designations: masters.designations,
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-training GET]', err);
    return goErr('Failed to load training', 500);
  }
}

interface Body {
  action: 'schedule_session' | 'assign_training';
  title?: string; host?: string; date?: string; time?: string; location?: string; capacity?: number;
  scope?: string; departmentId?: string; designationId?: string;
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
      // scope model — General (all employees; department/designation NOT
      // used) or a specific department (+ designation).
      const scopeKind = body.scope || 'general';
      const check = await validateScopeSelection(db, scopeKind, body.departmentId, body.designationId);
      if (check.error) return goErr(check.error);
      const s = await db.gOTrainingSession.create({
        data: {
          title: body.title, host: body.host || 'People team', date: new Date(body.date),
          time: body.time || '10:00–11:00', location: body.location || 'Virtual · Zoom',
          scope: scopeKind,
          departmentId: check.department?.id ?? null,
          departmentName: check.department?.name ?? null,
          designationId: check.designation?.id ?? null,
          designationName: check.designation?.title ?? null,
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
