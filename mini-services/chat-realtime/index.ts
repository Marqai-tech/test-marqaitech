/**
 * Unified Chat Real-Time Service
 *
 * Port: 3003
 *
 * Handles ALL real-time chat functionality:
 *   - Message delivery (message:new)
 *   - Notifications (notification:new)
 *   - Presence (user:online, user:offline)
 *   - Typing indicators (typing:start, typing:stop)
 *   - Read receipts (message:read)
 *   - Teams conversation rooms (chat:join) + authenticated relays
 *     (chat:send, chat:mark_seen) that forward to the Next.js API
 *   - Call signaling (call:initiate, call:accept, call:reject, call:end,
 *     call:offer, call:answer, call:ice, call:mute)
 *
 * Connection format (per gateway rules):
 *   io("/?XTransformPort=3003", { auth: { token: "tb_token" } })
 *
 * Internal broadcast endpoint:
 *   POST /broadcast
 *   Headers: { x-internal-secret: <CHAT_BROADCAST_SECRET> }
 *   Body: { event, roomKey? | roomId? | recipientIds?, payload }
 *   roomKey targets a RAW socket.io room (e.g. `conv_<id>` joined via
 *   chat:join); roomId keeps the legacy `room:<id>` prefixing; recipientIds
 *   fans out per-user. roomKey wins when several are supplied.
 *   This is called by Next.js API routes after saving a message to the DB.
 */

import { createServer, IncomingMessage, ServerResponse } from 'http';
import { Server, Socket } from 'socket.io';
import { jwtVerify } from 'jose';

const PORT = 3003;
const JWT_SECRET = process.env.JWT_SECRET || '3boxes-hrms-fallback-secret';
const BROADCAST_SECRET = process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev';
// Origin of the Next.js app — `chat:send` / `chat:mark_seen` RELAY
// authenticated HTTP calls here (this service never touches the DB).
const APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3000';
const secretKey = new TextEncoder().encode(JWT_SECRET);

interface UserAuth {
  userId: string;
  employeeId: string;
  role: string;
  tenantId?: string;
}

// Track online users: employeeId → Set<socketId> (multi-device support)
const onlineUsers = new Map<string, Set<string>>();
// Track active calls: callId → { callerId, calleeId, status, callType }
const activeCalls = new Map<string, { callerId: string; calleeId: string; status: string; callType: string }>();
// Issue 6 — socketId → employeeId reverse map. Powers the /room-viewers
// probe the messages API uses to decide who gets a Web Push desktop
// notification (recipients with NO socket inside the conversation's room
// are not actively viewing that chat → they get the push).
const socketEmployee = new Map<string, string>();

/* ─── Typing indicator registry (Issue: real-time “…” in chat) ───
 * conversationId → employeeId → { timer, userName }.
 * The “X is typing…” bubble can NEVER stick on screen: the entry is
 * cleared — and a final `chat:typing { isTyping:false }` broadcast — when
 * the typer (a) emits stop, (b) SENDS A MESSAGE (server-side, via the
 * /broadcast message:new path), (c) goes silent for 8s (auto-expiry), or
 * (d) DISCONNECTS (every room the socket had joined is swept). */
const typingByConversation = new Map<string, Map<string, { timer: ReturnType<typeof setTimeout>; userName: string }>>();
const TYPING_AUTO_STOP_MS = 8000;

function broadcastTyping(conversationId: string, userId: string, userName: string, isTyping: boolean) {
  io.to(`room:${conversationId}`).emit('chat:typing', { conversationId, userId, userName, isTyping });
  // Server-side auto-clears must ALSO reach members who joined through the
  // new `chat:join` — their room is the raw `conv_<id>` name, not the legacy
  // `room:<id>` shape, so re-emit with the roomKey payload for that room.
  // Without this a "…" bubble would stick on every Teams chat screen where
  // nobody happens to hold the legacy join.
  if (conversationId.startsWith('conv_')) {
    io.to(conversationId).emit('chat:typing', { roomKey: conversationId, userId, userName, isTyping });
  }
}

