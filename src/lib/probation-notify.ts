/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed notification lib: tenant Prisma handle and review JSON payloads are consumed as any (same pattern as the sibling probation files) */
/**
 * Probation Review — Notification & Email Workflow helper (Task 93)
 *
 * Implements the "Probation Review — Notification & Email Workflow" spec:
 *   • Role-based recipients — the HR / MD ASSIGNED to the specific employee's
 *     review (resolved through the tenant's configured probation approval
 *     tiers), never a blanket broadcast.
 *   • Status-based triggers — dispatch only after the review status change
 *     has been persisted successfully.
 *   • Duplicate protection — one dispatch per (event, review, recipient);
 *     page refreshes / repeated actions cannot re-send.
 *   • Audit trail — every dispatch is recorded in NotificationDelivery
 *     (module 'probation', entityId = review id, per-channel status).
 *
 * Rejection semantics: termination emails are sent ONLY when the configured
 * reject rule actually terminates (actionRule.employeeStatus === 'terminated')
 * AND the employee status update succeeded; otherwise the employee receives
 * the review-rejection notification with next steps.
 */
import { dispatchNotification } from '@/lib/notification-center';
import type { NotificationRecipient } from '@/lib/notification-center';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';
import { sendTenantEmail } from '@/lib/notification-channels';
import { loadProbationNoticeSettings, countProbationExtensions, readProbationPayload, resolveProbationTiers } from '@/lib/probation-workflow';
import { loadWorkflowConfig, type WorkflowTier } from '@/lib/approverResolve';

type PrismaClient = Record<string, any>;

export interface ProbationNotifyInput {
  db: PrismaClient;
  tenantId: string;
  /** NotificationCenter event key, e.g. 'probation.review_submitted' */
  eventKey: string;
  /** The PerformanceReview (probation) row id — used as the dedup + entity anchor */
  reviewId: string;
  employee: {
    id: string;
    userId?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    employeeId?: string | null;
    departmentName?: string | null;
    reportingManagerUserId?: string | null;
  };
  /** Resolved recipients for this event; when omitted the employee is used */
  recipients?: NotificationRecipient[];
  /** Users to exclude (e.g. the submitting HR from the "different HR" notification) */
  excludeUserIds?: (string | null | undefined)[];
  vars?: Record<string, string | number | null | undefined>;
  /** Request origin for absolute action links */
  origin?: string;
}

/* ─── BUG_489 / BUG_494 — reminder, overdue and escalation alerts ───────
 *
 * Runs the same rules as /api/cron/probation-alerts (which may not be
 * scheduled on every tenant), so opening the probation tracker keeps the
 * reminders flowing:
 *   • reviewReminder days before the end date → reminder to the CURRENT tier's
 *     approvers + the reporting manager (+ HR admins fallback) — one per review
 *     (alertSentReviewReminder flag)
 *   • on/after the end date → overdue alert (alertSentOverdue flag)
 *   • overdue by MORE than reviewReminder days with no decision — or a chain
 *     that has not moved for longer than that window → escalation to the HR
 *     head roles per "If No Action Taken" (escalatedAt flag)
 * Every flag lives in the review JSON so a review is alerted once per stage;
 * every dispatch is recorded in notificationHistory (in-app + email status).
 */
export interface ProbationAlertRunResult {
  checked: number;
  reminders: number;
  overdue: number;
  escalated: number;
  autoConfirmed: number;
  emails: number;
}

const HR_ROLE_FAMILY = ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo', 'super_admin'];
const HR_HEAD_FAMILY = ['hr_admin', 'company_hr_admin', 'tenant_admin'];

type AlertRecipient = { userId: string | null; email: string | null };

