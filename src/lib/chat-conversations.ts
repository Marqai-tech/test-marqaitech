/**
 * chat-conversations.ts — shared server helpers for the Teams-style chat
 * (teams-chat contract, Task 3-a backend; consumed by the /api/chat/*
 * routes and reusable by future server callers).
 *
 * Everything in this module is server-only: it touches the tenant Prisma
 * client, the internal realtime /broadcast endpoint and the presence HTTP
 * API. Client code must never import it.
 *
 * Conventions enforced here (contract rules):
 *   - Photos: payload-safe avatarRef / withAvatarRef references — never
 *     base64 blobs in JSON payloads.
 *   - Names: getEmployeeDisplayName (single source of truth, no emails/ids).
 *   - Broadcasts: fire-and-forget POST ${CHAT_REALTIME_URL}/broadcast with
 *     the x-internal-secret header and a 2500ms abort budget — responses
 *     never wait on the socket service.
 *   - Identity: every row uses Employee.id (member.userId), never User.id.
 */
import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import { avatarRef, withAvatarRef } from '@/lib/chat-avatar';
import { getEmployeeDisplayName } from '@/lib/display-name';

// ─── DTO shapes (contract — consumed verbatim by Task 3-c) ──────────────

export type ChatConversationType = 'direct' | 'group';

export interface ConversationMemberEmployeeDTO {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  /** AvatarRef url — external URL or tokenless /api/employees/<id>/photo path. */
  avatar: string | null;
  /** AvatarRef content signature for cache-busting. */
  photoVersion: string;
  status: string;
}

export interface ConversationMemberDTO {
  id: string; // ChatRoomMember.id
  userId: string; // Employee.id
  role: 'admin' | 'member';
  lastReadAt: string | null;
  joinedAt: string;
  employee: ConversationMemberEmployeeDTO | null;
}

export interface ConversationLastMessageDTO {
  id: string;
  body: string;
  senderId: string;
  createdAt: string;
  messageType: string;
  fileUrl: string | null;
  fileName: string | null;
  isDeleted: boolean;
}

export interface ConversationDTO {
  id: string;
  type: ChatConversationType;
  /** null for direct rooms (client resolves the title via members[].employee). */
  name: string | null;
  /** Group avatar reference (avatarRef) — currently ChatRoom.avatarUrl is usually null. */
  avatarUrl: string | null;
  createdBy: string;
  lastMessageAt: string | null;
  createdAt: string;
  members: ConversationMemberDTO[];
  lastMessage: ConversationLastMessageDTO | null;
  /** Non-deleted messages from others newer than my lastReadAt (epoch when null). */
  unreadCount: number;
  myLastReadAt: string | null;
}

export interface MessageParentDTO {
  id: string;
  content: string;
  senderId: string;
  senderName: string;
  messageType: string;
  fileName: string | null;
}

export type ChatMessageStatus = 'sent' | 'delivered' | 'seen';
export type ChatMessageType = 'text' | 'file' | 'image' | 'call_log';

export interface MessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  content: string; // ChatMessage.body
  messageType: ChatMessageType;
  fileUrl: string | null;
  fileName: string | null;
  replyToMessageId: string | null;
  parentMessage: MessageParentDTO | null;
  status: ChatMessageStatus;
  isDeleted: boolean;
  createdAt: string;
  sender: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    avatar: string | null;
    photoVersion: string;
  } | null;
  /** Echoed when the POST supplied a clientId (optimistic-send dedupe). */
  clientId?: string;
}

// ─── Row shapes accepted by the helpers ─────────────────────────────────

/** Employee hydration used for member/sender payloads. */
export interface ChatDirectoryEmployee {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatar: string | null;
  status: string;
}

interface ConversationRoomMemberRow {
  id: string;
  userId: string;
  role: string;
  joinedAt: Date;
  lastReadAt: Date | null;
}

