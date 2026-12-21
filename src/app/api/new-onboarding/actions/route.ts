/**
 * /api/new-onboarding/actions — NEW ONBOARDING module.
 *
 * POST → executes the row actions from the Employee Onboarding list's
 * Actions menu. Every action is authenticated and writes through to BOTH
 * the module's mirror tables and the canonical records the pipeline is
 * built on (OnboardingTask / PreboardingCandidate), then recomputes the
 * derived counters so the list and dashboard stay live:
 *
 *   view_profile     (read — handled by /employees/[id])
 *   assign_buddy     { employeeId, buddyEmployeeId }
 *   assign_mentor    { employeeId, mentorEmployeeId }
 *   assign_task      { employeeId, title, category, dueDate }
 *   update_status    { employeeId, status }
 *   extend_due_date  { employeeId, days }
 *   send_reminder    { employeeId }
 *   close_onboarding { employeeId }
 *   generate_report  {}
 */
import { NextRequest, NextResponse } from 'next/server';
import { db as platformDb } from '@/lib/db';
import { recomputeOnboardingRecord, toCanonicalCategory } from '@/lib/new-onboarding-sync';
import { resolveNewOnboardingScope } from '@/lib/new-onboarding-api';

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
const TASK_CATEGORIES = new Set(['document', 'training', 'policy', 'it_setup', 'assets', 'other']);

async function actorName(userId: string, role: string): Promise<string> {
  if (role === 'system') return 'System';
  try {
    const u = await platformDb.user.findUnique({ where: { id: userId }, select: { name: true } });
    return u?.name || 'HR';
  } catch {
    return 'HR';
  }
}

async function addTimeline(db: typeof platformDb, employeeId: string, action: string, detail: string, actor: string) {
  await db.newOnboardingTimelineEvent.create({ data: { employeeId, action, detail, actor } });
}

