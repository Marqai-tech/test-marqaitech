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
import { summarizeInvitationDelivery } from '@/lib/invitation-delivery'
import type { InvitationDeliveryCode } from '@/lib/invitation-delivery'

/** The tenant PrismaClient — callers pass the client from getDb(req) directly. */
type Db = PrismaClient

export interface InvitationSendResult {
  /** True only when a provider confirmed a real (non-sandbox) hand-off. */
  emailSent: boolean;
  emailError?: string;
  /** Email went out via the Resend sandbox sender — recipient did NOT get it. */
  usedFallbackFrom: boolean;
  sandboxWarning?: string;
  /** Stable reason code + short user-facing note for the UI (never "sent" unless delivered). */
  deliveryCode?: InvitationDeliveryCode;
  deliveryNote?: string;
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
  // Honest, classified reason for the UI ("No email provider configured",
  // "Resend sandbox — recipient did not receive it", provider error …).
  const summary = summarizeInvitationDelivery(out);
  out.deliveryCode = summary.code;
  out.deliveryNote = summary.note;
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

/** Minimal HTML escaping for the manager FYI body (BUG_505 copy-to-manager). */
function escHtml(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * BUG_505 — "Send a copy to the reporting manager" (Settings → Login
 * Credentials): after a REAL invitation delivery the reporting manager gets a
 * short FYI "Invitation sent to <employee>" — username shown, password
 * deliberately NOT included. Best-effort: returns whether the copy delivered.
 * Shared by POST /api/employees (Create & Send Invite) so both paths send the
 * same note.
 */
export async function sendManagerInviteCopy(params: {
  manager: { email?: string | null; personalEmail?: string | null; firstName?: string | null; lastName?: string | null } | null | undefined;
  employee: { employeeId?: string | null; firstName?: string | null; lastName?: string | null };
  loginEmail: string;
  username: string;
  tenantName: string;
  sentByName: string | null;
}): Promise<boolean> {
  const mgrEmail = String(params.manager?.email || '').trim() || String(params.manager?.personalEmail || '').trim();
  if (!mgrEmail) return false;
  try {
    const { sendEmail } = await import('@/lib/email');
    const empName = `${params.employee.firstName || ''} ${params.employee.lastName || ''}`.trim();
    const mgrName = [params.manager?.firstName, params.manager?.lastName].filter(Boolean).join(' ') || 'there';
    const copyHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:0;background:#f8fafc;font-family:'Segoe UI',Tahoma,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 0;"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;border:1px solid #e2e8f0;padding:28px;">
<tr><td>
<p style="margin:0 0 4px;font-size:18px;color:#0f172a;font-weight:700;">Hi ${escHtml(mgrName)},</p>
<p style="margin:12px 0;font-size:14px;color:#334155;line-height:1.6;">The HRMS login invitation for <strong>${escHtml(empName)}</strong>${params.employee.employeeId ? ` (${escHtml(params.employee.employeeId)})` : ''} was sent to <strong>${escHtml(params.loginEmail)}</strong>.</p>
<p style="margin:12px 0;font-size:14px;color:#334155;line-height:1.6;">Username shown in the email: <strong style="font-family:monospace;">${escHtml(params.username)}</strong><br/>This copy is for your records — the temporary password is deliberately NOT included. The employee changes the password at first login.</p>
<p style="margin:16px 0 0;font-size:12px;color:#64748b;">Sent by ${escHtml(params.sentByName || 'HR')} &middot; ${escHtml(params.tenantName)} HRMS</p>
</td></tr></table></td></tr></table></body></html>`;
    const copy = await sendEmail({ to: mgrEmail, subject: `Invitation sent to ${empName || 'a new joiner'}`, html: copyHtml });
    return !!(copy.success && !copy.usedFallbackFrom);
  } catch (err) {
    console.warn('[invitation-sender] manager copy email failed (non-fatal):', err instanceof Error ? err.message : err);
    return false;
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
  /** Classified delivery reason + user-facing note (see invitation-delivery.ts). */
  deliveryCode?: InvitationDeliveryCode;
  deliveryNote?: string;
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
    // BUG_483 — the invitation row carries the REAL outcome: 'sent' only on a
    // confirmed delivery, 'failed' (no sentAt) when the email did not go out,
    // so New Joiners / the invitation history never read "Sent" for a mail
    // the joiner never received.
    await db.employeeInvitation.update({
      where: { token },
      data: delivery.emailSent
        ? { status: 'sent', sentAt: new Date(), deliveryStatus: 'delivered', deliveryError: null }
        : { status: 'failed', sentAt: null, deliveryStatus: 'failed', deliveryError: delivery.emailError || null },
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

    return { ok: delivery.emailSent, token, expiresAt, onboardingLink, emailSent: delivery.emailSent, emailError: delivery.emailError, deliveryError: delivery.emailError, usedFallbackFrom: delivery.usedFallbackFrom, deliveryCode: delivery.deliveryCode, deliveryNote: delivery.deliveryNote, lifecycleMoved, lifecycleError, credentialsStatus };
  } catch (e) {
    console.error('[invitation-sender] dispatch failed:', e);
    if (token) {
      await db.employeeInvitation.update({ where: { token }, data: { deliveryStatus: 'failed', deliveryError: e instanceof Error ? e.message : 'Invitation failed' } }).catch(() => { /* non-fatal */ });
    }
    return null;
  }
}
