'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '@/store/authStore';

interface RealtimeMessage {
  id: string;
  roomId: string;
  senderId: string;
  body: string;
  createdAt: string;
  sender: { id: string; firstName: string; lastName: string; avatar?: string | null; email: string };
  attachments?: string | null;
  isEdited?: boolean;
  isDeleted?: boolean;
}

interface RealtimeNotification {
  roomId: string;
  senderId: string;
  senderName: string;
  /** Payload-safe photo reference (authorized path / external URL) — viewers append their own token. */
  senderAvatar?: string | null;
  senderPhotoVersion?: string | null;
  messagePreview: string;
  unreadCount: number;
}

interface AvatarUpdateEvent {
  employeeId: string;
  photoVersion?: string;
}

interface ChatTypingEvent {
  /** Conversation (chat room) id the typing is happening in (legacy shape). */
  conversationId?: string;
  /** ISSUE-3 — deterministic room key (`dm_<sorted-ids>` / `group_<id>`)
   *  when the event was emitted on the keyed channel.
   *  teams-chat — `conv_<conversationId>` room keys emitted by the
   *  /broadcast service for the new Teams-style chat. */
  roomKey?: string;
  /** Employee.id of the person typing. */
  userId: string;
  /** Display name resolved client-side by the emitter (server relays it). */
  userName?: string;
  isTyping: boolean;
}

/* ─── teams-chat protocol payloads (contract: agent-ctx/teams-chat-contract.md) ─── */

/** Hydrated MessageDTO relayed on the `conv_<id>` room (`chat:message`). */
export interface ChatMessageEvent {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  messageType: 'text' | 'file' | 'image' | 'call_log';
  fileUrl: string | null;
  fileName: string | null;
  replyToMessageId: string | null;
  parentMessage: {
    id: string;
    content: string;
    senderId: string;
    senderName: string;
    messageType: string;
    fileName: string | null;
  } | null;
  status: 'sent' | 'delivered' | 'seen';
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
  /** Echoed back when the POST supplied one (dedupe optimistic sends). */
  clientId?: string;
}

/** Targeted sidebar refresh (`chat:inbox_update`, recipientIds = other members). */
export interface ChatInboxUpdateEvent {
  conversationId: string;
  lastMessage: {
    id: string;
    body: string;
    senderId: string;
    senderName: string;
    senderAvatar?: string | null;
    senderPhotoVersion?: string | null;
    messageType: string;
    fileUrl: string | null;
    fileName: string | null;
    createdAt: string;
  } | null;
  /** Per-recipient unread count keyed by Employee.id. */
  unreadCounts?: Record<string, number>;
}

/** Read receipts (`chat:seen_update`, conv_ room). */
export interface ChatSeenUpdateEvent {
  conversationId: string;
  seenByUserId: string;
  seenAt?: string;
}

/** A new conversation the recipient was added to (`chat:new_conversation`). */
export interface ChatNewConversationEvent {
  conversationId: string;
  name?: string | null;
  createdBy?: string;
  creatorName?: string;
}

/** Issue 1 — priority @-mention alert (`chat:mention`, sent by the messages
 *  API to EXACTLY the mentioned members of the conversation). */
export interface ChatMentionEvent {
  conversationId: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string | null;
  senderPhotoVersion?: string | null;
  messagePreview: string;
  mentioned?: boolean;
}

/** Issue 5 — authoritative answer to "who of THIS conversation's members is
 *  online right now?", emitted by the realtime service right after the page
 *  joins the conversation room (chat:join). Normalized strings. */
export interface PresenceRoomStatusEvent {
  /** Raw socket room (`conv_<id>`). */
  roomKey: string;
  /** Bare conversation id (when the join carried one). */
  conversationId?: string;
  /** Employee ids of the conversation's members that are currently online. */
  online: string[];
}

