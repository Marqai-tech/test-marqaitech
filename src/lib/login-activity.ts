import { randomUUID } from 'node:crypto';
import { loginActionOf, type LoginMethod, type LoginOutcome } from '@/lib/employee-reports';

/**
 * Login history — HRMS QA: "Employees → Reports → Login Activity is not showing
 * properly / there is no login history".
 *
 * Every sign-in, sign-out and failed attempt writes ONE row into the runtime
 * table "LoginActivity" of the database the Employees → Reports page reads
 * (`getDb(request)`): the tenant DB for tenant users, the platform DB for super
 * admins. The table is created on demand (CREATE TABLE IF NOT EXISTS — the same
 * self-heal the login route applies to "User") and older copies of the table
 * are widened in place:
 *   - the Prisma model (id / userId / action / ip / userAgent / location / createdAt)
 *   - the seed-tenant-db variant (id / userId / action / ip / userAgent / createdAt)
 * `action` keeps being written ('login' | 'logout' | 'failed_login') so those
 * older readers stay valid; the report uses the richer method / outcome columns.
 *
 * Every write is best-effort: a failed insert must NEVER break a sign-in.
 */

/** Minimal shape the helper needs from a Prisma client (tenant or platform). */
export type LoginHistoryDb = { $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number> };

export interface LoginEventInput {
  userId: string;
  employeeId?: string | null;
  email?: string | null;
  userName?: string | null;
  method: LoginMethod;
  outcome: LoginOutcome;
  /** Stable reason code for failures (invalid_password, account_deactivated, …). */
  reason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  /** Defaults to now. */
  at?: Date;
}

export const LOGIN_ACTIVITY_TABLE = 'LoginActivity';

const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "LoginActivity" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "employeeId" TEXT,
  "email" TEXT,
  "userName" TEXT,
  "at" TIMESTAMP(3),
  "ip" TEXT,
  "userAgent" TEXT,
  "method" TEXT,
  "outcome" TEXT,
  "reason" TEXT,
  "action" TEXT,
  "location" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
  CONSTRAINT "LoginActivity_pkey" PRIMARY KEY ("id")
)`;

/** Columns older copies of the table lack — added in place, idempotent. */
const WIDENING_COLUMNS: Array<[string, string]> = [
  ['"employeeId"', 'TEXT'],
  ['"email"', 'TEXT'],
  ['"userName"', 'TEXT'],
  ['"at"', 'TIMESTAMP(3)'],
  ['"method"', 'TEXT'],
  ['"outcome"', 'TEXT'],
  ['"reason"', 'TEXT'],
  ['"location"', 'TEXT'],
];

const CREATE_INDEX_SQL = `CREATE INDEX IF NOT EXISTS "LoginActivity_createdAt_idx" ON "LoginActivity" ("createdAt")`;

const INSERT_SQL = `INSERT INTO "LoginActivity"
  ("id", "userId", "employeeId", "email", "userName", "at", "ip", "userAgent", "method", "outcome", "reason", "action", "createdAt")
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`;

/** Clients whose table was verified / created in this process (DDL runs once per client). */
const ensuredClients = new WeakSet<object>();

/** Create the table when missing and add the newer columns to older copies. */
export async function ensureLoginActivityTable(db: LoginHistoryDb): Promise<void> {
  if (ensuredClients.has(db)) return;
  await db.$executeRawUnsafe(CREATE_TABLE_SQL);
  for (const [column, type] of WIDENING_COLUMNS) {
    await db.$executeRawUnsafe(`ALTER TABLE "LoginActivity" ADD COLUMN IF NOT EXISTS ${column} ${type}`).catch(() => null);
  }
  await db.$executeRawUnsafe(CREATE_INDEX_SQL).catch(() => null);
  ensuredClients.add(db);
}

/** First IP of x-forwarded-for (proxies append hops) + the user agent, trimmed for storage. */
export function loginRequestMeta(request: Request): { ip: string | null; userAgent: string | null } {
  const forwarded = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '';
  const ip = forwarded.split(',')[0].trim() || null;
  const userAgent = (request.headers.get('user-agent') || '').slice(0, 512) || null;
  return { ip, userAgent };
}

/**
 * Write one login-history row. Resolves to true when the row was stored, false
 * when it was skipped (table unavailable, FK to a user missing in that DB, …) —
 * callers treat a `false` as "nothing happened", never as an error.
 */
export async function recordLoginEvent(db: LoginHistoryDb, event: LoginEventInput): Promise<boolean> {
  try {
    await ensureLoginActivityTable(db);
    const at = event.at || new Date();
    await db.$executeRawUnsafe(
      INSERT_SQL,
      randomUUID(),
      event.userId,
      event.employeeId ?? null,
      event.email ?? null,
      event.userName ?? null,
      at,
      event.ip ?? null,
      event.userAgent ?? null,
      event.method,
      event.outcome,
      event.reason ?? null,
      loginActionOf(event.method, event.outcome),
      at,
    );
    return true;
  } catch (error) {
    // Re-run the DDL next time — the table may have been dropped / altered underneath us.
    ensuredClients.delete(db);
    console.warn('[login-activity] history write skipped (non-fatal):', (error as Error).message);
    return false;
  }
}