export async function runProbationAlerts(
  db: PrismaClient,
  tenantId: string,
  opts: { limit?: number; request?: Request | null } = {},
): Promise<ProbationAlertRunResult> {
  const result: ProbationAlertRunResult = { checked: 0, reminders: 0, overdue: 0, escalated: 0, autoConfirmed: 0, emails: 0 };
  try {
    const settings = await loadProbationNoticeSettings(db, tenantId);
    const reminderDays = Math.max(1, Number(settings?.reviewReminder) || 15);
    const maxExtensions = Math.max(0, parseInt(String(settings?.maxExtensions ?? '1'), 10) || 0);
    const noAction = String(settings?.noAction || 'Escalate to HR head');
    const now = new Date();
    const limit = Math.min(200, Math.max(1, Number(opts.limit) || 60));

    const reviews = await db.performanceReview.findMany({
      where: { reviewCycle: 'Probation', status: { in: ['pending', 'in_progress'] } },
      orderBy: { createdAt: 'asc' },
      take: limit,
      include: {
        employee: {
          select: {
            id: true, firstName: true, lastName: true, employeeId: true, email: true, userId: true, reportingManagerId: true,
            dateOfJoining: true, department: { select: { name: true } }, designation: { select: { title: true } },
          },
        },
      },
    }).catch(() => [] as any[]);
    result.checked = reviews.length;
    if (!reviews.length) return result;

    // HR role-holders (in-app recipients + emails) resolved once per run.
    let hrUsers: Array<{ id: string; email: string | null; role: string }> = [];
    try {
      hrUsers = await db.user.findMany({ where: { role: { in: HR_ROLE_FAMILY }, status: 'active' }, select: { id: true, email: true, role: true }, take: 25 });
    } catch { /* no HR users resolvable */ }
    const hrHeadUsers = hrUsers.filter(u => HR_HEAD_FAMILY.includes(String(u.role || '').toLowerCase()));
    const emailOf = async (userId: string): Promise<string | null> => {
      const known = hrUsers.find(u => u.id === userId)?.email;
      if (known) return known;
      try { return (await db.user.findUnique({ where: { id: userId }, select: { email: true } }))?.email || null; } catch { return null; }
    };

    // Effective chain (configured tiers or the "Confirmation approval by" preset) — once per run.
    let tiers: WorkflowTier[] = [];
    try {
      const wf = opts.request ? await loadWorkflowConfig(db, opts.request, 'probation_confirmation').catch(() => null) : null;
      tiers = resolveProbationTiers(settings?.confirmBy, wf?.tiers || null);
    } catch { /* tiers stay empty → HR fallback */ }

    const sendAlert = async (recipients: AlertRecipient[], title: string, message: string, category: string) => {
      const entries: Array<Record<string, unknown>> = [];
      let emails = 0;
      for (const r of recipients.slice(0, 8)) {
        let inApp = false;
        if (r.userId) {
          try {
            await db.notification.create({ data: { tenantId, userId: r.userId, title, message, type: 'probation', category, isRead: false, isEmailSent: false, link: '/employees/probation' } });
            inApp = true;
          } catch { /* non-critical */ }
        }
        let emailStatus = 'skipped';
        if (r.email) {
          try {
            const html = await buildBrandedEmailForTenant(tenantId, { title, bodyText: message });
            emailStatus = (await sendTenantEmail(db as any, tenantId, { to: r.email, subject: title, html })).success ? 'sent' : 'failed';
            if (emailStatus === 'sent') emails += 1;
          } catch { emailStatus = 'failed'; }
        }
        entries.push({ recipientUserId: r.userId || null, recipientEmail: r.email || null, inAppStatus: inApp ? 'sent' : 'skipped', emailStatus, at: now.toISOString() });
      }
      result.emails += emails;
      return entries;
    };

    for (const review of reviews) {
      try {
        const data = readProbationPayload(review.comments);
        const emp = review.employee || {};
        // BUG_488 — not-yet-joined employees have no probation clock yet.
        if (!emp?.dateOfJoining || new Date(emp.dateOfJoining) > now) continue;
        const startDateStr = data.probationStartDate || new Date(emp.dateOfJoining).toISOString();
        const period = Number(data.probationPeriod) || Number(settings?.months) || 6;
        const end = new Date(startDateStr);
        end.setMonth(end.getMonth() + period + Number(data.extensionPeriod || 0));
        const daysUntilEnd = Math.ceil((end.getTime() - now.getTime()) / 86400000);
        const overdueDays = Math.max(0, -daysUntilEnd);
        const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'Unknown';
        const empCode = emp.employeeId || '—';
        const roleText = `${emp.designation?.title || '—'}, ${emp.department?.name || '—'}`;
        const endDateText = end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        const tierDecisions = Array.isArray(data.tierDecisions) ? data.tierDecisions : [];
        const decisionRecorded = Boolean((data.decision && data.decision !== 'pending') || tierDecisions.length > 0);
        const extensionCount = countProbationExtensions(data);
        const tierIndex = Number(data.tierIndex) || 1;
        const stageLabel = data.workflowStage || 'hr_review';
        // When did the chain last move? (tier decision / HR action / MD action)
        const lastActionIso = tierDecisions.map((d: any) => d?.at).concat([data.hrActionDate, data.mdActionDate]).filter((x: any) => typeof x === 'string').sort().pop() || null;
        const daysSinceAction = lastActionIso ? Math.floor((now.getTime() - new Date(lastActionIso).getTime()) / 86400000) : Infinity;
        const extensionNote = extensionCount >= maxExtensions ? ' (extension limit reached — confirm or terminate)' : '';

        // Recipients: the CURRENT tier's assigned approvers, the reporting manager, HR fallback.
        const recipientMap = new Map<string, AlertRecipient>();
        try {
          const approvers = tiers.length ? await resolveProbationTierRecipients(db, tiers, tierIndex, emp.id) : [];
          for (const a of approvers) {
            if (a.userId && !recipientMap.has(a.userId)) recipientMap.set(a.userId, { userId: a.userId, email: await emailOf(a.userId) });
          }
        } catch { /* fall back to HR */ }
        try {
          if (emp.reportingManagerId) {
            const mgr = await db.employee.findUnique({ where: { id: emp.reportingManagerId }, select: { userId: true } });
            if (mgr?.userId && !recipientMap.has(mgr.userId)) recipientMap.set(mgr.userId, { userId: mgr.userId, email: await emailOf(mgr.userId) });
          }
        } catch { /* optional */ }
        if (!recipientMap.size) for (const u of hrUsers) recipientMap.set(u.id, { userId: u.id, email: u.email });
        const recipients = [...recipientMap.values()];
        const history = Array.isArray(data.notificationHistory) ? data.notificationHistory : [];
        let dirty = false;

        // ─── "If No Action Taken: Auto-confirm on end date" (BUG_494): the
        // probation ended with no decision — the system confirms the employee
        // (same finalizer: status, notice period, letter, notification, audit). ───
        if (daysUntilEnd <= 0 && !decisionRecorded && /auto-?confirm/i.test(noAction) && !data.autoConfirmedAt) {
          try {
            const { applyFinalProbationDecision } = await import('@/lib/probation-workflow');
            const { writeAuditLog } = await import('@/lib/employee-lifecycle');
            const autoComments = `Auto-confirmed: probation ended on ${endDateText} with no action taken (Probation & Notice → If No Action Taken: ${noAction}).`;
            await applyFinalProbationDecision({
              db, tenantId, reviewId: review.id, employeeId: emp.id, action: 'approve',
              effectiveDate: `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`,
              actorId: null, actorRole: 'system', comments: autoComments,
              probationData: { ...data, effectiveDate: end.toISOString() }, terminateOnReject: false,
            });
            await writeAuditLog(db, {
              userId: null, action: 'PROBATION_AUTO_CONFIRMED', module: 'employees', targetEmployeeId: emp.id,
              details: `${empName} (${empCode}) auto-confirmed at probation end (review ${review.id}) per "If No Action Taken: ${noAction}".`,
            }).catch(() => null);
            const title = `Probation Auto-confirmed — ${empName}`;
            const message = `${empName} (${empCode}) — probation ended on ${endDateText} with no decision. Per the Probation & Notice setting "If No Action Taken: ${noAction}" the employment was confirmed automatically with effect from ${endDateText}.`;
            const entries = await sendAlert(hrUsers.map(u => ({ userId: u.id, email: u.email })), title, message, 'probation_auto_confirmed');
            history.push({ event: 'probation_auto_confirmed', noAction, recipients: entries, at: now.toISOString() });
            // The finalizer persisted the review; keep the history entry on top.
            const fresh = readProbationPayload((await db.performanceReview.findUnique({ where: { id: review.id }, select: { comments: true } }))?.comments);
            fresh.autoConfirmedAt = now.toISOString();
            fresh.notificationHistory = [...(Array.isArray(fresh.notificationHistory) ? fresh.notificationHistory : []), ...entries.map(e => ({ event: 'probation_auto_confirmed_hr', ...e }))];
            await db.performanceReview.update({ where: { id: review.id }, data: { comments: JSON.stringify(fresh) } }).catch(() => null);
            result.autoConfirmed += 1;
            continue;
          } catch (autoErr) {
            console.warn('[ProbationNotify] auto-confirm failed (non-fatal):', (autoErr as Error)?.message);
          }
        }

        // ─── Escalation (BUG_489): no decision, or a chain that has not moved, beyond the reminder window ───
        const stalledBeyondWindow = !decisionRecorded || daysSinceAction > reminderDays;
        if (overdueDays > reminderDays && stalledBeyondWindow && !data.escalatedAt) {
          const escalateToHeads = /escalate/i.test(noAction);
          const heads = escalateToHeads && hrHeadUsers.length ? hrHeadUsers : hrUsers;
          const title = `Escalated: Probation Review Overdue — ${empName}`;
          const message = `${noAction}: Employee ${empName} (${empCode}) — ${roleText} — probation ended on ${endDateText}, now ${overdueDays} days overdue (escalation threshold: ${reminderDays} days per Probation & Notice settings) and the review is still at "${stageLabel}" with no final decision. Please take a decision (confirm${extensionNote ? '' : '/extend'}/reject) immediately.`;
          const entries = await sendAlert(heads.map(u => ({ userId: u.id, email: u.email })), title, message, 'probation_escalated');
          history.push({ event: 'probation_escalated', noAction, overdueDays, stage: stageLabel, recipients: entries, at: now.toISOString() });
          data.escalatedAt = now.toISOString();
          data.escalatedTo = noAction;
          data.alertSentOverdue = true;
          data.alertSentReviewReminder = true;
          data.lastAlertDate = now.toISOString();
          data.lastAlertType = 'escalated';
          result.escalated += 1;
          dirty = true;
        } else if (daysUntilEnd <= 0 && !data.alertSentOverdue && !decisionRecorded) {
          // ─── Overdue (BUG_489): flagged + the assigned approvers are notified ───
          const title = `OVERDUE: Probation Period Ended — ${empName}`;
          const message = `OVERDUE: Employee ${empName} (${empCode}) — ${roleText} — probation period ended on ${endDateText} (${overdueDays} day${overdueDays === 1 ? '' : 's'} ago) but no decision has been made (stage: ${stageLabel}). Please review and take action now — confirmation, extension${extensionNote} or termination.`;
          const entries = await sendAlert(recipients, title, message, 'probation_overdue');
          history.push({ event: 'probation_overdue', overdueDays, stage: stageLabel, recipients: entries, at: now.toISOString() });
          data.alertSentOverdue = true;
          data.lastAlertDate = now.toISOString();
          data.lastAlertType = 'overdue';
          result.overdue += 1;
          dirty = true;
        } else if (daysUntilEnd > 0 && daysUntilEnd <= reminderDays && !data.alertSentReviewReminder && !decisionRecorded) {
          // ─── Reminder (BUG_489/494): inside the configured review window ───
          const title = `Probation Review Due in ${daysUntilEnd} Day${daysUntilEnd === 1 ? '' : 's'} — ${empName}`;
          const message = `Employee ${empName} (${empCode}) — ${roleText} — probation ends on ${endDateText}, within the ${reminderDays}-day review reminder window (Probation & Notice settings). Please complete the evaluation (ratings are mandatory) and take a decision before the probation period ends.`;
          const entries = await sendAlert(recipients, title, message, 'probation_review_reminder');
          history.push({ event: 'probation_review_reminder', daysUntilEnd, stage: stageLabel, recipients: entries, at: now.toISOString() });
          data.alertSentReviewReminder = true;
          data.lastAlertDate = now.toISOString();
          data.lastAlertType = 'review_reminder';
          result.reminders += 1;
          dirty = true;
        }
        if (dirty) {
          data.notificationHistory = history;
          await db.performanceReview.update({ where: { id: review.id }, data: { comments: JSON.stringify(data) } }).catch(() => null);
        }
      } catch (e) {
        console.warn('[ProbationNotify] alert run skipped one review:', (e as Error)?.message);
      }
    }

    /* ─── BUG_488/BUG_489 — employees on probation WITHOUT an active review row
       (the tracker's synthesised rows: imported / archived / never auto-created)
       get the same reminder / overdue / escalation alerts. Their clock is the
       joining date + the configured probation months (the same rule the list
       API uses), and the one-per-stage flags live in a per-employee tenant
       Setting row because there is no review JSON to carry them. ─── */
    try {
      const cfgMonths = Number(settings?.months) || 6;
      const reviewless = await db.$queryRawUnsafe(
        `SELECT e."id", e."firstName", e."lastName", e."employeeId", e."email", e."userId", e."reportingManagerId", e."dateOfJoining",
                d."name" AS "deptName", ds."title" AS "desgTitle",
                mgr."userId" AS "mgrUserId"
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" ds ON ds."id" = e."designationId"
         LEFT JOIN "Employee" mgr ON mgr."id" = e."reportingManagerId"
         WHERE e."employeeStatus" = 'probation'
           AND e."dateOfJoining" IS NOT NULL AND e."dateOfJoining" <= NOW()
           AND e."status" NOT IN ('terminated', 'resigned')
           AND NOT EXISTS (
             SELECT 1 FROM "PerformanceReview" pr
             WHERE pr."employeeId" = e."id" AND pr."reviewCycle" = 'Probation' AND pr."status" IN ('pending', 'in_progress')
           )
         ORDER BY e."dateOfJoining" ASC LIMIT 100`,
      ) as Array<Record<string, any>>;
      if (reviewless.length) {
        // Alert flags per employee — Setting(category 'probation_alerts', key
        // 'reviewless_<employeeId>') so a row is alerted once per stage.
        const flagRows: Array<{ key: string; value: string }> = await (db.setting.findMany({
          where: { tenantId, category: 'probation_alerts', key: { startsWith: 'reviewless_' } },
          select: { key: true, value: true },
        }) as Promise<Array<{ key: string; value: string }>>).catch(() => []);
        const flags = new Map<string, Record<string, any>>(flagRows.map(r => [r.key, safeJson(r.value)]));
        const saveFlags = async (employeeId: string, f: Record<string, any>) => {
          flags.set(`reviewless_${employeeId}`, f);
          const value = JSON.stringify(f);
          try {
            const existing = await db.setting.findFirst({ where: { tenantId, category: 'probation_alerts', key: `reviewless_${employeeId}` }, select: { id: true } });
            if (existing) await db.setting.update({ where: { id: existing.id }, data: { value } });
            else await db.setting.create({ data: { tenantId, category: 'probation_alerts', key: `reviewless_${employeeId}`, value, dataType: 'json', description: 'Probation reminder / overdue / escalation flags for an employee on probation without an active review' } });
          } catch { /* flags are best-effort — a repeat alert is harmless */ }
        };
        for (const e of reviewless) {
          try {
            const join = new Date(e.dateOfJoining);
            if (isNaN(join.getTime()) || join > now) continue;
            const end = new Date(join);
            end.setMonth(end.getMonth() + cfgMonths);
            const daysUntilEnd = Math.ceil((end.getTime() - now.getTime()) / 86400000);
            const overdueDays = Math.max(0, -daysUntilEnd);
            const empName = `${e.firstName || ''} ${e.lastName || ''}`.trim() || 'Unknown';
            const empCode = e.employeeId || '—';
            const roleText = `${e.desgTitle || '—'}, ${e.deptName || '—'}`;
            const endDateText = end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
            const f = flags.get(`reviewless_${e.id}`) || {};
            // Recipients: tier-1 approvers of the configured chain, the reporting manager, HR fallback.
            const recipientMap = new Map<string, AlertRecipient>();
            try {
              const approvers = tiers.length ? await resolveProbationTierRecipients(db, tiers, 1, e.id) : [];
              for (const a of approvers) if (a.userId && !recipientMap.has(a.userId)) recipientMap.set(a.userId, { userId: a.userId, email: await emailOf(a.userId) });
            } catch { /* fall back to HR */ }
            if (e.mgrUserId && !recipientMap.has(e.mgrUserId)) recipientMap.set(e.mgrUserId, { userId: e.mgrUserId, email: await emailOf(e.mgrUserId) });
            if (!recipientMap.size) for (const u of hrUsers) recipientMap.set(u.id, { userId: u.id, email: u.email });
            const recipients = [...recipientMap.values()];
            const noReviewText = 'no probation review has been started for them yet — open Probation Management and run the evaluation';
            if (overdueDays > reminderDays && !f.escalatedAt) {
              const escalateToHeads = /escalate/i.test(noAction);
              const heads = escalateToHeads && hrHeadUsers.length ? hrHeadUsers : hrUsers;
              const title = `Escalated: Probation Overdue, No Review Started — ${empName}`;
              const message = `${noAction}: Employee ${empName} (${empCode}) — ${roleText} — probation ended on ${endDateText}, now ${overdueDays} days overdue (escalation threshold: ${reminderDays} days per Probation & Notice settings) and ${noReviewText}. Please take a decision (confirm/extend/reject) immediately.`;
              const entries = await sendAlert(heads.map(u => ({ userId: u.id, email: u.email })), title, message, 'probation_escalated');
              result.escalated += 1;
              result.emails += entries.filter(x => x.emailStatus === 'sent').length;
              await saveFlags(e.id, { escalatedAt: now.toISOString(), escalatedTo: noAction, alertSentOverdue: 'true', alertSentReviewReminder: 'true', lastAlertDate: now.toISOString(), lastAlertType: 'escalated', history: entries });
            } else if (daysUntilEnd <= 0 && !f.alertSentOverdue) {
              const title = `OVERDUE: Probation Period Ended — ${empName}`;
              const message = `OVERDUE: Employee ${empName} (${empCode}) — ${roleText} — probation period ended on ${endDateText} (${overdueDays} day${overdueDays === 1 ? '' : 's'} ago) and ${noReviewText}. Please run the evaluation and take a decision now.`;
              const entries = await sendAlert(recipients, title, message, 'probation_overdue');
              result.overdue += 1;
              result.emails += entries.filter(x => x.emailStatus === 'sent').length;
              await saveFlags(e.id, { ...f, alertSentOverdue: 'true', lastAlertDate: now.toISOString(), lastAlertType: 'overdue', history: entries });
            } else if (daysUntilEnd > 0 && daysUntilEnd <= reminderDays && !f.alertSentReviewReminder) {
              const title = `Probation Review Due in ${daysUntilEnd} Day${daysUntilEnd === 1 ? '' : 's'} — ${empName}`;
              const message = `Employee ${empName} (${empCode}) — ${roleText} — probation ends on ${endDateText}, within the ${reminderDays}-day review reminder window (Probation & Notice settings), and ${noReviewText}. Ratings are mandatory before a decision can be submitted.`;
              const entries = await sendAlert(recipients, title, message, 'probation_review_reminder');
              result.reminders += 1;
              result.emails += entries.filter(x => x.emailStatus === 'sent').length;
              await saveFlags(e.id, { ...f, alertSentReviewReminder: 'true', lastAlertDate: now.toISOString(), lastAlertType: 'review_reminder', history: entries });
            }
          } catch (e1) {
            console.warn('[ProbationNotify] review-less alert skipped for', e?.id, ':', (e1 as Error)?.message);
          }
        }
      }
    } catch (e) {
      console.warn('[ProbationNotify] review-less alert pass skipped:', (e as Error)?.message);
    }
  } catch (e) {
    console.warn('[ProbationNotify] alert run failed:', (e as Error)?.message);
  }
  return result;
}