interface UseChatRealtimeOptions {
  onMessageNew?: (message: RealtimeMessage) => void;
  onNotification?: (notification: RealtimeNotification) => void;
  onUserOnline?: (employeeId: string) => void;
  onUserOffline?: (employeeId: string, lastSeenAt?: string) => void;
  onTypingStart?: (data: { roomId: string; employeeId: string }) => void;
  onTypingStop?: (data: { roomId: string; employeeId: string }) => void;
  // CANONICAL typing event (`chat:typing`) — emitted by the realtime service
  // for both the new protocol AND auto-clears (send / silence / disconnect).
  onChatTyping?: (data: ChatTypingEvent) => void;
  onMessageRead?: (data: { roomId: string; readerId: string; messageIds: string[] }) => void;
  // teams-chat protocol (`chat:*` events emitted by the realtime service for
  // the Teams-style chat). All optional — legacy listeners stay untouched.
  onChatMessage?: (message: ChatMessageEvent) => void;
  onInboxUpdate?: (data: ChatInboxUpdateEvent) => void;
  onSeenUpdate?: (data: ChatSeenUpdateEvent) => void;
  onNewConversation?: (data: ChatNewConversationEvent) => void;
  // Issue 1 — priority @-mention alert (separate channel; recipients of
  // this event were EXPLICITLY tagged by the sender).
  onChatMention?: (data: ChatMentionEvent) => void;
  // Issue 5 — per-conversation presence answer (arrives right after
  // joinConversation) so a freshly opened chat shows the correct Online /
  // Offline badge immediately, not only after the next presence broadcast.
  onPresenceRoomStatus?: (data: PresenceRoomStatusEvent) => void;
  onReactionAdd?: (data: { roomId: string; messageId: string; emoji: string; userId: string }) => void;
  onReactionRemove?: (data: { roomId: string; messageId: string; emoji: string; userId: string }) => void;
  // Profile photo sync — fired when any employee's picture changes so every
  // mounted avatar (list, bubbles, members, notifications) refetches instantly.
  onAvatarUpdate?: (data: AvatarUpdateEvent) => void;
  // Call events
  onCallIncoming?: (data: { callId: string; callerId: string; callerName: string; callerAvatar: string | null; callType: 'audio' | 'video' }) => void;
  onCallAccepted?: (data: { callId: string }) => void;
  onCallRejected?: (data: { callId: string }) => void;
  onCallEnded?: (data: { callId: string; reason?: string }) => void;
  onCallOffer?: (data: { callId: string; sdp: RTCSessionDescriptionInit }) => void;
  onCallAnswer?: (data: { callId: string; sdp: RTCSessionDescriptionInit }) => void;
  onCallIce?: (data: { callId: string; candidate: RTCIceCandidateInit }) => void;
  onCallMute?: (data: { callId: string; isMuted: boolean; kind: 'audio' | 'video' }) => void;
  onCallFailed?: (data: { callId: string; reason: string }) => void;
  // Live voice captions (CC) — lightweight JSON relayed by the speakers' own
  // browsers via POST /api/collaboration/chat/captions → `call:caption`.
  onCallCaption?: (data: { callId: string; senderId: string; senderName: string; text: string; isFinal: boolean; at: number }) => void;
}

/**
 * useChatRealtime — connects to the unified real-time service on port 3003.
 *
 * Automatically:
 *   - Authenticates via tb_token JWT
 *   - Reconnects on disconnect
 *   - Joins rooms when joinRoom() is called
 *   - Listens for message:new, notification:new, presence, typing, and call events
 *
 * Usage:
 *   const { socket, joinRoom, leaveRoom, sendTyping, isConnected } = useChatRealtime({
 *     onMessageNew: (msg) => { ... },
 *     onNotification: (notif) => { ... },
 *   });
 */
