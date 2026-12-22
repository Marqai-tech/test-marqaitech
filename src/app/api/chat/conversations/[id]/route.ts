import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { assertMembership, getConversationDTO } from '@/lib/chat-conversations';

/**
 * GET /api/chat/conversations/[id] — single ConversationDTO (teams-chat
 * contract). 404 when the room is missing or deactivated, 403 when the
 * caller is not a member (unique roomId+userId lookup).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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

    const room = await db.chatRoom.findUnique({ where: { id }, include: { members: true } });
    if (!room || !room.isActive) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    const membership = await assertMembership(db, id, employee.id);
    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this conversation' }, { status: 403 });
    }

    const conversation = await getConversationDTO(db, room, {
      viewerEmployeeId: employee.id,
      requestUrl: request.url,
    });
    return NextResponse.json({ conversation });
  } catch (error) {
    console.error('GET chat conversation error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
