/**
 * Onboarding invitation email — shared model + builder.
 *
 *   - POST /api/employees           (immediate "Send now" invitations)
 *   - POST /api/employees/invitations (HR "Resend Invitation" — no password re-shared)
 *   - POST /api/employees/invite     (New Joiners → Send Invites, bulk import)
 *   - POST /api/import/bulk          (bulk-import auto-invites)
 *   - /api/cron/scheduled-invitations (scheduled invitations, bug sheet issue 6)
 *   - Add Employee page (BUG_401) — the preview modal renders the SAME model
 *     (buildInvitationEmailPreview) so what HR previews is what the joiner gets.
 *
 * Single source of truth so an invitation email looks the same no matter
 * which path sends it. This module is CLIENT-SAFE (no Node imports): the
 * AES helpers that need `crypto` live in src/lib/invitation-crypto.ts.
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
  /** BUG_401 — "Complete your profile by" date (HR's Profile Completion Due
   *  choice on Add Employee), e.g. "12 Dec 2026". */
  completeBy?: string | null;
  /** Sections the joiner must complete (Settings → Invite → sections). */
  sections?: string[] | null;
}

export interface InvitationEmailModel {
  subject: string;
  heading: string;
  greeting: string;
  intro: string;
  credentialsTitle: string;
  rows: { label: string; value: string; mono?: boolean; highlight?: boolean }[];
  onboardingLabel: string;
  onboardingLink: string;
  loginUrl: string;
  sectionsLabel: string;
  sections: string[];
  completeByLabel: string;
  completeBy: string;
  note: string;
}

export const INVITATION_EMAIL_SUBJECT = (tenantName: string): string =>
  `Welcome to ${tenantName} HRMS — Your Login Credentials`;

const esc = (v: unknown): string =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Shared, presentation-agnostic model of the invitation email. The HTML
 * builder (server) and the preview modal (client) both render THIS, so the
 * subject, wording and credential rows can never drift apart.
 */
export function buildInvitationEmailModel(p: InvitationEmailParams): InvitationEmailModel {
  const days = Number(p.credentialExpiryDays) || 0;
  const dayWord = days === 1 ? 'day' : 'days';
  const hasPassword = !!p.tempPassword;
  const sections = (p.sections || []).filter((s) => !!s);
  const validityNote = p.tempValidity ? ' · temporary password valid ' + p.tempValidity : '';
  const onboardingLabel = 'Onboarding Link (valid for ' + days + ' ' + dayWord + validityNote + '):';
  return {
    subject: INVITATION_EMAIL_SUBJECT(p.tenantName),
    heading: `Welcome to ${p.tenantName} HRMS`,
    greeting: `Dear ${p.firstName} ${p.lastName},`.replace(/\s+,/, ','),
    intro: hasPassword
      ? 'Your employee record has been created. Please use the credentials below to log in to the Employee Self-Service portal and complete your onboarding profile.'
      : 'Your employee record has been created. Please open the onboarding link below to complete your profile. To sign in later, use the username shown below with the temporary password shared by HR (or use “Forgot Password” on the login page).',
    credentialsTitle: hasPassword ? 'Your Login Credentials' : 'Your Login Details',
    rows: [
      { label: 'Employee ID:', value: p.employeeId, mono: true },
      { label: 'Username:', value: p.username, mono: true },
      ...(hasPassword ? [{ label: 'Password:', value: p.tempPassword as string, mono: true, highlight: true }] : []),
    ],
    onboardingLabel,
    onboardingLink: p.onboardingLink,
    loginUrl: p.loginUrl,
    sectionsLabel: 'Complete these sections:',
    sections,
    completeByLabel: 'Complete your profile by:',
    completeBy: p.completeBy || '',
    note: 'Important: Please change your password after first login for security.',
  };
}

/** Render the invitation email HTML from the shared model (server side). */
export function buildInvitationEmailHtml(p: InvitationEmailParams): string {
  const m = buildInvitationEmailModel(p);
  const sectionLine = m.sections.length
    ? `<p style="font-size:13px;color:#64748b;margin:12px 0 4px;"><strong>${esc(m.sectionsLabel)}</strong> ${esc(m.sections.join(', '))}</p>`
    : '';
  const completeByLine = m.completeBy
    ? `<p style="font-size:13px;color:#065f46;margin:12px 0 8px;"><strong>${esc(m.completeByLabel)}</strong> ${esc(m.completeBy)}</p>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:0;background:#f0fdf4;font-family:'Segoe UI',Tahoma,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f0fdf4;padding:32px 0;">
<tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 20px rgba(0,0,0,0.08);">
<tr><td style="background:linear-gradient(135deg,#065f46 0%,#10b981 100%);padding:32px;text-align:center;">
<h1 style="margin:0;color:#fff;font-size:24px;">${esc(m.heading)}</h1>
</td></tr>
<tr><td style="padding:28px;">
<p style="font-size:16px;color:#065f46;font-weight:700;">${esc(m.greeting)}</p>
<p style="font-size:14px;color:#334155;line-height:1.6;">${esc(m.intro)}</p>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#ecfdf5;border:1px solid #10b981;border-radius:10px;margin:16px 0;">
<tr><td style="padding:16px 20px;">
<p style="margin:0 0 10px;font-size:11px;font-weight:700;color:#065f46;text-transform:uppercase;letter-spacing:1px;">${esc(m.credentialsTitle)}</p>
<table cellpadding="0" cellspacing="0" width="100%">
${m.rows.map((r) => `<tr><td style="padding:4px 0;font-size:13px;color:#64748b;width:100px;text-align:right;padding-right:12px;">${esc(r.label)}</td><td style="padding:4px 0;">${r.highlight
  ? `<span style="font-size:14px;color:#0f172a;font-weight:700;font-family:monospace;background:#d1fae5;padding:3px 10px;border-radius:6px;border:1px solid #10b981;">${esc(r.value)}</span>`
  : `<span style="font-size:14px;color:#0f172a;font-weight:600;${r.mono ? 'font-family:monospace;' : ''}">${esc(r.value)}</span>`}</td></tr>`).join('')}
</table>
</td></tr>
</table>
${completeByLine}${sectionLine}
<p style="font-size:13px;color:#64748b;margin:16px 0 8px;"><strong>${esc(m.onboardingLabel)}</strong></p>
<p style="font-size:13px;"><a href="${esc(m.onboardingLink)}" style="color:#10b981;word-break:break-all;">${esc(m.onboardingLink)}</a></p>
<p style="font-size:13px;color:#64748b;margin:12px 0 8px;"><strong>Login URL:</strong></p>
<p style="font-size:13px;"><a href="${esc(m.loginUrl)}" style="color:#10b981;">${esc(m.loginUrl)}</a></p>
<div style="margin-top:20px;padding:12px 16px;background:#fef3c7;border:1px solid #f59e0b;border-radius:8px;">
<p style="margin:0;font-size:12px;color:#92400e;"><strong>${esc(m.note.split(':')[0])}:</strong>${esc(m.note.slice(m.note.indexOf(':') + 1))}</p>
</div>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}

/**
 * Preview payload for the Add Employee modal (BUG_401) — the exact subject,
 * salutation, credential rows, onboarding link label, sections, complete-by
 * date and security note the email builder renders.
 */
export function buildInvitationEmailPreview(p: InvitationEmailParams): InvitationEmailModel {
  return buildInvitationEmailModel(p);
}
