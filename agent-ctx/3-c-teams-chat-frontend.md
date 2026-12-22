# Task 3-c — Teams-Style Chat Frontend (work record)

Agent: 3-c (Frontend) · Project root: `/home/z/hrms-dev` · Contract: `agent-ctx/teams-chat-contract.md` (FRONTEND CONTRACT section)
Status: COMPLETE — eslint 0/0, bun transpile-only build OK, scoped tsc clean on owned files.

## Files created / modified / deleted

### Modified
- `src/lib/chat-realtime-client.ts` — EXTENDED (all pre-existing listeners/behavior intact):
  - New exported payload types: `ChatMessageEvent`, `ChatInboxUpdateEvent`, `ChatSeenUpdateEvent`, `ChatNewConversationEvent`.
  - New option listeners: `onChatMessage` / `onInboxUpdate` / `onSeenUpdate` / `onNewConversation` — plain `socket.on('chat:message'|'chat:inbox_update'|'chat:seen_update'|'chat:new_conversation')` registrations in the same useEffect pattern, with shape guards.
  - New helper `joinConversation(conversationId)` → emits `chat:join { conversationId }`.
  - `chat:typing` listener guard relaxed to accept events carrying EITHER `conversationId` OR `roomKey` (required: the service's conv_-shaped auto-clears ride only `roomKey: 'conv_<id>'` with no `conversationId`; previously those would have been dropped). Legacy events still pass unchanged.
  - `react-hooks/refs` compliance: `optionsRef.current = options` moved from render into a per-render effect; `socket` returned via a lazy getter (no ref read during render). No other consumers exist (grep verified) and no behavior changed.

### Created (new)
- `src/components/chat/types.ts` — DTOs (`ConversationDTO`, `ConversationMemberDTO`, `ConversationLastMessageDTO`, `MessageDTO` + client-only `clientId/pending/failed` flags, `EmployeeDirectoryEntry`) + pure helpers `withFileToken` (token + optional `&v=` cache-buster), `fileDownloadSrc` (token + `&download=1`), `mergeMessages` (dedupe across BOTH `id` and `clientId` axes; server rows replace pending/failed twins; oldest→newest), `sortConversations` (lastMessageAt DESC, nulls LAST, then createdAt DESC).
- `src/components/chat/MessageBubble.tsx` — own right purple `bg-[#5B3FD4] text-white rounded-2xl rounded-br-md`; others left `bg-white border rounded-2xl rounded-bl-md` + group sender name `text-xs font-semibold text-[#5B3FD4]`; EmployeeAvatar column (received, run-start only); reply quote (`border-l-2 bg-black/5 rounded px-2 py-1 text-xs`, click → `onQuoteClick` → flash target by `data-message-id`); image rows (`rounded-xl max-w-xs`, click → lightbox via `withFileToken`); file rows via FileCard; seen ticks (own): `TbChecks text-sky-500` when `status==='seen'`, else `TbCheck text-gray-200`; pending "Sending…" + red failed state ("Not delivered — retry"); hover Reply action; `data-message-id` on every row.
- `src/components/chat/EmojiPicker.tsx` — 48-emoji grid popover, Escape + click-outside close, aria-labelled buttons.
- `src/components/chat/FileCard.tsx` — icon + name + size + download anchor (`fileDownloadSrc` → `?token=…&download=1`), own/other variants.
- `src/components/chat/NewGroupModal.tsx` — shadcn Dialog; name input (≤120), searchable checkbox member list, Create (min 1 member) → POST `/api/chat/conversations/group` → `onCreated(conversation)`. Mounted only while open ⇒ fresh inner form per open, no reset effects.

### Deleted (verified orphans first — grep across `src/` + `mini-services/` found zero importers)
- `src/components/chat/ChatPage.tsx`, `AttachmentView.tsx`, `Avatar.tsx`, `CallModal.tsx`, `GroupCreateModal.tsx`, `ProfileModal.tsx` (old `types.ts` in the same folder was rewritten in place — it belonged to the same dead scaffold family, also imported nowhere).

### Rewritten
- `src/app/(dashboard)/collaboration/chat/page.tsx` — full rewrite (~1450 lines), default export `ChatPage`, 'use client'.

## Component structure (one line each)
- `ChatPage` — root `<div className="space-y-4">`; breadcrumb block (h2 "Chat" + nav) ONLY when no conversation open, else `<div className="h-1" />`.
- Two-pane shell — `flex overflow-hidden rounded-xl border … shadow-sm` + `h-[calc(100vh-120px)]` (open) / `h-[calc(100vh-190px)]` (empty) + `min-h-[560px]` (keeps `flex`).
- `<aside>` sidebar — `w-full md:w-80 shrink-0 flex-col border-r bg-[#F5F6FA]`, `hidden md:flex` when a conversation is open; search input ("Search chats and people...") + purple "+ New Group" button; sections "RECENT CHATS & CHANNELS" (avatar rows, title, sender-first-name/snippet preview, `📎 fileName` / "Photo", HH:MM-or-`Dec 19` timestamp, purple unread pill `min-w-5 rounded-full bg-[#5B3FD4]`, active row `bg-[#EDE9FB]`) and collapsible "ALL EMPLOYEES" (EmployeeAvatar rows; click → POST `/api/chat/conversations/direct` → select).
- `<section aria-label="Conversation">` main pane — hidden on mobile until a conversation opens.
- Header `h-16` — md:hidden back button (aria "Back to chats"), avatar + title + status ("Online"/"Offline" from presenceStore / "N members"), purple `Start audio call` + `Start video call` icon buttons.
- Message feed `flex-1 overflow-y-auto px-4 py-3 relative` + `scrollContainerRef`; day dividers "Today"/"Yesterday"/"DD MMM YYYY"; 5-minute sender grouping; `call_log` rows render as centered call chips; "Load earlier messages" cursor button.
- Typing strip `h-5` directly above composer — 3 animated CSS dots + "<Name> is typing..." / "A and B are typing..." / "A, B and N more are typing...".
- Composer `border-t p-3` — reply chip (X to cancel), uploading chip, emoji button, paperclip + hidden input (accept `.pdf,.png,.jpg,.jpeg,.docx,.zip`), auto-expanding textarea (rows 1→5, Enter send / Shift+Enter newline), purple Send (aria "Send message", disabled when empty).
- Overlays — image lightbox (fixed overlay, Escape/backdrop close), NewGroupModal, `<MiroCallOverlay controller={miro} />`.

## Contract confirmations
- **Bubbles**: own right purple rounded-br-md / others left white bordered rounded-bl-md, group sender name above; grouping within 5 min; call_log chips. ✔
- **Ticks**: own = TbCheck grey `text-gray-200` → TbChecks `text-sky-500` on seen; live flip via `chat:seen_update` (guarded to open conversation + non-self seer). ✔
- **Typing**: indicator above composer driven by `chat:typing` matching `roomKey === 'conv_' + selectedId` AND legacy `conversationId === selectedId`; 6s per-user staleness expiry (armed timer pattern); names from event `userName` → `getEmployeeDisplayName(member)` → "Someone"; multi-typer "A and B are typing...". Emission via `sendChatTyping(convId, myDisplayName, true/false, 'conv_' + convId)` with 2s debounced stop + stop-on-send. ✔
- **Upload → auto-send**: paperclip → POST `/api/chat/upload` (FormData, NO Content-Type header, 15MB client pre-check) → returned `fileUrl/fileName/messageType` auto-sent; uploading chip with file name. ✔
- **Emoji**: ~48-emoji popover, insert at caret, Escape + click-outside. ✔
- **Enter/Shift+Enter**: Enter sends, Shift+Enter newline; textarea auto-expands. ✔
- **Optimistic send**: `crypto.randomUUID()` clientId; temp appended → POST (with `clientId`) → replaced on response; socket echo deduped via `mergeMessages` clientId axis; failure → toast + red failed state + tap-to-retry. ✔
- **Calls (VERBATIM port)**: `useMiroCall({ displayName, myEmployeeId, onFinalized })`; header buttons call `miro.startCall({ roomId, callType, peerName, peerAvatar: chatAvatarSrc(...), peerId })` exactly like the old page; `MiroCallOverlay`; `registerIncomingCallPush()` after 2.5s; service-worker `incoming-call` message ACK bridge; realtime `onCallIncoming/Accepted/Rejected/Ended/Caption` → miro handlers. Only deviation: `peerName` uses `getEmployeeDisplayName` per the contract's global "Names: ALWAYS getEmployeeDisplayName" rule. ✔
- **Groups modal**: shadcn Dialog, name + searchable checkboxes + Create (min 1) → POST group → select + refresh. ✔
- **Presence**: EmployeeAvatar everywhere (green `#22C55E` / red `#EF4444` dots from presenceStore); page mirrors socket online/offline into `usePresenceStore`; header status text live. Purple `#5B3FD4`/`#EDE9FB` palette; sky-blue only on seen ticks. ✔
- **Deep link**: `?conversation=<id>` (legacy `?room=`) auto-selects after first inbox load (also fetches GET `/api/chat/conversations/[id]` when the target isn't in the list — push-jump safe), URL cleaned via `replaceState`. ✔
- **Polling fallback**: when `realtime.isConnected === false` — ONE interval effect: selected feed GET every 4s (merged by id, quiet) + inbox GET every 15s; fetchers via refs. ✔
- **Socket wiring**: `chat:join` on select + every (re)connect (effect on `[selectedId, isConnected]`); mark seen via debounced POST `/seen` on open + on new-message-while-focused; unread pills from `chat:inbox_update` unreadCounts map (cleared optimistically on open); conversations re-sorted on inbox updates via `sortConversations`. ✔
- **Scroll rule (REQUIRED)**: zero `scrollIntoView` calls (comments only); auto-scroll = `scrollContainerRef.current?.scrollTo({ top: scrollHeight, behavior: mode })` driven by `pendingScrollRef` ('auto' on own send/open; smooth only when `atBottomRef`); `atBottomRef` from scroll listener (`scrollHeight - scrollTop - clientHeight < 80`); flashHighlight = container-relative `offsetTop` centering + `feed.scrollTo`; `selectConversation` starts with `window.scrollTo({ top: 0 })`; older-page prepend restores anchor via container math. ✔
- **Layout heights**: shell keeps `flex` + exact `h-[calc(100vh-120px)]` / `h-[calc(100vh-190px)]` + `min-h-[560px]`; breadcrumb hidden (`h-1` spacer) when a conversation is open. ✔
- **Exact aria-labels/strings**: "Start audio call", "Start video call", "Send message", "Search chats and people...", "+ New Group", "RECENT CHATS & CHANNELS", "ALL EMPLOYEES", "Back to chats". ✔
- **ZERO synchronous setState in effect bodies**: ref writes moved to effects; mount fetches wrapped in `queueMicrotask`; join-effect typing reset in `queueMicrotask`; deep-link select in `queueMicrotask`; all other setState in event/interval callbacks. ✔
- **a11y**: aria-labels on every icon button, Escape closes emoji/lightbox (Dialog handles its own), `aria-live` typing strip, aria-current on active row, labelled inputs, sr-only text on the file input. ✔

## Validation results
- `bunx eslint "src/app/(dashboard)/collaboration/chat/page.tsx" src/lib/chat-realtime-client.ts src/components/chat --no-error-on-unmatched-pattern` → **0 errors, 0 warnings** (exit 0).
- `bun build --transpile-only --external '*'` on page.tsx + chat-realtime-client.ts + all 5 chat components → **7 modules bundled, exit 0**.
- Extra (not required): scoped `tsc -p` type-check over the 7 owned files → **0 errors in owned files** (2 pre-existing errors exist in `src/components/collaboration/MiroCall.tsx:1633` (`setState` typo) and `src/lib/push-client.ts:75` — transitive imports, NOT owned by 3-c, flagged here for the orchestrator).
- No dev servers started; no git commands run.

## Deviations (all minor, justified)
1. **`chat:typing` listener guard widened** (hook): accepts `roomKey`-only events alongside legacy `conversationId` events. Without this, the service's conv_-shaped auto-clears (contract SOCKET §8 emits `{ roomKey: 'conv_<id>', userId, userName, isTyping: false }` with no `conversationId`) would be dropped client-side. Existing legacy events still dispatch identically.
2. **`peerName` via `getEmployeeDisplayName`** instead of raw `${firstName} ${lastName}` concatenation — mandated by the contract's own global "Names: ALWAYS getEmployeeDisplayName" rule.
3. **Call buttons shown for groups too** (both aria-exact buttons; group calls pass `peerName = conversation name`, no `peerId`) — the contract requires the exact "Start audio call"/"Start video call" header buttons; the old page's group dropdown was replaced by the same two buttons to satisfy the exact-label requirement.
4. **Direct-chat sidebar preview omits the sender-first-name prefix** (groups keep "FirstName: snippet") — matches Teams behavior where a 1:1 preview has one sender; `📎 fileName` / "Photo" rules followed exactly.
5. **Added hover "Reply" action on bubbles** — the contract specifies the reply quote/chip flow but no trigger; a minimal hover affordance was required to make the reply feature reachable.
6. **`photoVersion` not appended to image-message URLs** — `withFileToken` supports the optional `&v=` per contract, but file rows carry no photoVersion; appending an unrelated person-photo version would needlessly bust immutable file caching.
7. **Render-phase ref assignments replaced with effect-phase sync** (`react-hooks/refs` is enforced by the repo's Next 16 eslint config and fails even the pre-existing hook code, so the legacy "assign refs during render" pattern could not be kept verbatim; handler-driven ref writes remain). Semantics preserved.
