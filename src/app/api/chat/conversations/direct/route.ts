import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { getConversationDTO } from '@/lib/chat-conversations';

/**
 * POST /api/chat/conversations/direct — find-or-create a 1:1 conversation
 * (teams-chat contract). Mirrors the direct-room find logic of the legacy
 * POST /api/collaboration/chat/rooms route: query roomType 'direct' +
 * isActive + both members present, then confirm the room has EXACTLY 2
 * members. Blocked pairs (ChatBlock, either direction) are rejected; the
 * caller's own hidden membership is resurfaced (Microsoft Teams behavior —
 * "delete chat" hides only your copy, a fresh click on the person brings
 * it back empty, never losing the other party's history).
 */
export async function POST(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const body = (await request.json().catch(() => null)) as { targetUserId?: unknown } | null;
    const targetUserId =
      typeof body?.targetUserId === 'string' ? body.targetUserId.trim() : '';
    if (!targetUserId) {
      return NextResponse.json({ error: 'targetUserId is required' }, { status: 400 });
    }
    if (targetUserId === employee.id) {
      return NextResponse.json({ error: 'You cannot start a chat with yourself' }, { status: 400 });
    }

    const target = await db.employee.findUnique({
      where: { id: targetUserId },
      select: { id: true },
    });
    if (!target) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    // Block pair in EITHER direction → 403 (mirror the block enforcement of
    // the legacy message-send path).
    const blockPair = await db.chatBlock.findFirst({
      where: {
        OR: [
          { blockerId: employee.id, blockedId: targetUserId },
          { blockerId: targetUserId, blockedId: employee.id },
        ],
      },
      select: { id: true },
    });
    if (blockPair) {
      return NextResponse.json({ error: 'You cannot message this person' }, { status: 403 });
    }

    // Find-or-create — exactly the legacy direct-room query.
    const existing = await db.chatRoom.findFirst({
      where: {
        roomType: 'direct',
        isActive: true,
        AND: [
          { members: { some: { userId: employee.id } } },
          { members: { some: { userId: targetUserId } } },
        ],
      },
      include: { members: true },
    });
    // Confirm it's exactly 2 members (not a group that happens to contain
    // both employees).
    if (existing && existing.members.length === 2) {
      // Resurface the caller's hidden copy if they had deleted this chat.
      const mine = existing.members.find((m) => m.userId === employee.id);
      if (mine?.isHidden) {
        await db.chatRoomMember
          .update({ where: { id: mine.id }, data: { isHidden: false, hiddenAt: null } })
          .catch(() => null);
      }
      const conversation = await getConversationDTO(db, existing, {
        viewerEmployeeId: employee.id,
        requestUrl: request.url,
      });
      return NextResponse.json({ conversation, alreadyExisted: true });
    }

    const room = await db.chatRoom.create({
      data: {
        name: null,
        roomType: 'direct',
        createdBy: employee.id,
        isE2EE: true, // REQ-SEC-EMP-03 parity: 1:1 direct chats are E2EE by default
        members: {
          create: [
            { userId: employee.id, role: 'admin' },
            { userId: targetUserId, role: 'member' },
          ],
        },
      },
      include: { members: true },
    });

    const conversation = await getConversationDTO(db, room, {
      viewerEmployeeId: employee.id,
      requestUrl: request.url,
    });
    return NextResponse.json({ conversation, alreadyExisted: false }, { status: 201 });
  } catch (error) {
    console.error('POST chat direct conversation error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
