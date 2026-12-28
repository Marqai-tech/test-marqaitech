/**
 * Scheduled invitations sweep (bug sheet issue 6).
 *
 * When HR creates an employee with Send Invitation = "Schedule" + a future
 * date, the invitation email must go out on THAT date — not immediately.
 * The POST /api/employees handler queues the invitation (status 'pending',
 * scheduledFor = chosen date, scheduledPwdEnc = AES-encrypted temp password).
 *
 * This sweep sends every due invitation (scheduledFor <= now) exactly once:
 *   - sends the same credentials email the immediate path uses
 *     (src/lib/invitation-email.ts) — BUG_501: tempValidity, invite sections,
 *     username format and the real link/expiry come from the tenant settings
 *     and the invitation row, so a scheduled email is identical to an
 *     immediate one (no silent nulls / placeholder values)
 *   - marks the invitation sent + wipes the encrypted password column
 *
 * Triggered from:
 *   1. /api/cron/scheduled-invitations (own route, also wired into the
 *      unified daily-tasks cron)
 *   2. Fire-and-forget after each POST /api/employees (HR activity flushes
 *      due invitations between cron runs)
 *   3. Fire-and-forget on GET /api/employees list loads (cheap indexed
 *      pre-check — see that route)
 */
import type { PrismaClient } from '@/generated/prisma/client';

export interface SweepResult {
  checked: number;
  sent: number;
  failed: number;
  errors: string[];
}

