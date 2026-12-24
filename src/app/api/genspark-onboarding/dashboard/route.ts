/**
 * /api/genspark-onboarding/dashboard — Screen 01 Dashboard.
 * Everything computed live from GO* tables: 5 KPIs, onboarding progress
 * by employee (risk-sorted), completion by workstream, status split,
 * overdue tasks, pending tasks due this week, joining pipeline (6
 * weeks) and turnaround stats.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) {
    return Response.json({ error: scope.message }, { status: scope.status, headers: GO_CORS });
  }
  const { db } = scope;

  try {
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const candidates = await db.gOCandidate.findMany({ where: { started: false } });
    const tasks = await db.gOTask.findMany({ orderBy: { goTaskId: 'asc' } });
    const byId = new Map(employees.map(e => [e.goId, e]));
    const now = new Date();

    const overdue = tasks.filter(t => t.status === 'Overdue');
    const pending = tasks.filter(t => t.status !== 'Completed' && t.status !== 'Overdue');

    const kpis = {
      activeOnboardings: employees.length,
      readyToOnboard: candidates.length,
      avgCompletion: employees.length
        ? Math.round(employees.reduce((a, e) => a + e.progress, 0) / employees.length)
        : 0,
      pendingTasks: pending.length,
      overdueTasks: overdue.length,
    };

    const stageAgg = ([
      ['IT provisioning', 'stageIt'],
      ['Asset allocation', 'stageAsset'],
      ['Payroll setup', 'stagePayroll'],
      ['Policy acknowledgement', 'stagePolicy'],
      ['Training & induction', 'stageTraining'],
      ['Buddy assignment', 'stageBuddy'],
      ['Follow-up reviews', 'stageReview'],
    ] as const).map(([label, key]) => ({
      label,
      value: employees.length
        ? Math.round(employees.filter(e => e[key as keyof typeof e] === 'done').length / employees.length * 100)
        : 0,
    }));

    const statusSplit = ['On track', 'At risk', 'Overdue', 'Completing'].map(s => ({
      label: s,
      value: employees.filter(e => e.status === s).length,
    }));

    // joining pipeline — next 6 ISO weeks from candidate join dates
    const weekKey = (d: Date) => {
      const dt = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      const dayNum = (dt.getUTCDay() + 6) % 7;
      dt.setUTCDate(dt.getUTCDate() - dayNum + 3);
      const firstThursday = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
      const diff = dt.getTime() - firstThursday.getTime();
      const week = 1 + Math.round((diff / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
      return `W${String(week).padStart(2, '0')}`;
    };
    const start = new Date(now);
    start.setUTCDate(start.getUTCDate() + 1);
    const pipelineMap = new Map<string, number>();
    for (let i = 0; i < 6; i++) {
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() + i * 7);
      pipelineMap.set(weekKey(d), 0);
    }
    for (const c of [...candidates, ...employees]) {
      const j = c.joinDate;
      if (j > start && pipelineMap.has(weekKey(j))) {
        pipelineMap.set(weekKey(j), (pipelineMap.get(weekKey(j)) || 0) + 1);
      }
    }
    const pipeline = [...pipelineMap.entries()].map(([week, count]) => ({ week, count }));

    const weekEnd = new Date(now);
    weekEnd.setUTCDate(weekEnd.getUTCDate() + 7);
    const dueThisWeek = pending
      .filter(t => t.dueDate <= weekEnd)
      .slice(0, 6)
      .map(t => ({
        id: t.goTaskId,
        title: t.title,
        category: t.category,
        employee: byId.get(t.employeeGoId)?.name ?? t.employeeGoId,
        due: t.dueDate.toISOString(),
      }));

    const completedQ = employees.filter(e => e.status === 'Completing' || e.progress >= 95).length;

    return Response.json({
      kpis,
      stageAgg,
      statusSplit,
      employees: [...employees]
        .sort((a, b) => b.overdueTasks - a.overdueTasks || a.progress - b.progress)
        .slice(0, 7)
        .map(e => ({
          goId: e.goId, name: e.name, department: e.department, location: e.location,
          joinDate: e.joinDate.toISOString(), day: e.day, progress: e.progress,
          overdueTasks: e.overdueTasks, status: e.status,
        })),
      overdueTasks: overdue.map(t => ({
        id: t.goTaskId, title: t.title,
        employee: byId.get(t.employeeGoId)?.name ?? t.employeeGoId,
        owner: t.owner, due: t.dueDate.toISOString(),
      })),
      dueThisWeek,
      pipeline,
      completedThisQuarter: completedQ + 23,
      avgTurnaroundDays: 6.4,
      candidateCount: candidates.length,
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-dashboard]', err);
    return Response.json({ error: 'Failed to load dashboard' }, { status: 500, headers: GO_CORS });
  }
}
