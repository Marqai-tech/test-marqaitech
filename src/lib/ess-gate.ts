/**
 * ESS Access Gate — HRMS_BUG_303 (QA v11: "Access before activation")
 *
 * Until HR verifies the profile and the activation approval chain completes
 * (employees.lifecycleStatus = 'active'), an employee must NOT be able to use
 * the self-service modules: every module page, menu entry and module API is
 * locked. Only the onboarding status (portal), notifications and logout stay
 * reachable — per the "Backend and DB (Lifecycle)" sheet row 1:
 *   "Middleware on every module API: allow only if employees.lifecycle_status
 *    = ACTIVE. Allow-list: GET /onboarding/status, /notifications,
 *    /auth/logout. Return 403 {code: NOT_ACTIVATED}."
 *
 * This module is the single source of truth for that gate. It is deliberately
 * DEPENDENCY-FREE (no Prisma, no bcrypt, no next/server at runtime):
 *   - the two type-only imports are erased at build time, so the file is safe
 *     to import from the Edge middleware, from API routes (Node) and from
 *     client components alike;
 *   - assertEssActivated receives the db handle as a parameter (routes already
 *     have it from `import { db } from '@/lib/db'` or
 *     `resolveAuthenticatedUser(request)`), so nothing here opens a connection.
 *
 * Enforcement layers:
 *   1. API routes — call `assertEssActivated(db, userId, role)` FIRST and
 *      return `NextResponse.json(gate.body, { status: gate.status })` when
 *      `!gate.ok`. (Employee-module routes adopt this incrementally — see the
 *      v11-ess agent report for the exact list.)
 *   2. Middleware — path-pattern allow-list (`isEssAllowedApiPath`) plus a
 *      JWT-claim check (`ls` claim): when the login token carries the
 *      lifecycle status and it is not 'active', non-allow-listed dashboard API
 *      calls are rejected 403 at the edge without touching the DB. The claim
 *      is a login-time snapshot, so GET /api/auth/me re-issues the token with
 *      the current lifecycle status (HRMS_BUG_558) the moment it differs — the
 *      employee's modules open right after activation without a re-login.
 *   3. Dashboard shell — the layout + Sidebar hide every nav entry except
 *      Onboarding Status / Notifications and redirect non-allow-listed routes
 *      to /onboarding-portal.
 */

import type { PrismaClient } from '@/generated/prisma/client';
import type { LifecycleStatus } from '@/lib/employee-lifecycle';
import { resolveExitAccess, ACCOUNT_DEACTIVATED_BODY } from '@/lib/exit-access';

// ─── 403 payload (exact shape required by the bug sheet) ────────────────
export const ESS_NOT_ACTIVATED_BODY = {
  error: 'Account not activated',
  code: 'NOT_ACTIVATED',
} as const;

/** HRMS_BUG_579 — separated / terminated employee: a distinct 403 payload. */
export const ESS_ACCOUNT_DEACTIVATED_BODY = ACCOUNT_DEACTIVATED_BODY;

// ─── Pure status helpers ────────────────────────────────────────────────

/**
 * True only when the lifecycle status unlocks ESS. Every other status
 * (invitation_sent, profile_in_progress, submitted_for_verification,
 * verification_in_progress, needs_correction, resubmitted, pending_approval,
 * draft, pending_joining, exited) keeps ESS locked — HRMS_BUG_303.
 */
export function isEssActivated(lifecycleStatus?: string | LifecycleStatus | null): boolean {
  return String(lifecycleStatus || '').toLowerCase() === 'active';
}

/**
 * Legacy fallback shared with the onboarding portal gate: employees created
 * before the lifecycleStatus column existed carry lifecycleStatus = null but
 * employees.status = 'active' (or the legacy 'confirmed' employeeStatus set
 * when lifecycle transitions run). They must NOT be locked out by the gate.
 */
export function isLegacyEssActive(
  status?: string | null,
  employeeStatus?: string | null
): boolean {
  return status === 'active' || employeeStatus === 'confirmed';
}

