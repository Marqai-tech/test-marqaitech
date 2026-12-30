/* =========================================================================
 * 3Boxes HRMS — Meetings Module · scheduled-meeting join links
 * -------------------------------------------------------------------------
 * Scheduled meetings (Meetings module, Meeting table) reuse the EXISTING
 * calling engine (CallLog/CallParticipant/CallSignal + /api/meetings/join +
 * MiroCall) for their live room. The room is deterministic — the meeting's
 * own id — exactly like the Onboarding2Meeting pattern (mtg-<id>):
 *
 *   scheduled meeting room code  =  mtgm-<meetingId>
 *   stored Meeting.meetingLink   =  /meetings/join/mtgm-<meetingId>  (relative)
 *
 * The link is unique per meeting, stable across reschedules (it derives from
 * the immutable id) and never collides with lobby rooms (mtg-…), group-call
 * rooms (group-call-…/call-…) or chat direct rooms.
 *
 * Stored links stay RELATIVE so they work on every tenant origin — emails
 * compose the absolute URL at send time via absoluteMeetingLink(origin).
 * Legacy external links (Google Meet, etc.) are untouched and keep opening
 * in a new tab.
 * ======================================================================= */

/** Room-code prefix for scheduled-meeting rooms (mtg- = onboarding meetings). */
export const SCHEDULED_MEETING_CODE_PREFIX = 'mtgm-';

/** Admin-tier roles that may join ANY scheduled-meeting room in their tenant
 * (organizer/participants may join their own) — mirrors ADMIN_MEETINGS_ROLES
 * in src/lib/navData.tsx and ONB2_HR_ADMIN_ROLES in src/lib/onboarding2.ts;
 * kept in sync manually. Plain-TS (no JSX) so API routes can import it. */
export const MEETINGS_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'manager'];

/** CUID-style id shape used by the Meeting table. */
const MEETING_ID_RE = /^[A-Za-z0-9]{20,40}$/;

/** Meeting id → deterministic room code (mtgm-<meetingId>). */
export function scheduledMeetingCode(meetingId: string): string {
  return `${SCHEDULED_MEETING_CODE_PREFIX}${meetingId}`;
}

/**
 * Room code → meeting id. STRICT: only `mtgm-`-prefixed codes count, so
 * lobby codes (call-…), onboarding rooms (mtg-… = a DIFFERENT prefix) and
 * group-call rooms can never be mistaken for a scheduled-meeting room.
 */
export function scheduledMeetingIdFromCode(code: string | null | undefined): string | null {
  if (!code || !code.startsWith(SCHEDULED_MEETING_CODE_PREFIX)) return null;
  const id = code.slice(SCHEDULED_MEETING_CODE_PREFIX.length);
  return MEETING_ID_RE.test(id) ? id : null;
}

/** Validate a bare meeting id for the explicit scheduledMeetingId param. */
export function isMeetingId(id: string | null | undefined): boolean {
  return Boolean(id && MEETING_ID_RE.test(id));
}

/** Is this room code a scheduled-meeting room? */
export function isScheduledMeetingCode(code: string | null | undefined): boolean {
  return scheduledMeetingIdFromCode(code) !== null;
}

/**
 * Meeting id → the RELATIVE in-app join URL stored on Meeting.meetingLink.
 * Deterministic from the id → stable across edits and reschedules.
 */
export function scheduledMeetingJoinPath(meetingId: string): string {
  return `/meetings/join/${scheduledMeetingCode(meetingId)}`;
}

/**
 * Extract the room code from a stored meeting link (the last path segment).
 * Works for internal links and any legacy absolute URL.
 */
export function meetingCodeFromLink(link: string | null | undefined): string | null {
  if (!link) return null;
  const m = link.match(/\/meetings\/join\/([A-Za-z0-9_-]{3,64})/);
  return m ? m[1] : null;
}

/** Does this stored link open INSIDE the HRMS (vs. an external meeting URL)? */
export function isInternalMeetingLink(link: string | null | undefined): boolean {
  return Boolean(link && link.startsWith('/meetings/join/'));
}

/**
 * Open a stored meeting link the right way:
 *   internal (/meetings/join/…) → router.push — stays inside the app shell
 *   external (https://meet.google…) → new tab, exactly like before
 */
export function openMeetingLink(
  link: string | null | undefined,
  router: { push: (url: string) => void },
): void {
  if (!link) return;
  if (isInternalMeetingLink(link)) {
    router.push(link);
    return;
  }
  window.open(link, '_blank', 'noopener,noreferrer');
}

/**
 * Compose the ABSOLUTE join URL for emails / notifications.
 * Internal relative links are prefixed with the tenant origin; external
 * links pass through unchanged.
 */
export function absoluteMeetingLink(link: string | null | undefined, origin: string): string | null {
  if (!link) return null;
  if (/^https?:\/\//i.test(link)) return link;
  const base = origin.replace(/\/+$/, '');
  return `${base}${link.startsWith('/') ? '' : '/'}${link}`;
}
