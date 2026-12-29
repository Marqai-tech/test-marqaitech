/**
 * Employee Growth History (HRMS_BUG_589) — one explicit entry per career event.
 *
 * The Growth Path History page used to reconstruct the journey from several
 * unrelated tables; grade / designation changes and probation confirmations had
 * no representation at all, and transfer events showed the transfer TYPE in the
 * "by" slot instead of the approver. This module gives every event a row:
 *
 *   EmployeeGrowthEvent (runtime table, additive DDL — same pattern as
 *   Promotion's runtime columns):
 *     id, employeeId, eventType, eventDate, fromLabel, toLabel, reason,
 *     approvedBy, sourceTable, sourceId, requestNo, createdBy, createdAt
 *   UNIQUE (employeeId, eventType, sourceTable, sourceId) — writing the same
 *   source twice (e.g. a retry after a crash) is a no-op.
 *
 * Event types: promotion | grade_change | designation_change | transfer |
 *              confirmation | rejoin
 *
 * Writers: the promotion approval (promotion-effects.ts), transfer finalize
 * (transfer route), probation confirmation (probation finalizer), rejoin approval.
 * The growth-path API reads the table and merges it with the reconstructed
 * legacy events (AuditLog-based grade/designation changes, older rows).
 */

type RawDb = {
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
};

export type GrowthEventType = 'promotion' | 'grade_change' | 'designation_change' | 'transfer' | 'confirmation' | 'rejoin';

export interface GrowthEventInput {
  employeeId: string;
  eventType: GrowthEventType;
  /** ISO date / Date — when the change takes effect (defaults to now). */
  eventDate?: string | Date | null;
  fromLabel?: string | null;
  toLabel?: string | null;
  reason?: string | null;
  approvedBy?: string | null;
  sourceTable: string;
  sourceId: string;
  requestNo?: string | null;
  createdBy?: string | null;
}

const DDL = [
  `CREATE TABLE IF NOT EXISTS "EmployeeGrowthEvent" (
     "id" TEXT NOT NULL,
     "employeeId" TEXT NOT NULL,
     "eventType" TEXT NOT NULL,
     "eventDate" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     "fromLabel" TEXT,
     "toLabel" TEXT,
     "reason" TEXT,
     "approvedBy" TEXT,
     "sourceTable" TEXT NOT NULL,
     "sourceId" TEXT NOT NULL,
     "requestNo" TEXT,
     "createdBy" TEXT,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     CONSTRAINT "EmployeeGrowthEvent_pkey" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeGrowthEvent_source_key" ON "EmployeeGrowthEvent"("employeeId", "eventType", "sourceTable", "sourceId")`,
  `CREATE INDEX IF NOT EXISTS "EmployeeGrowthEvent_employeeId_idx" ON "EmployeeGrowthEvent"("employeeId")`,
];

const schemaEnsured = new WeakSet<object>();

export async function ensureGrowthHistorySchema(db: RawDb): Promise<void> {
  if (schemaEnsured.has(db)) return;
  for (const sql of DDL) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
  schemaEnsured.add(db);
}

function txt(v: unknown, max = 500): string | null {
  const s = v === null || v === undefined ? '' : String(v).trim();
  return s ? s.slice(0, max) : null;
}

/**
 * Record one growth event. Idempotent per (employeeId, eventType, sourceTable,
 * sourceId): a second call for the same source only refreshes the labels/reason/
 * approver and returns false (not a new entry). Best-effort — never throws.
 */
export async function recordGrowthEvent(db: RawDb, input: GrowthEventInput): Promise<boolean> {
  try {
    await ensureGrowthHistorySchema(db);
    const when = input.eventDate ? new Date(input.eventDate) : new Date();
    const eventDate = isNaN(when.getTime()) ? new Date() : when;
    const id = `gse-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const rows = (await db.$queryRawUnsafe(
      `INSERT INTO "EmployeeGrowthEvent"
         ("id","employeeId","eventType","eventDate","fromLabel","toLabel","reason","approvedBy","sourceTable","sourceId","requestNo","createdBy","createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
       ON CONFLICT ("employeeId","eventType","sourceTable","sourceId")
       DO UPDATE SET "fromLabel" = COALESCE(EXCLUDED."fromLabel", "EmployeeGrowthEvent"."fromLabel"),
                     "toLabel" = COALESCE(EXCLUDED."toLabel", "EmployeeGrowthEvent"."toLabel"),
                     "reason" = COALESCE(EXCLUDED."reason", "EmployeeGrowthEvent"."reason"),
                     "approvedBy" = COALESCE(EXCLUDED."approvedBy", "EmployeeGrowthEvent"."approvedBy"),
                     "requestNo" = COALESCE(EXCLUDED."requestNo", "EmployeeGrowthEvent"."requestNo")
       RETURNING (xmax = 0) AS "inserted"`,
      id, input.employeeId, input.eventType, eventDate.toISOString(),
      txt(input.fromLabel), txt(input.toLabel), txt(input.reason, 1000), txt(input.approvedBy, 200),
      input.sourceTable, input.sourceId, txt(input.requestNo, 40), txt(input.createdBy, 100),
    ).catch(() => []) as Array<{ inserted?: unknown }>) || [];
    // pg returns `inserted` as a bit string ("0" / "1") or boolean depending on the driver.
    const raw = rows?.[0]?.inserted;
    return raw === undefined ? true : raw === true || raw === '1' || raw === 1 || raw === 't';
  } catch {
    return false;
  }
}

/** Human label of the event types for the UI / CSV. */
export const GROWTH_EVENT_LABELS: Record<GrowthEventType, string> = {
  promotion: 'Promotion',
  grade_change: 'Grade change',
  designation_change: 'Designation change',
  transfer: 'Transfer',
  confirmation: 'Confirmation',
  rejoin: 'Rejoin',
};