export async function POST(request: NextRequest) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db, userId, role } = scope;
  const actor = await actorName(userId, role);

  try {
    const body = (await request.json().catch(() => null)) as {
      action?: string;
      employeeId?: string;
      buddyEmployeeId?: string;
      mentorEmployeeId?: string;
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
      const [total, completed, pending, overdue] = await Promise.all([
        db.newOnboardingEmployee.count(),
        db.newOnboardingEmployee.count({ where: { status: 'completed' } }),
        db.newOnboardingTask.count({ where: { status: { not: 'completed' } } }),
        db.newOnboardingTask.count({ where: { status: { not: 'completed' }, dueDate: { lt: new Date() } } }),
      ]);
      return NextResponse.json(
        {
          ok: true,
          message: `Onboarding report generated — ${total} records, ${completed} completed, ${pending} pending tasks, ${overdue} overdue`,
          report: { total, completed, pendingTasks: pending, overdueTasks: overdue },
        },
        { headers: CORS },
      );
    }

    if (!body.employeeId) {
      return NextResponse.json({ error: 'Missing employeeId' }, { status: 400, headers: CORS });
    }
    const employee = await db.newOnboardingEmployee.findUnique({ where: { id: body.employeeId } });
    if (!employee) {
      return NextResponse.json({ error: 'Onboarding record not found' }, { status: 404, headers: CORS });
    }

    switch (action) {
      // ── Assign Buddy — writes the canonical PreboardingCandidate link ──
      case 'assign_buddy': {
        const buddyId = (body.buddyEmployeeId || '').trim();
        if (!buddyId) {
          return NextResponse.json({ error: 'Pick a buddy first' }, { status: 400, headers: CORS });
        }
        const buddy = await db.employee.findUnique({
          where: { id: buddyId },
          select: { firstName: true, lastName: true },
        });
        if (!buddy) {
          return NextResponse.json({ error: 'Buddy employee not found' }, { status: 404, headers: CORS });
        }
        const name = `${buddy.firstName} ${buddy.lastName}`.trim();
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { buddyMentor: name } });
        if (employee.preboardingCandidateId) {
          await db.preboardingCandidate
            .update({ where: { id: employee.preboardingCandidateId }, data: { buddyEmployeeId: buddyId } })
            .catch(() => undefined);
        }
        // mirror onto the canonical buddy_setup task so the onboarding
        // task list knows who the buddy is
        if (employee.employeeRecordId) {
          await db.onboardingTask
            .updateMany({
              where: { employeeId: employee.employeeRecordId, category: 'buddy_setup' },
              data: { buddyEmployeeId: buddyId },
            })
            .catch(() => undefined);
        }
        await addTimeline(db, employee.id, 'Buddy assigned', `${name} assigned as Day-1 buddy`, actor);
        return NextResponse.json({ ok: true, message: `Buddy ${name} assigned to ${employee.name}` }, { headers: CORS });
      }

      // ── Assign Mentor — writes the canonical training-task mentor ──
      case 'assign_mentor': {
        const mentorId = (body.mentorEmployeeId || '').trim();
        if (!mentorId) {
          return NextResponse.json({ error: 'Pick a mentor first' }, { status: 400, headers: CORS });
        }
        const mentor = await db.employee.findUnique({
          where: { id: mentorId },
          select: { firstName: true, lastName: true },
        });
        if (!mentor) {
          return NextResponse.json({ error: 'Mentor employee not found' }, { status: 404, headers: CORS });
        }
        const name = `${mentor.firstName} ${mentor.lastName}`.trim();
        await db.newOnboardingEmployee.update({
          where: { id: employee.id },
          data: { mentorEmployeeId: mentorId, mentorName: name },
        });
        if (employee.employeeRecordId) {
          await db.onboardingTask
            .updateMany({
              where: { employeeId: employee.employeeRecordId, category: 'training' },
              data: { mentorEmployeeId: mentorId },
            })
            .catch(() => undefined);
        }
        await addTimeline(db, employee.id, 'Mentor assigned', `${name} assigned as onboarding mentor`, actor);
        return NextResponse.json({ ok: true, message: `Mentor ${name} assigned to ${employee.name}` }, { headers: CORS });
      }

      // ── Assign Task — creates the canonical task + mirrors it ──
      case 'assign_task': {
        const title = (body.title || '').trim();
        const category = TASK_CATEGORIES.has(body.category || '') ? body.category! : 'other';
        if (!title) {
          return NextResponse.json({ error: 'Task title is required' }, { status: 400, headers: CORS });
        }
        const dueDate = body.dueDate ? new Date(body.dueDate) : new Date(Date.now() + 7 * 86400000);
        if (Number.isNaN(dueDate.getTime())) {
          return NextResponse.json({ error: 'Invalid due date' }, { status: 400, headers: CORS });
        }

        // canonical OnboardingTask first (single source of truth) …
        let sourceTaskId: string | null = null;
        if (employee.employeeRecordId) {
          const canonical = await db.onboardingTask
            .create({
              data: {
                employeeId: employee.employeeRecordId,
                task: title,
                category: toCanonicalCategory(category),
                status: 'pending',
                dueDate,
                preboardingCandidateId: employee.preboardingCandidateId,
                assignedBy: actor,
              },
            })
            .catch(() => null);
          sourceTaskId = canonical?.id || null;
        }
        // … then the module mirror
        await db.newOnboardingTask.create({
          data: {
            employeeId: employee.id,
            title,
            category,
            status: 'pending',
            dueDate,
            sourceTaskId,
          },
        });
        await recomputeOnboardingRecord(db, employee.id);
        await addTimeline(db, employee.id, 'Task assigned', `${title} (${category.replace('_', ' ')})`, actor);
        return NextResponse.json({ ok: true, message: `Task "${title}" assigned to ${employee.name}` }, { headers: CORS });
      }

      // ── Update Status — mirrors to the preboarding record ──
      case 'update_status': {
        const status = body.status || '';
        if (!STATUSES.has(status)) {
          return NextResponse.json({ error: 'Invalid status' }, { status: 400, headers: CORS });
        }
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { status } });
        if (employee.preboardingCandidateId) {
          await db.preboardingCandidate
            .update({ where: { id: employee.preboardingCandidateId }, data: { onboardingStatus: status } })
            .catch(() => undefined);
        }
        await addTimeline(db, employee.id, 'Status updated', `Onboarding status changed to ${status.replace(/_/g, ' ')}`, actor);
        return NextResponse.json({ ok: true, message: `Status updated for ${employee.name}` }, { headers: CORS });
      }

      // ── Extend Due Date (overdue tasks move forward) ──
      case 'extend_due_date': {
        const days = Math.max(1, Math.min(90, Number(body.days) || 7));
        const overdueTasks = await db.newOnboardingTask.findMany({
          where: { employeeId: employee.id, status: { not: 'completed' }, dueDate: { lt: new Date() } },
        });
        for (const t of overdueTasks) {
          const newDue = new Date(t.dueDate.getTime() + days * 86400000);
          await db.newOnboardingTask.update({ where: { id: t.id }, data: { dueDate: newDue } });
          if (t.sourceTaskId) {
            await db.onboardingTask
              .update({
                where: { id: t.sourceTaskId },
                data: { dueDate: newDue },
              })
              .catch(() => undefined);
          }
        }
        await recomputeOnboardingRecord(db, employee.id);
        await addTimeline(db, employee.id, 'Due date extended', `${overdueTasks.length} overdue task(s) extended by ${days} day(s)`, actor);
        return NextResponse.json(
          { ok: true, message: `Due dates extended by ${days} days — ${overdueTasks.length} overdue task(s) cleared for ${employee.name}` },
          { headers: CORS },
        );
      }

      // ── Send Reminder ──
      case 'send_reminder': {
        const pending = await db.newOnboardingTask.count({
          where: { employeeId: employee.id, status: { not: 'completed' } },
        });
        await db.newOnboardingEmployee.update({ where: { id: employee.id }, data: { lastReminderAt: new Date() } });
        if (employee.employeeRecordId) {
          await db.onboardingTask
            .updateMany({
              where: { employeeId: employee.employeeRecordId, status: { not: 'completed' } },
              data: { lastRemindedAt: new Date() },
            })
            .catch(() => undefined);
        }
        await addTimeline(db, employee.id, 'Reminder sent', `Reminder sent to ${employee.name} (${pending} pending task${pending === 1 ? '' : 's'})`, actor);
        return NextResponse.json(
          { ok: true, message: `Reminder sent to ${employee.name} for ${pending} pending task${pending === 1 ? '' : 's'}` },
          { headers: CORS },
        );
      }

      // ── Close Onboarding — completes both task stores + preboarding mirror ──
      case 'close_onboarding': {
        const now = new Date();
        await db.newOnboardingTask.updateMany({
          where: { employeeId: employee.id, status: { not: 'completed' } },
          data: { status: 'completed', completedAt: now },
        });
        if (employee.employeeRecordId) {
          await db.onboardingTask
            .updateMany({
              where: { employeeId: employee.employeeRecordId, status: { not: 'completed' } },
              data: { status: 'completed', completedDate: now },
            })
            .catch(() => undefined);
        }
        await db.newOnboardingEmployee.update({
          where: { id: employee.id },
          data: { status: 'completed', completion: 100, pendingTasks: 0, overdueTasks: 0, pipelineStage: 'joined' },
        });
        if (employee.preboardingCandidateId) {
          await db.preboardingCandidate
            .update({ where: { id: employee.preboardingCandidateId }, data: { onboardingStatus: 'completed' } })
            .catch(() => undefined);
        }
        await recomputeOnboardingRecord(db, employee.id);
        await addTimeline(db, employee.id, 'Onboarding closed', 'Onboarding closed — all tasks marked complete', actor);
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