function safeJson(v: unknown): Record<string, any> {
  try {
    const p = typeof v === 'string' ? JSON.parse(v) : v;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, any>) : {};
  } catch { return {}; }
}

const fmtDate = (d: Date | string | null | undefined): string => {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch { return '—'; }
};

const fmtDateTime = (d: Date | string | null | undefined): string => {
  if (!d) return '—';
  try {
    return new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return '—'; }
};

/**
 * Revised probation end date = probationStartDate + (probationPeriod +
 * extensionPeriod) months — same formula the probation list API uses.
 */
export function computeProbationEndDate(probationData: {
  probationStartDate?: string | null;
  probationPeriod?: number | null;
  extensionPeriod?: number | null;
}): string {
  try {
    if (!probationData.probationStartDate) return '—';
    const start = new Date(probationData.probationStartDate);
    if (Number.isNaN(start.getTime())) return '—';
    const end = new Date(start);
    end.setMonth(end.getMonth() + Number(probationData.probationPeriod || 0) + Number(probationData.extensionPeriod || 0));
    return fmtDate(end);
  } catch { return '—'; }
}

/**
 * Duplicate guard — skip when a delivery for this (event, review, recipient)
 * was already attempted. Keeps page refreshes / repeated PATCH calls from
 * re-notifying (spec rule "Duplicate notifications").
 */
