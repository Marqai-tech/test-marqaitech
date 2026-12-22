'use client';

import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import {
  TbMessageCircle, TbPlus, TbSend, TbUsers, TbLock, TbGlobe,
  TbCornerUpLeft, TbSearch, TbDotsVertical, TbTrash, TbX, TbCheck, TbHash,
  TbRefresh, TbUserPlus, TbAlertCircle, TbFileText, TbEdit,
  TbChevronDown, TbChevronUp, TbChevronRight, TbHome, TbChecks, TbArrowLeft,
  TbPin, TbArchive, TbMailForward, TbVolumeOff, TbUser, TbEraser,
  TbMicrophone, TbMoodSmile, TbPaperclip, TbVideo, TbPhone, TbPhoto,
  TbBan, TbRobot, TbCopy, TbEye, TbClock, TbPhoneIncoming, TbPhoneOutgoing,
} from 'react-icons/tb';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { useChatAvatarStore } from '@/store/chatAvatarStore';
import { useMiroCall, MiroCallOverlay, type MiroIncomingEvent, type MiroCaption } from '@/components/collaboration/MiroCall';
import { registerIncomingCallPush } from '@/lib/push-client';
import { usePresenceStore } from '@/store/presenceStore';
import { ChatAvatar, chatAvatarSrc } from '@/components/collaboration/ChatAvatar';
import { useChatRealtime } from '@/lib/chat-realtime-client';
import { getEmployeeDisplayName } from '@/lib/display-name';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* ─── ISSUE-3 — deterministic Socket.io typing room keys ───
   1-on-1:  `dm_${[String(userA), String(userB)].sort().join('_')}`
   group:   `group_${String(groupId)}`
   Both ends derive the IDENTICAL key with zero server lookups, so a typing
   event typed by the sender is always routed into the exact room the
   receiver explicitly joined (`chat:join_room`) — including reconnects.
   The legacy conversation id still rides along so the server registry and
   the message-send auto-clear keep working. */
function dmTypingRoomKey(userA: string | null | undefined, userB: string | null | undefined): string {
  return `dm_${[String(userA || ''), String(userB || '')].sort().join('_')}`;
}
function typingRoomKeyFor(
  room: { roomType: string; id: string; members: Array<{ userId: string }> } | null,
  myEmployeeId: string,
): string {
  if (!room) return '';
  if (room.roomType !== 'direct') return `group_${String(room.id || '')}`;
  const other = room.members.find(m => String(m.userId) !== String(myEmployeeId));
  return dmTypingRoomKey(myEmployeeId, other?.userId);
}

/* ── Types ── */
interface Employee {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  avatar?: string | null;
  department?: { name: string } | null;
  designation?: { name: string } | null;
  status?: string;
}

interface ChatRoom {
  id: string;
  name: string | null;
  roomType: string;
  isE2EE: boolean;
  isAnnouncement: boolean;
  aiAgentEnabled?: boolean;
  avatarUrl?: string | null;
  createdBy?: string;
  members: Array<{
    userId: string;
    role: string;
    employee?: { id: string; firstName: string; lastName: string; avatar?: string | null; photoVersion?: string | null; email: string; status?: string; lastSeenAt?: string | null } | null;
  }>;
  messages: Array<{ id: string; body: string; createdAt: string; senderId: string }>;
  lastMessageAt: string | null;
  unreadCount: number;
  _count?: { messages: number };
}

interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  body: string;
  createdAt: string;
  isDeleted: boolean;
  dlpStatus?: string;
  detectedActions?: string | null;
  attachments?: string | null;
  sender: { id: string; firstName: string; lastName: string; avatar?: string | null; photoVersion?: string | null; email: string };
}

// MiroTalk SFU call history entry (from GET /api/collaboration/chat/calls)
interface CallLogEntry {
  id: string;
  roomId: string;
  callType: 'audio' | 'video';
  provider?: string;
  status: string; // initiated | answered | rejected | missed | completed | failed
  initiatorId: string;
  initiator: { id: string; firstName: string; lastName: string; avatar: string | null } | null;
  meetingUrl?: string;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
}

// Task 121 — attachment metadata (base64 data URL carried in ChatMessage.attachments JSON)
interface MessageAttachment {
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  dataUrl?: string;
}

function parseAttachments(raw?: string | null): MessageAttachment[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((a): a is MessageAttachment => !!a && typeof a === 'object' && typeof (a as MessageAttachment).name === 'string');
  } catch {
    return [];
  }
}

function formatBytes(n?: number): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Task 122 — effective chat permissions returned by /api/collaboration/chat/settings
interface ChatPermissions {
  isChatAdmin: boolean;
  isChatManager: boolean;
  canCreateGroup: boolean;
  canEditGroup: boolean;
  canDeleteGroup: boolean;
  canDeleteDirect: boolean;
}

const PERM_UNKNOWN: ChatPermissions = {
  isChatAdmin: false,
  isChatManager: false,
  canCreateGroup: true, // optimistic until the settings endpoint answers
  canEditGroup: true,
  canDeleteGroup: true,
  canDeleteDirect: true,
};

/* ── Helpers ── */
type ChatFilter = 'all' | 'groups' | 'direct';
const CHAT_FILTERS: Array<{ value: ChatFilter; label: string }> = [
  { value: 'all', label: 'Chats' },
  { value: 'groups', label: 'Groups' },
  { value: 'direct', label: 'Direct' },
];

const AVATAR_GRADIENTS = [
  'from-[#6366F1] to-[#5B3FD4]',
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
  const ini = parts.map(w => w[0] || '').join('').toUpperCase();
  return ini || '?';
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

// Render `text` with every case-insensitive occurrence of `query` marked.
function highlightText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  return parts.map((part, i) =>
    part.toLowerCase() === q.toLowerCase()
      ? <mark key={i} className="rounded bg-[#EDE9FB] px-0.5 text-[#5B3FD4]">{part}</mark>
      : <span key={i}>{part}</span>,
  );
}

