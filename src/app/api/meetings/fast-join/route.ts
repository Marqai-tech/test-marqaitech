import { NextRequest, NextResponse } from 'next/server';
import { getDb, getDbForTenant, getPlatformDb } from '@/lib/tenant-db';
import { createToken, SESSION_TOKEN_TTL } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { broadcastCallEvent } from '@/lib/call-broadcast';
import { verifyCallToken } from '@/lib/call-token';
import { getEmployeeDisplayName } from '@/lib/display-name';
import {
  mintMiroTalkJoinUrl,
  joinUrlForClient,
  roomNameFromMiroTalkUrl,
  absoluteAvatarUrl,
} from '@/lib/mirotalk';

/**
 * POST /api/meetings/fast-join — PUBLIC zero-login call entry (Issue 1).
 *
 * When a recipient clicks "Accept" on the Windows/desktop push notification
 * (browser possibly CLOSED before), a brand-new window opens on
 *   /meetings/room/<room>?callToken=<3m JWT>&callType=<audio|video>
 * with NO per-tab session. This endpoint verifies that short-lived call
 * token and, when valid:
 *   1. resolves the recipient's tenant DB + employee record,
 *   2. confirms the call is still live (initiated / answered),
 *   3. flips the call to `answered` and stamps the recipient joined
 *      (same bookkeeping the authenticated accept endpoint performs),
 *   4. mints THEIR OWN signed MiroTalk SFU join URL via
 *      ${MIROTALK_URL}/api/v1/join — audio "true", video
 *      callType === "audio" ? "false" : "true", presenter false,
 *   5. restores the HRMS session by minting a standard tb_token JWT for
 *      the recipient (so they STAY logged in after the call),
 *   6. returns everything the room page needs to mount the meeting iframe
 *      immediately — no login redirect, no stuck loading.
 *
 * SECURITY
 *   - The ONLY credential accepted is the callToken: HS256-signed with the
 *     platform JWT_SECRET, 3-minute expiry, `typ: 'call'` (a session JWT
 *     cannot be replayed here), and bound to ONE call + ONE employee.
 *   - No request body identity is trusted for anything beyond that token.
 *   - Expired/ended calls return 401/409 — never a join URL.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const claims = await verifyCallToken((body as { callToken?: string }).callToken);
    if (!claims) {
      return NextResponse.json(
        { error: 'This call link has expired. Open HRMS to call back or join from the chat.' },
        { status: 401 },
      );
    }

    /* ── Resolve the recipient's tenant database ──
     * Unauthenticated request: getDb() routes via middleware headers /
     * host rules. When those cannot resolve a tenant (e.g. apex custom
     * domain), fall back to the tenantId claim the token was minted with. */
    let db = await getDb(request);
    await ensureChatSchema(db).catch(() => null);
    let employee = await db.employee.findFirst({
      where: { id: claims.employeeId },
      select: { id: true, userId: true, firstName: true, lastName: true, email: true, avatar: true },
    }).catch(() => null);

    if (!employee && claims.tenantId) {
      const tenant = await getPlatformDb().tenant.findUnique({
        where: { id: claims.tenantId },
        select: { slug: true },
      }).catch(() => null);
      if (tenant?.slug) {
        db = await getDbForTenant(tenant.slug);
        await ensureChatSchema(db).catch(() => null);
        employee = await db.employee.findFirst({
          where: { id: claims.employeeId },
          select: { id: true, userId: true, firstName: true, lastName: true, email: true, avatar: true },
        }).catch(() => null);
      }
    }
    if (!employee) {
      return NextResponse.json({ error: 'This call link is no longer valid' }, { status: 403 });
    }

    /* ── The call must still be live ── */
    const call = await db.callLog.findUnique({
      where: { id: claims.callId },
      include: { participants: { select: { userId: true, joinedAt: true, leftAt: true } } },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'This call has ended' }, { status: 404 });
    if (!['initiated', 'answered'].includes(call.status)) {
      return NextResponse.json({ error: 'This call has already ended' }, { status: 409 });
    }

    const now = new Date();
    const isParticipant = call.participants.some(p => p.userId === employee!.id);

    /* ── Same bookkeeping the authenticated accept endpoint does ── */
    await db.callLog.update({ where: { id: call.id }, data: { status: 'answered' } }).catch(() => null);
    if (isParticipant) {
      await db.callParticipant.update({
        where: { callId_userId: { callId: call.id, userId: employee.id } },
        data: { joinedAt: now, leftAt: null },
      }).catch(() => null);
    } else {
      // Group-call invitees beyond the original ring list are recorded now.
      await db.callParticipant.create({
        data: { callId: call.id, userId: employee.id, joinedAt: now },
      }).catch(() => null);
    }

    /* ── Mint THIS recipient's own signed SFU join URL ──
       Spec: audio "true", video callType === "audio" ? "false" : "true",
       presenter false — notification accepters join as guests. */
    let meetingUrl: string | null = null;
    if (call.provider === 'mirotalksfu') {
      const miroRoom = roomNameFromMiroTalkUrl(call.meetingUrl) || claims.roomName;
      // ISSUE-4 — canonical display name (helper first, token fallback).
      const joinerName = getEmployeeDisplayName(employee) || claims.userName || 'Colleague';
      const rawJoin = await mintMiroTalkJoinUrl({
        room: miroRoom,
        name: joinerName,
        avatar: absoluteAvatarUrl(
          claims.avatar || avatarRef(employee.avatar, employee.id, request.url).url,
          new URL(request.url).origin,
        ),
        email: employee.email || claims.userEmail || undefined,
        presenter: claims.presenter === true,
        audio: true,
        video: claims.callType === 'audio' ? false : true,
      });
      if (!rawJoin) {
        return NextResponse.json(
          { error: 'Video meeting server did not return a join URL. Is the MiroTalk SFU running?' },
          { status: 502 },
        );
      }
      meetingUrl = joinUrlForClient(rawJoin);
    }

    /* ── Tell the other participants someone joined (in-app UI refresh) ── */
    const otherIds = call.participants.map(p => p.userId).filter(uid => uid !== employee!.id);
    if (otherIds.length > 0) {
      broadcastCallEvent({
        event: 'call:accepted',
        recipientIds: otherIds,
        payload: { callId: call.id, acceptedById: employee.id },
      });
    }

    /* ── Restore the HRMS session (stay logged in after the call) ── */
    let authToken: string | null = null;
    try {
      const user = await getPlatformDb().user.findUnique({
        where: { id: claims.userId },
        select: { id: true, email: true, role: true, tenantId: true },
      });
      if (user) {
        authToken = await createToken(
          {
            userId: user.id,
            email: user.email,
            role: user.role,
            tenantId: user.tenantId,
            employeeId: employee.id,
          },
          SESSION_TOKEN_TTL,
        );
      }
    } catch (err) {
      // Session restore is a convenience — the meeting join MUST NOT fail
      // because of it. The call proceeds; HRMS auth happens normally later.
      console.warn('[fast-join] session restore skipped:', err instanceof Error ? err.message : err);
    }

    return NextResponse.json({
      call: {
        id: call.id,
        status: 'answered',
        callType: call.callType,
        provider: call.provider,
        roomId: call.roomId,
        roomName: claims.roomName,
        initiatorId: call.initiatorId,
        joinedAt: now.toISOString(),
        meetingUrl,
      },
      authToken,
      employee: {
        id: employee.id,
        firstName: employee.firstName,
        lastName: employee.lastName,
        name: getEmployeeDisplayName(employee) || 'Colleague',
      },
      viewerId: employee.id,
    });
  } catch (err) {
    console.error('[api/meetings/fast-join] POST failed:', err);
    return NextResponse.json({ error: 'Failed to join the call' }, { status: 500 });
  }
}
