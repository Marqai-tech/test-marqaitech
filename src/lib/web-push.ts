/**
 * Web Push (server) — delivers the incoming-call notification to HRMS users
 * whose browser tab is CLOSED or minimized (Issue 2, Teams-style).
 *
 * HOW IT WORKS
 *   1. The browser (push-client.ts) registers /sw.js and grants a
 *      PushSubscription against OUR VAPID key pair; the HRMS backend stores
 *      it per employee in PushSubscription (see prisma/schema.prisma).
 *   2. When a call starts, /api/collaboration/chat/calls calls
 *      sendIncomingCallPush(): every stored subscription of every invited
 *      member (except the initiator) receives the encrypted push payload.
 *   3. /sw.js 'push' handler either hands the event to an OPEN window
 *      (in-app modal) or shows the persistent system notification with
 *      Accept / Decline actions.
 *
 * ENV
 *   VAPID_PUBLIC_KEY   Base64url P-256 public key (generate once:
 *                      node -e "console.log(require('web-push').generateVAPIDKeys())")
 *   VAPID_PRIVATE_KEY  matching private key — SERVER-ONLY, never exposed
 *   VAPID_SUBJECT      'mailto:' contact for the push services
 */
import { setVapidDetails, sendNotification } from 'web-push';

let vapidInitialized = false;

/** true when the push infrastructure has its keys configured. */
export function pushConfigured(): boolean {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

function ensureVapid(): boolean {
  if (!pushConfigured()) return false;
  if (!vapidInitialized) {
    setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:hrms@example.com',
      process.env.VAPID_PUBLIC_KEY as string,
      process.env.VAPID_PRIVATE_KEY as string,
    );
    vapidInitialized = true;
  }
  return true;
}

export interface IncomingCallPushPayload {
  type: 'incoming-call';
  /** CallLog.id */
  callId: string;
  /** Shared MiroTalk room (group-call-<callId> / call-<callId>). */
  roomName: string;
  /** HRMS chat room the call was started from. */
  roomId: string;
  callerId: string;
  callerName: string;
  callerAvatar: string | null;
  callType: 'audio' | 'video';
  createdAt: string;
  /** RECIPIENT-SPECIFIC zero-login deep link (their own 3m callToken):
   *  /meetings/room/<room>?callToken=…&callType=… — /sw.js opens it on
   *  Accept; the room page fast-joins the live meeting with NO login and
   *  NO stuck loading. */
  joinUrl?: string;
}

/** Hard cap so a huge group can never stall the initiate response. */
const MAX_SUBSCRIPTIONS_PER_CALL = 50;
/** Overall time budget — push must never hold the call API hostage. */
const SEND_BUDGET_MS = 2500;

/**
 * Fire the incoming-call push to every subscription of the given employees.
 * Best-effort: expired/gone endpoints (404/410) are pruned; any other error
 * is logged and ignored. Resolves (or times out) quickly — callers may await
 * it safely.
 *
 * `payloadFor` (optional) — per-recipient payload factory. Call tokens are
 * USER-SPECIFIC (each recipient's push carries their own 3-minute joinUrl),
 * so the caller passes payloadFor(userId) instead of one shared payload.
 */
export async function sendIncomingCallPush(params: {
  // Minimal structural typing — the tenant Prisma client type is generated.
  db: {
    pushSubscription: {
      findMany: (args: unknown) => Promise<
        Array<{ id: string; endpoint: string; p256dh: string; auth: string }>
      >;
      deleteMany: (args: unknown) => Promise<{ count: number }>;
    };
  };
  userIds: string[];
  /** Shared payload (used when payloadFor is not provided). */
  payload: IncomingCallPushPayload;
  /** Per-recipient payload — wins over `payload` for that user's devices. */
  payloadFor?: (userId: string) => IncomingCallPushPayload;
}): Promise<{ sent: number; pruned: number }> {
  const { db, userIds, payload, payloadFor } = params;
  if (!ensureVapid() || userIds.length === 0) return { sent: 0, pruned: 0 };

  // Each subscription row carries its owner's id — every device of a user
  // gets THAT user's payload (their personal callToken joinUrl).
  let subscriptions: Array<{ id: string; userId: string; endpoint: string; p256dh: string; auth: string }>;
  try {
    subscriptions = await db.pushSubscription.findMany({
      where: { userId: { in: userIds } },
      select: { id: true, userId: true, endpoint: true, p256dh: true, auth: true },
      take: MAX_SUBSCRIPTIONS_PER_CALL,
    });
  } catch {
    return { sent: 0, pruned: 0 };
  }
  if (subscriptions.length === 0) return { sent: 0, pruned: 0 };

  const gone: string[] = [];
  let sent = 0;

  await Promise.race([
    Promise.allSettled(
      subscriptions.map(async (sub) => {
        try {
          const body = JSON.stringify(payloadFor ? payloadFor(sub.userId) : payload);
          await sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            body,
            {
              urgency: 'high',
              TTL: 30, // matches the 30s ringing window — no stale call pops
            },
          );
          sent += 1;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            // Subscription expired / user cleared site data — prune it.
            gone.push(sub.endpoint);
          } else {
            console.warn(
              `[web-push] send failed (${status || 'network'}) endpoint=…${sub.endpoint.slice(-24)}`,
            );
          }
        }
      }),
    ),
    new Promise((resolve) => setTimeout(resolve, SEND_BUDGET_MS)),
  ]);

  if (gone.length > 0) {
    await db.pushSubscription.deleteMany({ where: { endpoint: { in: gone } } }).catch(() => null);
  }
  return { sent, pruned: gone.length };
}