function clearTyping(conversationId: string, userId: string, opts: { broadcast?: boolean } = {}) {
  const roomMap = typingByConversation.get(conversationId);
  if (!roomMap) return;
  const entry = roomMap.get(userId);
  if (entry) {
    clearTimeout(entry.timer);
    roomMap.delete(userId);
  }
  if (roomMap.size === 0) typingByConversation.delete(conversationId);
  if (opts.broadcast !== false) {
    broadcastTyping(conversationId, userId, entry?.userName || '', false);
  }
}

function setTyping(conversationId: string, userId: string, userName: string) {
  let roomMap = typingByConversation.get(conversationId);
  if (!roomMap) {
    roomMap = new Map();
    typingByConversation.set(conversationId, roomMap);
  }
  const existing = roomMap.get(userId);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    // Keystroke burst went silent — clear WITHOUT waiting for the client's
    // debounced stop (which may never arrive if the tab was killed).
    clearTyping(conversationId, userId);
  }, TYPING_AUTO_STOP_MS);
  roomMap.set(userId, { timer, userName });
}

async function verifyToken(token: string, handshakeEmployeeId?: string): Promise<UserAuth | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey);
    return {
      userId: payload.userId as string,
      // Identity priority: JWT employeeId claim (new tokens) → handshake-
      // declared employeeId (covers tokens issued before the claim existed)
      // → User.id fallback (legacy).
      employeeId: (payload.employeeId as string) || handshakeEmployeeId || (payload.userId as string),
      role: (payload.role as string) || 'employee',
      tenantId: payload.tenantId as string | undefined,
    };
  } catch {
    return null;
  }
}

function markOnline(rawEmployeeId: string, socketId: string) {
  // ISSUE-1 — every key entering the map is normalized once, here.
  const employeeId = String(rawEmployeeId);
  if (!onlineUsers.has(employeeId)) {
    onlineUsers.set(employeeId, new Set());
  }
  onlineUsers.get(employeeId)!.add(socketId);
  // Legacy wire format (plain employeeId string) stays transition-only so
  // listeners can distinguish "went online" from "another tab connected".
  const wasOffline = !onlineUsers.has(employeeId) || onlineUsers.get(employeeId)!.size === 1;
  if (wasOffline) {
    io.emit('user:online', employeeId);
  }
}

function markOffline(rawEmployeeId: string, socketId: string) {
  const employeeId = String(rawEmployeeId);
  const sockets = onlineUsers.get(employeeId);
  if (sockets) {
    sockets.delete(socketId);
    if (sockets.size === 0) {
      onlineUsers.delete(employeeId);
      const lastSeenAt = new Date().toISOString();
      // Last tab closed / internet dropped (heartbeat timeout) → red dot for
      // everyone. Fires ONLY on the → 0 transition. (Legacy `user:offline`
      // plus the canonical `presence:update` { userId, status } shape.)
      io.emit('user:offline', { employeeId, lastSeenAt });
      io.emit('presence:update', { userId: employeeId, status: 'offline', lastSeenAt });
    }
  }
}

function isOnline(employeeId: string): boolean {
  const sockets = onlineUsers.get(employeeId);
  return !!sockets && sockets.size > 0;
}

function emitToUser(rawEmployeeId: string, event: string, data: unknown) {
  const sockets = onlineUsers.get(String(rawEmployeeId));
  if (sockets) {
    for (const socketId of sockets) {
      io.to(socketId).emit(event, data);
    }
  }
}

