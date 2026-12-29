/**
 * Onboarding Task Reminders — scheduled sweep (Vercel Cron)
 *
 *   GET /api/cron/onboarding-reminders?secret=CRON_SECRET
 *
 * Honours the Onboarding Settings (category='onboarding' Setting rows — the
 * /onboarding/settings screen):
 *   - taskReminders        (default ON)  → notify owners/HR about tasks due
 *                                          within 2 days or overdue (max one
 *                                          reminder per task per 24h)
 *   - escalationReminders  (default ON)  → additionally escalate OVERDUE tasks
 *                                          to the configured escalationOwner
 *                                          (hr | manager | it | finance)
 *   - documentReminders    (default ON)  → remind preboarding-linked hires with
 *                                          unapproved required documents (24h
 *                                          dedupe by notification title)
 *   - retentionMonths      (default 36)  → data-retention review notice for
 *                                          preboarding candidate records older
 *                                          than the configured window
 *
 * Recommended schedule: daily. Configure in vercel.json crons.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { ensureMilestoneTemplates, backfillMilestoneTasks } from '@/lib/onboarding-milestones';
import { readOnboardingSettings } from '@/lib/onboarding-settings';

const CRON_SECRET = process.env.CRON_SECRET || '3boxes-hrms-cron-2026';
const REMINDER_WINDOW_DAYS = 2;
const REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/** Resolve users for an escalation owner key. */
async function escalationRecipients(db: any, owner: string, employeeUserId: string | null, managerEmployeeId: string | null): Promise<string[]> {
  const o = String(owner || 'hr').toLowerCase();
  try {
    if (o === 'manager') {
      if (!managerEmployeeId) return [];
      const rows = await db.$queryRawUnsafe(
        `SELECT "userId" FROM "Employee" WHERE "id" = $1 AND "userId" IS NOT NULL LIMIT 1`,
        managerEmployeeId,
      ).catch(() => []) as any[];
      return rows[0]?.userId ? [String(rows[0].userId)] : [];
    }
    const roleMap: Record<string, string[]> = {
      hr: ['hr_admin', 'company_hr_admin', 'admin', 'hrhead'],
      it: ['it_admin', 'it', 'admin'],
      finance: ['finance', 'finance_admin'],
    };
    const roles = roleMap[o] || ['hr_admin', 'company_hr_admin', 'admin'];
    const users = await db.user.findMany({
      where: { role: { in: roles }, status: 'active' },
      select: { id: true },
      take: 20,
    }).catch(() => []);
    return (users as any[]).map((u) => String(u.id));
  } catch { return []; }
}

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const searchParams = new URL(request.url).searchParams;
    // Accept the secret via query param OR Vercel Cron's Authorization: Bearer header
    const bearer = request.headers.get('authorization');
    const bearerToken = bearer?.startsWith('Bearer ') ? bearer.slice(7).trim() : null;
    if (searchParams.get('secret') !== CRON_SECRET && bearerToken !== CRON_SECRET) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }

    const now = new Date();
    const windowEnd = new Date(now.getTime() + REMINDER_WINDOW_DAYS * 24 * 60 * 60 * 1000);

    // ── Onboarding Settings drive the whole sweep (BRD §10.2) ──
    const settings = await readOnboardingSettings(db, null).catch(() => null) || null;

    // BRD Figure 1.2 — self-heal the Day 7/30/60/90 milestone templates so
    // every new joiner's task list includes the follow-up milestones, and
    // backfill the milestone tasks for joiners already in onboarding.
    const milestoneTemplatesAdded = await ensureMilestoneTemplates(db).catch(() => 0);
    const milestoneTasksBackfilled = await backfillMilestoneTasks(db).catch(() => 0);

    let remindersSent = 0;
    let escalationsSent = 0;
    let documentRemindersSent = 0;
    let retentionNotices = 0;

    // ── 1. Task reminders (taskReminders setting) ──
    if (settings?.taskReminders !== false) {
      const tasks = await db.onboardingTask.findMany({
        where: {
          status: { in: ['pending', 'in_progress'] },
          remindersEnabled: true,
          dueDate: { lte: windowEnd },
          OR: [{ lastRemindedAt: null }, { lastRemindedAt: { lt: new Date(now.getTime() - REMINDER_COOLDOWN_MS) } }],
        },
        select: {
          id: true, task: true, category: true, dueDate: true, priority: true,
          employee: { select: { id: true, firstName: true, lastName: true, userId: true, reportingManagerId: true } },
        },
        take: 500,
      });

      const hrAdmins = await db.user.findMany({
        where: { role: { in: ['admin', 'hr_admin', 'company_hr_admin'] }, status: 'active' },
        select: { id: true },
        take: 20,
      }).catch(() => []);

      for (const t of tasks) {
        const emp = (t as Record<string, unknown>).employee as Record<string, unknown> | undefined;
        const empName = emp ? `${emp.firstName || ''} ${emp.lastName || ''}`.trim() : 'New hire';
        const overdue = t.dueDate ? new Date(t.dueDate).getTime() < now.getTime() : false;
        const title = overdue ? `Overdue onboarding task — ${empName}` : `Onboarding task due soon — ${empName}`;
        const message = `"${t.task}" is ${overdue ? 'OVERDUE' : `due ${t.dueDate ? new Date(t.dueDate).toLocaleDateString() : 'soon'}`} for ${empName}.${t.priority === 'high' ? ' (High priority)' : ''}`;

        const recipients = new Set<string>(hrAdmins.map((h: { id: string }) => h.id));
        if (emp?.userId) recipients.add(String(emp.userId));

        for (const userId of recipients) {
          try {
            await (db as any).notification.create({
              data: { userId, title, message, type: overdue ? 'error' : 'warning', category: 'workflow', link: '/onboarding', isRead: false, isEmailSent: false },
            }).catch(() => null);
            remindersSent++;
          } catch { /* non-critical */ }
        }

        // ── Escalation of OVERDUE tasks (escalationReminders + escalationOwner) ──
        if (overdue && settings?.escalationReminders !== false) {
          try {
            const escTitle = `Escalation (${settings?.escalationOwner || 'hr'}) — overdue onboarding task`;
            const recent = await db.$queryRawUnsafe(
              `SELECT 1 FROM "Notification" WHERE "title" = $1 AND "message" = $2 AND "createdAt" >= NOW() - INTERVAL '24 hours' LIMIT 1`,
              escTitle, message,
            ).catch(() => []) as any[];
            if (!recent.length) {
              const escRecipients = await escalationRecipients(
                db, String(settings?.escalationOwner || 'hr'),
                emp?.userId ? String(emp.userId) : null,
                emp?.reportingManagerId ? String(emp.reportingManagerId) : null,
              );
              for (const userId of escRecipients) {
                try {
                  await (db as any).notification.create({
                    data: { userId, title: escTitle, message, type: 'error', category: 'workflow', link: '/onboarding', isRead: false, isEmailSent: false },
                  }).catch(() => null);
                  escalationsSent++;
                } catch { /* non-critical */ }
              }
            }
          } catch { /* escalation best-effort */ }
        }

        try { await db.onboardingTask.update({ where: { id: t.id }, data: { lastRemindedAt: now } }); } catch { /* non-critical */ }
      }
    }

    // ── 2. Document collection reminders (documentReminders setting) ──
    if (settings?.documentReminders !== false) {
      try {
        const pendingDocs = await db.$queryRawUnsafe(
          `SELECT pbc."id" AS "pbcId", pbc."candidateName", pbc."employeeId",
                  e."userId", COUNT(*)::int AS "pendingCount"
             FROM "OnboardingDocument" od
             JOIN "PreboardingCandidate" pbc ON pbc."id" = od."preboardingCandidateId"
             LEFT JOIN "Employee" e ON e."id" = pbc."employeeId"
            WHERE od."required" = true AND od."status" NOT IN ('approved')
              AND pbc."status" NOT IN ('joined')
            GROUP BY pbc."id", pbc."candidateName", pbc."employeeId", e."userId"
            LIMIT 100`,
        ).catch(() => []) as any[];
        for (const row of pendingDocs) {
          const title = 'Document collection reminder';
          const message = `${Number(row.pendingCount || 0)} required onboarding document(s) are still pending approval for ${row.candidateName || 'a candidate'}. Please review in Onboarding Review.`;
          const recent = await db.$queryRawUnsafe(
            `SELECT 1 FROM "Notification" WHERE "title" = $1 AND "message" = $2 AND "createdAt" >= NOW() - INTERVAL '24 hours' LIMIT 1`,
            title, message,
          ).catch(() => []) as any[];
          if (recent.length) continue;
          const targets = new Set<string>();
          if (row.userId) targets.add(String(row.userId));
          const hrs = await db.user.findMany({
            where: { role: { in: ['hr_admin', 'company_hr_admin'] }, status: 'active' },
            select: { id: true }, take: 10,
          }).catch(() => []);
          for (const h of hrs as any[]) targets.add(String(h.id));
          for (const userId of targets) {
            try {
              await (db as any).notification.create({
                data: { userId, title, message, type: 'warning', category: 'onboarding', link: '/onboarding-review', isRead: false, isEmailSent: false },
              }).catch(() => null);
              documentRemindersSent++;
            } catch { /* non-critical */ }
          }
        }
      } catch { /* document reminders best-effort */ }
    }

    // ── 3. Candidate data retention review (retentionMonths setting) ──
    if (settings?.retentionMonths && Number(settings.retentionMonths) > 0) {
      try {
        const months = Number(settings.retentionMonths);
        const expired = await db.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS cnt FROM "PreboardingCandidate"
            WHERE "updatedAt" < NOW() - ($1 || ' months')::interval`,
          String(months),
        ).catch(() => []) as any[];
        const cnt = Number(expired[0]?.cnt || 0);
        if (cnt > 0) {
          const title = 'Candidate data retention review due';
          const message = `${cnt} preboarding candidate record(s) are older than the ${months}-month retention window configured in Onboarding Settings. Review and clean up candidate personal data.`;
          const recent = await db.$queryRawUnsafe(
            `SELECT 1 FROM "Notification" WHERE "title" = $1 AND "createdAt" >= NOW() - INTERVAL '7 days' LIMIT 1`,
            title,
          ).catch(() => []) as any[];
          if (!recent.length) {
            const hrs = await db.user.findMany({
              where: { role: { in: ['hr_admin', 'company_hr_admin', 'admin'] }, status: 'active' },
              select: { id: true }, take: 10,
            }).catch(() => []);
            for (const h of hrs as any[]) {
              try {
                await (db as any).notification.create({
                  data: { userId: String(h.id), title, message, type: 'info', category: 'onboarding', link: '/onboarding/settings', isRead: false, isEmailSent: false },
                }).catch(() => null);
                retentionNotices++;
              } catch { /* non-critical */ }
            }
          }
        }
      } catch { /* retention notice best-effort */ }
    }

    return NextResponse.json({
      success: true,
      settingsApplied: {
        taskReminders: settings?.taskReminders !== false,
        escalationReminders: settings?.escalationReminders !== false,
        escalationOwner: settings?.escalationOwner || 'hr',
        documentReminders: settings?.documentReminders !== false,
        retentionMonths: settings?.retentionMonths ?? 36,
      },
      milestoneTemplatesAdded, milestoneTasksBackfilled,
      remindersSent, escalationsSent, documentRemindersSent, retentionNotices,
      checkedAt: now.toISOString(),
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Onboarding reminders cron error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
