import type { PrismaClient } from '@/generated/prisma/client';

/**
 * Task 108 — Runtime schema ensure for the Employee remote check-in columns.
 *
 * Tenant databases are provisioned once and are NOT touched by the
 * build-time schema-sync (which only runs against the platform DB), so any
 * additive Employee columns must be created at request time — the same
 * pattern as ensureAttendanceColumns / ensurePunchEventTable in the punch
 * route. All statements are idempotent (IF NOT EXISTS) and safe to re-run.
 *
 * A WeakSet cache skips repeat work for already-patched PrismaClient
 * instances (tenant clients are cached in tenant-db.ts, so each tenant DB
 * is patched once per server instance).
 */
const ensured = new WeakSet<object>();

const STATEMENTS = [
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "wfhPreApproved" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "mobileCheckInEnabled" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "webCheckInEnabled" BOOLEAN NOT NULL DEFAULT false`,
  // Task 109 — holiday/weekend punch policy (employee-wise):
  // false = remote punches on a holiday/weekend require an APPROVED
  // HOLIDAY_WORK request; true = "open it free on holidays and weekends".
  // Biometric punches are NEVER blocked by this rule.
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "holidayWeekendPunchEnabled" BOOLEAN NOT NULL DEFAULT false`,
  // Punch Configuration (tenant-admin, per employee): office biometric device
  // channel gate (default TRUE — the office terminal is the default channel),
  // the QR-code channel gate and the selfie requirement level for remote
  // punches ('none' | 'optional' | 'mandatory').
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "biometricPunchEnabled" BOOLEAN NOT NULL DEFAULT true`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "qrPunchEnabled" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "selfieRequired" TEXT NOT NULL DEFAULT 'none'`,
];

export async function ensureEmployeeRemoteColumns(db: PrismaClient | any): Promise<void> {
  if (!db || ensured.has(db as object)) return;
  for (const sql of STATEMENTS) {
    await db.$executeRawUnsafe(sql).catch(() => null);
  }
  ensured.add(db as object);
}
