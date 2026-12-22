# Task 3-b — Real-time Socket.io engine (Teams chat)

Agent: chat-realtime service extension
File owned/modified (ONLY): `mini-services/chat-realtime/index.ts` (port 3003 service, extended in place)
Status: DONE — eslint 0 problems (exit 0), `bun build --transpile-only --external '*'` OK. Service NOT started (per instructions).

## Contract items implemented (SOCKET CONTRACT, all 8)

1. **rawToken on socket.data** — auth middleware now stores the raw JWT:
   `(socket.data as UserAuth & { rawToken?: string }).rawToken = token;`
   Connection handler reads it once into `rawToken` for the relays.

2. **/broadcast roomKey extension** — `roomKey` destructured alongside existing fields. Branch order in the POST /broadcast handler:
   `roomKey (non-empty string, sliced ≤160) → recipientIds → roomId → io.emit`
   Existing branch bodies are byte-identical (recipientIds became `else if` only). Emits raw room: `io.to(roomKey.slice(0,160)).emit(event, payload)` — no `room:` prefix.

3. **Auto-clear typing on `chat:message`** — in /broadcast, when `event === 'chat:message'` and payload has string `conversationId` + string `senderId`:
   `clearTyping(<bare id>, senderId)` + `clearTyping('conv_' + id, senderId)` (when different). Placed before the emit branches, next to the existing `message:new` auto-clear.

4. **`chat:join`** — `{ conversationId }` or bare string → `socket.join('conv_' + conversationId.slice(0, 120))`. Room format: `conv_<id>` (matches REST roomKey broadcasts).

5. **`chat:send`** — RELAY ONLY (no persistence): POST `${APP_ORIGIN}/api/chat/conversations/${encodeURIComponent(id)}/messages`, headers `Content-Type: application/json` + `Authorization: Bearer <rawToken>`, body all six fields (`content, messageType, fileUrl, fileName, replyToMessageId, clientId`), `AbortSignal.timeout(8000)`. `APP_ORIGIN = process.env.APP_ORIGIN || 'http://localhost:3000'` (module constant).
   2xx → ack `{ ok: true, message }` (MessageDTO from REST response); non-2xx/throw → ack `{ ok: false, error }`. No ack callback registered → fallback emit `chat:sent` with same payload (+ `clientId` when provided). Never throws; client ack wrapped in try/catch.

6. **`chat:mark_seen`** — relay POST `${APP_ORIGIN}/api/chat/conversations/${encodeURIComponent(id)}/seen` (Bearer rawToken, 8s timeout) → ack `{ ok: true, markedCount }` / `{ ok: false, error }`; fallback emit `chat:seen_ack`.

7. **Disconnect sweep conv_** — rooms prefixed `conv_` now swept: `clearTyping('conv_<id>', myEmployeeId)` AND `clearTyping('<bare id>', myEmployeeId)` (registry may hold either shape). Legacy `room:`/`dm_`/`group_` sweep unchanged.

8. **broadcastTyping conv_ emit** — when the registry key starts with `conv_`, broadcastTyping additionally emits to the `conv_<id>` room:
   `chat:typing { roomKey: 'conv_<id>', userId, userName, isTyping }` (legacy `room:<id>` emit unchanged). Covers ALL server-side auto-clears (8s expiry, disconnect sweep, message-send clears) so `chat:join` members receive the stop.

## Events consumed/produced (for 3-c)
- Client → server: `chat:join { conversationId }`, `chat:send { conversationId, content, messageType?, fileUrl?, fileName?, replyToMessageId?, clientId? }` (+optional ack), `chat:mark_seen { conversationId }` (+optional ack); all legacy events intact.
- Server → client: `chat:sent` (fallback ack), `chat:seen_ack` (fallback ack), `chat:typing { roomKey | conversationId, userId, userName, isTyping }`; /broadcast now supports REST `roomKey: 'conv_<id>'` targeting so `chat:message` / `chat:seen_update` reach `chat:join` members.

## Preserved behavior
Port 3003, auth middleware flow, presence (online:list / presence:init / presence:sync / presence:update / user:online / user:offline), call signaling, typing registry, `room:join`/`room:leave`, legacy typing/read/reaction events, /health, /presence, /broadcast secret + legacy branches — all untouched except the additive changes above.

## Deviations (minor, additive)
- Ack payloads for `chat:send` also carry `clientId` (echo) — superset of the contract shape, used by 3-c for optimistic-send dedupe; `chat:sent` fallback always carried it per contract.
- `chat:mark_seen` URL uses `encodeURIComponent(id)` (contract wrote `${id}` raw — ids are cuids, encoding is a no-op).
- Seen relay POST sends an empty JSON body (endpoint takes none; avoids body-less POST edge cases). Timeout 8s matching chat:send.
- Header doc comment updated to document roomKey + new events (same file, comments only).

## Validation
- `bunx eslint mini-services/chat-realtime/index.ts` → exit 0.
- `bun build mini-services/chat-realtime/index.ts --transpile-only --external '*' --outdir /tmp/t3b` → OK (1 module, exit 0).
- Service NOT started; no other files touched; no git commands run.
