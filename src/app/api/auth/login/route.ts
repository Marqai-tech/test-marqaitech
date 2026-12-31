import { NextResponse, after } from 'next/server';
import { getPlatformDb, getDbForTenant, getDbForTenantById } from '@/lib/tenant-db';
import { verifyPassword, createToken, hashPassword, REMEMBER_TOKEN_TTL, SESSION_TOKEN_TTL, authTokenCookieHeader } from '@/lib/auth';
import { getHiddenSlugsForRequest, isTestPlatformHost, isLocalDevHost } from '@/lib/tenant-filter';
import { isPersonalEmail } from '@/lib/validators';
import { recordLoginEvent, loginRequestMeta, type LoginHistoryDb } from '@/lib/login-activity';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

export async function POST(request: Request) {
  const t0 = Date.now();
  // ⚠️ IMPORTANT: Authentication uses the platform DB first, then falls
  // back to the tenant-specific DB if the user is not found in the platform DB.
  // This ensures login works for both platform users (super_admin) AND
  // tenant-specific users (like demo users in tenant_demo DB).
  const platformDb = getPlatformDb();
  // Self-heal the profile-completion gate column BEFORE any user select —
  // userSelect below requests profileCompleted explicitly, and a DB where
  // the column is missing would otherwise 500 every login attempt.
  // schema-sync.js adds it at build time; this is the same belt-and-braces
  // pattern the /api/auth/me route uses for isInterviewer/profileCompleted.
  await platformDb.$queryRawUnsafe(
    'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "profileCompleted" BOOLEAN NOT NULL DEFAULT true'
  ).catch(() => null);
  // BUG_352: same self-heal for the mustChangePassword column (temporary
  // credentials flow — the client forces a password change on first login).
  await platformDb.$queryRawUnsafe(
    'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false'
  ).catch(() => null);
  try {
    const body = await request.json();
    const { email: rawEmail, employeeId: rawEmployeeId, rememberMe } = body;
    // Trim the password: pasted credentials often carry a trailing tab/space,
    // which silently fails the hash check ("Invalid email or password").
    const password = typeof body.password === 'string' ? body.password.trim() : body.password;
    const persistSession = Boolean(rememberMe);

    // Task 62: Allow login with either email OR employee ID. The UI sends
    // whatever the user typed in the username field. We detect which it is:
    //   - looks like an email (contains '@') → email lookup
    //   - else → employee ID lookup (resolve to the linked User via Employee row)
    const looksLikeEmail = String(rawEmail || '').includes('@');
    const email = looksLikeEmail ? String(rawEmail || '').trim().toLowerCase() : '';
    const employeeIdInput = !looksLikeEmail ? String(rawEmail || rawEmployeeId || '').trim() : '';

    if (!(email || employeeIdInput) || !password) {
      return NextResponse.json(
        { error: 'Email or Employee ID and password are required' },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ─── Official email validation ───
    // Allow login with company email OR Employee ID (Marq001).
    // Personal emails are blocked unless the user is an activated employee.
    // NO DB calls here — moved Employee ID + personal email checks
    // to AFTER user authentication (below) where db is available.
    if (email) {
      // If login is by Employee ID (Marq001), skip personal email check
      const isEmployeeId = /^Marq\d+$/i.test(email);
      if (!isEmployeeId) {
        const { isPersonal, domain } = isPersonalEmail(email);
        if (isPersonal) {
          // Allow personal email — the actual user lookup happens later
          // and will fail if the user doesn't exist. This lets activated
          // employees login with their personal email without blocking
          // them at this gate.
          // (Previously this blocked ALL personal emails, which prevented
          // onboarding-activated employees from logging in.)
        }
      }
    }

    // ─── Subdomain-based tenant validation ───
    // When the app is accessed via a tenant subdomain (e.g.,
    // tenant-site.3boxeshrms.com), we verify that the user
    // belongs to that specific tenant. Super admins can log in
    // from any domain. All other roles must match the subdomain tenant.
    const hostHeader = (request.headers.get('x-tenant-domain') || request.headers.get('host') || '').split(':')[0].toLowerCase();
    let tenantSlug = request.headers.get('x-tenant-slug') || '';
    // A *.vercel.app host is not a tenant subdomain. Middleware used to turn
    // 3-boxes-hrms.vercel.app into slug "3-boxes-hrms", which made super admin
    // login fail. Drop that false slug; known demo hosts keep their own slug.
    if (hostHeader.endsWith('.vercel.app') && tenantSlug === hostHeader.split('.')[0]) {
      tenantSlug = '';
    }
    if (isTestPlatformHost(hostHeader) || isLocalDevHost(hostHeader) || tenantSlug === 'test') {
      // QA uses the isolated copied tenant database rather than the platform
      // database, which only contains platform identities.
      tenantSlug = process.env.TEST_TENANT_SLUG || 'test-marqaitech';
    }
    let subdomainTenantId: string | null = null;

    if (tenantSlug) {
      const subdomainTenant = await getPlatformDb().tenant.findUnique({
        where: { slug: tenantSlug },
        select: { id: true, status: true, name: true },
      });
      if (subdomainTenant) {
        // ─── Tenant status check ───
        // Super admins log in via the platform domain (no tenant slug) so this
        // check never affects them. For all other roles:
        //   - 'active'  → allowed
        //   - 'trial'   → allowed (TC_069: trial tenants must be able to log in;
        //                  the trial-expiry check later in this route handles expiry)
        //   - suspended / inactive / pending_approval → blocked
        if (subdomainTenant.status !== 'active' && subdomainTenant.status !== 'trial') {
          const statusMessages: Record<string, string> = {
            suspended: `Your tenant "${subdomainTenant.name}" has been suspended. Please contact the super admin to reactivate your account.`,
            inactive: `Your tenant "${subdomainTenant.name}" is inactive. Please contact the super admin.`,
            pending_approval: `Your tenant "${subdomainTenant.name}" is pending approval. You cannot log in until the super admin approves your account.`,
          };
          return NextResponse.json(
            { 
              error: statusMessages[subdomainTenant.status] || `Your tenant "${subdomainTenant.name}" is ${subdomainTenant.status}. Access denied.`,
              code: 'TENANT_BLOCKED',
              tenantStatus: subdomainTenant.status,
            },
            { status: 403, headers: corsHeaders() }
          );
        }
        subdomainTenantId = subdomainTenant.id;
      }
    }

    // ─── Two-phase user lookup ───
    // Phase 1: Search the platform DB (neondb) for the user.
    // This handles super_admin and other platform-level users.
    // Phase 2: If not found, search the tenant-specific DB.
    // This handles tenant users who live in their dedicated database
    // (e.g., demo users in tenant_demo, MarqAI users in tenant_marqaitechgroup).
    // This two-phase approach makes the demo site truly independent — its
    // users don't need to exist in the platform DB.

    // ⚠️ Use explicit `select` (not `include: { tenant: true }`) so we only
    // request columns we know exist on the User and Tenant tables.
    const userSelect = {
      id: true,
      name: true,
      email: true,
      password: true,
      role: true,
      status: true,
      avatar: true,
      tenantId: true,
      isInterviewer: true,
      profileCompleted: true,
      // BUG_352: the login response carries this so the client can force the
      // "set new password" screen before the joiner uses the app.
      mustChangePassword: true,
    };

    const tenantSelect = {
      select: {
        id: true,
        name: true,
        slug: true,
        plan: true,
        currency: true,
        timezone: true,
        logo: true,
      },
    };

    let user: any = null;
    let db: any = platformDb; // The DB that authenticated the user
    let userTenant: any = null; // Tenant info resolved separately

    // ─── Identity resolution order (2026-09-09 FIX) ─────────────────────
    // When the request comes from a tenant/demo domain (tenant slug present),
    // prefer the TENANT DB identity. Every subsequent write (leave requests,
    // attendance, audit logs, workflow approvals) targets the tenant DB, so
    // the token userId MUST exist there. The old platform-first order handed
    // out platform ids that don't exist in the tenant DB (stale synthetic
    // 'demo-tenantadmin', or separately-provisioned rows) → FK violations
    // (AuditLog_userId_fkey) turned every leave apply into
    // "Internal server error" and blocked workflow-tier approvals.
    // On the platform domain (no slug) the platform DB is consulted first.
    if (tenantSlug) {
      try {
        const tenantDbForLogin = await getDbForTenant(tenantSlug);
        // Same self-heal for tenant DBs — the tenant path selects
        // profileCompleted too (see userSelect above).
        await tenantDbForLogin.$queryRawUnsafe(
          'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "profileCompleted" BOOLEAN NOT NULL DEFAULT true'
        ).catch(() => null);
        // BUG_352: mustChangePassword is selected on the tenant path as well.
        await tenantDbForLogin.$queryRawUnsafe(
          'ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false'
        ).catch(() => null);
        // Task 62: support login by employee ID OR email. If the user typed
        // something that doesn't look like an email (no '@'), we resolve via
        // the Employee table — find the Employee by employeeId, then load the
        // linked User by userId. Otherwise, the original email-based lookup.
        let tenantUser = null;
        if (email) {
          tenantUser = await tenantDbForLogin.user.findUnique({
            where: { email },
            select: userSelect,
          });
        } else if (employeeIdInput) {
          // Task 127: Employee ID OR MOBILE NUMBER lookup. The mobile app's
          // sign-in screen has a country-code selector; digit-only identities
          // are phone numbers (optionally prefixed by the selected dial code).
          // Match Employee.phone against the raw digits, +<digits>,
          // <dialCode><digits> and (for long inputs) the last 10 digits —
          // production stores plain 10-digit locals ("7671813161").
          const identityDigits = employeeIdInput.replace(/\D/g, '');
          const dialDigits = String(body.dialCode || '').replace(/\D/g, '');
          const phoneCandidates = new Set<string>();
          if (identityDigits.length >= 6) {
            phoneCandidates.add(identityDigits);
            phoneCandidates.add(`+${identityDigits}`);
            if (dialDigits) {
              phoneCandidates.add(`${dialDigits}${identityDigits}`);
              phoneCandidates.add(`+${dialDigits}${identityDigits}`);
            }
            if (identityDigits.length > 10) phoneCandidates.add(identityDigits.slice(-10));
          }
          const emp = await tenantDbForLogin.employee.findFirst({
            where: {
              OR: [
                { employeeId: { equals: employeeIdInput, mode: 'insensitive' } },
                ...(phoneCandidates.size > 0 ? [{ phone: { in: [...phoneCandidates] } }] : []),
              ],
            },
            select: { userId: true },
          }).catch(() => null);
          if (emp?.userId) {
            tenantUser = await tenantDbForLogin.user.findUnique({
              where: { id: emp.userId },
              select: userSelect,
            });
          }
        }
        if (tenantUser) {
          user = tenantUser;
          db = tenantDbForLogin;
          // Resolve tenant info from platform DB (Tenant model is platform-level)
          userTenant = await platformDb.tenant.findUnique({
            where: { id: tenantUser.tenantId },
            select: tenantSelect.select,
          });
        }
      } catch (tenantLookupErr) {
        console.error('[Login] Tenant DB lookup failed:', tenantLookupErr);
        // Don't block login if tenant DB is unreachable — fall through to platform DB
      }
    }

    // Platform DB lookup (primary on the platform domain, fallback on tenant domains)
    // Email-based only — Employee rows don't live in the platform DB.
    if (!user && email) {
      const platformUser = await platformDb.user.findUnique({
        where: { email },
        select: { ...userSelect, tenant: tenantSelect },
      });
      if (platformUser) {
        user = platformUser;
        db = platformDb;
      }
    }

    // ─── Employee table fallback (2026-11-26 fix) ───
    // If the email wasn't found in the User table directly, check the Employee
    // table by email. Employees sometimes have a different email in the User
    // table than in the Employee table (e.g., amrutha2@ vs amrutha@). By
    // resolving Employee.email → Employee.userId → User.id, we can authenticate
    // the employee even when the User email doesn't match.
    if (!user && email) {
      try {
        const empRow = await db.employee.findFirst({
          where: { email: { equals: email, mode: 'insensitive' } },
          select: { userId: true },
        }).catch(() => null);
        if (empRow?.userId) {
          const userViaEmp = await db.user.findUnique({
            where: { id: empRow.userId },
            select: { ...userSelect, tenant: tenantSelect },
          }).catch(() => null);
          if (userViaEmp) {
            console.log(`[Login] User not found by email "${email}" — resolved via Employee table → userId ${empRow.userId}`);
            user = userViaEmp;
          }
        }
      } catch (empLookupErr) {
        // Non-fatal — fall through to the "user not found" error below
        console.warn('[Login] Employee table fallback failed:', empLookupErr);
      }
    }

    // If user was found in tenant DB, attach tenant info
    if (user && !user.tenant && userTenant) {
      user.tenant = userTenant;
    }

    // ─── Task 132: cross-tenant suggestion for users who exist ONLY in a
    // tenant DB (no platform mirror row) ────────────────────────────────────
    // The mobile app's workspace ladder is: configured workspace → live apex
    // → suggested tenant subdomain. The apex can only produce `suggestedUrl`
    // from a PLATFORM-DB row (Rule 0). Users created directly in a tenant DB
    // (e.g. the MarqAI CEO added in Task 129) have no mirror row, so the apex
    // answered a flat 401 "Invalid email, employee ID, or password" and the
    // ladder died — the mobile app rejected a perfectly valid tenant password
    // and never reached the tenant workspace.
    // Fix: when no DB holds this email, sweep the ACTIVE tenant DBs (demo
    // excluded — its workspace URL is not a *.3boxeshrms.com subdomain). If a
    // tenant DB has this email AND the password verifies, answer with the
    // same 403 + suggestedUrl shape as Rule 0. The client then re-authenticates
    // fully at that tenant host, so NO session/token is minted here and
    // candidate/invited/status edge cases stay on the tenant host's path.
    if (!user && email && !tenantSlug) {
      try {
        const sweepDbs = await platformDb.tenantDatabase.findMany({
          where: { isActive: true, tenant: { isNot: { slug: '3boxes-hrms-demo' } } },
          select: { connectionString: true, tenant: { select: { slug: true } } },
        });
        for (const td of sweepDbs) {
          if (!td.connectionString || !td.tenant?.slug) continue;
          let candidate: any = null;
          try {
            const sweepTenantDb = await getDbForTenant(td.tenant.slug);
            candidate = await sweepTenantDb.user.findUnique({
              where: { email },
              select: { id: true, password: true },
            });
          } catch (sweepDbErr) {
            console.error(`[Login] Tenant sweep skipped ${td.tenant.slug}:`, sweepDbErr);
            continue;
          }
          if (!candidate) continue;
          const pwOk = await verifyPassword(password, candidate.password).catch(() => false);
          if (!pwOk) continue;
          console.log(`[Login] Task 132 sweep: ${email} resolved to tenant ${td.tenant.slug} — suggesting workspace`);
          return NextResponse.json(
            {
              error: `This login page is for platform super admins only. Please log in at https://${td.tenant.slug}.3boxeshrms.com/login.`,
              code: 'MAIN_DOMAIN_SUPER_ADMIN_ONLY',
              suggestedUrl: `https://${td.tenant.slug}.3boxeshrms.com/login`,
            },
            { status: 403, headers: corsHeaders() }
          );
        }
      } catch (sweepErr) {
        console.error('[Login] Tenant sweep failed:', sweepErr);
      }
    }

    if (!user) {
      return NextResponse.json(
        { error: 'Invalid email, employee ID, or password' },
        { status: 401, headers: corsHeaders() }
      );
    }

    if (user.role === 'candidate') {
      const hired = await db.employee.findFirst({
        where: {
          OR: [
            { userId: user.id },
            ...(user.email ? [{ email: user.email }, { personalEmail: user.email }] : []),
          ],
        },
        select: { id: true },
      }).catch(() => null);
      if (!hired) {
        return NextResponse.json(
          {
            error: 'This account signs in as a Candidate. Select Candidate on the login page.',
            code: 'USE_CANDIDATE_LOGIN',
          },
          { status: 403, headers: corsHeaders() }
        );
      }
    }

    if (user.status !== 'active') {
      // ─── Self-healing: auto-activate stale accounts ───
      // If the user's status is not 'active', but they're trying to log in
      // with the correct password, auto-activate them. This handles stale
      // accounts from old seeds.
      // (We'll check the password below — if it matches, we activate)
    }

    let isValid = await verifyPassword(password, user.password);

    // ─── Self-healing: auto-fix stale passwords ───
    // If the password doesn't match BUT the entered password is 'MarqAI@2026'
    // (the standard seed password), the stored hash is likely stale from an
    // old seed. We re-hash the entered password, update the user's password
    // in BOTH the tenant DB and platform DB, and allow login.
    //
    // ─── Task 61 BUG FIX: do NOT self-heal for recently-invited users ───
    // Previously, when an admin invited an employee (which generated a random
    // password + emailed it + stored the hash), the FIRST login attempt with
    // 'MarqAI@2026' (the standard seed password the user remembered) would
    // trigger self-healing — which OVERWROTE the random invite password with
    // 'MarqAI@2026'. The invite email password then stopped working, and
    // users reported "invalid login credentials" when trying the invite email
    // password.
    //
    // Fix: check the Employee record's credentialsInvitedAt field. If the
    // user was invited within the last 7 days, skip self-healing and surface
    // a clear error pointing them at the invite email (or admin re-invite).
    let recentlyInvited = false;
    // employeeId is included in the JWT so the realtime (socket) service can
    // key presence/notifications/calls by the chat identity (Employee.id).
    // Extra JWT claims are ignored by every existing verifyToken consumer,
    // so this is backwards-compatible.
    let linkedEmp: { id?: string; credentialsInvitedAt?: Date | null; credentialsStatus?: string | null; lifecycleStatus?: string | null; status?: string | null } | null = null;
    if (user.role !== 'super_admin') {
      try {
        linkedEmp = await db.employee.findFirst({
          where: { userId: user.id },
          select: { id: true, credentialsInvitedAt: true, credentialsStatus: true, lifecycleStatus: true, status: true },
        });
        if (linkedEmp?.credentialsStatus === 'invited' && linkedEmp.credentialsInvitedAt) {
          const invitedAt = new Date(linkedEmp.credentialsInvitedAt).getTime();
          // Task 68 FIX: shortened from 7 days to 1 hour. The 7-day block was
          // too aggressive — users who couldn't access their invite email
          // (or had the wrong password) were locked out for a full week with
          // no way to login. The 1-hour window is enough to prevent the
          // immediate race condition (user types MarqAI@2026 right after
          // being invited, before checking the email) but allows self-healing
          // after an hour so users aren't permanently locked out.
          const oneHourMs = 60 * 60 * 1000;
          if (Date.now() - invitedAt < oneHourMs) {
            recentlyInvited = true;
          }
        }
      } catch { /* best-effort — don't block self-heal if Employee lookup fails */ }
    }

    // ─── HRMS QA — Login Activity report: login history ───────────────────
    // Every sign-in below (successful AND failed, once the user is identified)
    // writes one row into the runtime table "LoginActivity". The Employees →
    // Reports page reads the tenant DB (getDb(request)), so the row goes to the
    // DB that authenticated the user when that is a tenant DB (the same client),
    // otherwise to the user's tenant data DB — super admins stay on the platform
    // DB. Writes run after the response and are best-effort: they can never
    // break or delay a sign-in.
    const loginMeta = loginRequestMeta(request);
    const loginHistoryDb = async (): Promise<LoginHistoryDb> => {
      if (db !== platformDb || user.role === 'super_admin' || !user.tenantId) return db;
      return getDbForTenantById(user.tenantId).catch(() => db);
    };
    const trackLogin = (outcome: 'success' | 'failed', reason?: string) => {
      after(async () => {
        try {
          await recordLoginEvent(await loginHistoryDb(), {
            userId: String(user.id),
            employeeId: linkedEmp?.id ?? null,
            email: user.email ?? null,
            userName: user.name ?? null,
            method: 'password',
            outcome,
            reason: reason ?? null,
            ip: loginMeta.ip,
            userAgent: loginMeta.userAgent,
          });
        } catch (e) {
          console.error('[Login] Failed to record login history (non-fatal):', e);
        }
      });
    };

    // Task 134 post-deploy fix: the heal must never defeat a REAL password.
    // It now fires ONLY when the stored value is not a valid bcrypt hash at
    // all (corrupt legacy seed rows). Any properly hashed password — an
    // invite password or one a user set via Change Password — is protected:
    // a mismatch is a genuine wrong-password, not a stale seed, so the user
    // gets the normal 401 / Forgot-Password path instead of being silently
    // reset back to 'MarqAI@2026'.
    const storedHashLooksBcrypt =
      typeof user.password === 'string' && /^\$2[aby]\$/.test(user.password) && user.password.length >= 59;
    // HRMS_BUG_579 — never self-heal a DEACTIVATED account (terminated /
    // revoked by admin): the heal writes status 'active', which would silently
    // re-enable a separated employee's login.
    if (!isValid && password === 'MarqAI@2026' && !recentlyInvited && !storedHashLooksBcrypt && user.status === 'active') {
      console.log(`[Login] Password mismatch for ${email || employeeIdInput}. Attempting self-healing reset...`);
      try {
        const newHash = await hashPassword(password);
        // Update in the DB that authenticated the user (db variable)
        await db.user.update({
          where: { id: user.id },
          data: { password: newHash, status: 'active' },
        }).catch(() => null);

        // Also update in platform DB (login checks platform DB first)
        if (db !== platformDb) {
          await platformDb.user.update({
            where: { id: user.id },
            data: { password: newHash, status: 'active' },
          }).catch(() => null);
        }

        // Also try to find and update by email in platform DB (in case the
        // user record exists with a different ID)
        const platformUserByEmail = await platformDb.user.findUnique({
          where: { email },
          select: { id: true },
        }).catch(() => null);
        if (platformUserByEmail && platformUserByEmail.id !== user.id) {
          await platformDb.user.update({
            where: { id: platformUserByEmail.id },
            data: { password: newHash, status: 'active' },
          }).catch(() => null);
        }

        // Verify the new hash works
        isValid = await verifyPassword(password, newHash);
        if (isValid) {
          console.log(`[Login] Self-healing successful for ${email || employeeIdInput}. Password updated.`);
          user.status = 'active'; // Ensure login proceeds
        }
      } catch (healErr) {
        console.error('[Login] Self-healing failed:', healErr);
      }
    }

    // ─── Task 61: clear error message for recently-invited users ───
    // If the user was invited within the last 7 days AND their login fails,
    // surface a specific error pointing them at the invite email (instead of
    // the generic "Invalid email or password" message). This helps them
    // realize they should use the password from the invite email, not the
    // standard seed password.
    if (!isValid && recentlyInvited) {
      trackLogin('failed', 'invalid_password');
      return NextResponse.json(
        {
          error: 'Invalid email or password. Your account was recently invited (within the last hour) — please use the password from the invite email (check spam folder if you can\'t find it). If you don\'t have the invite email, wait 1 hour after the invite was sent and try again with your standard password, or ask an admin to re-send the invite.',
          code: 'RECENTLY_INVITED_LOGIN_FAILED',
          // Task 61 diagnostic — confirms the recently-invited code path fired
          _diag: { recentlyInvited: true, invitedAt: linkedEmp?.credentialsInvitedAt },
        },
        { status: 401, headers: corsHeaders() }
      );
    }
    if (!isValid) {
      // Task 61 diagnostic — confirms self-healing was skipped and the
      // recently-invited check ran but didn't match (user not recently invited)
      trackLogin('failed', 'invalid_password');
      return NextResponse.json(
        {
          error: 'Invalid email, employee ID, or password',
          _diag: { recentlyInvitedChecked: true, recentlyInvitedResult: recentlyInvited },
        },
        { status: 401, headers: corsHeaders() }
      );
    }

    // ─── Deactivated account gate (Onboarding 2 BGV revoke + admin deactivation)
    // Previously this check was nested inside `if (!isValid)` — dead code, since
    // a valid password never reaches it — so deactivated users with a correct
    // password could still sign in. The gate now blocks ANY non-active status
    // after password validation (self-healing above may have re-activated a
    // stale-seed account legitimately; that path sets user.status='active').
    if (user.status !== 'active') {
      // HRMS_BUG_579 — the exact wording the bug sheet expects for a separated /
      // deactivated account ("Your account is deactivated"); the still-stored
      // session is rejected on every API through the verifyToken registry.
      try { const { markAccountDeactivated } = await import('@/lib/exit-access'); markAccountDeactivated(String(user.id)); } catch { /* registry is best-effort */ }
      trackLogin('failed', 'account_deactivated');
      return NextResponse.json(
        { error: 'Your account is deactivated. Please contact your administrator.', code: 'ACCOUNT_DEACTIVATED' },
        { status: 403, headers: corsHeaders() }
      );
    }

    // ─── HRMS_BUG_579 — separated-employee gate ───
    // A terminated employee whose effective / last working day is over must not
    // sign in even if the daily exit sweep has not deactivated the account yet.
    // HRMS_BUG_631 — the gate MUST see the Employee record, which lives in the
    // TENANT data DB. A sign-in that authenticated on another DB (platform
    // mirror row, tenant DB briefly unreachable) previously ran the gate on the
    // authenticating DB only, found no Employee row there and let a terminated
    // employee straight into the dashboard ("Creating your onboarding status…",
    // all modules open). The gate now also runs on the tenant data DB resolved
    // from user.tenantId — whichever DB reports the separation blocks the login.
    try {
      const { resolveExitAccess, ACCOUNT_DEACTIVATED_BODY, markAccountDeactivated, clearAccountDeactivation } = await import('@/lib/exit-access');
      const gateDbs: unknown[] = [db];
      if (user.role !== 'super_admin' && user.tenantId) {
        const tenantDataDb = await getDbForTenantById(user.tenantId).catch(() => null);
        if (tenantDataDb && tenantDataDb !== db) gateDbs.push(tenantDataDb);
      }
      let exitDeactivated = false;
      for (const gateDb of gateDbs) {
        const exit = await resolveExitAccess(gateDb as unknown as Parameters<typeof resolveExitAccess>[0], { userId: String(user.id), role: String(user.role || '') });
        if (exit.deactivated) {
          exitDeactivated = true;
          // Persist the deactivation so every later check is cheap and the
          // account shows as deactivated in HR (both copies — the
          // authenticating DB and the tenant data DB — must agree, otherwise a
          // later platform-first lookup re-activates the stale mirror). The
          // still-stored session (if any) is rejected on every API through the
          // verifyToken registry.
          markAccountDeactivated(String(user.id));
          if (String(user.status) === 'active') {
            await db.user.update({ where: { id: user.id }, data: { status: 'inactive' } }).catch(() => null);
            if (gateDb !== db) {
              await (gateDb as { user: { update: (args: Record<string, unknown>) => Promise<unknown> } })
                .user.update({ where: { id: user.id }, data: { status: 'inactive' } }).catch(() => null);
            }
          }
          break;
        }
      }
      if (exitDeactivated) {
        trackLogin('failed', 'separated_employee');
        return NextResponse.json(ACCOUNT_DEACTIVATED_BODY, { status: 403, headers: corsHeaders() });
      }
      // A legitimate sign-in (active, not separated) clears any stale revocation entry.
      clearAccountDeactivation(String(user.id));
    } catch { /* gate lookup failed — never block a valid login on a DB hiccup */ }

    // ─── HRMS_BUG_608 — first-login activation reconciliation ───
    // A joiner with HR-issued temporary credentials (mustChangePassword=true)
    // whose Directory status is Active but whose lifecycle is still
    // pre-onboarding (draft / pending_joining / invitation_sent) used to land
    // on "Account not activated": the login token carried the stale lifecycle
    // claim and every module API 403'd while the admin side showed the employee
    // as Active. The account activation and the lifecycle status must be the
    // same value — reconcile the lifecycle through the canonical transition
    // (history row + activatedAt) right here, so the token carries ls='active'
    // and the change-password flow is not blocked by the onboarding status.
    if (user.role !== 'super_admin' && (user as { mustChangePassword?: boolean }).mustChangePassword === true && linkedEmp?.id) {
      const statusLower = String(linkedEmp.status || '').toLowerCase();
      const lsLower = String(linkedEmp.lifecycleStatus || '').toLowerCase();
      if (statusLower === 'active' && ['draft', 'pending_joining', 'invitation_sent'].includes(lsLower)) {
        try {
          const { transitionLifecycle } = await import('@/lib/employee-lifecycle');
          await transitionLifecycle(
            db as unknown as Parameters<typeof transitionLifecycle>[0],
            linkedEmp.id,
            'active',
            {
              actorUserId: String(user.id),
              actorName: (user.name as string) || null,
              reason: 'first_login_with_temporary_credentials',
              remarks: 'Lifecycle reconciled to the Active employee status on first login with HR-issued credentials (HRMS_BUG_608)',
            },
          );
          linkedEmp.lifecycleStatus = 'active';
          console.log(`[Login] HRMS_BUG_608 lifecycle reconciled to active for employee ${linkedEmp.id}`);
        } catch (reconcileErr) {
          console.warn('[Login] HRMS_BUG_608 lifecycle reconciliation skipped:', reconcileErr instanceof Error ? reconcileErr.message : reconcileErr);
        }
      }
    }

    // Ensure user.tenant is populated (for tenant DB users, we resolved it separately)
    if (!user.tenant && user.tenantId) {
      try {
        user.tenant = await getPlatformDb().tenant.findUnique({
          where: { id: user.tenantId },
          select: {
            id: true, name: true, slug: true, plan: true,
            currency: true, timezone: true, logo: true,
          },
        });
      } catch (e) {
        console.error('[Login] Failed to resolve tenant info:', e);
      }
    }

    // ─── Enforce golden rules for login domains ───
    // Rule 0: On the main domain (3boxeshrms.com, no tenantSlug), ONLY super_admin
    //         can log in. This is the platform control center — tenant_admins and
    //         other roles must log in via their own tenant subdomain
    //         (e.g., tenant-site.3boxeshrms.com/login).
    // Rule 1: Super admin can ONLY log in on the main domain (3boxeshrms.com/login)
    //         OR on the demo domain (nexus-hrms-mu.vercel.app/login).
    //         Tenant subdomains must REJECT super_admin login — each tenant
    //         has only a tenant_admin, and the single platform super admin
    //         controls all tenants from 3boxeshrms.com.
    // Rule 2: On tenant subdomains (e.g., tenant-site.3boxeshrms.com),
    //         only users belonging to that specific tenant can log in.
    // Rule 3: Demo domain (nexus-hrms-mu.vercel.app) is fully independent —
    //         allows ALL roles including super_admin, tenant_admin, hr_admin, etc.
    //         with complete dummy/sample data for every module.
    // Rule 4: TEST platform site (test.3boxeshrms.com) is the QA environment —
    //         ALL roles (super_admin, tenant_admin, hr_admin, employee, …) may
    //         log in there against the TEST database. Local development hosts
    //         (localhost / 127.0.0.1 / *.localhost) behave the same way so devs
    //         can log in as any role from one URL. Production rules are
    //         untouched; these exemptions never apply to 3boxeshrms.com.
    const isTestPlatformSite = isTestPlatformHost(hostHeader) || isLocalDevHost(hostHeader);
    const isDemoDomain = tenantSlug === '3boxes-hrms-demo';
    const isMainDomain = !tenantSlug; // No tenant slug = main platform domain

    // Rule 0: Main domain is super_admin ONLY (test platform site exempt — Rule 4)
    if (isMainDomain && !isTestPlatformSite && user.role !== 'super_admin') {
      // Non-super-admin tried to log in on the main platform domain — reject
      // They need to use their own tenant subdomain
      const tenantSlugForUser = user.tenant?.slug || '';
      const userDomain = tenantSlugForUser
        ? `https://${tenantSlugForUser}.3boxeshrms.com/login`
        : 'your organization\'s login page';
      trackLogin('failed', 'wrong_domain');
      return NextResponse.json(
        {
          error: `This login page is for platform super admins only. Please log in at ${userDomain}.`,
          code: 'MAIN_DOMAIN_SUPER_ADMIN_ONLY',
          suggestedUrl: tenantSlugForUser ? `https://${tenantSlugForUser}.3boxeshrms.com/login` : null,
        },
        { status: 403, headers: corsHeaders() }
      );
    }

    // Rule 1: Super admin on tenant subdomain (not demo) — reject
    if (user.role === 'super_admin' && tenantSlug && !isDemoDomain && !isTestPlatformSite) {
      trackLogin('failed', 'wrong_domain');
      return NextResponse.json(
        { error: 'Super admin login is only available at 3boxeshrms.com/login. Please use the platform login page.' },
        { status: 403, headers: corsHeaders() }
      );
    }

    // Rule 2: Non-super-admin on wrong tenant subdomain — reject
    if (subdomainTenantId && user.role !== 'super_admin' && user.tenantId !== subdomainTenantId) {
      trackLogin('failed', 'wrong_tenant');
      return NextResponse.json(
        { error: 'You do not have access to this organization. Please use your organization\'s login page.' },
        { status: 403, headers: corsHeaders() }
      );
    }

    // ─── Determine the data DB for post-login operations ───
    // Super admin never needs a tenant DB on the login critical path.
    let dataDb: any = platformDb;
    if (user.role !== 'super_admin') {
      dataDb = await getDbForTenantById(user.tenantId);
    }

    // ─── Enforce trial expiry ───
    // If the user's tenant has status 'trial', check if the trial period has expired.
    // Super admins can always log in. Expired trial tenants are blocked.
    if (user.role !== 'super_admin' && user.tenantId) {
      try {
        const tenant = await getPlatformDb().tenant.findUnique({
          where: { id: user.tenantId },
          select: { id: true, status: true, slug: true },
        });
        if (tenant?.status === 'trial') {
          // Check the TrialRegistration for expiry
          const trialReg = await getPlatformDb().trialRegistration.findFirst({
            where: { tenantId: tenant.id },
            select: { trialEnd: true, status: true },
          });
          if (trialReg && trialReg.trialEnd && new Date(trialReg.trialEnd) < new Date()) {
            // Trial has expired
            // Auto-update the tenant and registration status
            try {
              await getPlatformDb().tenant.update({
                where: { id: tenant.id },
                data: { status: 'expired' },
              });
              await getPlatformDb().trialRegistration.update({
                where: { id: trialReg.id },
                data: { status: 'expired' },
              });
            } catch { /* best effort */ }

            trackLogin('failed', 'trial_expired');
            return NextResponse.json(
              {
                error: 'Your 15-day free trial has expired. Please contact 3Boxes HRMS support to continue with a subscription plan.',
                code: 'TRIAL_EXPIRED',
                trialEnd: trialReg.trialEnd,
              },
              { status: 403, headers: corsHeaders() }
            );
          }
        } else if (tenant?.status === 'expired') {
          trackLogin('failed', 'trial_expired');
          return NextResponse.json(
            {
              error: 'Your trial access has expired. Please contact 3Boxes HRMS support to activate your subscription.',
              code: 'TRIAL_EXPIRED',
            },
            { status: 403, headers: corsHeaders() }
          );
        }
      } catch (tenantCheckErr) {
        console.error('[Login] Trial expiry check failed (non-fatal):', tenantCheckErr);
        // Don't block login if the check fails — it's a safety measure
      }
    }

    const token = await createToken(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        tenantId: user.tenantId,
        employeeId: linkedEmp?.id,
        // BUG_303 — the lifecycle status rides the token so the Edge middleware
        // can 403 non-allow-listed dashboard API calls for unactivated employees
        // without a DB round trip ('ls' claim; empty for admins/staff).
        ls: linkedEmp?.lifecycleStatus || '',
      },
      persistSession ? REMEMBER_TOKEN_TTL : SESSION_TOKEN_TTL,
    );

    const loginUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tenantId: user.tenantId as string | null,
      profileCompleted: user.profileCompleted !== false,
    };
    const authDb = db;
    const postLoginDataDb = dataDb;

    after(async () => {
      try {
        await authDb.user.update({
          where: { id: loginUser.id },
          data: { lastLogin: new Date() },
        });
      } catch (e) {
        console.error('Failed to update lastLogin:', e);
      }
      // HRMS QA — the sign-in history row (replaces the legacy loginActivity.create
      // that only had userId/action/ip and lived in whatever DB authenticated).
      try {
        await recordLoginEvent(await loginHistoryDb(), {
          userId: loginUser.id,
          employeeId: linkedEmp?.id ?? null,
          email: loginUser.email,
          userName: loginUser.name,
          method: 'password',
          outcome: 'success',
          ip: loginMeta.ip,
          userAgent: loginMeta.userAgent,
        });
      } catch (e) {
        console.error('Failed to record login history:', e);
      }

      if (loginUser.role !== 'super_admin') {
        try {
          let hasEmployee = false;
          try {
            const emp = await postLoginDataDb.employee.findUnique({ where: { userId: loginUser.id }, select: { id: true } });
            if (emp) hasEmployee = true;
          } catch {}
          if (!hasEmployee) {
            try {
              const emp = await platformDb.employee.findUnique({ where: { userId: loginUser.id }, select: { id: true } });
              if (emp) hasEmployee = true;
            } catch {}
          }
          if (!hasEmployee) {
            for (const searchDb of [postLoginDataDb, platformDb]) {
              try {
                // BUG-15: Search by official email OR personal email.
                // When HR creates an employee with "Create & Send Invite", the
                // User account is created with the personal email as username.
                // The Employee record has the official email in `email` and
                // the personal email in `personalEmail`. We need to match
                // against both so the employee can log in.
                const emp = await searchDb.employee.findFirst({
                  where: {
                    OR: [
                      { email: loginUser.email },
                      { personalEmail: loginUser.email },
                    ],
                  },
                  select: { id: true },
                });
                if (emp) {
                  await searchDb.employee.update({
                    where: { id: emp.id },
                    data: { userId: loginUser.id },
                  });
                  hasEmployee = true;
                  break;
                }
              } catch {}
            }
          }
        } catch (linkErr) {
          console.error('[Login] Auto-link employee failed (non-critical):', linkErr);
        }
      }

      // Task 92: no per-login bell notification anymore. Every login used to
      // (a) mark ALL unread notifications read and (b) write an 'auth' noise
      // row — together they wiped the unread badge for module updates and
      // flooded the bell dropdown with login updates until module
      // notifications were invisible. Logins remain fully recorded in
      // AuditLog (below); module notifications now persist unread until the
      // user actually opens them (or uses Mark-all-read in the bell).
      try {
        await postLoginDataDb.auditLog.create({
          data: {
            userId: loginUser.id,
            action: 'LOGIN',
            module: 'auth',
            details: `User ${loginUser.email} logged in`,
            ip: loginMeta.ip,
            userAgent: loginMeta.userAgent,
          },
        });
      } catch (e) {
        console.error('Failed to create auditLog:', e);
      }
    });
    // The previous branding-lockdown (forcing every tenant to "Marq AI Tech Pvt Ltd")
    // has been removed so each tenant keeps its own name (e.g. "Acme Global",
    // "TechStart Solutions", "GlobalHR Services", "Marq AI Tech Pvt Ltd", etc.).
    
    // Fetch company info with logo for non-super_admin users
    // Use the tenant-specific data DB (dataDb) for employee/company lookups,
    // NOT the auth DB (db). Employee and Company records live in tenant DBs.
    let companyData = null;
    let loginAvatar = user.avatar as string | null;
    if (user.role !== 'super_admin') {
      try {
        const employee = await dataDb.employee.findUnique({
          where: { userId: user.id },
          select: { companyId: true, avatar: true },
        });
        if (employee?.avatar) {
          loginAvatar = employee.avatar;
        }
        if (employee?.companyId) {
          const company = await dataDb.company.findUnique({
            where: { id: employee.companyId },
            select: { id: true, name: true, code: true, logo: true, city: true, state: true, country: true },
          });
          if (company) {
            companyData = {
              id: company.id,
              name: company.name,
              code: company.code,
              logo: company.logo,
              city: company.city,
              state: company.state,
              country: company.country,
            };
          }
        }
      } catch (e) {
        console.error('Failed to fetch company for login response:', e);
      }
    }

    // Safety: ensure user.tenant exists for non-super_admin users
    // Super admin may have null tenantId (platform-level, not tied to any tenant)
    if (!user.tenant && user.tenantId) {
      try {
        user.tenant = await getPlatformDb().tenant.findUnique({
          where: { id: user.tenantId },
          select: {
            id: true, name: true, slug: true, plan: true,
            currency: true, timezone: true, logo: true,
          },
        });
      } catch (e) {
        console.error('[Login] Final tenant resolution failed:', e);
      }
    }

    // If tenant is still null for a non-super_admin user, return an error
    // Super admin is allowed to have null tenant
    if (!user.tenant && user.role !== 'super_admin') {
      return NextResponse.json(
        { error: 'Unable to resolve tenant information. Please contact support.' },
        { status: 500, headers: corsHeaders() }
      );
    }

    // ─── GOLDEN RULE: Scrub hidden tenant from login response ───
    // On the LIVE site, if the user's tenant slug is hidden (e.g., '3boxeshrms'),
    // we null out tenantId and tenant so the client never receives
    // "Marq AI Tech Pvt Ltd" in the login response.
    const hiddenSlugs = getHiddenSlugsForRequest(request);
    const isTenantHidden = user.tenant?.slug && hiddenSlugs.includes(user.tenant.slug);
    const safeTenantId = isTenantHidden ? null : user.tenantId;
    const safeTenant = isTenantHidden ? null : (user.tenant ? {
      id: user.tenant.id,
      name: user.tenant.name,
      slug: user.tenant.slug,
      plan: user.tenant.plan,
      currency: user.tenant.currency,
      timezone: user.tenant.timezone,
      logo: user.tenant.logo,
    } : null);

    return NextResponse.json(
      {
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          isInterviewer: (user as any)?.isInterviewer === true,
          profileCompleted: (user as any)?.profileCompleted !== false,
          // BUG_352: the client forces a "set new password" screen before the
          // app is usable when this flag is set (temporary credentials flow).
          mustChangePassword: (user as any)?.mustChangePassword === true,
          tenantId: safeTenantId,
          avatar: loginAvatar,
          tenant: safeTenant,
          company: companyData,
        },
      },
      {
        headers: {
          ...corsHeaders(),
          'Server-Timing': `total;dur=${Date.now() - t0}`,
          // Expire legacy shared cookies. Current sessions stay in tab-scoped
          // sessionStorage and travel to APIs via Authorization: Bearer.
          'Set-Cookie': authTokenCookieHeader(null, 0),
        },
      }
    );
  } catch (error) {
    console.error('Login error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}