interface ConversationRoomRow {
  id: string;
  name: string | null;
  roomType: string;
  createdBy: string;
  avatarUrl: string | null;
  lastMessageAt: Date | null;
  createdAt: Date;
  members: ConversationRoomMemberRow[];
}

type SenderRow = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatar: string | null;
};

type ParentMessageRow = {
  id: string;
  body: string;
  senderId: string;
  messageType: string | null;
  fileName: string | null;
  sender: SenderRow | null;
};

type MessageRow = Prisma.ChatMessageGetPayload<{
  include: {
    sender: { select: { id: true; firstName: true; lastName: true; email: true; avatar: true } };
    parentMessage: { include: { sender: { select: { id: true; firstName: true; lastName: true; email: true; avatar: true } } } };
  };
}>;

type LastMessageRow = {
  id: string;
  body: string;
  senderId: string;
  createdAt: Date;
  messageType: string | null;
  fileUrl: string | null;
  fileName: string | null;
  isDeleted: boolean;
};

function isoOrNull(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

// ─── ConversationDTO ─────────────────────────────────────────────────────

/**
 * Hydrate a ChatRoom row (with members included) into the contract's
 * ConversationDTO: direct/group mapping, payload-safe member avatars,
 * per-viewer unreadCount (chatMessage.count against myLastReadAt) and the
 * newest non-deleted message.
 *
 * `options.employeesById` (optional) — a pre-fetched employee map shared
 * across many rooms (the list route fetches ALL member employees once and
 * passes the map here, avoiding one query per conversation). When omitted
 * the helper fetches the missing employees itself.
 */
export async function getConversationDTO(
  db: PrismaClient,
  room: ConversationRoomRow,
  options: {
    viewerEmployeeId: string;
    requestUrl?: string;
    employeesById?: Map<string, ChatDirectoryEmployee>;
  },
): Promise<ConversationDTO> {
  const { viewerEmployeeId, requestUrl, employeesById } = options;

  const members = Array.isArray(room.members) ? room.members : [];
  const missingIds = members
    .map((m) => m.userId)
    .filter((id) => id && !(employeesById instanceof Map && employeesById.has(id)));
  const uniqueMissing = Array.from(new Set(missingIds));

  const roomEmployees: Map<string, ChatDirectoryEmployee> = employeesById instanceof Map
    ? employeesById
    : new Map<string, ChatDirectoryEmployee>();
  if (uniqueMissing.length > 0) {
    const rows = await db.employee.findMany({
      where: { id: { in: uniqueMissing } },
      select: { id: true, firstName: true, lastName: true, email: true, avatar: true, status: true },
    });
    for (const row of rows) roomEmployees.set(row.id, row);
  }

  const memberDtos: ConversationMemberDTO[] = members.map((m) => {
    const emp = roomEmployees.get(m.userId) || null;
    let employee: ConversationMemberEmployeeDTO | null = null;
    if (emp) {
      const ref = avatarRef(emp.avatar, emp.id, requestUrl);
      employee = {
        id: emp.id,
        firstName: emp.firstName,
        lastName: emp.lastName,
        email: emp.email,
        avatar: ref.url,
        photoVersion: ref.version,
        status: emp.status || 'active',
      };
    }
    return {
      id: m.id,
      userId: m.userId,
      role: m.role === 'admin' ? 'admin' : 'member',
      lastReadAt: isoOrNull(m.lastReadAt),
      joinedAt: m.joinedAt.toISOString(),
      employee,
    };
  });

  const myMembership = members.find((m) => m.userId === viewerEmployeeId) || null;
  const myLastReadAt = myMembership?.lastReadAt ?? null;

  const unreadCount = await db.chatMessage.count({
    where: {
      roomId: room.id,
      createdAt: { gt: myLastReadAt ?? new Date(0) },
      senderId: { not: viewerEmployeeId },
      isDeleted: false,
    },
  });

  const lastRow: LastMessageRow | null = await db.chatMessage.findFirst({
    where: { roomId: room.id, isDeleted: false },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      body: true,
      senderId: true,
      createdAt: true,
      messageType: true,
      fileUrl: true,
      fileName: true,
      isDeleted: true,
    },
  });

  const isGroup = room.roomType === 'group';

  return {
    id: room.id,
    type: isGroup ? 'group' : 'direct',
    name: isGroup ? (room.name || null) : null,
    avatarUrl: isGroup ? avatarRef(room.avatarUrl, room.id, requestUrl).url : null,
    createdBy: room.createdBy,
    lastMessageAt: isoOrNull(room.lastMessageAt),
    createdAt: room.createdAt.toISOString(),
    members: memberDtos,
    lastMessage: lastRow
      ? {
          id: lastRow.id,
          body: lastRow.body,
          senderId: lastRow.senderId,
          createdAt: lastRow.createdAt.toISOString(),
          messageType: lastRow.messageType || 'text',
          fileUrl: lastRow.fileUrl ?? null,
          fileName: lastRow.fileName ?? null,
          isDeleted: Boolean(lastRow.isDeleted),
        }
      : null,
    unreadCount,
    myLastReadAt: isoOrNull(myLastReadAt),
  };
}

