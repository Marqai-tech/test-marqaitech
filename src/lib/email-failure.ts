/**
 * HRMS_BUG_286 — user-facing wording for credential/notification email failures.
 *
 * The raw provider text (Resend "only allows test emails to the account owner's
 * own address until a domain is verified", SMTP relay messages, sender/recipient
 * addresses, provider URLs) must never reach a toast: it leaks infrastructure
 * details and is not actionable for an HR user. Every email failure is mapped to
 * a stable `code` + a clear message that tells the user what happened and what
 * to do instead. The raw text is still logged / audited server-side.
 *
 * Pure module (no server-only imports) so both the API routes and the client
 * pages can use the same mapping.
 */

export type EmailFailureCode =
  | 'not_configured'
  | 'sender_not_verified'
  | 'no_recipient'
  | 'rate_limited'
  | 'delivery_failed';

export interface UserFacingEmailError {
  code: EmailFailureCode;
  message: string;
}

const MESSAGES: Record<EmailFailureCode, string> = {
  not_configured:
    'Email delivery is not configured for this environment. Please share the credentials with the employee directly.',
  sender_not_verified:
    'The email could not be delivered because the organisation\u2019s sending domain is not verified. Please share the credentials with the employee directly and ask the administrator to verify the email sending domain.',
  no_recipient:
    'The employee record has no email address, so nothing was sent. Please add an email address or share the credentials directly.',
  rate_limited:
    'The email service is temporarily busy. Please try again in a few minutes or share the credentials with the employee directly.',
  delivery_failed:
    'The email could not be delivered. Please share the credentials with the employee directly or try again later.',
};

/** Provider keywords that identify the Resend test-mode / unverified-domain restriction. */
const SENDER_NOT_VERIFIED =
  /test emails|account owner|own address|domain (is|was)? ?(not )?verif|verif(y|ied|ication)[^]*domain|sandbox|onboarding@resend|not verified|unverified|sender (identity|address|domain)|from address|from_address|validation_error|forbidden/i;

const NOT_CONFIGURED = /no email provider is configured|provider is not configured|not configured for this environment|api key not set|no provider/i;

const NO_RECIPIENT = /no email address on the employee record|no recipient|invalid recipient|missing (email|recipient)/i;

const RATE_LIMITED = /rate limit|too many requests|429|quota/i;

/**
 * Map a raw provider/delivery error to a user-facing message.
 * Unknown or empty errors fall back to the generic delivery-failed wording.
 */
export function toUserFacingEmailError(raw: string | null | undefined): UserFacingEmailError {
  const text = String(raw || '').trim();
  if (!text) return { code: 'delivery_failed', message: MESSAGES.delivery_failed };
  if (NOT_CONFIGURED.test(text)) return { code: 'not_configured', message: MESSAGES.not_configured };
  if (NO_RECIPIENT.test(text)) return { code: 'no_recipient', message: MESSAGES.no_recipient };
  if (RATE_LIMITED.test(text)) return { code: 'rate_limited', message: MESSAGES.rate_limited };
  if (SENDER_NOT_VERIFIED.test(text)) return { code: 'sender_not_verified', message: MESSAGES.sender_not_verified };
  return { code: 'delivery_failed', message: MESSAGES.delivery_failed };
}

/** Convenience: just the user-facing message. */
export function friendlyEmailError(raw: string | null | undefined): string {
  return toUserFacingEmailError(raw).message;
}
