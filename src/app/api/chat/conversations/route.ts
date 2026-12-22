import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import {
  getConversationDTO,
  type ChatDirectoryEmployee,
} from '@/lib/chat-conversations';

/**
 * GET /api/chat/conversations — Teams-style inbox (teams-chat contract).
 *
 * Returns every direct/group conversation the caller belongs to, hydrated
 * with payload-safe member avatars, per-viewer unread counts and the newest
 * message — sorted lastMessageAt DESC with never-messaged rooms last.
 * Rooms excluded here: roomType outside direct/group (project/team/
 * announcement keep their legacy surfaces), isActive false, and rooms whose
 * caller membership row is isHidden (a new incoming message resurfaces them).
 */
export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    await ensureChatSchema(db);
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
    if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });

    const rooms = await db.chatRoom.findMany({
      where: {
        isActive: true,
        roomType: { in: ['direct', 'group'] },
        members: { some: { userId: employee.id, isHidden: false } },
      },
      include: { members: true },
    });

    // One hydration wave for every member across every conversation (the
    // per-room helper reuses this map instead of issuing its own queries).
    const memberIds = new Set<string>();
    for (const room of rooms) {
      for (const m of room.members) memberIds.add(m.userId);
    }
    const employeeRows = await db.employee.findMany({
      where: { id: { in: Array.from(memberIds) } },
      select: { id: true, firstName: true, lastName: true, email: true, avatar: true, status: true },
    });
    const employeesById = new Map<string, ChatDirectoryEmployee>(
      employeeRows.map((e) => [e.id, e]),
    );

    // Per-room unreadCount + lastMessage run concurrently — keeps the Neon
    // HTTP round-trip count at two waves regardless of conversation count.
    const conversations = await Promise.all(
      rooms.map((room) =>
        getConversationDTO(db, room, {
          viewerEmployeeId: employee.id,
          requestUrl: request.url,
          employeesById,
        }),
      ),
    );

    // lastMessageAt DESC with nulls LAST, then createdAt DESC.
    conversations.sort((a, b) => {
      if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
      if (a.lastMessageAt) return -1;
      if (b.lastMessageAt) return 1;
      return b.createdAt.localeCompare(a.createdAt);
    });

    // viewerId — the server-derived chat identity of the caller (bubble
    // sides and optimistic-send alignment on the client).
    return NextResponse.json({ viewerId: employee.id, conversations });
  } catch (error) {
    console.error('GET chat conversations error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
