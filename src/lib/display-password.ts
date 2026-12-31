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
 * DB topology hardening (Directory password fix):
 * The login ladder checks the PLATFORM DB first, then the tenant DB — so the
 * password that ACTUALLY works can live in either database, and a tenant
 * User row can carry a different id than the platform mirror row. Reads and
 * writes below therefore cover BOTH databases, keyed by id AND by email:
 *   - storeDisplayPassword   → tenant by id + tenant by email + platform by
 *     id + platform by email (every write failure is logged, never silent).
 *   - fetchDisplayPasswords  → merged Map<userId, password> (platform wins —
 *     the platform row is what the login ladder verifies first).
 *   - fetchDisplayPasswordByEmails → merged Map<lowercased email, password>.
 *
 * Column lifecycle: prisma/schema.prisma (User.displayPassword) + the
 * build-time tenant-schema-sync create it; ensureDisplayPasswordColumn()
 * adds it inline (ADD COLUMN IF NOT EXISTS) so the feature also works on
 * databases the build-time sync has not reached yet.
 */

type RawDb = {
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<number>;
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
};

const SQL_BY_ID = `UPDATE "User" SET "displayPassword" = $1, "updatedAt" = NOW() WHERE "id" = $2`;
const SQL_BY_EMAIL = `UPDATE "User" SET "displayPassword" = $1, "updatedAt" = NOW() WHERE LOWER("email") = LOWER($2) AND "id" <> $3`;

/** Idempotently make sure the User.displayPassword column exists. */
export async function ensureDisplayPasswordColumn(db: RawDb | null | undefined): Promise<void> {
  if (!db) return;
  try {
    await db.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "displayPassword" TEXT`);
  } catch (err) {
    // Diagnostic: a silently-missing column was the #1 reason the Directory
    // showed "Not set" for every employee. Never fatal — the SELECTs below
    // degrade to empty maps — but log it so the cause is visible in runtime logs.
    console.warn(
      '[display-password] ensureDisplayPasswordColumn failed:',
      err instanceof Error ? err.message : err,
    );
  }
}

async function execOrWarn(db: RawDb | null | undefined, label: string, sql: string, ...params: unknown[]): Promise<boolean> {
  if (!db) return false;
  try {
    await db.$executeRawUnsafe(sql, ...params);
    return true;
  } catch (err) {
    console.warn(
      `[display-password] ${label} failed:`,
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}

/**
 * Mirror the plaintext password onto EVERY User row this login account can
 * resolve: tenant DB by id, tenant DB by email, platform DB by id, platform
 * DB by email. The login ladder (platform first, then tenant) accepts both
 * the account id and the email, so covering all four targets guarantees the
 * Directory mirror matches whatever row the employee actually logs into.
 */
export async function storeDisplayPassword(
  db: RawDb | null | undefined,
  platformDb: RawDb | null | undefined,
  userId: string | null | undefined,
  pwd: string | null | undefined,
  loginEmail?: string | null,
): Promise<void> {
  if (!pwd) return;
  const email = (loginEmail || '').trim();

  // Tenant DB (authoritative for the tenant-DB login leg)
  if (userId) await execOrWarn(db, 'tenant write by id', SQL_BY_ID, pwd, userId);
  if (email) await execOrWarn(db, 'tenant write by email', SQL_BY_EMAIL, pwd, email, userId || '');

  // Platform DB (authoritative for the platform-DB login leg — checked FIRST)
  if (userId) await execOrWarn(platformDb, 'platform write by id', SQL_BY_ID, pwd, userId);
  if (email) await execOrWarn(platformDb, 'platform write by email', SQL_BY_EMAIL, pwd, email, userId || '');
}

/** Read one DB's mirrors keyed by id and by lowercased email. */
async function readMaps(db: RawDb | null | undefined): Promise<{ byId: Map<string, string>; byEmail: Map<string, string> }> {
  const byId = new Map<string, string>();
  const byEmail = new Map<string, string>();
  if (!db) return { byId, byEmail };
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT "id", "email", "displayPassword" FROM "User" WHERE "displayPassword" IS NOT NULL`,
    )) as Array<{ id: string; email: string | null; displayPassword: string | null }>;
    for (const row of rows || []) {
      if (!row?.id || !row?.displayPassword) continue;
      byId.set(String(row.id), String(row.displayPassword));
      const em = String(row.email || '').toLowerCase().trim();
      if (em && !byEmail.has(em)) byEmail.set(em, String(row.displayPassword));
    }
  } catch (err) {
    console.warn(
      '[display-password] mirror SELECT failed:',
      err instanceof Error ? err.message : err,
    );
  }
  return { byId, byEmail };
}

/**
 * Load every stored display password as Map<userId, password>, merging the
 * tenant DB and (optionally) the platform DB. Platform entries WIN: the
 * login ladder verifies the platform row first, so when both rows exist the
 * platform password is the one that actually works.
 */
export async function fetchDisplayPasswords(
  db: RawDb | null | undefined,
  platformDb?: RawDb | null,
): Promise<Map<string, string>> {
  const tenant = await readMaps(db);
  const merged = new Map(tenant.byId);
  if (platformDb) {
    const platform = await readMaps(platformDb);
    for (const [id, pwd] of platform.byId) merged.set(id, pwd);
  }
  return merged;
}

/**
 * Load every stored display password as Map<lowercased email, password>,
 * merging the tenant DB and (optionally) the platform DB (platform wins).
 * Lets the Directory resolve a mirror even when the stored row's id differs
 * from Employee.userId.
 */
export async function fetchDisplayPasswordByEmails(
  db: RawDb | null | undefined,
  platformDb?: RawDb | null,
): Promise<Map<string, string>> {
  const tenant = await readMaps(db);
  const merged = new Map(tenant.byEmail);
  if (platformDb) {
    const platform = await readMaps(platformDb);
    for (const [em, pwd] of platform.byEmail) merged.set(em, pwd);
  }
  return merged;
}
