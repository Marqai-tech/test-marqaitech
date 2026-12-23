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
  token: string;
  expiresAt: Date;
  onboardingLink: string;
  emailSent: boolean;
  emailError?: string;
  usedFallbackFrom: boolean;
  lifecycleMoved: boolean;
  lifecycleError?: string;
}

/**
 * Full invitation lifecycle for one employee (BUG_399/400/402): create the
 * secure expiring token (employee-lifecycle.createInvitation — read-only use),
 * move the lifecycle to invitation_sent, send the SHARED invitation template
 * with the token onboarding link (+ temp password when supplied) and record
 * an honest deliveryStatus on the EmployeeInvitation row.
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
      details: `Invitation sent to ${o.loginEmail}${delivery.emailSent ? ' (email delivered)' : delivery.emailError ? ` (email NOT delivered: ${delivery.emailError})` : ''}`,
      targetEmployeeId: o.employeeDbId,
      reason: `Expires at ${expiresAt.toISOString()}`,
    }).catch(() => { /* non-fatal */ });

    return { token, expiresAt, onboardingLink, emailSent: delivery.emailSent, emailError: delivery.emailError, usedFallbackFrom: delivery.usedFallbackFrom, lifecycleMoved, lifecycleError };
  } catch (e) {
    console.error('[invitation-sender] dispatch failed:', e);
    if (token) {
      await db.employeeInvitation.update({ where: { token }, data: { deliveryStatus: 'failed', deliveryError: e instanceof Error ? e.message : 'Invitation failed' } }).catch(() => { /* non-fatal */ });
    }
    return null;
  }
}