const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  // Health check
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', online: onlineUsers.size, port: PORT }));
    return;
  }

  // Internal presence snapshot — GET /api/employees/presence proxies this.
  if (req.method === 'GET' && req.url === '/presence') {
    const secret = req.headers['x-internal-secret'];
    if (secret !== BROADCAST_SECRET) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ online: Array.from(onlineUsers.keys()) }));
    return;
  }

  // Issue 6 — who is ACTIVELY VIEWING a conversation right now?
  // GET /room-viewers?roomId=<id> → { viewers: employeeId[] } — every
  // employee with at least one socket joined to that room (both the legacy
  // `room:<id>` shape and the Teams `conv_<id>` shape are checked). The
  // messages API subtracts this set from the conversation recipients before
  // firing chat-message Web Pushes, so a recipient who is LOOKING at the
  // chat in any open tab never also gets an OS popup — while someone who is
  // online but elsewhere in the app still does.
  if (req.method === 'GET' && req.url.startsWith('/room-viewers')) {
    const secret = req.headers['x-internal-secret'];
    if (secret !== BROADCAST_SECRET) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const parsed = new URL(req.url, 'http://localhost');
    const roomId = parsed.searchParams.get('roomId') || '';
    if (!roomId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'roomId required' }));
      return;
    }
    const viewers = new Set<string>();
    for (const roomName of [`room:${roomId}`, `conv_${roomId}`]) {
      const socketIds = io.sockets.adapter.rooms.get(roomName);
      if (!socketIds) continue;
      for (const sid of socketIds) {
        const emp = socketEmployee.get(sid);
        if (emp) viewers.add(String(emp));
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ viewers: Array.from(viewers) }));
    return;
  }

  // Internal broadcast endpoint — called by Next.js API routes
  if (req.method === 'POST' && req.url === '/broadcast') {
    const secret = req.headers['x-internal-secret'];
    if (secret !== BROADCAST_SECRET) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    let body = '';
    for await (const chunk of req) {
      body += chunk.toString();
    }

    try {
      const { event, roomId, payload, recipientIds, roomKey } = JSON.parse(body);

      // Typing auto-clear on SEND (Issue: “…” must never linger): the
      // messages API broadcasts `message:new` through this endpoint after
      // persisting — the sender's typing entry is cleared here, so every
      // peer's bubble drops the instant the message lands.
      if (event === 'message:new' && roomId && payload && typeof payload === 'object' && (payload as Record<string, unknown>).senderId) {
        clearTyping(String(roomId), String((payload as Record<string, unknown>).senderId));
      }

      // Same guarantee for the Teams chat: the messages API broadcasts
      // `chat:message` (roomKey `conv_<id>` shape) after persisting. The
      // typing registry may hold the typer under the bare conversation id OR
      // the conv_-prefixed roomKey, so BOTH are cleared.
      if (event === 'chat:message' && payload && typeof payload === 'object' && typeof (payload as Record<string, unknown>).conversationId === 'string' && typeof (payload as Record<string, unknown>).senderId === 'string') {
        const messageConversationId = String((payload as Record<string, unknown>).conversationId);
        const messageSenderId = String((payload as Record<string, unknown>).senderId);
        clearTyping(messageConversationId, messageSenderId);
        if ('conv_' + messageConversationId !== messageConversationId) {
          clearTyping('conv_' + messageConversationId, messageSenderId);
        }
      }

      // Room-targeted broadcast (NEW) — RAW socket.io room name, used for the
      // Teams conversation rooms (`conv_<id>` joined via `chat:join`). Checked
      // BEFORE the recipientIds/roomId branches: when present it wins, so
      // legacy callers without roomKey are unaffected.
      if (roomKey && typeof roomKey === 'string') {
        io.to(roomKey.slice(0, 160)).emit(event, payload);
      } else if (recipientIds && Array.isArray(recipientIds)) {
        // Send to specific users (for notifications)
        for (const employeeId of recipientIds) {
          emitToUser(employeeId, event, payload);
        }
      } else if (roomId) {
        // Broadcast to a room
        io.to(`room:${roomId}`).emit(event, payload);
      } else {
        // Broadcast to all
        io.emit(event, payload);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, delivered: true }));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON' }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  // AGGRESSIVE HEARTBEATS (Feature: real-time Online/Offline presence):
  // a dropped internet / killed tab is detected within ~15s (10s ping
  // interval + 5s timeout), so the red dot reflects reality — not a stale
  // login/logout DB flag. Each tab is its own socket; a user stays online
  // until EVERY tab's heartbeat times out.
  pingInterval: 10000,
  pingTimeout: 5000,
  // Use default path (/socket.io/) — the gateway forwards all requests to the root,
  // and socket.io's engine.io protocol uses /socket.io/ internally.
  // The HTTP handler runs first for non-socket.io requests (health, broadcast).
});

