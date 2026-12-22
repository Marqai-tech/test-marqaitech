# Teams-Style Chat System — Integration Contract (Task: teams-chat)

Project root: `/home/z/hrms-dev` (Next.js 16 App Router, TypeScript, Prisma 7 + Neon Postgres, multi-tenant).
Branch: main. DO NOT run `git commit`/`git push` — the orchestrator commits.

## Goal
Microsoft Teams-style chat (1-on-1 DMs + group channels) integrated with existing live presence (green/red dots), typing indicators, and MiroTalk calls. The UI replaces the existing chat page; data stays in the EXISTING tables so all current features (calls, notifications, search infra, read receipts) keep working.

## CRITICAL architecture rules
- Multi-tenant DB: every API route starts with `const db = await getDb(request);` from `@/lib/tenant-db`, then `await ensureChatSchema(db);`, then auth:
  ```ts
  const token = getTokenFromHeaders(request);
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const decoded = await verifyToken(token);
  if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
  const employee = await db.employee.findFirst({ where: { userId: decoded.userId as string } });
  if (!employee) return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
  ```
  Identity for all rows is **Employee.id** (`employee.id`), never User.id.
- Additive schema: NEVER drop/alter destructive. New columns only via `schema.prisma` + `ensureChatSchema` (ALTER TABLE ... IF NOT EXISTS / CREATE TABLE IF NOT EXISTS).
- Payload-safe photos: never ship base64 avatars. Use `avatarRef(raw, employeeId, request.url)` / `withAvatarRef` from `@/lib/chat-avatar` → returns `{ url: '/api/employees/<id>/photo', version }`. Clients append `&token=<tb_token>` for <img> src.
- Names: ALWAYS `getEmployeeDisplayName(user)` from `@/lib/display-name` (snake+camel fields). Never emails/raw ids.
- Broadcast transport (sandbox socket; production falls back to polling): REST routes POST to `${process.env.CHAT_REALTIME_URL}/broadcast` with header `x-internal-secret: ${process.env.CHAT_BROADCAST_SECRET || 'chat-broadcast-secret-dev'}`, body `{ event, payload, recipientIds? , roomKey? }`. Wrap in `void fetch(...).catch()` with `AbortSignal.timeout(2500)`. Never block the response on it.
- Web push: `src/lib/web-push.ts` pattern (VAPID env). Push ONLY when recipient likely offline (GET `${CHAT_REALTIME_URL}/presence` with the internal secret returns `{ online: string[] }` of Employee.ids; if unreachable → push to all non-sender members; harmless duplicates are deduped by sw tag).
- Style: Tailwind CSS 4, shadcn/ui components (`@/components/ui/*`), lucide-react + react-icons tabler icons (`react-icons/tb`) like the rest of the app. Toasts via `react-hot-toast` (`import toast from 'react-hot-toast'`). NO indigo/blue as primary — app accent is purple `#5B3FD4` / `#EDE9FB` tints; presence colors are FIXED: online `#22C55E`, offline `#EF4444`.
- Lint rules: eslint with `react-hooks/set-state-in-effect` enforcement — never call setState synchronously inside useEffect body; use refs + microtasks or event handlers. No `any` leaks in new code; strict typing.

## DATA MODEL (shared truth — Task 3-a implements; 3-b/3-c consume)

Existing tables renamed conceptually: ChatRoom = conversations, ChatRoomMember = conversation_participants, ChatMessage = messages.

NEW columns on `ChatMessage` (add to `prisma/schema.prisma` AND `src/lib/chat-schema.ts` CHAT_COLUMN_STATEMENTS):
- `messageType TEXT NOT NULL DEFAULT 'text'` — 'text' | 'file' | 'image' | 'call_log'
- `fileUrl TEXT` — nullable; `/api/chat/files/<id>` path (or external URL)
- `fileName TEXT` — nullable
- `status TEXT NOT NULL DEFAULT 'sent'` — 'sent' | 'delivered' | 'seen'

