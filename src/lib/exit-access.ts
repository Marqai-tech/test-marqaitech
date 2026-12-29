/**
 * Exit access gate — HRMS_BUG_571 / HRMS_BUG_579
 *
 * Decides whether an account must lose portal access because the employee
 * separated. A termination that reached its last working day (or effective
 * date) deactivates the account even when the daily exit sweep has not run
 * yet, so no scheduler is required for the gate itself.
 *
 * Rule (involuntary exits decide the deactivation — resignations keep the
 * opt-in IT-revocation auto-action, ex-employees may still need the portal for
 * F&F documents; an approved resignation only keeps the portal open through
 * its running notice period):
 *   1. the login account itself is not 'active' (sweep / BGV revoke / HR) →
 *      deactivated;
 *   2. an approved / completed / processing Termination whose separation
 *      date (last working day, else the effective date) is over — the day
 *      AFTER the last working day ("after any grace period": the employee
 *      keeps access through their last working day) → deactivated;
 *   3. the employee record is already separated (status terminated / resigned /
 *      inactive / relieved, or lifecycleStatus 'exited') and no termination
 *      still has a last working day in the future → deactivated.
 *
 * Tenant-aware: every query runs on the tenant DB handle the caller already
 * resolved (getDb(request) / getDbForTenantById). Dependency-free apart from
 * the db parameter, so the login route, /api/auth/me and the shared ESS gate
 * (assertEssActivated) all use the same rule.
 */

export interface ExitAccessInput {
  userId: string;
  role?: string | null;
}

export interface ExitAccessResult {
  deactivated: boolean;
  reason: 'account_inactive' | 'termination_effective' | 'separated' | null;
  /** Separated record whose last working day is still running — portal access stays open through the LWD (HRMS_BUG_571). */
  lastWorkingDayOpen: boolean;
}

/** 403 payload shared by every enforcement point (login, auth/me, module APIs). */
export const ACCOUNT_DEACTIVATED_BODY = {
  error: 'Your account is deactivated. Please contact your administrator.',
  code: 'ACCOUNT_DEACTIVATED',
} as const;

// ─── In-memory revocation registry (HRMS_BUG_579) ─────────────────────────
// `verifyToken` has no DB handle, so it cannot run the exit gate itself. Every
// gate that observes a deactivated account registers the userId here; the
// token check then rejects the stored session (401) on EVERY API route of this
// server instance without a DB round-trip. The login route clears the entry
// when the account signs in again legitimately (re-activation by HR) and the
// registry entry itself expires, so a stale entry can never lock an account
// out for good — the DB-backed gates re-evaluate on the next login / me call.
const REVOKED_TTL_MS = 12 * 60 * 60 * 1000;
const revokedAccounts = new Map<string, number>();

export function markAccountDeactivated(userId: unknown): void {
  const id = String(userId || '');
  if (id) revokedAccounts.set(id, Date.now());
}

export function clearAccountDeactivation(userId: unknown): void {
  const id = String(userId || '');
  if (id) revokedAccounts.delete(id);
}

export function isAccountDeactivated(userId: unknown): boolean {
  const id = String(userId || '');
  if (!id) return false;
  const at = revokedAccounts.get(id);
  if (at === undefined) return false;
  if (Date.now() - at > REVOKED_TTL_MS) { revokedAccounts.delete(id); return false; }
  return true;
}

const DAY_MS = 86_400_000;

const SEPARATED_STATUSES = ['terminated', 'resigned', 'inactive', 'relieved', 'exited'];

type ExitAccessDb = {
  employee: {
    findFirst: (args: Record<string, unknown>) => Promise<{ id: string; status: string | null; employeeStatus: string | null; lifecycleStatus: string | null } | null>;
  };
  user: {
    findUnique: (args: Record<string, unknown>) => Promise<{ status: string | null } | null>;
  };
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
};

/** UTC start of the day AFTER `d` — access is kept through the whole day of `d`. */
function endOfDayAfter(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + DAY_MS;
}

/**
 * Resolve the exit access state for a user. Never throws — on any lookup
 * failure the account is treated as not deactivated (fail-open, matching the
 * other gates so a DB hiccup cannot lock a tenant out).
 */
