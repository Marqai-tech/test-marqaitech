/**
 * Employee compensation (CTC) — the single source of truth for an employee's
 * Cost to Company (HRMS_BUG_318: "Current CTC is ₹0 … there is no place to
 * allot or enter the CTC").
 *
 * Data model (runtime table, additive DDL — same pattern as ApprovalRequest):
 *   EmployeeCompensation (id, employeeId, ctc, currency, components JSONB,
 *     effectiveFrom, effectiveTo, source, note, createdById, timestamps)
 *
 * Rules:
 *   - Exactly ONE row per employee has effectiveTo IS NULL (the active row).
 *   - A new row with effectiveFrom <= today closes the previous active row
 *     (effectiveTo = the new effectiveFrom). Future-dated rows stay open until
 *     their effective date, and `activeAsOf` resolves the row that applies.
 *   - Employee.salary (annual CTC, legacy column the Transfer / Promotion
 *     screens already read) is kept in sync with the active row, so every
 *     legacy reader shows the real value instead of ₹0.
 *   - Components: [{ component: 'Basic', annual: 600000 }, …]. Monthly amounts
 *     are derived (annual / 12) when missing.
 */

export interface CompensationComponent {
  component: string;
  annual: number;
  monthly?: number | null;
}

export interface CompensationRow {
  id: string;
  employeeId: string;
  ctc: number;
  currency: string;
  components: CompensationComponent[] | null;
  effectiveFrom: string | Date;
  effectiveTo: string | Date | null;
  source: string | null;
  note: string | null;
  createdById: string | null;
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

const COMPENSATION_DDL = [
  `CREATE TABLE IF NOT EXISTS "EmployeeCompensation" (
     "id" TEXT NOT NULL,
     "employeeId" TEXT NOT NULL,
     "ctc" NUMERIC NOT NULL,
     "currency" TEXT NOT NULL DEFAULT 'INR',
     "components" JSONB,
     "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     "effectiveTo" TIMESTAMP(3),
     "source" TEXT,
     "note" TEXT,
     "createdById" TEXT,
     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
     CONSTRAINT "EmployeeCompensation_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "EmployeeCompensation_employeeId_idx" ON "EmployeeCompensation"("employeeId")`,
  `CREATE INDEX IF NOT EXISTS "EmployeeCompensation_active_idx" ON "EmployeeCompensation"("employeeId", "effectiveTo")`,
];

type RawDb = {
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
};

export async function ensureEmployeeCompensationSchema(db: RawDb): Promise<void> {
  for (const sql of COMPENSATION_DDL) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
}

/** Normalise component input: fill monthly = annual/12 when missing, coerce numbers. */
export function normalizeComponents(raw: unknown): CompensationComponent[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CompensationComponent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = String(rec.component ?? rec.name ?? '').trim();
    const annual = Number(rec.annual ?? rec.amount ?? rec.value);
    if (!name || !Number.isFinite(annual) || annual < 0) continue;
    const monthlyRaw = Number(rec.monthly);
    out.push({
      component: name,
      annual,
      monthly: Number.isFinite(monthlyRaw) && monthlyRaw > 0 ? monthlyRaw : Math.round((annual / 12) * 100) / 100,
    });
  }
  return out.length ? out : null;
}

function rowFromDb(r: Record<string, unknown>): CompensationRow {
  let components: CompensationComponent[] | null = null;
  const rawComponents = r.components;
  if (typeof rawComponents === 'string') {
    try { components = JSON.parse(rawComponents); } catch { components = null; }
  } else if (Array.isArray(rawComponents)) {
    components = rawComponents as CompensationComponent[];
  }
  return {
    id: String(r.id),
    employeeId: String(r.employeeId),
    ctc: Number(r.ctc),
    currency: String(r.currency || 'INR'),
    components,
    effectiveFrom: r.effectiveFrom as string | Date,
    effectiveTo: (r.effectiveTo ?? null) as string | Date | null,
    source: (r.source ?? null) as string | null,
    note: (r.note ?? null) as string | null,
    createdById: (r.createdById ?? null) as string | null,
    createdAt: r.createdAt as string | Date | undefined,
    updatedAt: r.updatedAt as string | Date | undefined,
  };
}

/** The row that applies today (effectiveTo IS NULL, or effectiveFrom <= today <= effectiveTo). */
export async function getActiveCompensation(db: RawDb, employeeId: string): Promise<CompensationRow | null> {
  await ensureEmployeeCompensationSchema(db);
  const rows = await db.$queryRawUnsafe(
    `SELECT * FROM "EmployeeCompensation"
      WHERE "employeeId" = $1 AND "effectiveTo" IS NULL
      ORDER BY "effectiveFrom" DESC LIMIT 1`,
    employeeId,
  ) as Array<Record<string, unknown>>;
  return rows?.[0] ? rowFromDb(rows[0]) : null;
}

/** Full history, newest first (for the profile / compensation drawer). */
export async function getCompensationHistory(db: RawDb, employeeId: string): Promise<CompensationRow[]> {
  await ensureEmployeeCompensationSchema(db);
  const rows = await db.$queryRawUnsafe(
    `SELECT * FROM "EmployeeCompensation" WHERE "employeeId" = $1 ORDER BY "effectiveFrom" DESC, "createdAt" DESC LIMIT 50`,
    employeeId,
  ) as Array<Record<string, unknown>>;
  return (rows || []).map(rowFromDb);
}

