import { createHash } from 'crypto';
import { randomBytes } from 'crypto';

/**
 * Server-side MiroTalk SFU client — self-hosted video meeting server
 * (miroslavpejic85/mirotalksfu, docker, port 3010, mediasoup UDP relay).
 *
 * When MIROTALK_URL + MIROTALK_API_KEY are configured, chat calls run on the
 * SFU (media relays through the customer's own server — no TURN required and
 * media never touches third-party infrastructure). When they are absent, the
 * built-in native WebRTC mesh is used instead.
 *
 * Everything in here runs on the SERVER only: the API key never reaches the
 * browser bundle.
 *
 * HOW JOINING WORKS
 *   The HRMS backend mints a PARTICIPANT-SPECIFIC join URL by POSTing to the
 *   SFU's REST API:
 *
 *     POST ${MIROTALK_URL}/api/v1/join
 *     authorization: ${MIROTALK_API_KEY}
 *     Content-Type: application/json
 *     { room, name, avatar, audio, video, screen, hide, notify,
 *       token: { username, password, presenter, expire } }
 *
 *   The SFU responds with a meetingURL that embeds a signed participant
 *   token (presenter flags, expiry). Each call participant gets their own
 *   URL — the room base URL stored on CallLog carries no credentials.
 *
 * ENV (HRMS backend):
 *   MIROTALK_URL      e.g. http://localhost:3010 (dev) / https://sfu… (prod)
 *   MIROTALK_API_KEY  must equal API_KEY_SECRET in mirotalk/.env
 */

/* ─── Configuration ─── */

/**
 * Deterministic per-identity room password (non-empty, ≤ 36 chars) carried in
 * the join JWT. The MiroTalk SFU requires a non-empty password inside the
 * token (Validator.isValidPassword) and — with HOST_USERS_FROM_DB=true —
 * re-validates the username against the HRMS /api/meetings/verify-user
 * endpoint, so the password value itself is a format placeholder, not a
 * shared credential.
 */
function roomPasswordFor(identity: string): string {
  return createHash('sha256').update(`hrms-room:${identity}`).digest('hex').slice(0, 32);
}

export function mirotalkConfigured(): boolean {
  return Boolean(process.env.MIROTALK_URL && process.env.MIROTALK_API_KEY);
}

/** Base URL without trailing slash (e.g. http://localhost:3010). */
export function mirotalkBase(): string {
  return (process.env.MIROTALK_URL || '').trim().replace(/\/+$/, '');
}

/** Credential-free room base URL — safe to persist on CallLog. */
export function mirotalkRoomBaseUrl(room: string): string {
  return `${mirotalkBase()}/join/${room}`;
}

/** Extract the room name from a MiroTalk join/base URL. */
export function roomNameFromMiroTalkUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/join\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** Server-generated entropy for room names (never client-picked). */
export function newMiroTalkRoomName(): string {
  return `call-${randomBytes(12).toString('base64url')}`;
}

/**
 * ISSUE-1 FIX — deterministic, SHARED room names (Teams behavior).
 *
 * The MiroTalk room name is derived from the CallLog row id, so EVERY invited
 * member of a call converges on the EXACT same room name — never a per-pair
 * or per-user generated id:
 *     group call (chat group/channel) → `group-call-<callLogId>`
 *     direct 1:1 call                 → `call-<callLogId>`
 * Every member's join URL is minted server-side against that same room
 * (initiate → caller, accept/rejoin → callees), all reading the identical
 * CallLog row — so MiroTalk's built-in multi-user grid, participant sidebar
 * and layout controls (hide=false payload) apply to the whole group.
 */
export function roomNameForCall(callId: string, isGroupCall: boolean): string {
  return isGroupCall ? `group-call-${callId}` : `call-${callId}`;
}

/* ─── Join-URL minting ─── */

export interface MiroTalkJoinOptions {
  /** MiroTalk room name (server-generated entropy, never client-picked). */
  room: string;
  /** Participant display name (employee full name). */
  name: string;
  /** Absolute avatar URL shown inside the meeting UI ('' = none). */
  avatar?: string;
  /** Participant username inside the SFU token (employee email). */
  email?: string;
  /** Room password for password-protected meetings. */
  roomPassword?: string;
  /** Host/moderator flag — can eject participants, etc. */
  presenter?: boolean;
  /** true = participant may enable their microphone on join. */
  audio?: boolean;
  /** true = participant may enable their camera on join. */
  video?: boolean;
}

interface MiroTalkJoinResponse {
  status?: string;
  room?: string;
  /** Upstream MiroTalk SFU (v2.x) REST API response field. */
  join?: string;
  meetingURL?: string;
  joinURL?: string;
  url?: string;
  error?: string;
}

/**
 * Mint a per-participant MiroTalk join URL. Returns null on any failure
 * (server unreachable, misconfigured, non-2xx) so callers can degrade
 * gracefully with a user-facing error instead of throwing.
 */
