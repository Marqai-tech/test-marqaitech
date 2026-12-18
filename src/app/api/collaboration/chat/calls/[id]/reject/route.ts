import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { broadcastCallEvent } from '@/lib/call-broadcast';

/**
 * POST /api/collaboration/chat/calls/[id]/reject
 *
 * Authenticated participant declines a ringing call.
 * 1:1 rooms  → the whole call is finalized as `rejected`.
 * Group rooms → only this participant steps out; the group call keeps ringing
 * for everyone else.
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

    const rejecter = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!rejecter) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const call = await db.callLog.findUnique({
      where: { id },
      include: {
        participants: { select: { userId: true, joinedAt: true, leftAt: true } },
        initiator: { select: { id: true, firstName: true, lastName: true, avatar: true } },
      },
    }).catch(() => null);
    if (!call) return NextResponse.json({ error: 'Call not found' }, { status: 404 });

    const me = call.participants.find(p => p.userId === rejecter.id);
    if (!me) return NextResponse.json({ error: 'You are not a participant of this call' }, { status: 403 });

    const room = call.roomId
      ? await db.chatRoom.findUnique({ where: { id: call.roomId }, select: { roomType: true } }).catch(() => null)
      : null;
    const now = new Date();
    await db.callParticipant.updateMany({
      where: { callId: id, userId: rejecter.id },
      data: { leftAt: now },
    });

    const isGroupCall = room?.roomType !== 'direct';
    if (!isGroupCall) {
      await db.callLog.update({
        where: { id },
        data: { status: 'rejected', endedAt: now },
      }).catch(() => null);
      await db.callParticipant.updateMany({
        where: { callId: id, leftAt: null },
        data: { leftAt: now },
      });
    }

    const otherIds = call.participants.map(p => p.userId).filter(uid => uid !== rejecter.id);
    broadcastCallEvent({
      event: 'call:rejected',
      recipientIds: otherIds,
      payload: { callId: id, rejectedById: rejecter.id },
    });

    return NextResponse.json({ ok: true, viewerId: rejecter.id });
  } catch (err) {
    console.error('[chat/calls/[id]/reject] POST failed:', err);
    return NextResponse.json({ error: 'Failed to reject call' }, { status: 500 });
  }
}