export async function resolveExitAccess(db: ExitAccessDb, input: ExitAccessInput): Promise<ExitAccessResult> {
  const result = await computeExitAccess(db, input);
  // HRMS_BUG_579 — every gate that observes a deactivated account registers it so
  // verifyToken rejects the still-stored session on every API of this instance.
  if (result.deactivated) markAccountDeactivated(input?.userId);
  return result;
}

async function computeExitAccess(db: ExitAccessDb, input: ExitAccessInput): Promise<ExitAccessResult> {
  const ok = (lastWorkingDayOpen = false): ExitAccessResult => ({ deactivated: false, reason: null, lastWorkingDayOpen });
  const userId = String(input?.userId || '');
  if (!userId) return ok();
  // The platform super admin has no employee record and is never gated.
  if (String(input?.role || '').toLowerCase() === 'super_admin') return ok();

  try {
    const user = await db.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (user && String(user.status || '').toLowerCase() !== 'active') return { deactivated: true, reason: 'account_inactive', lastWorkingDayOpen: false };
  } catch { /* user lookup failed — continue with the employee checks */ }

  let employee: { id: string; status: string | null; employeeStatus: string | null; lifecycleStatus: string | null } | null = null;
  try {
    employee = await db.employee.findFirst({
      where: { userId },
      select: { id: true, status: true, employeeStatus: true, lifecycleStatus: true },
    });
  } catch { /* no Employee table / lookup failed — nothing to gate on */ }
  if (!employee) return ok();

  const status = String(employee.status || '').toLowerCase();
  const empStatus = String(employee.employeeStatus || '').toLowerCase();
  const lifecycle = String(employee.lifecycleStatus || '').toLowerCase();
  const separated = SEPARATED_STATUSES.includes(status) || SEPARATED_STATUSES.includes(empStatus) || lifecycle === 'exited';

  // Latest separation date of an approved termination: last working day when
  // recorded, otherwise the effective (termination) date.
  let until: Date | null = null;
  try {
    const rows = (await db.$queryRawUnsafe(
      `SELECT COALESCE(t."lastWorkingDate", t."terminationDate") AS "until"
         FROM "Termination" t
        WHERE t."employeeId" = $1 AND t."status" IN ('approved','completed','processing')
        ORDER BY COALESCE(t."lastWorkingDate", t."terminationDate") DESC NULLS LAST
        LIMIT 1`,
      employee.id,
    )) as Array<{ until: string | Date | null }>;
    const raw = rows?.[0]?.until;
    if (raw) {
      const d = new Date(raw);
      if (!isNaN(d.getTime())) until = d;
    }
  } catch { /* Termination table may not exist on a fresh tenant — status check still applies */ }

  if (until && Date.now() >= endOfDayAfter(until)) return { deactivated: true, reason: 'termination_effective', lastWorkingDayOpen: false };

  // Voluntary exit (HRMS_BUG_563 / HRMS_BUG_571): a resignation approval
  // already moves the record to 'resigned' / 'exited', but the employee is
  // still serving the notice period — an approved resignation whose last
  // working day is still running keeps the portal open (ESS) until the end of
  // that day. The IT-revocation auto-action stays opt-in for resignations: once
  // the day is over nothing here deactivates the account; the lifecycle status
  // alone (exited) locks the module APIs as before.
  let resUntil: Date | null = null;
  try {
    const rrows = (await db.$queryRawUnsafe(
      `SELECT rs."lastWorkingDate" AS "until"
         FROM "Resignation" rs
        WHERE rs."employeeId" = $1 AND rs."status" IN ('approved','notice_period')
          AND rs."lastWorkingDate" IS NOT NULL
        ORDER BY rs."lastWorkingDate" DESC
        LIMIT 1`,
      employee.id,
    )) as Array<{ until: string | Date | null }>;
    const rraw = rrows?.[0]?.until;
    if (rraw) {
      const d = new Date(rraw);
      if (!isNaN(d.getTime()) && Date.now() < endOfDayAfter(d)) resUntil = d;
    }
  } catch { /* Resignation table may not exist on a fresh tenant — status check still applies */ }

  // Separated record while a last working day is still running: the status
  // flips on the effective date, portal access stays until the end of the LWD
  // (HRMS_BUG_571 — "disable login on the last working day").
  if (separated && !until && !resUntil) return { deactivated: true, reason: 'separated', lastWorkingDayOpen: false };

  return ok(separated && (Boolean(until) || Boolean(resUntil)));
}