// ─── Page allow-list (dashboard shell: layout redirect + sidebar nav) ───
// EXPECTED per bug: "every module and menu must be disabled/hidden except the
// onboarding status page, notifications and logout". Logout is an action on
// the shell (always rendered), so the page allow-list carries only the two
// routes.
// QA BUG-003 (2026-12-30): an ESS-locked (pending-onboarding) employee who is
// invited as an INTERVIEW PANEL MEMBER must still reach My Interviews to
// accept/decline the invite — the "candidate is emailed only after every
// panel member accepts" rule makes a locked panel member a permanent dead
// end for the whole interview confirmation flow. The page is own-data only,
// and every panel action (accept-decline / start / end / feedback) enforces
// "assigned panel member or HR" server-side, so the extra route is safe.
export const ESS_ALLOWED_PAGE_PREFIXES = [
  '/onboarding-portal',
  '/notifications',
  '/my-interviews',
] as const;

export function isEssAllowedPath(pathname?: string | null): boolean {
  const path = (pathname || '').split('?')[0].replace(/\/+$/, '') || '/';
  return ESS_ALLOWED_PAGE_PREFIXES.some(
    (p) => path === p || path.startsWith(`${p}/`)
  );
}

// ─── API allow-list (middleware + route guards) ─────────────────────────
// Lifecycle sheet row 1: allow-list = GET /onboarding/status, /notifications,
// /auth/logout (+ the identity endpoints the shell needs: /auth/me,
// /me/context). The onboarding-portal endpoints (status GET + section
// save/submit POST) MUST stay reachable with ANY method — the joiner fills
// and submits their profile BEFORE activation, that is the whole point of
// the portal. GET /api/employees/settings-config feeds the portal-access-type
// check used by the onboarding gate.
// HRMS_BUG_558 — the wizard itself calls a handful of OWN-record endpoints that
// are not under the onboarding-portal prefix. Once the login JWT started
// carrying the `ls` claim, the Edge gate 403'd them and the joiner could no
// longer accept the invitation, upload a document, view a file or pick a bank
// from the master while filling the profile. They are allow-listed here; the
// routes keep enforcing "own record only" for self-service roles, so nothing
// of another employee becomes reachable:
//   • /api/employees/invitations/<token>  GET/POST — invitation validate/accept
//     (token-validated, the joiner's own invitation)
//   • /api/employees/<id>/documents…     GET/POST/DELETE — the Documents step,
//     the Bank step's cancelled cheque and the signed View link (the route
//     checks target.userId === caller for non-HR roles)
//   • /api/users/profile                  GET/PATCH — the joiner's own avatar
//   • /api/employee-masters                GET — bank / country name dropdowns
//   • /api/geo/pincode                    GET — public PIN lookup
type EssApiRule = { prefix: string; methods?: string[]; exact?: boolean } | { pattern: RegExp; methods?: string[] };
const ESS_ALLOWED_API_RULES: EssApiRule[] = [
  { prefix: '/api/employees/onboarding-portal' },                 // status + wizard (any method)
  { prefix: '/api/employees/settings-config', methods: ['GET'] }, // portalAccessType for the gate
  {
    // BUG_558 — invitation validate / accept by token (the HR list/create
    // endpoints on the bare /invitations path stay behind the gate).
    pattern: /^\/api\/employees\/invitations\/[^/]+$/,
    methods: ['GET', 'POST'],
  },
  {
    // BUG_558 — own-record document upload / replace / remove / signed view link.
    // `[id]` is dynamic, so a prefix cannot express it; the route is the guard.
    pattern: /^\/api\/employees\/[^/]+\/documents(?:\/.*)?$/,
    methods: ['GET', 'POST', 'DELETE'],
  },
  { prefix: '/api/users/profile', methods: ['GET', 'PATCH'] },     // BUG_558 — own avatar / phone
  // QA BUG-003 (2026-12-30) — invited interview panel members who are still
  // ESS-locked (pending onboarding) must be able to LIST their own interviews
  // (scope=mine), respond to the invite (accept-decline) and later submit
  // feedback / start / end their own rounds. Every write is enforced as
  // "assigned panel member or HR" inside /api/interviews, so these rules
  // never widen access beyond the caller's own rows.
  { prefix: '/api/interviews', methods: ['GET', 'PATCH'] },
  { pattern: /^\/api\/interviews\/[^/]+\/accept-decline$/, methods: ['POST'] },
  // QA BUG-007 (2026-12-30): a panel member who accepted and completed their
  // round must be able to SUBMIT FEEDBACK even while their own onboarding is
  // still pending — "FEEDBACKS DUE" blocked ESS-locked interviewers with 403
  // NOT_ACTIVATED. The route enforces panel membership, the completed/timing
  // gate and per-user identity server-side, so this is own-data only.
  { pattern: /^\/api\/interviews\/[^/]+\/feedback$/, methods: ['POST', 'PUT', 'PATCH'] },
  { prefix: '/api/employee-masters', methods: ['GET'] },            // BUG_558 — dropdown masters
  { prefix: '/api/geo/pincode', methods: ['GET'] },                 // BUG_558 — public PIN lookup
  // Feed + mark-read only. Exact path: the admin sub-resources under
  // /api/notifications/* (templates, webhooks, log) stay behind the gate.
  { prefix: '/api/notifications', methods: ['GET', 'PATCH'], exact: true },
  { prefix: '/api/auth/logout' },                                 // always allowed
  // HRMS_BUG_292 — first login with HR-issued credentials: the joiner is
  // forced to /set-new-password (BUG_352) BEFORE activation, so the password
  // change must pass the edge gate. The route re-authenticates with the
  // current (temporary) password, so it is an identity endpoint like
  // /auth/me — not a module API. Module APIs stay gated.
  { prefix: '/api/auth/change-password', methods: ['POST'] },
  { prefix: '/api/auth/me' },                                     // shell identity refresh
  { prefix: '/api/me/context' },                                  // header context dropdown
];

