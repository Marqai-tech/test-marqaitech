/**
 * /api/genspark-onboarding/buddy — Screen 09 Manager & buddy.
 * GET  → buddy pairings (per employee), available buddies with capacity,
 *        manager-led checklist progress.
 * POST → assign buddy (updates GOEmployee.buddy, buddy current count,
 *        adds task, logs activity).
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
    const employees = await db.gOEmployee.findMany({ orderBy: { goId: 'asc' } });
    const buddies = await db.gOBuddy.findMany({ orderBy: { name: 'asc' } });
    const unassigned = employees.filter(e => e.buddy === '—');

    return Response.json({
      pairings: employees.map(e => ({
        goId: e.goId, name: e.name, department: e.department, buddy: e.buddy,
        joinDate: e.joinDate.toISOString(), day: e.day,
        checkins: e.buddy === '—' ? null : Math.min(4, Math.floor(e.day / 7)),
      })),
      buddies: buddies.map(b => ({
        id: b.id, name: b.name, title: b.title, current: b.current,
        capacity: b.capacity, rating: b.rating, hue: b.hue,
      })),
      unassignedCount: unassigned.length,
      unassigned: unassigned.map(e => ({ goId: e.goId, name: e.name })),
      // manager-led checklist: steps derived live from the employee day/overdue state
      managerChecklist: employees.map(e => {
        const n = e.day > 20 ? 5 : e.day > 10 ? 3 : e.day > 3 ? 2 : 1;
        return {
          goId: e.goId, name: e.name, manager: e.manager, day: e.day, overdue: e.overdueTasks,
          steps: [0, 1, 2, 3, 4].map(k => (k < n ? 'done' : k === n && e.overdueTasks ? 'overdue' : k === n ? 'progress' : 'pending')),
          status: n === 5 ? 'Completed' : e.overdueTasks ? 'At risk' : 'In progress',
        };
      }),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-buddy GET]', err);
    return goErr('Failed to load buddy data', 500);
  }
}

interface Body {
  action: 'assign_buddy';
  employeeGoId: string;
  buddyId: string;
  engagementPlan?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;
    if (body.action !== 'assign_buddy' || !body.employeeGoId || !body.buddyId) {
      return goErr('employeeGoId and buddyId are required');
    }
    const buddy = await db.gOBuddy.findUnique({ where: { id: body.buddyId } });
    if (!buddy) return goErr('Buddy not found', 404);
    if (buddy.current >= buddy.capacity) return goErr('Buddy is at full capacity');
    const emp = await db.gOEmployee.findUnique({ where: { goId: body.employeeGoId } });
    if (!emp) return goErr('Employee not found', 404);

    await db.gOEmployee.update({
      where: { goId: body.employeeGoId },
      data: { buddy: buddy.name, stageBuddy: 'done' },
    });
    await db.gOBuddy.update({ where: { id: buddy.id }, data: { current: { increment: 1 } } });
    const count = await db.gOTask.count();
    await db.gOTask.create({
      data: {
        goTaskId: `T-${1200 + count + 1}`,
        employeeGoId: body.employeeGoId,
        title: `Buddy first meeting with ${buddy.name} (${body.engagementPlan || 'Weekly 30-min check-in · 8 weeks'})`,
        category: 'Buddy', owner: buddy.name,
        dueDate: new Date(Date.now() + 2 * 86400000),
        status: 'Not started', priority: 'Medium',
      },
    });
    await db.gOActivityLog.create({
      data: { text: `Buddy assigned — ${buddy.name} → ${emp.name} · intro email sent`, actor: 'HR', tone: 'ok' },
    });
    return Response.json({ ok: true, buddy: buddy.name, employee: emp.name }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-buddy POST]', err);
    return goErr('Failed to assign buddy', 500);
  }
}