// ─── MessageDTO ──────────────────────────────────────────────────────────

/**
 * Hydrate a ChatMessage row (sender + optional parentMessage thread included)
 * into the contract's MessageDTO. The reply quote's senderName resolves via
 * getEmployeeDisplayName; sender photos are payload-safe avatar references.
 */
export async function toMessageDTO(
  db: PrismaClient,
  message: MessageRow,
  requestUrl?: string,
): Promise<MessageDTO> {
  // Defensive: when the FK still points at a thread root the include missed
  // (concurrent hard-delete), hydrate the parent once so the quote survives.
  let parent: ParentMessageRow | null = (message.parentMessage as ParentMessageRow | null) ?? null;
  if (!parent && message.parentMessageId) {
    parent = await db.chatMessage.findUnique({
      where: { id: message.parentMessageId },
      include: { sender: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } } },
    });
  }

  const sender = withAvatarRef(message.sender as SenderRow | null, requestUrl);

  const parentMessage: MessageParentDTO | null = parent
    ? {
        id: parent.id,
        content: parent.body,
        senderId: parent.senderId,
        senderName: getEmployeeDisplayName(parent.sender),
        messageType: parent.messageType || 'text',
        fileName: parent.fileName ?? null,
      }
    : null;

  const messageType = (['text', 'file', 'image', 'call_log'] as const).includes(
    message.messageType as ChatMessageType,
  )
    ? (message.messageType as ChatMessageType)
    : 'text';

  return {
    id: message.id,
    conversationId: message.roomId,
    senderId: message.senderId,
    content: message.body,
    messageType,
    fileUrl: message.fileUrl ?? null,
    fileName: message.fileName ?? null,
    // Issue 1 — @-mentions resolved to Employee.id strings (JSON column →
    // string[]; DB rows store the raw JSON, empty when unmentioned).
    mentions: parseMentionIds(message.mentionedUserIds),
    replyToMessageId: message.parentMessageId ?? null,
    parentMessage,
    status: (['sent', 'delivered', 'seen'].includes(message.status)
      ? message.status
      : 'sent') as ChatMessageStatus,
    isDeleted: Boolean(message.isDeleted),
    createdAt: message.createdAt.toISOString(),
    sender: sender
      ? {
          id: sender.id,
          firstName: sender.firstName,
          lastName: sender.lastName,
          email: sender.email,
          avatar: sender.avatar,
          photoVersion: sender.photoVersion,
        }
      : null,
  };
}

// ─── Membership guard ────────────────────────────────────────────────────

/**
 * Membership assertion for conversation routes. Returns the caller's
 * ChatRoomMember row when they belong to the room, or null when they do not
 * (routes answer 403 on null). Cheap unique-index lookup, idempotent.
 */