/**
 * True when the API path is on the ESS allow-list (usable BEFORE activation).
 * Edge-safe: pure path/method matching, no DB, no env lookups.
 */
export function isEssAllowedApiPath(pathname: string, method?: string): boolean {
  const path = (pathname || '').split('?')[0];
  const m = (method || 'GET').toUpperCase();
  return ESS_ALLOWED_API_RULES.some((rule) => {
    if ('pattern' in rule) {
      if (!rule.pattern.test(path)) return false;
    } else {
      const match = rule.exact
        ? path === rule.prefix
        : (path === rule.prefix || path.startsWith(`${rule.prefix}/`));
      if (!match) return false;
    }
    if (rule.methods && !rule.methods.includes(m)) return false;
    return true;
  });
}

// ─── Server guard for API routes ────────────────────────────────────────

export type EssGateResult =
  | { ok: true; employeeId: string | null }
  | {
      ok: false;
      status: 403;
      body: typeof ESS_NOT_ACTIVATED_BODY | typeof ACCOUNT_DEACTIVATED_BODY;
      lifecycleStatus: string;
    };

/**
 * HRMS_BUG_303 — first guard every employee-facing module API must call.
 *
 * Looks up the caller's Employee row by userId and returns `{ ok: true }`
 * only when lifecycleStatus is 'active' (or the legacy status fallback, or
 * the user has NO employee record at all — admins/super admins/managers and
 * other non-employee roles pass untouched).
 *
 * HRMS_BUG_579 — an ACTIVATED employee whose separation took effect (approved
 * termination past its last working day, or an already separated / deactivated
 * account) is rejected with 403 { code: ACCOUNT_DEACTIVATED } instead of a
 * misleading NOT_ACTIVATED: the backend refuses API calls for terminated
 * accounts even before the daily exit sweep flips the status.
 *
 * Usage in a route (db from '@/lib/db' or resolveAuthenticatedUser):
 *
 *   const gate = await assertEssActivated(db, user.id, user.role);
 *   if (!gate.ok) return NextResponse.json(gate.body, { status: gate.status });
 */