async function alreadyDelivered(
  db: PrismaClient,
  tenantId: string,
  eventKey: string,
  reviewId: string,
  recipient: NotificationRecipient,
): Promise<boolean> {
  if (!recipient.userId) return false;
  try {
    const dup = await (db as any).notificationDelivery.findFirst({
      where: {
        tenantId,
        module: 'probation',
        eventKey,
        entityType: 'probation_review',
        entityId: reviewId,
        recipientId: recipient.userId,
        status: { in: ['queued', 'sent'] },
      },
      select: { id: true },
    });
    return !!dup;
  } catch { /* delivery log unavailable — do not block dispatch */ return false; }
}

export async function dispatchProbationEvent(input: ProbationNotifyInput): Promise<void> {
  const { db, tenantId, eventKey, reviewId, employee, origin } = input;
  try {
    let recipients: NotificationRecipient[] = input.recipients?.length
      ? input.recipients
      : employee.userId
        ? [{ userId: employee.userId, name: `${employee.firstName || ''} ${employee.lastName || ''}`.trim() }]
        : [];
    const excluded = new Set((input.excludeUserIds || []).filter(Boolean) as string[]);
    if (excluded.size) recipients = recipients.filter((r) => !r.userId || !excluded.has(r.userId));
    if (!recipients.length) return;

    // Per-recipient duplicate guard
    const fresh: NotificationRecipient[] = [];
    for (const r of recipients) {
      if (await alreadyDelivered(db, tenantId, eventKey, reviewId, r)) continue;
      fresh.push(r);
    }
    if (!fresh.length) return;

    const empName = `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || 'An employee';
    await dispatchNotification({
      tenantId,
      module: 'probation',
      eventKey,
      recipients: fresh,
      vars: {
        Employee_Name: empName,
        Employee_ID: employee.employeeId || '—',
        Department: employee.departmentName || '—',
        ...Object.fromEntries(Object.entries(input.vars || {}).map(([k, v]) => [k, v == null ? '' : v])),
      },
      entity: { type: 'probation_review', id: reviewId, link: '/employees/probation' },
      origin,
    });
  } catch (e) {
    console.warn(`[ProbationNotify] dispatch ${eventKey} failed for review ${reviewId}: ${(e as Error).message}`);
  }
}

/**
 * Resolve the recipients ASSIGNED to this employee's probation review:
 * tier approvers from the tenant's probation_confirmation workflow config.
 * `tierIndex` (1-based) selects the tier; falls back to the tenant's HR
 * role-holders when the tier cannot be resolved.
 */
export async function resolveProbationTierRecipients(
  db: PrismaClient,
  tiers: { approverType: string; approverUserId?: string | null; approverName?: string | null }[] | null | undefined,
  tierIndex: number,
  employeeId: string,
): Promise<NotificationRecipient[]> {
  const ids = new Set<string>();
  try {
    if (tiers?.length) {
      const idx = Math.min(Math.max(tierIndex, 1), tiers.length) - 1;
      const tier = tiers[idx];
      if (tier?.approverType === 'specific_user' && tier.approverUserId) {
        ids.add(tier.approverUserId);
      } else if (tier?.approverType === 'reporting_manager') {
        const emp = await db.employee.findUnique({ where: { id: employeeId }, select: { reportingManagerId: true } });
        if (emp?.reportingManagerId) {
          const mgr = await db.employee.findUnique({ where: { id: emp.reportingManagerId }, select: { userId: true } });
          if (mgr?.userId) ids.add(mgr.userId);
        }
      } else if ((tier?.approverType === 'tenant_admin' || tier?.approverType === 'ceo')) {
        const admins = await db.user.findMany({ where: { role: { in: ['super_admin', 'tenant_admin', 'ceo'] }, status: 'active' }, select: { id: true }, take: 20 });
        admins.forEach((a: { id: string }) => ids.add(a.id));
      } else {
        // hr_admin / finance / anything else — resolve by role family
        const roleMap: Record<string, string[]> = {
          hr_admin: ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo'],
          finance: ['finance', 'finance_admin'],
        };
        const roles = roleMap[tier?.approverType] || ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo'];
        const users = await db.user.findMany({ where: { role: { in: roles }, status: 'active' }, select: { id: true }, take: 20 });
        users.forEach((u: { id: string }) => ids.add(u.id));
      }
    }
  } catch { /* fall through to fallback */ }

  if (!ids.size) {
    try {
      const users = await db.user.findMany({ where: { role: { in: ['admin', 'hr_admin', 'company_hr_admin', 'tenant_admin', 'ceo'] }, status: 'active' }, select: { id: true }, take: 20 });
      users.forEach((u: { id: string }) => ids.add(u.id));
    } catch { /* nothing else we can do */ }
  }
  return [...ids].map((userId) => ({ userId }));
}

export { fmtDate, fmtDateTime };
