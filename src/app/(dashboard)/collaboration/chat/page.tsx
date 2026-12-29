'use client';

/**
 * Teams-style chat (Task 3-c) — full rewrite of the collaboration chat page.
 *
 * Two-pane Microsoft-Teams layout (RECENT CHATS & CHANNELS + ALL EMPLOYEES
 * sidebar, focused conversation pane), driven by the new /api/chat/*
 * REST contract (agent-ctx/teams-chat-contract.md) and the `chat:*`
 * realtime protocol. The MiroTalk call-start flow (useMiroCall /
 * miro.startCall / MiroCallOverlay / registerIncomingCallPush / SW
 * incoming-call bridge) is ported VERBATIM from the legacy page.
 *
 * SCROLL RULE (proven fix — REQUIRED): this page NEVER calls
 * scrollIntoView() — the dashboard chrome scrolls the DOCUMENT, and
 * scrollIntoView yanks the whole app. All auto-scroll / flash-centering
 * math is scoped to the feed container (`scrollTo` + offsetTop); opening a
 * conversation resets the DOCUMENT with `window.scrollTo({ top: 0 })`.
 *
 * LINT RULE: react-hooks/set-state-in-effect is enforced — there is ZERO
 * synchronous setState inside any useEffect body (queueMicrotask /
 * event-callback patterns only).
 */

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  TbArrowBackUp,
  TbAt,
  TbChevronDown,
  TbChevronRight,
  TbChevronUp,
  TbChevronsLeft,
  TbChevronsRight,
  TbHome,
  TbMessageCircle,
  TbMoodSmile,
  TbPaperclip,
  TbPhone,
  TbSearch,
  TbSend,
  TbUserPlus,
  TbVideo,
  TbX,
} from 'react-icons/tb';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { useMiroCall, MiroCallOverlay, type MiroIncomingEvent, type MiroCaption } from '@/components/collaboration/MiroCall';
import { chatAvatarSrc } from '@/components/collaboration/ChatAvatar';
import { registerIncomingCallPush } from '@/lib/push-client';
import { usePresenceStore } from '@/store/presenceStore';
import { useChatRealtime } from '@/lib/chat-realtime-client';
import { getEmployeeDisplayName } from '@/lib/display-name';
import EmployeeAvatar from '@/components/EmployeeAvatar';
import MessageBubble from '@/components/chat/MessageBubble';
import EmojiPicker from '@/components/chat/EmojiPicker';
import NewGroupModal from '@/components/chat/NewGroupModal';
import {
  mergeMessages,
  sortConversations,
  type ConversationDTO,
  type EmployeeDirectoryEntry,
  type MessageDTO,
} from '@/components/chat/types';

/* ─── Lifted helpers (ported verbatim from the legacy page) ─── */

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/** Upload / fire-and-forget headers — no Content-Type (multipart). */
function getTokenOnlyHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Compact sidebar time label: "02:40 PM" today, "Yesterday", else "Feb 12"
function formatListTime(dateStr?: string | null): string {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  }
  if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// Date-separator chip label inside the message stream
function dayLabel(dateStr: string): string {
  const d = new Date(dateStr);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === new Date(now.getTime() - 86400000).toDateString()) return 'Yesterday';
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}

const AVATAR_GRADIENTS = [
  'from-[#6366F1] to-[#40189D]',
  'from-[#8B5CF6] to-[#6366F1]',
  'from-[#3B82F6] to-[#6366F1]',
  'from-[#10B981] to-[#3B82F6]',
  'from-[#F59E0B] to-[#EF4444]',
  'from-[#EC4899] to-[#8B5CF6]',
];

function pickGrad(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 997;
  return AVATAR_GRADIENTS[h % AVATAR_GRADIENTS.length];
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  const ini = parts.map((w) => w[0] || '').join('').toUpperCase();
  return ini || '?';
}

function newClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** "A is typing…" / "A and B are typing…" / "A, B and N more are typing…" */
function typingLabelFor(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more are typing...`;
}

/* ─── Issue 1 — @ mention engine helpers ───
   Detects "@query" immediately before the caret. The @ must START the input
   or follow whitespace — mid-word @'s (emails, code) never trigger. The
   query itself may contain spaces so full names ("Siraj Khan") filter as
   they are typed. */
function detectMentionQuery(value: string, caret: number): { query: string; startPos: number } | null {
  const upto = value.slice(0, caret);
  const m = upto.match(/(^|\s)@([^@\n]{0,40})$/);
  if (!m) return null;
  return { query: m[2], startPos: caret - m[2].length - 1 };
}

/** Issue 1 — resolve the `@<Full Name>` tokens ACTUALLY present in the sent
 *  text into Employee ids for the message payload (deleting a pill mid-
 *  typing removes the mention — as expected). */
function collectMentionIds(text: string, map: Map<string, string>): string[] {
  const ids: string[] = [];
  for (const [name, id] of map.entries()) {
    if (text.includes(`@${name}`) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// Slim custom scrollbar
const SLIM_SCROLLBAR =
  '[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-200 hover:[&::-webkit-scrollbar-thumb]:bg-slate-300';

/** Centered chip for `call_log` timeline rows (MiroTalk calls) — Jobie style. */
function CallLogChip({ message, at }: { message: MessageDTO; at: string }) {
  const video = (message.content || '').toLowerCase().includes('video');
  const detail = (message.content || '').replace(/\s+/g, ' ').trim();
  return (
    <div className="my-2 flex justify-center">
      <div className="flex w-fit max-w-[85%] items-center gap-2.5 rounded-xl border border-[#e9e9e9] bg-white px-3.5 py-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#E8E3F3] text-[#40189D]">
          {video ? <TbVideo className="h-4 w-4" /> : <TbPhone className="h-4 w-4" />}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#2C2C2C]">{video ? 'Video call' : 'Audio call'}</p>
          <p className="truncate text-xs text-[#888888]">
            {detail ? `${detail} · ` : ''}{at}
          </p>
        </div>
      </div>
    </div>
  );
}

export default function ChatPage() {
  const { user } = useAuthStore();
  const router = useRouter();

  /* ─── Identity ─── */
  // Server-derived chat identity — the viewerId returned by the chat APIs is
  // authoritative (resolved from the JWT's employee record); falls back to
  // the auth store so bubble sides stay correct even pre-hydration.
  const [viewerId, setViewerId] = useState('');
  const myEmployeeId = viewerId || user?.employee?.id || user?.id || '';
  const myDisplayName =
    getEmployeeDisplayName({
      fullName: user?.name || null,
      firstName: user?.employee?.firstName ?? null,
      lastName: user?.employee?.lastName ?? null,
      name: user?.name || null,
      email: user?.email || null,
    }) || 'Me';

  /* ─── Inbox / directory state ─── */
  const [conversations, setConversations] = useState<ConversationDTO[]>([]);
  const [employees, setEmployees] = useState<EmployeeDirectoryEntry[]>([]);
  const [inboxLoaded, setInboxLoaded] = useState(false);
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [showAllEmployees, setShowAllEmployees] = useState(true);
  const [showNewGroup, setShowNewGroup] = useState(false);

  /* ─── Conversation state ─── */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [feedLoading, setFeedLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  /* ─── Composer state ─── */
  const [draft, setDraft] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [replyTarget, setReplyTargetState] = useState<MessageDTO | null>(null);

  /* ─── Issue 1 — @ mention autocomplete state ───
     mentionState !== null while the popover is open: `query` is the text
     typed after the @, `startPos` the index OF the @ inside the draft. The
     roster is the SAME employee directory the sidebar renders (already
     loaded on mount). fullName → id map drives mentionedUserIds on send. */
  const [mentionState, setMentionState] = useState<{ query: string; startPos: number } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionIdMapRef = useRef<Map<string, string>>(new Map());

  /* ─── Issue 3 — user-adjustable split layout ───
     Width of the LEFT chats/employees sidebar (px). Draggable 5px splitter
     between the sidebar and the conversation pane; clamped 240–520;
     persisted in localStorage('hrms_chat_sidebar_width') so the layout
     survives reloads; the header chevron collapses/expands it (also
     persisted). */
  const [sidebarWidth, setSidebarWidth] = useState(320);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  /* ─── Feed chrome ─── */
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  // Typing indicator — Map<userId, display name> guarded to the open conversation.
  const [typingUsers, setTypingUsers] = useState<Map<string, string>>(new Map());

  /* ─── Refs — synced from state in effects (react-hooks/refs forbids
         render-phase access; handlers/effects may read freely) ─── */
  const selectedIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<ConversationDTO[]>([]);
  const myIdRef = useRef<string>(myEmployeeId);
  const myDisplayNameRef = useRef<string>(myDisplayName);
  const mySenderRef = useRef<MessageDTO['sender']>(null);
  const replyTargetRef = useRef<MessageDTO | null>(replyTarget);
  const uploadingRef = useRef(false);
  const selectedConvRef = useRef<ConversationDTO | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const atBottomRef = useRef(true);
  const pendingScrollRef = useRef<'auto' | 'smooth' | ''>('auto');
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActiveRef = useRef(false);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingExpiryRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const loadingOlderRef = useRef(false);

  /* ─── MiroTalk SFU calling — ported VERBATIM from the legacy page ─── */
  const refreshFeedQuietRef = useRef<(convId: string) => Promise<void>>(async () => {});
  const miro = useMiroCall({
    displayName: myDisplayName,
    // Server-derived identity — keys the mesh roster self-filter + glare rule.
    myEmployeeId,
    onFinalized: () => {
      // A call reached a terminal state — refresh the timeline call chips.
      const convId = selectedIdRef.current;
      if (convId) void refreshFeedQuietRef.current(convId);
    },
  });

  /* ─── Web Push bridge (Issue 2 — ring even with the tab CLOSED) ──
     Two jobs, both best-effort:
     1. Register this browser for incoming-call pushes (VAPID subscription
        persisted per user) so a CLOSED HRMS window still rings via the OS.
     2. When a push arrives, /sw.js first OFFERS it to open windows — this
        page ACKs and renders the in-app incoming-call modal (same handler
        as the socket event), so an open app never double-rings with an OS
        popup. No ACK within 1.2s → the SW shows the system notification. */
  const miroIncomingRef = useRef(miro.handleSocketIncoming);
  useEffect(() => { miroIncomingRef.current = miro.handleSocketIncoming; }, [miro.handleSocketIncoming]);
  const routerRef = useRef(router);
  useEffect(() => { routerRef.current = router; }, [router]);
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; payload?: MiroIncomingEvent; url?: string } | undefined;
      if (!data) return;
      if (data.type === 'incoming-call' && data.payload?.callId) {
        // ACK first so the SW does NOT show the OS notification on top.
        try {
          if (event.ports && event.ports[0]) event.ports[0].postMessage({ ack: true });
        } catch { /* port closed — SW falls back to the OS popup */ }
        miroIncomingRef.current(data.payload);
        return;
      }
      if (data.type === 'navigate-to-chat' && typeof data.url === 'string' && data.url.startsWith('/')) {
        // Issue 6 — handled by the dedicated listener below (registered after
        // the selectConversation ref sync) — nothing to do here.
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, []);
  useEffect(() => {
    // Grant the push subscription right after the chat page mounts (the
    // browser may show the permission prompt — that is the one-time opt-in).
    const t = setTimeout(() => { void registerIncomingCallPush(); }, 2500);
    return () => clearTimeout(t);
  }, []);

  /* ─── Typing expiry (6s staleness) — ported from the legacy page ─── */
  const disarmTypingExpiry = useCallback((key: string) => {
    const t = typingExpiryRef.current.get(key);
    if (t) { clearTimeout(t); typingExpiryRef.current.delete(key); }
  }, []);
  const armTypingExpiry = useCallback((key: string) => {
    disarmTypingExpiry(key);
    const t = setTimeout(() => {
      typingExpiryRef.current.delete(key);
      setTypingUsers((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }, 6000);
    typingExpiryRef.current.set(key, t);
  }, [disarmTypingExpiry]);

  /* ─── Mark seen (debounced POST — on open + new-message-while-focused) ── */
  const scheduleMarkSeen = useCallback((convId: string) => {
    if (seenTimerRef.current) clearTimeout(seenTimerRef.current);
    seenTimerRef.current = setTimeout(() => {
      seenTimerRef.current = null;
      void fetch(`/api/chat/conversations/${encodeURIComponent(convId)}/seen`, {
        method: 'POST',
        headers: getAuthHeaders(),
      }).catch(() => { /* best-effort — the messages GET also marks seen */ });
    }, 800);
  }, []);

  /* ─── Realtime (extended hook) ─── */
  const realtime = useChatRealtime({
    onUserOnline: (employeeId) => {
      // Mirror into the global presence store (avatars everywhere read it).
      usePresenceStore.getState().setOnline(employeeId);
    },
    onUserOffline: (employeeId) => {
      usePresenceStore.getState().setOffline(employeeId);
    },
    // Issue 5 — the authoritative per-conversation presence answer that
    // arrives right after the page joins the conversation room. Merging it
    // makes a freshly opened chat render the correct green/red badge on the
    // FIRST paint (no wait for the next presence broadcast).
    onPresenceRoomStatus: ({ online }) => {
      for (const rawId of online) {
        const id = String(rawId);
        usePresenceStore.getState().setOnline(id);
      }
    },
    // Issue 1 — PRIORITY notification for @-mentioned members: dedicated
    // `chat:mention` broadcast from the messages API. Longer-lived,
    // blue-accented toast that names the mention explicitly.
    onChatMention: (data) => {
      if (String(data.senderId) === String(myIdRef.current)) return;
      const senderName = data.senderName || 'A colleague';
      toast.custom((t) => (
        <button
          type="button"
          onClick={() => toast.dismiss(t.id)}
          className={`flex w-full max-w-sm items-center gap-3 rounded-xl border-2 border-[#3B82F6] bg-white px-4 py-3 text-left shadow-xl transition-all ${t.visible ? 'opacity-100' : 'opacity-0'}`}
          aria-label={`${senderName} mentioned you`}
        >
          <EmployeeAvatar
            userId={data.senderId}
            name={senderName}
            photo={data.senderAvatar ?? null}
            sizeClass="h-10 w-10"
            dotSizeClass="hidden"
          />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-sm font-bold text-[#1D4ED8]">
              <TbAt className="h-3.5 w-3.5 shrink-0" />
              {senderName} mentioned you
            </span>
            <span className="block truncate text-xs text-[#888888]">{data.messagePreview}</span>
          </span>
        </button>
      ), { duration: 7000, position: 'top-right' });
    },
    onAvatarUpdate: () => { /* EmployeeAvatar resolves photos per render — no cache registry needed here */ },
    // CANONICAL typing protocol — server-driven auto-clears ride
    // isTyping:false; guarded to the OPEN conversation via BOTH shapes
    // (`conv_<id>` roomKey AND legacy conversationId).
    onChatTyping: (data) => {
      if (!data || String(data.userId) === String(myIdRef.current)) return;
      const currentConv = selectedIdRef.current;
      if (!currentConv) return;
      const matches = data.roomKey
        ? data.roomKey === `conv_${currentConv}`
        : typeof data.conversationId === 'string' && data.conversationId === currentConv;
      if (!matches) return;
      const key = String(data.userId);
      if (data.isTyping) {
        const member = conversationsRef.current
          .find((c) => String(c.id) === String(currentConv))
          ?.members.find((m) => String(m.userId) === key);
        const name = (data.userName || '').trim()
          || getEmployeeDisplayName(member?.employee ?? null)
          || 'Someone';
        setTypingUsers((prev) => { const next = new Map(prev); next.set(key, name); return next; });
        armTypingExpiry(key);
      } else {
        disarmTypingExpiry(key);
        setTypingUsers((prev) => { const next = new Map(prev); next.delete(key); return next; });
      }
    },
    // teams-chat protocol — live message stream into the open conversation.
    onChatMessage: (message) => {
      const convId = selectedIdRef.current;
      if (!convId || String(message.conversationId) !== String(convId)) return;
      setMessages((prev) => mergeMessages(prev, [message as MessageDTO]));
      // New message while focused → debounced seen receipt.
      if (String(message.senderId) !== String(myIdRef.current)) scheduleMarkSeen(convId);
    },
    // Sidebar refresh — per-recipient unread counts + last message.
    onInboxUpdate: (data) => {
      setConversations((prev) => sortConversations(prev.map((c) => {
        if (String(c.id) !== String(data.conversationId)) return c;
        const isOpen = String(selectedIdRef.current || '') === String(c.id);
        const mine = data.unreadCounts ? data.unreadCounts[myIdRef.current] : undefined;
        const lm = data.lastMessage;
        return {
          ...c,
          lastMessageAt: lm?.createdAt || c.lastMessageAt,
          unreadCount: isOpen ? 0 : typeof mine === 'number' ? mine : c.unreadCount,
          lastMessage: lm
            ? {
                id: lm.id,
                body: lm.body,
                senderId: lm.senderId,
                createdAt: lm.createdAt,
                messageType: lm.messageType,
                fileUrl: lm.fileUrl ?? null,
                fileName: lm.fileName ?? null,
                isDeleted: false,
              }
            : c.lastMessage,
        };
      })));
    },
    // Read receipts — someone saw MY messages in the open conversation.
    onSeenUpdate: (data) => {
      const convId = selectedIdRef.current;
      if (!convId || String(data.conversationId) !== String(convId)) return;
      if (String(data.seenByUserId) === String(myIdRef.current)) return;
      setMessages((prev) => prev.map((m) =>
        String(m.senderId) === String(myIdRef.current) && m.status !== 'seen' ? { ...m, status: 'seen' } : m,
      ));
    },
    // A group I was added to — quiet inbox refetch appends it.
    onNewConversation: () => {
      void fetchConversationsRef.current(true);
    },
    // ─── MiroTalk call signaling — instant layer over the DB-backed REST APIs ──
    onCallIncoming: (data) => miro.handleSocketIncoming(data as MiroIncomingEvent),
    onCallAccepted: (data) => miro.handleSocketAccepted(data),
    onCallRejected: (data) => miro.handleSocketRejected(data),
    onCallEnded: (data) => miro.handleSocketEnded(data),
    // ─── Live voice captions (CC) — relayed by each speaker's own browser ──
    onCallCaption: (data) => miro.handleCaptionEvent(data as MiroCaption),
  });
  const realtimeRef = useRef(realtime);

  /* ─── Ref sync (effect-phase — never during render) ─── */
  useEffect(() => {
    selectedIdRef.current = selectedId;
    conversationsRef.current = conversations;
    myIdRef.current = myEmployeeId;
    myDisplayNameRef.current = myDisplayName;
    replyTargetRef.current = replyTarget;
    uploadingRef.current = uploading;
    realtimeRef.current = realtime;
  }, [selectedId, conversations, myEmployeeId, myDisplayName, replyTarget, uploading, realtime]);
  useEffect(() => {
    mySenderRef.current = {
      id: myEmployeeId,
      firstName: user?.employee?.firstName ?? '',
      lastName: user?.employee?.lastName ?? '',
      email: user?.email ?? '',
      avatar: user?.employee?.avatar ?? null,
      photoVersion: '',
    };
  }, [myEmployeeId, user]);

  /** Stop OUR OWN typing broadcast (Send button, empty composer). */
  const stopOwnTyping = useCallback(() => {
    if (typingStopTimerRef.current) { clearTimeout(typingStopTimerRef.current); typingStopTimerRef.current = null; }
    const convId = selectedIdRef.current;
    const rt = realtimeRef.current;
    if (typingActiveRef.current && convId && rt?.isConnected) {
      rt.sendChatTyping(convId, myDisplayNameRef.current, false, `conv_${convId}`);
    }
    typingActiveRef.current = false;
  }, []);

  /* ─── Issue 3 — split-layout persistence + drag resize ───
     Restore the saved width/collapsed state shortly after mount (SSR-safe:
     the first paint uses the 320px default, then the persisted choice
     applies — deferred so the effect never calls setState synchronously). */
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const w = Number(localStorage.getItem('hrms_chat_sidebar_width'));
        if (Number.isFinite(w) && w >= 240 && w <= 520) setSidebarWidth(Math.round(w));
        setSidebarCollapsed(localStorage.getItem('hrms_chat_sidebar_collapsed') === '1');
      } catch { /* private mode */ }
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const persistSidebarWidth = useCallback((w: number) => {
    try { localStorage.setItem('hrms_chat_sidebar_width', String(Math.round(w))); } catch { /* private mode */ }
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try { localStorage.setItem('hrms_chat_sidebar_collapsed', next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
  }, []);

  // Pointer-events drag (mouse + touch unified): capture on down, clamp
  // 240–520px while moving, persist on release. Double-click resets to the
  // 320px default.
  const resizeStateRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const clampSidebarWidth = (w: number) => Math.min(520, Math.max(240, Math.round(w)));
  const onResizeStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    resizeStateRef.current = { startX: e.clientX, startWidth: sidebarWidth };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* capture is best-effort */ }
  };
  const onResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current;
    if (!st) return;
    setSidebarWidth(clampSidebarWidth(st.startWidth + (e.clientX - st.startX)));
  };
  const onResizeEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current;
    if (!st) return;
    resizeStateRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* release is best-effort */ }
    const next = clampSidebarWidth(st.startWidth + (e.clientX - st.startX));
    setSidebarWidth(next);
    persistSidebarWidth(next);
  };

  /* ─── Issue 1 — mention selection ───
     Replaces `@query` with `@<Full Name> ` (space-terminated) at the exact
     caret span, records fullName → id for the send payload, restores focus
     + caret after the inserted space, closes the popover. */
  const applyMention = (emp: EmployeeDirectoryEntry) => {
    const fullName = `${emp.firstName} ${emp.lastName}`.trim();
    if (!fullName) return;
    const el = composerRef.current;
    const caret = el ? (el.selectionStart ?? draft.length) : draft.length;
    const st = mentionState;
    const startPos = st ? st.startPos : Math.max(0, caret - 1);
    const before = draft.slice(0, startPos);
    const after = draft.slice(Math.min(caret, draft.length));
    const inserted = `@${fullName} `;
    setDraft(`${before}${inserted}${after}`);
    mentionIdMapRef.current.set(fullName, String(emp.id));
    setMentionState(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const caretPos = (before + inserted).length;
      el.setSelectionRange(caretPos, caretPos);
    });
  };

  /* ─── Data loaders ─── */
  const fetchConversations = useCallback(async (quiet = false) => {
    try {
      const r = await fetch('/api/chat/conversations', { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to load conversations');
      if (d.viewerId) setViewerId(String(d.viewerId));
      setConversations(sortConversations((Array.isArray(d.conversations) ? d.conversations : []) as ConversationDTO[]));
    } catch (e: unknown) {
      if (!quiet) toast.error(e instanceof Error ? e.message : 'Failed to load conversations');
    } finally {
      setInboxLoaded(true);
    }
  }, []);
  const fetchConversationsRef = useRef<(quiet?: boolean) => Promise<void>>(async () => {});
  useEffect(() => { fetchConversationsRef.current = fetchConversations; }, [fetchConversations]);

  const fetchEmployees = useCallback(async () => {
    try {
      const r = await fetch('/api/chat/employees', { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to load directory');
      setEmployees((Array.isArray(d.employees) ? d.employees : []) as EmployeeDirectoryEntry[]);
    } catch {
      toast.error('Failed to load employee directory');
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => { void fetchConversations(); });
  }, [fetchConversations]);
  useEffect(() => {
    queueMicrotask(() => { void fetchEmployees(); });
  }, [fetchEmployees]);

  /**
   * Message feed loader. mode 'replace' = fresh open (newest page, reversed
   * for display); mode 'merge' = polling refresh merged by id/clientId.
   */
  const loadFeed = useCallback(async (convId: string, opts?: { mode?: 'replace' | 'merge'; quiet?: boolean }) => {
    const mode = opts?.mode ?? 'replace';
    if (mode === 'replace') {
      setFeedLoading(true);
      setMessages([]);
    }
    try {
      const r = await fetch(`/api/chat/conversations/${encodeURIComponent(convId)}/messages?limit=50`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to load messages');
      if (selectedIdRef.current !== convId) return; // stale response guard
      if (d.viewerId) setViewerId(String(d.viewerId));
      const rows = (Array.isArray(d.messages) ? d.messages : []) as MessageDTO[];
      setHasMore(Boolean(d.hasMore));
      setNextCursor(typeof d.nextCursor === 'string' && d.nextCursor ? d.nextCursor : null);
      if (mode === 'replace') {
        pendingScrollRef.current = 'auto';
        setMessages(mergeMessages([], rows));
      } else {
        setMessages((prev) => mergeMessages(prev, rows));
      }
    } catch (e: unknown) {
      if (!opts?.quiet && selectedIdRef.current === convId) {
        toast.error(e instanceof Error ? e.message : 'Failed to load messages');
      }
    } finally {
      if (mode === 'replace' && selectedIdRef.current === convId) setFeedLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshFeedQuietRef.current = async (convId: string) => {
      if (selectedIdRef.current === convId) await loadFeed(convId, { mode: 'merge', quiet: true });
    };
  }, [loadFeed]);

  /* ─── Select a conversation ─── */
  const selectConversation = useCallback(async (id: string) => {
    window.scrollTo({ top: 0 }); // Teams focus mode — clear any dashboard scroll (REQUIRED rule)
    selectedIdRef.current = id;
    setSelectedId(id);
    pendingScrollRef.current = 'auto';
    setReplyTargetState(null);
    setShowEmoji(false);
    setMentionState(null);
    setHasMore(false);
    setNextCursor(null);
    // Optimistically clear the unread pill (confirmed by the next inbox sync).
    setConversations((prev) => prev.map((c) => (String(c.id) === String(id) ? { ...c, unreadCount: 0 } : c)));
    // Deep links can target conversations missing from the initial page.
    if (!conversationsRef.current.some((c) => String(c.id) === String(id))) {
      try {
        const r = await fetch(`/api/chat/conversations/${encodeURIComponent(id)}`, { headers: getAuthHeaders() });
        const d = await r.json();
        if (r.ok && d.conversation) {
          setConversations((prev) => sortConversations([
            ...prev.filter((c) => String(c.id) !== String(id)),
            d.conversation as ConversationDTO,
          ]));
        }
      } catch { /* invalid target — the feed load below surfaces real errors */ }
    }
    void loadFeed(id);
    scheduleMarkSeen(id);
  }, [loadFeed, scheduleMarkSeen]);
  const selectConversationRef = useRef<(id: string) => Promise<void>>(async () => {});
  useEffect(() => { selectConversationRef.current = selectConversation; }, [selectConversation]);

  /* ─── Issue 6 — chat-message notification click bridge ───
     /sw.js focuses this tab and posts 'navigate-to-chat' with the deep
     link. Parse the conversation id and select it directly (works even
     when another chat is already open — no reload needed). Registered
     AFTER the ref sync above so the event handler reads fresh state. */
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onNavigateToChat = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | undefined;
      if (!data || data.type !== 'navigate-to-chat' || typeof data.url !== 'string' || !data.url.startsWith('/')) return;
      try {
        const target = new URL(data.url, window.location.origin);
        const convId =
          target.searchParams.get('conversation') ||
          target.searchParams.get('conversationId') ||
          target.searchParams.get('room');
        if (convId) {
          window.history.replaceState({}, '', `/collaboration/chat?conversation=${encodeURIComponent(convId)}`);
          void selectConversationRef.current(convId);
        } else {
          routerRef.current.push(data.url);
        }
      } catch { /* deep-link navigation is best-effort */ }
    };
    navigator.serviceWorker.addEventListener('message', onNavigateToChat);
    return () => navigator.serviceWorker.removeEventListener('message', onNavigateToChat);
  }, []);

  const goBackToList = () => {
    selectedIdRef.current = null;
    setSelectedId(null);
    setReplyTargetState(null);
    setShowEmoji(false);
    setMentionState(null);
    setMessages([]);
  };

  /* ─── Join the conv_<id> room on open + every (re)connect ───
     Issue 5 — the conversation's member ids ride along so the service
     answers presence:room_status (who is online NOW) immediately. */
  const { joinConversation: joinConversationSocket, isConnected: socketConnected } = realtime;
  useEffect(() => {
    const convId = selectedId;
    if (convId && socketConnected) {
      const conv = conversationsRef.current.find((c) => String(c.id) === String(convId));
      const memberIds = (conv?.members || [])
        .map((m) => String(m.userId))
        .filter(Boolean);
      joinConversationSocket(convId, memberIds);
      // A fresh conversation must not inherit the previous one's indicator
      // (deferred microtask — never a synchronous setState in the effect).
      queueMicrotask(() => {
        typingExpiryRef.current.forEach((t) => clearTimeout(t));
        typingExpiryRef.current.clear();
        setTypingUsers(new Map());
      });
    }
  }, [selectedId, socketConnected, joinConversationSocket]);

  /* ─── Optimistic send (clientId dedupe, failed state + retry) ─── */
  const sendMessage = useCallback(async (input: {
    content: string;
    messageType?: 'text' | 'file' | 'image';
    fileUrl?: string;
    fileName?: string;
    replyToMessageId?: string | null;
    parentMessage?: MessageDTO['parentMessage'];
  }) => {
    const convId = selectedIdRef.current;
    const content = (input.content || '').trim();
    if (!convId || (!content && !input.fileUrl)) return;
    stopOwnTyping(); // sender's typing status clears IMMEDIATELY on send
    const clientId = newClientId();
    const temp: MessageDTO = {
      id: clientId,
      conversationId: convId,
      senderId: myIdRef.current,
      content,
      messageType: input.messageType || 'text',
      fileUrl: input.fileUrl || null,
      fileName: input.fileName || null,
      replyToMessageId: input.replyToMessageId || null,
      parentMessage: input.parentMessage ?? null,
      status: 'sent',
      isDeleted: false,
      createdAt: new Date().toISOString(),
      sender: mySenderRef.current,
      clientId,
      pending: true,
    };
    setMessages((prev) => mergeMessages(prev, [temp]));
    pendingScrollRef.current = 'auto';
    // Issue 1 — resolve the @-mention tokens that survived into the final
    // text BEFORE the POST (the optimistic temp carries them too).
    const mentionedUserIds = collectMentionIds(content, mentionIdMapRef.current);
    try {
      const r = await fetch(`/api/chat/conversations/${encodeURIComponent(convId)}/messages`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          content,
          messageType: input.messageType || 'text',
          ...(input.fileUrl ? { fileUrl: input.fileUrl } : {}),
          ...(input.fileName ? { fileName: input.fileName } : {}),
          ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
          ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
          clientId,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to send');
      mentionIdMapRef.current.clear();
      setMentionState(null);
      const saved = d.message as MessageDTO | undefined;
      if (saved) {
        setMessages((prev) => mergeMessages(prev, [saved])); // dedupe vs socket echo via clientId
      } else {
        setMessages((prev) => prev.map((m) => (m.clientId === clientId ? { ...m, pending: false } : m)));
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to send message');
      setMessages((prev) => prev.map((m) => (m.clientId === clientId ? { ...m, pending: false, failed: true } : m)));
    }
  }, [stopOwnTyping]);

  const retryMessage = useCallback((failed: MessageDTO) => {
    setMessages((prev) => prev.filter((m) => m.id !== failed.id));
    void sendMessage({
      content: failed.content,
      messageType: failed.messageType === 'call_log' ? 'text' : failed.messageType,
      fileUrl: failed.fileUrl || undefined,
      fileName: failed.fileName || undefined,
      replyToMessageId: failed.replyToMessageId,
      parentMessage: failed.parentMessage,
    });
  }, [sendMessage]);

  /* ─── Text send (Enter) ─── */
  const handleSendText = () => {
    const text = draft.trim();
    if (!text || uploadingRef.current) return;
    const parent = replyTargetRef.current;
    setDraft('');
    setReplyTargetState(null);
    void sendMessage({
      content: text,
      messageType: 'text',
      replyToMessageId: parent?.id || null,
      parentMessage: parent
        ? {
            id: parent.id,
            content: parent.content,
            senderId: parent.senderId,
            senderName: getEmployeeDisplayName(parent.sender) || 'Message',
            messageType: parent.messageType,
            fileName: parent.fileName,
          }
        : null,
    });
  };

  /* ─── Upload → auto-send (allowed: pdf, png, jpg/jpeg, docx, zip ≤ 15 MB) ── */
  const handleFileChosen = async (file: File) => {
    const convId = selectedIdRef.current;
    if (!convId) return;
    if (file.size > 15 * 1024 * 1024) {
      toast.error('“' + file.name + '” exceeds the 15 MB upload limit');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setUploading(true);
    setUploadName(file.name);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const r = await fetch('/api/chat/upload', { method: 'POST', headers: getTokenOnlyHeaders(), body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Upload failed');
      await sendMessage({
        content: '',
        messageType: d.messageType === 'image' ? 'image' : 'file',
        fileUrl: d.fileUrl,
        fileName: d.fileName,
      });
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(false);
      setUploadName('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  /* ─── Draft change → typing broadcast (2s debounced stop) + Issue 1
         @ mention detection at the caret. A bare "@" (start of input /
         after space) opens the popover; every typed character refines the
         filter. The roster is already in memory (sidebar directory). */
  const handleDraftChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setDraft(value);
    const convId = selectedIdRef.current;
    const det = detectMentionQuery(value, e.target.selectionStart ?? value.length);
    if (det) {
      setMentionState(det);
      setMentionIndex(0);
    } else if (mentionState) {
      setMentionState(null);
    }
    if (!convId) return;
    const rt = realtimeRef.current;
    if (!value.trim() || !rt?.isConnected) return;
    if (!typingActiveRef.current) {
      typingActiveRef.current = true;
      rt.sendChatTyping(convId, myDisplayNameRef.current, true, `conv_${convId}`);
    }
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => {
      typingStopTimerRef.current = null;
      typingActiveRef.current = false;
      if (selectedIdRef.current === convId) {
        rt.sendChatTyping(convId, myDisplayNameRef.current, false, `conv_${convId}`);
      }
    }, 2000);
  };

  /* ─── Emoji insertion at the caret ─── */
  const insertEmojiAtCursor = (emoji: string) => {
    const el = composerRef.current;
    setShowEmoji(false);
    if (!el) {
      setDraft((prev) => prev + emoji);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + emoji + draft.slice(end);
    setDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + emoji.length;
      el.setSelectionRange(caret, caret);
    });
  };

  /* ─── Load older history (cursor pagination, viewport-anchored) ─── */
  const loadOlder = useCallback(async () => {
    const convId = selectedIdRef.current;
    if (!convId || !nextCursor || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    const feed = scrollContainerRef.current;
    const prevHeight = feed?.scrollHeight || 0;
    const prevTop = feed?.scrollTop || 0;
    try {
      const r = await fetch(
        `/api/chat/conversations/${encodeURIComponent(convId)}/messages?limit=50&cursor=${encodeURIComponent(nextCursor)}`,
        { headers: getAuthHeaders() },
      );
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to load history');
      if (selectedIdRef.current !== convId) return;
      const older = (Array.isArray(d.messages) ? d.messages : []) as MessageDTO[];
      if (d.viewerId) setViewerId(String(d.viewerId));
      setMessages((prev) => mergeMessages(older, prev));
      setHasMore(Boolean(d.hasMore));
      setNextCursor(typeof d.nextCursor === 'string' && d.nextCursor ? d.nextCursor : null);
      // Container-relative anchor restore (NEVER scrollIntoView).
      requestAnimationFrame(() => {
        const el = scrollContainerRef.current;
        if (!el) return;
        el.scrollTo({ top: el.scrollHeight - prevHeight + prevTop });
      });
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load history');
    } finally {
      loadingOlderRef.current = false;
      if (selectedIdRef.current === convId) setLoadingOlder(false);
    }
  }, [nextCursor]);

  /* ─── SCROLL RULE: container-scoped auto-scroll on messages change ─── */
  useEffect(() => {
    const feed = scrollContainerRef.current;
    if (!feed) return;
    const mode = pendingScrollRef.current;
    pendingScrollRef.current = '';
    if (mode === 'auto') {
      feed.scrollTo({ top: feed.scrollHeight });
    } else if (atBottomRef.current) {
      feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
    }
  }, [messages]);

  const handleFeedScroll = () => {
    const feed = scrollContainerRef.current;
    if (!feed) return;
    atBottomRef.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  };

  /* flashHighlight — container-relative centering via offsetTop math + feed.scrollTo */
  const flashHighlight = useCallback((messageId: string) => {
    const feed = scrollContainerRef.current;
    if (!feed) return;
    const el = feed.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
    if (!el) {
      toast('That message is not loaded yet');
      return;
    }
    const top = el.offsetTop - feed.clientHeight / 2 + el.clientHeight / 2;
    feed.scrollTo({ top, behavior: 'smooth' });
    setHighlightId(messageId);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setHighlightId(null), 1800);
  }, []);

  /* Escape closes the emoji popover + lightbox */
  useEffect(() => {
    if (!lightbox && !showEmoji) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (lightbox) setLightbox(null);
      if (showEmoji) setShowEmoji(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox, showEmoji]);

  /* Textarea auto-expand (rows 1 → 5) */
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft]);

  /* Polling fallback when the socket is down (production has no sockets):
     selected feed every 4s (merged by id), inbox ≈ every 15s. ONE interval
     effect; fetchers via refs; no synchronous setState in the effect body. */
  useEffect(() => {
    if (realtime.isConnected) return;
    let lastInbox = 0;
    const interval = setInterval(() => {
      const convId = selectedIdRef.current;
      if (convId) void loadFeed(convId, { mode: 'merge', quiet: true });
      const now = Date.now();
      if (now - lastInbox >= 15000) {
        lastInbox = now;
        void fetchConversationsRef.current(true);
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [realtime.isConnected, loadFeed]);

  /* Deep link: /collaboration/chat?conversation=<id> (spec ?conversationId=,
     legacy ?room=, or ?userId=<senderId> from the Windows desktop push —
     opens the DM with that sender when it exists in the inbox). Auto-
     selects after the first inbox load; URL cleaned via replaceState. */
  useEffect(() => {
    if (!inboxLoaded || selectedIdRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const userIdParam = params.get('userId');
    const target =
      params.get('conversation') ||
      params.get('conversationId') ||
      params.get('room') ||
      (userIdParam
        ? conversationsRef.current.find(
            (c) =>
              c.type === 'direct' &&
              c.members.some((m) => String(m.userId) === String(userIdParam)),
          )?.id || null
        : null);
    if (!target) return;
    window.history.replaceState({}, '', window.location.pathname);
    queueMicrotask(() => { void selectConversationRef.current(target); });
  }, [inboxLoaded]);

  /* ─── Derived sidebar data ─── */
  const selectedConv = conversations.find((c) => String(c.id) === String(selectedId)) || null;
  useEffect(() => { selectedConvRef.current = selectedConv; }, [selectedConv]);
  const presenceOnline = usePresenceStore((s) => s.online);
  const peerMember = selectedConv?.type === 'direct'
    ? selectedConv.members.find((m) => String(m.userId) !== String(myEmployeeId)) || null
    : null;
  const peerOnline = peerMember ? Boolean(presenceOnline[peerMember.userId]) : false;

  const conversationTitle = useCallback((c: ConversationDTO): string => {
    if (c.type === 'group') return c.name || 'Group';
    const other = c.members.find((m) => String(m.userId) !== String(myEmployeeId));
    return other?.employee ? getEmployeeDisplayName(other.employee) : 'Conversation';
  }, [myEmployeeId]);

  const previewText = useCallback((c: ConversationDTO): string => {
    const lm = c.lastMessage;
    if (!lm) return 'No messages yet';
    if (lm.isDeleted) return 'Message deleted';
    const body = (lm.body || '').trim();
    if (lm.fileName) return `📎 ${lm.fileName}`;
    if (lm.messageType === 'image') return 'Photo';
    if (c.type === 'group') {
      const sender = c.members.find((m) => String(m.userId) === String(lm.senderId));
      const first = sender?.employee ? getEmployeeDisplayName(sender.employee).split(' ')[0] : '';
      return first ? `${first}: ${body}` : body || 'New message';
    }
    return body || 'New message';
  }, []);

  const q = sidebarQuery.trim().toLowerCase();
  const visibleConversations = conversations.filter((c) => {
    if (!q) return true;
    if (conversationTitle(c).toLowerCase().includes(q)) return true;
    return c.members.some((m) => {
      if (!m.employee) return false;
      const full = getEmployeeDisplayName(m.employee).toLowerCase();
      return full.includes(q) || (m.employee.email || '').toLowerCase().includes(q);
    });
  });
  const visibleEmployees = employees.filter((e) => {
    if (String(e.id) === String(myEmployeeId)) return false;
    if (!q) return true;
    const full = getEmployeeDisplayName(e).toLowerCase();
    return full.includes(q) || (e.email || '').toLowerCase().includes(q);
  });

  /* ─── Issue 1 — mention popover candidates ───
     Everyone EXCEPT me, filtered by the live @query (name OR email match),
     capped at 8 rows so the popover never outgrows the composer. */
  const mentionCandidates: EmployeeDirectoryEntry[] = (() => {
    if (!mentionState) return [];
    const mq = mentionState.query.toLowerCase().trim();
    return employees
      .filter((emp) => String(emp.id) !== String(myEmployeeId))
      .filter((emp) => {
        if (!mq) return true;
        const full = getEmployeeDisplayName(emp).toLowerCase();
        return full.includes(mq) || (emp.email || '').toLowerCase().includes(mq);
      })
      .slice(0, 8);
  })();

  /* Issue 1 — the OPEN conversation's member full names; MessageBubble
     highlights `@<name>` tokens against this roster (both own and
     received bubbles, reload-safe). */
  const mentionNames: string[] = selectedConv
    ? Array.from(new Set(
        selectedConv.members
          .map((m) => (m.employee ? getEmployeeDisplayName(m.employee).trim() : ''))
          .filter(Boolean),
      ))
    : [];

  /* Start a 1-on-1 with a colleague (creates the direct room on first click). */
  const openDirect = async (targetUserId: string) => {
    try {
      const r = await fetch('/api/chat/conversations/direct', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ targetUserId }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed to open chat');
      setConversations((prev) => sortConversations([
        ...prev.filter((c) => String(c.id) !== String(d.conversation.id)),
        d.conversation as ConversationDTO,
      ]));
      await selectConversation(d.conversation.id);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to open chat');
    }
  };

  /* ─── MiroTalk call starters (ported from the legacy page header) ─── */
  const startAudioCall = () => {
    const conv = selectedConvRef.current;
    if (!conv) return;
    const peer = conv.type === 'direct'
      ? conv.members.find((m) => String(m.userId) !== String(myEmployeeId)) || null
      : null;
    miro.startCall({
      roomId: conv.id,
      callType: 'audio',
      peerName: peer?.employee
        ? getEmployeeDisplayName(peer.employee)
        : (conv.name || 'Group call'),
      peerAvatar: chatAvatarSrc(peer?.employee?.avatar ?? null, peer?.employee?.id || peer?.userId || null),
      peerId: peer?.userId,
    });
  };
  const startVideoCall = () => {
    const conv = selectedConvRef.current;
    if (!conv) return;
    const peer = conv.type === 'direct'
      ? conv.members.find((m) => String(m.userId) !== String(myEmployeeId)) || null
      : null;
    miro.startCall({
      roomId: conv.id,
      callType: 'video',
      peerName: peer?.employee
        ? getEmployeeDisplayName(peer.employee)
        : (conv.name || 'Group call'),
      peerAvatar: chatAvatarSrc(peer?.employee?.avatar ?? null, peer?.employee?.id || peer?.userId || null),
      peerId: peer?.userId,
    });
  };

  /* ─── Feed rows (grouping within 5 min + Jobie chat-date dividers) ───
     Jobie look: consecutive same-sender messages render as stacked bubbles
     with ONE time label under the last bubble of the run (MessageBubble
     `showMeta`), and day changes render as the template's `chat-date`. */
  const isGroupConv = selectedConv?.type === 'group';
  const feedRows: ReactNode[] = [];
  let prevRow: MessageDTO | null = null;
  for (let idx = 0; idx < messages.length; idx++) {
    const m = messages[idx];
    const next = messages[idx + 1] || null;
    const at = new Date(m.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    const prev = prevRow;
    const dayChanged = !prev || new Date(m.createdAt).toDateString() !== new Date(prev.createdAt).toDateString();
    if (dayChanged) {
      feedRows.push(
        <span key={`day-${m.id}`} className="chat-date">{dayLabel(m.createdAt)}</span>,
      );
    }
    prevRow = m;
    if (m.isDeleted) continue;
    if (m.messageType === 'call_log') {
      feedRows.push(<CallLogChip key={m.id} message={m} at={at} />);
      continue;
    }
    const isOwn = String(m.senderId) === String(myEmployeeId);
    const grouped = Boolean(
      prev &&
      !dayChanged &&
      String(prev.senderId) === String(m.senderId) &&
      prev.messageType !== 'call_log' &&
      !prev.isDeleted &&
      new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60 * 1000,
    );
    // Jobie message-time — only the LAST message of a run shows the time row
    // (pending/failed rows always show their meta inside MessageBubble).
    const runBreaks =
      !next ||
      next.isDeleted ||
      next.messageType === 'call_log' ||
      String(next.senderId) !== String(m.senderId) ||
      new Date(next.createdAt).toDateString() !== new Date(m.createdAt).toDateString() ||
      new Date(next.createdAt).getTime() - new Date(m.createdAt).getTime() >= 5 * 60 * 1000;
    const resolveSenderName = (senderId: string): string => {
      const member = selectedConv?.members.find((mm) => String(mm.userId) === String(senderId));
      return (member?.employee ? getEmployeeDisplayName(member.employee) : '') || 'Unknown';
    };
    const senderName = getEmployeeDisplayName(m.sender) || resolveSenderName(m.senderId);
    feedRows.push(
      <MessageBubble
        key={m.id}
        message={m}
        isOwn={isOwn}
        isGroup={Boolean(isGroupConv)}
        grouped={grouped}
        senderName={senderName}
        highlight={highlightId === m.id}
        mentionNames={mentionNames}
        showMeta={runBreaks}
        onQuoteClick={(mid) => flashHighlight(mid)}
        onImageOpen={(src, alt) => setLightbox({ src, alt })}
        onRetry={(failed) => void retryMessage(failed)}
        onReply={() => setReplyTargetState(m)}
      />,
    );
  }

  const typingNames = Array.from(typingUsers.values());

  return (
    <div className="jobie-chat space-y-4">
      {/* Jobie template design tokens — Poppins + exact palette
          (https://jobie.dexignzone.com/xhtml/chat.html) */}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700;800&display=swap');
        .jobie-chat { font-family: 'Poppins', 'Segoe UI', system-ui, sans-serif; }
        /* Jobie chat-date — day divider inside the message stream */
        .jobie-chat .chat-date {
          color: #888888;
          text-align: center;
          font-size: 12px;
          font-weight: 500;
          margin: 12px auto;
          display: block;
          position: relative;
        }
        /* Jobie chatbox-content — the message stream hides its scrollbar */
        .jobie-chat .jobie-feed {
          scrollbar-width: none;
          -ms-overflow-style: none;
        }
        .jobie-chat .jobie-feed::-webkit-scrollbar { display: none; }
      `}</style>
      {/* Breadcrumb — Teams focus mode hides it while a conversation is open */}
      {selectedId ? (
        <div className="h-1" />
      ) : (
        <div>
          <h2 className="mb-1 text-2xl font-bold text-[#2C2C2C]">Chat</h2>
          <nav aria-label="breadcrumb" className="flex items-center gap-1.5 text-sm text-[#888888]">
            <button
              type="button"
              onClick={() => router.push('/')}
              className="flex items-center gap-1 transition-colors hover:text-[#40189D]"
              aria-label="Home"
            >
              <TbHome className="h-4 w-4" />
            </button>
            <TbChevronRight className="h-3.5 w-3.5 text-[#888888]/60" />
            <span>Collaboration</span>
            <TbChevronRight className="h-3.5 w-3.5 text-[#888888]/60" />
            <span className="font-medium text-[#2C2C2C]">Chat</span>
          </nav>
        </div>
      )}

      {/* ─── Two-pane shell — MUST keep `flex` (scroll-fix) ───
          Issue 3 — the left pane's width is USER-ADJUSTABLE: the wrapper
          publishes --chat-sidebar-w (default 320px, drag-clamped 240–520px,
          persisted in localStorage) and the aside consumes it on md+. */}
      <div
        className={
          'flex overflow-hidden rounded-xl border border-[#e9e9e9] bg-white shadow-sm ' +
          (selectedId ? 'h-[calc(100vh-120px)]' : 'h-[calc(100vh-190px)]') +
          ' min-h-[560px]'
        }
        style={{ '--chat-sidebar-w': `${sidebarWidth}px` } as CSSProperties}
      >
        {/* ═══ LEFT: sidebar — Jobie chat-left-area ═══ */}
        <aside
          className={`${selectedId ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col border-r border-[#e9e9e9] bg-white md:w-[var(--chat-sidebar-w,320px)] ${sidebarCollapsed ? 'md:hidden' : ''}`}
          aria-label="Chat list"
        >
          {/* Jobie profile header — my avatar + name + New-Group light button */}
          <div className="flex items-center justify-between gap-2 border-b border-[#e9e9e9] p-3">
            <div className="flex min-w-0 items-center">
              <EmployeeAvatar
                userId={myEmployeeId || 'me'}
                name={myDisplayName}
                photo={user?.employee?.avatar ?? null}
                sizeClass="h-10 w-10"
                dotSizeClass="h-3 w-3"
              />
              <div className="ml-2 min-w-0">
                <p className="truncate text-sm font-semibold leading-tight text-[#2C2C2C]">{myDisplayName}</p>
                <small className="flex items-center gap-1.5 text-xs text-[#888888]">
                  <span className="h-2 w-2 rounded-full bg-[#22C55E]" aria-hidden="true" />
                  Active now
                </small>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowNewGroup(true)}
              title="New group"
              aria-label="New Group"
              className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-lg bg-[#E8E3F3] text-[#40189D] transition-colors hover:bg-[#DDD5EE]"
            >
              <TbUserPlus className="h-5 w-5" />
            </button>
          </div>

          {/* Jobie search — borderless light-gray input, icon pinned right */}
          <div className="border-b border-[#e9e9e9] p-3">
            <div className="relative">
              <input
                type="text"
                value={sidebarQuery}
                onChange={(e) => setSidebarQuery(e.target.value)}
                placeholder="Search chats and people..."
                aria-label="Search chats and people"
                className="w-full rounded-lg border-0 bg-[#E2E3E5]/70 py-2.5 pl-4 pr-10 text-sm text-[#2C2C2C] placeholder:text-[#888888] focus:outline-none focus:ring-2 focus:ring-[#40189D]/20"
              />
              <TbSearch className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#888888]" />
            </div>
          </div>

          <div className={`min-h-0 flex-1 overflow-y-auto ${SLIM_SCROLLBAR}`}>
            {/* RECENT CHATS & CHANNELS */}
            <div className="px-3 pb-1 pt-3 text-[11px] font-bold uppercase tracking-wider text-[#888888]">
              Recent chats &amp; channels
            </div>
            {!inboxLoaded ? (
              <div className="space-y-2 px-2 py-2" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex items-center gap-3 rounded-lg bg-[#E2E3E5]/50 p-2">
                    <span className="h-10 w-10 animate-pulse rounded-full bg-[#E2E3E5]" />
                    <span className="flex-1 space-y-1.5">
                      <span className="block h-3 w-1/2 animate-pulse rounded bg-[#E2E3E5]" />
                      <span className="block h-2.5 w-3/4 animate-pulse rounded bg-[#E2E3E5]" />
                    </span>
                  </div>
                ))}
              </div>
            ) : visibleConversations.length === 0 ? (
              <p className="px-4 py-4 text-xs text-[#888888]">
                {conversations.length === 0
                  ? 'No chats yet — tap a colleague below to start one.'
                  : 'No chats match your search.'}
              </p>
            ) : (
              visibleConversations.map((c) => {
                const isSelected = String(c.id) === String(selectedId);
                const title = conversationTitle(c);
                const other = c.type === 'direct'
                  ? c.members.find((m) => String(m.userId) !== String(myEmployeeId)) || null
                  : null;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => void selectConversation(c.id)}
                    aria-current={isSelected ? 'true' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-lg p-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-[#E8E3F3]'
                        : 'bg-[#E2E3E5]/50 hover:bg-[#E2E3E5]/80'
                    } mb-1 mx-0`}
                  >
                    {c.type === 'direct' ? (
                      <EmployeeAvatar
                        userId={other?.userId || c.id}
                        name={title}
                        photo={other?.employee?.avatar ?? null}
                        sizeClass="h-10 w-10"
                        dotSizeClass="h-3 w-3"
                      />
                    ) : (
                      <span
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${pickGrad(c.id)} text-xs font-bold text-white ring-1 ring-black/5`}
                        aria-hidden="true"
                      >
                        {initialsOf(title)}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-[#2C2C2C]">{title}</span>
                        <span className="shrink-0 text-[10px] uppercase text-[#888888]">{formatListTime(c.lastMessageAt)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] text-[#888888]">{previewText(c)}</span>
                        {c.unreadCount > 0 && (
                          <span className="min-w-5 shrink-0 rounded-full bg-[#40189D] px-1.5 text-center text-xs font-semibold leading-5 text-white">
                            {c.unreadCount > 99 ? '99+' : c.unreadCount}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                );
              })
            )}

            {/* ALL EMPLOYEES (collapsible) */}
            <button
              type="button"
              onClick={() => setShowAllEmployees((v) => !v)}
              aria-expanded={showAllEmployees}
              className="mt-2 flex w-full items-center justify-between border-t border-[#e9e9e9] px-3 pb-1 pt-3 text-left"
            >
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#888888]">All employees</span>
              {showAllEmployees ? (
                <TbChevronUp className="h-3.5 w-3.5 text-[#888888]" />
              ) : (
                <TbChevronDown className="h-3.5 w-3.5 text-[#888888]" />
              )}
            </button>
            {showAllEmployees && (
              <div className="pb-3">
                {visibleEmployees.length === 0 ? (
                  <p className="px-4 py-3 text-xs text-[#888888]">
                    {employees.length === 0 ? 'Directory unavailable.' : 'No colleagues match your search.'}
                  </p>
                ) : (
                  visibleEmployees.map((emp) => {
                    const name = getEmployeeDisplayName(emp) || emp.email;
                    return (
                      <button
                        key={emp.id}
                        type="button"
                        onClick={() => void openDirect(emp.id)}
                        title={`Chat with ${name}`}
                        className="mb-1 flex w-full items-center gap-2.5 rounded-lg bg-[#E2E3E5]/50 p-2 text-left transition-colors hover:bg-[#E2E3E5]/80"
                      >
                        <EmployeeAvatar
                          userId={emp.id}
                          name={name}
                          photo={emp.avatar}
                          sizeClass="h-9 w-9"
                          dotSizeClass="h-2.5 w-2.5"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-[#2C2C2C]">{name}</span>
                          <span className="block truncate text-xs text-[#888888]">{emp.jobTitle || emp.email}</span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </aside>

        {/* Issue 3 — draggable 5px splitter between the chats/employees pane
            and the conversation pane (desktop only). Pointer events cover
            mouse AND touch; drag clamps 240–520px; double-click resets. */}
        {!sidebarCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Drag to resize the chats panel"
            title="Drag to resize · double-click to reset"
            className="hidden w-[5px] shrink-0 cursor-col-resize touch-none bg-transparent transition-colors hover:bg-[#40189D]/40 md:block"
            onPointerDown={onResizeStart}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeEnd}
            onPointerCancel={onResizeEnd}
            onDoubleClick={() => { setSidebarWidth(320); persistSidebarWidth(320); }}
          />
        )}

        {/* ═══ RIGHT: conversation pane ═══ */}
        <section
          className={`${selectedId ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col bg-white`}
          aria-label="Conversation"
        >
          {!selectedConv ? (
            /* Empty state */
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <span className="flex h-16 w-16 items-center justify-center rounded-xl bg-[#E8E3F3] text-[#40189D]">
                <TbMessageCircle className="h-8 w-8" />
              </span>
              <p className="text-lg font-semibold text-[#2C2C2C]">Your conversations</p>
              <p className="max-w-sm text-sm text-[#888888]">
                Select a chat on the left, or tap a colleague under “All employees” to start a new conversation.
              </p>
            </div>
          ) : (
            <>
              {/* Header — Jobie chat header: avatar, name, live status dot */}
              <header className="flex h-16 shrink-0 items-center gap-3 border-b border-[#e9e9e9] px-4">
                <button
                  type="button"
                  onClick={goBackToList}
                  aria-label="Back to chats"
                  title="Back to chats"
                  className="rounded-lg p-2 text-[#888888] transition-colors hover:bg-[#E2E3E5]/60 hover:text-[#2C2C2C] md:hidden"
                >
                  <TbArrowBackUp className="h-5 w-5" />
                </button>
                {selectedConv.type === 'direct' ? (
                  <EmployeeAvatar
                    userId={peerMember?.userId || selectedConv.id}
                    name={conversationTitle(selectedConv)}
                    photo={peerMember?.employee?.avatar ?? null}
                    sizeClass="h-10 w-10"
                    dotSizeClass="h-3 w-3"
                  />
                ) : (
                  <span
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${pickGrad(selectedConv.id)} text-xs font-bold text-white ring-1 ring-black/5`}
                    aria-hidden="true"
                  >
                    {initialsOf(conversationTitle(selectedConv))}
                  </span>
                )}
                <div className="min-w-0">
                  <h3 className="truncate text-[15px] font-semibold text-[#2C2C2C]">{conversationTitle(selectedConv)}</h3>
                  <small className="flex items-center gap-1.5 text-xs text-[#888888]">
                    {selectedConv.type === 'direct' ? (
                      <>
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${peerOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`}
                          aria-hidden="true"
                        />
                        {peerOnline ? 'online' : 'offline'}
                      </>
                    ) : (
                      `${selectedConv.members.length} member${selectedConv.members.length !== 1 ? 's' : ''}`
                    )}
                  </small>
                </div>
                <div className="ml-auto flex items-center gap-1">
                  {/* Issue 3 — collapse/expand the chats/employees sidebar on
                      demand (desktop only; mobile keeps its back navigation) */}
                  <button
                    type="button"
                    onClick={toggleSidebarCollapsed}
                    className="hidden h-[30px] w-[30px] items-center justify-center rounded-lg bg-[#E2E3E5]/60 text-[#2C2C2C] transition-colors hover:bg-[#E2E3E5] md:flex"
                    title={sidebarCollapsed ? 'Expand chats panel' : 'Collapse chats panel'}
                    aria-label={sidebarCollapsed ? 'Expand chats panel' : 'Collapse chats panel'}
                    aria-pressed={sidebarCollapsed}
                  >
                    {sidebarCollapsed ? <TbChevronsRight className="h-5 w-5" /> : <TbChevronsLeft className="h-5 w-5" />}
                  </button>
                  {/* Jobie call buttons — green square (audio) + purple square (video) */}
                  <button
                    type="button"
                    onClick={startAudioCall}
                    className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-[#1BD084] text-white transition-all hover:brightness-95"
                    title="Start audio call"
                    aria-label="Start audio call"
                  >
                    <TbPhone className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={startVideoCall}
                    className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-[#40189D] text-white transition-all hover:bg-[#33136F]"
                    title="Start video call"
                    aria-label="Start video call"
                  >
                    <TbVideo className="h-5 w-5" />
                  </button>
                </div>
              </header>

              {/* Message feed — Jobie chatbox-content (hidden scrollbar),
                  container-scoped scrolling ONLY */}
              <div
                ref={scrollContainerRef}
                onScroll={handleFeedScroll}
                className="jobie-feed relative flex-1 overflow-y-auto px-4 py-3"
                aria-label="Messages"
              >
                {hasMore && (
                  <div className="mb-2 flex justify-center">
                    <button
                      type="button"
                      onClick={() => void loadOlder()}
                      disabled={loadingOlder}
                      className="rounded-lg bg-[#E8E3F3] px-3 py-1.5 text-xs font-semibold text-[#40189D] transition-colors hover:bg-[#DDD5EE] disabled:opacity-60"
                    >
                      {loadingOlder ? 'Loading…' : 'Load earlier messages'}
                    </button>
                  </div>
                )}
                {feedLoading && messages.length === 0 ? (
                  <div className="space-y-3 py-2" aria-hidden="true">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div key={i} className={`flex ${i % 2 === 0 ? 'justify-start' : 'justify-end'}`}>
                        <span className="h-10 w-2/5 animate-pulse rounded-xl bg-[#E2E3E5]/60" />
                      </div>
                    ))}
                  </div>
                ) : messages.length === 0 ? (
                  <p className="py-10 text-center text-sm text-[#888888]">
                    No messages yet — say hello to start the conversation.
                  </p>
                ) : (
                  feedRows
                )}
              </div>

              {/* Typing indicator — reserved h-5 directly above the composer */}
              <div className="h-5 px-4 text-xs text-[#888888]" aria-live="polite">
                {typingNames.length > 0 && (
                  <span className="flex items-center gap-1.5">
                    <span className="flex items-center gap-0.5" aria-hidden="true">
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#40189D] [animation-delay:-0.3s]" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#40189D] [animation-delay:-0.15s]" />
                      <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#40189D]" />
                    </span>
                    <span className="truncate">{typingLabelFor(typingNames)}</span>
                  </span>
                )}
              </div>

              {/* Composer — Jobie chatbox-footer: borderless light input with
                  the purple Send button living INSIDE the input's right edge */}
              <div className="relative p-3 pt-1">
                {/* Issue 1 — @ mention floating popover, anchored ABOVE the
                    input box. Keyboard: ↑/↓ move, Enter/Tab select, Esc
                    closes; mouse click and hover-highlight also work. */}
                {mentionState && mentionCandidates.length > 0 && (
                  <div
                    className="absolute bottom-full left-3 z-40 mb-2 w-[min(24rem,calc(100%-1.5rem))] overflow-hidden rounded-xl border border-[#e9e9e9] bg-white shadow-xl"
                    role="listbox"
                    aria-label="Mention an employee"
                  >
                    <p className="flex items-center gap-1.5 border-b border-[#e9e9e9] bg-[#F8F9FA] px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#888888]">
                      <TbAt className="h-3 w-3" /> Mention · @{mentionState.query}
                    </p>
                    <div className="max-h-56 overflow-y-auto py-1" style={{ scrollbarWidth: 'thin' }}>
                      {mentionCandidates.map((emp, i) => {
                        const online = Boolean(presenceOnline[emp.id]);
                        const dept = emp.department || '';
                        const role = emp.jobTitle || '';
                        return (
                          <button
                            key={emp.id}
                            type="button"
                            role="option"
                            aria-selected={i === mentionIndex}
                            onMouseEnter={() => setMentionIndex(i)}
                            onClick={() => applyMention(emp)}
                            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors ${i === mentionIndex ? 'bg-[#E8E3F3]' : 'hover:bg-[#E2E3E5]/50'}`}
                          >
                            <EmployeeAvatar
                              userId={emp.id}
                              name={`${emp.firstName} ${emp.lastName}`.trim()}
                              photo={emp.avatar}
                              sizeClass="h-8 w-8"
                              dotSizeClass="h-2.5 w-2.5"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium text-[#2C2C2C]">{emp.firstName} {emp.lastName}</span>
                              <span className="block truncate text-[11px] text-[#888888]">
                                {[dept, role].filter(Boolean).join(' · ') || emp.email}
                              </span>
                            </span>
                            <span className={`shrink-0 text-[10px] font-medium ${online ? 'text-[#22C55E]' : 'text-[#888888]'}`}>
                              {online ? 'Online' : 'Offline'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                {replyTarget && (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-[#E2E3E5]/60 px-3 py-2">
                    <div className="min-w-0 text-xs">
                      <span className="block font-semibold text-[#40189D]">
                        Replying to {getEmployeeDisplayName(replyTarget.sender) || 'message'}
                      </span>
                      <span className="block truncate text-[#888888]">
                        {replyTarget.fileName ? `📎 ${replyTarget.fileName}` : replyTarget.content.slice(0, 80)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyTargetState(null)}
                      aria-label="Cancel reply"
                      title="Cancel reply"
                      className="rounded-md p-1 text-[#888888] transition-colors hover:bg-[#E2E3E5] hover:text-[#2C2C2C]"
                    >
                      <TbX className="h-4 w-4" />
                    </button>
                  </div>
                )}
                {uploading && (
                  <div className="mb-2 flex items-center gap-2 rounded-lg bg-[#E8E3F3]/70 px-3 py-2 text-xs text-[#40189D]">
                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#40189D] border-t-transparent" aria-hidden="true" />
                    <span className="truncate">Uploading “{uploadName}”…</span>
                  </div>
                )}
                <div className="flex items-end gap-1">
                  <button
                    type="button"
                    onClick={() => setShowEmoji((v) => !v)}
                    aria-label="Insert emoji"
                    title="Emoji"
                    className="shrink-0 rounded-lg p-2 text-[#888888] transition-colors hover:bg-[#E2E3E5]/60 hover:text-[#40189D]"
                  >
                    <TbMoodSmile className="h-5 w-5" />
                  </button>
                  <label
                    className="shrink-0 cursor-pointer rounded-lg p-2 text-[#888888] transition-colors hover:bg-[#E2E3E5]/60 hover:text-[#40189D]"
                    title="Attach file"
                  >
                    <TbPaperclip className="h-5 w-5" />
                    <span className="sr-only">Attach a file (pdf, png, jpg, docx, zip — max 15 MB)</span>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".pdf,.png,.jpg,.jpeg,.docx,.zip"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleFileChosen(f);
                      }}
                    />
                  </label>
                  {/* Jobie input-wrapper — relative; the Send button sits INSIDE
                      the input's right edge exactly like the template */}
                  <div className="relative min-w-0 flex-1">
                    <textarea
                      ref={composerRef}
                      value={draft}
                      rows={1}
                      onChange={handleDraftChange}
                      onKeyDown={(e) => {
                        // Issue 1 — while the mention popover is open it OWNS the
                        // navigation keys: ↑/↓ move the highlight, Enter/Tab pick
                        // the highlighted employee, Esc dismisses.
                        if (mentionState && mentionCandidates.length > 0) {
                          if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                            return;
                          }
                          if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setMentionIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                            return;
                          }
                          if (e.key === 'Enter' || e.key === 'Tab') {
                            e.preventDefault();
                            applyMention(mentionCandidates[Math.min(mentionIndex, mentionCandidates.length - 1)]);
                            return;
                          }
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            setMentionState(null);
                            return;
                          }
                        }
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendText();
                        }
                      }}
                      placeholder="Type a message..."
                      aria-label="Type a message"
                      aria-autocomplete="list"
                      className="max-h-[120px] min-h-[46px] w-full resize-none rounded-xl border-0 bg-[#E2E3E5]/70 py-3 pl-4 pr-[104px] text-sm text-[#2C2C2C] placeholder:text-[#888888] focus:outline-none focus:ring-2 focus:ring-[#40189D]/20"
                    />
                    <button
                      type="button"
                      onClick={handleSendText}
                      disabled={!draft.trim()}
                      aria-label="Send message"
                      title="Send"
                      className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-lg bg-[#40189D] px-3.5 py-2 text-sm font-semibold text-white transition-all hover:bg-[#33136F] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Send
                      <TbSend className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                {showEmoji && (
                  <EmojiPicker onPick={insertEmojiAtCursor} onClose={() => setShowEmoji(false)} />
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Image lightbox — Escape / backdrop click close */}
      {lightbox && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-label="Image preview"
          onClick={() => setLightbox(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- authorized same-origin file endpoint */}
          <img
            src={lightbox.src}
            alt={lightbox.alt}
            className="max-h-[90vh] max-w-[90vw] rounded-xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            type="button"
            aria-label="Close image preview"
            title="Close"
            className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
            onClick={() => setLightbox(null)}
          >
            <TbX className="h-5 w-5" />
          </button>
        </div>
      )}

      {/* New Group modal — mounted ONLY while open (fresh form per open) */}
      {showNewGroup && (
        <NewGroupModal
          employees={employees}
          currentUserId={myEmployeeId}
          onCreated={(conversation) => {
            setShowNewGroup(false);
            setConversations((prev) => sortConversations([
              ...prev.filter((c) => String(c.id) !== String(conversation.id)),
              conversation,
            ]));
            void selectConversation(conversation.id);
          }}
          onClose={() => setShowNewGroup(false)}
        />
      )}

      {/* ─── MiroTalk SFU call overlay (audio / video / group) ─── */}
      <MiroCallOverlay controller={miro} />
    </div>
  );
}
