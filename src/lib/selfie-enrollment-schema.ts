import type { PrismaClient } from '@/generated/prisma/client';

/**
 * Selfie Punch — runtime schema ensure for the SelfieEnrollment table and
 * the PunchEvent selfie columns.
 *
 * Tenant databases are provisioned once and are NOT touched by the
 * build-time schema-sync (which only runs against the platform DB), so the
 * table and columns must be created at request time — the same pattern as
 * ensureEmployeeRemoteColumns. All statements are idempotent and safe to
 * re-run. A WeakSet cache skips repeat work per PrismaClient instance.
 */
const ensured = new WeakSet<object>();

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "SelfieEnrollment" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "frontImage" TEXT NOT NULL,
    "leftImage" TEXT NOT NULL,
    "rightImage" TEXT NOT NULL,
    "gpsLat" DOUBLE PRECISION,
    "gpsLng" DOUBLE PRECISION,
    "gpsAccuracy" DOUBLE PRECISION,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SelfieEnrollment_pkey" PRIMARY KEY ("id")
  )`,
  `CREATE INDEX IF NOT EXISTS "SelfieEnrollment_employeeId_idx" ON "SelfieEnrollment"("employeeId")`,
  `CREATE INDEX IF NOT EXISTS "SelfieEnrollment_status_idx" ON "SelfieEnrollment"("status")`,
  `ALTER TABLE "SelfieEnrollment" ADD CONSTRAINT IF NOT EXISTS "SelfieEnrollment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE`,
  `ALTER TABLE "PunchEvent" ADD COLUMN IF NOT EXISTS "selfieData" TEXT`,
  `ALTER TABLE "PunchEvent" ADD COLUMN IF NOT EXISTS "selfieMatch" BOOLEAN`,
  `ALTER TABLE "PunchEvent" ADD COLUMN IF NOT EXISTS "selfieDistance" DOUBLE PRECISION`,
];

export async function ensureSelfieEnrollmentSchema(db: PrismaClient | any): Promise<void> {
  if (!db || ensured.has(db as object)) return;
  for (const sql of STATEMENTS) {
    await db.$executeRawUnsafe(sql).catch(() => null);
  }
  ensured.add(db as object);
}