export async function processScheduledInvitations(db: PrismaClient | any): Promise<SweepResult> {
  const result: SweepResult = { checked: 0, sent: 0, failed: 0, errors: [] };

  const due = await (db as any).employeeInvitation.findMany({
    where: {
      status: 'pending',
      scheduledFor: { not: null, lte: new Date() },
      scheduledPwdEnc: { not: null },
    },
    include: { employee: { select: { id: true, employeeId: true, firstName: true, lastName: true, personalEmail: true, email: true, userId: true } } },
    take: 50,
    orderBy: { scheduledFor: 'asc' },
  }).catch(() => []);

  result.checked = due.length;
  if (!due.length) return result;

  const { buildInvitationEmailHtml, INVITATION_EMAIL_SUBJECT } = await import('@/lib/invitation-email');
  const { decryptForInvitation } = await import('@/lib/invitation-crypto');
  const { loadEmployeeCreationPrefs, profileCompletionDueDate } = await import('@/lib/employee-creation-prefs');

  // BUG_504/501 — the scheduled email must be identical to what the immediate
  // send would produce: the Username row follows the Login Credentials
  // "Username Format" (employee code vs login email) and tempValidity + invite
  // sections come from the tenant settings instead of nulls. Loaded once per
  // sweep — this DB is a single tenant's database. Defaults keep the previous
  // behaviour when the settings cannot be read.
  const tenantRow = await (db as any).tenant.findFirst({ select: { id: true, name: true, slug: true } }).catch(() => null);
  const tenantName: string = tenantRow?.name || '3Boxes HRMS';
  // BUG_501 — real, absolute links: the email is opened outside the app, so a
  // relative "/login" (both env vars unset) is a dead link. Same resolver the
  // notification centre uses (env → tenant subdomain fallback).
  let appOrigin = '';
  try {
    const { resolveBaseUrl } = await import('@/lib/notification-center');
    appOrigin = resolveBaseUrl(undefined, tenantRow?.slug || undefined).replace(/\/$/, '');
  } catch { appOrigin = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').replace(/\/$/, ''); }
  let usernameFormat = 'Employee Code'; // DEFAULT_LOGIN_CREDENTIALS.usernameFormat
  let loginCredTempValidity: string | null = null;
  let inviteSections: string[] | null = null;
  let inviteExpiryDaysFallback = 7;
  try {
    const { getEmpModuleRules } = await import('@/lib/employee-module-rules');
    const rules = await getEmpModuleRules(db, tenantRow?.id || null);
    usernameFormat = String(rules.loginCredentials?.usernameFormat || 'Employee Code');
    loginCredTempValidity = (rules.loginCredentials as { tempValidity?: string | null } | undefined)?.tempValidity || null;
    inviteExpiryDaysFallback = Number(rules.invite?.expiryDays) || 7;
    inviteSections = Array.isArray(rules.invite?.sections) ? rules.invite.sections : null;
  } catch { /* defaults keep the previous behaviour */ }

  for (const inv of due) {
    const emp = inv.employee;
    const to = inv.emailTarget || emp?.personalEmail || emp?.email || '';
    try {
      const tempPassword = decryptForInvitation(inv.scheduledPwdEnc);
      if (!tempPassword) throw new Error('Stored invitation password could not be decrypted');

      // BUG_504 — the Username row follows the Login Credentials "Username
      // Format": 'Employee Code' shows the employee's code (the login route
      // accepts the Employee ID as a username); otherwise the login email of
      // the linked User account (created at employee creation time alongside
      // the credentials).
      let username = '';
      if (usernameFormat === 'Employee Code' && emp?.employeeId) {
        username = emp.employeeId;
      } else if (emp?.userId) {
        const u = await (db as any).user.findUnique({ where: { id: emp.userId }, select: { email: true } }).catch(() => null);
        username = u?.email || '';
      }
      if (!username) username = to;

      // BUG_401 — the HR's "Profile Completion Due" choice (Add Employee) is
      // persisted with the employee; repeat the complete-by date here so the
      // scheduled email matches the immediate send.
      let completeBy: string | null = null;
      try {
        const prefs = await loadEmployeeCreationPrefs(db, emp?.id || '');
        if (prefs?.profileCompletionDue) {
          const doj = await db.employee.findUnique({ where: { id: emp.id }, select: { dateOfJoining: true } }).catch(() => null);
          completeBy = profileCompletionDueDate(prefs.profileCompletionDue, doj?.dateOfJoining)?.label || null;
        }
      } catch { /* non-fatal */ }

      const origin = appOrigin;
      const loginUrl = `${origin || ''}/login`;
      const onboardingLink = `${origin || ''}/onboarding-portal?token=${inv.token}`;
      // BUG_501 — honest validity: the invitation's own remaining validity; the
      // Invite settings expiryDays is the fallback when the row is malformed.
      const rawDays = Math.ceil((new Date(inv.expiresAt).getTime() - Date.now()) / 86400000);
      const days = Number.isFinite(rawDays) ? Math.max(1, rawDays) : inviteExpiryDaysFallback;

      const html = buildInvitationEmailHtml({
        tenantName,
        firstName: emp?.firstName || '',
        lastName: emp?.lastName || '',
        employeeId: emp?.employeeId || '',
        username,
        tempPassword,
        onboardingLink,
        loginUrl,
        credentialExpiryDays: days,
        tempValidity: loginCredTempValidity, // BUG_501 — real settings value, never a silent null
        completeBy,
        sections: inviteSections, // BUG_501 — same sections list as the immediate send
      });
      const subject = INVITATION_EMAIL_SUBJECT(tenantName);

      // BUG_483 — same provider chain as every other invite path
      // (sendInvitationEmail: Resend → tenant SMTP fallback, Resend sandbox
      // "success" counted as a failure). The old inline fallback passed an
      // EMPTY tenant id, so the tenant's own SMTP could never be loaded.
      let emailSent = false;
      let emailError: string | undefined;
      try {
        const { sendInvitationEmail } = await import('@/lib/invitation-sender');
        const delivery = await sendInvitationEmail(
          db as unknown as Parameters<typeof sendInvitationEmail>[0],
          tenantRow?.id || '',
          { to, subject, html },
        );
        emailSent = delivery.emailSent;
        emailError = delivery.emailError;
      } catch (e: any) {
        emailError = e?.message || 'Email send threw';
      }

      // BUG_483 / BUG_400 — the invitation row, the employee's credentials
      // status, the audit row and the HR alert all follow the REAL delivery
      // result (same contract as dispatchEmployeeInvitation): a delivered email
      // is 'sent' / 'invited' / EMPLOYEE_INVITATION_SENT; a failed one is
      // 'failed' / 'invite_failed' / EMPLOYEE_INVITATION_FAILED + an in-app
      // alert, so New Joiners never shows "Sent" for a mail that never went
      // out. The encrypted password is wiped either way (send-once semantics;
      // HR re-invites from New Joiners to issue a new one).
      await (db as any).employeeInvitation.update({
        where: { id: inv.id },
        data: {
          status: emailSent ? 'sent' : 'failed',
          sentAt: emailSent ? new Date() : null,
          deliveryStatus: emailSent ? 'delivered' : 'failed',
          deliveryError: emailSent ? null : (emailError || 'Email delivery failed'),
          scheduledPwdEnc: null,
        },
      }).catch(() => null);
      try {
        const empName = `${emp?.firstName || ''} ${emp?.lastName || ''}`.trim() || to;
        if (emailSent) {
          await (db as any).employee.update({
            where: { id: emp.id },
            data: { credentialsStatus: 'invited', credentialsInvitedAt: new Date() },
          }).catch(() => null);
        } else {
          const prev = await (db as any).employee.findUnique({ where: { id: emp.id }, select: { credentialsStatus: true } }).catch(() => null);
          await (db as any).employee.update({
            where: { id: emp.id },
            data: { credentialsStatus: 'invite_failed' },
          }).catch(() => null);
          try {
            if (tenantRow?.id) {
              const { createNotification } = await import('@/lib/notifications');
              const hrUsers = await (db as any).user.findMany({
                where: { role: { in: ['hr_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'company_hr_admin'] }, status: 'active' },
                select: { id: true },
                take: 50,
              });
              for (const hrUser of hrUsers) {
                await createNotification({
                  tenantId: String(tenantRow.id),
                  userId: hrUser.id,
                  title: 'Scheduled invitation email failed',
                  message: `The scheduled invitation email to ${empName} (${to}) could NOT be delivered${emailError ? `: ${emailError}` : ''}. Fix the sending domain / tenant SMTP, then use Resend on New Joiners & Invites.`,
                  type: 'error',
                  category: 'alert',
                  link: '/employees/joiners',
                });
              }
            }
          } catch { /* alert is best-effort */ }
          await (db as any).auditLog.create({
            data: {
              userId: inv.sentById || 'system',
              action: 'EMPLOYEE_INVITATION_FAILED',
              module: 'employees',
              details: `Scheduled invitation to ${to} (was scheduled for ${new Date(inv.scheduledFor).toISOString()}) FAILED${emailError ? `: ${emailError}` : ''}`,
              targetEmployeeId: emp?.id || undefined,
              fieldName: 'credentialsStatus',
              oldValue: prev?.credentialsStatus || null,
              newValue: 'invite_failed',
              reason: emailError || 'Email delivery failed',
            },
          }).catch(() => null);
        }
      } catch { /* non-fatal bookkeeping */ }

      // Audit (best effort) — the SENT row only on a real delivery; the
      // FAILED row above already covers the other outcome.
      if (emailSent) {
        await (db as any).auditLog.create({
          data: {
            userId: inv.sentById || 'system',
            action: 'EMPLOYEE_INVITATION_SENT',
            module: 'employees',
            details: `Scheduled invitation sent to ${to} (was scheduled for ${new Date(inv.scheduledFor).toISOString()})`,
            targetEmployeeId: emp?.id || undefined,
          },
        }).catch(() => null);
      }

      if (emailSent) result.sent += 1;
      else { result.failed += 1; result.errors.push(`${to}: ${emailError}`); }
    } catch (e: any) {
      result.failed += 1;
      result.errors.push(`${to}: ${e?.message || 'unknown error'}`);
      await (db as any).employeeInvitation.update({
        where: { id: inv.id },
        data: { deliveryStatus: 'failed', deliveryError: e?.message || 'Scheduled send failed', scheduledPwdEnc: null },
      }).catch(() => null);
    }
  }

  return result;
}
