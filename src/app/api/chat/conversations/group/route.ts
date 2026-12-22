import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { getConversationDTO, broadcastChat } from '@/lib/chat-conversations';
import { getEmployeeDisplayName } from '@/lib/display-name';

/**
 * POST /api/chat/conversations/group — create a Teams-style group channel
 * (teams-chat contract). The creator becomes admin; memberIds are deduped
 * and self-duplicates dropped. Every member (creator included) receives a
 * best-effort `chat:new_conversation` broadcast so open inboxes refresh
 * without polling.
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

    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      memberIds?: unknown;
    } | null;

    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 });
    if (name.length > 120) {
      return NextResponse.json({ error: 'name must be 120 characters or fewer' }, { status: 400 });
    }

    // Dedupe, drop empties and self-duplicates — the creator is added below.
    const rawMemberIds = Array.isArray(body?.memberIds) ? body.memberIds : [];
    const memberIds = Array.from(
      new Set(
        rawMemberIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim())
          .filter((id) => id !== employee.id),
      ),
    );
    if (memberIds.length === 0) {
      return NextResponse.json(
        { error: 'memberIds is required (at least one other member)' },
        { status: 400 },
      );
    }

    // Validate every invitee exists — avoids dangling member rows.
    const found = await db.employee.findMany({
      where: { id: { in: memberIds } },
      select: { id: true },
    });
    if (found.length !== memberIds.length) {
      return NextResponse.json({ error: 'One or more members not found' }, { status: 400 });
    }

    const allMemberIds = [employee.id, ...memberIds];
    const room = await db.chatRoom.create({
      data: {
        name,
        roomType: 'group',
        createdBy: employee.id,
        members: {
          create: allMemberIds.map((id) => ({
            userId: id,
            role: id === employee.id ? 'admin' : 'member',
          })),
        },
      },
      include: { members: true },
    });

    // Best-effort fan-out to every member's open inbox.
    broadcastChat({
      event: 'chat:new_conversation',
      recipientIds: allMemberIds,
      payload: {
        conversationId: room.id,
        name,
        createdBy: employee.id,
        creatorName: getEmployeeDisplayName(employee),
      },
    });

    const conversation = await getConversationDTO(db, room, {
      viewerEmployeeId: employee.id,
      requestUrl: request.url,
    });
    return NextResponse.json({ conversation }, { status: 201 });
  } catch (error) {
    console.error('POST chat group conversation error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
