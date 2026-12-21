/**
 * One-off: create the PushSubscription table in the PRODUCTION Neon DB.
 * Idempotent (IF NOT EXISTS) — mirrors prisma/schema.prisma model
 * PushSubscription (PascalCase table name — this schema uses no @@map).
 * Run: node scripts/create-push-subscriptions-table.cjs
 */
const { neon } = require('@neondatabase/serverless');

async function main() {
  const fs = require('fs');
  const connectionString = process.env.PROD_DB_URL || fs.readFileSync('/tmp/prod-db-url.txt', 'utf8').trim();
  if (!connectionString) throw new Error('No connection string');
  const masked = connectionString.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@');
  console.log('[push-table] Connecting to:', masked.substring(0, 70));
  const sql = neon(connectionString);

  await sql.query(`
    CREATE TABLE IF NOT EXISTS "PushSubscription" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "endpoint" TEXT NOT NULL,
      "p256dh" TEXT NOT NULL,
      "auth" TEXT NOT NULL,
      "userAgent" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
    )`);
  await sql.query(`CREATE UNIQUE INDEX IF NOT EXISTS "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint")`);
  await sql.query(`CREATE INDEX IF NOT EXISTS "PushSubscription_userId_idx" ON "PushSubscription"("userId")`);
  await sql.query(`ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE`);

  const check = await sql.query(`SELECT count(*)::int AS n FROM "PushSubscription"`);
  console.log('[push-table] OK — PushSubscription table ready. Rows:', check[0].n);
}

main().catch((e) => { console.error('[push-table] FAILED:', e.message); process.exit(1); });
