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
  getRoomViewerIds,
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
    // Issue 1 — @-mentions: Employee.id strings resolved by the composer's
    // @-autocomplete. Validated against the room roster below.
    const rawMentionedUserIds = Array.isArray(body?.mentionedUserIds) ? body.mentionedUserIds : [];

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
    // Issue 1 — keep only REAL members of THIS conversation (never trust
    // client ids blindly), normalized strings, deduped, ≤20 per message,
    // self-mentions dropped. Persisted as a JSON column so the pill render
    // survives reloads.
    const memberRows = await db.chatRoomMember.findMany({
      where: { roomId: id },
      select: { userId: true },
    });
    const memberSet = new Set(memberRows.map((m) => String(m.userId)));
    const mentionedUserIds: string[] = [];
    {
      const seen = new Set<string>();
      for (const raw of rawMentionedUserIds) {
        const mid = String(raw || '');
        if (mid && memberSet.has(mid) && mid !== String(employee.id) && !seen.has(mid)) {
          seen.add(mid);
          mentionedUserIds.push(mid);
        }
        if (mentionedUserIds.length >= 20) break;
      }
    }

    const message = await db.chatMessage.create({
      data: {
        roomId: id,
        senderId: employee.id,
        body: content,
        messageType,
        fileUrl,
        fileName,
        parentMessageId: replyToMessageId,
        mentionedUserIds: mentionedUserIds.length > 0 ? JSON.stringify(mentionedUserIds) : null,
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

    // 1b) Issue 1 — PRIORITY mention alert: a dedicated `chat:mention`
    // broadcast to EXACTLY the @-mentioned members (they also receive the
    // plain chat:inbox_update above; the client suppresses its regular
    // toast when it sees itself in `mentions` and renders the priority
    // "X mentioned you" alert from this event instead).
    const mentionedRecipients = recipientIds.filter((uid) => mentionedUserIds.includes(String(uid)));
    if (mentionedRecipients.length > 0) {
      const senderRef = avatarRef(employee.avatar, employee.id, request.url);
      broadcastChat({
        event: 'chat:mention',
        recipientIds: mentionedRecipients,
        payload: {
          conversationId: id,
          senderId: employee.id,
          senderName: getEmployeeDisplayName(employee),
          senderAvatar: senderRef.url,
          senderPhotoVersion: senderRef.version,
          messagePreview: truncateSafely(content, 120) || 'Sent an attachment',
          mentioned: true,
        },
      });
    }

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

    // 3) Issue 6 — Windows desktop push to recipients who are NOT ACTIVELY
    // VIEWING this conversation. The realtime service knows exactly who has
    // a socket inside the conversation's `conv_<id>` room (i.e. the chat is
    // open in some tab); everyone else — tab closed, different page open,
    // or fully offline — gets the push. Falls back to presence-based
    // gating when the viewer probe is unavailable, and to push-everyone
    // when presence is unknown (duplicates are deduped by the SW tag).
    // @-mentioned recipients (Issue 1) are ALWAYS pushed — priority alert.
    const senderName = getEmployeeDisplayName(employee);
    // Spec payload — Windows Action Center shows:
    //   title: "You got a HRMS message"
    //   body:  "<Sender Full Name>: <Message Text>" | "<Sender Full Name> sent an attachment"
    const pushBody =
      message.messageType === 'file' || message.messageType === 'image'
        ? `${senderName} sent an attachment`
        : `${senderName}: ${truncateSafely(content, 120) || 'New message'}`;
    const viewerIds = await getRoomViewerIds(id);
    const onlineIds = viewerIds === null ? await getOnlineEmployeeIds() : null;
    void sendMessagePush({
      db,
      recipientIds,
      ...(viewerIds !== null
        ? { viewerIds }
        : onlineIds
          ? { onlineIds }
          : {}),
      senderId: String(employee.id),
      mentionedIds: mentionedUserIds,
      title: 'You got a HRMS message',
      body: pushBody,
      // Deep link into THIS conversation; `userId` names the sender so the
      // chat page can highlight them on arrival (notification click).
      url: `/collaboration/chat?conversation=${encodeURIComponent(id)}&userId=${encodeURIComponent(String(employee.id))}`,
      conversationId: id,
      // Spec tag — hrms-chat-<senderId> so a burst from one person replaces
      // the previous banner instead of stacking.
      tag: `hrms-chat-${String(employee.id)}`,
    }).catch(() => null);

    return NextResponse.json({ message: dto }, { status: 201 });
  } catch (error) {
    console.error('POST chat conversation messages error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