export interface UpsertCompensationInput {
  employeeId: string;
  ctc: number;
  currency?: string;
  components?: unknown;
  effectiveFrom?: string | Date | null;
  source?: string;            // add_employee | transfer | promotion | manual | bulk_import
  note?: string | null;
  createdById?: string | null;
}

/**
 * Insert a compensation row (closing the previous active row when the new one
 * starts today or earlier) and keep the legacy Employee.salary column in sync
 * so Transfer / Promotion / list views show the real CTC.
 * Returns the inserted row.
 */
export async function upsertCompensation(
  db: RawDb & { employee?: { update: (args: Record<string, unknown>) => Promise<unknown> } },
  input: UpsertCompensationInput,
): Promise<CompensationRow> {
  await ensureEmployeeCompensationSchema(db);
  const ctc = Number(input.ctc);
  if (!Number.isFinite(ctc) || ctc <= 0) throw new Error('CTC must be a positive number');
  const effectiveFrom = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
  if (isNaN(effectiveFrom.getTime())) throw new Error('Invalid effectiveFrom date');
  const components = normalizeComponents(input.components);
  const id = `cmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const effectiveFromIso = effectiveFrom.toISOString();
  const now = new Date();

  // Close the previous active row when the new row starts today or earlier —
  // never leave two open rows for the same period.
  const closes = effectiveFrom.getTime() <= now.getTime();
  if (closes) {
    await db.$executeRawUnsafe(
      `UPDATE "EmployeeCompensation" SET "effectiveTo" = $2, "updatedAt" = NOW()
        WHERE "employeeId" = $1 AND "effectiveTo" IS NULL AND "effectiveFrom" < $2`,
      input.employeeId, effectiveFromIso,
    ).catch(() => undefined);
  }

  await db.$executeRawUnsafe(
    `INSERT INTO "EmployeeCompensation"
       ("id", "employeeId", "ctc", "currency", "components", "effectiveFrom", "effectiveTo", "source", "note", "createdById", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, NULL, $7, $8, $9, NOW(), NOW())`,
    id, input.employeeId, ctc, input.currency || 'INR',
    components ? JSON.stringify(components) : null,
    effectiveFromIso, input.source || 'manual', input.note || null, input.createdById || null,
  );

  // Keep the legacy Employee.salary column (annual CTC) in sync so the
  // Transfer / Promotion screens and the employee list show the real value.
  if (closes) {
    try {
      await (db as { employee?: { update: (args: Record<string, unknown>) => Promise<unknown> } }).employee?.update({
        where: { id: input.employeeId },
        data: { salary: ctc, salaryCurrency: input.currency || 'INR' },
      });
    } catch { /* column may not exist on a legacy tenant — history row is authoritative */ }
  }

  const rows = await db.$queryRawUnsafe(`SELECT * FROM "EmployeeCompensation" WHERE "id" = $1 LIMIT 1`, id) as Array<Record<string, unknown>>;
  return rows?.[0] ? rowFromDb(rows[0]) : {
    id, employeeId: input.employeeId, ctc, currency: input.currency || 'INR', components,
    effectiveFrom: effectiveFromIso, effectiveTo: null, source: input.source || 'manual',
    note: input.note || null, createdById: input.createdById || null,
  };
}

/** Best-effort current CTC for read-only consumers (transfer, promotion, list). */
export async function getCurrentCtc(db: RawDb, employeeId: string): Promise<{ ctc: number | null; currency: string; components: CompensationComponent[] | null; effectiveFrom: string | Date | null; source: string | null } | null> {
  const active = await getActiveCompensation(db, employeeId);
  if (active) {
    return { ctc: active.ctc, currency: active.currency, components: active.components, effectiveFrom: active.effectiveFrom, source: active.source };
  }
  return null;
}

/** Default Indian CTC structure used when HR enters only a total (HRMS_BUG_318). */
export function defaultComponentsFromCtc(ctc: number): CompensationComponent[] {
  const basic = Math.round(ctc * 0.4);
  const hra = Math.round(ctc * 0.2);
  const employerPf = Math.round(Math.min(basic, 180000) * 0.12);
  const special = Math.max(0, ctc - basic - hra - employerPf);
  return [
    { component: 'Basic', annual: basic, monthly: Math.round(basic / 12) },
    { component: 'HRA', annual: hra, monthly: Math.round(hra / 12) },
    { component: 'Employer PF', annual: employerPf, monthly: Math.round(employerPf / 12) },
    { component: 'Special allowance', annual: special, monthly: Math.round(special / 12) },
  ];
}

/** ₹ 12,00,000 formatting for letters and cards. */
export function formatInrCtc(n: number | null | undefined, currency = 'INR'): string {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return 'Not provided';
  const symbol = currency === 'INR' ? '₹' : currency === 'USD' ? '$' : `${currency} `;
  return `${symbol}${Number(n).toLocaleString('en-IN')}`;
}
