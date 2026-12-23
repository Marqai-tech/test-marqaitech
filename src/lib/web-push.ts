/**
 * Web Push (server) — delivers notifications to HRMS users whose browser tab
 * is CLOSED or minimized (Issue 2, Teams-style).
 *
 * HOW IT WORKS
 *   1. The browser (push-client.ts) registers /sw.js and grants a
 *      PushSubscription against OUR VAPID key pair; the HRMS backend stores
 *      it per employee in PushSubscription (see prisma/schema.prisma).
 *   2. When a call starts, /api/collaboration/chat/calls calls
 *      sendIncomingCallPush(): every stored subscription of every invited
 *      member (except the initiator) receives the encrypted push payload.
 *      When a chat message lands, POST /api/chat/conversations/[id]/messages
 *      calls sendMessagePush(): recipients WITHOUT a live socket (per the
 *      realtime service's presence endpoint) receive the notification.
 *   3. /sw.js 'push' handler either hands the event to an OPEN window
 *      (in-app modal) or shows the persistent system notification with
 *      Accept / Decline actions (calls) or a click-through deep link (chat).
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

export interface NewMessagePushPayload {
  type: 'new-message';
  title: string;
  body: string;
  conversationId: string;
  /** Sender's Employee.id — drives the per-sender Action-Center tag + deep link. */
  senderId?: string;
  /** true when THIS recipient was @-mentioned (Windows shows the alert flag). */
  mentioned?: boolean;
  /** Deep link into the conversation, e.g. /collaboration/chat?conversation=<id>&userId=<senderId>. */
  url: string;
  /** System-notification tag — identical tags collapse/dedupe per sender. */
  tag?: string;
}

type PushPayload = IncomingCallPushPayload | NewMessagePushPayload;

/**
 * Minimal structural typing — the tenant Prisma client type is generated and
 * callers pass their real client; the shape below is all we touch.
 * Methods are declared with shorthand syntax on purpose: Prisma's deeply
 * generic findMany/deleteMany signatures stay assignable to them.
 */
interface PushDb {
  pushSubscription: {
    findMany(args: unknown): Promise<
      Array<{ id: string; userId: string; endpoint: string; p256dh: string; auth: string }>
    >;
    deleteMany(args: unknown): Promise<{ count: number }>;
  };
}

/** Hard cap so a huge group can never stall the API response. */
const MAX_SUBSCRIPTIONS_PER_SEND = 50;
/** Overall time budget — push must never hold an API hostage. */
const SEND_BUDGET_MS = 2500;

/**
 * Shared delivery engine for every push path (calls + chat messages).
 * Fire the given payload(s) to every stored subscription of the given
 * employees. Best-effort: expired/gone endpoints (404/410) are pruned; any
 * other error is logged and ignored. Resolves (or times out) within
 * SEND_BUDGET_MS — callers may await it safely.
 *
 * `payloadFor` (optional) — per-recipient payload factory. Call tokens are
 * USER-SPECIFIC (each recipient's push carries their own 3-minute joinUrl),
 * so the call path passes payloadFor(userId) instead of one shared payload.
 */
