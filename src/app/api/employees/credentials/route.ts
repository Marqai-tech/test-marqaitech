import { NextResponse } from 'next/server';
import { getDb, getPlatformDb, getDbForTenant } from '@/lib/tenant-db';
import type { PrismaClient } from '@/generated/prisma/client';
import { hashPassword, hashPasswordFast, getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { toUserFacingEmailError, type EmailFailureCode } from '@/lib/email-failure';
import { getDataScope, canAccessEmployeeSettings } from '@/lib/roleAccess';
import { isServerLiveSite } from '@/lib/tenant-filter';
import {
  getEmpModuleRules,
  empDenyReason,
  checkPasswordPolicy,
  generatePolicyPassword,
} from '@/lib/employee-module-rules';
import {
  ensureDisplayPasswordColumn,
  storeDisplayPassword,
  fetchDisplayPasswords,
  fetchDisplayPasswordByEmails,
} from '@/lib/display-password';

// Vercel serverless function timeout: Hobby=10s, Pro=60s. Set to 60s so
// bulk credential generation (which hashes many bcrypt passwords) doesn't
// get killed at 10s. On Hobby plan, Vercel will still cap at 10s — the
// batch limit below is the real safeguard.
export const maxDuration = 60;

// Max employees to process per request. Each bcrypt hash takes ~75ms (cost
// factor 10 via hashPasswordFast), so 20 employees ≈ 1.5s + DB overhead.
// This stays well under Vercel Hobby's 10s timeout.
const MAX_BATCH_SIZE = 20;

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

/** Generate a strong random password */
function generateRandomPassword(length = 12): string {
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const digits = '0123456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;

  // Ensure at least one of each category
  let pwd = '';
  pwd += upper[Math.floor(Math.random() * upper.length)];
  pwd += lower[Math.floor(Math.random() * lower.length)];
  pwd += digits[Math.floor(Math.random() * digits.length)];
  pwd += special[Math.floor(Math.random() * special.length)];

  for (let i = pwd.length; i < length; i++) {
    pwd += all[Math.floor(Math.random() * all.length)];
  }

  // Shuffle
  return pwd.split('').sort(() => Math.random() - 0.5).join('');
}

/**
 * BUG_535 — send the credentials email using the SAME template as
 * Add Employee → Create & Send Invite (src/lib/invitation-email.ts), for BOTH
 * auto-generated and manually-set passwords. The plaintext password is ONLY
 * ever placed into the email body — never logged, never stored in audit rows
 * and never echoed into errors. Returns an honest delivery result so the UI
 * can say "email FAILED" instead of pretending the mail went out.
 */
async function sendCredentialsEmail(opts: {
  db: PrismaClient;
  platformDb: PrismaClient;
  request: Request;
  employeeId: string;
  employeeCode: string;
  firstName: string;
  lastName: string;
  username: string;
  password: string;
  emailTarget: string;
  tenantIdHint: string | null;
  sentById: string;
  expiryDays: number;
}): Promise<{ sent: boolean; error?: string; errorCode?: EmailFailureCode; rawError?: string }> {
  const origin = new URL(opts.request.url).origin;
  const loginUrl = `${origin}/login`;
  // Degraded fallback when invitation-token creation fails — the email still
  // goes out, just pointing at the login page instead of the onboarding link.
  let onboardingLink = loginUrl;
  try {
    const { createInvitation } = await import('@/lib/employee-lifecycle');
    const inv = await createInvitation(opts.db, opts.employeeId, {
      sentById: opts.sentById,
      expiryDays: opts.expiryDays,
      emailTarget: opts.emailTarget,
    });
    onboardingLink = `${origin}/onboarding-portal?token=${inv.token}`;
  } catch (invErr) {
    console.warn(
      '[Credentials POST] invitation token creation failed — email will carry the login link only:',
      invErr instanceof Error ? invErr.message : invErr,
    );
  }

  let tenantName = '3Boxes HRMS';
  try {
    const t = opts.tenantIdHint
      ? await opts.platformDb.tenant.findUnique({ where: { id: opts.tenantIdHint }, select: { name: true } }).catch(() => null)
      : null;
    if (t?.name) {
      tenantName = t.name;
    } else {
      const t2 = await opts.db.tenant.findFirst({ select: { name: true } }).catch(() => null);
      if (t2?.name) tenantName = t2.name;
    }
  } catch { /* cosmetic only */ }

  try {
    const { buildInvitationEmailHtml, INVITATION_EMAIL_SUBJECT } = await import('@/lib/invitation-email');
    const html = buildInvitationEmailHtml({
      tenantName,
      firstName: opts.firstName,
      lastName: opts.lastName,
      employeeId: opts.employeeCode || '—',
      username: opts.username,
      tempPassword: opts.password,
      onboardingLink,
      loginUrl,
      credentialExpiryDays: opts.expiryDays,
    });
    const subject = INVITATION_EMAIL_SUBJECT(tenantName);

    const { sendEmail } = await import('@/lib/email');
    const result = await sendEmail({ to: opts.emailTarget, subject, html });
    // Delivery honesty: the Resend sandbox only reaches the account owner's
    // mailbox, so usedFallbackFrom success must NOT count as delivered.
    const sandboxFallback = Boolean(result.usedFallbackFrom);
    let sent = result.success && !sandboxFallback;
    let rawError: string | undefined;
    if (!result.success) {
      rawError = result.error || 'Email service failed to deliver';
      if (result.sandboxWarning) rawError += ' — ' + result.sandboxWarning;
    } else if (sandboxFallback) {
      rawError = result.sandboxWarning
        || 'Email was sent via the Resend sandbox sender — the intended recipient did NOT receive it.';
    }

    // Tenant-branded channel fallback when the primary did not deliver.
    if (!sent) {
      try {
        const { sendTenantEmail } = await import('@/lib/notification-channels');
        const alt = await sendTenantEmail(opts.db, opts.tenantIdHint || '', {
          to: opts.emailTarget,
          subject,
          html,
        });
        const altSandbox = Boolean(alt.usedFallbackFrom);
        if (alt.success && !altSandbox) {
          sent = true;
          rawError = undefined;
        } else if (!rawError) {
          rawError = alt.error || (altSandbox ? alt.sandboxWarning : undefined) || 'Email delivery failed';
        }
      } catch { /* keep the primary error */ }
    }
    // HRMS_BUG_286 — the raw provider text (Resend test-mode restriction, sender
    // addresses, provider URLs) stays in the server log / audit row only; the
    // client receives a clear, actionable message without provider details.
    const faced = toUserFacingEmailError(rawError);
    if (!sent) console.warn(`[Credentials POST] email delivery failed (raw): ${rawError || 'unknown reason'}`);
    return { sent, error: faced.message, errorCode: faced.code, rawError };
  } catch (err) {
    console.error('[Credentials POST] credentials email build/send failed:', err);
    const rawError = err instanceof Error ? err.message : 'Email sending failed';
    const faced = toUserFacingEmailError(rawError);
    return { sent: false, error: faced.message, errorCode: faced.code, rawError };
  }
}

/**
 * 2026-12: intended-role resolution. Employees POST records the chosen role as
 * an EMPLOYEE_ROLE_SET audit entry ("intended role: <role>") because login
 * credentials are created later via this route. New User accounts inherit that
 * role so first-class roles like 'recruiter' survive the two-step
 * Employees → Credentials flow (previously every new login was 'employee').
 *
 * BUG_550 — the Add Employee "Employee Role" is now a Company > Masters >
 * Roles name (e.g. "HR Executive"). It is stored with the employee creation
 * prefs (roleName) and resolved through resolveEmployeeRole() to the RBAC key
 * that controls access (+ a UserRoleAssignment for the exact role). The old
 * audit-regex fallback only captured `[a-z_]+` — "HR Executive" collapsed to
 * "hr" — so it is kept only for roles stored as plain keys, with a permissive
 * capture up to the first space / parenthesis.
 */
async function resolveIntendedRole(
  db: Record<string, any>,
  employeeRowId: string,
  isManagement: boolean,
  userAccountId?: string | null,
  assignedBy?: string | null,
  tenantIdHint?: string | null,
): Promise<string> {
  if (isManagement) return 'ceo';
  let roleName = '';
  let fallbackKey = '';
  try {
    const { loadEmployeeCreationPrefs, resolveEmployeeRole } = await import('@/lib/employee-creation-prefs');
    const prefs = await loadEmployeeCreationPrefs(db as unknown as Parameters<typeof loadEmployeeCreationPrefs>[0], employeeRowId);
    roleName = String((prefs as { roleName?: string | null } | null)?.roleName || '').trim();
    if (roleName) {
      const resolved = await resolveEmployeeRole(
        db as unknown as Parameters<typeof resolveEmployeeRole>[0],
        roleName,
        tenantIdHint || null,
        { assignUserId: userAccountId || null, assignedBy: assignedBy || null },
      );
      return resolved.key;
    }
    const emp = await db.employee.findUnique({ where: { id: employeeRowId }, select: { employeeId: true } }).catch(() => null);
    if (!emp?.employeeId) return 'employee';
    const audit = await db.auditLog.findFirst({
      where: { action: 'EMPLOYEE_ROLE_SET', details: { contains: emp.employeeId } },
      orderBy: { createdAt: 'desc' },
    }).catch(() => null);
    const m = audit?.details?.match(/intended role:\s*([a-z][a-z0-9_]*)/i);
    fallbackKey = m?.[1] || 'employee';
  } catch {
    fallbackKey = 'employee';
  }
  return fallbackKey || 'employee';
}

/** GET — list all employees with their login credential status */
/** BUG_550 - UserRoleAssignment for the stored intended role (never throws). */
async function assignIntendedRbacRole(
  db: Record<string, any>,
  employeeRowId: string,
  userAccountId: string,
  assignedBy: string,
  tenantIdHint: string | null,
): Promise<void> {
  try {
    const { loadEmployeeCreationPrefs, resolveEmployeeRole } = await import('@/lib/employee-creation-prefs');
    const prefs = await loadEmployeeCreationPrefs(db as unknown as Parameters<typeof loadEmployeeCreationPrefs>[0], employeeRowId);
    const roleName = String((prefs as { roleName?: string | null } | null)?.roleName || '').trim();
    if (!roleName) return;
    await resolveEmployeeRole(
      db as unknown as Parameters<typeof resolveEmployeeRole>[0],
      roleName,
      tenantIdHint || null,
      { assignUserId: userAccountId, assignedBy },
    );
  } catch { /* assignment is best-effort */ }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || '';
    const departmentId = searchParams.get('departmentId') || '';
    const companyId = searchParams.get('companyId') || '';
    const tenantId = searchParams.get('tenantId') || '';
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '50');

    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // ─── Resolve the correct tenant DB ───
    let db = await getDb(request);

    // ─── Inline schema-sync: ensure ALL Employee + User columns exist (fixes P2022) ───
    // The credentials route does employee.findMany with user: { select: { role, status,
    // lastLogin } }. If ANY of those columns are missing from the DB, the query fails
    // silently and returns no employees. We add them here to be safe.
    try {
      const syncStatements = [
        // Employee columns
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "avatar" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "personalEmail" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "employeeStatus" TEXT NOT NULL DEFAULT 'confirmed'`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "employeeType" TEXT NOT NULL DEFAULT 'full_time'`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "maritalStatus" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "nationality" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "address" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "city" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "state" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "zipCode" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "country" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active'`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW()`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW()`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "reportingManagerId" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "designationId" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "dateOfJoining" TIMESTAMP(3)`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "bloodGroup" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "emergencyContactName" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "emergencyContactPhone" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "bankName" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "bankAccountNo" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "bankIfscCode" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "panNumber" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "aadhaarNumber" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "taxId" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "salary" DOUBLE PRECISION`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "salaryCurrency" TEXT NOT NULL DEFAULT 'INR'`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "leavePolicyId" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "attendancePolicyId" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "travelPolicyId" TEXT`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "salaryStructureId" TEXT`,
        // ─── Login credentials status tracking (REQ-EMP-LOGIN) ───
        // Source of truth for "No Account" vs "Active" in the credentials page.
        // Until credentials are explicitly created/invited, this is 'not_invited'
        // — even if a User record exists from the seed.
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "credentialsStatus" TEXT NOT NULL DEFAULT 'not_invited'`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "credentialsInvitedAt" TIMESTAMP(3)`,
        `ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "credentialsInvitedBy" TEXT`,
        // User columns (the credentials route selects role, status, lastLogin)
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatar" TEXT`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tenantId" TEXT`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'employee'`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active'`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastLogin" TIMESTAMP(3)`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lastLogout" TIMESTAMP(3)`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW()`,
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW()`,
        // Directory "view password" mirror — HR can see/copy the exact login password
        `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "displayPassword" TEXT`,
      ];
      for (const sql of syncStatements) {
        try {
          await db.$executeRawUnsafe(sql);
        } catch { /* column already exists — safe to ignore */ }
      }
    } catch (syncErr) {
      console.warn('[Credentials GET] Inline schema-sync failed (non-fatal):', syncErr);
    }

    // Decode JWT role
    const jwtRole = (decoded.role as string) || 'employee';
    if (!canAccessEmployeeSettings(jwtRole)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    }

    // For super_admin, resolve tenant DB from tenantId or companyId query param
    if (jwtRole === 'super_admin') {
      if (tenantId) {
        const tenant = await getPlatformDb().tenant.findUnique({
          where: { id: tenantId },
          select: { slug: true },
        });
        if (tenant?.slug) {
          db = await getDbForTenant(tenant.slug);
        }
      } else if (companyId) {
        let company = await db.company.findUnique({ where: { id: companyId }, select: { companyGroupId: true } }).catch(() => null);
        if (!company) company = await getPlatformDb().company.findUnique({ where: { id: companyId }, select: { companyGroupId: true } }).catch(() => null);
        if (company?.companyGroupId) {
          let group = await db.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (!group) group = await getPlatformDb().companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (group?.tenantId) {
            const tenant = await getPlatformDb().tenant.findUnique({ where: { id: group.tenantId }, select: { slug: true } });
            if (tenant?.slug) db = await getDbForTenant(tenant.slug);
          }
        }
      }
    }

    // Get user info — try resolved db first, then platform DB
    let user = await db.user.findUnique({
      where: { id: decoded.userId as string },
      select: { id: true, role: true, tenantId: true },
    }).catch(() => null);
    if (!user) {
      // If not found in tenant DB (might be super_admin in platform DB), try platform DB
      user = await getPlatformDb().user.findUnique({
        where: { id: decoded.userId as string },
        select: { id: true, role: true, tenantId: true },
      });
    }
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404, headers: corsHeaders() });

    const userRole = user.role || jwtRole;
    const userId = user.id;
    const effectiveRole = userRole || jwtRole;
    const effectiveScope = getDataScope(effectiveRole);

    // Build where clause — SAME approach as /api/employees (which works)
    const where: Record<string, unknown> = {};

    if (departmentId) where.departmentId = departmentId;

    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { employeeId: { contains: search, mode: 'insensitive' } },
      ];
    }

    // ─── Company scope filter (from CompanySwitcher) ───
    if (companyId) {
      where.companyId = companyId;
    }

    // ─── Tenant scope filter (super_admin only, when no companyId) ───
    if (!companyId && tenantId && effectiveRole === 'super_admin') {
      const tenantGroups = await db.companyGroup.findMany({
        where: { tenantId },
        select: { id: true },
      });
      const groupIds = tenantGroups.map(g => g.id);
      if (groupIds.length > 0) {
        const tenantCompanies = await db.company.findMany({
          where: { companyGroupId: { in: groupIds } },
          select: { id: true },
        });
        const companyIds = tenantCompanies.map(c => c.id);
        if (companyIds.length > 0) {
          where.companyId = { in: companyIds };
        } else {
          // No companies in this tenant → return empty
          where.id = '__never__';
        }
      } else {
        where.id = '__never__';
      }
    }

    // ─── Data scope filtering ───
    if (effectiveScope === 'self' && userId) {
      where.userId = userId;
    } else if (effectiveScope === 'team' && userId) {
      const ownEmp = await db.employee.findFirst({
        where: { userId, status: 'active' },
        select: { departmentId: true },
      });
      if (ownEmp) {
        where.departmentId = ownEmp.departmentId;
      }
    }
    // scope === 'all' → no additional tenant/company filtering (tenant_admin, admin, super_admin)

    console.log('[Credentials GET] where:', JSON.stringify(where, null, 2));
    console.log('[Credentials GET] jwtRole:', jwtRole, 'effectiveRole:', effectiveRole, 'scope:', effectiveScope, 'tenantId:', tenantId, 'companyId:', companyId);

    // Wrap the findMany in a try/catch so we can surface the actual Prisma error
    // instead of silently returning an empty list. Previously, if the query
    // failed (e.g., P2022 column missing), the catch block returned a generic
    // 500 error and the frontend showed "no employees".
    let employeesRaw: any[] = [];
    let total = 0;
    try {
      [employeesRaw, total] = await Promise.all([
        db.employee.findMany({
          where,
          select: {
            id: true,
            employeeId: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            status: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
            userId: true,
            user: { select: { id: true, email: true, status: true, lastLogin: true, role: true, isInterviewer: true } },
            // Source-of-truth for credentials status — see schema-sync above
            credentialsStatus: true,
            credentialsInvitedAt: true,
          },
          orderBy: { firstName: 'asc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        db.employee.count({ where }),
      ]);
    } catch (queryErr) {
      const errObj = queryErr as { code?: string; message?: string };
      console.error('[Credentials GET] findMany failed:', JSON.stringify(errObj, Object.getOwnPropertyNames(errObj)));
      // Return the detailed error so the frontend can display it
      return NextResponse.json({
        error: `Failed to fetch employee credentials. [Details: ${errObj.message || 'Unknown'} (Code: ${errObj.code || 'N/A'})]`,
        details: errObj.message,
        code: errObj.code,
        _debug: { where, effectiveRole, effectiveScope },
      }, { status: 500, headers: corsHeaders() });
    }

    // ─── Deduplicate by email ───
    // Employee.email is NOT unique in the schema, so a re-seeded DB can have
    // multiple Employee rows with the same email. We dedupe here, keeping the
    // one with a userId (login account) preferred over the one without.
    const seenEmails = new Set<string>();
    const employees = employeesRaw.filter((emp) => {
      const key = (emp.email || '').toLowerCase().trim();
      if (!key) return true; // keep rows with no email (rare)
      if (seenEmails.has(key)) {
        // Duplicate — skip
        return false;
      }
      seenEmails.add(key);
      return true;
    }).sort((a, b) => {
      // Prefer employees with userId (login account) at the top
      if (a.userId && !b.userId) return -1;
      if (!a.userId && b.userId) return 1;
      return 0;
    });

    console.log('[Credentials GET] Found', employeesRaw.length, 'raw, deduped to', employees.length, 'of', total);

    // ─── Directory "view password" — load the plaintext mirror (User.displayPassword) ───
    // Written by every password-issuing flow via storeDisplayPassword(); lets HR
    // see and copy the exact password the employee logs in with. The route is
    // already gated to HR/admin roles (canAccessEmployeeSettings above).
    //
    // Directory password fix — read BOTH databases. The login ladder checks
    // the platform DB first, then the tenant DB, so the working password can
    // be mirrored in either one (and the platform row's id can differ from
    // Employee.userId). Both maps are merged here (platform wins) and a
    // by-email fallback resolves rows whose id does not match Employee.userId.
    await ensureDisplayPasswordColumn(db);
    try {
      await ensureDisplayPasswordColumn(getPlatformDb());
    } catch { /* platform column sync is best-effort */ }
    const platformDbForMirror = getPlatformDb();
    const [displayPwMap, displayPwEmailMap] = await Promise.all([
      fetchDisplayPasswords(db, platformDbForMirror),
      fetchDisplayPasswordByEmails(db, platformDbForMirror),
    ]);

    const result = employees.map((emp) => {
      // ─── Auto-sync stale User email ───
      // If the employee has a linked User account AND the User's email differs
      // from the employee's current email, sync the User's email to match.
      // This handles the case where the employee email was updated via the
      // Add/Edit form BEFORE the PUT handler was fixed to sync emails.
      let loginEmail = emp.user?.email || emp.email;
      if (
        emp.userId &&
        emp.user &&
        emp.email &&
        emp.user.email &&
        emp.user.email.toLowerCase() !== emp.email.toLowerCase()
      ) {
        // Sync in the background — don't block the response
        const newEmail = emp.email;
        const userId = emp.userId;
        const oldEmail = emp.user.email;
        // Fire-and-forget sync (tenant DB + platform DB)
        Promise.all([
          db.user.update({ where: { id: userId }, data: { email: newEmail } }).catch(() => null),
          getPlatformDb().user.update({ where: { id: userId }, data: { email: newEmail } }).catch(() => null),
          getPlatformDb().user.findUnique({ where: { email: oldEmail }, select: { id: true } })
            .then(u => u && u.id !== userId
              ? getPlatformDb().user.update({ where: { id: u.id }, data: { email: newEmail } }).catch(() => null)
              : null
            ).catch(() => null),
        ]).then(() => {
          console.log(`[Credentials GET] Auto-synced email for user ${userId}: ${oldEmail} → ${newEmail}`);
        }).catch(() => {});
        loginEmail = newEmail; // Show the updated email immediately
      }

      // ─── Determine hasLoginAccount + loginStatus using credentialsStatus
      // as the source of truth (NOT just emp.userId). ───
      //
      // Previously: hasLoginAccount = !!emp.userId → if the seed created a
      // User record for the employee, the credentials page showed "Active"
      // even though the admin hadn't explicitly created/invited credentials.
      //
      // Now: hasLoginAccount is true ONLY when credentialsStatus is 'invited',
      // 'active', or 'inactive' — meaning the admin has explicitly created
      // login credentials for this employee. When credentialsStatus is
      // 'not_invited' (default), hasLoginAccount is false → shows "No Account".
      //
      // IMPORTANT: Once credentials are created, the User record's status is
      // set to 'active' (see POST handler). So 'invited' maps to 'active'
      // for display purposes — the account IS active, the employee just
      // hasn't logged in for the first time yet. This ensures the "Active"
      // metric count updates immediately after credential creation.
      const credStatus = (emp as any).credentialsStatus || 'not_invited';
      const hasLoginAccount = credStatus !== 'not_invited';
      let loginStatus: string;
      if (credStatus === 'not_invited') {
        loginStatus = 'no_account';
      } else if (credStatus === 'invited') {
        // The User account was created with status='active' when credentials
        // were issued. Show 'active' so the metric updates immediately.
        // (If the user account is inactive/suspended, show 'inactive' instead.)
        loginStatus = emp.user?.status === 'inactive' ? 'inactive' : 'active';
      } else if (credStatus === 'active') {
        loginStatus = 'active';
      } else if (credStatus === 'inactive') {
        loginStatus = 'inactive';
      } else {
        // Fallback: use legacy behavior (user.status)
        loginStatus = emp.user?.status || 'no_account';
      }

      return {
        id: emp.id,
        employeeId: emp.employeeId,
        firstName: emp.firstName,
        lastName: emp.lastName,
        // The official email (always current — the source of truth)
        email: emp.email,
        // The login email is now the SAME as the official email (we auto-sync)
        loginEmail: emp.email, // Always show the official email as the login email
        emailMismatch: false, // Always false now — we auto-sync
        phone: emp.phone,
        status: emp.status,
        department: emp.department?.name || '—',
        designation: emp.designation?.title || '—',
        // Interviewer toggle state (drives the "My Interviews" sidebar tab)
        isInterviewer: emp.user?.isInterviewer === true,
        hasLoginAccount,
        loginStatus,
        credentialsStatus: credStatus,
        credentialsInvitedAt: (emp as any).credentialsInvitedAt || null,
        lastLogin: emp.user?.lastLogin || null,
        userRole: emp.user?.role || null,
        // Directory "view password" — the plaintext mirror of the current login
        // password (null when no credential has been issued for this account yet).
        // Resolution order: platform/tenant mirror by account id, then by the
        // official email, then by the linked account's email — mirrors written
        // to either database with a different id still resolve.
        password:
          (emp.userId ? displayPwMap.get(String(emp.userId)) || null : null)
          || (emp.email ? displayPwEmailMap.get(String(emp.email).toLowerCase()) || null : null)
          || (emp.user?.email ? displayPwEmailMap.get(String(emp.user.email).toLowerCase()) || null : null)
          || null,
      };
    });

    return NextResponse.json({ employees: result, total, page, limit }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[Credentials GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/** POST — Create/reset passwords for single, multiple, or all employees */
export async function POST(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const tenantIdParam = searchParams.get('tenantId');
    const companyIdParam = searchParams.get('companyId');

    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // ─── Resolve the correct tenant DB (same as GET) ───
    let db = await getDb(request);
    const jwtRole = (decoded.role as string) || 'employee';
    if (!canAccessEmployeeSettings(jwtRole)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    }

    // Directory "view password": make sure the plaintext mirror column exists
    // before this route writes it (idempotent, non-fatal).
    await ensureDisplayPasswordColumn(db);
    try {
      await ensureDisplayPasswordColumn(getPlatformDb());
    } catch { /* platform column sync is best-effort */ }

    if (jwtRole === 'super_admin') {
      if (tenantIdParam) {
        const tenant = await getPlatformDb().tenant.findUnique({
          where: { id: tenantIdParam },
          select: { slug: true },
        });
        if (tenant?.slug) db = await getDbForTenant(tenant.slug);
      } else if (companyIdParam) {
        let company = await db.company.findUnique({ where: { id: companyIdParam }, select: { companyGroupId: true } }).catch(() => null);
        if (!company) company = await getPlatformDb().company.findUnique({ where: { id: companyIdParam }, select: { companyGroupId: true } }).catch(() => null);
        if (company?.companyGroupId) {
          let group = await db.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (!group) group = await getPlatformDb().companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (group?.tenantId) {
            const tenant = await getPlatformDb().tenant.findUnique({ where: { id: group.tenantId }, select: { slug: true } });
            if (tenant?.slug) db = await getDbForTenant(tenant.slug);
          }
        }
      }
    }

    // For demo link: tenantSlug from middleware x-tenant-slug header
    const tenantSlugHeader = request.headers.get('x-tenant-slug') || '';
    if (tenantSlugHeader && !tenantIdParam && !companyIdParam) {
      // The middleware already resolved the demo tenant slug — use it
      const tenant = await getPlatformDb().tenant.findUnique({
        where: { slug: tenantSlugHeader },
        select: { slug: true },
      });
      if (tenant?.slug) db = await getDbForTenant(tenant.slug);
    }

    const body = await request.json();
    const { mode, employeeIds, password } = body;

    // Validate
    if (!mode || !['single', 'selected', 'all'].includes(mode)) {
      return NextResponse.json({ error: 'mode must be single, selected, or all' }, { status: 400, headers: corsHeaders() });
    }
    if (mode === 'single' && (!employeeIds || employeeIds.length !== 1)) {
      return NextResponse.json({ error: 'single mode requires exactly one employeeId' }, { status: 400, headers: corsHeaders() });
    }
    if (mode === 'selected' && (!employeeIds || employeeIds.length === 0)) {
      return NextResponse.json({ error: 'selected mode requires at least one employeeId' }, { status: 400, headers: corsHeaders() });
    }
    // QA cycle G — every id must be a non-empty string; a null / undefined entry
    // (a draft employee that was never saved) used to reach Prisma's `in` filter
    // and surface as a generic 500 instead of a validation error.
    if (Array.isArray(employeeIds) && !employeeIds.every((id: unknown) => typeof id === 'string' && id.trim().length > 0)) {
      return NextResponse.json({ error: 'employeeIds must contain valid employee ids' }, { status: 400, headers: corsHeaders() });
    }

    // Get admin user — try resolved db, then platform DB
    let admin = await db.user.findUnique({
      where: { id: decoded.userId as string },
      select: { id: true, role: true, tenantId: true, name: true, email: true },
    }).catch(() => null);
    if (!admin) {
      admin = await getPlatformDb().user.findUnique({
        where: { id: decoded.userId as string },
        select: { id: true, role: true, tenantId: true, name: true, email: true },
      });
    }
    if (!admin) return NextResponse.json({ error: 'Admin not found' }, { status: 404, headers: corsHeaders() });
    // BUG_534 — the audit details line names the acting admin (never the password)
    const adminLabel = (admin as { name?: string | null; email?: string | null }).name
      || (admin as { name?: string | null; email?: string | null }).email
      || 'admin';

    // ─── Employee Module rules (Configuration & Settings — DB-backed) ───
    // Access matrix ("Settings" → Edit) + Login & Security password policy
    // govern every credential creation/reset done here.
    const rulesTenantId: string | null = ((admin as any).tenantId as string) || ((decoded as any).tenantId as string) || null;
    let loginSecurity: import('@/lib/employee-module-defaults').LoginSecuritySection | undefined;
    // BUG_504 — the Login Credentials "Username Format" decides the username
    // HR sees in the response (the User account itself always keeps a real email).
    let loginCredentials: import('@/lib/employee-module-defaults').LoginCredentialsSection | undefined;
    // BUG_535 — the credentials email reuses the Invite settings (expiry for the
    // onboarding link) exactly like Add Employee → Create & Send Invite.
    let inviteExpiryDays = 7;
    if (rulesTenantId) {
      const rules = await getEmpModuleRules(db as any, rulesTenantId);
      loginSecurity = rules.loginSecurity;
      loginCredentials = rules.loginCredentials;
      inviteExpiryDays = Number(rules.invite?.expiryDays) || 7;
      const deny = empDenyReason(rules, String(decoded.role ?? ''), 'Settings', 'Edit');
      if (deny) return NextResponse.json({ error: deny }, { status: 403, headers: corsHeaders() });
      // A custom password must satisfy the configured policy; auto-generated
      // passwords are produced to satisfy it (see generatePolicyPassword).
      if (password) {
        const policyErr = checkPasswordPolicy(rules.loginSecurity, String(password));
        if (policyErr) {
          return NextResponse.json({ error: policyErr }, { status: 400, headers: corsHeaders() });
        }
      }
    }

    // BUG_535 — notifyEmail: the Directory "Save & notify" flow sends the
    // credentials email with the invitation template. forceChange mirrors the
    // "Ask for a new password at first login" toggle (recommended ON).
    const notifyEmail = Boolean((body as { notifyEmail?: unknown; notify?: unknown }).notifyEmail
      ?? (body as { notify?: unknown }).notify
      ?? false);
    const forceChange = (body as { forceChange?: unknown }).forceChange === undefined
      ? true
      : Boolean((body as { forceChange?: unknown }).forceChange);

    // BUG_504 — username follows the Login Credentials "Username Format":
    // 'Employee Code' → the employee code (the login route accepts the Employee
    // ID as a username, so the account email can stay a real address);
    // otherwise the account email is the username.
    const usernameFormat = String(loginCredentials?.usernameFormat || 'Employee Code');
    const usernameFor = (empCode: string, acctEmail: string): string =>
      usernameFormat === 'Employee Code' && empCode ? empCode : acctEmail;

    // Build where clause — same approach as GET (matching /api/employees)
    const where: Record<string, unknown> = {};
    if (mode !== 'all' && employeeIds) {
      where.id = { in: employeeIds };
    }

    const results: Array<{
      employeeId: string;
      name: string;
      email: string;
      /** BUG_504 — username per the Login Credentials "Username Format" (employee code or account email) */
      username?: string;
      password: string;
      action: string;
      success: boolean;
      error?: string;
      /** BUG_535 — real delivery result of the credentials email (when notifyEmail) */
      emailSent?: boolean;
      emailError?: string;
    }> = [];

    const employees = await db.employee.findMany({
      where,
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        email: true,
        personalEmail: true,
        userId: true,
        // The create path reads isManagement (Task 129 CEO defaulting); the
        // select previously omitted it so the check always saw false.
        isManagement: true,
      },
    });

    if (employees.length === 0) {
      return NextResponse.json({ error: 'No employees found' }, { status: 404, headers: corsHeaders() });
    }

    // ─── Batch limit: prevent Vercel function timeout ───
    // Each bcrypt hash takes ~75ms (cost 10). With DB updates + email sync,
    // each employee takes ~200ms. 20 employees ≈ 4s — well under the 10s
    // Hobby timeout. If more than MAX_BATCH_SIZE, process only the first
    // batch and return a "partial" flag so the UI can re-request.
    const totalCount = employees.length;
    const batch = employees.slice(0, MAX_BATCH_SIZE);
    const hasMore = totalCount > MAX_BATCH_SIZE;

    const platformDb = getPlatformDb();

    for (const emp of batch) {
      const empName = `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || emp.email || 'Employee';
      const empCode = emp.employeeId || '';
      // BUG_500 — the account email and the recipient follow the "Send
      // credentials to" choice saved by Add Employee (default personal): the
      // personal address first for 'personal', the official (company) address
      // first for 'company' — the same address the Add Employee invite used.
      let credsLoginChoice: 'personal' | 'company' = 'personal';
      try {
        const { loadEmployeeCreationPrefs } = await import('@/lib/employee-creation-prefs');
        const prefs = await loadEmployeeCreationPrefs(db as unknown as Parameters<typeof loadEmployeeCreationPrefs>[0], emp.id);
        credsLoginChoice = (prefs as { loginEmailChoice?: string | null } | null)?.loginEmailChoice === 'company' ? 'company' : 'personal';
      } catch { /* prefs optional */ }
      const officialAddr = (emp.email || '').trim();
      const personalAddr = (emp.personalEmail || '').trim();
      // Login resolves emails case-insensitively in places (Employee-table
      // fallback) but the direct User lookup is exact — store/compare lowercase
      // so the credentials we write here always match what login looks up.
      const loginEmail = (credsLoginChoice === 'company'
        ? (officialAddr || personalAddr)
        : (personalAddr || officialAddr)).toLowerCase();
      const emailTarget = loginEmail;
      // An older account created under the other address (official-first flow)
      // must be reused, never duplicated: link it before the update path.
      if (!emp.userId) {
        for (const alt of [officialAddr, personalAddr]) {
          const altLower = (alt || '').toLowerCase();
          if (!altLower) continue;
          const found = await db.user.findUnique({ where: { email: altLower }, select: { id: true } }).catch(() => null);
          if (found?.id) { emp.userId = found.id; break; }
        }
      }
      try {
        const pwd = password || (loginSecurity ? generatePolicyPassword(loginSecurity) : generateRandomPassword());
        const hashedPwd = await hashPasswordFast(pwd);

        let action = '';
        let tenantWritten = false;
        let platformWritten = false;
        // The User row that now holds the new bcrypt hash (mustChangePassword
        // targets this id; null on the legacy linked path before linking).
        let targetUserId: string | null = emp.userId || null;

        if (emp.userId) {
          action = 'password_reset';
          // ─── Update the existing account's password ───
          // BUG_534 hardening: the old code swallowed update failures with
          // .catch(() => null). When the User row lived in another DB (or the
          // stored userId was stale) the password write silently no-oped and
          // login kept failing with "Invalid email, employee ID, or password".
          // The tenant write is now checked and retried by email before we
          // declare failure; platform mirrors stay best-effort.
          try {
            // BUG_500/534 — the account must live under the address this email
            // names as the username (the "Send credentials to" choice): when an
            // older account was created under the other address, re-point it
            // first (unique on User.email — falls back to the password-only
            // update when the address is taken by another account).
            const acct = await db.user.findUnique({ where: { id: emp.userId }, select: { email: true } }).catch(() => null);
            const rePoint = !!loginEmail && !!acct && String(acct.email || '').toLowerCase() !== loginEmail;
            if (rePoint) {
              const taken = await db.user.findFirst({ where: { email: loginEmail, id: { not: emp.userId } }, select: { id: true } }).catch(() => null);
              if (taken) {
                // The other address already belongs to a different account —
                // that account IS this joiner's login: switch to it.
                emp.userId = taken.id;
                targetUserId = taken.id;
              }
            }
            try {
              await db.user.update({
                where: { id: emp.userId },
                data: { password: hashedPwd, status: 'active', ...(rePoint ? { email: loginEmail } : {}) },
              });
            } catch (rePointErr) {
              await db.user.update({
                where: { id: emp.userId },
                data: { password: hashedPwd, status: 'active' },
              });
              console.warn('[Credentials POST] account email re-point skipped (unique address in use):', rePointErr instanceof Error ? rePointErr.message : rePointErr);
            }
            tenantWritten = true;
            targetUserId = emp.userId;
          } catch (tenantUpdErr) {
            console.warn(
              `[Credentials POST] tenant user update by id failed for ${empCode || emp.id} — retrying by email:`,
              tenantUpdErr instanceof Error ? tenantUpdErr.message : tenantUpdErr,
            );
            if (loginEmail) {
              const byEmail = await db.user.findUnique({ where: { email: loginEmail }, select: { id: true } }).catch(() => null);
              if (byEmail) {
                await db.user.update({
                  where: { id: byEmail.id },
                  data: { password: hashedPwd, status: 'active' },
                }).catch(() => null);
                tenantWritten = true;
                targetUserId = byEmail.id;
              }
            }
          }

          // ─── CRITICAL: Also sync to platform DB ───
          // Login flow checks platform DB FIRST. If the user also exists in
          // platform DB (e.g., from an earlier seed), the platform password
          // would override the tenant DB password. We must update BOTH.
          try {
            await platformDb.user.update({
              where: { id: emp.userId },
              data: { password: hashedPwd, status: 'active' },
            });
            platformWritten = true;
          } catch { /* no platform mirror row — tenant write is authoritative */ }

          // Also try to find by email in platform DB (in case ID differs)
          if (loginEmail) {
            const platformUserByEmail = await platformDb.user.findUnique({
              where: { email: loginEmail },
              select: { id: true },
            }).catch(() => null);
            if (platformUserByEmail && platformUserByEmail.id !== emp.userId) {
              const upd = await platformDb.user.update({
                where: { id: platformUserByEmail.id },
                data: { password: hashedPwd, status: 'active' },
              }).catch(() => null);
              if (upd) platformWritten = true;
            }
          }
        } else {
          action = 'account_created';
          // Create new user account
          // Resolve tenantId for the new user. The User row is created in the
          // tenant DB (possibly switched above via tenantId/companyId params),
          // so the FK must reference a Tenant row in THAT database — not the
          // calling admin's tenant (super admin lives in the platform DB and
          // their tenantId violates User_tenantId_fkey here). Resolve, in order:
          //   1. the tenant the request scoped to (tenantIdParam / companyIdParam)
          //   2. the x-tenant-slug header (demo links)
          //   3. the admin's own tenantId (same-tenant admin — the old behaviour)
          let userTenantId = admin.tenantId || '';
          if (tenantIdParam) {
            const targetTenant = await getPlatformDb().tenant.findUnique({
              where: { id: tenantIdParam },
              select: { id: true },
            }).catch(() => null);
            if (targetTenant?.id) userTenantId = targetTenant.id;
          } else if (companyIdParam) {
            let company = await db.company.findUnique({ where: { id: companyIdParam }, select: { companyGroupId: true } }).catch(() => null);
            if (!company) company = await getPlatformDb().company.findUnique({ where: { id: companyIdParam }, select: { companyGroupId: true } }).catch(() => null);
            if (company?.companyGroupId) {
              let group = await db.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
              if (!group) group = await getPlatformDb().companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
              if (group?.tenantId) userTenantId = group.tenantId;
            }
          }
          if (!userTenantId) {
            const slugHeader = request.headers.get('x-tenant-slug') || '';
            if (slugHeader) {
              const t = await platformDb.tenant.findUnique({
                where: { slug: slugHeader },
                select: { id: true },
              });
              if (t) userTenantId = t.id;
            }
          }
          const newUser = await db.user.create({
            data: {
              // Lowercase the account email — login lowercases its input before
              // the exact-match User lookup, so a mixed-case address stored here
              // would make every email login fail with "Invalid ... password".
              email: loginEmail,
              password: hashedPwd,
              name: `${emp.firstName} ${emp.lastName}`,
              // Task 129 — Management designees default to the CEO role.
              // 2026-12 — otherwise inherit the intended role from the
              // Employees POST audit entry (recruiter, finance_admin, …).
              role: await resolveIntendedRole(db, emp.id, (emp as { isManagement?: boolean }).isManagement === true, null, String(decoded.userId || ''), rulesTenantId),
              tenantId: userTenantId,
              status: 'active',
            },
          });
          tenantWritten = true;
          targetUserId = newUser.id;
          // BUG_550 - RBAC assignment for the intended role (so the Tenant
          // Management -> RBAC matrices apply to this account). Best-effort.
          await assignIntendedRbacRole(db, emp.id, newUser.id, String(decoded.userId || ''), rulesTenantId);
          // Link employee to user AND mark credentials as 'invited'
          await db.employee.update({
            where: { id: emp.id },
            data: {
              userId: newUser.id,
              credentialsStatus: 'invited',
              credentialsInvitedAt: new Date(),
              // @ts-expect-error — credentialsInvitedBy column exists in DB
              credentialsInvitedBy: decoded.userId,
            },
          }).catch(async () => {
            // Fallback: use raw SQL in case the Prisma client doesn't know about
            // the new columns yet (tenant DBs that haven't been regenerated)
            await db.$executeRawUnsafe(
              `UPDATE "Employee" SET "userId" = $1, "credentialsStatus" = 'invited', "credentialsInvitedAt" = NOW(), "credentialsInvitedBy" = $2, "updatedAt" = NOW() WHERE "id" = $3`,
              newUser.id,
              decoded.userId,
              emp.id,
            ).catch(() => null);
          });
        }

        // ─── BUG_534: a password write must have ACTUALLY happened ───
        if (!tenantWritten && !platformWritten) {
          results.push({
            employeeId: empCode,
            name: empName,
            email: emp.email || '',
            username: usernameFor(empCode, loginEmail),
            password: '',
            action: action || 'failed',
            success: false,
            error: 'Could not update the login account password (account row not found in any database)',
          });
          continue;
        }

        // ─── Directory "view password": mirror the plaintext onto the account ───
        // Covers BOTH the password_reset path (existing account) and the
        // account_created path (new User row) — targetUserId is final here.
        await storeDisplayPassword(db, platformDb, targetUserId, pwd, loginEmail);

        // ─── Mark credentials as 'invited' on the Employee record ───
        // This is the source-of-truth for the credentials page.
        // Without this, the employee would still show as "No Account"
        // even after the admin explicitly created/reset their password.
        await db.$executeRawUnsafe(
          `UPDATE "Employee" SET "credentialsStatus" = 'invited', "credentialsInvitedAt" = NOW(), "credentialsInvitedBy" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
          decoded.userId,
          emp.id,
        ).catch(() => null);

        // ─── "Ask for a new password at first login" toggle ───
        // The login response carries mustChangePassword and the client forces
        // the change-password screen before the app is usable (BUG_352 flow).
        // Raw SQL because some tenant DB Prisma clients predate the column.
        try {
          if (targetUserId) {
            await db.$executeRawUnsafe(
              `UPDATE "User" SET "mustChangePassword" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
              forceChange,
              targetUserId,
            );
          }
        } catch { /* column may not exist yet — non-fatal */ }

        // ─── BUG_535: send the credentials email (invitation template) ───
        let emailSent = false;
        let emailError: string | undefined;
        let emailErrorCode: EmailFailureCode | undefined;
        let emailRawError: string | undefined;
        if (notifyEmail) {
          if (!emailTarget) {
            emailError = toUserFacingEmailError('No email address on the employee record').message;
            emailErrorCode = 'no_recipient';
          } else {
            const delivery = await sendCredentialsEmail({
              db,
              platformDb,
              request,
              employeeId: emp.id,
              employeeCode: empCode,
              firstName: emp.firstName || '',
              lastName: emp.lastName || '',
              username: usernameFor(empCode, loginEmail),
              password: pwd,
              emailTarget,
              tenantIdHint: rulesTenantId,
              sentById: String(decoded.userId || ''),
              expiryDays: inviteExpiryDays,
            });
            emailSent = delivery.sent;
            emailError = delivery.error;
            emailErrorCode = delivery.errorCode;
            emailRawError = delivery.rawError;
          }
          // Credential-delivery audit row — records the REAL delivery outcome
          // (and the failure reason); the plaintext password is never logged.
          if (!emailSent) console.warn(`[Credentials POST] credentials email not delivered for ${empCode || emp.id}: ${emailRawError || emailError || 'unknown reason'}`);
          await db.auditLog.create({
            data: {
              userId: String(decoded.userId || ''),
              action: emailSent ? 'CREDENTIAL_EMAIL_SENT' : 'CREDENTIAL_EMAIL_FAILED',
              module: 'employees',
              details: emailSent
                ? `Credentials email delivered to ${emailTarget} for ${empName} (${empCode || 'no code'})`
                : `Credentials email FAILED for ${empName} (${empCode || 'no code'})${emailError ? `: ${emailError}` : ''}`,
              targetEmployeeId: emp.id,
              fieldName: 'credentialsEmail',
              ...(emailError ? { reason: emailRawError || emailError } : {}),
            },
          }).catch(() => null);
        }

        // ─── BUG_535 — persist an in-app notification for the employee ───
        // "Save & notify" must leave a durable record, not only fire an email:
        // a Notification row lands in the employee's bell (title/message state
        // whether the email was actually delivered). Best-effort.
        try {
          let notifTenantId = rulesTenantId || '';
          if (!notifTenantId) {
            const tRow = await db.tenant.findFirst({ select: { id: true } }).catch(() => null);
            notifTenantId = tRow?.id || '';
          }
          if (targetUserId && notifTenantId) {
            await db.notification.create({
              data: {
                tenantId: notifTenantId,
                userId: targetUserId,
                title: 'Your login credentials were updated',
                message: notifyEmail
                  ? (emailSent
                    ? `Your HRMS login password was set by HR and emailed to ${emailTarget}. Username: ${usernameFor(empCode, loginEmail)}.`
                    : `Your HRMS login password was set by HR. Username: ${usernameFor(empCode, loginEmail)}. The credentials email could not be delivered — please contact HR.`)
                  : `Your HRMS login password was set by HR. Username: ${usernameFor(empCode, loginEmail)}.`,
                type: emailSent || !notifyEmail ? 'success' : 'warning',
                category: 'system',
                link: '/login',
                isRead: false,
                isEmailSent: notifyEmail ? emailSent : false,
              },
            }).catch(() => null);
          }
        } catch { /* notification is best-effort */ }

        // ─── BUG_534: audit the password assignment ───
        // 'Password assigned for <employeeName> (<code>) by <admin>' — the
        // plaintext password is NEVER written to the audit log.
        await db.auditLog.create({
          data: {
            userId: String(decoded.userId || ''),
            action: 'EMPLOYEE_PASSWORD_ASSIGNED',
            module: 'employees',
            details: `Password assigned for ${empName} (${empCode || 'no code'}) by ${adminLabel}`,
            targetEmployeeId: emp.id,
          },
        }).catch(() => null);

        results.push({
          employeeId: empCode,
          name: empName,
          email: emp.email || '',
          username: usernameFor(empCode, loginEmail),
          password: pwd,
          action,
          success: true,
          emailSent,
          ...(emailError ? { emailError } : {}),
          ...(emailErrorCode ? { emailErrorCode } : {}),
        });
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : 'Unknown error';
        // Handle unique email constraint - user might already exist with different employee
        if (errorMsg.includes('Unique constraint') || errorMsg.includes('unique')) {
          // Try to find existing user by email and link
          try {
            const existingUser = await db.user.findUnique({ where: { email: loginEmail } });
            if (existingUser) {
              const pwd = password || (loginSecurity ? generatePolicyPassword(loginSecurity) : generateRandomPassword());
              const hashedPwd = await hashPasswordFast(pwd);
              await db.user.update({
                where: { id: existingUser.id },
                data: { password: hashedPwd, status: 'active' },
              });
              // Also sync password to platform DB
              await platformDb.user.update({
                where: { id: existingUser.id },
                data: { password: hashedPwd, status: 'active' },
              }).catch(() => null);
              // Also try by email in case ID differs in platform DB
              const platformUserByEmail = await platformDb.user.findUnique({
                where: { email: loginEmail },
                select: { id: true },
              }).catch(() => null);
              if (platformUserByEmail && platformUserByEmail.id !== existingUser.id) {
                await platformDb.user.update({
                  where: { id: platformUserByEmail.id },
                  data: { password: hashedPwd, status: 'active' },
                }).catch(() => null);
              }
              await db.employee.update({
                where: { id: emp.id },
                data: { userId: existingUser.id },
              });
              // Directory "view password": mirror the plaintext onto the linked
              // account (tenant + platform) so the Directory shows the working password.
              await storeDisplayPassword(db, platformDb, existingUser.id, pwd, loginEmail);
              // Mark credentials as 'invited' (source-of-truth for credentials page)
              await db.$executeRawUnsafe(
                `UPDATE "Employee" SET "credentialsStatus" = 'invited', "credentialsInvitedAt" = NOW(), "credentialsInvitedBy" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
                decoded.userId,
                emp.id,
              ).catch(() => null);

              // BUG_534 — audit the assignment on the linked-account path too
              await db.auditLog.create({
                data: {
                  userId: String(decoded.userId || ''),
                  action: 'EMPLOYEE_PASSWORD_ASSIGNED',
                  module: 'employees',
                  details: `Password assigned for ${empName} (${empCode || 'no code'}) by ${adminLabel}`,
                  targetEmployeeId: emp.id,
                },
              }).catch(() => null);

              let emailSent = false;
              let emailError: string | undefined;
              let emailErrorCode: EmailFailureCode | undefined;
              let emailRawError: string | undefined;
              if (notifyEmail) {
                if (!emailTarget) {
                  emailError = toUserFacingEmailError('No email address on the employee record').message;
                  emailErrorCode = 'no_recipient';
                } else {
                  const delivery = await sendCredentialsEmail({
                    db,
                    platformDb,
                    request,
                    employeeId: emp.id,
                    employeeCode: empCode,
                    firstName: emp.firstName || '',
                    lastName: emp.lastName || '',
                    username: usernameFor(empCode, loginEmail),
                    password: pwd,
                    emailTarget,
                    tenantIdHint: rulesTenantId,
                    sentById: String(decoded.userId || ''),
                    expiryDays: inviteExpiryDays,
                  });
                  emailSent = delivery.sent;
                  emailError = delivery.error;
                  emailErrorCode = delivery.errorCode;
                  emailRawError = delivery.rawError;
                }
                if (!emailSent) console.warn(`[Credentials POST] credentials email not delivered for ${empCode || emp.id}: ${emailRawError || emailError || 'unknown reason'}`);
                await db.auditLog.create({
                  data: {
                    userId: String(decoded.userId || ''),
                    action: emailSent ? 'CREDENTIAL_EMAIL_SENT' : 'CREDENTIAL_EMAIL_FAILED',
                    module: 'employees',
                    details: emailSent
                      ? `Credentials email delivered to ${emailTarget} for ${empName} (${empCode || 'no code'})`
                      : `Credentials email FAILED for ${empName} (${empCode || 'no code'})${emailError ? `: ${emailError}` : ''}`,
                    targetEmployeeId: emp.id,
                    fieldName: 'credentialsEmail',
                    ...(emailError ? { reason: emailRawError || emailError } : {}),
                  },
                }).catch(() => null);
              }

              // BUG_535 — in-app notification on the linked-account path too
              try {
                let notifTenantId = rulesTenantId || '';
                if (!notifTenantId) {
                  const tRow = await db.tenant.findFirst({ select: { id: true } }).catch(() => null);
                  notifTenantId = tRow?.id || '';
                }
                if (notifTenantId) {
                  await db.notification.create({
                    data: {
                      tenantId: notifTenantId,
                      userId: existingUser.id,
                      title: 'Your login credentials were updated',
                      message: notifyEmail
                        ? (emailSent
                          ? `Your HRMS login password was set by HR and emailed to ${emailTarget}. Username: ${usernameFor(empCode, loginEmail)}.`
                          : `Your HRMS login password was set by HR. Username: ${usernameFor(empCode, loginEmail)}. The credentials email could not be delivered — please contact HR.`)
                        : `Your HRMS login password was set by HR. Username: ${usernameFor(empCode, loginEmail)}.`,
                      type: emailSent || !notifyEmail ? 'success' : 'warning',
                      category: 'system',
                      link: '/login',
                      isRead: false,
                      isEmailSent: notifyEmail ? emailSent : false,
                    },
                  }).catch(() => null);
                }
              } catch { /* notification is best-effort */ }

              results.push({
                employeeId: empCode,
                name: empName,
                email: emp.email || '',
                username: usernameFor(empCode, loginEmail),
                password: pwd,
                action: 'linked_and_reset',
                success: true,
                emailSent,
                ...(emailError ? { emailError } : {}),
                ...(emailErrorCode ? { emailErrorCode } : {}),
              });
            } else {
              results.push({
                employeeId: empCode,
                name: empName,
                email: emp.email || '',
                username: usernameFor(empCode, loginEmail),
                password: '',
                action: 'failed',
                success: false,
                error: errorMsg,
              });
            }
          } catch (linkErr) {
            results.push({
              employeeId: empCode,
              name: empName,
              email: emp.email || '',
              username: usernameFor(empCode, loginEmail),
              password: '',
              action: 'failed',
              success: false,
              error: linkErr instanceof Error ? linkErr.message : 'Link failed',
            });
          }
        } else {
          results.push({
            employeeId: empCode,
            name: empName,
            email: emp.email || '',
            username: usernameFor(empCode, loginEmail),
            password: '',
            action: 'failed',
            success: false,
            error: errorMsg,
          });
        }
      }
    }

    const successCount = results.filter(r => r.success).length;
    const failCount = results.filter(r => !r.success).length;
    // BUG_535 — real email delivery counts so the UI can report honestly
    const emailOkCount = results.filter(r => r.emailSent === true).length;
    const emailFailCount = results.filter(r => r.emailSent === false).length;

    return NextResponse.json({
      message: hasMore
        ? `Processed ${results.length} of ${totalCount} employees: ${successCount} succeeded, ${failCount} failed. ${totalCount - MAX_BATCH_SIZE} remaining — call again to process the next batch.`
        : notifyEmail
          ? `Processed ${results.length} employees: ${successCount} succeeded, ${failCount} failed; credentials email delivered for ${emailOkCount}, FAILED for ${emailFailCount}`
          : `Processed ${results.length} employees: ${successCount} succeeded, ${failCount} failed`,
      results,
      summary: {
        total: results.length,
        succeeded: successCount,
        failed: failCount,
        // BUG_504 — the username rule applied to every result (employee code or
        // account email, per Login Credentials "Username Format")
        usernameFormat,
        totalCount,        // total employees matched by the query
        processedCount: results.length,  // how many we actually processed
        remainingCount: hasMore ? totalCount - MAX_BATCH_SIZE : 0,
        partial: hasMore,  // true if there are more employees to process
        // BUG_535 — real email delivery counts (when notifyEmail was requested)
        emailsSent: emailOkCount,
        emailsFailed: emailFailCount,
      },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[Credentials POST] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/** PUT — Update a single employee's login email or password */
export async function PUT(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const tenantIdParam = searchParams.get('tenantId');
    const companyIdParam = searchParams.get('companyId');

    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // ─── Resolve the correct tenant DB (same as GET/POST) ───
    // This is the FIX: previously the PUT handler used only getDb(request),
    // which does NOT honor ?tenantId= and ?companyId= query params for
    // super_admin. This caused password resets to update the wrong DB
    // (platform DB instead of the tenant DB where the user actually lives).
    let db = await getDb(request);
    const jwtRole = (decoded.role as string) || 'employee';
    if (!canAccessEmployeeSettings(jwtRole)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    }
    const platformDb = getPlatformDb();

    if (jwtRole === 'super_admin') {
      if (tenantIdParam) {
        const tenant = await platformDb.tenant.findUnique({
          where: { id: tenantIdParam },
          select: { slug: true },
        });
        if (tenant?.slug) db = await getDbForTenant(tenant.slug);
      } else if (companyIdParam) {
        let company = await db.company.findUnique({ where: { id: companyIdParam }, select: { companyGroupId: true } }).catch(() => null);
        if (!company) company = await platformDb.company.findUnique({ where: { id: companyIdParam }, select: { companyGroupId: true } }).catch(() => null);
        if (company?.companyGroupId) {
          let group = await db.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (!group) group = await platformDb.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (group?.tenantId) {
            const tenant = await platformDb.tenant.findUnique({ where: { id: group.tenantId }, select: { slug: true } });
            if (tenant?.slug) db = await getDbForTenant(tenant.slug);
          }
        }
      }
    }

    // Also honor x-tenant-slug header (set by middleware on demo link)
    const tenantSlugHeader = request.headers.get('x-tenant-slug') || '';
    if (tenantSlugHeader && !tenantIdParam && !companyIdParam) {
      const tenant = await platformDb.tenant.findUnique({
        where: { slug: tenantSlugHeader },
        select: { slug: true },
      });
      if (tenant?.slug) db = await getDbForTenant(tenant.slug);
    }

    const body = await request.json();
    const { employeeId, email, password, action } = body;
    // BUG_550 - tenant for the intended-role resolution below
    const rulesTenantId: string | null = ((decoded as any).tenantId as string) || null;

    // ─── Employee Module rules (Login & Security — DB-backed) ───
    // Password resets through PUT follow the same Login & Security policy
    // and the "Settings" → Edit access matrix as the POST flow.
    let loginSecurity: import('@/lib/employee-module-defaults').LoginSecuritySection | undefined;
    try {
      const putRules = await getEmpModuleRules(db as any, (decoded as any).tenantId || null);
      loginSecurity = putRules.loginSecurity;
      const putDeny = empDenyReason(putRules, String(decoded.role ?? ''), 'Settings', 'Edit');
      if (putDeny) return NextResponse.json({ error: putDeny }, { status: 403, headers: corsHeaders() });
      if (action === 'reset_password' && password) {
        const putPolicyErr = checkPasswordPolicy(putRules.loginSecurity, String(password));
        if (putPolicyErr) return NextResponse.json({ error: putPolicyErr }, { status: 400, headers: corsHeaders() });
      }
    } catch (putRulesErr) {
      console.warn('[credentials PUT] rules check failed (non-fatal):', putRulesErr);
    }

    if (!employeeId) {
      return NextResponse.json({ error: 'employeeId is required' }, { status: 400, headers: corsHeaders() });
    }

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, userId: true },
    });

    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });
    }

    if (action === 'update_email' && email) {
      // Update the user's login email in BOTH the tenant DB and platform DB
      // (login flow checks platform DB first, so we must keep them in sync)
      if (employee.userId) {
        await db.user.update({
          where: { id: employee.userId },
          data: { email },
        }).catch(() => null);
        // Also update in platform DB if the user exists there
        await platformDb.user.update({
          where: { id: employee.userId },
          data: { email },
        }).catch(() => null);
        // Also update employee email
        await db.employee.update({
          where: { id: employeeId },
          data: { email },
        });
      }
      return NextResponse.json({ message: 'Email updated successfully' }, { headers: corsHeaders() });
    }

    if (action === 'reset_password') {
      const pwd = password || (loginSecurity ? generatePolicyPassword(loginSecurity) : generateRandomPassword());
      const hashedPwd = await hashPasswordFast(pwd);

      if (employee.userId) {
        // Update password in tenant DB
        await db.user.update({
          where: { id: employee.userId },
          data: { password: hashedPwd, status: 'active' },
        }).catch(() => null);

        // ─── CRITICAL FIX ───
        // Login flow checks platform DB FIRST (Phase 1), then tenant DB (Phase 2).
        // If the user exists in BOTH DBs (which can happen after a re-seed),
        // the login uses the platform DB password. We MUST update the user in
        // BOTH databases to ensure the password reset actually takes effect.
        await platformDb.user.update({
          where: { id: employee.userId },
          data: { password: hashedPwd, status: 'active' },
        }).catch(() => null);

        // Also try to find and update by email in platform DB (in case the
        // user record exists with a different ID in platform DB)
        const platformUserByEmail = await platformDb.user.findUnique({
          where: { email: employee.email },
          select: { id: true },
        }).catch(() => null);
        if (platformUserByEmail && platformUserByEmail.id !== employee.userId) {
          await platformDb.user.update({
            where: { id: platformUserByEmail.id },
            data: { password: hashedPwd, status: 'active' },
          }).catch(() => null);
        }
      } else {
        // Create account if doesn't exist
        let admin = await db.user.findUnique({
          where: { id: decoded.userId as string },
          select: { tenantId: true },
        }).catch(() => null);
        if (!admin) {
          admin = await platformDb.user.findUnique({
            where: { id: decoded.userId as string },
            select: { tenantId: true },
          }).catch(() => null);
        }

        // Resolve the demo tenant ID for the new user
        let userTenantId = admin?.tenantId || '';
        if (!userTenantId && tenantSlugHeader) {
          const t = await platformDb.tenant.findUnique({
            where: { slug: tenantSlugHeader },
            select: { id: true },
          });
          if (t) userTenantId = t.id;
        }

        const newUser = await db.user.create({
          data: {
            // Lowercase the account email — login lowercases its input before
            // the exact-match User lookup (see POST handler BUG_534 note).
            email: (employee.email || '').toLowerCase(),
            password: hashedPwd,
            name: `${employee.firstName} ${employee.lastName}`,
            // Task 129 — Management designees default to the CEO role.
            // 2026-12 — otherwise inherit the intended role from the
            // Employees POST audit entry (recruiter, finance_admin, …).
            role: await resolveIntendedRole(db, employeeId, (employee as { isManagement?: boolean }).isManagement === true, null, String(decoded.userId || ''), rulesTenantId),
            tenantId: userTenantId,
            status: 'active',
          },
        });
        await db.employee.update({
          where: { id: employeeId },
          data: { userId: newUser.id },
        });
        // BUG_550 - RBAC assignment for the intended role (best-effort).
        await assignIntendedRbacRole(db, employeeId, newUser.id, String(decoded.userId || ''), rulesTenantId);
      }

      // ─── BUG_534: audit the password reset ───
      // Same audit trail as the POST assignment flow — the plaintext password
      // is NEVER written to the audit log.
      const putAdminLabel = (decoded as { email?: string }).email || 'admin';
      await db.auditLog.create({
        data: {
          userId: String(decoded.userId || ''),
          action: 'EMPLOYEE_PASSWORD_ASSIGNED',
          module: 'employees',
          details: `Password reset for ${employee.firstName || ''} ${employee.lastName || ''} (${employee.employeeId || 'no code'}) by ${putAdminLabel}`.replace(/\s+\(/, ' ('),
          targetEmployeeId: employee.id,
        },
      }).catch(() => null);

      return NextResponse.json({
        message: 'Password reset successfully',
        password: pwd,
        email: employee.email,
      }, { headers: corsHeaders() });
    }

    if (action === 'toggle_status') {
      if (!employee.userId) {
        return NextResponse.json({ error: 'Employee has no login account' }, { status: 400, headers: corsHeaders() });
      }
      const currentUser = await db.user.findUnique({ where: { id: employee.userId }, select: { status: true } });
      const newStatus = currentUser?.status === 'active' ? 'inactive' : 'active';
      await db.user.update({
        where: { id: employee.userId },
        data: { status: newStatus },
      }).catch(() => null);
      // Also sync to platform DB
      await platformDb.user.update({
        where: { id: employee.userId },
        data: { status: newStatus },
      }).catch(() => null);
      return NextResponse.json({ message: `Account ${newStatus === 'active' ? 'enabled' : 'disabled'}` }, { headers: corsHeaders() });
    }

    if (action === 'delete_account') {
      if (!employee.userId) {
        return NextResponse.json({ error: 'Employee has no login account' }, { status: 400, headers: corsHeaders() });
      }
      // Unlink employee first
      await db.employee.update({
        where: { id: employeeId },
        data: { userId: null },
      });
      // Delete user from tenant DB
      await db.user.delete({
        where: { id: employee.userId },
      }).catch(() => null);
      // Also delete from platform DB if exists
      await platformDb.user.delete({
        where: { id: employee.userId },
      }).catch(() => null);
      return NextResponse.json({ message: 'Login account deleted' }, { headers: corsHeaders() });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400, headers: corsHeaders() });
  } catch (error) {
    console.error('[Credentials PUT] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
