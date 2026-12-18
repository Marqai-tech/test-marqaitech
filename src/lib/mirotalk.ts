/**
 * Server-side MiroTalk SFU client — self-hosted video meeting server
 * (miroslavpejic85/mirotalksfu, docker, port 3010, mediasoup UDP relay).
 *
 * Replaces the previous third-party video integrations. Everything in here
 * runs on the SERVER only: the API key never reaches the browser bundle.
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
 *   URL — the room base URL stored in CallLog carries no credentials.
 *
 * ENV (HRMS backend):
 *   MIROTALK_URL      e.g. http://localhost:3010 (dev) / https://sfu… (prod)
 *   MIROTALK_API_KEY  must equal API_KEY_SECRET in mirotalk/.env
 */

/* ─── Configuration ─── */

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
    console.error('[mirotalk] MIROTALK_URL / MIROTALK_API_KEY are not configured');
    return null;
  }

  const body = {
    room: opts.room,
    name: opts.name || 'Guest',
    avatar: opts.avatar || '',
    audio: opts.audio === false ? 'false' : 'true',
    video: opts.video === false ? 'false' : 'true',
    screen: 'true',
    hide: 'false',
    notify: 'true',
    token: {
      username: opts.email || opts.name || 'guest',
      password: opts.roomPassword || '',
      presenter: Boolean(opts.presenter),
      expire: '2h',
    },
  };

  try {
    const res = await fetch(`${mirotalkBase()}/api/v1/join`, {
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
      console.error('[mirotalk] /api/v1/join returned HTTP', res.status);
      return null;
    }
    const data = (await res.json()) as MiroTalkJoinResponse;
    const joinUrl = data.meetingURL || data.joinURL || data.url || null;
    if (!joinUrl) console.error('[mirotalk] /api/v1/join response had no meeting URL:', data.error || data.status);
    return joinUrl;
  } catch (err) {
    console.error('[mirotalk] /api/v1/join request failed:', err);
    return null;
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
