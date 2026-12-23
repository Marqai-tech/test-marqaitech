/**
 * Invitation email dispatch with an HONEST delivery result.
 *
 * Shared by the bulk import (BUG_399/402) and the New Joiners → Send Invites
 * route (BUG_400). Provider chain mirrors POST /api/employees:
 *   1. sendEmail (Resend / configured provider)
 *   2. sendTenantEmail (tenant-branded / SMTP fallback) when the first did
 *      not deliver
 *
 * Resend SANDBOX "success" only reaches the Resend account owner — the
 * joiner never gets the mail — so `usedFallbackFrom` is reported as a
 * FAILURE: invitation counters and history must reflect real sends only.
 */

import type { PrismaClient } from '@/generated/prisma/client'

/** The tenant PrismaClient — callers pass the client from getDb(req) directly. */
type Db = PrismaClient

export interface InvitationSendResult {
  /** True only when a provider confirmed a real (non-sandbox) hand-off. */
  emailSent: boolean;
  emailError?: string;
  /** Email went out via the Resend sandbox sender — recipient did NOT get it. */
  usedFallbackFrom: boolean;
  sandboxWarning?: string;
}

export async function sendInvitationEmail(
  db: Db,
  tenantId: string,
  params: { to: string; subject: string; html: string }
): Promise<InvitationSendResult> {
  const out: InvitationSendResult = { emailSent: false, usedFallbackFrom: false };
  if (!params.to) {
    out.emailError = 'No email address on the employee record — nothing was sent';
    return out;
  }

  const judge = (r: { success: boolean; error?: string; usedFallbackFrom?: boolean; sandboxWarning?: string } | null | undefined): void => {
    if (!r) return;
    const sandbox = Boolean(r.usedFallbackFrom);
    if (r.success && !sandbox) {
      out.emailSent = true;
      out.emailError = undefined;
      out.usedFallbackFrom = false;
      return;
    }
    if (sandbox) {
      out.usedFallbackFrom = true;
      out.sandboxWarning = r.sandboxWarning;
      out.emailError = r.sandboxWarning
        || 'Email was sent via the Resend sandbox sender — the intended recipient did NOT receive it. Verify your sending domain at https://resend.com/domains and set RESEND_FROM_EMAIL to a verified address.';
      return;
    }
    out.emailError = r.error || out.emailError || 'Email service failed to deliver';
  };

  try {
    const { sendEmail } = await import('@/lib/email');
    const result = await sendEmail({ to: params.to, subject: params.subject, html: params.html });
    judge(result);
    if (!result.success && result.sandboxWarning) out.emailError = `${out.emailError || ''} — ${result.sandboxWarning}`.trim();
  } catch (primaryErr) {
    console.warn('[invitation-sender] sendEmail threw, trying sendTenantEmail:', primaryErr);
    out.emailError = primaryErr instanceof Error ? primaryErr.message : 'Email send threw';
  }

  if (!out.emailSent) {
    try {
      const { sendTenantEmail } = await import('@/lib/notification-channels');
      const alt = await sendTenantEmail(db, tenantId || '', { to: params.to, subject: params.subject, html: params.html });
      if (alt.success && !alt.usedFallbackFrom) {
        out.emailSent = true;
        out.emailError = undefined;
        out.usedFallbackFrom = false;
      } else if (!out.emailError || out.usedFallbackFrom) {
        judge(alt);
      }
    } catch (altErr) {
      console.error('[invitation-sender] tenant email fallback failed:', altErr);
      out.emailError = out.emailError || (altErr instanceof Error ? altErr.message : 'Email delivery failed');
    }
  }
  return out;
}

/** Reads a tenant name for the invitation heading (branding only). */
export async function tenantDisplayName(db: Db, tenantId?: string | null): Promise<string> {
  try {
    const t = tenantId ? await db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }) : null;
    return t?.name || '3Boxes HRMS';
  } catch {
    return '3Boxes HRMS';
  }
}