// ─── Auth middleware ───
io.use(async (socket: Socket, next) => {
  const handshakeAuth = (socket.handshake.auth ?? {}) as { token?: string; employeeId?: string };
  const token = handshakeAuth?.token;
  if (!token) {
    return next(new Error('No token provided'));
  }
  const auth = await verifyToken(token, handshakeAuth.employeeId);
  if (!auth) {
    return next(new Error('Invalid token'));
  }
  (socket.data as UserAuth) = auth;
  // Keep the RAW JWT too: `chat:send` / `chat:mark_seen` relay authenticated
  // calls to the Next.js API with `Authorization: Bearer <rawToken>` so the
  // REST layer can re-verify identity + tenant itself.
  (socket.data as UserAuth & { rawToken?: string }).rawToken = token;
  next();
});

io.on('connection', (socket: Socket) => {
  const auth = socket.data as UserAuth;
  // ISSUE-1 — the connection identity is normalized exactly like the map keys.
  const myEmployeeId = String(auth.employeeId);
  // Issue 6 — remember which employee owns this socket so /room-viewers can
  // translate socket-room membership back into employee ids.
  socketEmployee.set(socket.id, myEmployeeId);
  // RAW JWT (stored by the auth middleware above) — used by the chat relays.
  const rawToken = (socket.data as UserAuth & { rawToken?: string }).rawToken || '';

  // ─── Presence: mark online ───
  markOnline(myEmployeeId, socket.id);
  // ISSUE-1 — the FULL snapshot of currently-online ids (ALL strings), sent
  // to the newly connected socket under BOTH the canonical and the spec
  // event names. It includes SELF (the socket above was added first).
  const onlineList = Array.from(onlineUsers.keys()).map(String);
  socket.emit('online:list', onlineList);
  socket.emit('presence:init', onlineList);
  socket.emit('presence:sync', onlineList);
  // ISSUE-1 — EVERY successful connect re-asserts this user as online to ALL
  // connected sockets (io.emit). Clients apply it idempotently, so this
  // heals any missed/dropped update (mobile network flap, desktop sleep)
  // without depending on transition-only semantics.
  io.emit('presence:update', { userId: myEmployeeId, status: 'online' });
  console.log(`[chat-realtime] User connected: ${myEmployeeId} (${onlineUsers.size} online)`);

  // ─── Join a chat room ───
  socket.on('room:join', (roomId: string) => {
    socket.join(`room:${roomId}`);
    console.log(`[chat-realtime] ${myEmployeeId} joined room ${roomId}`);
  });

  // ─── Leave a chat room ───
  socket.on('room:leave', (roomId: string) => {
    socket.leave(`room:${roomId}`);
  });

  // ═══ ISSUE-3 — deterministic typing rooms ═══
  // Room keys are computed CLIENT-SIDE with one deterministic rule:
  //   1-on-1:  `dm_${[String(userA), String(userB)].sort().join('_')}`
  //   group:   `group_${String(groupId)}`
  // Both sides derive the SAME key without any server lookup; the explicit
  // `chat:join_room` makes membership survive reconnects.
  socket.on('chat:join_room', (data: { roomKey?: string } | string) => {
    const roomKey = typeof data === 'string' ? data : data?.roomKey;
    if (!roomKey || typeof roomKey !== 'string') return;
    socket.join(roomKey.slice(0, 160));
  });

  // ─── Join a Teams conversation room (`conv_<id>`) ───
  // The new chat page announces which conversation it is viewing with this
  // event; the server derives the SAME deterministic room name the REST API
  // broadcasts use (`roomKey: 'conv_<id>'`), so /broadcast messages land
  // here. Tolerates a bare string payload, like `chat:join_room`.
  // Issue 5 — when the page passes the conversation's member ids, the server
  // answers `presence:room_status` (the ONLINE subset, normalized strings)
  // so a freshly opened chat renders the correct green/red badge on the
  // FIRST paint instead of waiting for the next presence broadcast.
  socket.on('chat:join', (data: { conversationId?: string; memberIds?: string[] } | string) => {
    const conversationId = typeof data === 'string' ? data : data?.conversationId;
    if (!conversationId || typeof conversationId !== 'string') return;
    const room = 'conv_' + conversationId.slice(0, 120);
    socket.join(room);
    console.log(`[chat-realtime] ${myEmployeeId} joined conversation room ${room}`);
    const memberIds = typeof data === 'object' && data && Array.isArray(data.memberIds)
      ? data.memberIds.filter((m): m is string => typeof m === 'string' && m.length > 0).slice(0, 200)
      : [];
    if (memberIds.length > 0) {
      const online = memberIds.filter((m) => isOnline(m)).map(String);
      socket.emit('presence:room_status', { roomKey: room, conversationId: conversationId.slice(0, 120), online });
    }
  });

  // ═══ TEAMS CHAT RELAYS (`chat:send` / `chat:mark_seen`) ═══
  // RELAY ONLY — this service NEVER persists anything. Both handlers forward
  // the call to the Next.js API (which owns validation, DLP, persistence and
  // the resulting /broadcast fan-out) with the socket's RAW JWT, then return
  // the outcome either through the optional ack callback or, when the client
  // passed none, via the `chat:sent` / `chat:seen_ack` fallback events.
  // A failed relay is ALWAYS reported as ok:false — never thrown.

  socket.on('chat:send', async (data: {
    conversationId?: string;
    content?: string;
    messageType?: string;
    fileUrl?: string | null;
    fileName?: string | null;
    replyToMessageId?: string | null;
    clientId?: string;
  }, callback?: (response: { ok: boolean; clientId?: string; message?: unknown; error?: string }) => void) => {
    const conversationId = typeof data?.conversationId === 'string' ? data.conversationId : '';
    const clientId = typeof data?.clientId === 'string' ? data.clientId : undefined;
    const ack = (response: { ok: boolean; clientId?: string; message?: unknown; error?: string }) => {
      if (typeof callback === 'function') {
        try {
          callback(response);
        } catch {
          // A misbehaving client ack must never take the service down.
        }
      } else {
        socket.emit('chat:sent', response);
      }
    };
    if (!conversationId || !rawToken) {
      ack({ ok: false, clientId, error: !conversationId ? 'conversationId is required' : 'Missing auth token on socket' });
      return;
    }
    try {
      const res = await fetch(`${APP_ORIGIN}/api/chat/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + rawToken,
        },
        // All six fields pass straight through — the REST layer validates.
        body: JSON.stringify({
          content: typeof data?.content === 'string' ? data.content : '',
          messageType: typeof data?.messageType === 'string' ? data.messageType : 'text',
          fileUrl: typeof data?.fileUrl === 'string' ? data.fileUrl : null,
          fileName: typeof data?.fileName === 'string' ? data.fileName : null,
          replyToMessageId: typeof data?.replyToMessageId === 'string' ? data.replyToMessageId : null,
          clientId: clientId ?? null,
        }),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => null)) as { message?: unknown; error?: string } | null;
      if (res.ok) {
        ack({ ok: true, clientId, message: json?.message });
      } else {
        ack({ ok: false, clientId, error: (json && typeof json.error === 'string' && json.error) || `Message relay failed (${res.status})` });
      }
    } catch (err) {
      ack({ ok: false, clientId, error: err instanceof Error ? err.message : 'Message relay failed' });
    }
  });

  socket.on('chat:mark_seen', async (data: { conversationId?: string }, callback?: (response: { ok: boolean; markedCount?: number; error?: string }) => void) => {
    const conversationId = typeof data?.conversationId === 'string' ? data.conversationId : '';
    const ack = (response: { ok: boolean; markedCount?: number; error?: string }) => {
      if (typeof callback === 'function') {
        try {
          callback(response);
        } catch {
          // A misbehaving client ack must never take the service down.
        }
      } else {
        socket.emit('chat:seen_ack', response);
      }
    };
    if (!conversationId || !rawToken) {
      ack({ ok: false, error: !conversationId ? 'conversationId is required' : 'Missing auth token on socket' });
      return;
    }
    try {
      const res = await fetch(`${APP_ORIGIN}/api/chat/conversations/${encodeURIComponent(conversationId)}/seen`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + rawToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => null)) as { markedCount?: number; error?: string } | null;
      if (res.ok) {
        ack({ ok: true, markedCount: typeof json?.markedCount === 'number' ? json.markedCount : 0 });
      } else {
        ack({ ok: false, error: (json && typeof json.error === 'string' && json.error) || `Seen relay failed (${res.status})` });
      }
    } catch (err) {
      ack({ ok: false, error: err instanceof Error ? err.message : 'Seen relay failed' });
    }
  });

  // ─── Typing indicator ───
  // CANONICAL (`chat:typing`) — keyed either by the DETERMINISTIC roomKey
  // (dm_/group_, preferred) or the legacy conversationId. Broadcast to
  // everyone else in that room; the server ALSO tracks the state so a
  // silence / disconnect clears it automatically (8s auto-expiry below;
  // clients additionally stop on send, covering the send case for the
  // roomKey shape, which the /broadcast path cannot derive server-side).
  socket.on('chat:typing', (data: { roomKey?: string; conversationId?: string; userId?: string; userName?: string; isTyping?: boolean }) => {
    const roomKey = typeof data?.roomKey === 'string' && data.roomKey ? data.roomKey.slice(0, 128) : '';
    const conversationId = roomKey || (typeof data?.conversationId === 'string' ? data.conversationId.slice(0, 128) : '');
    if (!conversationId) return;
    // A socket may only type AS its own authenticated identity (ISSUE-1:
    // normalized to a string, exactly like the presence keys).
    const userId = myEmployeeId;
    const userName = typeof data?.userName === 'string' ? data.userName.slice(0, 120) : '';
    const isTyping = data?.isTyping === true;
    if (isTyping) {
      setTyping(conversationId, userId, userName);
    } else {
      clearTyping(conversationId, userId, { broadcast: false });
    }
    // Broadcast target: the raw deterministic room key when given, else the
    // legacy `room:<conversationId>` joined via room:join.
    const target = roomKey || `room:${conversationId}`;
    const payload = roomKey
      ? { roomKey, userId, userName, isTyping }
      : { conversationId, userId, userName, isTyping };
    socket.to(target).emit('chat:typing', payload);
  });

  // LEGACY relay (older clients) — plain start/stop with employeeId only.
  socket.on('typing:start', (data: { roomId: string }) => {
    socket.to(`room:${data.roomId}`).emit('typing:start', { roomId: data.roomId, employeeId: myEmployeeId });
  });

  socket.on('typing:stop', (data: { roomId: string }) => {
    socket.to(`room:${data.roomId}`).emit('typing:stop', { roomId: data.roomId, employeeId: myEmployeeId });
  });

  // ─── Read receipt ───
  socket.on('message:read', (data: { roomId: string; messageIds: string[] }) => {
    socket.to(`room:${data.roomId}`).emit('message:read', {
      roomId: data.roomId,
      readerId: myEmployeeId,
      messageIds: data.messageIds,
    });
  });

  // ─── Reactions ───
  socket.on('reaction:add', (data: { roomId: string; messageId: string; emoji: string }) => {
    socket.to(`room:${data.roomId}`).emit('reaction:add', {
      roomId: data.roomId,
      messageId: data.messageId,
      emoji: data.emoji,
      userId: myEmployeeId,
    });
  });

  socket.on('reaction:remove', (data: { roomId: string; messageId: string; emoji: string }) => {
    socket.to(`room:${data.roomId}`).emit('reaction:remove', {
      roomId: data.roomId,
      messageId: data.messageId,
      emoji: data.emoji,
      userId: myEmployeeId,
    });
  });

  // ═══ CALL SIGNALING ═══

  // ─── Initiate a call ───
  socket.on('call:initiate', (data: { callId: string; calleeId: string; callType: 'audio' | 'video'; callerName?: string; callerAvatar?: string | null }) => {
    const { callId, calleeId, callType, callerName, callerAvatar } = data;

    if (!isOnline(calleeId)) {
      socket.emit('call:failed', { callId, reason: 'User is offline' });
      return;
    }

    activeCalls.set(callId, { callerId: myEmployeeId, calleeId, status: 'ringing', callType });

    // Notify callee of incoming call
    emitToUser(calleeId, 'call:incoming', {
      callId,
      callerId: myEmployeeId,
      callerName: callerName || 'Unknown',
      callerAvatar: callerAvatar || null,
      callType,
    });

    console.log(`[chat-realtime] Call ${callId}: ${myEmployeeId} → ${calleeId} (${callType})`);
  });

  // ─── Accept a call ───
  socket.on('call:accept', (data: { callId: string }) => {
    const call = activeCalls.get(data.callId);
    if (!call) {
      socket.emit('call:failed', { callId: data.callId, reason: 'Call not found' });
      return;
    }
    call.status = 'connected';
    emitToUser(call.callerId, 'call:accepted', { callId: data.callId });
    console.log(`[chat-realtime] Call ${data.callId}: accepted by ${myEmployeeId}`);
  });

  // ─── Reject a call ───
  socket.on('call:reject', (data: { callId: string }) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    emitToUser(call.callerId, 'call:rejected', { callId: data.callId });
    activeCalls.delete(data.callId);
    console.log(`[chat-realtime] Call ${data.callId}: rejected by ${myEmployeeId}`);
  });

  // ─── End a call ───
  socket.on('call:end', (data: { callId: string }) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    const otherId = call.callerId === myEmployeeId ? call.calleeId : call.callerId;
    emitToUser(otherId, 'call:ended', { callId: data.callId });
    activeCalls.delete(data.callId);
    console.log(`[chat-realtime] Call ${data.callId}: ended by ${myEmployeeId}`);
  });

  // ─── SDP Offer ───
  socket.on('call:offer', (data: { callId: string; sdp: RTCSessionDescriptionInit }) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    emitToUser(call.calleeId, 'call:offer', data);
  });

  // ─── SDP Answer ───
  socket.on('call:answer', (data: { callId: string; sdp: RTCSessionDescriptionInit }) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    emitToUser(call.callerId, 'call:answer', data);
  });

  // ─── ICE Candidate ───
  socket.on('call:ice', (data: { callId: string; candidate: RTCIceCandidateInit }) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    const otherId = call.callerId === myEmployeeId ? call.calleeId : call.callerId;
    emitToUser(otherId, 'call:ice', data);
  });

  // ─── Mute/Unmute notification ───
  socket.on('call:mute', (data: { callId: string; isMuted: boolean; kind: 'audio' | 'video' }) => {
    const call = activeCalls.get(data.callId);
    if (!call) return;
    const otherId = call.callerId === myEmployeeId ? call.calleeId : call.callerId;
    emitToUser(otherId, 'call:mute', data);
  });

  // ─── Disconnect ───
  socket.on('disconnect', () => {
    socketEmployee.delete(socket.id);
    markOffline(myEmployeeId, socket.id);
    // Typing cleanup — sweep EVERY room this socket had joined (both the
    // legacy `room:<conversationId>` shape AND the deterministic dm_/group_
    // keys) so peers never see a stuck "typing…" bubble after a crash /
    // kill / netdrop.
    for (const roomKey of socket.rooms) {
      if (typeof roomKey !== 'string') continue;
      if (roomKey.startsWith('room:')) {
        clearTyping(roomKey.slice('room:'.length), myEmployeeId);
      } else if (roomKey.startsWith('dm_') || roomKey.startsWith('group_')) {
        clearTyping(roomKey, myEmployeeId);
      } else if (roomKey.startsWith('conv_')) {
        // Teams conversation rooms (`conv_<id>` via `chat:join`) — the typing
        // registry may hold the typer under EITHER shape (the raw conv_-
        // prefixed roomKey from the new page OR the bare conversation id from
        // the legacy one), so sweep BOTH.
        clearTyping(roomKey, myEmployeeId);
        clearTyping(roomKey.slice('conv_'.length), myEmployeeId);
      }
    }
    // End any active calls involving this user
    for (const [callId, call] of activeCalls.entries()) {
      if (call.callerId === myEmployeeId || call.calleeId === myEmployeeId) {
        const otherId = call.callerId === myEmployeeId ? call.calleeId : call.callerId;
        emitToUser(otherId, 'call:ended', { callId, reason: 'User disconnected' });
        activeCalls.delete(callId);
      }
    }
    console.log(`[chat-realtime] User disconnected: ${myEmployeeId} (${onlineUsers.size} online)`);
  });
});

httpServer.listen(PORT, () => {
  console.log(`[chat-realtime] Unified real-time service running on port ${PORT}`);
  console.log(`[chat-realtime] Health: http://localhost:${PORT}/health`);
  console.log(`[chat-realtime] Broadcast: POST http://localhost:${PORT}/broadcast`);
});
