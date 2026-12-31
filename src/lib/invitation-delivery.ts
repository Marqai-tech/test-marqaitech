/**
 * Invitation email delivery — one honest, user-facing summary of WHY an
 * invitation did or did not reach the joiner.
 *
 * User report: "When a user is joining he is not receiving the email but it is
 * showing 'email sent'." The provider chain (src/lib/invitation-sender.ts)
 * already reports `emailSent` truthfully, but the API payloads only carried the
 * RAW provider text (`emailError`), so the UI could not tell "no provider
 * configured" from "Resend sandbox only" from "domain not verified" without
 * parsing infrastructure strings. This module maps the delivery result to a
 * stable code + a short note the Add Employee card shows verbatim, keeping the
 * raw text as a secondary technical detail.
 *
 * Pure module (only depends on the pure email-failure mapper) so the API
 * routes, the client pages and a Bun check share the same wording.
 */

import { toUserFacingEmailError } from '@/lib/email-failure';

export type InvitationDeliveryCode =
  | 'delivered'
  | 'sandbox_sender'
  | 'not_configured'
  | 'no_recipient'
  | 'rate_limited'
  | 'sender_not_verified'
  | 'delivery_failed';

export interface InvitationDeliverySummary {
  code: InvitationDeliveryCode;
  /** Short, actionable reason shown next to the delivery status. */
  note: string;
  /** Raw provider text — a technical detail, never the only message. */
  detail?: string;
}

const SHARE_HINT = 'Share the invitation manually below, or fix the email setup and use Resend.';

export function summarizeInvitationDelivery(r: {
  emailSent: boolean;
  emailError?: string | null;
  usedFallbackFrom?: boolean;
}): InvitationDeliverySummary {
  if (r.emailSent) {
    return { code: 'delivered', note: 'Delivered — the email provider accepted the invitation email.' };
  }
  const raw = String(r.emailError || '').trim();
  // The Resend sandbox "success" only reaches the Resend account owner — the
  // joiner never gets it, so it is reported as its own failure reason.
  if (r.usedFallbackFrom || /resend sandbox/i.test(raw)) {
    return {
      code: 'sandbox_sender',
      note: 'Resend sandbox — the email only reaches the Resend account owner, so the employee did NOT receive it. Verify the sending domain (Resend → Domains) or configure the tenant SMTP, then resend.',
      detail: raw || undefined,
    };
  }
  if (!raw) {
    return { code: 'delivery_failed', note: `The invitation email was not delivered. ${SHARE_HINT}` };
  }
  const { code } = toUserFacingEmailError(raw);
  if (code === 'not_configured') {
    return { code: 'not_configured', note: `No email provider configured — no email was sent. ${SHARE_HINT}`, detail: raw };
  }
  if (code === 'no_recipient') {
    return { code: 'no_recipient', note: 'No email address on the employee record — nothing was sent. Add an email address or share the invitation manually.', detail: raw };
  }
  if (code === 'rate_limited') {
    return { code: 'rate_limited', note: `Email service busy (rate limit) — the invitation was not delivered. Wait a few minutes and use Resend, or share the invitation manually.`, detail: raw };
  }
  if (code === 'sender_not_verified') {
    return { code: 'sender_not_verified', note: `Sending domain not verified — the email provider rejected the invitation. Ask the administrator to verify the sending domain, then resend. ${SHARE_HINT}`, detail: raw };
  }
  return { code: 'delivery_failed', note: `Email provider error — the invitation was not delivered. ${SHARE_HINT}`, detail: raw };
}