export interface EmployeeInvitationDispatch {
  db: Db;
  tenantId?: string | null;
  /** Employee.id (DB id) */
  employeeDbId: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  /** Login email the account was created under (username shown in the email) */
  username: string;
  /** Recipient — the LOGIN email (personal email when present, BUG_400) */
  loginEmail: string;
  /** Fresh temporary password when one was just generated; omit for link-only resends */
  tempPassword?: string | null;
  origin: string;
  expiryDays?: number;
  tempValidity?: string | null;
  completeBy?: string | null;
  sections?: string[] | null;
  sentById?: string | null;
  sentByName?: string | null;
  /** Reason recorded on the lifecycle transition / audit trail */
  reason?: string;
}

export interface EmployeeInvitationResult {
  /** Overall result: true ONLY when the invitation email actually delivered
   *  (BUG_483 — a pipeline completion without delivery is NOT ok). */
  ok: boolean;
  token: string;
  expiresAt: Date;
  onboardingLink: string;
  emailSent: boolean;
  emailError?: string;
  /** Alias of emailError — the honest delivery-failure reason (BUG_483). */
  deliveryError?: string;
  usedFallbackFrom: boolean;
  lifecycleMoved: boolean;
  lifecycleError?: string;
  /** credentialsStatus written on the Employee row: 'invited' on delivery,
   *  'invite_failed' when the email did NOT go out (BUG_483). */
  credentialsStatus?: string;
}

/**
 * Full invitation lifecycle for one employee (BUG_399/400/402): create the
 * secure expiring token (employee-lifecycle.createInvitation — read-only use),
 * send the SHARED invitation template with the token onboarding link (+ temp
 * password when supplied) and record an honest deliveryStatus on the
 * EmployeeInvitation row.
 *
 * BUG_483 — the lifecycle previously advanced to invitation_sent (and the
 * Employee row to credentialsStatus 'invited') even when the email FAILED,
 * so the joiner showed "Invitation Sent" while the mail never arrived. Now:
 *   • delivered → lifecycle invitation_sent + credentialsStatus 'invited'
 *     + audit EMPLOYEE_INVITATION_SENT (unchanged success path);
 *   • failed → lifecycle NOT advanced, credentialsStatus 'invite_failed',
 *     audit EMPLOYEE_INVITATION_FAILED and an HR/admin bell alert with the
 *     delivery error so HR can fix sending and use Resend.
 */
