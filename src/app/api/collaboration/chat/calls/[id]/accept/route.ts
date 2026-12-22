import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { broadcastCallEvent } from '@/lib/call-broadcast';
import { ONB2_HR_ADMIN_ROLES } from '@/lib/onboarding2';
import { getEmployeeDisplayName } from '@/lib/display-name';
import {
  mintMiroTalkJoinUrl,
  joinUrlForClient,
  roomNameFromMiroTalkUrl,
  absoluteAvatarUrl,
} from '@/lib/mirotalk';

/**
 * POST /api/collaboration/chat/calls/[id]/accept
 *
 * Authenticated participant JOINS a call (accepts a ringing invite, or joins
 * an already-live group call / native meeting room). Server-side checks:
 *   - identity from JWT (never the body)
 *   - the employee must be a recorded participant of this call
 *   - the call must still be ringing (initiated) or — for group rooms and
 *     native meetings — already answered so additional members can join
 * On success the call flips to `answered` and the accepter's joinedAt is
 * stamped. Media then flows peer-to-peer (WebRTC mesh); signaling is relayed
 * through the CallSignal table via …/signals — no external meeting server.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { id } = await params;

    const accepter = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!accepter) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      include: {
        participants: { select: { userId: true, joinedAt: true, leftAt: true } },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    const me = call.participants.find(p => p.userId === accepter.id);
    if (!me) return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });

    // CallLog carries only the roomId FK — fetch the room to know the type.
    const room = call.roomId
      ? await db.chatRoom.findUnique({ where: { id: call.roomId }, select: { roomType: true } }).catch(() => null)
      : null;
    const isGroupish = room?.roomType !== 'direct';
    if (!isGroupish && call.status !== 'initiated') {
      return NextResponse.json({ error: 'The call is no longer ringing' }, { status: 409 });
    }
    if (isGroupish && !['initiated', 'answered'].includes(call.status)) {
      return NextResponse.json({ error: 'The call has ended' }, { status: 409 });
    }

    const now = new Date();
    await db.callLog.update({
      where: { id },
      data: { status: 'answered' },
    });
    await db.callParticipant.update({
      where: { callId_userId: { callId: id, userId: accepter.id } },
      data: { joinedAt: now, leftAt: null },
    });

    /* ── MiroTalk SFU calls: mint the ACCEPTER's own signed join URL ──
       Every participant gets a personal URL minted through this
       authenticated, membership-checked route — the CallLog row only ever
       stores the credential-free room base URL. */
    let accepterJoinUrl: string | null = null;
    if (call.provider === 'mirotalksfu') {
      const miroRoom = roomNameFromMiroTalkUrl(call.meetingUrl);
      if (!miroRoom) {
        return NextResponse.json({ error: 'This call is missing its meeting room' }, { status: 502 });
      }
      const role = String(decoded.role || '').toLowerCase();
      const isHrAdmin = ONB2_HR_ADMIN_ROLES.map(r => r.toLowerCase()).includes(role);
      // ISSUE-4 — canonical display name on every MiroTalk video tile.
      const accepterName = getEmployeeDisplayName(accepter) || 'Colleague';
      accepterJoinUrl = await mintMiroTalkJoinUrl({
        room: miroRoom,
        name: accepterName,
        avatar: absoluteAvatarUrl(
          avatarRef(accepter.avatar, accepter.id, request.url).url,
          new URL(request.url).origin,
        ),
        email: accepter.email || undefined,
        presenter: call.initiatorId === accepter.id || isHrAdmin,
        audio: true,
        video: true,
      });
      if (!accepterJoinUrl) {
        return NextResponse.json(
          { error: 'Video meeting server did not return a join URL. Is the MiroTalk SFU running?' },
          { status: 502 },
        );
      }
    }

    const otherIds = call.participants
      .map(p => p.userId)
      .filter(uid => uid !== accepter.id);

    broadcastCallEvent({
      event: 'call:accepted',
      recipientIds: otherIds,
      payload: { callId: id, acceptedById: accepter.id },
    });

    return NextResponse.json({
      call: {
        id: call.id,
        status: 'answered',
        callType: call.callType,
        provider: call.provider,
        roomId: call.roomId,
        initiatorId: call.initiatorId,
        joinedAt: now.toISOString(),
        meetingUrl: accepterJoinUrl ? joinUrlForClient(accepterJoinUrl) : null,
      },
      viewerId: accepter.id,
    });
  } catch (err) {
    console.error('[chat/calls/[id]/accept] POST failed:', err);
    return NextResponse.json({ error: 'Failed to accept call' }, { status: 500 });
  }
}
