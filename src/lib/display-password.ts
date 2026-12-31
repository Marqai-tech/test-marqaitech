/**
 * Directory "view password" support (Employee Dashboard → Directory).
 *
 * The login password itself is always stored bcrypt-hashed (User.password).
 * To let HR *see and copy* the exact password an employee logs in with,
 * the plaintext is mirrored into User.displayPassword — and this helper is
 * the ONLY way that column is written. Every code path that writes the
 * bcrypt hash (credentials assign/reset, invite, bulk import, self-service
 * change-password, forgot-password reset) MUST call storeDisplayPassword()
 * so the Directory always shows the password that actually works at login.
 *
 * Column lifecycle: build-time tenant-schema-sync creates it from
 * prisma/schema.prisma; ensureDisplayPasswordColumn() adds it inline
 * (ADD COLUMN IF NOT EXISTS) so the feature also works on databases the
 * build-time sync has not reached yet.
 */

type RawDb = {
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<number>;
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
};

/** Idempotently make sure the User.displayPassword column exists. */
export async function ensureDisplayPasswordColumn(db: RawDb | null | undefined): Promise<void> {
  if (!db) return;
  try {
    await db.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "displayPassword" TEXT`);
  } catch {
    /* column already exists / no permission — non-fatal */
  }
}

/**
 * Mirror the plaintext password onto the User row(s) this login account uses.
 * Tenant DB row by id; platform mirror rows are best-effort by id AND by email
 * (a handful of tenant/platform mirror pairs carry different ids).
 */
export async function storeDisplayPassword(
  db: RawDb | null | undefined,
  platformDb: RawDb | null | undefined,
  userId: string | null | undefined,
  pwd: string | null | undefined,
  loginEmail?: string | null,
): Promise<void> {
  if (!db || !userId || !pwd) return;
  const sqlById = `UPDATE "User" SET "displayPassword" = $1, "updatedAt" = NOW() WHERE "id" = $2`;
  try {
    await db.$executeRawUnsafe(sqlById, pwd, userId);
  } catch {
    /* column may not exist yet — non-fatal */
  }
  if (!platformDb) return;
  try {
    await platformDb.$executeRawUnsafe(sqlById, pwd, userId);
  } catch {
    /* no platform mirror row for this id — tenant write is authoritative */
  }
  if (loginEmail) {
    try {
      await platformDb.$executeRawUnsafe(
        `UPDATE "User" SET "displayPassword" = $1, "updatedAt" = NOW()
           WHERE "email" = $2 AND "id" <> $3`,
        pwd,
        loginEmail,
        userId,
      );
    } catch {
      /* non-fatal — the by-id write above already covered the normal case */
    }
  }
}

/**
 * Load every stored display password as a Map<userId, password> for the
 * credentials GET response (admin-only route).
 */
export async function fetchDisplayPasswords(db: RawDb | null | undefined): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!db) return map;
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT "id", "displayPassword" FROM "User" WHERE "displayPassword" IS NOT NULL`,
    )) as Array<{ id: string; displayPassword: string | null }>;
    for (const row of rows || []) {
      if (row?.id && row?.displayPassword) map.set(String(row.id), String(row.displayPassword));
    }
  } catch {
    /* column may not exist yet — non-fatal */
  }
  return map;
}
