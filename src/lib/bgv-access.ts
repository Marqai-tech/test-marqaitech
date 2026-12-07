/**
 * BGV-based employee access restriction.
 *
 * A new hire whose Background Verification is still IN PROCESS (not yet
 * approved/passed) gets RESTRICTED access in the HRMS portal:
 *   - ONLY the Leave and Attendance modules are visible
 *   - both are strictly VIEW-ONLY (no applying, cancelling, punching or
 *     regularizing — enforced server-side in the write APIs too)
 *
 * Full access is promoted ONLY when ALL gates pass (PB-36/37):
 *   1. BGV passed + HR disposition (backgroundCheckStatus = cleared)
 *   2. the joining/effective-date gate (Employee.dateOfJoining <= today or
 *      PreboardingCandidate.joinedFinalizedAt recorded)
 *
 * FAILED BGV leaves access restricted and creates an HR-decision-needed
 * state — it never silently terminates or deletes anything (PB-38).
 *
 * FAIL-CLOSED (implementation-pack): if the DB lookup itself errors we can
 * no longer prove the employee is unrestricted, so linked-provisional
 * employees must not receive access by default. The error is surfaced via
 * `lookupError` so callers can show a recoverable error instead of silent
 * success. Employees WITHOUT a preboarding link (regular hires, unrelated
 * records) always resolve to full access on a healthy DB (regression-safe).
 *
 * The link is Employee.preboardingCandidateId (schema-sync runtime column)
 * → PreboardingCandidate.backgroundCheckStatus.
 */

export interface BgvAccessInfo {
  /** true → view-only Leave & Attendance only */
  restricted: boolean;
  /** pending | in_progress | cleared | failed | null (no preboarding link) */
  bgvStatus: string | null;
  preboardingCandidateId: string | null;
  /** true when the joining/effective-date gate has NOT passed yet */
  joiningGatePending: boolean;
  /** true when the DB lookup failed — callers must fail closed and show a recoverable error */
  lookupError: boolean;
}

/** BGV statuses that count as approved & passed. */
export function isBgvCleared(status: string | null | undefined): boolean {
  const s = String(status || '').toLowerCase();
  return s === 'cleared' || s === 'approved' || s === 'passed';
}

/**
 * Resolve the BGV access state for a logged-in User (by userId).
 *
 * Employees with no preboarding link (regular hires) are never restricted on
 * a healthy database. Linked provisional hires fail CLOSED when the lookup
 * errors (see module docblock).
 */
export async function getBgvAccessForUser(db: any, userId: string): Promise<BgvAccessInfo> {
  const full: BgvAccessInfo = { restricted: false, bgvStatus: null, preboardingCandidateId: null, joiningGatePending: false, lookupError: false };
  if (!db || !userId) return full;
  let empRows: any[] = [];
  try {
    empRows = (await db.$queryRawUnsafe(
      `SELECT "preboardingCandidateId", "dateOfJoining" FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
      userId,
    )) as any[];
  } catch (e: any) {
    // Fail closed: cannot prove the user is an unrelated employee.
    console.warn('[bgv-access] employee lookup failed (failing closed):', e?.message || e);
    return { restricted: true, bgvStatus: null, preboardingCandidateId: null, joiningGatePending: false, lookupError: true };
  }
  const emp = empRows?.[0];
  const pbId = emp?.preboardingCandidateId;
  if (!pbId) return full; // unrelated employee — full access (regression-safe)

  let bgvStatus: string | null = null;
  let joiningGatePending = false;
  try {
    const pbRows = await db.$queryRawUnsafe(
      `SELECT "backgroundCheckStatus", "joinedFinalizedAt", "actualJoiningDate", "joiningDate", "startDate"
         FROM "PreboardingCandidate" WHERE "id" = $1 LIMIT 1`,
      pbId,
    ) as any[];
    const pb = pbRows?.[0];
    bgvStatus = pb?.backgroundCheckStatus ? String(pb.backgroundCheckStatus) : null;

    // Joining/effective-date gate: full access requires the joining date to
    // have arrived (or an explicit HR joined-finalization).
    const joinedFinalized = Boolean(pb?.joinedFinalizedAt);
    if (!joinedFinalized) {
      const rawDate = pb?.actualJoiningDate || pb?.joiningDate || pb?.startDate || emp?.dateOfJoining || null;
      const d = rawDate ? new Date(rawDate) : null;
      if (d && !isNaN(d.getTime())) {
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const eff = new Date(d); eff.setHours(0, 0, 0, 0);
        joiningGatePending = eff.getTime() > today.getTime();
      }
    }
  } catch (e: any) {
    // Fail closed for linked hires when their own record cannot be read.
    console.warn('[bgv-access] preboarding lookup failed (failing closed):', e?.message || e);
    return { restricted: true, bgvStatus: null, preboardingCandidateId: String(pbId), joiningGatePending: false, lookupError: true };
  }

  // Configurable rule (Preboarding Settings → "Full access requires BGV
  // passed"). Default ON — hires without cleared BGV get restricted access.
  // When OFF the BGV gate is skipped but the JOINING gate still applies.
  let fullAccessRequiresBgv = true;
  try {
    const cfgRows = await db.$queryRawUnsafe(
      `SELECT "value" FROM "Setting" WHERE "category"='preboarding' AND "key"='fullAccessRequiresBgv' AND "companyId" IS NULL LIMIT 1`,
    ).catch(() => []) as any[];
    if (cfgRows?.length && cfgRows[0].value === 'false') fullAccessRequiresBgv = false;
  } catch { /* keep default */ }

  const bgvGateOpen = !fullAccessRequiresBgv || isBgvCleared(bgvStatus);
  return {
    restricted: !(bgvGateOpen && !joiningGatePending),
    bgvStatus,
    preboardingCandidateId: String(pbId),
    joiningGatePending,
    lookupError: false,
  };
}

/**
 * Convenience guard for write APIs: throws a plain object the callers convert
 * into a 403 response when the requesting user is a BGV-pending employee.
 * A lookup failure yields a RETRYABLE 503 instead of allowing the write.
 */
export async function assertBgvWriteAllowed(db: any, userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const info = await getBgvAccessForUser(db, userId);
  if (info.lookupError) {
    const err: any = new Error(
      'Your access state could not be verified right now — please retry in a moment. (Access is denied by default while verification is unavailable.)',
    );
    err.status = 503;
    err.code = 'BGV_LOOKUP_UNAVAILABLE';
    err.retryable = true;
    throw err;
  }
  if (info.restricted) {
    const reason = info.joiningGatePending
      ? 'Your joining date has not arrived yet — you currently have view-only access to Leave and Attendance. Full access is enabled at your joining date once all gates pass.'
      : info.bgvStatus === 'failed'
        ? 'Your background verification (BGV) was not cleared — HR review is required. You currently have view-only access to Leave and Attendance.'
        : 'Your background verification (BGV) is still in process — you currently have view-only access to Leave and Attendance. Editing is enabled once BGV is approved and your joining date arrives.';
    const err: any = new Error(reason);
    err.status = 403;
    err.code = 'BGV_RESTRICTED';
    throw err;
  }
}
