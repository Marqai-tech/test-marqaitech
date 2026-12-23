/**
 * Chat schema helper — proactively ensures the chat-related columns that the
 * chat routes reference exist on the TENANT database.
 *
 * WHY THIS EXISTS:
 *   The runtime withSchemaSync() wrapper is REACTIVE — it only heals the
 *   schema after a query fails with "column does not exist". But calling
 *   withSchemaSync(() => Promise.resolve()) is a no-op because the inner
 *   function never throws. Meanwhile, the build-time tenant-schema-sync.js
 *   may not have run for every tenant DB, so columns like isHidden /
 *   hiddenAt / deletedAt / deletedBy / ChatMessage.deletedAt can be missing
 *   on tenant DBs even though they exist in schema.prisma and the platform DB.
 *
 *   This helper runs idempotent ALTER TABLE statements directly on the tenant
 *   DB via $executeRawUnsafe, proactively, at the top of each chat route.
 *
 *   The success cache is PER DATABASE CLIENT (WeakMap keyed on the PrismaClient
 *   instance), so a second tenant DB routed through the same process is still
 *   healed correctly instead of being skipped for up to 5 minutes.
 */

const CHAT_COLUMN_STATEMENTS: string[] = [
  `ALTER TABLE "ChatRoom" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3)`,
  `ALTER TABLE "ChatRoom" ADD COLUMN IF NOT EXISTS "deletedBy" TEXT`,
  `ALTER TABLE "ChatRoomMember" ADD COLUMN IF NOT EXISTS "isHidden" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "ChatRoomMember" ADD COLUMN IF NOT EXISTS "hiddenAt" TIMESTAMP(3)`,
  `ALTER TABLE "ChatRoomMember" ADD COLUMN IF NOT EXISTS "lastReadAt" TIMESTAMP(3)`,
  `ALTER TABLE "ChatRoom" ADD COLUMN IF NOT EXISTS "aiAgentEnabled" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3)`,
  // ChatMessage soft-delete + edit columns — required by PATCH/DELETE message
  // routes. Missing columns here caused "column does not exist" → HTTP 500 on
  // message deletion/edit for tenant DBs provisioned before these columns
  // were added to schema.prisma.
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "isDeleted" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3)`,
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "isEdited" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3)`,
  // Teams-style chat (teams-chat contract) — ChatMessage kind/file/delivery
  // columns. 'messageType' discriminates text vs file/image/call_log cards;
  // 'fileUrl' points at /api/chat/files/<ChatFile.id>; 'status' drives the
  // seen ticks ('sent' | 'delivered' | 'seen').
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "messageType" TEXT NOT NULL DEFAULT 'text'`,
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "fileUrl" TEXT`,
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "fileName" TEXT`,
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'sent'`,
  // @-mentions (Issue 1) — JSON array of Employee.id strings on the message.
  `ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "mentionedUserIds" TEXT`,
  `CREATE INDEX IF NOT EXISTS "ChatMessage_roomId_createdAt_idx" ON "ChatMessage"("roomId", "createdAt")`,
  // ChatBlock table — for block/unblock feature
  `CREATE TABLE IF NOT EXISTS "ChatBlock" (
    "id" TEXT NOT NULL,
    "blockerId" TEXT NOT NULL,
    "blockedId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatBlock_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ChatBlock_blockerId_blockedId_key" ON "ChatBlock"("blockerId", "blockedId")`,
  `CREATE INDEX IF NOT EXISTS "ChatBlock_blockerId_idx" ON "ChatBlock"("blockerId")`,
  `CREATE INDEX IF NOT EXISTS "ChatBlock_blockedId_idx" ON "ChatBlock"("blockedId")`,
  // ChatFile table — Teams-style chat attachments (teams-chat contract).
  // Binary content is stored as a base64 data URL (same convention as
  // employee photos) so uploads survive Vercel's read-only filesystem;
  // messages reference rows via fileUrl '/api/chat/files/<id>'.
  `CREATE TABLE IF NOT EXISTS "ChatFile" (
    "id" TEXT NOT NULL,
    "uploaderId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "dataUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatFile_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "ChatFile_uploaderId_idx" ON "ChatFile"("uploaderId")`,
  // ChatMessageRead table — per-message read receipts
  `CREATE TABLE IF NOT EXISTS "ChatMessageRead" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatMessageRead_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ChatMessageRead_messageId_userId_key" ON "ChatMessageRead"("messageId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "ChatMessageRead_messageId_idx" ON "ChatMessageRead"("messageId")`,
  `CREATE INDEX IF NOT EXISTS "ChatMessageRead_userId_idx" ON "ChatMessageRead"("userId")`,
  // ChatMessageReaction table — emoji reactions
  `CREATE TABLE IF NOT EXISTS "ChatMessageReaction" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatMessageReaction_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "ChatMessageReaction_messageId_userId_emoji_key" ON "ChatMessageReaction"("messageId", "userId", "emoji")`,
  `CREATE INDEX IF NOT EXISTS "ChatMessageReaction_messageId_idx" ON "ChatMessageReaction"("messageId")`,
  `CREATE INDEX IF NOT EXISTS "ChatMessageReaction_userId_idx" ON "ChatMessageReaction"("userId")`,
  // CallLog table — MiroTalk SFU call history / ringing state (REQ-COL-05/06).
  // Call state MUST live in the DB (not in memory) so call signaling works
  // across stateless Vercel function instances and survives page refreshes.
  `CREATE TABLE IF NOT EXISTS "CallLog" (
    "id" TEXT NOT NULL,
    "callType" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'native_webrtc',
    "initiatorId" TEXT NOT NULL,
    "roomId" TEXT,
    "meetingUrl" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "durationSec" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'initiated',
    "consentForRecording" BOOLEAN NOT NULL DEFAULT false,
    "transcriptUrl" TEXT,
    "transcriptStatus" TEXT NOT NULL DEFAULT 'none',
    "summaryText" TEXT,
    "isE2EE" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CallLog_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "CallLog_initiatorId_idx" ON "CallLog"("initiatorId")`,
  `CREATE INDEX IF NOT EXISTS "CallLog_roomId_idx" ON "CallLog"("roomId")`,
  `CREATE INDEX IF NOT EXISTS "CallLog_startedAt_idx" ON "CallLog"("startedAt")`,
  // CallParticipant table — who was invited/joined each call
  `CREATE TABLE IF NOT EXISTS "CallParticipant" (
    "id" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3),
    "leftAt" TIMESTAMP(3),
    "connectionQuality" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CallParticipant_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CallParticipant_callId_userId_key" ON "CallParticipant"("callId", "userId")`,
  `CREATE INDEX IF NOT EXISTS "CallParticipant_callId_idx" ON "CallParticipant"("callId")`,
  // Native WebRTC meetings — shareable room code on CallLog.
  `ALTER TABLE "CallLog" ADD COLUMN IF NOT EXISTS "meetingCode" TEXT`,
  // Postgres unique indexes treat NULLs as distinct, so this is effectively
  // a partial unique index — only rows WITH a code are constrained.
  `CREATE UNIQUE INDEX IF NOT EXISTS "CallLog_meetingCode_key" ON "CallLog"("meetingCode")`,
  `CREATE INDEX IF NOT EXISTS "CallLog_meetingCode_idx" ON "CallLog"("meetingCode")`,
  // CallSignal table — DB-relayed WebRTC signaling (offer/answer/ICE/media).
  // Call state lives in Postgres, so signaling works identically across
  // stateless Vercel function instances and survives page refreshes.
  `CREATE TABLE IF NOT EXISTS "CallSignal" (
    "id" SERIAL NOT NULL,
    "callId" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "toUserId" TEXT,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CallSignal_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "CallSignal_callId_toUserId_id_idx" ON "CallSignal"("callId", "toUserId", "id")`,
  `CREATE INDEX IF NOT EXISTS "CallSignal_callId_id_idx" ON "CallSignal"("callId", "id")`,
];

