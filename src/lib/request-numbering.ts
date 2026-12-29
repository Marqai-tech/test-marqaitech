/**
 * Readable running request numbers per tenant and request type
 * (HRMS_BUG_310 — "Request ID is 'term-1798438645747-tn0u7r'" → TERM-001).
 *
 *   TERM-001  termination      RES-001  resignation
 *   TRF-001   transfer         PRM-001  promotion
 *   REQ-001   profile update   ACT-001  activation
 *   PRB-001   probation        REJ-001  rejoin
 *
 * The counter lives in a runtime `RequestSequence` table (additive DDL, same
 * pattern as ApprovalSequence) and is incremented atomically via
 * INSERT .. ON CONFLICT .. RETURNING, so two concurrent requests can never
 * draw the same number. Numbers are never reused — the counter only moves up.
 */

export type RequestNumberType =
  | 'termination'
  | 'resignation'
  | 'transfer'
  | 'promotion'
  | 'profile_update'
  | 'activation'
  | 'probation'
  | 'rejoin';

export const REQUEST_TYPE_PREFIX: Record<string, string> = {
  termination: 'TERM',
  resignation: 'RES',
  transfer: 'TRF',
  promotion: 'PRM',
  profile_update: 'REQ',
  activation: 'ACT',
  probation: 'PRB',
  rejoin: 'REJ',
};

export function requestTypePrefix(type: string): string {
  return REQUEST_TYPE_PREFIX[String(type || '').toLowerCase()] || String(type || 'req').toUpperCase().slice(0, 3);
}

const SEQUENCE_DDL = [
  `CREATE TABLE IF NOT EXISTS "RequestSequence" (
     "tenantId" TEXT NOT NULL,
     "type"     TEXT NOT NULL,
     "lastNo"   INTEGER NOT NULL DEFAULT 0,
     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     CONSTRAINT "RequestSequence_pkey" PRIMARY KEY ("tenantId", "type"))`,
];

export async function ensureRequestSequenceSchema(db: { $executeRawUnsafe: (sql: string) => Promise<unknown> }): Promise<void> {
  for (const sql of SEQUENCE_DDL) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
}

/**
 * Draw the next readable request number for (tenantId, type).
 * Falls back to a timestamped id if the sequence table is unavailable, so a
 * request is never blocked by the numbering service itself.
 */
export async function nextRequestNumber(
  db: { $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>; $queryRawUnsafe?: (sql: string, ...params: unknown[]) => Promise<unknown> },
  tenantId: string | null | undefined,
  type: string,
): Promise<string> {
  const prefix = requestTypePrefix(type);
  if (!tenantId) return `${prefix}-${Date.now()}`;
  try {
    await ensureRequestSequenceSchema(db);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        if (!db.$queryRawUnsafe) break;
        const rows = await db.$queryRawUnsafe(
          `INSERT INTO "RequestSequence" ("tenantId", "type", "lastNo", "updatedAt")
           VALUES ($1, $2, 1, NOW())
           ON CONFLICT ("tenantId", "type")
           DO UPDATE SET "lastNo" = "RequestSequence"."lastNo" + 1, "updatedAt" = NOW()
           RETURNING "lastNo"`,
          tenantId, String(type).toLowerCase(),
        ) as Array<{ lastNo: number | bigint }>;
        const lastNo = Number(rows?.[0]?.lastNo ?? 0);
        if (lastNo > 0) return `${prefix}-${String(lastNo).padStart(3, '0')}`;
      } catch {
        // serialization race — retry; the ON CONFLICT upsert converges
      }
    }
  } catch { /* fall through to the timestamp fallback */ }
  return `${prefix}-${Date.now()}`;
}

/** Pad format used everywhere the number is displayed (TERM-001, PRM-012 …). */
export function formatRequestNumber(prefix: string, no: number): string {
  return `${prefix}-${String(Math.max(1, no)).padStart(3, '0')}`;
}

/**
 * HRMS_BUG_565 — the readable number a lifecycle row shows EVERYWHERE (My
 * Approvals, Approval History, notifications, letters). Rows created before
 * the numbering landed (or before the list route's backfill ran) get one here:
 * the column is created when missing, the stored value wins, and a missing
 * value is drawn and persisted atomically (`WHERE "requestNo" IS NULL` keeps
 * concurrent readers from double-drawing). Falls back to the raw id only when
 * the table/column is unavailable, so callers never leak a fallback REQ-nnn
 * from the shared engine sequence for termination / resignation rows.
 */
export async function ensureRowRequestNo(
  db: { $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>; $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown> },
  tenantId: string | null | undefined,
  type: 'termination' | 'resignation',
  table: 'Termination' | 'Resignation',
  rowId: string,
  current?: string | null,
): Promise<string | null> {
  if (current) return String(current);
  if (!rowId) return null;
  const readStored = async (): Promise<string | null> => {
    const stored = (await db.$queryRawUnsafe(`SELECT "requestNo" FROM "${table}" WHERE "id"=$1 LIMIT 1`, rowId) as Array<{ requestNo: string | null }>)[0]?.requestNo;
    return stored ? String(stored) : null;
  };
  try {
    // Read first — the column exists on every synced tenant; the additive DDL
    // runs only when the read fails (fresh tenant without the column yet).
    let stored: string | null;
    try {
      stored = await readStored();
    } catch {
      await db.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`);
      stored = await readStored();
    }
    if (stored) return stored;
    const drawn = await nextRequestNumber(db, tenantId || null, type);
    await db.$executeRawUnsafe(`UPDATE "${table}" SET "requestNo"=$1 WHERE "id"=$2 AND "requestNo" IS NULL`, drawn, rowId);
    const final = (await db.$queryRawUnsafe(`SELECT "requestNo" FROM "${table}" WHERE "id"=$1 LIMIT 1`, rowId) as Array<{ requestNo: string | null }>)[0]?.requestNo;
    return String(final || drawn);
  } catch {
    return null;
  }
}