// ─── In-conversation search bar (main chat panel) ───
// Scoped to ONE conversation: debounced room-scoped search, match counter
// with prev/next navigation and jump-to-message. The parent mounts it with
// key={roomId}, so switching conversations always starts a fresh search —
// no stale results carried across chats, no setState-in-effect needed.
function InChatSearchBar({ roomId, onJump, onClose, highlightMessageId }: {
  roomId: string;
  onJump: (messageId: string) => void;
  onClose: () => void;
  highlightMessageId: string | null;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Array<{
    messageId: string; body: string; createdAt: string; senderName: string | null;
  }>>([]);
  const [searching, setSearching] = useState(false);
  const [matchIndex, setMatchIndex] = useState(-1);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reqRef = useRef(0);

  const runSearch = useCallback((q: string) => {
    setQuery(q);
    if (timerRef.current) clearTimeout(timerRef.current);
    if (q.trim().length < 1) {
      setResults([]);
      setMatchIndex(-1);
      setSearching(false);
      return;
    }
    setSearching(true);
    timerRef.current = setTimeout(async () => {
      const requestId = ++reqRef.current;
      try {
        const r = await fetch(`/api/collaboration/chat/search?q=${encodeURIComponent(q)}&limit=50&roomId=${encodeURIComponent(roomId)}`, { headers: getAuthHeaders() });
        const d = await r.json();
        if (requestId !== reqRef.current) return; // stale response
        if (!r.ok) throw new Error(d.error || 'Search failed');
        setResults(d.results || []);
        setMatchIndex(-1);
      } catch (e: unknown) {
        if (requestId === reqRef.current) {
          toast.error(e instanceof Error ? e.message : 'Search failed');
          setResults([]);
        }
      } finally {
        if (requestId === reqRef.current) setSearching(false);
      }
    }, 300);
  }, [roomId]);

  // Clear any pending debounce when the bar unmounts.
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  // Cycle through the matches (prev / next) and jump to each one.
  const goToMatch = useCallback((delta: number) => {
    if (results.length === 0) return;
    const next = ((matchIndex + delta) % results.length + results.length) % results.length;
    setMatchIndex(next);
    onJump(results[next].messageId);
  }, [results, matchIndex, onJump]);

  return (
    <div className="border-b border-[#EEEFF4] bg-[#F9FAFB] px-4 py-2.5">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <TbSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            type="text"
            value={query}
            onChange={e => runSearch(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); goToMatch(1); }
              if (e.key === 'Escape') onClose();
            }}
            placeholder="Search in this conversation..."
            autoFocus
            aria-label="Search in this conversation"
            className="w-full rounded-xl border border-[#5B3FD4]/30 bg-white py-2 pl-9 pr-3 text-sm text-[#1B1D21] placeholder:text-[#9CA3AF] focus:border-[#5B3FD4] focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
          />
        </div>
        {searching && <TbRefresh className="h-4 w-4 shrink-0 animate-spin text-[#5B3FD4]" />}
        {!searching && results.length > 0 && (
          <div className="flex shrink-0 items-center gap-0.5 text-xs text-[#6E7079]" aria-live="polite">
            <span className="mr-1 whitespace-nowrap tabular-nums">
              {matchIndex >= 0 ? `${matchIndex + 1}/${results.length}` : `${results.length} found`}
            </span>
            <button
              type="button"
              onClick={() => goToMatch(-1)}
              className="rounded-md p-1.5 text-[#6E7079] transition-colors hover:bg-[#E9E9EE] hover:text-[#5B3FD4]"
              title="Previous match"
              aria-label="Previous match"
            >
              <TbChevronUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => goToMatch(1)}
              className="rounded-md p-1.5 text-[#6E7079] transition-colors hover:bg-[#E9E9EE] hover:text-[#5B3FD4]"
              title="Next match"
              aria-label="Next match"
            >
              <TbChevronDown className="h-4 w-4" />
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-lg p-2 text-[#6E7079] transition-colors hover:bg-[#E9E9EE] hover:text-[#1B1D21]"
          title="Close search"
          aria-label="Close search"
        >
          <TbX className="h-4 w-4" />
        </button>
      </div>
      {query.trim().length > 0 && !searching && results.length === 0 && (
        <p className="mt-1.5 text-xs text-[#9CA3AF]">No matches in this conversation</p>
      )}
      {results.length > 0 && (
        <div className="mt-2 max-h-44 overflow-y-auto rounded-lg border border-[#EEEFF4] bg-white" role="listbox" aria-label="Search results">
          {results.map((r, i) => (
            <button
              key={r.messageId}
              type="button"
              role="option"
              aria-selected={matchIndex === i || highlightMessageId === r.messageId}
              onClick={() => { setMatchIndex(i); onJump(r.messageId); }}
              className={`flex w-full items-start gap-2 px-3 py-2 text-left transition-colors ${matchIndex === i || highlightMessageId === r.messageId ? 'bg-[#EDE9FB]' : 'hover:bg-[#F5F6FA]'}`}
            >
              <span className="mt-0.5 w-14 shrink-0 text-[10px] text-[#9CA3AF]">{formatListTime(r.createdAt)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-[#374151]">
                <span className="font-semibold text-[#5B3FD4]">{r.senderName || 'Unknown'}: </span>
                {highlightText(r.body, query)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const EMOJI_PICKS = ['😀', '😂', '🥰', '😊', '😎', '🤝', '👍', '👏', '🙏', '🔥', '🎉', '❤️', '✅', '⚡', '🚀', '💡', '📌', '😅', '😮', '😢', '🤔', '☕', '🕐', '📞'];

// Slim custom scrollbar
const SLIM_SCROLLBAR = '[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-200 hover:[&::-webkit-scrollbar-thumb]:bg-slate-300';

export default function ChatPage() {
  const { user } = useAuthStore();
  const router = useRouter();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const [rooms, setRooms] = useState<ChatRoom[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  // Profile-photo cache-busting registry — socket `avatar:update` events and
  // local uploads land here; every <ChatAvatar> instance reacts instantly.
  const bumpAvatarVersion = useChatAvatarStore((s) => s.bump);
  const [selectedRoom, setSelectedRoom] = useState<ChatRoom | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [roomSearch, setRoomSearch] = useState('');
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [newChatMembers, setNewChatMembers] = useState<string[]>([]);
  const [newChatName, setNewChatName] = useState('');
  const [newChatType, setNewChatType] = useState<'direct' | 'group'>('direct');
  const [employeeSearch, setEmployeeSearch] = useState('');
  const [loadingEmployees, setLoadingEmployees] = useState(false);
  // Task 120 — add people to an EXISTING group chat.
  const [showAddMembersModal, setShowAddMembersModal] = useState(false);
  const [addMemberIds, setAddMemberIds] = useState<string[]>([]);
  const [addingMembers, setAddingMembers] = useState(false);
  // Task 121 — file attachments (base64 data URLs, ≤5 files × 4 MB, server-validated)
  const [pendingAttachments, setPendingAttachments] = useState<MessageAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Task 122 — chat governance + room actions
  const [perm, setPerm] = useState<ChatPermissions>(PERM_UNKNOWN);
  const [showRoomMenu, setShowRoomMenu] = useState(false);
  const [showCallMenu, setShowCallMenu] = useState(false);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [roomActionBusy, setRoomActionBusy] = useState(false);
  // Sidebar filter (Chats / Groups / Direct) + per-row kebab
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [openListMenu, setOpenListMenu] = useState<string | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  // Message actions: edit, delete, forward
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [showForwardModal, setShowForwardModal] = useState(false);
  const [forwardMessageId, setForwardMessageId] = useState<string | null>(null);
  const [forwardRecipients, setForwardRecipients] = useState<string[]>([]);
  const [forwarding, setForwarding] = useState(false);
  // Message search in sidebar
  const [showMessageSearch, setShowMessageSearch] = useState(false);
  const [messageSearchQuery, setMessageSearchQuery] = useState('');
  const [messageSearchResults, setMessageSearchResults] = useState<Array<{
    messageId: string; roomId: string; roomName: string | null; roomType: string | null;
    body: string; createdAt: string; senderName: string | null; senderAvatar: string | null;
    senderPhotoVersion?: string | null;
  }>>([]);
  const [searchingMessages, setSearchingMessages] = useState(false);
  // In-conversation search (main chat panel) — the header magnifier searches
  // THIS chat only, with match navigation + jump-to-message highlighting.
  // The sidebar search (tabs-row magnifier) stays the across-all-chats search.
  // Query/results state lives inside <InChatSearchBar> (keyed by room id, so
  // switching conversations always starts a fresh search).
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Typing indicator state — Map key: `${conversationId}:${employeeId}` → name.
  // Room-keyed so switching conversations can never leak a stale bubble
  // (render filters by the open conversation — no reset effect needed).
  const [typingUsers, setTypingUsers] = useState<Map<string, string>>(new Map());
  // ISSUE-3 — the DETERMINISTIC typing room key of the open conversation
  // (dm_<sorted-ids> / group_<id>); guards incoming chat:typing events.
  const typingRoomKeyRef = useRef<string>('');
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Per-user staleness guard — a typer whose browser dies without a stop
  // event is dropped after 6s instead of sticking on screen forever.
  const typingExpiryRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const disarmTypingExpiry = useCallback((key: string) => {
    const t = typingExpiryRef.current.get(key);
    if (t) { clearTimeout(t); typingExpiryRef.current.delete(key); }
  }, []);
  const armTypingExpiry = useCallback((key: string) => {
    disarmTypingExpiry(key);
    const t = setTimeout(() => {
      typingExpiryRef.current.delete(key);
      setTypingUsers(prev => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }, 6000);
    typingExpiryRef.current.set(key, t);
  }, [disarmTypingExpiry]);
  // Block/unblock state
  const [blockedUserIds, setBlockedUserIds] = useState<Set<string>>(new Set());
  // Last seen tracking — employeeId → ISO timestamp
  const [lastSeenMap, setLastSeenMap] = useState<Map<string, string>>(new Map());
  // Read receipts — set of message IDs that have been read by the other person
  const [readMessageIds, setReadMessageIds] = useState<Set<string>>(new Set());
  // Read receipt timestamps — messageId → { readerId → ISO time } (double-click message info)
  const [readAtByMessage, setReadAtByMessage] = useState<Record<string, Record<string, string>>>({});
  // Double-click "Message info" popup (delivery / seen receipts)
  const [msgInfoFor, setMsgInfoFor] = useState<ChatMessage | null>(null);
  // Reply to message
  const [replyToMessage, setReplyToMessage] = useState<ChatMessage | null>(null);
  // View profile modal
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profileEmployee, setProfileEmployee] = useState<{ id: string; firstName: string; lastName: string; avatar?: string | null; photoVersion?: string | null; email: string; status?: string; lastSeenAt?: string | null } | null>(null);
  // Reactions — messageId → Array<{ emoji, userId }>
  const [messageReactions, setMessageReactions] = useState<Map<string, Array<{ emoji: string; userId: string }>>>(new Map());
  // Notification sound toggle
  const [soundEnabled, setSoundEnabled] = useState(true);
  // Right panel tab: Media / Files / Members
  const [rightPanelTab, setRightPanelTab] = useState<'Media' | 'Files' | 'Members'>('Members');
  const isGroupish = (t: string) => t !== 'direct';

  // ─── MiroTalk SFU audio/video calling (self-hosted video meetings) ──
  // Signaling is DB-backed REST (works across stateless Vercel instances);
  // socket events + polling only accelerate the ring. The hook drives the
  // overlay UI + the MiroTalk iframe via authenticated join URLs minted
  // server-side — client-side room names are never trusted.
  const fetchCallsRef = useRef<(roomId: string) => Promise<void>>(async () => {});
  // ISSUE-4 — one canonical display-name helper for the self tile, the
  // typing indicator and every outgoing call payload.
  const myDisplayName =
    getEmployeeDisplayName({
      fullName: user?.name || null,
      firstName: user?.employee?.firstName ?? null,
      lastName: user?.employee?.lastName ?? null,
      name: user?.name || null,
      email: user?.email || null,
    }) || 'Me';
  // Chat identity — prefer the server-derived viewerId returned by the chat
  // APIs (resolved from the JWT's employee record, so it is authoritative).
  // Falling back to user.employee.id, then user.id. Without this, a missing
  // employee record in /api/auth/me made EVERY message classify as
  // "received" — own messages rendered on the left instead of the right.
  // Declared BEFORE useMiroCall: the call hook needs the id to key its mesh
  // roster self-filter and perfect-negotiation glare rule.
  const [chatViewerId, setChatViewerId] = useState('');
  const myEmployeeId = chatViewerId || user?.employee?.id || user?.id || '';
  const miro = useMiroCall({
    displayName: myDisplayName,
    // Server-derived identity — keys the mesh roster self-filter + glare rule.
    myEmployeeId,
    onFinalized: () => {
      // A call reached a terminal state — refresh the timeline call chips.
      const roomId = selectedRoomRef.current?.id;
      if (roomId) void fetchCallsRef.current(roomId);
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
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; payload?: MiroIncomingEvent } | undefined;
      if (!data || data.type !== 'incoming-call' || !data.payload?.callId) return;
      // ACK first so the SW does NOT show the OS notification on top.
      try {
        if (event.ports && event.ports[0]) event.ports[0].postMessage({ ack: true });
      } catch { /* port closed — SW falls back to the OS popup */ }
      miroIncomingRef.current(data.payload);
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

  // ─── Real-time messaging via socket.io ─────────
  // Track which room is currently open + the user's employee ID for real-time updates
  const selectedRoomRef = useRef<ChatRoom | null>(null);
  selectedRoomRef.current = selectedRoom;
  const myEmployeeIdRef = useRef(myEmployeeId);
  useEffect(() => { myEmployeeIdRef.current = myEmployeeId; }, [myEmployeeId]);
  // Scroll container of the message stream (used to keep the viewport
  // anchored when older history is prepended).
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  // fetchRooms ref so the socket callbacks always call the latest version
  const fetchRoomsRef = useRef<() => Promise<void>>(async () => {});
  const roomsRef = useRef<ChatRoom[]>([]);
  useEffect(() => { roomsRef.current = rooms; }, [rooms]);

  const realtime = useChatRealtime({
    onMessageNew: (message) => {
      // If the message is for the currently open room, append it immediately
      const currentRoom = selectedRoomRef.current;
      if (currentRoom && message.roomId === currentRoom.id) {
        setMessages(prev => {
          // Prevent duplicates
          if (prev.some(m => m.id === message.id)) return prev;
          return [...prev, message];
        });
      }
      // Always refresh the rooms list to update last message + unread count
      fetchRoomsRef.current();
    },
    onNotification: (notification) => {
      // Don't notify for own messages
      if (notification.senderId === myEmployeeId) return;

      // Teams-style toast with the sender's real HRMS profile photo
      const senderName = notification.senderName || 'New message';
      toast.custom((t) => (
        <button
          type="button"
          onClick={() => toast.dismiss(t.id)}
          className={`flex w-full max-w-sm items-center gap-3 rounded-xl border border-[#EDEBE9] bg-white px-4 py-3 text-left shadow-lg transition-all ${t.visible ? 'opacity-100' : 'opacity-0'}`}
          aria-label={`New message from ${senderName}`}
        >
          <ChatAvatar
            employeeId={notification.senderId}
            photo={notification.senderAvatar}
            photoVersion={notification.senderPhotoVersion}
            name={senderName}
            className="h-10 w-10 rounded-full"
            initialsClassName="text-sm"
            seed={notification.senderId}
          />
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-[#1B1D21]">{senderName}</span>
            <span className="block truncate text-xs text-[#6E7079]">{notification.messagePreview}</span>
          </span>
        </button>
      ), { duration: 4000, position: 'top-right' });

      // Refresh rooms to update unread badge
      fetchRoomsRef.current();
    },
    // An employee's profile photo changed (self upload, HR approval, removal) —
    // record the new cache-busting version so every avatar refetches instantly.
    onAvatarUpdate: ({ employeeId, photoVersion }) => {
      bumpAvatarVersion(employeeId, photoVersion || '');
    },
    onUserOnline: (employeeId) => {
      setOnlineUsers(prev => { const next = new Set(prev); next.add(employeeId); return next; });
      // Mirror into the global presence store (directory + avatars everywhere).
      usePresenceStore.getState().setOnline(employeeId);
      // Clear last seen when user comes online
      setLastSeenMap(prev => { const next = new Map(prev); next.delete(employeeId); return next; });
    },
    onUserOffline: (employeeId, lastSeenAt) => {
      setOnlineUsers(prev => { const next = new Set(prev); next.delete(employeeId); return next; });
      // Mirror into the global presence store (directory + avatars everywhere).
      usePresenceStore.getState().setOffline(employeeId);
      // Store last seen timestamp
      if (lastSeenAt) {
        setLastSeenMap(prev => { const next = new Map(prev); next.set(employeeId, lastSeenAt); return next; });
      }
    },
    onTypingStart: (data) => {
      if (data.employeeId === myEmployeeId) return;
      const member = selectedRoomRef.current?.members.find(m => m.userId === data.employeeId);
      const name = member?.employee
        ? `${member.employee.firstName} ${member.employee.lastName}`.trim()
        : 'Someone';
      setTypingUsers(prev => { const next = new Map(prev); next.set(`${data.roomId}:${data.employeeId}`, name); return next; });
      armTypingExpiry(`${data.roomId}:${data.employeeId}`);
    },
    onTypingStop: (data) => {
      disarmTypingExpiry(`${data.roomId}:${data.employeeId}`);
      setTypingUsers(prev => { const next = new Map(prev); next.delete(`${data.roomId}:${data.employeeId}`); return next; });
    },
    // CANONICAL typing protocol (`chat:typing`) — carries the sender's
    // display name, and also delivers the SERVER-driven auto-clears: the
    // service broadcasts isTyping:false when the typer sends a message,
    // goes silent for 8s, or disconnects. The bubble can never stick.
    onChatTyping: (data) => {
      if (!data || String(data.userId) === String(myEmployeeId)) return;
      // ISSUE-3 — accept BOTH shapes: the deterministic roomKey events AND
      // the legacy conversationId events; guard to the OPEN conversation.
      const currentKey = typingRoomKeyRef.current;
      const currentRoomId = selectedRoomRef.current?.id || '';
      if (data.roomKey) {
        if (!currentKey || data.roomKey !== currentKey) return;
      } else if (data.conversationId && currentRoomId && data.conversationId !== currentRoomId) {
        return;
      }
      const key = `${data.roomKey || data.conversationId}:${data.userId}`;
      if (data.isTyping) {
        const member = selectedRoomRef.current?.members.find(m => m.userId === data.userId);
        const name = data.userName?.trim()
          || (member?.employee ? `${member.employee.firstName} ${member.employee.lastName}`.trim() : '')
          || 'Someone';
        setTypingUsers(prev => { const next = new Map(prev); next.set(key, name); return next; });
        armTypingExpiry(key);
      } else {
        disarmTypingExpiry(key);
        setTypingUsers(prev => { const next = new Map(prev); next.delete(key); return next; });
      }
    },
    onMessageRead: (data) => {
      // The other person read these messages — mark them as read
      if (data.readerId !== myEmployeeId) {
        setReadMessageIds(prev => {
          const next = new Set(prev);
          for (const id of data.messageIds) next.add(id);
          return next;
        });
      }
    },
    onReactionAdd: (data) => {
      setMessageReactions(prev => {
        const next = new Map(prev);
        const existing = next.get(data.messageId) || [];
        if (!existing.some(r => r.emoji === data.emoji && r.userId === data.userId)) {
          next.set(data.messageId, [...existing, { emoji: data.emoji, userId: data.userId }]);
        }
        return next;
      });
    },
    onReactionRemove: (data) => {
      setMessageReactions(prev => {
        const next = new Map(prev);
        const existing = next.get(data.messageId) || [];
        next.set(data.messageId, existing.filter(r => !(r.emoji === data.emoji && r.userId === data.userId)));
        return next;
      });
    },
    // ─── MiroTalk call signaling — instant layer over the DB-backed REST APIs ──
    onCallIncoming: (data) => miro.handleSocketIncoming(data as MiroIncomingEvent),
    onCallAccepted: (data) => miro.handleSocketAccepted(data),
    onCallRejected: (data) => miro.handleSocketRejected(data),
    onCallEnded: (data) => miro.handleSocketEnded(data),
    // ─── Live voice captions (CC) — relayed by each speaker's own browser ──
    onCallCaption: (data) => miro.handleCaptionEvent(data as MiroCaption),
  });

  /** Stop OUR OWN typing broadcast (Send button, Enter, empty composer).
   *  Defined after the realtime hook — it reads its connection state. */
  const stopOwnTyping = useCallback((roomId: string) => {
    if (!roomId) return;
    // ISSUE-3 — stop on BOTH channels (deterministic key + legacy id).
    if (realtime.isConnected) {
      const roomKey = typingRoomKeyRef.current
        || typingRoomKeyFor(selectedRoomRef.current, myEmployeeIdRef.current);
      realtime.sendChatTyping(roomId, myDisplayName, false, roomKey || undefined);
    }
    if (typingTimeoutRef.current) { clearTimeout(typingTimeoutRef.current); typingTimeoutRef.current = null; }
  }, [realtime.isConnected, realtime.sendChatTyping, myDisplayName]);

  // Join the room via socket when a room is selected
  useEffect(() => {
    if (selectedRoom && realtime.isConnected) {
      realtime.joinRoom(selectedRoom.id);
      // ISSUE-3 — ALSO join the DETERMINISTIC typing room. Re-asserted on
      // every socket (re)connect and every room switch, so membership in
      // `dm_<sorted-ids>` / `group_<id>` never lapses after a network blip.
      const roomKey = typingRoomKeyFor(selectedRoom, myEmployeeIdRef.current);
      typingRoomKeyRef.current = roomKey;
      if (roomKey) realtime.joinChatRoom(roomKey);
      // A fresh conversation must not inherit the previous room's indicator
      // (deferred microtask — never a synchronous setState in the effect).
      queueMicrotask(() => setTypingUsers(new Map()));
    } else if (!selectedRoom) {
      typingRoomKeyRef.current = '';
    }
  }, [selectedRoom, realtime.isConnected, realtime.joinRoom, realtime.joinChatRoom]);

  // ─── Fetch Chat Rooms ──────────────────────────
  const fetchRooms = useCallback(async () => {
    setLoadingRooms(true);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms${scopeQuery() ? `?${scopeQuery()}` : ''}`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      // Server-derived chat identity — keeps bubble sides + receipts correct
      // even when /api/auth/me failed to hydrate the employee record.
      if (d.viewerId) setChatViewerId(d.viewerId);
      setRooms(d.rooms || []);
      // Sync profile-photo cache-busting versions delivered with the payload
      // so contact list / members / bubbles always show the current photo.
      for (const room of (d.rooms || []) as ChatRoom[]) {
        for (const m of room.members || []) {
          if (m.userId && m.employee?.photoVersion !== undefined) {
            bumpAvatarVersion(m.userId, m.employee.photoVersion || '');
          }
        }
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load chat rooms');
    } finally {
      setLoadingRooms(false);
    }
  }, [bumpAvatarVersion]);

  // ─── Fetch Employees for New Chat / Add Members ─
  const fetchEmployees = useCallback(async (search = '') => {
    setLoadingEmployees(true);
    try {
      const sq = scopeQuery();
      const r = await fetch(`/api/employees?limit=100&excludeInactive=true&search=${encodeURIComponent(search)}${sq ? `&${sq}` : ''}`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      setEmployees(d.employees || []);
    } catch {
      toast.error('Failed to load employees');
    } finally {
      setLoadingEmployees(false);
    }
  }, [scopeQuery]);

  useEffect(() => { fetchRooms(); }, [fetchRooms]);
  // Keep the ref in sync so socket callbacks always call the latest fetchRooms
  useEffect(() => { fetchRoomsRef.current = fetchRooms; }, [fetchRooms]);

  // ─── Task 122: Chat Governance permissions ─────
  const fetchPermissions = useCallback(async () => {
    try {
      const r = await fetch('/api/collaboration/chat/settings', { headers: getAuthHeaders() });
      if (!r.ok) return;
      const d = await r.json();
      if (d.permissions) setPerm(d.permissions as ChatPermissions);
    } catch {
      /* unknown → optimistic defaults; the server still enforces */
    }
  }, []);

  useEffect(() => { fetchPermissions(); }, [fetchPermissions]);

  // Non-managers never see the Group option in the new-chat modal.
  useEffect(() => {
    if (!perm.canCreateGroup && newChatType === 'group') setNewChatType('direct');
  }, [perm.canCreateGroup, newChatType]);

  // ─── Fetch Messages for Selected Room ──────────
  // Cursor-paginated: the newest page loads first; older history is fetched
  // on demand via loadOlderMessages (fixes "history only shows the last few
  // days", which was caused by fetching a single newest-100 page forever).
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const hydrateHistory = useCallback((data: { reactionsByMessage?: Record<string, Array<{ emoji: string; userId: string }>>; readByMessage?: Record<string, string[]>; readAtByMessage?: Record<string, Record<string, string>> }) => {
    // Reactions: merge server state with any socket events already received.
    if (data.reactionsByMessage && Object.keys(data.reactionsByMessage).length > 0) {
      setMessageReactions(prev => {
        const next = new Map(prev);
        for (const [msgId, reactions] of Object.entries(data.reactionsByMessage!)) {
          const existing = next.get(msgId) || [];
          const merged = [...existing];
          for (const r of reactions) {
            if (!merged.some(x => x.emoji === r.emoji && x.userId === r.userId)) merged.push(r);
          }
          next.set(msgId, merged);
        }
        return next;
      });
    }
    // Read receipts: mark messages that someone OTHER than me has read.
    if (data.readByMessage && Object.keys(data.readByMessage).length > 0) {
      setReadMessageIds(prev => {
        const next = new Set(prev);
        for (const [msgId, readers] of Object.entries(data.readByMessage!)) {
          if (readers.some(uid => uid !== myEmployeeIdRef.current)) next.add(msgId);
        }
        return next;
      });
    }
    // Read receipt timestamps — power the double-click "Message info" popup
    if (data.readAtByMessage && Object.keys(data.readAtByMessage).length > 0) {
      setReadAtByMessage(prev => ({ ...prev, ...data.readAtByMessage! }));
    }
  }, []);

  const fetchMessages = useCallback(async (roomId: string) => {
    setLoadingMessages(true);
    setNextCursor(null);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${roomId}/messages?limit=100${scopeQuery() ? `&${scopeQuery()}` : ''}`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      // Stale-response guard: a slow response for a previously selected room
      // must never overwrite the current room's messages (bug: inconsistent
      // history when switching rooms quickly).
      if (selectedRoomRef.current?.id !== roomId) return;
      if (d.viewerId) setChatViewerId(d.viewerId);
      setMessages(d.messages || []);
      setNextCursor(d.nextCursor || null);
      hydrateHistory(d);
    } catch (e: unknown) {
      if (selectedRoomRef.current?.id === roomId) {
        toast.error(e instanceof Error ? e.message : 'Failed to load messages');
      }
    } finally {
      if (selectedRoomRef.current?.id === roomId) setLoadingMessages(false);
    }
  }, [hydrateHistory]);

  // Load one older page of history (prepend, dedupe).
  const loadOlderMessages = useCallback(async () => {
    const roomId = selectedRoomRef.current?.id;
    if (!roomId || !nextCursor || loadingOlder) return;
    const scrollEl = scrollContainerRef.current;
    const prevHeight = scrollEl?.scrollHeight || 0;
    const prevTop = scrollEl?.scrollTop || 0;
    setLoadingOlder(true);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${roomId}/messages?limit=100&cursor=${encodeURIComponent(nextCursor)}${scopeQuery() ? `&${scopeQuery()}` : ''}`, { headers: getAuthHeaders() });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      if (selectedRoomRef.current?.id !== roomId) return;
      const older = d.messages || [];
      if (d.viewerId) setChatViewerId(d.viewerId);
      setMessages(prev => {
        const existing = new Set(prev.map(m => m.id));
        return [...older.filter((m: ChatMessage) => !existing.has(m.id)), ...prev];
      });
      setNextCursor(d.nextCursor || null);
      hydrateHistory(d);
      // Keep the viewport anchored on the message the user was reading.
      requestAnimationFrame(() => {
        if (!scrollEl) return;
        scrollEl.scrollTop = scrollEl.scrollHeight - prevHeight + prevTop;
      });
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to load older messages');
    } finally {
      setLoadingOlder(false);
    }
  }, [nextCursor, loadingOlder, hydrateHistory]);

  // ─── Call history chips (MiroTalk calls rendered inside the timeline) ───
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
  const fetchCalls = useCallback(async (roomId: string) => {
    try {
      const r = await fetch(`/api/collaboration/chat/calls?roomId=${encodeURIComponent(roomId)}&limit=40`, { headers: getAuthHeaders() });
      if (!r.ok) return;
      const d = await r.json();
      if (selectedRoomRef.current?.id !== roomId) return;
      setCallLogs(d.calls || []);
    } catch { /* chips are best-effort */ }
  }, []);
  useEffect(() => { fetchCallsRef.current = fetchCalls; }, [fetchCalls]);

  useEffect(() => {
    if (selectedRoom) {
      // The messages GET bumps lastReadAt server-side — refresh rooms AFTER it
      // completes so the unread badge clears immediately instead of waiting
      // for the 20s poll.
      fetchMessages(selectedRoom.id).then(() => fetchRooms());
      fetchCalls(selectedRoom.id);
    }
  }, [selectedRoom, fetchMessages, fetchRooms, fetchCalls]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // ─── Task 121: deep-link support — /collaboration/chat?room=<id> ────
  // Also restores the last open conversation after a page refresh so history
  // stays consistent (bug: refresh dropped the selected room entirely).
  useEffect(() => {
    if (loadingRooms || selectedRoom) return;
    const urlRoomId = new URLSearchParams(window.location.search).get('room');
    const savedRoomId = typeof window !== 'undefined' ? sessionStorage.getItem('chat_selected_room') : null;
    const roomId = urlRoomId || savedRoomId;
    if (!roomId) return;
    const target = rooms.find(r => r.id === roomId);
    if (target) {
      setSelectedRoom(target);
      if (urlRoomId) window.history.replaceState({}, '', window.location.pathname);
    } else if (savedRoomId) {
      // Room no longer exists / not a member anymore — stop trying to restore.
      sessionStorage.removeItem('chat_selected_room');
    }
  }, [rooms, loadingRooms, selectedRoom]);

  // Persist the open conversation id so a refresh re-opens it.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (selectedRoom) sessionStorage.setItem('chat_selected_room', selectedRoom.id);
    else sessionStorage.removeItem('chat_selected_room');
  }, [selectedRoom]);

  // ─── Task 121: pick + read a file as a base64 data URL ──────────────
  const handleFilesPicked = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 5);
    for (const f of files) {
      if (f.size > 4 * 1024 * 1024) {
        toast.error(`"${f.name}" exceeds the 4 MB attachment limit`);
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!dataUrl) return;
        setPendingAttachments(prev => [...prev, { name: f.name, mimeType: f.type || 'application/octet-stream', sizeBytes: f.size, dataUrl }].slice(0, 5));
      };
      reader.readAsDataURL(f);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // Emoji insertion at the caret (bug: emojis were always appended to the
  // end of the message, ignoring where the user was typing).
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const insertEmojiAtCursor = (emoji: string) => {
    const el = composerInputRef.current;
    if (!el) {
      setNewMessage(prev => prev + emoji);
      return;
    }
    const start = el.selectionStart ?? newMessage.length;
    const end = el.selectionEnd ?? newMessage.length;
    const next = newMessage.slice(0, start) + emoji + newMessage.slice(end);
    setNewMessage(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + emoji.length;
      el.setSelectionRange(caret, caret);
    });
  };

  // ─── Send Message ──────────────────────────────
  const handleSendMessage = async () => {
    if (!selectedRoom) return;
    const text = newMessage.trim();
    if (!text && pendingAttachments.length === 0) return;
    // Spec: the sender's typing status clears IMMEDIATELY when a message
    // is sent (also enforced server-side on the message:new broadcast, so
    // even a killed tab cannot leave “typing…” behind).
    stopOwnTyping(selectedRoom.id);
    setSendingMessage(true);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${selectedRoom.id}/messages`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          body: text || pendingAttachments.map(a => `📎 ${a.name}`).join('\n'),
          attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
          parentMessageId: replyToMessage?.id || undefined,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      setNewMessage('');
      setPendingAttachments([]);
      setShowEmoji(false);
      setReplyToMessage(null);
      fetchMessages(selectedRoom.id);
      fetchRooms(); // Refresh unread counts
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to send');
    } finally {
      setSendingMessage(false);
    }
  };

  // ─── Create New Chat Room ──────────────────────
  const handleCreateRoom = async () => {
    if (newChatMembers.length === 0) {
      toast.error('Select at least one member');
      return;
    }
    try {
      const r = await fetch('/api/collaboration/chat/rooms', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          name: newChatType === 'group' ? (newChatName || 'Group Chat') : undefined,
          roomType: newChatType,
          memberIds: newChatMembers,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');

      if (d.alreadyExisted) {
        toast.success('Direct chat already exists — opened existing room');
      } else {
        toast.success(`${newChatType === 'direct' ? 'Direct' : 'Group'} chat created`);
      }

      setShowNewChatModal(false);
      setNewChatMembers([]);
      setNewChatName('');
      setNewChatType('direct');
      fetchRooms();
      if (d.room) setSelectedRoom(d.room);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to create room');
    }
  };

  // ─── Add Members to an Existing Group Chat (Task 120) ──
  const handleAddMembers = async () => {
    if (!selectedRoom || addMemberIds.length === 0) {
      toast.error('Select at least one person to add');
      return;
    }
    setAddingMembers(true);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${selectedRoom.id}/members`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ memberIds: addMemberIds }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      const skippedNote = d.skipped?.length ? ` · ${d.skipped.length} skipped` : '';
      toast.success(`${d.added ?? addMemberIds.length} member(s) added${skippedNote}`);
      setShowAddMembersModal(false);
      setAddMemberIds([]);
      // One rooms refresh; the server also broadcasts room:members-updated so
      // other members' lists update instantly.
      await fetchRooms();
      const refreshed = await fetch(`/api/collaboration/chat/rooms${scopeQuery() ? `?${scopeQuery()}` : ''}`, { headers: getAuthHeaders() });
      if (refreshed.ok) {
        const jd = await refreshed.json();
        const again = (jd.rooms || []).find((x: ChatRoom) => x.id === selectedRoom.id);
        if (again) setSelectedRoom(again);
      }
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to add members');
    } finally {
      setAddingMembers(false);
    }
  };

  // ─── Task 122: Rename / Delete the selected chat ─
  const openRename = () => {
    if (!selectedRoom) return;
    setRenameValue(selectedRoom.name || '');
    setShowRoomMenu(false);
    setShowRenameModal(true);
  };

  const handleRenameRoom = async () => {
    if (!selectedRoom) return;
    const name = renameValue.trim();
    if (!name) {
      toast.error('Group name cannot be empty');
      return;
    }
    setRoomActionBusy(true);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${selectedRoom.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ name }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      toast.success('Chat renamed');
      setShowRenameModal(false);
      await fetchRooms();
      setSelectedRoom(prev => (prev && prev.id === selectedRoom.id ? { ...prev, name } : prev));
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to rename');
    } finally {
      setRoomActionBusy(false);
    }
  };

  const handleDeleteRoom = async (room?: ChatRoom) => {
    const target = room || selectedRoom;
    if (!target) return;
    const direct = target.roomType === 'direct';
    const ok = direct
      ? window.confirm('Delete this direct chat? It disappears from your chat list (the other participant keeps it, and the Super Admin retains the history for safety).')
      : window.confirm('Delete this chat for EVERYONE? Messages stay retained in the audit archive (Super Admin → Deleted Chat History), but members lose access to the conversation.');
    if (!ok) return;
    setRoomActionBusy(true);
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${target.id}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      toast.success(d.scope === 'self' ? 'Direct chat deleted' : 'Group chat deleted — history retained for audit');
      setShowRoomMenu(false);
      setOpenListMenu(null);
      if (!room || selectedRoom?.id === room.id) setSelectedRoom(null);
      fetchRooms();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to delete chat');
    } finally {
      setRoomActionBusy(false);
    }
  };

  // ─── Edit Message ──────────────────────────────
  const handleEditMessage = async (messageId: string) => {
    const text = editValue.trim();
    if (!text) {
      toast.error('Message cannot be empty');
      return;
    }
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${selectedRoom?.id}/messages/${messageId}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ body: text }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      setEditingMessageId(null);
      setEditValue('');
      if (selectedRoom) fetchMessages(selectedRoom.id);
      toast.success('Message edited');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to edit message');
    }
  };

  // ─── Delete Message (soft delete) ──────────────
  const handleDeleteMessage = async (messageId: string) => {
    if (!window.confirm('Delete this message? It will be removed for everyone.')) return;
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${selectedRoom?.id}/messages/${messageId}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      if (selectedRoom) fetchMessages(selectedRoom.id);
      toast.success('Message deleted');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to delete message');
    }
  };

  // ─── Forward Message ───────────────────────────
  const handleForwardMessage = async () => {
    if (!forwardMessageId || forwardRecipients.length === 0) {
      toast.error('Select at least one recipient');
      return;
    }
    setForwarding(true);
    try {
      const r = await fetch('/api/collaboration/chat/forward', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ messageId: forwardMessageId, recipientIds: forwardRecipients }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Failed');
      // Surface per-recipient failures instead of reporting a silent
      // "0 forwarded" (text/image forwards looked broken because of this).
      const errs = Array.isArray(d.errors) ? d.errors : [];
      if (errs.length > 0) {
        for (const err of errs.slice(0, 3)) {
          toast.error(`1 recipient failed: ${err.error || 'unknown error'}`);
        }
        if (errs.length > 3) toast.error(`+${errs.length - 3} more recipient(s) failed`);
      }
      if ((d.forwarded ?? 0) > 0) {
        toast.success(`Message forwarded to ${d.forwarded} recipient(s)${errs.length ? ` · ${errs.length} failed` : ''}`);
      }
      setShowForwardModal(false);
      setForwardMessageId(null);
      setForwardRecipients([]);
      fetchRooms(); // refresh rooms list (new chats may have been created)
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to forward message');
    } finally {
      setForwarding(false);
    }
  };

  // ─── Block / Unblock User ─────────────────────
  const fetchBlockedUsers = useCallback(async () => {
    try {
      const r = await fetch('/api/collaboration/chat/block', { headers: getAuthHeaders() });
      const d = await r.json();
      if (r.ok && Array.isArray(d.blocked)) {
        setBlockedUserIds(new Set(d.blocked.map((u: { id: string }) => u.id)));
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { fetchBlockedUsers(); }, [fetchBlockedUsers]);

  const handleBlockUser = async (employeeId: string) => {
    if (!window.confirm('Block this person? They will not be able to send you messages.')) return;
    try {
      const r = await fetch('/api/collaboration/chat/block', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ blockedId: employeeId }),
      });
      if (!r.ok) throw new Error('Failed');
      setBlockedUserIds(prev => { const next = new Set(prev); next.add(employeeId); return next; });
      toast.success('User blocked');
    } catch { toast.error('Failed to block user'); }
  };

  const handleUnblockUser = async (employeeId: string) => {
    try {
      const r = await fetch(`/api/collaboration/chat/block?blockedId=${employeeId}`, {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });
      if (!r.ok) throw new Error('Failed');
      setBlockedUserIds(prev => { const next = new Set(prev); next.delete(employeeId); return next; });
      toast.success('User unblocked');
    } catch { toast.error('Failed to unblock user'); }
  };

  // ─── Toggle AI Agent ───────────────────────────
  const handleToggleAIAgent = async () => {
    if (!selectedRoom) return;
    const newValue = !selectedRoom.aiAgentEnabled;
    try {
      const r = await fetch(`/api/collaboration/chat/rooms/${selectedRoom.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ aiAgentEnabled: newValue }),
      });
      if (!r.ok) throw new Error('Failed');
      setSelectedRoom(prev => prev ? { ...prev, aiAgentEnabled: newValue } : null);
      toast.success(newValue ? 'AI Agent enabled — it will respond to messages in this chat' : 'AI Agent disabled');
    } catch { toast.error('Failed to toggle AI Agent'); }
  };

  // ─── Format last seen ──────────────────────────
  const formatLastSeen = (lastSeenAt?: string | null) => {
    if (!lastSeenAt) return 'Offline';
    const d = new Date(lastSeenAt);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const isYesterday = d.toDateString() === new Date(now.getTime() - 86400000).toDateString();
    const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    if (isToday) return `Last seen Today, ${time}`;
    if (isYesterday) return `Last seen Yesterday, ${time}`;
    return `Last seen ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
  };

  // ─── Copy message ──────────────────────────────
  const handleCopyMessage = (text: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text).then(() => {
        toast.success('Message copied');
      }).catch(() => toast.error('Failed to copy'));
    }
  };

  // ─── Toggle reaction ───────────────────────────
  const handleReactionToggle = async (messageId: string, emoji: string) => {
    if (!selectedRoom) return;
    // Optimistic update
    setMessageReactions(prev => {
      const next = new Map(prev);
      const existing = next.get(messageId) || [];
      const mine = existing.find(r => r.emoji === emoji && r.userId === myEmployeeId);
      if (mine) {
        next.set(messageId, existing.filter(r => !(r.emoji === emoji && r.userId === myEmployeeId)));
      } else {
        next.set(messageId, [...existing, { emoji, userId: myEmployeeId }]);
      }
      return next;
    });
    // Call API
    try {
      await fetch('/api/collaboration/chat/reactions', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ messageId, roomId: selectedRoom.id, emoji }),
      });
    } catch { /* best-effort */ }
  };

  // ─── View profile ──────────────────────────────
  const handleViewProfile = (employeeId: string) => {
    if (!selectedRoom) return;
    // Try to find in room members first
    const member = selectedRoom.members.find(m => m.userId === employeeId);
    if (member?.employee) {
      setProfileEmployee({
        ...member.employee,
        lastSeenAt: lastSeenMap.get(employeeId) || member.employee.lastSeenAt || null,
      });
      setShowProfileModal(true);
      setShowRoomMenu(false);
      return;
    }
    // Try to find in message senders (for group chats where the person may not be a current member)
    const msgSender = messages.find(m => m.sender.id === employeeId)?.sender;
    if (msgSender) {
      setProfileEmployee({
        id: msgSender.id,
        firstName: msgSender.firstName,
        lastName: msgSender.lastName,
        avatar: msgSender.avatar,
        photoVersion: msgSender.photoVersion,
        email: msgSender.email,
        status: undefined,
        lastSeenAt: lastSeenMap.get(employeeId) || null,
      });
      setShowProfileModal(true);
      setShowRoomMenu(false);
    }
  };

  // ─── Message Search ────────────────────────────
  // Message search — debounced (300ms) and guarded against out-of-order
  // responses; errors surface instead of silently rendering "no results".
  const searchRequestIdRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleMessageSearch = useCallback((q: string) => {
    setMessageSearchQuery(q);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (q.trim().length < 1) {
      setMessageSearchResults([]);
      setSearchingMessages(false);
      return;
    }
    setSearchingMessages(true);
    searchTimerRef.current = setTimeout(async () => {
      const requestId = ++searchRequestIdRef.current;
      try {
        const r = await fetch(`/api/collaboration/chat/search?q=${encodeURIComponent(q)}&limit=20`, { headers: getAuthHeaders() });
        const d = await r.json();
        if (requestId !== searchRequestIdRef.current) return; // stale response
        if (!r.ok) throw new Error(d.error || 'Search failed');
        setMessageSearchResults(d.results || []);
      } catch (e: unknown) {
        if (requestId === searchRequestIdRef.current) {
          toast.error(e instanceof Error ? e.message : 'Message search failed');
          setMessageSearchResults([]);
        }
      } finally {
        if (requestId === searchRequestIdRef.current) setSearchingMessages(false);
      }
    }, 300);
  }, []);

  // ─── In-conversation search (main chat panel) ────
  // The header magnifier searches the OPEN conversation only — debounced,
  // stale-response guarded, with jump-to-message: matches that fall outside
  // the newest-100 window page older history in until the target is loaded.
  const messagesRef = useRef<ChatMessage[]>([]);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  const nextCursorRef = useRef<string | null>(null);
  useEffect(() => { nextCursorRef.current = nextCursor; }, [nextCursor]);

  // Scroll the target message into view and flash a highlight ring.
  const flashHighlight = useCallback((messageId: string) => {
    requestAnimationFrame(() => {
      const el = scrollContainerRef.current?.querySelector(`[data-message-id="${messageId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    setHighlightMessageId(messageId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightMessageId(null), 4000);
  }, []);

  // Jump to any message in this room — if it is older than the loaded window,
  // walk history pages (cursor pagination) until it is rendered, then scroll.
  const jumpToMessage = useCallback(async (messageId: string) => {
    const roomId = selectedRoomRef.current?.id;
    if (!roomId) return;
    let found = messagesRef.current.some(m => m.id === messageId);
    let guard = 0;
    while (!found && nextCursorRef.current && guard < 25) {
      const cursor = nextCursorRef.current;
      try {
        const r = await fetch(`/api/collaboration/chat/rooms/${roomId}/messages?limit=100&cursor=${encodeURIComponent(cursor)}${scopeQuery() ? `&${scopeQuery()}` : ''}`, { headers: getAuthHeaders() });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Failed');
        if (selectedRoomRef.current?.id !== roomId) return; // room switched mid-jump
        const older: ChatMessage[] = d.messages || [];
        setMessages(prev => {
          const existing = new Set(prev.map(m => m.id));
          return [...older.filter(m => !existing.has(m.id)), ...prev];
        });
        nextCursorRef.current = d.nextCursor || null;
        setNextCursor(d.nextCursor || null);
        hydrateHistory(d);
        found = older.some(m => m.id === messageId);
        guard++;
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : 'Could not load history');
        return;
      }
    }
    if (!found) {
      toast('This message is no longer available');
      return;
    }
    flashHighlight(messageId);
  }, [hydrateHistory, scopeQuery, flashHighlight]);

  // ─── Polling: refresh rooms every 20s ──
  useEffect(() => {
    const interval = setInterval(() => {
      fetchRooms();
    }, 20000);
    return () => clearInterval(interval);
  }, [fetchRooms]);

  // ─── Poll for new messages in the current room every 20s ──
  useEffect(() => {
    if (!selectedRoom) return;
    const interval = setInterval(() => {
      fetchMessages(selectedRoom.id);
    }, 20000);
    return () => clearInterval(interval);
  }, [selectedRoom, fetchMessages]);

  // ─── Get room display name ─────────────────────
  const getRoomName = (room: ChatRoom) => {
    if (room.name) return room.name;
    if (room.roomType === 'direct') {
      // Find the OTHER member (not me) and use their employee details
      const otherMember = room.members.find(m => m.userId !== myEmployeeId);
      if (otherMember?.employee) {
        return `${otherMember.employee.firstName} ${otherMember.employee.lastName}`.trim();
      }
      return 'Direct Chat';
    }
    return 'Group Chat';
  };

  // ─── Get the other member's employee data (for avatar, presence, calls) ──
  const getOtherMember = (room: ChatRoom) => {
    if (room.roomType !== 'direct') return null;
    return room.members.find(m => m.userId !== myEmployeeId) || null;
  };

  // ─── Was my message seen by the other member? ───
  // PERSISTED receipts first (hydrated from the messages GET response and
  // kept live by socket message:read events), then a best-effort presence
  // proxy: the other member's lastSeenAt >= message.createdAt.
  const isMessageRead = (msg: ChatMessage): boolean => {
    if (readMessageIds.has(msg.id)) return true;
    if (!selectedRoom) return false;
    const otherMembers = selectedRoom.members.filter(m => m.userId !== myEmployeeId);
    for (const m of otherMembers) {
      const seenAt = lastSeenMap.get(m.userId);
      if (seenAt && new Date(msg.createdAt).getTime() <= new Date(seenAt).getTime()) return true;
    }
    return false; // Delivered (double gray tick), not yet seen
  };

  // ─── Track online users (from real-time presence) ──
  // Local set fed by THIS page's socket handlers + the global presenceStore
  // (fed by PresenceBridge in the dashboard layout). OR-ing both means the
  // chat list never misses a presence flip even if this page's socket is
  // briefly disconnected while the bridge's socket is fine.
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(new Set());
  const presenceMap = usePresenceStore((s) => s.online);
  const isUserOnline = useCallback(
    (employeeId: string | null | undefined) =>
      Boolean(employeeId && (onlineUsers.has(employeeId) || presenceMap[employeeId])),
    [onlineUsers, presenceMap],
  );

  const getRoomIcon = (room: ChatRoom) => {
    if (room.roomType === 'direct') return <TbMessageCircle className="w-5 h-5" />;
    if (room.roomType === 'announcement') return <TbGlobe className="w-5 h-5" />;
    if (room.roomType === 'project') return <TbHash className="w-5 h-5" />;
    return <TbUsers className="w-5 h-5" />;
  };

  const formatTime = (dateStr: string) => {
    const d = new Date(dateStr);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    if (isToday) return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  };

  const filteredRooms = rooms.filter(r => {
    if (chatFilter === 'groups' && !isGroupish(r.roomType)) return false;
    if (chatFilter === 'direct' && r.roomType !== 'direct') return false;
    if (!roomSearch) return true;
    const q = roomSearch.toLowerCase();
    // Match the conversation name OR any member's name/email, so a colleague
    // can be found even inside a group they are a member of.
    const name = getRoomName(r).toLowerCase();
    if (name.includes(q)) return true;
    return r.members.some(m => {
      const emp = m.employee;
      if (!emp) return false;
      const full = `${emp.firstName} ${emp.lastName}`.toLowerCase();
      return full.includes(q) || (emp.email || '').toLowerCase().includes(q);
    });
  });

  // ─── Build the message stream — Jobie bubble style ──
  // Chat messages and MiroTalk calls share ONE timeline: call logs render as
  // compact chips (missed / declined / ended + duration) in chronological
  // order, exactly like a missed-call notice in the conversation itself.
  const messageRows: ReactNode[] = [];
  let prevDayKey = '';
  const timeline: Array<{ kind: 'message'; at: number; msg: ChatMessage } | { kind: 'call'; at: number; call: CallLogEntry }> = [
    ...messages.map(msg => ({ kind: 'message' as const, at: new Date(msg.createdAt).getTime(), msg })),
    ...callLogs.map(call => ({ kind: 'call' as const, at: new Date(call.startedAt).getTime(), call })),
  ].sort((a, b) => a.at - b.at);
  timeline.forEach(item => {
    if (item.kind === 'call') {
      const call = item.call;
      const dayKey = new Date(call.startedAt).toDateString();
      if (dayKey !== prevDayKey) {
        prevDayKey = dayKey;
        messageRows.push(
          <div key={`sep-call-${call.id}`} className="mx-auto my-3 text-center text-xs text-[#8A8A98]">
            {dayLabel(call.startedAt)}
          </div>,
        );
      }
      const isOutgoing = call.initiatorId === myEmployeeId;
      const bad = call.status === 'missed' || call.status === 'rejected' || call.status === 'failed';
      const inProgress = call.status === 'answered' || call.status === 'initiated';
      const dur = call.durationSec || 0;
      const durText = dur > 0
        ? `${Math.floor(dur / 60) > 0 ? `${Math.floor(dur / 60)}m ` : ''}${dur % 60}s`
        : '';
      messageRows.push(
        <div key={`call-${call.id}`} className="mx-auto my-1.5 flex w-fit max-w-[85%] items-center gap-2.5 rounded-xl border border-[#EEEFF4] bg-white px-3.5 py-2 shadow-sm">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${bad ? 'bg-red-50 text-red-500' : 'bg-[#EDE9FB] text-[#5B3FD4]'}`}>
            {call.callType === 'video' ? <TbVideo className="h-4 w-4" /> : <TbPhone className="h-4 w-4" />}
          </span>
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-medium text-[#1B1D21]">
              {isOutgoing ? <TbPhoneOutgoing className="h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" /> : <TbPhoneIncoming className="h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" />}
              {call.callType === 'video' ? 'Video call' : 'Audio call'}
              {call.initiator && (
                <span className="truncate text-xs font-normal text-[#6E7079]">· {call.initiator.firstName} {call.initiator.lastName}</span>
              )}
            </p>
            <p className={`text-xs ${bad ? 'text-red-500' : 'text-[#6E7079]'}`}>
              {bad ? (call.status === 'missed' ? 'Missed' : call.status === 'rejected' ? 'Declined' : 'Failed') : inProgress ? 'In progress' : 'Ended'}
              {durText ? ` · ${durText}` : ''} · {formatTime(call.startedAt)}
            </p>
          </div>
        </div>,
      );
      return;
    }
    const msg = item.msg;
    const isOwn = msg.senderId === myEmployeeId;
    const atts = parseAttachments(msg.attachments);
    const dayKey = new Date(msg.createdAt).toDateString();
    if (dayKey !== prevDayKey) {
      prevDayKey = dayKey;
      messageRows.push(
        <div key={`sep-${msg.id}`} className="mx-auto my-3 text-center text-xs text-[#8A8A98]">
          {dayLabel(msg.createdAt)}
        </div>,
      );
    }

    if (isOwn) {
      // ── Sent — right aligned, purple bubble, white text ──
      messageRows.push(
        <div
          key={msg.id}
          data-message-id={msg.id}
          className={`group relative flex justify-end px-4 transition-colors duration-500 ${highlightMessageId === msg.id ? 'rounded-xl bg-[#EDE9FB]/80 ring-2 ring-inset ring-[#5B3FD4]/50' : ''}`}
        >
          <div className="flex max-w-[75%] flex-col items-end">
            {/* Hover actions */}
            {!editingMessageId && (
              <div className="absolute -top-3 right-4 z-10 flex items-center gap-0.5 rounded-lg border border-[#EDEBE9] bg-white py-0.5 opacity-0 shadow-md transition-opacity group-hover:opacity-100">
                <button type="button" title="Like" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => handleReactionToggle(msg.id, '👍')}>👍</button>
                <button type="button" title="Heart" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => handleReactionToggle(msg.id, '❤️')}>❤️</button>
                <button type="button" title="Reply" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => setReplyToMessage(msg)}><TbCornerUpLeft className="h-4 w-4" /></button>
                <button type="button" title="Copy" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => handleCopyMessage(msg.body)}><TbCopy className="h-4 w-4" /></button>
                <button type="button" title="Forward" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => { setForwardMessageId(msg.id); setForwardRecipients([]); setShowForwardModal(true); fetchEmployees(); }}><TbMailForward className="h-4 w-4" /></button>
                <button type="button" title="Edit" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => { setEditingMessageId(msg.id); setEditValue(msg.body); }}><TbEdit className="h-4 w-4" /></button>
                <button type="button" title="Delete" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#FDE7E9] hover:text-red-600" onClick={() => handleDeleteMessage(msg.id)}><TbTrash className="h-4 w-4" /></button>
              </div>
            )}
            {/* Purple bubble — double-click opens the message info popup */}
            <div
              className="cursor-pointer rounded-[10px] bg-[#5B3FD4] px-4 py-2.5 text-sm text-white shadow-sm"
              onDoubleClick={() => setMsgInfoFor(msg)}
              title="Double-click for message info"
            >
              {atts.length > 0 && (
                <div className="mb-1.5 space-y-1">
                  {atts.map((a, i) => (
                    <div key={`${msg.id}-att-${i}`} className="flex items-center gap-2 rounded-lg bg-white/15 px-2 py-1.5 text-xs text-white">
                      <TbFileText className="h-3.5 w-3.5 shrink-0" />
                      {a.dataUrl ? <a href={a.dataUrl} download={a.name} className="truncate underline text-white" title="Download">{a.name}</a> : <span className="truncate">{a.name}</span>}
                      <span className="ml-auto shrink-0 text-white/70">{formatBytes(a.sizeBytes)}</span>
                    </div>
                  ))}
                </div>
              )}
              {editingMessageId === msg.id ? (
                <div className="flex flex-col gap-1.5">
                  <textarea value={editValue} onChange={e => setEditValue(e.target.value)} autoFocus onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleEditMessage(msg.id); } if (e.key === 'Escape') { setEditingMessageId(null); setEditValue(''); } }} className="w-full resize-none rounded-lg border border-white/30 bg-white px-2 py-1.5 text-sm text-[#1B1D21] focus:outline-none" rows={2} />
                  <div className="flex items-center justify-end gap-1.5">
                    <button type="button" onClick={() => { setEditingMessageId(null); setEditValue(''); }} className="rounded-lg px-2 py-1 text-xs text-white/80 hover:bg-white/10">Cancel</button>
                    <button type="button" onClick={() => handleEditMessage(msg.id)} className="rounded-lg bg-white px-3 py-1 text-xs font-medium text-[#5B3FD4] hover:bg-white/90">Save</button>
                  </div>
                </div>
              ) : (
                <p className="whitespace-pre-wrap break-words">{msg.body}</p>
              )}
            </div>
            {/* Timestamp + read receipt */}
            {!editingMessageId && (
              <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[#8A8A98]">
                {formatTime(msg.createdAt)}
                {msg.isEdited && <span className="italic">edited</span>}
                {(() => {
                  // WhatsApp-style receipts: every rendered own message has
                  // already reached the server → Delivered (double gray
                  // tick). It turns BLUE as soon as any other member's read
                  // receipt exists (persisted receipt, socket event, or
                  // last-seen presence fallback).
                  const isRead = readMessageIds.has(msg.id) || isMessageRead(msg);
                  if (isRead) return <TbChecks className="h-3.5 w-3.5 text-[#38BDF8]" title="Seen" />;
                  return <TbChecks className="h-3.5 w-3.5 text-[#8A8A98]" title="Delivered" />;
                })()}
                {msg.dlpStatus === 'flagged' && <TbAlertCircle className="h-3 w-3 text-amber-500" title="Flagged by DLP" />}
              </div>
            )}
            {/* Reactions */}
            {(() => {
              const reactions = messageReactions.get(msg.id) || [];
              if (reactions.length === 0) return null;
              const grouped = new Map<string, number>();
              for (const r of reactions) grouped.set(r.emoji, (grouped.get(r.emoji) || 0) + 1);
              return (
                <div className="mt-1 flex flex-wrap gap-1">
                  {Array.from(grouped.entries()).map(([emoji, count]) => (
                    <button key={emoji} onClick={() => handleReactionToggle(msg.id, emoji)} className="flex items-center gap-1 rounded-full border border-[#EEEFF4] bg-[#E9E9EE] px-2 py-0.5 text-xs hover:border-[#5B3FD4]">
                      <span>{emoji}</span><span className="text-[#6E7079]">{count}</span>
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>,
      );
    } else {
      // ── Received — left aligned, gray bubble, avatar + sender name ──
      messageRows.push(
        <div
          key={msg.id}
          data-message-id={msg.id}
          className={`group relative flex items-end gap-2 px-4 transition-colors duration-500 ${highlightMessageId === msg.id ? 'rounded-xl bg-[#EDE9FB]/80 ring-2 ring-inset ring-[#5B3FD4]/50' : ''}`}
        >
          {/* Hover actions */}
          {!editingMessageId && (
            <div className="absolute -top-3 left-12 z-10 flex items-center gap-0.5 rounded-lg border border-[#EDEBE9] bg-white py-0.5 opacity-0 shadow-md transition-opacity group-hover:opacity-100">
              <button type="button" title="Like" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => handleReactionToggle(msg.id, '👍')}>👍</button>
              <button type="button" title="Heart" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => handleReactionToggle(msg.id, '❤️')}>❤️</button>
              <button type="button" title="Reply" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => setReplyToMessage(msg)}><TbCornerUpLeft className="h-4 w-4" /></button>
              <button type="button" title="Copy" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => handleCopyMessage(msg.body)}><TbCopy className="h-4 w-4" /></button>
              <button type="button" title="Forward" className="rounded-md p-1.5 text-[#6E7079] hover:bg-[#E9E9EE] hover:text-[#5B3FD4]" onClick={() => { setForwardMessageId(msg.id); setForwardRecipients([]); setShowForwardModal(true); fetchEmployees(); }}><TbMailForward className="h-4 w-4" /></button>
            </div>
          )}
          {/* Avatar — clickable to view profile. Shows the sender's real
              HRMS profile photo (or initials when none uploaded); outgoing
              messages keep the clean no-photo layout. */}
          <div className="cursor-pointer" onClick={() => handleViewProfile(msg.senderId)}>
            <ChatAvatar
              employeeId={msg.senderId}
              photo={msg.sender?.avatar}
              photoVersion={msg.sender?.photoVersion}
              name={`${msg.sender.firstName} ${msg.sender.lastName}`.trim()}
              className="h-9 w-9 rounded-full"
              initialsClassName="text-xs"
              seed={msg.senderId}
            />
          </div>
          {/* Gray bubble */}
          <div className="flex max-w-[75%] flex-col items-start">
            {/* Sender name */}
            <p className="mb-0.5 text-xs font-semibold text-[#5B3FD4]">{msg.sender.firstName} {msg.sender.lastName}</p>
            {/* Double-click also confirms the read receipt for the sender */}
            <div
              className="cursor-pointer rounded-[10px] bg-[#E9E9EE] px-4 py-2.5 text-sm text-[#1A1A1A] shadow-sm"
              onDoubleClick={() => setMsgInfoFor(msg)}
              title="Double-click for message info"
            >
              {atts.length > 0 && (
                <div className="mb-1.5 space-y-1">
                  {atts.map((a, i) => (
                    <div key={`${msg.id}-att-${i}`} className="flex items-center gap-2 rounded-lg border border-[#EEEFF4] bg-white px-2 py-1.5 text-xs text-[#1A1A1A]">
                      <TbFileText className="h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" />
                      {a.dataUrl ? <a href={a.dataUrl} download={a.name} className="truncate underline text-[#5B3FD4]" title="Download">{a.name}</a> : <span className="truncate">{a.name}</span>}
                      <span className="ml-auto shrink-0 text-[#8A8A98]">{formatBytes(a.sizeBytes)}</span>
                    </div>
                  ))}
                </div>
              )}
              <p className="whitespace-pre-wrap break-words">{msg.body}</p>
            </div>
            {/* Timestamp */}
            <div className="mt-0.5 flex items-center gap-1 text-[10px] text-[#8A8A98]">
              {formatTime(msg.createdAt)}
              {msg.isEdited && <span className="italic">edited</span>}
              {msg.dlpStatus === 'flagged' && <TbAlertCircle className="h-3 w-3 text-amber-500" title="Flagged by DLP" />}
            </div>
            {/* Reactions */}
            {(() => {
              const reactions = messageReactions.get(msg.id) || [];
              if (reactions.length === 0) return null;
              const grouped = new Map<string, number>();
              for (const r of reactions) grouped.set(r.emoji, (grouped.get(r.emoji) || 0) + 1);
              return (
                <div className="mt-1 flex flex-wrap gap-1">
                  {Array.from(grouped.entries()).map(([emoji, count]) => (
                    <button key={emoji} onClick={() => handleReactionToggle(msg.id, emoji)} className="flex items-center gap-1 rounded-full border border-[#EEEFF4] bg-[#E9E9EE] px-2 py-0.5 text-xs hover:border-[#5B3FD4]">
                      <span>{emoji}</span><span className="text-[#6E7079]">{count}</span>
                    </button>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>,
      );
    }
  });

  return (
    <div className="space-y-4">
      {/* ─── Breadcrumb Bar ─── */}
      <div>
        <h2 className="mb-1 text-2xl font-bold text-[#1B1D21]">Chat</h2>
        <nav aria-label="breadcrumb" className="flex items-center gap-1.5 text-sm text-[#6E7079]">
          <button onClick={() => router.push('/')} className="flex items-center gap-1 transition-colors hover:text-[#5B3FD4]" aria-label="Home">
            <TbHome className="h-4 w-4" />
          </button>
          <TbChevronRight className="h-3.5 w-3.5 text-slate-400" />
          <span>Collaboration</span>
          <TbChevronRight className="h-3.5 w-3.5 text-slate-400" />
          <span className="font-medium text-[#1B1D21]">Chat</span>
        </nav>
      </div>

      {/* ─── Chat Wrapper — single continuous panel (Teams style) ─── */}
      <div className="flex h-[calc(100vh-190px)] min-h-[560px] overflow-hidden rounded-xl border border-[#EEEFF4] bg-white shadow-sm">
        {/* ═══ LEFT: Chat list ═══ */}
        <aside className={`${selectedRoom ? 'hidden lg:flex' : 'flex'} w-full shrink-0 flex-col border-r border-[#EEEFF4] bg-[#F5F6FA] lg:w-96 lg:max-w-[24rem]`}>
          {/* Tabs row — Chats / Groups / Direct + Search toggle */}
          <div className="flex items-center gap-6 border-b border-[#EEEFF4] px-5 pt-4">
            {CHAT_FILTERS.map(f => (
              <button
                key={f.value}
                onClick={() => { setChatFilter(f.value); setShowMessageSearch(false); }}
                className={`relative pb-3 text-sm font-medium transition-colors ${
                  !showMessageSearch && chatFilter === f.value ? 'text-[#5B3FD4]' : 'text-[#6E7079] hover:text-[#1B1D21]'
                }`}
              >
                {f.label}
                {!showMessageSearch && chatFilter === f.value && <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#5B3FD4]" />}
              </button>
            ))}
            <button
              onClick={() => setShowMessageSearch(v => !v)}
              className={`ml-auto pb-3 text-sm font-medium transition-colors ${showMessageSearch ? 'text-[#5B3FD4]' : 'text-[#6E7079] hover:text-[#1B1D21]'}`}
              title="Search messages"
            >
              <TbSearch className="h-4 w-4" />
            </button>
          </div>

          {/* Message Search bar (toggle) */}
          {showMessageSearch && (
            <div className="px-4 py-3 border-b border-[#EEEFF4]">
              <div className="relative">
                <TbSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
                <input
                  type="text"
                  value={messageSearchQuery}
                  onChange={e => handleMessageSearch(e.target.value)}
                  placeholder="Search messages..."
                  autoFocus
                  className="w-full rounded-xl border border-[#5B3FD4]/30 bg-[#F9FAFB] py-2.5 pl-9 pr-3 text-sm text-[#1B1D21] placeholder:text-[#9CA3AF] focus:border-[#5B3FD4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
                />
              </div>
              {searchingMessages && <p className="mt-1.5 text-xs text-[#9CA3AF]">Searching...</p>}
              {!searchingMessages && messageSearchQuery && messageSearchResults.length === 0 && (
                <p className="mt-1.5 text-xs text-[#9CA3AF]">No messages found</p>
              )}
              {messageSearchResults.length > 0 && (
                <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-[#EEEFF4]">
                  {messageSearchResults.map(r => (
                    <button
                      key={r.messageId}
                      onClick={() => {
                        const room = rooms.find(rm => rm.id === r.roomId);
                        if (room) {
                          setSelectedRoom(room);
                          setShowMessageSearch(false);
                          setMessageSearchQuery('');
                          setMessageSearchResults([]);
                        } else {
                          // The room exists (server returned it) but isn't in
                          // the loaded list yet — refresh and inform the user
                          // instead of doing nothing.
                          toast('Opening conversation…');
                          fetchRoomsRef.current().then(() => {
                            const fresh = roomsRef.current.find(rm => rm.id === r.roomId);
                            if (fresh) setSelectedRoom(fresh);
                            setShowMessageSearch(false);
                            setMessageSearchQuery('');
                            setMessageSearchResults([]);
                          });
                        }
                      }}
                      className="flex w-full flex-col gap-0.5 px-3 py-2 text-left transition-colors hover:bg-[#F5F6FA]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ChatAvatar
                            employeeId={r.senderId}
                            photo={r.senderAvatar}
                            photoVersion={r.senderPhotoVersion}
                            name={r.senderName || 'Unknown'}
                            className="h-5 w-5 rounded-full"
                            initialsClassName="text-[8px]"
                            seed={r.senderId}
                          />
                          <span className="truncate text-xs font-semibold text-[#5B3FD4]">{r.senderName || 'Unknown'}</span>
                        </span>
                        <span className="shrink-0 text-[10px] text-[#9CA3AF]">{formatListTime(r.createdAt)}</span>
                      </div>
                      <p className="truncate text-xs text-[#374151]">{r.body}</p>
                      <span className="text-[10px] text-[#9CA3AF]">{r.roomName || 'Direct chat'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Search */}
          <div className="px-4 py-3">
            <div className="relative">
              <TbSearch className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                type="text"
                value={roomSearch}
                onChange={e => setRoomSearch(e.target.value)}
                placeholder="Search chats…"
                className="w-full rounded-xl border border-[#E9E9F0] bg-[#F9FAFB] py-2.5 pl-9 pr-3 text-sm text-[#1B1D21] placeholder:text-[#9CA3AF] focus:border-[#5B3FD4] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
              />
            </div>
          </div>

          {/* Active now — online colleagues with their real profile photos.
              Derived from rooms the user belongs to; click to view profile. */}
          {(() => {
            const seen = new Set<string>();
            const onlineMembers: Array<{ userId: string; name: string; avatar?: string | null; photoVersion?: string | null }> = [];
            for (const room of rooms) {
              for (const m of room.members || []) {
                if (m.userId === myEmployeeId || seen.has(m.userId) || !isUserOnline(m.userId)) continue;
                seen.add(m.userId);
                onlineMembers.push({
                  userId: m.userId,
                  name: m.employee ? `${m.employee.firstName} ${m.employee.lastName}`.trim() : 'Unknown',
                  avatar: m.employee?.avatar,
                  photoVersion: m.employee?.photoVersion,
                });
              }
            }
            if (onlineMembers.length === 0) return null;
            return (
              <div className="px-4 pb-1">
                <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wide text-[#8A8A98]">
                  Active now ({onlineMembers.length})
                </p>
                <div className="flex flex-wrap gap-2" role="list" aria-label="Online colleagues">
                  {onlineMembers.slice(0, 12).map(m => (
                    <button
                      key={m.userId}
                      type="button"
                      role="listitem"
                      title={m.name}
                      aria-label={`${m.name} — online`}
                      className="rounded-full transition-transform hover:scale-110"
                      onClick={() => handleViewProfile(m.userId)}
                    >
                      <ChatAvatar
                        employeeId={m.userId}
                        photo={m.avatar}
                        photoVersion={m.photoVersion}
                        name={m.name}
                        className="h-9 w-9 rounded-full"
                        initialsClassName="text-xs"
                        seed={m.userId}
                        online
                      />
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Room list */}
          <div className={`flex-1 overflow-y-auto px-2 pb-2 ${SLIM_SCROLLBAR}`}>
            {loadingRooms ? (
              <div className="space-y-2 p-2">
                {[0, 1, 2, 3, 4].map(i => (
                  <div key={i} className="flex animate-pulse items-center gap-3 rounded-xl p-2">
                    <div className="h-12 w-12 shrink-0 rounded-2xl bg-slate-100" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 w-2/3 rounded bg-slate-100" />
                      <div className="h-2.5 w-4/5 rounded bg-slate-50" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredRooms.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#6E7079]">
                <TbMessageCircle className="mx-auto mb-2 h-9 w-9 text-slate-300" />
                No chats yet. Start a new conversation!
              </div>
            ) : (() => {
              // ─── Alphabetical grouping (Jobie style) ───
              const grouped: Record<string, typeof filteredRooms> = {};
              for (const room of filteredRooms) {
                const name = getRoomName(room);
                const letter = name[0]?.toUpperCase() || '#';
                if (!grouped[letter]) grouped[letter] = [];
                grouped[letter].push(room);
              }
              const sortedLetters = Object.keys(grouped).sort();
              return sortedLetters.flatMap(letter => [
                <div key={`letter-${letter}`} className="px-4 pt-3 pb-1 text-xs font-bold text-[#8A8A98]">
                  {letter}
                </div>,
                ...grouped[letter].map(room => {
              const isSelected = selectedRoom?.id === room.id;
              const isDirect = room.roomType === 'direct';
              const isAnnouncement = room.roomType === 'announcement';
              const lastAt = room.messages?.[0]?.createdAt || room.lastMessageAt;
              return (
                <div
                  key={room.id}
                  role="button"
                  tabIndex={0}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => setSelectedRoom(room)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedRoom(room); } }}
                  className={`group relative flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors ${isSelected ? 'bg-[#EDE9FB]' : 'hover:bg-[#F5F6FA]'}`}
                >
                  {/* Avatar */}
                  <div className="relative shrink-0">
                    {isDirect ? (
                      <>
                        <div className="cursor-pointer" onClick={(e) => { e.stopPropagation(); const other = room.members.find(m => m.userId !== myEmployeeId); if (other) handleViewProfile(other.userId); }}>
                          {(() => {
                            const other = room.members.find(m => m.userId !== myEmployeeId);
                            const hasPhoto = !!other?.employee?.avatar;
                            if (hasPhoto || other) {
                              return (
                                <ChatAvatar
                                  employeeId={other?.userId}
                                  photo={other?.employee?.avatar}
                                  photoVersion={other?.employee?.photoVersion}
                                  name={other?.employee ? `${other.employee.firstName} ${other.employee.lastName}`.trim() : getRoomName(room)}
                                  className="h-12 w-12 rounded-2xl"
                                  initialsClassName="text-sm"
                                  seed={room.id}
                                  title={getRoomName(room)}
                                />
                              );
                            }
                            return (
                              <div className={`flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br ${pickGrad(room.id)} text-sm font-bold text-white shadow-sm`}>
                                {initialsOf(getRoomName(room))}
                              </div>
                            );
                          })()}
                        </div>
                        {/* Online/offline presence dot — real status from socket.io */}
                        {(() => {
                          const other = room.members.find(m => m.userId !== myEmployeeId);
                          const isOnline = other ? isUserOnline(other.userId) : false;
                          return (
                            <span
                              className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${isOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`}
                              title={isOnline ? 'Online' : 'Offline'}
                              aria-hidden="true"
                            />
                          );
                        })()}
                      </>
                    ) : (
                      <div className={`flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br text-white shadow-sm ${isAnnouncement ? 'from-[#F59E0B] to-[#EF4444]' : 'from-[#6366F1] to-[#5B3FD4]'}`}>
                        {getRoomIcon(room)}
                      </div>
                    )}
                  </div>
                  {/* Name + preview */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1">
                      <p className="truncate text-sm font-semibold text-[#1B1D21]">{getRoomName(room)}</p>
                      {room.isE2EE && <TbLock className="h-3 w-3 shrink-0 text-[#5B3FD4]" title="End-to-end encrypted" />}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[#6E7079]">{room.messages?.[0]?.body || 'No messages yet'}</p>
                  </div>
                  {/* Time + unread + kebab */}
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {lastAt && <span className="text-[10px] text-[#6E7079]">{formatListTime(lastAt)}</span>}
                    {room.unreadCount > 0 && (
                      <span className={`min-w-[20px] rounded-full px-1.5 text-center text-[10px] font-bold leading-5 text-white ${isSelected ? 'bg-[#EF4444]' : 'bg-[#6366F1]'}`}>
                        {room.unreadCount > 99 ? '99+' : room.unreadCount}
                      </span>
                    )}
                    <div className="relative">
                      <button
                        onClick={e => { e.stopPropagation(); setOpenListMenu(openListMenu === room.id ? null : room.id); setShowRoomMenu(false); }}
                        className="rounded-md p-0.5 text-slate-300 transition-colors hover:bg-slate-200/60 hover:text-slate-600"
                        title="Chat options"
                        aria-haspopup="menu"
                        aria-expanded={openListMenu === room.id}
                      >
                        <TbDotsVertical className="h-4 w-4" />
                      </button>
                      {openListMenu === room.id && (
                        <>
                          <div className="fixed inset-0 z-30" onClick={e => { e.stopPropagation(); setOpenListMenu(null); }} />
                          <div className="absolute right-0 top-6 z-40 w-44 rounded-xl border border-[#EEEFF4] bg-white py-1 shadow-lg" role="menu">
                            <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={e => { e.stopPropagation(); setOpenListMenu(null); }}>
                              <TbPin className="h-3.5 w-3.5 text-[#6E7079]" /> Pin Chat
                            </button>
                            <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={e => { e.stopPropagation(); setOpenListMenu(null); }}>
                              <TbMailForward className="h-3.5 w-3.5 text-[#6E7079]" /> Mark as Unread
                            </button>
                            <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={e => { e.stopPropagation(); setOpenListMenu(null); }}>
                              <TbArchive className="h-3.5 w-3.5 text-[#6E7079]" /> Archive Chat
                            </button>
                            {isGroupish(room.roomType) && (perm.canEditGroup || room.createdBy === myEmployeeId) && (
                              <button
                                type="button"
                                role="menuitem"
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]"
                                onClick={e => {
                                  e.stopPropagation();
                                  setOpenListMenu(null);
                                  setSelectedRoom(room);
                                  setRenameValue(room.name || '');
                                  setShowRenameModal(true);
                                }}
                              >
                                <TbEdit className="h-3.5 w-3.5 text-[#5B3FD4]" /> Rename Chat
                              </button>
                            )}
                            {((isDirect && perm.canDeleteDirect) || (isGroupish(room.roomType) && perm.canDeleteGroup)) && (
                              <button
                                type="button"
                                role="menuitem"
                                disabled={roomActionBusy}
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                                onClick={e => { e.stopPropagation(); setOpenListMenu(null); handleDeleteRoom(room); }}
                              >
                                <TbTrash className="h-3.5 w-3.5" /> Delete
                              </button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
              ])
            })()}
          </div>

          {/* New Chat button */}
          <div className="border-t border-[#EEEFF4] p-3">
            <button
              onClick={() => { setShowNewChatModal(true); fetchEmployees(); }}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] py-3 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8]"
            >
              <TbPlus className="h-4 w-4" />
              New Chat
            </button>
          </div>
        </aside>

        {/* ═══ RIGHT: Conversation card ═══ */}
        <section className={`${selectedRoom ? 'flex' : 'hidden lg:flex'} min-w-0 flex-1 flex-col bg-white`}>
          {!selectedRoom ? (
            /* Empty state */
            <div className="flex h-full flex-col items-center justify-center p-6 text-[#9CA3AF]">
              <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-[#EDE9FB]">
                <TbMessageCircle className="h-10 w-10 text-[#5B3FD4]" />
              </div>
              <p className="text-sm font-semibold text-[#374151]">Select a chat to start messaging</p>
              <p className="mt-1 text-xs">Pick a conversation from the list</p>
            </div>
          ) : (
            <>
              {/* Chat header */}
              <header className="flex items-center gap-3 border-b border-[#EEEFF4] px-5 py-3">
                <button
                  onClick={() => setSelectedRoom(null)}
                  className="rounded-lg p-1.5 text-[#6E7079] transition-colors hover:bg-[#F5F6FA] lg:hidden"
                  title="Back to chats"
                  aria-label="Back to chats"
                >
                  <TbArrowLeft className="h-5 w-5" />
                </button>
                {selectedRoom.roomType === 'direct' ? (
                  <div className="relative shrink-0 cursor-pointer" onClick={() => { const other = getOtherMember(selectedRoom); if (other) handleViewProfile(other.userId); }}>
                    {(() => {
                      const other = getOtherMember(selectedRoom);
                      const hasPhoto = !!other?.employee?.avatar;
                      if (hasPhoto || other) {
                        return (
                          <ChatAvatar
                            employeeId={other?.userId}
                            photo={other?.employee?.avatar}
                            photoVersion={other?.employee?.photoVersion}
                            name={other?.employee ? `${other.employee.firstName} ${other.employee.lastName}`.trim() : getRoomName(selectedRoom)}
                            className="h-11 w-11 rounded-xl"
                            initialsClassName="text-xs"
                            seed={selectedRoom.id}
                            title={getRoomName(selectedRoom)}
                          />
                        );
                      }
                      return (
                        <div className={`flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br ${pickGrad(selectedRoom.id)} text-xs font-bold text-white shadow-sm`}>
                          {initialsOf(getRoomName(selectedRoom))}
                        </div>
                      );
                    })()}
                    {(() => {
                      const other = getOtherMember(selectedRoom);
                      const isOnline = other ? isUserOnline(other.userId) : false;
                      return (
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white ${isOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`}
                          title={isOnline ? 'Online' : 'Offline'}
                          aria-hidden="true"
                        />
                      );
                    })()}
                  </div>
                ) : (
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#6366F1] to-[#5B3FD4] text-white shadow-sm">
                    {getRoomIcon(selectedRoom)}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h3 className="truncate font-bold text-[#1B1D21]">{getRoomName(selectedRoom)}</h3>
                    {selectedRoom.isE2EE && <TbLock className="h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" title="End-to-end encrypted" />}
                  </div>
                  {selectedRoom.roomType === 'direct' ? (
                    (() => {
                      const other = getOtherMember(selectedRoom);
                      const isOnline = other ? isUserOnline(other.userId) : false;
                      const lastSeen = other ? (lastSeenMap.get(other.userId) || other.employee?.lastSeenAt || null) : null;
                      return (
                        <p className={`flex items-center gap-1.5 text-xs ${isOnline ? 'text-[#22C55E]' : 'text-[#9CA3AF]'}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${isOnline ? 'bg-[#22C55E]' : 'bg-[#EF4444]'}`} aria-hidden="true" />
                          {isOnline ? 'Online' : formatLastSeen(lastSeen)}
                        </p>
                      );
                    })()
                  ) : (
                    (perm.canEditGroup || selectedRoom?.createdBy === myEmployeeId) ? (
                      <button
                        onClick={() => { setAddMemberIds([]); setShowAddMembersModal(true); fetchEmployees(); }}
                        className="text-left text-xs text-[#6E7079] transition-colors hover:text-[#5B3FD4]"
                        title="Add members"
                      >
                        {selectedRoom.members.length} member{selectedRoom.members.length !== 1 ? 's' : ''}
                        {selectedRoom.roomType === 'project' ? ' · Project workspace' : ''}
                        {selectedRoom.isAnnouncement ? ' · Announcement' : ''} · Add members
                      </button>
                    ) : (
                      <p className="text-xs text-[#6E7079]">
                        {selectedRoom.members.length} member{selectedRoom.members.length !== 1 ? 's' : ''}
                        {selectedRoom.roomType === 'project' ? ' · Project workspace' : ''}
                        {selectedRoom.isAnnouncement ? ' · Announcement' : ''}
                      </p>
                    )
                  )}
                </div>
                <div className="ml-auto flex items-center gap-2">
                  {/* MiroTalk SFU calls — direct: one-click audio/video buttons;
                      groups: dropdown with group audio/video call */}
                  {selectedRoom.roomType === 'direct' && getOtherMember(selectedRoom) && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const other = getOtherMember(selectedRoom);
                          if (!other) return;
                          miro.startCall({
                            roomId: selectedRoom.id,
                            callType: 'audio',
                            peerName: other.employee ? `${other.employee.firstName} ${other.employee.lastName}`.trim() : 'Unknown',
                            peerAvatar: chatAvatarSrc(other.employee?.avatar, other.employee?.id || other.userId),
                            peerId: other.userId,
                          });
                        }}
                        className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#5B3FD4] text-white shadow-sm transition-all hover:bg-[#4C35B8]"
                        title="Start audio call"
                        aria-label="Start audio call"
                      >
                        <TbPhone className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const other = getOtherMember(selectedRoom);
                          if (!other) return;
                          miro.startCall({
                            roomId: selectedRoom.id,
                            callType: 'video',
                            peerName: other.employee ? `${other.employee.firstName} ${other.employee.lastName}`.trim() : 'Unknown',
                            peerAvatar: chatAvatarSrc(other.employee?.avatar, other.employee?.id || other.userId),
                            peerId: other.userId,
                          });
                        }}
                        className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#5B3FD4] text-white shadow-sm transition-all hover:bg-[#4C35B8]"
                        title="Start video call"
                        aria-label="Start video call"
                      >
                        <TbVideo className="h-5 w-5" />
                      </button>
                    </>
                  )}
                  {isGroupish(selectedRoom.roomType) && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowCallMenu(v => !v)}
                        className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#5B3FD4] text-white shadow-sm transition-all hover:bg-[#4C35B8]"
                        title="Start a group call"
                        aria-label="Start a group call"
                      >
                        <TbVideo className="h-5 w-5" />
                      </button>
                      {showCallMenu && (
                        <>
                          <div className="fixed inset-0 z-30" onClick={() => setShowCallMenu(false)} />
                          <div className="absolute right-0 top-11 z-40 w-56 rounded-xl border border-[#EEEFF4] bg-white py-1 shadow-lg" role="menu">
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-[#1B1D21] hover:bg-[#F5F6FA]"
                              onClick={() => {
                                setShowCallMenu(false);
                                miro.startCall({ roomId: selectedRoom.id, callType: 'audio', peerName: getRoomName(selectedRoom) || 'Group call', peerAvatar: null });
                              }}
                            >
                              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#22C55E] text-white"><TbPhone className="h-4 w-4" /></span>
                              Group audio call
                            </button>
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-[#1B1D21] hover:bg-[#F5F6FA]"
                              onClick={() => {
                                setShowCallMenu(false);
                                miro.startCall({ roomId: selectedRoom.id, callType: 'video', peerName: getRoomName(selectedRoom) || 'Group call', peerAvatar: null });
                              }}
                            >
                              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#5B3FD4] text-white"><TbVideo className="h-4 w-4" /></span>
                              Group video call
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  {isGroupish(selectedRoom.roomType) && (perm.canEditGroup || selectedRoom.createdBy === myEmployeeId) && (
                    <button
                      type="button"
                      onClick={() => { setAddMemberIds([]); setShowAddMembersModal(true); fetchEmployees(); }}
                      className="rounded-lg p-2 text-[#6E7079] transition-colors hover:bg-[#F5F6FA] hover:text-[#5B3FD4]"
                      title="Add members"
                    >
                      <TbUserPlus className="h-5 w-5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => { setShowRoomMenu(false); setShowInChatSearch(v => !v); }}
                    className={`rounded-lg p-2 transition-colors hover:bg-[#F5F6FA] ${showInChatSearch ? 'bg-[#EDE9FB] text-[#5B3FD4]' : 'text-[#6E7079] hover:text-[#5B3FD4]'}`}
                    title="Search in this chat"
                    aria-label="Search in this chat"
                  >
                    <TbSearch className="h-4 w-4" />
                  </button>
                  <div className="relative">
                    <button
                      onClick={() => { setShowRoomMenu(v => !v); setOpenListMenu(null); }}
                      className="rounded-lg p-2 text-[#6E7079] transition-colors hover:bg-[#F5F6FA] hover:text-[#5B3FD4]"
                      title="Chat actions"
                      aria-haspopup="menu"
                      aria-expanded={showRoomMenu}
                    >
                      <TbDotsVertical className="h-4 w-4" />
                    </button>
                    {showRoomMenu && (
                      <>
                        <div className="fixed inset-0 z-30" onClick={() => setShowRoomMenu(false)} />
                        <div className="absolute right-0 top-10 z-40 w-56 rounded-xl border border-[#EEEFF4] bg-white py-1 shadow-lg" role="menu">
                          <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={() => setShowRoomMenu(false)}>
                            <TbVolumeOff className="h-3.5 w-3.5 text-[#6E7079]" /> Mute Notification
                          </button>
                          <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={() => {
                            const other = getOtherMember(selectedRoom);
                            if (other) handleViewProfile(other.userId);
                          }}>
                            <TbUser className="h-3.5 w-3.5 text-[#6E7079]" /> View Profile
                          </button>
                          {isGroupish(selectedRoom.roomType) && (perm.canEditGroup || selectedRoom.createdBy === myEmployeeId) && (
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]"
                              onClick={() => { setShowRoomMenu(false); setAddMemberIds([]); setShowAddMembersModal(true); fetchEmployees(); }}
                            >
                              <TbUserPlus className="h-3.5 w-3.5 text-[#5B3FD4]" /> Add Members
                            </button>
                          )}
                          {isGroupish(selectedRoom.roomType) && (perm.canEditGroup || selectedRoom.createdBy === myEmployeeId) && (
                            <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={openRename}>
                              <TbEdit className="h-3.5 w-3.5 text-[#5B3FD4]" /> Rename Chat
                            </button>
                          )}
                          <button type="button" role="menuitem" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]" onClick={() => setShowRoomMenu(false)}>
                            <TbEraser className="h-3.5 w-3.5 text-[#6E7079]" /> Clear Messages
                          </button>
                          {/* AI Agent toggle — only for group chats */}
                          {isGroupish(selectedRoom.roomType) && (
                            <button
                              type="button"
                              role="menuitem"
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-[#374151] hover:bg-[#F5F6FA]"
                              onClick={() => { setShowRoomMenu(false); handleToggleAIAgent(); }}
                            >
                              <TbRobot className="h-3.5 w-3.5 text-[#5B3FD4]" />
                              {selectedRoom.aiAgentEnabled ? 'Disable AI Agent' : 'Enable AI Agent'}
                            </button>
                          )}
                          {/* Block / Unblock — only for direct chats */}
                          {selectedRoom.roomType === 'direct' && (() => {
                            const other = getOtherMember(selectedRoom);
                            if (!other) return null;
                            const isBlocked = blockedUserIds.has(other.userId);
                            return (
                              <button
                                type="button"
                                role="menuitem"
                                className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-red-600 hover:bg-red-50"
                                onClick={() => { setShowRoomMenu(false); isBlocked ? handleUnblockUser(other.userId) : handleBlockUser(other.userId); }}
                              >
                                <TbBan className="h-3.5 w-3.5" />
                                {isBlocked ? 'Unblock' : 'Block'} User
                              </button>
                            );
                          })()}
                          {((selectedRoom.roomType === 'direct' && perm.canDeleteDirect) ||
                            (isGroupish(selectedRoom.roomType) && perm.canDeleteGroup)) && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => handleDeleteRoom()}
                              disabled={roomActionBusy}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                            >
                              <TbTrash className="h-3.5 w-3.5" />
                              {selectedRoom.roomType === 'direct' ? 'Delete direct chat' : 'Delete for everyone'}
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </header>

              {/* In-conversation search — scoped to THIS chat, with match
                  navigation and jump-to-message. Opened by the header
                  magnifier; separate from the sidebar's all-chats search.
                  Keyed by room id so switching conversations starts fresh. */}
              {showInChatSearch && selectedRoom && (
                <InChatSearchBar
                  key={selectedRoom.id}
                  roomId={selectedRoom.id}
                  highlightMessageId={highlightMessageId}
                  onJump={jumpToMessage}
                  onClose={() => setShowInChatSearch(false)}
                />
              )}

              {/* Messages */}
              <div ref={scrollContainerRef} className={`flex-1 space-y-4 overflow-y-auto bg-white px-5 py-4 ${SLIM_SCROLLBAR}`}>
                {loadingMessages ? (
                  <div className="flex h-full items-center justify-center">
                    <TbRefresh className="h-5 w-5 animate-spin text-[#5B3FD4]" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center text-[#9CA3AF]">
                    <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-[#EDE9FB]">
                      <TbMessageCircle className="h-8 w-8 text-[#5B3FD4]" />
                    </div>
                    <p className="text-sm font-medium text-[#374151]">No messages yet. Say hello!</p>
                  </div>
                ) : (
                  <>
                    {/* Load older history — cursor pagination (bug: history was
                        capped at the newest 100 messages / "last 5 days") */}
                    {nextCursor && (
                      <div className="flex justify-center py-1">
                        <button
                          type="button"
                          onClick={loadOlderMessages}
                          disabled={loadingOlder}
                          className="flex items-center gap-1.5 rounded-full border border-[#EEEFF4] bg-[#F9FAFB] px-4 py-1.5 text-xs font-medium text-[#5B3FD4] transition-colors hover:bg-[#EDE9FB] disabled:opacity-60"
                        >
                          {loadingOlder ? <TbRefresh className="h-3.5 w-3.5 animate-spin" /> : <TbChevronDown className="h-3.5 w-3.5 rotate-180" />}
                          {loadingOlder ? 'Loading older messages…' : 'Load older messages'}
                        </button>
                      </div>
                    )}
                    {messageRows}
                  </>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Composer — Jobie style: gray pill with Send button inside */}
              <footer className="px-4 pb-4 pt-2">
                {/* Typing indicator — animated 3-dot bubble RIGHT ABOVE the
                    message input bar (spec). Room-keyed entries: only typers
                    in the OPEN conversation render, so switching chats never
                    leaks a stale bubble. */}
                {(() => {
                  const typingNames = selectedRoom
                    ? Array.from(typingUsers.entries())
                        .filter(([k]) => k.startsWith(`${selectedRoom.id}:`))
                        .map(([, name]) => name)
                    : [];
                  if (typingNames.length === 0) return null;
                  return (
                    <div className="mb-2 flex items-center gap-2 pl-1 text-xs text-[#6E7079]" role="status" aria-live="polite">
                      <span className="flex gap-0.5" aria-hidden="true">
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#5B3FD4]" style={{ animationDelay: '0ms' }} />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#5B3FD4]" style={{ animationDelay: '150ms' }} />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-[#5B3FD4]" style={{ animationDelay: '300ms' }} />
                      </span>
                      <span className="truncate">
                        {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…
                      </span>
                    </div>
                  );
                })()}
                {/* Reply preview */}
                {replyToMessage && (
                  <div className="mb-2 flex items-center gap-2 rounded-lg border border-[#5B3FD4]/30 bg-[#EDE9FB] px-3 py-2">
                    <TbCornerUpLeft className="h-4 w-4 shrink-0 text-[#5B3FD4]" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#5B3FD4]">Replying to {replyToMessage.sender.firstName} {replyToMessage.sender.lastName}</p>
                      <p className="truncate text-xs text-[#6E7079]">{replyToMessage.body}</p>
                    </div>
                    <button onClick={() => setReplyToMessage(null)} className="text-[#6E7079] hover:text-red-500" title="Cancel reply">
                      <TbX className="h-4 w-4" />
                    </button>
                  </div>
                )}
                {pendingAttachments.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {pendingAttachments.map((a, i) => (
                      <span key={`pending-${i}`} className="inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border border-[#5B3FD4]/20 bg-[#EDE9FB] px-2 py-1 text-xs text-[#5B3FD4]">
                        <TbFileText className="h-3 w-3 shrink-0" />
                        <span className="truncate">{a.name}</span>
                        <span className="shrink-0 text-[#9CA3AF]">{formatBytes(a.sizeBytes)}</span>
                        <button onClick={() => setPendingAttachments(prev => prev.filter((_, j) => j !== i))} className="text-[#9CA3AF] hover:text-red-500" title="Remove">
                          <TbX className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <input ref={fileInputRef} type="file" multiple className="hidden" onChange={e => handleFilesPicked(e.target.files)} />
                {/* Gray pill composer with Send button inside */}
                <div className="flex items-center gap-2 rounded-[12px] bg-[#E9E9EE] p-1.5">
                  {/* Attach button */}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sendingMessage}
                    className="shrink-0 rounded-lg p-2.5 text-[#6E7079] transition-colors hover:bg-white hover:text-[#5B3FD4] disabled:opacity-50"
                    title="Attach files (max 5 × 4 MB)"
                    aria-label="Attach files"
                  >
                    <TbPaperclip className="h-5 w-5" />
                  </button>
                  {/* Emoji button */}
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowEmoji(v => !v)}
                      className={`rounded-lg p-2.5 transition-colors hover:bg-white ${showEmoji ? 'text-[#5B3FD4]' : 'text-[#6E7079] hover:text-[#5B3FD4]'}`}
                      title="Emoji"
                      aria-label="Insert emoji"
                      aria-expanded={showEmoji}
                    >
                      <TbMoodSmile className="h-5 w-5" />
                    </button>
                    {showEmoji && (
                      <>
                        <div className="fixed inset-0 z-30" onClick={() => setShowEmoji(false)} />
                        <div className="absolute bottom-full left-0 z-40 mb-2 w-64 rounded-lg border border-[#EEEFF4] bg-white p-2 shadow-lg">
                          <div className="grid grid-cols-8 gap-1">
                            {EMOJI_PICKS.map(em => (
                              <button key={em} type="button" onClick={() => insertEmojiAtCursor(em)} className="rounded-lg p-1 text-lg transition-colors hover:bg-[#E9E9EE]" title={`Insert ${em}`}>
                                {em}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                  {/* Text input — textarea for Shift+Enter new line support */}
                  <textarea
                    ref={composerInputRef}
                    value={newMessage}
                    onChange={e => {
                      setNewMessage(e.target.value);
                      if (selectedRoom && realtime.isConnected) {
                        // Spec: emit chat:typing (isTyping true) on change with
                        // a 2000ms debounced stop when typing pauses. Rides the
                        // DETERMINISTIC room key (dm_/group_) with the legacy
                        // conversation id alongside (server registry + send-clear).
                        const roomKey = typingRoomKeyFor(selectedRoom, myEmployeeIdRef.current)
                          || typingRoomKeyRef.current;
                        realtime.sendChatTyping(selectedRoom.id, myDisplayName, true, roomKey || undefined);
                        if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
                        typingTimeoutRef.current = setTimeout(() => { realtime.sendChatTyping(selectedRoom.id, myDisplayName, false, roomKey || undefined); }, 2000);
                      }
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        stopOwnTyping(selectedRoom?.id || '');
                        handleSendMessage();
                      }
                      // Shift+Enter: allow default behavior (new line in textarea)
                    }}
                    placeholder="Type a message..."
                    rows={1}
                    className="min-w-0 max-h-24 flex-1 resize-none border-0 bg-transparent px-2 py-2 text-sm text-[#1B1D21] placeholder:text-[#8A8A98] focus:outline-none"
                    aria-label="Message"
                  />
                  {/* Send button — Jobie purple with text + icon */}
                  <button
                    type="button"
                    onClick={handleSendMessage}
                    disabled={sendingMessage || (!newMessage.trim() && pendingAttachments.length === 0)}
                    className="flex shrink-0 items-center gap-1.5 rounded-[10px] bg-[#5B3FD4] px-4 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[#4C35B8] disabled:cursor-not-allowed disabled:opacity-40"
                    title="Send"
                    aria-label="Send message"
                  >
                    {sendingMessage ? <TbRefresh className="h-4 w-4 animate-spin" /> : <TbSend className="h-4 w-4" />}
                    <span className="hidden sm:inline">Send</span>
                  </button>
                </div>
              </footer>
            </>
          )}
        </section>

        {/* ═══ RIGHT: Media & Files panel (Jobie style) ═══ */}
        <aside className={`${selectedRoom ? 'hidden lg:flex' : 'flex'} w-72 shrink-0 flex-col border-l border-[#EEEFF4] bg-white`}>
          {/* Tabs: Media / Files / Members */}
          <div className="flex items-center gap-1 border-b border-[#EEEFF4] px-4 py-3">
            {(['Media', 'Files', 'Members'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setRightPanelTab(tab)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  rightPanelTab === tab ? 'bg-[#5B3FD4] text-white' : 'text-[#6E7079] hover:bg-[#E9E9EE]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {/* Content */}
          <div className="flex-1 overflow-y-auto p-4">
            {rightPanelTab === 'Media' && (
              <div>
                <h4 className="mb-3 text-sm font-bold text-[#1A1A1A]">Media</h4>
                {(() => {
                  const mediaAtts = messages.flatMap(m => {
                    const atts = parseAttachments(m.attachments);
                    return atts.filter(a => a.dataUrl && a.mimeType?.startsWith('image/'));
                  });
                  if (mediaAtts.length === 0) {
                    return <p className="text-xs text-[#8A8A98]">No media shared yet.</p>;
                  }
                  return (
                    <div className="grid grid-cols-3 gap-2">
                      {mediaAtts.slice(0, 15).map((a, i) => (
                        <a key={i} href={a.dataUrl} download={a.name} className="block">
                          <img src={a.dataUrl} alt={a.name} className="h-16 w-16 rounded-lg object-cover" />
                        </a>
                      ))}
                    </div>
                  );
                })()}
              </div>
            )}

            {rightPanelTab === 'Files' && (
              <div>
                <h4 className="mb-3 text-sm font-bold text-[#1A1A1A]">Files</h4>
                {(() => {
                  const fileAtts = messages.flatMap(m => {
                    const atts = parseAttachments(m.attachments);
                    return atts.filter(a => !a.mimeType?.startsWith('image/'));
                  });
                  if (fileAtts.length === 0) {
                    return <p className="text-xs text-[#8A8A98]">No files shared yet.</p>;
                  }
                  return (
                    <div className="space-y-2">
                      {fileAtts.slice(0, 20).map((a, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#EDE9FB]">
                            <TbFileText className="h-4 w-4 text-[#5B3FD4]" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium text-[#1A1A1A]">{a.name}</p>
                            <p className="text-[10px] text-[#8A8A98]">{formatBytes(a.sizeBytes)}</p>
                          </div>
                          {a.dataUrl && (
                            <a href={a.dataUrl} download={a.name} className="text-[#5B3FD4] hover:underline">
                              <TbChevronRight className="h-4 w-4" />
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>
            )}

            {rightPanelTab === 'Members' && (
              <div>
                <h4 className="mb-3 text-sm font-bold text-[#1A1A1A]">Members ({selectedRoom?.members.length || 0})</h4>
                <div className="space-y-2">
                  {selectedRoom?.members.map(m => {
                    const isOnline = isUserOnline(m.userId);
                    const isMe = m.userId === myEmployeeId;
                    return (
                      <div key={m.userId} className="flex cursor-pointer items-center gap-2 rounded-lg p-1 hover:bg-[#F5F6FA]" onClick={() => handleViewProfile(m.userId)}>
                        <div className="relative shrink-0">
                          <ChatAvatar
                            employeeId={m.userId}
                            photo={m.employee?.avatar}
                            photoVersion={m.employee?.photoVersion}
                            name={m.employee ? `${m.employee.firstName} ${m.employee.lastName}`.trim() : '?'}
                            className="h-8 w-8 rounded-full"
                            initialsClassName="text-[10px]"
                            seed={m.userId}
                          />
                          <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border border-white ${isOnline ? 'bg-[#1FC16B]' : 'bg-[#9CA3AF]'}`} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-[#1A1A1A]">
                            {m.employee ? `${m.employee.firstName} ${m.employee.lastName}` : 'Unknown'}
                            {isMe && <span className="ml-1 text-[10px] text-[#5B3FD4]">(You)</span>}
                          </p>
                          <p className="text-[10px] text-[#8A8A98]">{isOnline ? 'Online' : formatLastSeen(lastSeenMap.get(m.userId) || m.employee?.lastSeenAt)}</p>
                        </div>
                        {m.role === 'admin' && <span className="text-[10px] font-medium text-[#5B3FD4]">Admin</span>}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* ─── New Chat Modal ─── */}
      {showNewChatModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#1B1D21]">New Conversation</h3>
              <button onClick={() => setShowNewChatModal(false)} className="text-[#6E7079] hover:text-[#1B1D21]" aria-label="Close">
                <TbX className="h-5 w-5" />
              </button>
            </div>

            {/* Chat Type */}
            <div className="mb-4 flex gap-2">
              <button
                onClick={() => setNewChatType('direct')}
                className={`flex-1 rounded-lg py-2 text-sm font-medium transition-colors ${
                  newChatType === 'direct'
                    ? 'bg-[#5B3FD4] text-white shadow-sm'
                    : 'bg-[#F5F6FA] text-[#6E7079] hover:bg-[#EDE9FB]'
                }`}
              >
                <TbMessageCircle className="mr-1 inline h-4 w-4" /> Direct
              </button>
              {perm.canCreateGroup && (
                <button
                  onClick={() => setNewChatType('group')}
                  className={`flex-1 rounded-lg py-2 text-sm font-medium transition-colors ${
                    newChatType === 'group'
                      ? 'bg-[#5B3FD4] text-white shadow-sm'
                      : 'bg-[#F5F6FA] text-[#6E7079] hover:bg-[#EDE9FB]'
                  }`}
                >
                  <TbUsers className="mr-1 inline h-4 w-4" /> Group
                </button>
              )}
            </div>

            {newChatType === 'group' && (
              <input
                type="text"
                value={newChatName}
                onChange={e => setNewChatName(e.target.value)}
                placeholder="Group name..."
                className="mb-4 w-full rounded-lg border border-[#E9E9F0] px-3 py-2 text-sm focus:border-[#5B3FD4] focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
              />
            )}

            {/* Employee Search */}
            <div className="relative mb-3">
              <TbSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                type="text"
                value={employeeSearch}
                onChange={e => { setEmployeeSearch(e.target.value); if (e.target.value.length >= 1) fetchEmployees(e.target.value); }}
                placeholder="Search employees..."
                className="w-full rounded-lg border border-[#E9E9F0] py-2 pl-9 pr-3 text-sm focus:border-[#5B3FD4] focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
              />
            </div>

            {/* Selected Members */}
            {newChatMembers.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {newChatMembers.map(id => {
                  const emp = employees.find(e => e.id === id);
                  return emp ? (
                    <span key={id} className="flex items-center gap-1 rounded-lg bg-[#EDE9FB] px-2 py-1 text-xs text-[#5B3FD4]">
                      {emp.firstName} {emp.lastName}
                      <button onClick={() => setNewChatMembers(prev => prev.filter(m => m !== id))} className="hover:text-red-500" title="Remove">
                        <TbX className="h-3 w-3" />
                      </button>
                    </span>
                  ) : null;
                })}
              </div>
            )}

            {/* Employee List */}
            <div className="max-h-48 overflow-y-auto rounded-lg border border-[#EEEFF4]">
              {loadingEmployees ? (
                <div className="p-4 text-center text-xs text-[#9CA3AF]">Loading...</div>
              ) : employees.filter(e => e.id !== myEmployeeId).map(emp => (
                <button
                  key={emp.id}
                  onClick={() => {
                    if (newChatType === 'direct') {
                      setNewChatMembers([emp.id]);
                    } else {
                      setNewChatMembers(prev => prev.includes(emp.id) ? prev.filter(m => m !== emp.id) : [...prev, emp.id]);
                    }
                  }}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[#F5F6FA] ${
                    newChatMembers.includes(emp.id) ? 'bg-[#EDE9FB]' : ''
                  }`}
                >
                  <ChatAvatar
                    employeeId={emp.id}
                    photo={emp.avatar}
                    name={`${emp.firstName} ${emp.lastName}`.trim()}
                    className="h-7 w-7 rounded-full"
                    initialsClassName="text-[10px]"
                    seed={emp.id}
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#1B1D21]">{emp.firstName} {emp.lastName}</p>
                    <p className="text-[10px] text-[#9CA3AF]">{emp.department?.name || 'No Dept'}</p>
                  </div>
                  {newChatMembers.includes(emp.id) && <TbCheck className="ml-auto h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" />}
                </button>
              ))}
            </div>

            <button
              onClick={handleCreateRoom}
              disabled={newChatMembers.length === 0}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <TbPlus className="h-4 w-4" />
              Create {newChatType === 'direct' ? 'Direct' : 'Group'} Chat
            </button>
          </div>
        </div>
      )}

      {/* ─── Add Members Modal (Task 120) ─── */}
      {showAddMembersModal && selectedRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#1B1D21]">Add Members</h3>
              <button onClick={() => setShowAddMembersModal(false)} className="text-[#6E7079] hover:text-[#1B1D21]" aria-label="Close">
                <TbX className="h-5 w-5" />
              </button>
            </div>
            <p className="mb-4 text-xs text-[#9CA3AF]">To "{getRoomName(selectedRoom)}" · {selectedRoom.members.length} already in</p>

            <div className="relative mb-3">
              <TbSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                type="text"
                value={employeeSearch}
                onChange={e => { setEmployeeSearch(e.target.value); if (e.target.value.length >= 1) fetchEmployees(e.target.value); }}
                placeholder="Search employees..."
                className="w-full rounded-lg border border-[#E9E9F0] py-2 pl-9 pr-3 text-sm focus:border-[#5B3FD4] focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
              />
            </div>

            {addMemberIds.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {addMemberIds.map(id => {
                  const emp = employees.find(e => e.id === id);
                  return emp ? (
                    <span key={id} className="flex items-center gap-1 rounded-lg bg-[#EDE9FB] px-2 py-1 text-xs text-[#5B3FD4]">
                      {emp.firstName} {emp.lastName}
                      <button onClick={() => setAddMemberIds(prev => prev.filter(m => m !== id))} className="hover:text-red-500" title="Remove">
                        <TbX className="h-3 w-3" />
                      </button>
                    </span>
                  ) : null;
                })}
              </div>
            )}

            <div className="max-h-48 overflow-y-auto rounded-lg border border-[#EEEFF4]">
              {loadingEmployees ? (
                <div className="p-4 text-center text-xs text-[#9CA3AF]">Loading...</div>
              ) : employees.filter(e => e.id !== myEmployeeId && !selectedRoom.members.some(m => m.userId === e.id)).length === 0 ? (
                <div className="p-4 text-center text-xs text-[#9CA3AF]">Everyone here is already in this chat</div>
              ) : employees.filter(e => e.id !== myEmployeeId && !selectedRoom.members.some(m => m.userId === e.id)).map(emp => (
                <button
                  key={emp.id}
                  onClick={() => setAddMemberIds(prev => prev.includes(emp.id) ? prev.filter(m => m !== emp.id) : [...prev, emp.id])}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[#F5F6FA] ${
                    addMemberIds.includes(emp.id) ? 'bg-[#EDE9FB]' : ''
                  }`}
                >
                  <ChatAvatar
                    employeeId={emp.id}
                    photo={emp.avatar}
                    name={`${emp.firstName} ${emp.lastName}`.trim()}
                    className="h-7 w-7 rounded-full"
                    initialsClassName="text-[10px]"
                    seed={emp.id}
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#1B1D21]">{emp.firstName} {emp.lastName}</p>
                    <p className="text-[10px] text-[#9CA3AF]">{emp.department?.name || 'No Dept'}</p>
                  </div>
                  {addMemberIds.includes(emp.id) && <TbCheck className="ml-auto h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" />}
                </button>
              ))}
            </div>

            <button
              onClick={handleAddMembers}
              disabled={addingMembers || addMemberIds.length === 0}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <TbUserPlus className="h-4 w-4" />
              {addingMembers ? 'Adding…' : `Add ${addMemberIds.length || ''} to Chat`}
            </button>
          </div>
        </div>
      )}

      {/* ─── Rename Chat Modal (Task 122) ─── */}
      {showRenameModal && selectedRoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#1B1D21]">Rename Chat</h3>
              <button onClick={() => setShowRenameModal(false)} className="text-[#6E7079] hover:text-[#1B1D21]" aria-label="Close">
                <TbX className="h-5 w-5" />
              </button>
            </div>
            <input
              type="text"
              value={renameValue}
              onChange={e => setRenameValue(e.target.value)}
              placeholder="New chat name..."
              autoFocus
              onKeyDown={e => { if (e.key === 'Enter') handleRenameRoom(); }}
              className="mb-4 w-full rounded-lg border border-[#E9E9F0] px-3 py-2 text-sm focus:border-[#5B3FD4] focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
            />
            <button
              onClick={handleRenameRoom}
              disabled={roomActionBusy || !renameValue.trim()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <TbCheck className="h-4 w-4" />
              {roomActionBusy ? 'Saving…' : 'Save Name'}
            </button>
          </div>
        </div>
      )}

      {/* ─── Forward Message Modal ─── */}
      {/* Double-click "Message info" popup — delivery + blue seen ticks */}
      {msgInfoFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setMsgInfoFor(null)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl" onClick={e => e.stopPropagation()} role="dialog" aria-label="Message info">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#1B1D21]">Message info</h3>
              <button onClick={() => setMsgInfoFor(null)} className="text-[#6E7079] hover:text-[#1B1D21]" aria-label="Close message info">
                <TbX className="h-5 w-5" />
              </button>
            </div>
            {/* Body preview */}
            <div className={`mb-4 rounded-xl px-3 py-2.5 text-sm ${msgInfoFor.senderId === myEmployeeId ? 'bg-[#5B3FD4] text-white' : 'bg-[#E9E9EE] text-[#1A1A1A]'}`}>
              <p className="line-clamp-4 whitespace-pre-wrap break-words">{msgInfoFor.body}</p>
            </div>
            {(() => {
              const isOwnMsg = msgInfoFor.senderId === myEmployeeId;
              const readers = readAtByMessage[msgInfoFor.id] || {};
              const otherReaders = Object.entries(readers).filter(([uid]) => uid !== myEmployeeId);
              const sentAt = formatTime(msgInfoFor.createdAt);
              if (isOwnMsg) {
                const seen = readMessageIds.has(msgInfoFor.id) || isMessageRead(msgInfoFor);
                return (
                  <div className="space-y-2.5 text-sm">
                    <div className="flex items-center justify-between rounded-lg bg-[#F5F6FA] px-3 py-2">
                      <span className="flex items-center gap-2 text-[#6E7079]"><TbCheck className="h-4 w-4 text-[#8A8A98]" /> Sent</span>
                      <span className="text-xs text-[#8A8A98]">{sentAt}</span>
                    </div>
                    <div className="flex items-center justify-between rounded-lg bg-[#F5F6FA] px-3 py-2">
                      <span className="flex items-center gap-2 text-[#6E7079]"><TbChecks className="h-4 w-4 text-[#8A8A98]" /> Delivered</span>
                      <span className="text-xs text-[#8A8A98]">{sentAt}</span>
                    </div>
                    {isGroupish(selectedRoom?.roomType || 'direct') && otherReaders.length > 0 ? (
                      <div className="rounded-lg bg-[#EAF6FE] px-3 py-2">
                        <p className="mb-1.5 flex items-center gap-2 text-xs font-medium text-[#0369A1]"><TbChecks className="h-4 w-4 text-[#38BDF8]" /> Seen by</p>
                        <ul className="space-y-1">
                          {otherReaders.map(([uid, at]) => {
                            const m = selectedRoom?.members.find(mm => mm.userId === uid);
                            return (
                              <li key={uid} className="flex items-center justify-between text-xs text-[#1B1D21]">
                                <span>{m?.employee ? `${m.employee.firstName} ${m.employee.lastName}`.trim() : 'Member'}</span>
                                <span className="text-[#8A8A98]">{formatTime(at)}</span>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ) : (
                      <div className={`flex items-center justify-between rounded-lg px-3 py-2 ${seen ? 'bg-[#EAF6FE]' : 'bg-[#F5F6FA]'}`}>
                        <span className={`flex items-center gap-2 ${seen ? 'font-medium text-[#0369A1]' : 'text-[#6E7079]'}`}>
                          <TbChecks className={`h-4 w-4 ${seen ? 'text-[#38BDF8]' : 'text-[#8A8A98]'}`} /> {seen ? 'Seen' : 'Not yet seen'}
                        </span>
                        <span className="text-xs text-[#8A8A98]">{seen && otherReaders.length > 0 ? formatTime(otherReaders[0][1]) : (seen ? sentAt : '—')}</span>
                      </div>
                    )}
                  </div>
                );
              }
              // Received message — sender + when I read it
              const myReadAt = readers[myEmployeeId];
              return (
                <div className="space-y-2.5 text-sm">
                  <div className="flex items-center justify-between rounded-lg bg-[#F5F6FA] px-3 py-2">
                    <span className="text-[#6E7079]">From</span>
                    <span className="text-xs font-medium text-[#1B1D21]">{msgInfoFor.sender?.firstName} {msgInfoFor.sender?.lastName}</span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-[#F5F6FA] px-3 py-2">
                    <span className="text-[#6E7079]">Received</span>
                    <span className="text-xs text-[#8A8A98]">{sentAt}</span>
                  </div>
                  <div className="flex items-center justify-between rounded-lg bg-[#EAF6FE] px-3 py-2">
                    <span className="flex items-center gap-2 text-[#0369A1]"><TbChecks className="h-4 w-4 text-[#38BDF8]" /> Read by you</span>
                    <span className="text-xs text-[#8A8A98]">{myReadAt ? formatTime(myReadAt) : 'Just now'}</span>
                  </div>
                </div>
              );
            })()}
            <p className="mt-4 text-center text-[11px] text-[#9CA3AF]">Tip: double-click any message to see its delivery status</p>
          </div>
        </div>
      )}

      {showForwardModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#1B1D21]">Forward Message</h3>
              <button onClick={() => { setShowForwardModal(false); setForwardRecipients([]); }} className="text-[#6E7079] hover:text-[#1B1D21]" aria-label="Close">
                <TbX className="h-5 w-5" />
              </button>
            </div>
            <p className="mb-4 text-xs text-[#9CA3AF]">Select one or more recipients to forward this message to.</p>

            {/* Employee Search */}
            <div className="relative mb-3">
              <TbSearch className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                type="text"
                value={employeeSearch}
                onChange={e => { setEmployeeSearch(e.target.value); if (e.target.value.length >= 1) fetchEmployees(e.target.value); }}
                placeholder="Search employees by name, email, ID..."
                className="w-full rounded-lg border border-[#E9E9F0] py-2 pl-9 pr-3 text-sm focus:border-[#5B3FD4] focus:outline-none focus:ring-2 focus:ring-[#5B3FD4]/15"
              />
            </div>

            {/* Selected Recipients */}
            {forwardRecipients.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-1.5">
                {forwardRecipients.map(id => {
                  const emp = employees.find(e => e.id === id);
                  return emp ? (
                    <span key={id} className="flex items-center gap-1 rounded-lg bg-[#EDE9FB] px-2 py-1 text-xs text-[#5B3FD4]">
                      {emp.firstName} {emp.lastName}
                      <button onClick={() => setForwardRecipients(prev => prev.filter(r => r !== id))} className="hover:text-red-500" title="Remove">
                        <TbX className="h-3 w-3" />
                      </button>
                    </span>
                  ) : null;
                })}
              </div>
            )}

            {/* Employee List */}
            <div className="max-h-48 overflow-y-auto rounded-lg border border-[#EEEFF4]">
              {loadingEmployees ? (
                <div className="p-4 text-center text-xs text-[#9CA3AF]">Loading...</div>
              ) : employees.filter(e => e.id !== myEmployeeId).length === 0 ? (
                <div className="p-4 text-center text-xs text-[#9CA3AF]">No employees found</div>
              ) : employees.filter(e => e.id !== myEmployeeId).map(emp => (
                <button
                  key={emp.id}
                  onClick={() => setForwardRecipients(prev => prev.includes(emp.id) ? prev.filter(r => r !== emp.id) : [...prev, emp.id])}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[#F5F6FA] ${
                    forwardRecipients.includes(emp.id) ? 'bg-[#EDE9FB]' : ''
                  }`}
                >
                  <ChatAvatar
                    employeeId={emp.id}
                    photo={emp.avatar}
                    name={`${emp.firstName} ${emp.lastName}`.trim()}
                    className="h-7 w-7 rounded-full"
                    initialsClassName="text-[10px]"
                    seed={emp.id}
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[#1B1D21]">{emp.firstName} {emp.lastName}</p>
                    <p className="text-[10px] text-[#9CA3AF]">{emp.department?.name || 'No Dept'}</p>
                  </div>
                  {forwardRecipients.includes(emp.id) && <TbCheck className="ml-auto h-3.5 w-3.5 shrink-0 text-[#5B3FD4]" />}
                </button>
              ))}
            </div>

            <button
              onClick={handleForwardMessage}
              disabled={forwarding || forwardRecipients.length === 0}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#5B3FD4] py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-[#4C35B8] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <TbMailForward className="h-4 w-4" />
              {forwarding ? 'Forwarding…' : `Forward to ${forwardRecipients.length || ''} recipient(s)`}
            </button>
          </div>
        </div>
      )}
      {/* ─── MiroTalk SFU call overlay (audio / video / group) ─── */}
      <MiroCallOverlay controller={miro} />

      {/* ─── View Profile Modal ─── */}
      {showProfileModal && profileEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-[#1B1D21]">Employee Profile</h3>
              <button onClick={() => setShowProfileModal(false)} className="text-[#6E7079] hover:text-[#1B1D21]" aria-label="Close">
                <TbX className="h-5 w-5" />
              </button>
            </div>
            {/* Avatar — square box with + upload button for own profile */}
            <div className="mb-4 flex justify-center">
              <div className="relative">
                <ChatAvatar
                  employeeId={profileEmployee.id}
                  photo={profileEmployee.avatar}
                  photoVersion={profileEmployee.photoVersion}
                  name={`${profileEmployee.firstName} ${profileEmployee.lastName}`.trim()}
                  className="h-28 w-28 rounded-2xl"
                  initialsClassName="text-3xl"
                  seed={profileEmployee.id}
                />
                {/* Upload button — square box with + icon, only for own profile */}
                {profileEmployee.id === myEmployeeId && (
                  <label className="absolute -bottom-2 -right-2 flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl bg-[#5B3FD4] text-white shadow-lg ring-2 ring-white transition-all hover:bg-[#4C35B8] hover:scale-110" title="Upload profile photo">
                    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                    </svg>
                    <input type="file" accept="image/jpeg,image/jpg,image/png,image/webp" className="hidden" onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const okType = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.type.toLowerCase());
                      if (!okType) { toast.error('Please upload a JPG, PNG or WebP image'); return; }
                      if (file.size > 5 * 1024 * 1024) { toast.error('Image must be under 5MB'); return; }
                      const loadingToast = toast.loading('Uploading photo...');
                      const reader = new FileReader();
                      reader.onload = async () => {
                        const dataUrl = reader.result as string;
                        try {
                          // Call PATCH /api/auth/me to upload the photo
                          const r = await fetch('/api/auth/me', {
                            method: 'PATCH',
                            headers: getAuthHeaders(),
                            body: JSON.stringify({ avatar: dataUrl }),
                          });
                          const d = await r.json();
                          if (!r.ok) throw new Error(d.error || 'Failed');

                          // Check if photo is pending approval
                          if (d.avatarPending) {
                            toast.success('Photo submitted — pending HR/Admin approval. It will appear once approved.', { id: loadingToast });
                          } else {
                            toast.success('Profile photo updated successfully!', { id: loadingToast });
                          }

                          // Update the profile modal immediately with the new photo
                          // (even if pending — the user sees their own upload)
                          setProfileEmployee(prev => prev ? { ...prev, avatar: dataUrl } : prev);
                          // Force every avatar of ours across the chat (lists,
                          // bubbles, header) to refetch with a fresh version.
                          bumpAvatarVersion(myEmployeeId, `self-${Date.now()}`);
                          fetchRooms();
                        } catch {
                          toast.error('Failed to upload photo', { id: loadingToast });
                        }
                      };
                      reader.readAsDataURL(file);
                    }} />
                  </label>
                )}
              </div>
              {profileEmployee.id === myEmployeeId && (
                <p className="mt-2 text-center text-xs text-[#5B3FD4] font-medium">Click + to upload your photo</p>
              )}
            </div>
            {/* Name + Status */}
            <div className="mb-4 text-center">
              <p className="text-lg font-bold text-[#1B1D21]">{profileEmployee.firstName} {profileEmployee.lastName}</p>
              <div className="mt-1 flex items-center justify-center gap-1.5 text-xs">
                {isUserOnline(profileEmployee.id) ? (
                  <>
                    <span className="h-2 w-2 rounded-full bg-[#22C55E]" />
                    <span className="text-[#22C55E]">Online</span>
                  </>
                ) : (
                  <>
                    <span className="h-2 w-2 rounded-full bg-[#9CA3AF]" />
                    <span className="text-[#9CA3AF]">{formatLastSeen(profileEmployee.lastSeenAt)}</span>
                  </>
                )}
              </div>
            </div>
            {/* Details */}
            <div className="space-y-2 rounded-lg bg-[#F5F6FA] p-3">
              <div className="flex items-center gap-2 text-xs">
                <TbUser className="h-4 w-4 text-[#5B3FD4]" />
                <span className="text-[#6E7079]">Email:</span>
                <span className="font-medium text-[#1B1D21]">{profileEmployee.email}</span>
              </div>
              {profileEmployee.status && (
                <div className="flex items-center gap-2 text-xs">
                  <TbCheck className="h-4 w-4 text-[#5B3FD4]" />
                  <span className="text-[#6E7079]">Status:</span>
                  <span className="font-medium text-[#1B1D21] capitalize">{profileEmployee.status}</span>
                </div>
              )}
            </div>
            {/* Block/Unblock button */}
            {(() => {
              const isBlocked = blockedUserIds.has(profileEmployee.id);
              return (
                <button
                  onClick={() => { isBlocked ? handleUnblockUser(profileEmployee.id) : handleBlockUser(profileEmployee.id); }}
                  className={`mt-4 flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-semibold text-white transition-all ${
                    isBlocked ? 'bg-green-500 hover:bg-green-600' : 'bg-red-500 hover:bg-red-600'
                  }`}
                >
                  <TbBan className="h-4 w-4" />
                  {isBlocked ? 'Unblock' : 'Block'} User
                </button>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