/**
 * Per-database-client success cache. Each tenant DB has its own PrismaClient
 * instance, so keying on the object guarantees we never skip healing a
 * different tenant DB because another one was healed recently.
 */
const healedClients = new WeakMap<object, number>();
const CHAT_SYNC_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Ensures the chat schema columns exist on the given database connection.
 * Safe to call on every request — cached per DB client for 5 minutes.
 *
 * @param db - The PrismaClient from getDb(request) (tenant DB)
 */
export async function ensureChatSchema(db: {
  $executeRawUnsafe: (query: string) => Promise<unknown>;
}): Promise<void> {
  const cachedAt = healedClients.get(db);
  if (cachedAt !== undefined && Date.now() - cachedAt < CHAT_SYNC_TTL_MS) return;

  let allOk = true;
  for (const stmt of CHAT_COLUMN_STATEMENTS) {
    try {
      await db.$executeRawUnsafe(stmt);
    } catch (err: unknown) {
      const msg = err && (err as Error).message ? (err as Error).message : String(err);
      // "already exists" / "duplicate" is expected and fine
      if (!/already exists|duplicate/i.test(msg)) {
        allOk = false;
        console.warn('[ensureChatSchema] Statement failed (non-fatal):', msg.substring(0, 140));
      }
    }
  }

  // Only cache success — a partially failed DB will be retried on the next
  // request instead of staying broken for 5 minutes.
  if (allOk) healedClients.set(db, Date.now());
}
