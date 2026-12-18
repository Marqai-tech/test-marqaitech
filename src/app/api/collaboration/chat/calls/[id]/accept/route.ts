import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { broadcastCallEvent } from '@/lib/call-broadcast';
import {
  mintMiroTalkJoinUrl,
  mirotalkConfigured,
  roomNameFromMiroTalkUrl,
  joinUrlForClient,
} from '@/lib/mirotalk';

/**
 * POST /api/collaboration/chat/calls/[id]/accept
 *
 * Authenticated callee accepts a ringing call. Server-side checks:
 *   - identity from JWT (never the body)
 *   - the employee must be a recorded participant of this call
 *   - the call must still be ringing (initiated) or — for group rooms —
 *     already answered so additional members can join
 * On success the call flips to `answered` and the server mints the ACCEPTER's
 * OWN MiroTalk join URL (room name from the DB + a signed 2h participant
 * token) so they join the SAME room the caller is in — room info comes from
 * the DB, identical on every Vercel instance; the token is per-participant.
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

    // CallLog carries only the roomId FK — fetch the room to know the type.
    const room = call.roomId
      ? await db.chatRoom.findUnique({ where: { id: call.roomId }, select: { roomType: true } }).catch(() => null)
      : null;
    const isGroupCall = room?.roomType !== 'direct';
    if (!isGroupCall && call.status !== 'initiated') {
      return NextResponse.json({ error: 'The call is no longer ringing' }, { status: 409 });
    }
    if (isGroupCall && !['initiated', 'answered'].includes(call.status)) {
      return NextResponse.json({ error: 'The call has ended' }, { status: 409 });
    }

    const now = new Date();
    await db.callLog.update({
      where: { id },
      data: { status: 'answered' },
    });
    await db.callParticipant.updateMany({
      where: { callId: id, userId: accepter.id },
      data: { joinedAt: now },
    });

    // Mint THIS participant's authenticated MiroTalk join URL from the
    // credential-free room base URL stored on the CallLog.
    const roomName = roomNameFromMiroTalkUrl(call.meetingUrl);
    if (!mirotalkConfigured() || !roomName) {
      return NextResponse.json(
        { error: 'This call is no longer joinable (meeting server misconfigured or legacy call)' },
        { status: 409 },
      );
    }
    const accepterName = `${accepter.firstName} ${accepter.lastName}`.trim() || 'Colleague';
    const accepterAvatar = avatarRef(accepter.avatar, accepter.id, request.url).url;
    const joinUrl = await mintMiroTalkJoinUrl({
      room: roomName,
      name: accepterName,
      avatar: accepterAvatar,
      email: accepter.email || undefined,
      // The initiator is the call host; joiners are non-presenters.
      presenter: false,
      audio: true,
      video: call.callType === 'video',
    });
    if (!joinUrl) {
      return NextResponse.json({ error: 'Video meeting server did not return a join URL' }, { status: 502 });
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
        // Relative (/join?...) when the SFU is loopback (proxied by rewrites);
        // absolute https URL in production where the SFU has a public host.
        meetingUrl: joinUrlForClient(joinUrl),
        roomId: call.roomId,
        initiatorId: call.initiatorId,
      },
      viewerId: accepter.id,
    });
  } catch (err) {
    console.error('[chat/calls/[id]/accept] POST failed:', err);
    return NextResponse.json({ error: 'Failed to accept call' }, { status: 500 });
  }
}