export function useChatRealtime(options: UseChatRealtimeOptions = {}) {
  const socketRef = useRef<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const { user } = useAuthStore();
  const optionsRef = useRef(options);
  // react-hooks/refs — options are mirrored to the ref AFTER render (effects),
  // so socket callbacks always observe the latest listeners without ever
  // touching a ref during render.
  useEffect(() => { optionsRef.current = options; });
  // Chat identity (Employee.id). Sent in the socket handshake so the realtime
  // service keys presence / notifications / calls by Employee.id even for
  // tokens issued before the employeeId JWT claim was added.
  const myEmployeeId = user?.employee?.id || undefined;
  const employeeIdRef = useRef<string | undefined>(myEmployeeId);
  useEffect(() => { employeeIdRef.current = myEmployeeId; }, [myEmployeeId]);

  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
    if (!token) return;

    // ─── Determine the socket.io server URL ───
    // Priority:
    //   1. NEXT_PUBLIC_CHAT_REALTIME_URL — explicit config (production deploy
    //      with a hosted realtime service).
    //   2. '/?XTransformPort=3003' — the gateway path (Caddy forwards it to
    //      the realtime service on port 3003). This is how the sandbox
    //      preview AND local dev both reach the service, regardless of the
    //      browser hostname. On a plain Vercel deployment (no side service)
    //      the handshake fails fast and the page keeps working via polling.
    const realtimeUrl = process.env.NEXT_PUBLIC_CHAT_REALTIME_URL;
    const socketUrl: string | null = realtimeUrl || '/?XTransformPort=3003';

    const socket = io(socketUrl, {
      auth: { token, employeeId: employeeIdRef.current },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      // Keep retrying for the life of the tab. A hard cap of 5 meant the
      // socket stayed permanently dead after any brief network blip.
      reconnectionAttempts: Infinity,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setIsConnected(true);
      console.log('[chat-realtime] Connected');
    });

    socket.on('disconnect', () => {
      setIsConnected(false);
      console.log('[chat-realtime] Disconnected');
    });

    socket.on('connect_error', (err) => {
      console.warn('[chat-realtime] Connection error:', err.message);
    });

    // ─── Chat events ───
    socket.on('message:new', (message: RealtimeMessage) => {
      optionsRef.current.onMessageNew?.(message);
    });

    socket.on('notification:new', (notification: RealtimeNotification) => {
      optionsRef.current.onNotification?.(notification);
      // Also show a browser notification if permission granted
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(notification.senderName, {
            body: notification.messagePreview,
            icon: notification.senderAvatar || undefined,
            tag: notification.roomId,
          });
        } catch { /* ignore */ }
      }
    });

    // ─── Presence: receive initial online list on connect ───
    socket.on('online:list', (employeeIds: string[]) => {
      if (Array.isArray(employeeIds)) {
        for (const id of employeeIds) {
          optionsRef.current.onUserOnline?.(id);
        }
      }
    });

    socket.on('user:online', (employeeId: string) => {
      optionsRef.current.onUserOnline?.(employeeId);
    });

    // user:offline now sends { employeeId, lastSeenAt } object
    socket.on('user:offline', (data: string | { employeeId: string; lastSeenAt: string }) => {
      // Handle both old format (string) and new format (object)
      if (typeof data === 'string') {
        optionsRef.current.onUserOffline?.(data);
      } else {
        optionsRef.current.onUserOffline?.(data.employeeId, data.lastSeenAt);
      }
    });

    socket.on('typing:start', (data: { roomId: string; employeeId: string }) => {
      optionsRef.current.onTypingStart?.(data);
    });

    socket.on('typing:stop', (data: { roomId: string; employeeId: string }) => {
      optionsRef.current.onTypingStop?.(data);
    });

    // CANONICAL typing protocol + server-driven auto-clears (send / 8s
    // silence / disconnect all arrive as isTyping:false).
    // teams-chat: the conv_-keyed auto-clears ride ONLY a `roomKey`
    // (`conv_<id>`) — accept events that carry either identifier.
    socket.on('chat:typing', (data: ChatTypingEvent) => {
      if (
        data &&
        typeof data.userId === 'string' &&
        (typeof data.conversationId === 'string' || typeof data.roomKey === 'string')
      ) {
        optionsRef.current.onChatTyping?.(data);
      }
    });

    // ─── teams-chat protocol ───
    socket.on('chat:message', (message: ChatMessageEvent) => {
      if (message && typeof message.id === 'string' && typeof message.conversationId === 'string') {
        optionsRef.current.onChatMessage?.(message);
      }
    });

    socket.on('chat:inbox_update', (data: ChatInboxUpdateEvent) => {
      if (data && typeof data.conversationId === 'string') {
        optionsRef.current.onInboxUpdate?.(data);
      }
    });

    socket.on('chat:seen_update', (data: ChatSeenUpdateEvent) => {
      if (data && typeof data.conversationId === 'string' && typeof data.seenByUserId === 'string') {
        optionsRef.current.onSeenUpdate?.(data);
      }
    });

    socket.on('chat:new_conversation', (data: ChatNewConversationEvent) => {
      if (data && typeof data.conversationId === 'string') {
        optionsRef.current.onNewConversation?.(data);
      }
    });

    // Issue 1 — priority @-mention alert (separate channel; recipients of
    // this event were EXPLICITLY tagged by the sender).
    socket.on('chat:mention', (data: ChatMentionEvent) => {
      if (data && typeof data.conversationId === 'string' && typeof data.senderId === 'string') {
        optionsRef.current.onChatMention?.({ ...data, mentioned: true });
      }
    });

    // Issue 5 — per-conversation online snapshot (answer to chat:join).
    socket.on('presence:room_status', (data: PresenceRoomStatusEvent) => {
      if (data && typeof data.roomKey === 'string' && Array.isArray(data.online)) {
        optionsRef.current.onPresenceRoomStatus?.(data);
      }
    });

    socket.on('message:read', (data: { roomId: string; readerId: string; messageIds: string[] }) => {
      optionsRef.current.onMessageRead?.(data);
    });

    // ─── Reaction events ───
    socket.on('reaction:add', (data: { roomId: string; messageId: string; emoji: string; userId: string }) => {
      optionsRef.current.onReactionAdd?.(data);
    });

    socket.on('reaction:remove', (data: { roomId: string; messageId: string; emoji: string; userId: string }) => {
      optionsRef.current.onReactionRemove?.(data);
    });

    // ─── Profile photo sync ───
    socket.on('avatar:update', (data: AvatarUpdateEvent) => {
      if (data && typeof data.employeeId === 'string') {
        optionsRef.current.onAvatarUpdate?.(data);
      }
    });

    // ─── Call events ───
    socket.on('call:incoming', (data) => {
      optionsRef.current.onCallIncoming?.(data);
    });
    socket.on('call:accepted', (data) => {
      optionsRef.current.onCallAccepted?.(data);
    });
    socket.on('call:rejected', (data) => {
      optionsRef.current.onCallRejected?.(data);
    });
    socket.on('call:ended', (data) => {
      optionsRef.current.onCallEnded?.(data);
    });
    socket.on('call:offer', (data) => {
      optionsRef.current.onCallOffer?.(data);
    });
    socket.on('call:answer', (data) => {
      optionsRef.current.onCallAnswer?.(data);
    });
    socket.on('call:ice', (data) => {
      optionsRef.current.onCallIce?.(data);
    });
    socket.on('call:mute', (data) => {
      optionsRef.current.onCallMute?.(data);
    });
    socket.on('call:failed', (data) => {
      optionsRef.current.onCallFailed?.(data);
    });
    socket.on('call:caption', (data) => {
      optionsRef.current.onCallCaption?.(data);
    });

    // Request browser notification permission
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
    // Reconnect when the chat identity (Employee.id) becomes available — the
    // employee profile can arrive after the user id, and the handshake needs
    // it so the server keys presence/notifications/calls by Employee.id.
  }, [user?.id, myEmployeeId]);

  const joinRoom = useCallback((roomId: string) => {
    socketRef.current?.emit('room:join', roomId);
  }, []);

  const leaveRoom = useCallback((roomId: string) => {
    socketRef.current?.emit('room:leave', roomId);
  }, []);

  const sendTypingStart = useCallback((roomId: string) => {
    socketRef.current?.emit('typing:start', { roomId });
  }, []);

  const sendTypingStop = useCallback((roomId: string) => {
    socketRef.current?.emit('typing:stop', { roomId });
  }, []);

  /** CANONICAL typing emitter (`chat:typing`) — carries the display name so
   *  receivers render “Rahul is typing…” without an extra lookup.
   *  ISSUE-3 — when `roomKey` is provided (deterministic dm_/group_ key),
   *  the event rides the explicit `chat:join_room` channel instead of the
   *  legacy per-conversation `room:<id>` room; BOTH identifiers are sent so
   *  the server registry + message-send auto-clear keep working. */
  const sendChatTyping = useCallback(
    (conversationId: string, userName: string, isTyping: boolean, roomKey?: string) => {
      if (roomKey) {
        socketRef.current?.emit('chat:typing', { roomKey, conversationId, userName, isTyping });
      } else {
        socketRef.current?.emit('chat:typing', { conversationId, userName, isTyping });
      }
    },
    [],
  );

  /** ISSUE-3 — explicitly join the DETERMINISTIC typing room. Called on
   *  conversation open AND on every socket (re)connect so membership in
   *  `dm_<sorted-ids>` / `group_<id>` survives network blips. */
  const joinChatRoom = useCallback((roomKey: string) => {
    if (roomKey) socketRef.current?.emit('chat:join_room', { roomKey });
  }, []);

  /** teams-chat — join the `conv_<id>` broadcast room. Called on conversation
   *  open AND on every socket (re)connect so `chat:message` /
   *  `chat:seen_update` deliveries survive network blips.
   *  Issue 5 — `memberIds` (the conversation's participants) rides along so
   *  the service answers `presence:room_status` — the ONLINE subset —
   *  immediately after joining, giving the freshly opened chat an accurate
   *  green/red status the instant it renders. */
  const joinConversation = useCallback((conversationId: string, memberIds?: string[]) => {
    if (!conversationId) return;
    if (Array.isArray(memberIds) && memberIds.length > 0) {
      socketRef.current?.emit('chat:join', {
        conversationId,
        memberIds: memberIds.map(String).slice(0, 200),
      });
    } else {
      socketRef.current?.emit('chat:join', { conversationId });
    }
  }, []);

  const sendMessageRead = useCallback((roomId: string, messageIds: string[]) => {
    socketRef.current?.emit('message:read', { roomId, messageIds });
  }, []);

  // ─── Reaction helpers ───
  const sendReactionAdd = useCallback((roomId: string, messageId: string, emoji: string) => {
    socketRef.current?.emit('reaction:add', { roomId, messageId, emoji });
  }, []);

  const sendReactionRemove = useCallback((roomId: string, messageId: string, emoji: string) => {
    socketRef.current?.emit('reaction:remove', { roomId, messageId, emoji });
  }, []);

  // ─── Call signaling helpers ───
  const initiateCall = useCallback((callId: string, calleeId: string, callType: 'audio' | 'video', callerName?: string, callerAvatar?: string | null) => {
    socketRef.current?.emit('call:initiate', { callId, calleeId, callType, callerName, callerAvatar });
  }, []);

  const acceptCall = useCallback((callId: string) => {
    socketRef.current?.emit('call:accept', { callId });
  }, []);

  const rejectCall = useCallback((callId: string) => {
    socketRef.current?.emit('call:reject', { callId });
  }, []);

  const endCall = useCallback((callId: string) => {
    socketRef.current?.emit('call:end', { callId });
  }, []);

  const sendCallOffer = useCallback((callId: string, sdp: RTCSessionDescriptionInit) => {
    socketRef.current?.emit('call:offer', { callId, sdp });
  }, []);

  const sendCallAnswer = useCallback((callId: string, sdp: RTCSessionDescriptionInit) => {
    socketRef.current?.emit('call:answer', { callId, sdp });
  }, []);

  const sendCallIce = useCallback((callId: string, candidate: RTCIceCandidateInit) => {
    socketRef.current?.emit('call:ice', { callId, candidate });
  }, []);

  const sendCallMute = useCallback((callId: string, isMuted: boolean, kind: 'audio' | 'video') => {
    socketRef.current?.emit('call:mute', { callId, isMuted, kind });
  }, []);

  return {
    /** Live socket — exposed via a lazy getter so no ref is READ during
     *  render (react-hooks/refs); consumers touch it in handlers/effects. */
    get socket() { return socketRef.current; },
    isConnected,
    joinRoom,
    leaveRoom,
    joinChatRoom,
    joinConversation,
    sendTypingStart,
    sendTypingStop,
    sendChatTyping,
    sendMessageRead,
    sendReactionAdd,
    sendReactionRemove,
    initiateCall,
    acceptCall,
    rejectCall,
    endCall,
    sendCallOffer,
    sendCallAnswer,
    sendCallIce,
    sendCallMute,
  };
}