export async function assertMembership(
  db: PrismaClient,
  roomId: string,
  employeeId: string,
): Promise<{ id: string; roomId: string; userId: string; role: string; isHidden: boolean } | null> {
  return db.chatRoomMember.findUnique({
    where: { roomId_userId: { roomId, userId: employeeId } },
    select: { id: true, roomId: true, userId: true, role: true, isHidden: true },
  });
}

// ─── Realtime transport ──────────────────────────────────────────────────

/**
 * Fire-and-forget broadcast through the sandbox socket service (production
 * falls back to polling). POST ${CHAT_REALTIME_URL}/broadcast with the
 * internal secret; supports `recipientIds` (targeted users) AND `roomKey`
 * (socket room such as `conv_<conversationId>`). Never blocks the response
 * and never throws — a 2500ms abort budget caps the attempt.
 */
export function broadcastChat(params: {
  event: string;
  payload: object;
  recipientIds?: string[];
  roomKey?: string;
}): void {
  const { event, payload, recipientIds, roomKey } = params;
  try {
    const broadcastUrl = process.env.CHAT_REALTIME_URL;
    if (!broadcastUrl) return; // no realtime service configured — clients poll
    const broadcastSecret = process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev';
    void fetch(`${broadcastUrl}/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-internal-secret': broadcastSecret },
      body: JSON.stringify({
        event,
        payload,
        ...(Array.isArray(recipientIds) && recipientIds.length > 0 ? { recipientIds } : {}),
        ...(roomKey ? { roomKey } : {}),
      }),
      signal: AbortSignal.timeout(2500),
    }).catch(() => null);
  } catch {
    // best-effort — never fail an API response because of the socket service
  }
}

/**
 * Live-socket snapshot from the realtime service's presence endpoint
 * (GET ${CHAT_REALTIME_URL}/presence with the internal secret) — the set of
 * Employee.ids that currently hold at least one socket.
 *
 * Returns string[] on success, or NULL when the service is unconfigured or
 * unreachable — callers treat null as "presence unknown" and push everyone
 * (harmless duplicates are deduped by the service-worker notification tag).
 */
export async function getOnlineEmployeeIds(): Promise<string[] | null> {
  const base = (process.env.CHAT_REALTIME_URL || '').replace(/\/+$/, '');
  if (!base) return null;
  try {
    const res = await fetch(`${base}/presence`, {
      headers: {
        'x-internal-secret': process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev',
      },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { online?: unknown };
    if (!Array.isArray(data.online)) return null;
    // ids cross the wire strictly as strings
    return data.online.map(String);
  } catch {
    return null;
  }
}

/**
 * Issue 1 — normalize a message's mention ids across payload shapes (DB rows
 * carry the JSON-string column; socket payloads carry string[]).
 */
export function parseMentionIds(raw?: string | string[] | null): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * Issue 6 — WHO IS ACTIVELY VIEWING a conversation right now? Probes the
 * realtime service's /room-viewers endpoint (every employee with at least
 * one socket joined to the conversation's `conv_<id>` room — i.e. the chat
 * is open in some tab). Recipients in this set already see the message live
 * in-app, so they must NOT also get a Windows desktop popup.
 *
 * Returns string[] on success, or NULL when the service is unconfigured /
 * unreachable — callers fall back to presence-based gating (or push all).
 */
export async function getRoomViewerIds(roomId: string): Promise<string[] | null> {
  const base = (process.env.CHAT_REALTIME_URL || '').replace(/\/+$/, '');
  if (!base || !roomId) return null;
  try {
    const res = await fetch(`${base}/room-viewers?roomId=${encodeURIComponent(roomId)}`, {
      headers: {
        'x-internal-secret': process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev',
      },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { viewers?: unknown };
    if (!Array.isArray(data.viewers)) return null;
    return data.viewers.map(String);
  } catch {
    return null;
  }
}
