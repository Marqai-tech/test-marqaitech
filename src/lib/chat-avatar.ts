/**
 * Chat avatar resolution — server-side helper.
 *
 * Employee profile photos are stored in Employee.avatar (with User.avatar as
 * fallback) as either an external http(s) URL or a base64 data URL. Raw data
 * URLs must never be shipped inside chat payloads: a rooms-list poll with a
 * few dozen members would carry megabytes of duplicated base64 on every
 * refresh, and socket broadcast payloads would balloon the same way.
 *
 * Instead, chat APIs expose a *reference* to the photo:
 *   url     — either the external URL as-is, or the authorized internal path
 *             `/api/employees/<employeeId>/photo` (no token embedded — every
 *             viewer's browser appends its OWN bearer token, so a photo URL
 *             can safely travel through socket broadcasts without leaking or
 *             expiring with the sender's session).
 *   version — a cheap content signature of the stored photo, used by clients
 *             as a cache-busting query param so an updated profile picture
 *             propagates everywhere (chat list, bubbles, group members,
 *             notifications) as soon as new data arrives.
 */

export interface AvatarRef {
  /** Authorized image URL — external URL or tokenless internal photo path; null when no photo exists. */
  url: string | null;
  /** Cheap content signature for cache-busting; empty string when no photo. */
  version: string;
}

/**
 * Signature of a stored avatar string that changes whenever the photo
 * changes. Samples a handful of positions instead of hashing the whole
 * payload (avatars are up to 2 MB base64) — enough to bust caches reliably
 * while staying O(1) per member per request.
 */
export function avatarContentSignature(raw: string): string {
  const n = raw.length;
  const step = Math.max(1, Math.floor(n / 8));
  let h = 0;
  for (let i = 0; i < n; i += step) h = ((h * 33) + raw.charCodeAt(i)) >>> 0;
  h = ((h * 33) + raw.charCodeAt(n - 1)) >>> 0;
  return (n.toString(36) + h.toString(36)).slice(0, 20);
}

/**
 * Convert a raw stored avatar value into the payload-safe reference.
 * `requestUrl` propagates tenant/company query params exactly like the
 * employee-list photo paths (see employeePhotoApiPath).
 */
export function avatarRef(
  raw: string | null | undefined,
  employeeId: string,
  requestUrl?: string,
): AvatarRef {
  const value = (raw || '').trim();
  if (!value) return { url: null, version: '' };
  if (/^https?:\/\//i.test(value)) {
    return { url: value, version: avatarContentSignature(value) };
  }
  if (value.startsWith('data:')) {
    const suffix = requestUrl ? appendScopeParams('', requestUrl) : '';
    return {
      url: `/api/employees/${employeeId}/photo${suffix}`,
      version: avatarContentSignature(value),
    };
  }
  return { url: null, version: '' };
}

/**
 * Attach tenantId/companyId params from an incoming request URL, mirroring
 * employeePhotoApiPath so the photo endpoint resolves the same tenant scope.
 */
function appendScopeParams(prefix: string, requestUrl: string): string {
  try {
    const url = new URL(requestUrl);
    const qs = new URLSearchParams();
    const tenantId = url.searchParams.get('tenantId');
    const companyId = url.searchParams.get('companyId');
    if (tenantId) qs.set('tenantId', tenantId);
    if (companyId) qs.set('companyId', companyId);
    const extra = qs.toString();
    return extra ? (prefix ? `${prefix}&${extra}` : `?${extra}`) : prefix;
  } catch {
    return prefix;
  }
}

type AvatarBearing = { id: string; avatar?: string | null };

/**
 * Replace a raw avatar on an object (sender / member / employee shape) with
 * the payload-safe reference, keeping every other field untouched. Adds
 * `photoVersion`. Data-URL blobs never leave the server through this helper.
 */
export function withAvatarRef<T extends AvatarBearing>(
  obj: T | null | undefined,
  requestUrl?: string,
): T & { photoVersion: string } | null {
  if (!obj) return null;
  const ref = avatarRef(obj.avatar, obj.id, requestUrl);
  return { ...obj, avatar: ref.url, photoVersion: ref.version };
}

/**
 * Fire-and-forget broadcast that an employee's profile photo changed so every
 * open chat session swaps the avatar instantly (no manual refresh). Uses the
 * same internal broadcast endpoint as chat messages; silently no-ops when the
 * real-time service is not configured (chat still syncs on next rooms fetch).
 */
export function broadcastAvatarUpdate(employeeId: string, rawAvatar?: string | null): void {
  try {
    if (!employeeId) return;
    const broadcastUrl = process.env.CHAT_REALTIME_URL;
    if (!broadcastUrl) return;
    const broadcastSecret = process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev';
    const payload = {
      event: 'avatar:update',
      payload: { employeeId, photoVersion: avatarContentSignature(String(rawAvatar || '')) },
    };
    void fetch(`${broadcastUrl}/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-secret': broadcastSecret },
      body: JSON.stringify(payload),
    }).catch(() => null);
  } catch {
    // best-effort — never fail a profile write because of the broadcast
  }
}
