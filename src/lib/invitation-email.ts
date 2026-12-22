/**
 * Onboarding invitation email builder — shared by:
 *   - POST /api/employees           (immediate "Send now" invitations)
 *   - POST /api/employees/invitations (HR "Resend Invitation" — no password re-shared)
 *   - /api/cron/scheduled-invitations (scheduled invitations, bug sheet issue 6)
 *
 * Single source of truth so an invitation email looks the same no matter
 * which path sends it.
 */

export interface InvitationEmailParams {
  tenantName: string;
  firstName: string;
  lastName: string;
  employeeId: string;
  username: string;
  /** REQUIRED when the email carries fresh credentials (Add Employee "Send now",
   *  scheduled sends). OMITTED for HR resends — the temp password was already
   *  shared once and is never re-emailed; the joiner gets the onboarding link. */
  tempPassword?: string;
  onboardingLink: string;
  loginUrl: string;
  credentialExpiryDays: number;
  /** e.g. "48 hours" — shown when the tenant configured a temp-password validity */
  tempValidity?: string | null;
}

export function buildInvitationEmailHtml(p: InvitationEmailParams): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:0;background:#f0fdf4;font-family:'Segoe UI',Tahoma,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f0fdf4;padding:32px 0;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.08);">
<tr><td style="background:linear-gradient(135deg,#065f46 0%,#10b981 100%);padding:32px;text-align:center;">
<h1 style="margin:0;color:#fff;font-size:24px;">Welcome to ${p.tenantName} HRMS</h1>
</td></tr>
<tr><td style="padding:28px;">
<p style="font-size:16px;color:#065f46;font-weight:700;">Dear ${p.firstName} ${p.lastName},</p>
<p style="font-size:14px;color:#334155;line-height:1.6;">${p.tempPassword ? 'Your employee record has been created. Please use the credentials below to log in to the Employee Self-Service portal and complete your onboarding profile.' : 'Your employee record has been created. Please open the onboarding link below to complete your profile. To sign in later, use the username shown below with the temporary password shared by HR (or use “Forgot Password” on the login page).'}</p>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#ecfdf5;border:1px solid #10b981;border-radius:10px;margin:16px 0;">
<tr><td style="padding:16px 20px;">
<p style="margin:0 0 10px;font-size:11px;font-weight:700;color:#065f46;text-transform:uppercase;letter-spacing:1px;">${p.tempPassword ? 'Your Login Credentials' : 'Your Login Details'}</p>
<table cellpadding="0" cellspacing="0" width="100%">
<tr><td style="padding:4px 0;font-size:13px;color:#64748b;width:100px;text-align:right;padding-right:12px;">Employee ID:</td><td style="padding:4px 0;font-size:14px;color:#0f172a;font-weight:600;font-family:monospace;">${p.employeeId}</td></tr>
<tr><td style="padding:4px 0;font-size:13px;color:#64748b;text-align:right;padding-right:12px;">Username:</td><td style="padding:4px 0;font-size:14px;color:#0f172a;font-weight:600;font-family:monospace;">${p.username}</td></tr>
${p.tempPassword ? `<tr><td style="padding:4px 0;font-size:13px;color:#64748b;text-align:right;padding-right:12px;">Password:</td><td style="padding:4px 0;"><span style="font-size:14px;color:#0f172a;font-weight:700;font-family:monospace;background:#d1fae5;padding:3px 10px;border-radius:6px;border:1px solid #10b981;">${p.tempPassword}</span></td></tr>` : ''}
</table>
</td></tr>
</table>
<p style="font-size:13px;color:#64748b;margin:16px 0 8px;"><strong>Onboarding Link (valid for ${p.credentialExpiryDays} day${p.credentialExpiryDays === 1 ? '' : 's'}${p.tempValidity ? ` · temporary password valid ${p.tempValidity}` : ''}):</strong></p>
<p style="font-size:13px;"><a href="${p.onboardingLink}" style="color:#10b981;word-break:break-all;">${p.onboardingLink}</a></p>
<p style="font-size:13px;color:#64748b;margin:12px 0 8px;"><strong>Login URL:</strong></p>
<p style="font-size:13px;"><a href="${p.loginUrl}" style="color:#10b981;">${p.loginUrl}</a></p>
<div style="margin-top:20px;padding:12px 16px;background:#fef3c7;border:1px solid #f59e0b;border-radius:8px;">
<p style="margin:0;font-size:12px;color:#92400e;"><strong>Important:</strong> Please change your password after first login for security.</p>
</div>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

export const INVITATION_EMAIL_SUBJECT = (tenantName: string): string =>
  `Welcome to ${tenantName} HRMS — Your Login Credentials`;

// ─── AES-256-GCM helpers for the scheduled-invitation temp password ──────
// The plaintext is needed at SEND time (the email carries the credentials),
// so a scheduled invitation keeps it encrypted at rest until the email goes
// out, then the column is wiped. Key derives from AUTH_SECRET/INVITE_SECRET.
import crypto from 'crypto';

function invitationKey(): Buffer {
  const secret = process.env.INVITATION_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || '3boxes-hrms-invitation-fallback-key';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

export function encryptForInvitation(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', invitationKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptForInvitation(payload: string | null | undefined): string | null {
  try {
    if (!payload) return null;
    const [ivB64, tagB64, dataB64] = String(payload).split('.');
    if (!ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', invitationKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}
