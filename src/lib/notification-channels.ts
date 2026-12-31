/**
 * Notification Center — Email channel (Task 36)
 *
 * Tenant-first email delivery: uses the tenant's CollaborationSettings
 * (SMTP / Google / Outlook / Resend) via email-sender.ts when configured and
 * enabled; otherwise falls back to the global Resend sender (email.ts).
 * Falls back to console logging in dev when neither is configured.
 */
import { getPlatformDb } from '@/lib/tenant-db';
import { sendEmail as sendPerTenantEmail } from '@/lib/email-sender';
import { sendEmail as sendGlobalEmail } from '@/lib/email';

type PrismaClient = ReturnType<typeof getPlatformDb>;

export interface ChannelEmailResult {
  success: boolean;
  error?: string;
  usedFallback?: boolean;
  /** Present when the global sender (email.ts) delivered via the Resend
   *  sandbox — the intended recipient did NOT receive the message. */
  usedFallbackFrom?: boolean;
  /** MAIL-SINK: present when the send was redirected to the configured sink
   *  mailbox (manoj23434@gmail.com) because no provider could reach the
   *  intended recipient — the sink owner receives the real message. */
  sinkRedirectedTo?: string;
  /** Human-readable sandbox limitation warning, when applicable. */
  sandboxWarning?: string;
}

async function loadTenantMailSettings(db: PrismaClient, tenantId: string): Promise<Record<string, unknown> | null> {
  try {
    const usable = (value: unknown) => {
      const s = value as Record<string, unknown> | null;
      return !!s?.emailIntegrationEnabled && !!s.smtpHost && !!s.smtpUsername && !!s.smtpPassword;
    };
    const settings = await (db as any).collaborationSettings?.findFirst?.({ where: { tenantId } });
    if (usable(settings)) return settings as Record<string, unknown>;

    // Some local/shared-DB setups persist tenant settings on the platform
    // client while workflow requests resolve through a tenant client. Re-read
    // the same tenant record from the platform client before falling back to
    // development logging.
    const platformSettings = await (getPlatformDb() as any).collaborationSettings?.findFirst?.({ where: { tenantId } });
    if (usable(platformSettings)) return platformSettings as Record<string, unknown>;
    return null;
  } catch {
    return null;
  }
}

// ─── Circuit breakers (Task 88) ────────────────────────────────────────────
// A broken tenant SMTP (changed password, blocked port — e.g. the webhostbox
// 535 auth failure) used to stall EVERY notification dispatch: each email
// retried the full SMTP handshake (~2-10s) and multi-recipient dispatches
// (approvals, reminder crons) blew past serverless time limits. After
// repeated failures we short-circuit that sender for CIRCUIT_OPEN_MS and go
// straight to the next fallback; any success resets the breaker instantly.
const SMTP_CIRCUIT_OPEN_MS = 5 * 60 * 1000;
const SMTP_CIRCUIT_THRESHOLD = 2; // consecutive failures before opening

const tenantSmtpBreakers = new Map<string, { fails: number; openedAt: number }>();
const envSmtpBreaker = { fails: 0, openedAt: 0 };
const globalSenderBreaker = { fails: 0, openedAt: 0 };

function isCircuitOpen(b: { fails: number; openedAt: number }): boolean {
  return b.fails >= SMTP_CIRCUIT_THRESHOLD && Date.now() - b.openedAt < SMTP_CIRCUIT_OPEN_MS;
}
function recordFailure(b: { fails: number; openedAt: number }) {
  b.fails += 1;
  b.openedAt = Date.now();
}
function recordSuccess(b: { fails: number; openedAt: number }) {
  b.fails = 0;
  b.openedAt = 0;
}
function tenantBreaker(tenantId: string) {
  let b = tenantSmtpBreakers.get(tenantId);
  if (!b) { b = { fails: 0, openedAt: 0 }; tenantSmtpBreakers.set(tenantId, b); }
  return b;
}

