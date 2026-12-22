import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureChatSchema } from '@/lib/chat-schema';
import { scanContentForPII } from '@/lib/dlp';
import { truncateSafely } from '@/lib/text-utils';
import { avatarRef } from '@/lib/chat-avatar';
import { getEmployeeDisplayName } from '@/lib/display-name';
import {
  assertMembership,
  broadcastChat,
  getOnlineEmployeeIds,
  toMessageDTO,
  type MessageDTO,
} from '@/lib/chat-conversations';
import { sendMessagePush } from '@/lib/web-push';

const MESSAGE_TYPES = ['text', 'file', 'image'] as const;

/**
 * GET /api/chat/conversations/[id]/messages?cursor=<messageId>&limit=50
 * Cursor-paginated message feed, newest-first (the client reverses for
 * display). Every GET also AUTO-MARKS-SEEN for the caller (idempotent):
 * lastReadAt bumps, other members' messages flip to status 'seen', and a
 * `chat:seen_update` broadcast reaches the conv_ room so senders' ticks
 * turn live.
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

    const { searchParams } = new URL(request.url);
    const cursor = searchParams.get('cursor');
    const limit = Math.min(parseInt(searchParams.get('limit') || '50', 10) || 50, 200);

    const rows = await db.chatMessage.findMany({
      where: { roomId: id, isDeleted: false },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: {
        sender: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } },
        parentMessage: {
          include: { sender: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } } },
        },
      },
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore && items.length > 0 ? items[items.length - 1].id : null;

    // ─── Auto-mark-seen (idempotent, on every GET) ────────────────────────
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

    const messages = await Promise.all(items.map((m) => toMessageDTO(db, m, request.url)));

    return NextResponse.json({ viewerId: employee.id, hasMore, nextCursor, messages });
  } catch (error) {
    console.error('GET chat conversation messages error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * POST /api/chat/conversations/[id]/messages — create a message
 * (teams-chat contract). Body:
 *   { content, messageType?, fileUrl?, fileName?, replyToMessageId?, clientId? }
 *
 * DLP blocks PII (422 { error, dlpReason, patterns }); direct rooms enforce
 * ChatBlock (403). After persisting: room.lastMessageAt bump + hidden-
 * membership resurface (Task 122 parity), then best-effort transports —
 * 1) `chat:message` to the conv_<id> socket room,
 * 2) `chat:inbox_update` per-recipient with live unread counts,
 * 3) web push only to members without a live socket.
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
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

    const room = await db.chatRoom.findUnique({
      where: { id },
      select: { id: true, isActive: true, roomType: true },
    });
    if (!room || !room.isActive) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    const membership = await assertMembership(db, id, employee.id);
    if (!membership) {
      return NextResponse.json({ error: 'Not a member of this conversation' }, { status: 403 });
    }

    // ─── Payload validation ───────────────────────────────────────────────
    const rawContent = typeof body?.content === 'string' ? body.content : '';
    const fileUrl = typeof body?.fileUrl === 'string' && body.fileUrl.trim() ? body.fileUrl.trim() : null;
    const fileName =
      typeof body?.fileName === 'string' && body.fileName.trim()
        ? truncateSafely(body.fileName.trim(), 200)
        : null;
    const messageType = typeof body?.messageType === 'string' && body.messageType ? body.messageType : 'text';
    const replyToMessageId =
      typeof body?.replyToMessageId === 'string' && body.replyToMessageId.trim()
        ? body.replyToMessageId.trim()
        : null;
    const clientId =
      typeof body?.clientId === 'string' && body.clientId.trim() ? body.clientId.trim().slice(0, 64) : null;

    if (!rawContent.trim() && !fileUrl) {
      return NextResponse.json({ error: 'content or fileUrl is required' }, { status: 400 });
    }
    if (!(MESSAGE_TYPES as readonly string[]).includes(messageType)) {
      return NextResponse.json(
        { error: "messageType must be 'text', 'file' or 'image'" },
        { status: 400 },
      );
    }
    if ((fileUrl || fileName) && messageType !== 'file' && messageType !== 'image') {
      return NextResponse.json(
        { error: "fileUrl/fileName requires messageType 'file' or 'image'" },
        { status: 400 },
      );
    }
    // Text trim + ≤8000 chars (surrogate-safe truncation).
    const content = rawContent.trim() ? truncateSafely(rawContent.trim(), 8000) : '';

    if (replyToMessageId) {
      const parent = await db.chatMessage.findFirst({
        where: { id: replyToMessageId, roomId: id },
        select: { id: true },
      });
      if (!parent) {
        return NextResponse.json(
          { error: 'replyToMessageId does not belong to this conversation' },
          { status: 400 },
        );
      }
    }

    // ─── Direct rooms enforce ChatBlock (either blocker wins) ────────────
    if (room.roomType === 'direct') {
      const otherMembers = await db.chatRoomMember.findMany({
        where: { roomId: id, userId: { not: employee.id } },
        select: { userId: true },
      });
      for (const m of otherMembers) {
        const blockExists = await db.chatBlock
          .findUnique({
            where: { blockerId_blockedId: { blockerId: m.userId, blockedId: employee.id } },
          })
          .catch(() => null);
        if (blockExists) {
          return NextResponse.json(
            { error: 'You cannot send messages to this person', code: 'BLOCKED' },
            { status: 403 },
          );
        }
      }
    }

    // ─── DLP scan — mirrors the legacy chat messages route exactly ───────
    const dlpResult = scanContentForPII(content);
    if (dlpResult.action === 'block') {
      await db.dLPScanLog
        .create({
          data: {
            sourceType: 'chat_message',
            sourceId: id,
            userId: employee.id,
            patterns: JSON.stringify(dlpResult.patterns),
            riskScore: dlpResult.riskScore,
            action: 'block',
            reasonText: dlpResult.reason,
          },
        })
        .catch(() => null);
      return NextResponse.json(
        {
          error: 'Message blocked by DLP policy',
          dlpReason: dlpResult.reason,
          patterns: dlpResult.patterns,
        },
        { status: 422 },
      );
    }

    // ─── Persist ──────────────────────────────────────────────────────────
    const message = await db.chatMessage.create({
      data: {
        roomId: id,
        senderId: employee.id,
        body: content,
        messageType,
        fileUrl,
        fileName,
        parentMessageId: replyToMessageId,
        status: 'sent',
        dlpStatus: dlpResult.action === 'flag' ? 'flagged' : 'clean',
        dlpReason: dlpResult.action === 'flag' ? dlpResult.reason : null,
      },
      include: {
        sender: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } },
        parentMessage: {
          include: { sender: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } } },
        },
      },
    });

    if (dlpResult.action === 'flag') {
      await db.dLPScanLog
        .create({
          data: {
            sourceType: 'chat_message',
            sourceId: message.id,
            userId: employee.id,
            patterns: JSON.stringify(dlpResult.patterns),
            riskScore: dlpResult.riskScore,
            action: 'flag',
            reasonText: dlpResult.reason,
          },
        })
        .catch(() => null);
    }

    await db.chatRoom.update({ where: { id }, data: { lastMessageAt: new Date() } });

    // Task 122 parity — a new message resurfaces the conversation for
    // members who had hidden ("deleted") their copy, so replies never land
    // in a black hole.
    await db.chatRoomMember
      .updateMany({ where: { roomId: id, isHidden: true }, data: { isHidden: false } })
      .catch(() => null);

    // Hydrated DTO (sender + reply quote) — identical shape to the GET DTO,
    // plus the clientId echo for optimistic-send reconciliation.
    const baseDto = await toMessageDTO(db, message, request.url);
    const dto: MessageDTO = clientId ? { ...baseDto, clientId } : baseDto;

    // ─── Recipient fan-out (best-effort, never blocks the response) ──────
    const members = await db.chatRoomMember.findMany({
      where: { roomId: id },
      select: { userId: true, lastReadAt: true },
    });
    const others = members.filter((m) => m.userId !== employee.id);
    const recipientIds = others.map((m) => m.userId);

    // 1) Live message to everyone joined to the conv_<id> socket room.
    broadcastChat({ event: 'chat:message', roomKey: `conv_${id}`, payload: dto });

    // 2) Per-recipient inbox update with live unread counts.
    if (recipientIds.length > 0) {
      const senderRef = avatarRef(employee.avatar, employee.id, request.url);
      const unreadCounts: Record<string, number> = {};
      await Promise.all(
        others.map(async (m) => {
          unreadCounts[m.userId] = await db.chatMessage.count({
            where: {
              roomId: id,
              createdAt: { gt: m.lastReadAt ?? new Date(0) },
              senderId: { not: m.userId },
              isDeleted: false,
            },
          });
        }),
      );
      broadcastChat({
        event: 'chat:inbox_update',
        recipientIds,
        payload: {
          conversationId: id,
          lastMessage: {
            id: message.id,
            body: message.body,
            senderId: employee.id,
            senderName: getEmployeeDisplayName(employee),
            senderAvatar: senderRef.url,
            senderPhotoVersion: senderRef.version,
            messageType: message.messageType,
            fileUrl: message.fileUrl,
            fileName: message.fileName,
            createdAt: message.createdAt.toISOString(),
          },
          unreadCounts,
        },
      });
    }

    // 3) Web push to members WITHOUT a live socket (presence null → push all).
    const senderName = getEmployeeDisplayName(employee);
    const preview =
      message.messageType === 'file' || message.messageType === 'image'
        ? `📎 ${message.fileName || 'Attachment'}`
        : truncateSafely(content, 120) || 'New message';
    const onlineIds = await getOnlineEmployeeIds();
    void sendMessagePush({
      db,
      recipientIds,
      ...(onlineIds ? { onlineIds } : {}),
      title: senderName || 'New message',
      body: preview,
      url: `/collaboration/chat?conversation=${id}`,
      conversationId: id,
      tag: `chat-${id}`,
    }).catch(() => null);

    return NextResponse.json({ message: dto }, { status: 201 });
  } catch (error) {
    console.error('POST chat conversation messages error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
