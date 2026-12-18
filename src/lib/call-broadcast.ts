/**
 * Call broadcast — fire-and-forget delivery of call signaling events
 * (call:incoming / call:accepted / call:rejected / call:ended) through the
 * unified real-time service (port 3003 internal /broadcast endpoint).
 *
 * DESIGN — why DB-first, socket-second:
 *   All call state lives in the CallLog/CallParticipant tables (Neon
 *   Postgres). Vercel functions are stateless, so the AUTHORITATIVE path is
 *   always REST (POST /calls, /calls/[id]/accept, ...). The socket broadcast
 *   below is only a best-effort "instant ring" layer — when the real-time
 *   service is unreachable (e.g. plain Vercel deployment without the side
 *   service), clients fall back to polling
 *   GET /api/collaboration/chat/calls/incoming, which reads ringing calls
 *   straight from the database. Either way both parties converge on the same
 *   call id + MiroTalk room (served from the DB) and receive their own
 *   authenticated join URLs.
 *
 * Reuses the exact same transport as chat message notifications
 * (CHAT_REALTIME_URL + x-internal-secret) — no new infrastructure.
 */

interface BroadcastResult {
  delivered: boolean;
}

export function broadcastCallEvent(params: {
  event: string;
  recipientIds: string[];
  payload: Record<string, unknown>;
}): BroadcastResult {
  const { event, recipientIds, payload } = params;
  try {
    const broadcastUrl = process.env.CHAT_REALTIME_URL;
    // No real-time service configured (plain Vercel) → clients poll instead.
    if (!broadcastUrl || recipientIds.length === 0) return { delivered: false };
    const broadcastSecret = process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev';

    void fetch(`${broadcastUrl}/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-secret': broadcastSecret },
      body: JSON.stringify({ event, recipientIds, payload }),
      signal: AbortSignal.timeout(2500), // never hold an API response for the socket
    }).catch(() => { /* best-effort */ });
    return { delivered: true };
  } catch {
    return { delivered: false };
  }
}