export async function mintMiroTalkJoinUrl(opts: MiroTalkJoinOptions): Promise<string | null> {
  if (!mirotalkConfigured()) {
    const missing = [
      ...(process.env.MIROTALK_URL ? [] : ['MIROTALK_URL']),
      ...(process.env.MIROTALK_API_KEY ? [] : ['MIROTALK_API_KEY']),
    ];
    console.error(
      `[MiroTalk] Video meeting server not configured — missing env var(s): ${missing.join(', ') || 'unknown'}. ` +
        `Set MIROTALK_URL (e.g. http://localhost:3010 locally, https://sfu.your-domain.com in production) ` +
        `and MIROTALK_API_KEY (must equal API_KEY_SECRET in mirotalk/.env) in the backend .env / Vercel Environment Variables, ` +
        `then restart/redeploy.`,
    );
    return null;
  }

  const body = {
    room: opts.room,
    name: opts.name || 'Guest',
    avatar: opts.avatar || '',
    audio: opts.audio === false ? 'false' : 'true',
    video: opts.video === false ? 'false' : 'true',
    screen: 'true',
    // hide=false is REQUIRED for the Teams-style group experience: it keeps
    // MiroTalk's built-in multi-user grid, participant sidebar and layout
    // controls visible inside the iframe (hide=true would run the meeting
    // "hidden" and break the shared group video grid).
    hide: 'false',
    notify: 'true',
    token: {
      username: opts.email || opts.name || 'guest',
      // Must be non-empty (SFU Validator.isValidPassword); identity is
      // re-verified server-side via /api/meetings/verify-user.
      password: opts.roomPassword || roomPasswordFor(opts.email || opts.name || 'guest'),
      presenter: Boolean(opts.presenter),
      expire: '2h',
    },
  };

  const endpoint = `${mirotalkBase()}/api/v1/join`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: process.env.MIROTALK_API_KEY as string,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      // Never hold an API response longer than 8s on the SFU handshake.
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      console.error(
        `[MiroTalk] POST ${endpoint} rejected: HTTP ${res.status} ${res.statusText}.` +
          (res.status === 401 || res.status === 403
            ? ' This usually means MIROTALK_API_KEY does not match API_KEY_SECRET in mirotalk/.env.'
            : res.status === 404
              ? ' Is the MiroTalk SFU API path correct (/api/v1/join)?'
              : '') +
          ` Response: ${detail}`,
      );
      return null;
    }
    const data = (await res.json()) as MiroTalkJoinResponse;
    const joinUrl = data.join || data.meetingURL || data.joinURL || data.url || null;
    if (!joinUrl) {
      console.error(
        `[MiroTalk] /api/v1/join response had no meeting URL. Body keys: ${Object.keys(data).join(', ') || '(empty)'} —`,
        data,
      );
    }
    else console.info(`[MiroTalk] Join URL minted for room "${opts.room}" (presenter=${Boolean(opts.presenter)}).`);
    return joinUrl;
  } catch (err) {
    const cause = (err as { cause?: { code?: string } })?.cause?.code;
    const code = cause || (err as { code?: string }).code || 'NETWORK_ERROR';
    console.error(
      `[MiroTalk] Cannot reach the video meeting server: ${code} — POST ${endpoint} failed.` +
        (code === 'ECONNREFUSED'
          ? ' Is the MiroTalk SFU running on that URL? Locally start it with: cd mirotalk && docker compose up -d (or node app/src/Server.js from a source checkout).'
          : '' ) +
        ` Detail: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * Convert a minted SFU join URL for CLIENT (browser) use.
 *
 * - Production (public SFU host, e.g. https://sfu.your-domain.com): return the
 *   URL unchanged — the browser loads the meeting straight from the SFU.
 * - Local dev / sandbox (MIROTALK_URL = http://localhost:3010): the browser
 *   usually cannot reach the server-side loopback address, so return an
 *   ORIGIN-RELATIVE URL (/join?...) that next.config.ts rewrites proxy to the
 *   SFU. Same-origin iframes also avoid mixed-content blocking.
 */
export function joinUrlForClient(rawJoin: string): string {
  try {
    const base = mirotalkBase();
    const baseHost = base ? new URL(base).hostname : '';
    const isLoopback = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'].includes(baseHost);
    if (!isLoopback) return rawJoin;
    const parsed = new URL(rawJoin);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return rawJoin;
  }
}

/**
 * Make an avatar reference absolute so MiroTalk (different origin) can load
 * it. avatarRef() returns same-origin paths like /api/employees/<id>/avatar.
 */
export function absoluteAvatarUrl(avatarUrl: string | null | undefined, origin: string): string {
  if (!avatarUrl) return '';
  if (/^https?:\/\//i.test(avatarUrl)) return avatarUrl;
  try {
    return new URL(avatarUrl, origin).toString();
  } catch {
    return '';
  }
}