NEW model `ChatFile` (tenant DB, additive CREATE TABLE IF NOT EXISTS in ensureChatSchema too):
```
model ChatFile {
  id         String   @id @default(cuid())
  uploaderId String   // Employee.id
  fileName   String
  mimeType   String
  sizeBytes  Int
  dataUrl    String   // base64 data URL (data:<mime>;base64,<payload>) — Vercel-safe DB storage
  createdAt  DateTime @default(now())
  @@index([uploaderId])
}
```
Regenerate client after schema edit: `bunx prisma generate` (works offline with local schema; output `src/generated/prisma`).

## REST API CONTRACT (Task 3-a implements; 3-c consumes)

All under `src/app/api/chat/...`. JSON responses. Every route: getDb → ensureChatSchema → auth → employee as above.

### GET /api/chat/conversations
Returns `{ viewerId: string, conversations: ConversationDTO[] }` where:
```ts
interface ConversationMemberDTO {
  id: string;             // ChatRoomMember.id
  userId: string;         // Employee.id
  role: 'admin' | 'member';
  lastReadAt: string | null;
  joinedAt: string;
  employee: { id: string; firstName: string; lastName: string; email: string; avatar: string | null; photoVersion: string; status: string } | null;
}
interface ConversationDTO {
  id: string;
  type: 'direct' | 'group';          // mapped from roomType; rooms of other types (project/team/announcement) excluded
  name: string | null;               // null for direct (client resolves via members[].employee)
  avatarUrl: string | null;          // group avatar ref (avatarRef) — currently ChatRoom.avatarUrl is usually null
  createdBy: string;
  lastMessageAt: string | null;
  createdAt: string;
  members: ConversationMemberDTO[];
  lastMessage: { id: string; body: string; senderId: string; createdAt: string; messageType: string; fileUrl: string | null; fileName: string | null; isDeleted: boolean } | null;
  unreadCount: number;               // chatMessage.count(roomId, createdAt > myLastReadAt ?? epoch, senderId != me, isDeleted false)
  myLastReadAt: string | null;
}
```
Sort: lastMessageAt DESC with nulls LAST (sort in JS: rooms with lastMessageAt first desc, then createdAt desc). Exclude rooms where my membership `isHidden: true` OR `room.isActive === false`. Only `roomType IN ('direct','group')`.

### POST /api/chat/conversations/direct  body `{ targetUserId: string }`
Find-or-create direct room with EXACTLY these 2 members (mirror `src/app/api/collaboration/chat/rooms/route.ts` POST logic — query roomType 'direct', isActive, AND members some creator + some target, then confirm members.length === 2). Create: name null, roomType 'direct', createdBy creator.id, isE2EE true, members creator(admin) + target(member). If the creator's own membership row has isHidden true, resurface it (set isHidden false) — Teams behavior. Return `{ conversation: ConversationDTO, alreadyExisted: boolean }`. Validate target exists, isn't self (self → 400), and isn't blocked pair (ChatBlock either direction → 403 'You cannot message this person').

### POST /api/chat/conversations/group  body `{ name: string, memberIds: string[] }`
Create group: roomType 'group', name (trim, required, ≤120), createdBy creator, members: creator admin + memberIds members (dedupe, exclude self dupes). Broadcast `chat:new_conversation` via /broadcast `recipientIds: allMemberIds` payload `{ conversationId: room.id, name, createdBy: creator.id, creatorName }`. Return `{ conversation: ConversationDTO }` 201.

### GET /api/chat/conversations/[id]  (route folder `[id]`)
Membership required (chatRoomMember unique roomId+userId; 403 otherwise, 404 if missing/inactive). Returns `{ conversation: ConversationDTO }` (with lastMessage + members hydrated).

