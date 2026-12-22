import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { assertMembership, broadcastChat } from '@/lib/chat-conversations';

/**
 * POST /api/chat/conversations/[id]/seen — mark the conversation seen for
 * the caller (teams-chat contract): bump lastReadAt, flip every other
 * member's message to status 'seen' (idempotent updateMany) and broadcast
 * `chat:seen_update` to the conv_<id> socket room so the sender's ticks
 * turn live. Returns { ok: true, markedCount }.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const { id } = await params;

    const room = await db.chatRoom.findUnique({
      where: { id },
      select: { id: true, isActive: true },
    });
    if (!room || !room.isActive) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    const membership = await assertMembership(db, id, employee.id);
    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this conversation' }, { status: 403 });
    }

    const seenAt = new Date();
    await db.chatRoomMember.update({
      where: { roomId_userId: { roomId: id, userId: employee.id } },
      data: { lastReadAt: seenAt },
    });
    const marked = await db.chatMessage.updateMany({
      where: { roomId: id, senderId: { not: employee.id }, status: { not: 'seen' } },
      data: { status: 'seen' },
    });
    if (marked.count > 0) {
      broadcastChat({
        event: 'chat:seen_update',
        roomKey: `conv_${id}`,
        payload: {
          conversationId: id,
          seenByUserId: employee.id,
          seenAt: seenAt.toISOString(),
        },
      });
    }

    return NextResponse.json({ ok: true, markedCount: marked.count });
  } catch (error) {
    console.error('POST chat conversation seen error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
