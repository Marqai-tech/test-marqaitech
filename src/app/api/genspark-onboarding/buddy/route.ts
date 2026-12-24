/**
 * /api/genspark-onboarding/buddy — Screen 09 Manager & buddy.
 *
 * Department-filtered assignment (approved workflow):
 *   · BUDDY candidates  → active EMPLOYEE-MODULE employees of the SAME
 *     department as the onboarding employee.
 *   · MANAGER candidates → same-department employees who manage someone
 *     (appear as reportingManagerId) or hold a manager/lead/head title.
 *
 * Manager-led sessions — once a MANAGER is assigned, HR schedules the 5
 * fixed sessions (Welcome call, Team intro, 30-60-90 plan, First project,
 * Weekly 1:1 set). Every session carries a DUE DATE; pending sessions are
 * shown and can be marked DONE (feeds the checklist ✓ … ! –).
 *
 * GET  → pairings, department-filtered buddy/manager candidates per
 *        employee, manager sessions (pending + done), manager-led checklist.
 * POST → assign_buddy / assign_manager / schedule_manager_sessions /
 *        complete_manager_session.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';
import { GO_MANAGER_SESSION_TYPES } from '@/lib/go-scope';

export const dynamic = 'force-dynamic';

const MANAGER_TITLE_RE = /manager|lead|head|director|supervisor|sr\.|senior/i;

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

interface DeptCandidate {
  employeeId: string;
  name: string;
  title: string;
  department: string;
  isManager: boolean;
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const managerSessions = await db.gOManagerSession.findMany({ orderBy: { dueDate: 'asc' } });

    // employee-module records for department-filtered assignment
    // (Employee uses firstName/lastName — combined into a display name)
    const activeEmployees = await db.employee.findMany({
      where: { status: 'active' },
      select: {
        id: true, employeeId: true, firstName: true, lastName: true, departmentId: true,
        designation: { select: { title: true } },
        department: { select: { name: true } },
      },
    });
    const empName = (e: { firstName: string; lastName: string }) =>
      `${e.firstName} ${e.lastName}`.trim();
    // who is actually a manager? employees referenced as reportingManagerId
    const reporters = await db.employee.findMany({
      where: { reportingManagerId: { not: null } },
      select: { reportingManagerId: true },
    });
    const managerIdSet = new Set(reporters.map(r => r.reportingManagerId as string));

    const candidatesByDept = new Map<string, DeptCandidate[]>();
    for (const e of activeEmployees) {
      if (!e.departmentId || !e.department) continue;
      const cand: DeptCandidate = {
        employeeId: e.employeeId,
        name: empName(e),
        title: e.designation?.title ?? '',
        department: e.department.name,
        isManager: managerIdSet.has(e.id) || MANAGER_TITLE_RE.test(e.designation?.title ?? ''),
      };
      const list = candidatesByDept.get(e.departmentId) ?? [];
      list.push(cand);
      candidatesByDept.set(e.departmentId, list);
    }

    const pairings = employees.map(e => {
      const deptCands = e.departmentId ? candidatesByDept.get(e.departmentId) ?? [] : [];
      const empSessions = managerSessions.filter(s => s.employeeGoId === e.goId);
      const doneCount = empSessions.filter(s => s.status === 'done').length;
      const overdueCount = empSessions.filter(
        s => s.status === 'pending' && s.dueDate.getTime() < Date.now(),
      ).length;
      // checklist: 5 fixed session columns
      const steps = GO_MANAGER_SESSION_TYPES.map(({ type }) => {
        const s = empSessions.find(x => x.type === type);
        if (!s) return { state: 'pending', dueDate: null, status: 'not-scheduled' };
        if (s.status === 'done') return { state: 'done', dueDate: s.dueDate.toISOString(), status: 'done' };
        if (s.dueDate.getTime() < Date.now()) return { state: 'overdue', dueDate: s.dueDate.toISOString(), status: 'overdue' };
        return { state: 'progress', dueDate: s.dueDate.toISOString(), status: 'pending' };
      });
      const checklistStatus = empSessions.length === 0
        ? (e.manager && e.manager !== '—' ? 'Not scheduled' : 'No manager')
        : doneCount === GO_MANAGER_SESSION_TYPES.length ? 'Completed'
        : overdueCount > 0 ? 'At risk'
        : 'In progress';
      return {
        goId: e.goId, name: e.name, department: e.department, departmentId: e.departmentId,
        manager: e.manager, buddy: e.buddy,
        joinDate: e.joinDate.toISOString(), day: e.day,
        checkins: e.buddy === '—' ? null : Math.min(4, Math.floor(e.day / 7)),
        managerAssigned: Boolean(e.manager && e.manager !== '—'),
        buddyCandidates: deptCands.map(c => ({
          name: c.name, title: c.title, department: c.department,
        })),
        managerCandidates: (deptCands.filter(c => c.isManager).length > 0
          ? deptCands.filter(c => c.isManager)
          : deptCands
        ).map(c => ({ name: c.name, title: c.title, department: c.department })),
        sessions: empSessions.map(s => ({
          id: s.id, type: s.type, title: s.title, managerName: s.managerName,
          dueDate: s.dueDate.toISOString(),
          completedAt: s.completedAt?.toISOString() ?? null,
          status: s.status,
        })),
        managerChecklist: {
          goId: e.goId, name: e.name, manager: e.manager, day: e.day,
          steps, status: checklistStatus,
          sessionsDone: doneCount, sessionsTotal: GO_MANAGER_SESSION_TYPES.length,
        },
      };
    });

    return Response.json({
      pairings,
      unassignedBuddy: pairings.filter(p => p.buddy === '—').length,
      unassignedManager: pairings.filter(p => !p.managerAssigned).length,
      pendingSessions: managerSessions.filter(s => s.status === 'pending').length,
      overdueSessions: managerSessions.filter(
        s => s.status === 'pending' && s.dueDate.getTime() < Date.now(),
      ).length,
      managerChecklist: pairings.map(p => p.managerChecklist),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-buddy GET]', err);
    return goErr('Failed to load buddy data', 500);
  }
}

interface Body {
  action: 'assign_buddy' | 'assign_manager' | 'schedule_manager_sessions' | 'complete_manager_session';
  employeeGoId: string;
  buddyName?: string;
  managerName?: string;
  sessions?: Array<{ type: string; dueDate: string }>;
  sessionId?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;
    if (!body.employeeGoId) return goErr('employeeGoId is required');
    const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
    if (!emp) return goErr('Employee not found', 404);

    if (body.action === 'assign_buddy') {
      if (!body.buddyName?.trim()) return goErr('buddyName is required');
      // department filter: buddy must belong to the employee's department
      const deptEmps = emp.departmentId
        ? await db.employee.findMany({
            where: { status: 'active', departmentId: emp.departmentId },
            select: { id: true, firstName: true, lastName: true, designation: { select: { title: true } } },
          })
        : [];
      const match = deptEmps.find(x => `${x.firstName} ${x.lastName}`.trim() === body.buddyName!.trim());
      if (!match) return goErr('Buddy must be an active employee of the same department');
      const buddyName = `${match.firstName} ${match.lastName}`.trim();
      await db.gOEmployee.update({
        where: { goId: body.employeeGoId },
        data: { buddy: buddyName, stageBuddy: 'done' },
      });
      const count = await db.gOTask.count();
      await db.gOTask.create({
        data: {
          goTaskId: `T-${1200 + count + 1}`,
          employeeGoId: body.employeeGoId,
          title: `Buddy first meeting with ${buddyName} (Weekly 30-min check-in · 8 weeks)`,
          category: 'Buddy', owner: buddyName,
          dueDate: new Date(Date.now() + 2 * 86400000),
          status: 'Not started', priority: 'Medium',
        },
      });
      await db.gOActivityLog.create({
        data: { text: `Buddy assigned — ${buddyName} → ${emp.name} (${emp.department}) · intro email sent`, actor: 'HR', tone: 'ok' },
      });
      return Response.json({ ok: true, buddy: buddyName, employee: emp.name }, { headers: GO_CORS });
    }

    if (body.action === 'assign_manager') {
      if (!body.managerName?.trim()) return goErr('managerName is required');
      // department filter: manager must belong to the employee's department
      // and be an actual manager (referenced or manager-title)
      const deptEmps = emp.departmentId
        ? await db.employee.findMany({
            where: { status: 'active', departmentId: emp.departmentId },
            select: { id: true, firstName: true, lastName: true, designation: { select: { title: true } } },
          })
        : [];
      const match = deptEmps.find(x => `${x.firstName} ${x.lastName}`.trim() === body.managerName!.trim());
      if (!match) return goErr('Manager must be an employee of the same department');
      const managerName = `${match.firstName} ${match.lastName}`.trim();
      const reporters = await db.employee.count({ where: { reportingManagerId: match.id } });
      if (reporters === 0 && !MANAGER_TITLE_RE.test(match.designation?.title ?? '')) {
        return goErr('Selected employee is not a manager (no reports or manager title)');
      }
      await db.gOEmployee.update({
        where: { goId: body.employeeGoId },
        data: { manager: managerName },
      });
      await db.gOActivityLog.create({
        data: { text: `Manager assigned — ${managerName} → ${emp.name} (${emp.department}) · manager-led sessions can now be scheduled`, actor: 'HR', tone: 'ok' },
      });
      return Response.json({ ok: true, manager: managerName, employee: emp.name }, { headers: GO_CORS });
    }

    if (body.action === 'schedule_manager_sessions') {
      // once a manager is assigned, HR schedules the 5 manager-led sessions
      if (!emp.manager || emp.manager === '—') {
        return goErr('Assign a manager first — sessions are manager-led');
      }
      if (!body.sessions?.length) return goErr('sessions (type + dueDate) are required');
      const valid = new Set(GO_MANAGER_SESSION_TYPES.map(s => s.type));
      let created = 0;
      for (const s of body.sessions) {
        if (!valid.has(s.type)) continue;
        const def = GO_MANAGER_SESSION_TYPES.find(x => x.type === s.type);
        if (!def || !s.dueDate) continue;
        const due = new Date(s.dueDate);
        if (Number.isNaN(due.getTime())) continue;
        await db.gOManagerSession.upsert({
          where: { employeeGoId_type: { employeeGoId: body.employeeGoId, type: s.type } },
          create: {
            employeeGoId: body.employeeGoId, type: s.type, title: def.title,
            managerName: emp.manager, dueDate: due, status: 'pending',
          },
          update: { dueDate: due, managerName: emp.manager },
        });
        created++;
      }
      await db.gOActivityLog.create({
        data: { text: `${created} manager-led sessions scheduled for ${emp.name} with ${emp.manager}`, actor: 'HR', tone: 'ok' },
      });
      return Response.json({ ok: true, created, employee: emp.name }, { headers: GO_CORS });
    }

    if (body.action === 'complete_manager_session') {
      if (!body.sessionId) return goErr('sessionId is required');
      const s = await db.gOManagerSession.findUnique({ where: { id: body.sessionId } });
      if (!s || s.employeeGoId !== body.employeeGoId) return goErr('Session not found', 404);
      await db.gOManagerSession.update({
        where: { id: body.sessionId },
        data: { status: 'done', completedAt: new Date() },
      });
      return Response.json({ ok: true, session: s.title, employee: emp.name }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-buddy POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