### GET /api/chat/conversations/[id]/messages?cursor=<messageId>&limit=50
Membership required. Cursor-based like existing messages route: newest-first `findMany({ where: { roomId: id, isDeleted: false }, orderBy: { createdAt: 'desc' }, take: limit+1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) })` → `hasMore = rows.length > limit`, trim, `nextCursor = last row id`.
Reply hydration: for messages with parentMessageId, include `parentMessage: { id, content, senderId, senderName, messageType, fileName }`.
Senders hydrated with withAvatarRef.
**Auto-mark-seen (idempotent, on every GET):**
```ts
await db.chatRoomMember.update({ where: { roomId_userId: { roomId: id, userId: employee.id } }, data: { lastReadAt: new Date() } });
const marked = await db.chatMessage.updateMany({ where: { roomId: id, senderId: { not: employee.id }, status: { not: 'seen' } }, data: { status: 'seen' } });
if (marked.count > 0) broadcast { event: 'chat:seen_update', roomKey: `conv_${id}`, payload: { conversationId: id, seenByUserId: employee.id, seenAt } }
```
Returns `{ viewerId, hasMore, nextCursor, messages: MessageDTO[] }` (newest-first; client reverses for display).

```ts
interface MessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;                    // body
  messageType: 'text' | 'file' | 'image' | 'call_log';
  fileUrl: string | null;
  fileName: string | null;
  replyToMessageId: string | null;
  parentMessage: { id: string; content: string; senderId: string; senderName: string; messageType: string; fileName: string | null } | null;
  status: 'sent' | 'delivered' | 'seen';
  isDeleted: boolean;
  createdAt: string;
  sender: { id: string; firstName: string; lastName: string; email: string; avatar: string | null; photoVersion: string } | null;
  clientId?: string;                  // echoed back when the POST supplied one (dedupe optimistic sends)
}
```

### POST /api/chat/conversations/[id]/messages  body `{ content, messageType?, fileUrl?, fileName?, replyToMessageId?, clientId? }`
Membership required. Validate: content or fileUrl present (text trim ≤ 8000 chars); messageType default 'text'; if fileUrl/fileName present require messageType 'file'|'image'. replyToMessageId must belong to same room (else 400). DLP: reuse `scanContentForPII` from `@/lib/dlp` exactly like existing messages route (blocked → 422 `{ error, dlpReason, patterns }`). Direct rooms enforce ChatBlock (403).
Create message: `{ roomId: id, senderId: employee.id, body: content, messageType, fileUrl, fileName, parentMessageId: replyToMessageId ?? null, status: 'sent' }`. Update room lastMessageAt.
Broadcasts (best-effort, never awaited blocks):
1. `{ event: 'chat:message', roomKey: 'conv_<id>', payload: MessageDTO-with-clientId }` — hydrated with sender + parentMessage (same shape as GET DTO).
2. `{ event: 'chat:inbox_update', recipientIds: [other member Employee.ids], payload: { conversationId, lastMessage: { id, body, senderId, senderName, senderAvatar, senderPhotoVersion, messageType, fileUrl, fileName, createdAt }, unreadCounts: { [employeeId]: number } } }` — per-recipient unread count (createdAt > recipient.lastReadAt ?? epoch-0, senderId != recipient, isDeleted false). recipientIds EXCLUDE sender.
3. Web push (sendMessagePush) to members without live socket: getOnlineEmployeeIds() → online set → offline members = others − online; if presence fetch fails → all others. Payload `{ type: 'new-message', title: senderName, body: preview, conversationId, url: '/collaboration/chat?conversation=<id>', tag: 'chat-<conversationId>' }`. Preview: content trimmed 120 chars, or `📎 ${fileName}` for files/images. TTL 3600.
Return `{ message: MessageDTO }` 201 (include clientId echo).

### POST /api/chat/conversations/[id]/seen
Membership required. Same mark-seen block as GET messages (lastReadAt + updateMany + broadcast chat:seen_update via roomKey). Return `{ ok: true, markedCount }`.

### POST /api/chat/upload  (multipart/form-data, field name `file`)
Validate extension+MIME allow-list: pdf, png, jpg/jpeg, docx, zip. Max 15MB (file.size → 413; wrong type → 415). Read Buffer, `dataUrl = data:${mime};base64,${buf.toString('base64')}`, create ChatFile row (uploaderId employee.id, fileName sanitized ≤200, mimeType, sizeBytes, dataUrl). Return 201 `{ fileUrl: '/api/chat/files/<id>', fileName, messageType: mime.startsWith('image/') ? 'image' : 'file', fileSize, mimeType }`.

