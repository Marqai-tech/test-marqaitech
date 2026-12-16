/**
 * /api/new-onboarding/actions — NEW ONBOARDING module (standalone).
 *
 * POST → executes the row actions from the Employee Onboarding list's
 *       Actions menu. Every action writes to the NewOnboarding* tables and
 *       appends a timeline event so the record's history stays live:
 *
 *   view_profile     (read — handled by /employees/[id])
 *   assign_mentor    { employeeId, name }
 *   assign_buddy     { employeeId, name }
 *   assign_task      { employeeId, title, category, dueDate }
 *   update_status    { employeeId, status }
 *   extend_due_date  { employeeId, days }
 *   send_reminder    { employeeId }
 *   close_onboarding { employeeId }
 *   generate_report  {}
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

const STATUSES = new Set(['in_progress', 'awaiting_manager', 'awaiting_integration', 'completed', 'on_hold']);
const TASK_CATEGORIES = new Set(['document', 'training', 'policy', 'it_setup', 'other']);
const ACTOR = 'Meera Bansal';

async function adjustStat(scope: string, key: string, delta: number, clampAtZero = true) {
  const row = await db.newOnboardingStat.findFirst({ where: { scope, key } });
  if (!row) return;
  const value = clampAtZero ? Math.max(0, row.value + delta) : row.value + delta;
  await db.newOnboardingStat.update({ where: { id: row.id }, data: { value } });
}

async function addTimeline(employeeId: string, action: string, detail: string) {
  await db.newOnboardingTimelineEvent.create({ data: { employeeId, action, detail, actor: ACTOR } });
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      action?: string;
      employeeId?: string;
      name?: string;
      title?: string;
      category?: string;
      dueDate?: string;
      days?: number;
      status?: string;
    } | null;
    if (!body?.action) {
      return NextResponse.json({ error: 'Missing action' }, { status: 400, headers: CORS });
    }
    const { action } = body;

    // ── Generate report (module-level, no employee) ──
    if (action === 'generate_report') {
      const total = await db.newOnboardingEmployee.count();
      const completed = await db.newOnboardingEmployee.count({ where: { status: 'completed' } });
      return NextResponse.json({
        ok: true,
        message: `Onboarding report generated — ${total} records, ${completed} completed`,
        report: { total, completed },
      }, { headers: CORS });
    }

    if (!body.employeeId) {
      return NextResponse.json({ error: 'Missing employeeId' }, { status: 400, headers: CORS });
    }
    const employee = await db.newOnboardingEmployee.findUnique({ where: { id: body.employeeId } });
    if (!employee) {
      return NextResponse.json({ error: 'Onboarding record not found' }, { status: 404, headers: CORS });
    }

    switch (action) {
      // ── Assign Mentor / Assign Buddy ──
      case 'assign_mentor':
      case 'assign_buddy': {
        const name = (body.name || '').trim();
        if (!name) return NextResponse.json({ error: 'Mentor/buddy name is required' }, { status: 400, headers: CORS });
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { buddyMentor: name } });
        await addTimeline(employee.id, action === 'assign_mentor' ? 'Mentor assigned' : 'Buddy assigned', `${name} assigned as ${action === 'assign_mentor' ? 'mentor' : 'buddy'}`);
        return NextResponse.json({ ok: true, message: `${action === 'assign_mentor' ? 'Mentor' : 'Buddy'} ${name} assigned to ${employee.name}` }, { headers: CORS });
      }

      // ── Assign Task ──
      case 'assign_task': {
        const title = (body.title || '').trim();
        const category = TASK_CATEGORIES.has(body.category || '') ? body.category! : 'other';
        if (!title) return NextResponse.json({ error: 'Task title is required' }, { status: 400, headers: CORS });
        const dueDate = body.dueDate ? new Date(body.dueDate) : new Date(Date.now() + 7 * 86400000);
        if (Number.isNaN(dueDate.getTime())) {
          return NextResponse.json({ error: 'Invalid due date' }, { status: 400, headers: CORS });
        }
        await db.newOnboardingTask.create({ data: { employeeId: employee.id, title, category, status: 'pending', dueDate } });
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { pendingTasks: employee.pendingTasks + 1 } });
        await Promise.all([
          adjustStat('list', 'tasks_pending', 1, false),
          adjustStat('dashboard', 'tasks_pending', 1, false),
        ]);
        await addTimeline(employee.id, 'Task assigned', `${title} (${category.replace('_', ' ')})`);
        return NextResponse.json({ ok: true, message: `Task "${title}" assigned to ${employee.name}` }, { headers: CORS });
      }

      // ── Update Status ──
      case 'update_status': {
        const status = body.status || '';
        if (!STATUSES.has(status)) {
          return NextResponse.json({ error: 'Invalid status' }, { status: 400, headers: CORS });
        }
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { status } });
        await addTimeline(employee.id, 'Status updated', `Onboarding status changed to ${status.replace(/_/g, ' ')}`);
        return NextResponse.json({ ok: true, message: `Status updated for ${employee.name}` }, { headers: CORS });
      }

      // ── Extend Due Date ──
      case 'extend_due_date': {
        const days = Math.max(1, Math.min(90, Number(body.days) || 7));
        const overdueTasks = await db.newOnboardingTask.findMany({
          where: { employeeId: employee.id, status: { not: 'completed' }, dueDate: { lt: new Date() } },
        });
        for (const t of overdueTasks) {
          await db.newOnboardingTask.update({
            where: { id: t.id },
            data: { dueDate: new Date(t.dueDate.getTime() + days * 86400000) },
          });
        }
        const cleared = overdueTasks.length;
        if (cleared > 0) {
          const newOverdue = Math.max(0, employee.overdueTasks - cleared);
          await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { overdueTasks: newOverdue } });
          await Promise.all([
            adjustStat('list', 'overdue_tasks', -cleared),
            adjustStat('dashboard', 'tasks_overdue', -cleared),
          ]);
        }
        await addTimeline(employee.id, 'Due date extended', `${cleared} overdue task(s) extended by ${days} day(s)`);
        return NextResponse.json({ ok: true, message: `Due dates extended by ${days} days — ${cleared} overdue task(s) cleared for ${employee.name}` }, { headers: CORS });
      }

      // ── Send Reminder ──
      case 'send_reminder': {
        const pending = await db.newOnboardingTask.count({ where: { employeeId: employee.id, status: { not: 'completed' } } });
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { lastReminderAt: new Date() } });
        await addTimeline(employee.id, 'Reminder sent', `Reminder sent to ${employee.name} (${pending} pending task${pending === 1 ? '' : 's'})`);
        return NextResponse.json({ ok: true, message: `Reminder sent to ${employee.name} for ${pending} pending task${pending === 1 ? '' : 's'}` }, { headers: CORS });
      }

      // ── Close Onboarding ──
      case 'close_onboarding': {
        await db.newOnboardingTask.updateMany({
          where: { employeeId: employee.id, status: { not: 'completed' } },
          data: { status: 'completed', completedAt: new Date() },
        });
        await db.newOnboardingEmployee.update({
          where: { id: employee.id },
          data: { status: 'completed', completion: 100, pendingTasks: 0, overdueTasks: 0, pipelineStage: 'joined' },
        });
        await Promise.all([
          adjustStat('list', 'tasks_pending', -employee.pendingTasks),
          adjustStat('list', 'overdue_tasks', -employee.overdueTasks),
          adjustStat('dashboard', 'tasks_pending', -employee.pendingTasks),
          adjustStat('dashboard', 'tasks_overdue', -employee.overdueTasks),
          adjustStat('dashboard', 'onboarding_completed', 1, false),
        ]);
        await addTimeline(employee.id, 'Onboarding closed', `Onboarding closed — all tasks marked complete`);
        return NextResponse.json({ ok: true, message: `Onboarding closed for ${employee.name}` }, { headers: CORS });
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400, headers: CORS });
    }
  } catch (error) {
    console.error('[new-onboarding/actions] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Action failed' },
      { status: 500, headers: CORS },
    );
  }
}