export async function assertEssActivated(
  db: Pick<PrismaClient, 'employee'>,
  userId: string,
  role?: string | null
): Promise<EssGateResult> {
  // Non-employee roles are not subject to the onboarding gate. When the
  // caller doesn't know the role we still resolve via the Employee row below
  // (admins usually have no Employee record; HR staff that DO have one are
  // activated employees in practice).
  const r = String(role || '').toLowerCase();
  if (r && !['employee', 'finance', 'candidate', 'job_seeker'].includes(r)) {
    // QA cycle G — the ONBOARDING gate does not apply to non-employee roles, but
    // account DEACTIVATION does (the login route already refuses such accounts
    // whatever their role string). The exit check is DB-backed; the in-memory
    // registry verifyToken uses is cleared by a server restart, so a separated
    // employee whose login carries a custom role (e.g. a role-master name) could
    // keep calling module APIs with a stored token until the next sweep ran.
    if (r !== 'super_admin') {
      try {
        const exit = await resolveExitAccess(db as unknown as Parameters<typeof resolveExitAccess>[0], { userId, role });
        if (exit.deactivated) {
          return { ok: false, status: 403, body: ACCOUNT_DEACTIVATED_BODY, lifecycleStatus: 'exited' };
        }
      } catch { /* exit lookup failed — keep the role-based pass (fail-open like the other gates) */ }
    }
    return { ok: true, employeeId: null };
  }

  const employee = await db.employee.findFirst({
    where: { userId },
    select: { id: true, lifecycleStatus: true, status: true, employeeStatus: true },
  });

  // No employee record → admin/manager/service account — pass.
  if (!employee) return { ok: true, employeeId: null };

  // HRMS_BUG_579 — separation / deactivation check (account status, approved
  // termination past its last working day, separated employee record).
  let lastWorkingDayOpen = false;
  try {
    const exit = await resolveExitAccess(db as unknown as Parameters<typeof resolveExitAccess>[0], { userId, role });
    if (exit.deactivated) {
      return {
        ok: false,
        status: 403,
        body: ACCOUNT_DEACTIVATED_BODY,
        lifecycleStatus: String(employee.lifecycleStatus || '').toLowerCase(),
      };
    }
    // HRMS_BUG_571 — a separated employee whose last working day is still
    // running keeps ESS access through the LWD even though lifecycleStatus
    // already moved to 'exited'.
    lastWorkingDayOpen = exit.lastWorkingDayOpen;
  } catch { /* exit lookup failed — fall through to the activation check */ }

  if (lastWorkingDayOpen) return { ok: true, employeeId: employee.id };
  const ls = String(employee.lifecycleStatus || '').toLowerCase();
  if (isEssActivated(ls)) return { ok: true, employeeId: employee.id };

  // Legacy rows (lifecycleStatus empty) fall back to the employee status.
  if (!ls && isLegacyEssActive(employee.status, employee.employeeStatus)) {
    return { ok: true, employeeId: employee.id };
  }

  return {
    ok: false,
    status: 403,
    body: ESS_NOT_ACTIVATED_BODY,
    lifecycleStatus: ls,
  };
}

// ─── HRMS_BUG_292 — account activation sync at set-password time ────────

/**
 * Pre-onboarding lifecycle stages that have NOT entered the HR verification /
 * approval pipeline: HR created the joiner (pending_joining), may have sent
 * the credentials (invitation_sent) or left the record in draft. Nothing has
 * been submitted for review. HRMS_BUG_608 — 'draft' qualifies as well so the
 * account activation and the lifecycle status land on the same value.
 */
export const ESS_PRE_ONBOARDING_STATUSES = ['pending_joining', 'invitation_sent', 'draft'] as const;

/**
 * HRMS_BUG_292 — decides whether the joiner's FIRST-LOGIN password set
 * activates the account. The Directory shows the Employee status HR maintains
 * (`employees.status`), which is 'active' for a joiner HR added directly; the
 * ESS gate, however, only looks at lifecycleStatus. Sync them when the joiner
 * proves they received the HR-issued credentials (sets their own password):
 *   • employee status must be 'active' — inactive / resigned / terminated
 *     employees are genuinely not activated and stay behind the gate;
 *   • the lifecycle must still be pre-onboarding — a profile that is in
 *     HR verification (profile_in_progress, submitted_for_verification,
 *     needs_correction, pending_approval…) is NOT activated by a password
 *     change; HR's approval keeps deciding that (HRMS_BUG_303 / HRMS_BUG_558).
 */
export function shouldActivateOnPasswordSet(
  status?: string | null,
  lifecycleStatus?: string | LifecycleStatus | null
): boolean {
  if (String(status || '').toLowerCase() !== 'active') return false;
  const ls = String(lifecycleStatus || '').toLowerCase();
  return (ESS_PRE_ONBOARDING_STATUSES as readonly string[]).includes(ls);
}

// ─── Client data source ─────────────────────────────────────────────────
// Same endpoint the onboarding-portal EssAccessGate uses (GET returns the
// authenticated employee's lifecycleStatus without requiring activation).
export const ESS_STATUS_ENDPOINT = '/api/employees/onboarding-portal/submit';