### GET /api/chat/files/[id]?token=<jwt>&download=1
Auth via `?token=` (for <img> src — mirror src/app/api/employees/[id]/photo/route.ts token-in-query pattern) OR Bearer header. Fetch ChatFile; 404 if missing; 403 invalid token. Parse dataUrl → Buffer; return Content-Type/Length, `Cache-Control: private, max-age=31536000, immutable`, `Content-Disposition: inline; filename="<fileName>"` (or `attachment` when download=1).

### GET /api/chat/employees
Lightweight directory for the sidebar: `{ employees: [{ id, firstName, lastName, email, avatar(ref via avatarRef), photoVersion, status, jobTitle }] }` — jobTitle mapped from Designation relation title (Employee has no jobTitle column). Cap 500.

## SOCKET CONTRACT (Task 3-b implements in `mini-services/chat-realtime/index.ts`; 3-c consumes)

Additions to the EXISTING service (port 3003 — do NOT change port, auth middleware, presence, existing events, or the /broadcast contract beyond the noted additions):

1. **/broadcast body extension**: accept optional `roomKey: string` → `io.to(roomKey.slice(0,160)).emit(event, payload)` — checked BEFORE recipientIds/roomId branches. Existing semantics unchanged.
2. **Auto-clear typing on message send**: in /broadcast, when `event === 'chat:message'` and payload has string `conversationId` + `senderId` → `clearTyping(String(conversationId), String(senderId))` and also `clearTyping('conv_' + conversationId, senderId)` when different.
3. **`chat:join`** `{ conversationId: string }` (tolerate bare string) → validate → `socket.join('conv_' + conversationId.slice(0, 120))`.
4. **`chat:send`** `{ conversationId, content, messageType?, fileUrl?, fileName?, replyToMessageId?, clientId? }` + optional ack callback: RELAY ONLY (no persistence): POST `${APP_ORIGIN}/api/chat/conversations/${encodeURIComponent(conversationId)}/messages` headers `{ 'Content-Type': 'application/json', Authorization: 'Bearer ' + rawToken }` body all six fields, `AbortSignal.timeout(8000)`, `APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3000'`. 2xx → `cb({ ok: true, message })` else `cb({ ok: false, error })`; no callback → emit `chat:sent` `{ ok, clientId?, message? | error? }`. Never throw.
5. **`chat:mark_seen`** `{ conversationId }` + optional ack: relay POST `${APP_ORIGIN}/api/chat/conversations/${id}/seen` Bearer rawToken → ack `{ ok, markedCount }` / `{ ok: false, error }`; fallback emit `chat:seen_ack`.
6. **Auth middleware**: also store the RAW JWT: `(socket.data as UserAuth & { rawToken?: string }).rawToken = token`.
7. **Disconnect sweep**: also clear typing for rooms prefixed `conv_` (both the raw `conv_<id>` registry key AND the stripped bare id — the roomKey-shape registry key IS `conv_<id>`).
8. **broadcastTyping conv_ stop emit**: when the typing registry key starts with `conv_`, ALSO emit `chat:typing { roomKey: 'conv_<id>', userId, userName, isTyping: false }` to the `conv_<id>` room (legacy `room:<id>` emit unchanged) so server-side auto-clears reach chat:join members.

EVENTS EMITTED TO CLIENTS (3-c listens): `chat:message` (MessageDTO, to `conv_<id>` room), `chat:inbox_update` (recipientIds targeted), `chat:seen_update` `{ conversationId, seenByUserId, seenAt? }` (conv_ room), `chat:new_conversation` (recipientIds targeted), `chat:typing` `{ roomKey | conversationId, userId, userName, isTyping }`.

## FRONTEND CONTRACT (Task 3-c; consumes everything above)

Rewrite `src/app/(dashboard)/collaboration/chat/page.tsx` ('use client', default export ChatPage — nav already points to /collaboration/chat). Delete the dead scaffold files `src/components/chat/ChatPage.tsx`, `AttachmentView.tsx`, `Avatar.tsx`, `CallModal.tsx`, `GroupCreateModal.tsx`, `ProfileModal.tsx` (pre-existing orphans with lint errors, imported nowhere — verify with grep first).