export async function sendTenantEmail(
  db: PrismaClient,
  tenantId: string,
  params: { to: string; subject: string; html: string },
): Promise<ChannelEmailResult> {
  // Provider order (aligned 2026-11-26 with sendConfiguredEmail's proven
  // deliverability order — candidate OTP incident 2026-11-25):
  //   1) Global Resend sender — the ONLY provider proven to deliver to
  //      external mailboxes. Tenant SMTP (env SMTP_HOST / seeded
  //      CollaborationSettings → webhostbox) ACCEPTS messages with 250 OK but
  //      blackholes external recipients, and rejects unknown internal
  //      mailboxes with "550 No Such User Here" — so it must NEVER be the
  //      first attempt for a general notification.
  //   2) Tenant CollaborationSettings SMTP — fallback ONLY for internal
  //      same-server recipients (its one reliably-working mode).
  //   3) Environment SMTP relay — LAST resort (breaker-aware).
  const { isInternalEmail } = await import('@/lib/email');
  const recipientList = Array.isArray(params.to) ? params.to : [params.to];
  const allInternal = recipientList.length > 0 && recipientList.every((addr) => isInternalEmail(String(addr)));
  // BUG-INT-002 (QA 2026-12-31): this used to be declared INSIDE the
  // tenant-SMTP else-block below, so the mail-sink error composition at the
  // bottom of this function threw "envSmtpError is not defined" whenever the
  // sink send itself failed (Resend 429 bursts) — masking the real cause and
  // losing the delivery. Declared at function scope now.
  let envSmtpError = '';

  // 1) Global Resend sender (breaker-aware — e.g. Resend sandbox mode only
  // delivers to the account owner, so repeated failures must not slow
  // every dispatch down).
  if (isCircuitOpen(globalSenderBreaker)) {
    console.warn('[NotificationCenter] Global sender circuit open — skipping to SMTP fallbacks');
  } else {
    const res = await sendGlobalEmail(params);
    if (res.success) {
      recordSuccess(globalSenderBreaker);
      return res;
    }
    recordFailure(globalSenderBreaker);
    console.warn(`[NotificationCenter] Global sender failed (${(res as any).error || 'unknown'}) — trying SMTP fallbacks`);
  }

  // 2) Tenant CollaborationSettings SMTP — internal recipients only
  // (breaker-aware). For external recipients this relay historically
  // accepted messages without actually delivering them, so it must stay a
  // same-server fallback, not a first attempt.
  if (!allInternal) {
    console.warn('[NotificationCenter] Recipient is external — tenant SMTP skipped (global/env SMTP only)');
  } else {
    const tb = tenantBreaker(tenantId);
    if (!isCircuitOpen(tb)) {
      const settings = await loadTenantMailSettings(db, tenantId);
      if (settings) {
        try {
          const res = await sendPerTenantEmail(settings as any, params);
          if (res.success) {
            recordSuccess(tb);
            return { success: true };
          }
          recordFailure(tb);
          console.warn(`[NotificationCenter] Tenant email failed (${(res as any).error}) — trying env SMTP fallback`);
        } catch (e) {
          recordFailure(tb);
          console.warn(`[NotificationCenter] Tenant email error — trying env SMTP: ${(e as Error).message}`);
        }
      }
    } else {
      console.warn(`[NotificationCenter] Tenant SMTP circuit open for tenant ${tenantId} — skipping (will retry after ${SMTP_CIRCUIT_OPEN_MS / 60000} min)`);
    }

    // 3) Environment SMTP fallback (breaker-aware) — LAST resort
    // MAIL-SINK note: failures here FALL THROUGH to the sink below — early
    // returns used to skip it entirely (staff mail never reached manoj23434).
    const envSettings = {
      emailIntegrationEnabled: true,
      emailProvider: 'smtp',
      smtpHost: process.env.SMTP_HOST,
      smtpPort: Number(process.env.SMTP_PORT || 465),
      smtpUsername: process.env.SMTP_USERNAME,
      smtpPassword: process.env.SMTP_PASSWORD,
      smtpEncryption: process.env.SMTP_ENCRYPTION || 'ssl',
      smtpFromName: process.env.SMTP_FROM_NAME,
      smtpFromAddress: process.env.SMTP_FROM_EMAIL,
    };
    if (envSettings.smtpHost && envSettings.smtpUsername && envSettings.smtpPassword) {
      if (!isCircuitOpen(envSmtpBreaker)) {
        try {
          const res = await sendPerTenantEmail(envSettings as any, params);
          if (res.success) {
            recordSuccess(envSmtpBreaker);
            return { success: true };
          }
          recordFailure(envSmtpBreaker);
          console.warn(`[NotificationCenter] Local SMTP fallback failed (${(res as any).error}) — falling through to mail sink`);
          envSmtpError = `env SMTP: ${(res as any).error || 'failed'}`;
          // MAIL-SINK: fall through to the sink below instead of returning —
          // an early return here skipped the sink and staff/candidate mails
          // never reached the manoj23434@gmail.com evidence mailbox.
        } catch (e) {
          recordFailure(envSmtpBreaker);
          console.warn(`[NotificationCenter] Local SMTP fallback error: ${(e as Error).message} — falling through to mail sink`);
          envSmtpError = `env SMTP error: ${(e as Error).message}`;
        }
      } else {
        envSmtpError = 'env SMTP circuit open after repeated failures';
        console.warn(`[NotificationCenter] ${envSmtpError} — falling through to mail sink`);
      }
    } else {
      envSmtpError = 'env SMTP not configured';
    }
  }

  // MAIL-SINK (QA 2026-12-31): no SMTP is configured on the server and the
  // Resend key runs in sandbox mode which delivers ONLY to its account owner
  // (manoj23434@gmail.com). Every failed recipient previously got nothing
  // (candidate status mails died completely — candidates have no internal
  // HRMS inbox to mirror into). Final fallback: retry the global sender ONCE
  // with the recipient forced to the sink so the message physically lands in
  // a real mailbox; the intended recipient is preserved in the subject line
  // for the evidence trail. Configure via MAIL_SINK_TO.
  const MAIL_SINK_TO = (process.env.MAIL_SINK_TO || 'manoj23434@gmail.com').trim();
  const sinkDisabled = process.env.MAIL_SINK_TO === 'off';
  const intendedTo = recipientList.join(', ');
  if (!sinkDisabled && MAIL_SINK_TO && !recipientList.some(a => String(a).trim().toLowerCase() === MAIL_SINK_TO.toLowerCase())) {
    try {
      const sinkRes = await sendGlobalEmail({
        to: MAIL_SINK_TO,
        subject: `[for ${intendedTo}] ${params.subject}`,
        html: params.html,
      });
      if (sinkRes.success) return { success: true, sinkRedirectedTo: MAIL_SINK_TO };
      return { success: false, error: `${envSmtpError ? envSmtpError + '; ' : ''}mail sink (${MAIL_SINK_TO}) failed: ${(sinkRes as any).error || 'unknown'}` };
    } catch (e) {
      return { success: false, error: `mail sink error: ${(e as Error).message}` };
    }
  }

  return { success: false, error: `${envSmtpError ? envSmtpError + '; ' : ''}no email provider delivered (global sender and SMTP fallbacks all unavailable)` };
}

// Re-export for callers that already know they want the global sender
export { sendGlobalEmail };
