/**
 * Short-lived CALL TOKENS — the zero-login fast lane for Windows/desktop
 * push-notification accepts (Issue: "Direct Video/Audio Call Screen from
 * Windows Notification — zero login prompt, zero stuck loading").
 *
 * WHY
 *   When a recipient clicks "Accept" on an OS notification, a FRESH browser
 *   window (or the installed PWA) opens on /meetings/room/<room> — the
 *   per-tab sessionStorage token does not exist there, so the previous flow
 *   bounced to /login and the moment was lost. A callToken fixes that: the
 *   HRMS backend embeds a 3-MINUTE signed JWT in the push payload itself,
 *   so the landing page can join the live MiroTalk meeting immediately and
 *   silently restore the HRMS session afterwards.
 *
 * SHAPE (embedded claims)
 *   { typ: 'call', userId, employeeId, userName, userEmail, avatar,
 *     callId, roomId, roomName, callType, presenter, tenantId }
 *
 * SECURITY
 *   - Signed HS256 with the SAME JWT_SECRET as session tokens; verified with
 *     jose (signature + exp enforced by jwtVerify).
 *   - 180-second lifetime (spec: expires in `3m`) — a leaked link dies fast.
 *   - presenter is always FALSE for recipients: push-accepting callees join
 *     as guests; the initiator keeps host rights inside the SFU room.
 *   - typ !== 'call' tokens are rejected — a session JWT can never be
 *     replayed as a call link (and vice-versa).
 */
import { SignJWT, jwtVerify } from 'jose';

const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET || '3boxes-hrms-fallback-secret');

/** Spec: callToken expires in 3 minutes. */
export const CALL_TOKEN_TTL_SEC = 180;

export interface CallTokenClaims {
  /** Token type discriminator — always 'call'. */
  typ: 'call';
  /** Platform User.id (session restore + employee lookup). */
  userId: string;
  /** Employee.id — the HRMS identity joining the meeting. */
  employeeId: string;
  /** Display name handed to MiroTalk (employee full name). */
  userName: string;
  /** Employee email — the SFU token username. */
  userEmail?: string | null;
  /** Photo reference (authorized path or external URL). */
  avatar?: string | null;
  /** CallLog.id — the live call this token admits into. */
  callId: string;
  /** HRMS chat room the call was started from. */
  roomId: string;
  /** Shared MiroTalk room (group-call-<callId> / call-<callId>). */
  roomName: string;
  callType: 'audio' | 'video';
  /** Recipients are always guests (false) — host rights stay with the initiator. */
  presenter: boolean;
  /** Platform Tenant.id — lets fast-join resolve the right tenant DB. */
  tenantId?: string | null;
}

/** Mint a 3-minute call token for one call recipient. */
export async function mintCallToken(claims: Omit<CallTokenClaims, 'typ'>): Promise<string> {
  return new SignJWT({ ...(claims as Record<string, unknown>), typ: 'call' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${CALL_TOKEN_TTL_SEC}s`)
    .sign(JWT_SECRET);
}

/**
 * Verify a callToken: signature, expiry and type. Returns the claims or
 * null (expired / forged / wrong type — callers respond 401/410).
 */
export async function verifyCallToken(token: string | null | undefined): Promise<CallTokenClaims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET);
    if (payload.typ !== 'call' || typeof payload.callId !== 'string' || typeof payload.userId !== 'string') {
      return null;
    }
    return payload as unknown as CallTokenClaims;
  } catch {
    return null;
  }
}

/**
 * The deep link embedded in the recipient's push payload. The room page
 * reads callToken + callType from the query and fast-joins without any
 * login prompt (spec URL shape:
 *   "/meetings/room/" + roomId + "?callToken=" + callToken + "&callType=" + callType
 * — using the shared MiroTalk room name, which is what the page route
 * [/meetings/room/[roomName]] resolves the call from).
 */
export function callJoinUrl(params: { roomName: string; callToken: string; callType: 'audio' | 'video' }): string {
  const qs = new URLSearchParams({ callToken: params.callToken, callType: params.callType });
  return `/meetings/room/${encodeURIComponent(params.roomName)}?${qs.toString()}`;
}