MUST-USE existing pieces:
- `useChatRealtime` from `@/lib/chat-realtime-client` — EXTEND its options with `onChatMessage`, `onInboxUpdate`, `onSeenUpdate`, `onNewConversation` listeners (plain socket.on registrations in the same useEffect pattern; keep ALL existing listeners intact). Payload types per contract.
- `usePresenceStore` from `@/store/presenceStore` (shape: `online: Record<string, boolean>`) — prefer rendering via `<EmployeeAvatar userId name photo sizeClass dotSizeClass />` from `@/components/EmployeeAvatar` (handles dot + authorized photo + initials).
- `getEmployeeDisplayName` from `@/lib/display-name`.
- Auth headers: `localStorage.getItem('tb_token')` → `{ Authorization: 'Bearer ' + token }` (copy getAuthHeaders() from the old page).
- shadcn Dialog/Input/Button/Badge; icons `react-icons/tb` (TbSend, TbPaperclip, TbMoodSmile, TbPhone, TbVideo, TbUsers, TbSearch, TbX, TbArrowBackUp, TbCheck, TbChecks, TbChevronRight, TbHome...).
- toast via react-hot-toast.

LAYOUT (Teams two-pane, responsive) — WITH THE ORCHESTRATOR'S PROVEN FIXES BAKED IN:
- Page root: `<div className="space-y-4">`. Breadcrumb block (h2 "Chat" + nav breadcrumb) is rendered ONLY when NO conversation is selected; when a conversation IS open render `<div className="h-1" />` instead (Teams focus mode + prevents document overflow under the dashboard chrome).
- Two-pane shell: `<div className={"flex overflow-hidden rounded-xl border border-[#EEEFF4] bg-white shadow-sm " + (selectedId ? 'h-[calc(100vh-120px)]' : 'h-[calc(100vh-190px)]') + " min-h-[560px]"}>` — MUST keep the `flex` class.
- Left sidebar: `w-80 shrink-0 flex-col border-r bg-[#F5F6FA]` — on mobile (`< md`) full-width single pane, hidden when conversation open (`selectedId ? 'hidden md:flex' : 'flex'` + `w-full md:w-80`).
  - Top row: search input ("Search chats and people...") + `+ New Group` purple button.
  - Section "RECENT CHATS & CHANNELS": rows = avatar (EmployeeAvatar for direct; gradient initials for group), title (direct → other member display name; group → name), preview (sender-first-name + snippet; `📎 fileName` files; "Photo" images), right = timestamp (HH:MM today / `Dec 19` style older) + unread pill (`min-w-5 rounded-full bg-[#5B3FD4] text-white text-xs`; hide when 0). Active row highlighted.
  - Section "ALL EMPLOYEES" (collapsible): every colleague → onClick POST /api/chat/conversations/direct then select (creates on first click). Exclude self.
  - New Group modal (shadcn Dialog): name input + searchable checkbox list + Create (min 1 member) → POST group → select + refresh. Inner form remounts per open (no reset effects).
