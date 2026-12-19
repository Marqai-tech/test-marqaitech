import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { avatarRef } from '@/lib/chat-avatar';

/**
 * GET /api/collaboration/chat/search?q=<query>&limit=20[&roomId=<id>]
 *
 * Searches message content across all rooms the caller is a member of.
 * When `roomId` is provided the search is scoped to that single conversation
 * (in-chat search) — membership is still enforced.
 * Returns matching messages with room + sender info.
 */
export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim();
    const limit = Math.min(parseInt(searchParams.get('limit') || '20', 10), 100);
    const scopedRoomId = (searchParams.get('roomId') || '').trim();

    if (!q || q.length < 1) {
      return NextResponse.json({ results: [] });
    }

    const employee = await db.employee.findFirst({ where: { userId: decoded.userId } });
    if (!employee) return NextResponse.json({ results: [] });

    // Room scope: either the one requested conversation (membership-checked)
    // or every room the user is a member of.
    let roomScope: string[];
    if (scopedRoomId) {
      const member = await db.chatRoomMember.findFirst({
        where: { roomId: scopedRoomId, userId: employee.id, isHidden: false },
        select: { roomId: true },
      });
      if (!member) return NextResponse.json({ results: [] });
      roomScope = [scopedRoomId];
    } else {
      const memberships = await db.chatRoomMember.findMany({
        where: { userId: employee.id, isHidden: false },
        select: { roomId: true },
      });
      roomScope = memberships.map((m) => m.roomId);
    }

    if (roomScope.length === 0) {
      return NextResponse.json({ results: [] });
    }

    // Search messages in those rooms
    const messages = await db.chatMessage.findMany({
      where: {
        roomId: { in: roomScope },
        isDeleted: false,
        body: { contains: q, mode: 'insensitive' },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        sender: { select: { id: true, firstName: true, lastName: true, avatar: true } },
        room: { select: { id: true, name: true, roomType: true } },
      },
    });

    const results = messages.map((m) => {
      const senderRef = avatarRef(m.sender?.avatar, m.sender?.id || m.senderId, request.url);
      return {
        messageId: m.id,
        roomId: m.roomId,
        roomName: m.room?.name || null,
        roomType: m.room?.roomType || null,
        body: m.body,
        createdAt: m.createdAt,
        senderId: m.senderId,
        senderName: m.sender ? `${m.sender.firstName} ${m.sender.lastName}`.trim() : null,
        senderAvatar: senderRef.url,
        senderPhotoVersion: senderRef.version,
      };
    });

    return NextResponse.json({ results });
  } catch (error) {
    console.error('GET chat search error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
