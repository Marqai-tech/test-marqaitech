import { NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { DEFAULT_PROBATION_NOTICE, mergeSection, type ProbationNoticeSection } from '@/lib/employee-module-defaults';

/**
 * GET /api/cron/probation-alerts
 *
 * Cron job endpoint — checks all pending probation reviews and sends
 * in-app notification alerts to HR/Admin, driven by the Probation & Notice
 * settings (Configuration & Settings → reviewReminder / noAction):
 *
 *   - reviewReminder days before the probation end date: reminder alert
 *     (BUG_494 — the window used to be hardcoded at 10 days)
 *   - On/after the end date: overdue alert
 *   - BUG_489 — overdue by MORE than reviewReminder days with no decision
 *     submitted: escalate to the HR head roles (hr_admin / tenant_admin)
 *     per the configured noAction ("Escalate to HR head"), duplicate-guarded
 *     with the `escalatedAt` flag in the review JSON (same alertSent* flag
 *     pattern as the other alerts).
 *
 * This endpoint should be called daily by a cron service (e.g., Vercel Cron,
 * cron-job.org, or EasyCron). It's public (no auth) but secured by a
 * CRON_SECRET query param check.
 *
 * Usage:
 *   curl https://tenant-site.3boxeshrms.com/api/cron/probation-alerts?secret=YOUR_CRON_SECRET
 *
 * Or set up a daily cron job to hit this URL.
 *
 * The endpoint:
 *   1. Finds all PerformanceReview records with reviewCycle='Probation' and status='pending'
 *   2. Parses the comments JSON to get probationStartDate, probationPeriod, and alertSent flags
 *   3. Calculates days until probation end date
 *   4. Sends the configured reminder/overdue/escalation notifications to HR/Admin
 *   5. Updates the alertSent / escalatedAt flags in the comments JSON
 */

const CRON_SECRET = process.env.CRON_SECRET || '3boxes-hrms-cron-2026';

/** Shape of the probation JSON payload stored in PerformanceReview.comments. */
type ProbationReviewJson = {
  probationStartDate?: string;
  probationPeriod?: number | string;
  extensionPeriod?: number | string;
  decision?: string;
  tierDecisions?: unknown[];
  escalatedAt?: string;
  escalatedTo?: string;
  alertSentOverdue?: boolean;
  alertSentReviewReminder?: boolean;
  lastAlertDate?: string;
  lastAlertType?: string;
  [key: string]: unknown;
};

/** Load the tenant's Probation & Notice settings merged over the defaults. */
async function loadProbationNotice(db: ReturnType<typeof getPlatformDb>): Promise<ProbationNoticeSection> {
  try {
    const rows = await db.employeeModuleSetting.findMany({
      where: { section: 'probation_notice' },
      orderBy: { updatedAt: 'desc' },
      take: 1,
    }).catch(() => []);
    if (rows?.length) {
      try { return mergeSection(DEFAULT_PROBATION_NOTICE, JSON.parse(rows[0].value)); } catch { /* bad JSON → defaults */ }
    }
  } catch { /* settings optional → defaults */ }
  return DEFAULT_PROBATION_NOTICE;
}

export async function GET(request: Request) {
  try {
    // Verify the cron secret — query param OR Vercel Cron's Authorization: Bearer header
    const { searchParams } = new URL(request.url);
    const secret = searchParams.get('secret');
    const bearer = request.headers.get('authorization');
    const bearerToken = bearer?.startsWith('Bearer ') ? bearer.slice(7).trim() : null;
    if (secret !== CRON_SECRET && bearerToken !== CRON_SECRET) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);
    const platformDb = getPlatformDb();

    // BUG_494 — the reminder window / escalation policy come from the
    // Probation & Notice settings instead of hardcoded day counts.
    const pnConfig = await loadProbationNotice(db);
    const reminderDays = Math.max(1, Number(pnConfig.reviewReminder) || 15);
    const noActionLabel = String(pnConfig.noAction || 'Escalate to HR head');

    // Find all pending probation reviews
    const probationReviews = await db.performanceReview.findMany({
      where: {
        reviewCycle: 'Probation',
        status: 'pending',
      },
      include: {
        employee: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            employeeId: true,
            email: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
          },
        },
      },
    });

    const alertsSent: Array<{ reviewId: string; employee: string; daysUntilEnd: number; alertType: string }> = [];
    const now = new Date();

    for (const review of probationReviews) {
      try {
        // Parse the comments JSON
        let probationData: ProbationReviewJson = {};
        try {
          if (review.comments && review.comments.startsWith('{')) {
            probationData = JSON.parse(review.comments);
          }
        } catch { continue; }

        const startDateStr = probationData.probationStartDate;
        const probPeriod = Number(probationData.probationPeriod) || Number(pnConfig.months) || 6;
        if (!startDateStr) continue;

        // Calculate probation end date
        const startDate = new Date(startDateStr);
        const endDate = new Date(startDate);
        endDate.setMonth(endDate.getMonth() + probPeriod + Number(probationData.extensionPeriod || 0));

        // Calculate days until end (signed — negative means overdue)
        const diffMs = endDate.getTime() - now.getTime();
        const daysUntilEnd = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
        const overdueDays = daysUntilEnd < 0 ? Math.abs(daysUntilEnd) : 0;

        // Has any approver recorded a decision on this review?
        const tierDecisions = Array.isArray(probationData.tierDecisions) ? probationData.tierDecisions : [];
        const decisionRecorded = Boolean(
          (probationData.decision && probationData.decision !== 'pending')
          || tierDecisions.length > 0,
        );

        // Get all admin/HR users from the platform DB
        const adminUsers = await platformDb.user.findMany({
          where: {
            role: { in: ['super_admin', 'tenant_admin', 'ceo', 'admin', 'company_hr_admin', 'hr_admin'] },
            status: 'active',
          },
          select: { id: true, email: true, name: true, role: true, tenantId: true },
        }).catch(() => []);

        const emp = review.employee || {};
        const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim();
        const empCode = emp.employeeId || '—';
        const dept = emp.department?.name || '—';
        const desg = emp.designation?.title || '—';
        const endDateFormatted = endDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

        // ─── Escalation first (BUG_489): overdue beyond the reminder window
        // with no decision submitted → escalate to the HR head roles. ───
        if (overdueDays > reminderDays && !decisionRecorded && !probationData.escalatedAt) {
          const hrHeadUsers = adminUsers.filter((u: { role: string }) =>
            ['hr_admin', 'company_hr_admin', 'tenant_admin'].includes(String(u.role || '').toLowerCase()));
          const recipients = hrHeadUsers.length ? hrHeadUsers : adminUsers;
          const title = `Escalated: Probation Review Overdue — ${empName}`;
          const message = `${noActionLabel}: Employee ${empName} (${empCode}) — ${desg}, ${dept} — probation ended on ${endDateFormatted}, now ${overdueDays} days overdue (escalation threshold: ${reminderDays} days per Probation & Notice settings) with no decision submitted. Please review and take a decision (confirm/extend/reject) immediately.`;
          for (const adminUser of recipients) {
            try {
              await db.notification.create({
                data: {
                  userId: adminUser.id,
                  title,
                  message,
                  type: 'probation',
                  category: 'probation_escalated',
                  isRead: false,
                  isEmailSent: false,
                  actionUrl: '/employees/probation',
                  tenantId: adminUser.tenantId || null,
                },
              }).catch(() => null);
            } catch { /* non-critical */ }
          }
          console.log(`[Cron] Probation escalation sent for ${empName} (${empCode}) — ${overdueDays} days overdue, escalated to ${recipients.length} HR head user(s) per "${noActionLabel}".`);

          // Duplicate guard + mark the overdue alert too, so the next run
          // does not re-send both.
          probationData.escalatedAt = now.toISOString();
          probationData.escalatedTo = noActionLabel;
          probationData.alertSentOverdue = true;
          probationData.lastAlertDate = now.toISOString();
          probationData.lastAlertType = 'escalated';
          await db.performanceReview.update({
            where: { id: review.id },
            data: { comments: JSON.stringify(probationData) },
          }).catch(() => null);

          alertsSent.push({ reviewId: review.id, employee: `${empName} (${empCode})`, daysUntilEnd, alertType: 'escalated' });
          continue;
        }

        // ─── Config-driven reminder / overdue alert (BUG_494) ───
        // One reminder inside the configured reviewReminder window replaces
        // the previous hardcoded 10/3/1-day ladder.
        let alertType = '';
        let alertKey = '';

        if (daysUntilEnd <= 0 && !probationData.alertSentOverdue) {
          alertType = 'overdue';
          alertKey = 'alertSentOverdue';
        } else if (daysUntilEnd > 0 && daysUntilEnd <= reminderDays && !probationData.alertSentReviewReminder) {
          alertType = 'review_reminder';
          alertKey = 'alertSentReviewReminder';
        }

        if (!alertType) continue; // No alert needed

        const alertMessages: Record<string, { title: string; message: string; category: string }> = {
          review_reminder: {
            title: `Probation Review Due in ${daysUntilEnd} Day${daysUntilEnd === 1 ? '' : 's'} — ${empName}`,
            message: `Employee ${empName} (${empCode}) — ${desg}, ${dept} — has their probation end date on ${endDateFormatted}, within the ${reminderDays}-day review reminder window (Probation & Notice settings). Please review and take a decision (confirm/extend/reject) before the probation period ends.`,
            category: 'probation_review_reminder',
          },
          overdue: {
            title: `OVERDUE: Probation Period Ended — ${empName}`,
            message: `OVERDUE: Employee ${empName} (${empCode}) probation period ended on ${endDateFormatted} but no decision has been made. Please review immediately and take action.`,
            category: 'probation_overdue',
          },
        };

        const alert = alertMessages[alertType];

        // Send notifications to all HR/Admin users
        for (const adminUser of adminUsers) {
          try {
            // Create in-app notification
            await db.notification.create({
              data: {
                userId: adminUser.id,
                title: alert.title,
                message: alert.message,
                type: 'probation',
                category: alert.category,
                isRead: false,
                isEmailSent: false,
                actionUrl: '/employees/probation',
                tenantId: adminUser.tenantId || null,
              },
            }).catch(() => null);
          } catch { /* non-critical */ }
        }

        // Log the alert (email sending can be added here when email service is configured)
        console.log(`[Cron] Probation alert sent: ${alertType} for ${empName} (${empCode}) — ${daysUntilEnd} days until end (${endDateFormatted}). Notified ${adminUsers.length} admin users.`);

        // Update the alertSent flag in the comments JSON
        probationData[alertKey] = true;
        probationData.lastAlertDate = now.toISOString();
        probationData.lastAlertType = alertType;

        await db.performanceReview.update({
          where: { id: review.id },
          data: {
            comments: JSON.stringify(probationData),
          },
        }).catch(() => null);

        alertsSent.push({
          reviewId: review.id,
          employee: `${empName} (${empCode})`,
          daysUntilEnd,
          alertType,
        });
      } catch (err) {
        console.error(`[Cron] Error processing review ${review.id}:`, err);
      }
    }

    return NextResponse.json({
      success: true,
      message: `Probation alerts processed. ${alertsSent.length} alert(s) sent.`,
      checked: probationReviews.length,
      reminderDays,
      alertsSent,
      timestamp: now.toISOString(),
    });
  } catch (error) {
    console.error('[Cron] Probation alerts error:', error);
    return NextResponse.json({ error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown' }, { status: 500 });
  }
}

// Also support POST for flexibility
export async function POST(request: Request) {
  return GET(request);
}