- Main pane: `<section className="flex min-w-0 flex-1 flex-col bg-white" aria-label="Conversation">`:
  - Header `<header className="flex h-16 shrink-0 items-center gap-3 border-b border-[#EEEFF4] px-4">`: back button (md:hidden, "Back to chats"), avatar + title + status line (direct → "Online"/"Offline" live from presenceStore; group → "N members"), right: `Start audio call` + `Start video call` icon buttons (aria-labels exactly these).
  - CALL FLOW: replicate the OLD page's call-start behavior VERBATIM — read how the old page POSTs `/api/collaboration/chat/calls` (useMiroCall / miro.startCall({ roomId, callType, peerName, peerAvatar, peerId }), MiroCallOverlay, registerIncomingCallPush, socket call events) and port it unchanged.
  - Message feed: `flex-1 overflow-y-auto px-4 py-3` with ref scrollContainerRef; scroll listener sets atBottomRef (scrollHeight - scrollTop - clientHeight < 80). Group consecutive by sender within 5 min. Date dividers "Today"/"Yesterday"/"DD MMM YYYY". Own bubbles right `bg-[#5B3FD4] text-white rounded-2xl rounded-br-md`; others left `bg-white border rounded-2xl rounded-bl-md` + sender full name `text-xs font-semibold text-[#5B3FD4]` above (groups). Image messages: rounded-xl img (src via withFileToken helper: append `?token=`/`&token=` + `&v=` photoVersion) max-w-xs + lightbox (fixed overlay, Escape closes). File messages: FileCard (icon + name + size + download anchor with `&download=1&token=`). Reply quote: nested `border-l-2 bg-black/5 rounded px-2 py-1 text-xs` with senderName + snippet; reply chip above composer with X; clicking quote flashes target via data-message-id.
  - Seen ticks (own messages): status 'seen' → TbChecks `text-sky-500`, else TbCheck grey (`text-gray-200`).
  - Typing indicator: directly above composer, `h-5` reserved, animated 3 CSS dots + "`<Name> is typing...`" / "A and B are typing..." — driven by chat:typing where `data.roomKey === 'conv_' + selectedId` (ALSO handle legacy `data.conversationId === selectedId` shape). Multi-typer names resolved via getEmployeeDisplayName against members/employees. Entries expire after 6s staleness.
  - Composer `border-t p-3`: paperclip (hidden input accept=".pdf,.png,.jpg,.jpeg,.docx,.zip") → POST /api/chat/upload (FormData, no Content-Type header; uploading chip with file name) → auto-send returned fileUrl/fileName/messageType; emoji popover (~48 emojis, Escape + click-outside, insert at caret); textarea auto-expand (rows 1→5; Enter send, Shift+Enter newline); Send button (aria-label "Send message", purple, disabled when empty + no attachment).
  - Optimistic send: clientId = crypto.randomUUID(); append temp; POST messages; replace on response; dedupe on chat:message with same clientId; on failure toast + red failed state; emit typing stop on send.
- SCROLLING (proven fix — REQUIRED): NEVER call `scrollIntoView()` in this page — the dashboard chrome scrolls the DOCUMENT, and scrollIntoView yanks the whole app down, pushing the conversation header above the viewport. Auto-scroll on messages change: `scrollContainerRef.current?.scrollTo({ top: scrollHeight, behavior: mode })` (pendingScrollRef 'auto'|'smooth' for own sends; smooth only when atBottomRef). flashHighlight: container-relative centering via offsetTop math + `feed.scrollTo`. selectConversation: `window.scrollTo({ top: 0 })` first.
- Socket wiring: on selectConversation + every (re)connect emit `chat:join { conversationId }`; typing emits `chat:typing { roomKey: 'conv_' + id, userName: myDisplayName, isTyping }` with 2s debounced stop + stop on send (realtime.sendChatTyping(convId, name, true/false, 'conv_' + convId)); mark seen via POST seen (debounced) on open + new-message-while-focused; unread pills from chat:inbox_update unreadCounts map, cleared on open; conversations re-sorted on inbox updates (sortConversations helper).
- Polling fallback when `realtime.isConnected === false` (production has no sockets): poll GET /api/chat/conversations every 15s + selected GET messages every 4s merged by id. One interval effect, fetchers via refs, ZERO synchronous setState inside useEffect bodies (repo eslint enforces react-hooks/set-state-in-effect — use queueMicrotask where needed).
- Deep link: `?conversation=<id>` (and legacy `?room=`) auto-selects after conversations load, URL cleaned via replaceState.
- Client types + helpers module `src/components/chat/types.ts`: DTO interfaces + withFileToken / fileDownloadSrc / mergeMessages / sortConversations pure helpers. Sub-components under `src/components/chat/`: MessageBubble.tsx, EmojiPicker.tsx, FileCard.tsx, NewGroupModal.tsx (new files — the dead scaffolds are deleted).

## Definition of done (orchestrator will verify)
- `bunx eslint` on owned files: 0 errors 0 warnings.
- `bun build --transpile-only --external '*'` passes for page + lib files.
- Report EXACTLY which files you created/modified + any contract deviations.
