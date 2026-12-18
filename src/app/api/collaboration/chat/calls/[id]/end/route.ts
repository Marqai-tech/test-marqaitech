import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';
import { broadcastCallEvent } from '@/lib/call-broadcast';

/**
 * POST /api/collaboration/chat/calls/[id]/end
 *
 * Authenticated participant hangs up / leaves.
 *   ringing (initiated) + ender is the caller   → finalized `missed`
 *   ringing (initiated) + ender is the callee   → finalized `missed` too
 *     (the ringing UI's decline button uses /reject; ending here is treated
 *      as a missed call either way)
 *   answered + 1:1                              → finalized `completed` with duration
 *   answered + group                            → participant steps out; call
 *     finalizes `completed` once every participant has left
 *
 * A `notification:new` broadcast (same channel chat messages use) notifies
 * callees about MISSED calls so the notice appears without a manual refresh.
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

    const ender = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!ender) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      include: {
        participants: { select: { userId: true, joinedAt: true, leftAt: true } },
        initiator: { select: { id: true, firstName: true, lastName: true, avatar: true } },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    const me = call.participants.find(p => p.userId === ender.id);
    if (!me) return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });
    if (call.status === 'completed' || call.status === 'rejected' || call.status === 'missed') {
      return NextResponse.json({ ok: true, alreadyFinalized: true });
    }

    const room = call.roomId
      ? await db.chatRoom.findUnique({ where: { id: call.roomId }, select: { roomType: true } }).catch(() => null)
      : null;
    const now = new Date();
    await db.callParticipant.updateMany({
      where: { callId: id, userId: ender.id },
      data: { leftAt: now },
    });

    const isGroupCall = room?.roomType !== 'direct';
    let finalStatus = call.status;
    let durationSec: number | null = null;

    // Refresh participants after the leftAt write above.
    const participants = await db.callParticipant.findMany({
      where: { callId: id },
      select: { userId: true, joinedAt: true, leftAt: true },
    });

    const stillHere = participants.filter(p => !p.leftAt);
    const joinedAny = participants.some(p => p.joinedAt);

    if (call.status === 'initiated') {
      // Nobody answered (caller cancelled or ringing expired).
      finalStatus = 'missed';
      await db.callLog.update({
        where: { id },
        data: { status: finalStatus, endedAt: now },
      });
      await db.callParticipant.updateMany({
        where: { callId: id, leftAt: null },
        data: { leftAt: now },
      });
    } else if (call.status === 'answered') {
      const firstJoin = participants
        .map(p => p.joinedAt)
        .filter((j): j is Date => !!j)
        .sort((a, b) => a.getTime() - b.getTime())[0];
      const lastLeave = participants
        .map(p => p.leftAt)
        .filter((l): l is Date => !!l)
        .sort((a, b) => b.getTime() - a.getTime())[0];
      const everyoneLeft = stillHere.length === 0;
      if (!isGroupCall || everyoneLeft) {
        finalStatus = 'completed';
        durationSec = firstJoin && lastLeave
          ? Math.max(0, Math.round((lastLeave.getTime() - firstJoin.getTime()) / 1000))
          : null;
        await db.callLog.update({
          where: { id },
          data: { status: finalStatus, endedAt: now, durationSec },
        });
        if (isGroupCall && everyoneLeft) {
          await db.callParticipant.updateMany({
            where: { callId: id, leftAt: null },
            data: { leftAt: now },
          });
        }
      } else {
        finalStatus = 'answered';
        await db.callLog.update({ where: { id }, data: { updatedAt: now } }).catch(() => null);
      }
    } else if (!joinedAny) {
      finalStatus = 'missed';
    }

    // Notify the OTHER participants in real time (best-effort).
    const otherIds = participants.map(p => p.userId).filter(uid => uid !== ender.id);
    void call.roomId; // room fetched above for call-type detection
    broadcastCallEvent({
      event: 'call:ended',
      recipientIds: otherIds,
      payload: { callId: id, reason: finalStatus, endedById: ender.id },
    });

    // Missed-call notice for callees — reuses the chat notification channel so
    // it surfaces without a manual refresh (bug: notifications needed refresh).
    if (finalStatus === 'missed' && call.initiatorId === ender.id) {
      const callerName = `${call.initiator?.firstName || ''} ${call.initiator?.lastName || ''}`.trim() || 'Someone';
      broadcastCallEvent({
        event: 'notification:new',
        recipientIds: otherIds,
        payload: {
          roomId: call.roomId,
          senderId: call.initiatorId,
          senderName: callerName,
          senderAvatar: avatarRef(call.initiator?.avatar, call.initiatorId, request.url).url,
          messagePreview: `Missed ${call.callType === 'video' ? 'video' : 'audio'} call`,
          unreadCount: 1,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      status: finalStatus,
      durationSec,
      viewerId: ender.id,
    });
  } catch (err) {
    console.error('[chat/calls/[id]/end] POST failed:', err);
    return NextResponse.json({ error: 'Failed to end call' }, { status: 500 });
  }
}