async function deliverPush(params: {
  db: PushDb;
  userIds: string[];
  /** Shared payload (used when payloadFor is not provided). */
  payload?: PushPayload;
  /** Per-recipient payload — wins over `payload` for that user's devices. */
  payloadFor?: (userId: string) => PushPayload;
  /** Push-service TTL in seconds (calls ring 30s; chat messages 1h). */
  ttl: number;
}): Promise<{ sent: number; pruned: number }> {
  const { db, userIds, payload, payloadFor, ttl } = params;
  if (!ensureVapid() || userIds.length === 0) return { sent: 0, pruned: 0 };

  // Each subscription row carries its owner's id — every device of a user
  // gets THAT user's payload (their personal callToken joinUrl).
  const subscriptions = await db.pushSubscription.findMany({
    where: { userId: { in: userIds } },
    select: { id: true, userId: true, endpoint: true, p256dh: true, auth: true },
    take: MAX_SUBSCRIPTIONS_PER_SEND,
  }).catch(() => []);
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
              TTL: ttl,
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

/**
 * Fire the incoming-call push to every subscription of the given employees.
 * Same behavior as before the refactor — calls ring for 30s, so the push
 * TTL matches the ringing window and stale call pops never appear.
 */
export async function sendIncomingCallPush(params: {
  db: PushDb;
  userIds: string[];
  /** Shared payload (used when payloadFor is not provided). */
  payload: IncomingCallPushPayload;
  /** Per-recipient payload — wins over `payload` for that user's devices. */
  payloadFor?: (userId: string) => IncomingCallPushPayload;
}): Promise<{ sent: number; pruned: number }> {
  const { db, userIds, payload, payloadFor } = params;
  return deliverPush({
    db,
    userIds,
    payload,
    ...(payloadFor ? { payloadFor } : {}),
    ttl: 30, // matches the 30s ringing window — no stale call pops
  });
}

/**
 * Fire the new-message push for a chat conversation (Issue 6 — Windows
 * desktop notification "You got a HRMS message" when the recipient has the
 * app/tab closed or is not actively viewing that conversation).
 *
 * GATING
 *   - `viewerIds` (people with a socket INSIDE conv_<id> — chat actually open)
 *     wins; `onlineIds` (any live socket) is the fallback when the viewer
 *     probe is unavailable. "Busy" recipients already got the message
 *     in-app, so they are skipped.
 *   - `mentionedIds` are ALWAYS pushed (Issue 1 priority — an @mention must
 *     reach the user even if they are viewing a different conversation).
 *   - When both probes are unavailable (presence service unreachable) every
 *     recipient is pushed — harmless duplicates are deduped by the SW tag.
 *
 * TTL 60 + urgency 'high' per the Issue 6 spec: the toast must surface
 * immediately while the user is away, and expire quickly after.
 */
export async function sendMessagePush(params: {
  db: PushDb;
  recipientIds: string[];
  /** Employee.ids actively VIEWING the conversation (chat open in a tab). */
  viewerIds?: string[] | null;
  /** Employee.ids holding any live socket; fallback when viewerIds is null. */
  onlineIds?: string[] | null;
  /** Sender's Employee.id — drives the per-sender Action-Center tag. */
  senderId?: string;
  /** @-mentioned recipient ids — ALWAYS pushed, even when viewing. */
  mentionedIds?: string[];
  title: string;
  body: string;
  url: string;
  conversationId: string;
  tag?: string;
}): Promise<{ sent: number; pruned: number }> {
  const {
    db, recipientIds, viewerIds, onlineIds, senderId, mentionedIds,
    title, body, url, conversationId, tag,
  } = params;
  if (!Array.isArray(recipientIds) || recipientIds.length === 0) return { sent: 0, pruned: 0 };

  // Active viewers win; live-socket holders are the fallback; null = unknown.
  const busy =
    Array.isArray(viewerIds) ? new Set(viewerIds.map(String))
    : Array.isArray(onlineIds) ? new Set(onlineIds.map(String))
    : null;
  const mentioned = new Set((Array.isArray(mentionedIds) ? mentionedIds : []).map(String));

  const targets = recipientIds.filter(
    (id) => mentioned.has(String(id)) || !busy || !busy.has(String(id)),
  );
  if (targets.length === 0) return { sent: 0, pruned: 0 };

  const payload: NewMessagePushPayload = {
    type: 'new-message',
    title,
    body,
    conversationId,
    url,
    ...(senderId ? { senderId: String(senderId) } : {}),
    ...(mentioned.size > 0 ? { mentioned: true } : {}),
    ...(tag ? { tag } : {}),
  };
  return deliverPush({ db, userIds: targets, payload, ttl: 60 });
}