export async function dispatchEmployeeInvitation(o: EmployeeInvitationDispatch): Promise<EmployeeInvitationResult | null> {
  const db = o.db;
  let token = '';
  let expiresAt = new Date();
  try {
    const { createInvitation, transitionLifecycle, writeAuditLog } = await import('@/lib/employee-lifecycle');
    const created = await createInvitation(db, o.employeeDbId, {
      sentById: o.sentById || null,
      sentByName: o.sentByName || null,
      expiryDays: o.expiryDays,
      emailTarget: o.loginEmail || undefined,
    });
    token = created.token;
    expiresAt = created.expiresAt;

    const onboardingLink = `${o.origin}/onboarding-portal?token=${token}`;
    const loginUrl = `${o.origin}/login`;
    const tenantName = await tenantDisplayName(db, o.tenantId);
    const days = Math.max(1, Math.ceil((expiresAt.getTime() - Date.now()) / 86400000));
    const { buildInvitationEmailHtml, INVITATION_EMAIL_SUBJECT } = await import('@/lib/invitation-email');
    const html = buildInvitationEmailHtml({
      tenantName,
      firstName: o.firstName,
      lastName: o.lastName,
      employeeId: o.employeeId,
      username: o.username || o.loginEmail,
      tempPassword: o.tempPassword || undefined,
      onboardingLink,
      loginUrl,
      credentialExpiryDays: days,
      tempValidity: o.tempValidity || null,
      completeBy: o.completeBy || null,
      sections: o.sections || null,
    });

    const delivery = await sendInvitationEmail(db, o.tenantId || '', { to: o.loginEmail, subject: INVITATION_EMAIL_SUBJECT(tenantName), html });
    await db.employeeInvitation.update({
      where: { token },
      data: { status: 'sent', sentAt: new Date(), deliveryStatus: delivery.emailSent ? 'delivered' : 'failed', deliveryError: delivery.emailError || null },
    }).catch(() => { /* non-fatal */ });

    let lifecycleMoved = false;
    let lifecycleError: string | undefined;
    let credentialsStatus: string;

    if (!delivery.emailSent) {
      // BUG_483 — honest failure path: park the employee at invite_failed,
      // keep the lifecycle where it is (the transition to invitation_sent is
      // only valid once the joiner actually received the mail), alert HR and
      // record an EMPLOYEE_INVITATION_FAILED audit row.
      credentialsStatus = 'invite_failed';
      const prevEmp = await db.employee.findUnique({
        where: { id: o.employeeDbId },
        select: { credentialsStatus: true },
      }).catch(() => null);

      await db.employee.update({
        where: { id: o.employeeDbId },
        data: { credentialsStatus: 'invite_failed' },
      }).catch(() => { /* non-fatal */ });

      await writeAuditLog(db, {
        userId: o.sentById || null,
        action: 'EMPLOYEE_INVITATION_FAILED',
        module: 'employees',
        details: `Invitation email FAILED for ${o.loginEmail}${delivery.emailError ? `: ${delivery.emailError}` : ''}`,
        targetEmployeeId: o.employeeDbId,
        fieldName: 'credentialsStatus',
        oldValue: prevEmp?.credentialsStatus || null,
        newValue: 'invite_failed',
        reason: delivery.emailError || 'Email delivery failed',
      }).catch(() => { /* non-fatal */ });

      // HR alert (in-app bell): every active HR/admin account of the tenant
      // (same role set as the shared field-change engine's FALLBACK_ROLES).
      try {
        if (o.tenantId) {
          const { createNotification } = await import('@/lib/notifications');
          const hrUsers = await db.user.findMany({
            where: { role: { in: ['hr_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'company_hr_admin'] }, status: 'active' },
            select: { id: true },
            take: 50,
          });
          const empName = `${o.firstName || ''} ${o.lastName || ''}`.trim() || o.loginEmail;
          for (const hrUser of hrUsers) {
            await createNotification({
              tenantId: String(o.tenantId),
              userId: hrUser.id,
              title: 'Invitation email failed',
              message: `The invitation email to ${empName} (${o.loginEmail}) could NOT be delivered${delivery.emailError ? `: ${delivery.emailError}` : ''}. Fix the sending domain / tenant SMTP, then use Resend on New Joiners & Invites.`,
              type: 'error',
              category: 'alert',
              link: '/employees/joiners',
            });
          }
        }
      } catch (notifyErr) {
        console.warn('[invitation-sender] invite-failed HR alert failed (non-fatal):', notifyErr instanceof Error ? notifyErr.message : notifyErr);
      }
    } else {
      // Success path (unchanged behaviour) — only a REAL delivery moves the
      // lifecycle and marks the credentials invited.
      credentialsStatus = 'invited';
      try {
        await transitionLifecycle(db, o.employeeDbId, 'invitation_sent', {
          actorUserId: o.sentById || null,
          actorName: o.sentByName || null,
          reason: o.reason || 'Onboarding invitation sent',
        });
        lifecycleMoved = true;
      } catch (e) {
        lifecycleError = e instanceof Error ? e.message : 'Lifecycle transition failed';
      }

      await db.employee.update({
        where: { id: o.employeeDbId },
        data: { credentialsStatus: 'invited', credentialsInvitedAt: new Date(), credentialsInvitedBy: o.sentById || null },
      }).catch(() => { /* non-fatal */ });

      await writeAuditLog(db, {
        userId: o.sentById || null,
        action: 'EMPLOYEE_INVITATION_SENT',
        module: 'employees',
        details: `Invitation sent to ${o.loginEmail} (email delivered)`,
        targetEmployeeId: o.employeeDbId,
        reason: `Expires at ${expiresAt.toISOString()}`,
      }).catch(() => { /* non-fatal */ });
    }

    return { ok: delivery.emailSent, token, expiresAt, onboardingLink, emailSent: delivery.emailSent, emailError: delivery.emailError, deliveryError: delivery.emailError, usedFallbackFrom: delivery.usedFallbackFrom, lifecycleMoved, lifecycleError, credentialsStatus };
  } catch (e) {
    console.error('[invitation-sender] dispatch failed:', e);
    if (token) {
      await db.employeeInvitation.update({ where: { token }, data: { deliveryStatus: 'failed', deliveryError: e instanceof Error ? e.message : 'Invitation failed' } }).catch(() => { /* non-fatal */ });
    }
    return null;
  }
}
