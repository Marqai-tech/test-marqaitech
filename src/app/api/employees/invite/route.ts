import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { hashPasswordFast, getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getDataScope } from '@/lib/roleAccess';
import { getEmpModuleRules, empDenyReason, generatePolicyPassword, checkPasswordPolicy } from '@/lib/employee-module-rules';
import { dispatchEmployeeInvitation, tenantDisplayName } from '@/lib/invitation-sender';
import type { LoginSecuritySection } from '@/lib/employee-module-defaults';

/**
 * POST /api/employees/invite — New Joiners & Invites → "Send Invites"
 * (bug sheet HRMS_BUG_400).
 *
 * Per selected joiner this now:
 *   • sends to the LOGIN email — personalEmail when present (logins are created
 *     on the personal email by Add Employee), official email only as fallback;
 *     the old behaviour mailed the OFFICIAL address the joiner cannot log in with;
 *   • ALWAYS carries real credentials: a fresh policy-compliant temporary
 *     password is generated for a new AND an existing account (mustChangePassword
 *     on first login), so a resend is never a "••••••••" placeholder;
 *   • goes through the full invitation lifecycle — secure expiring token +
 *     onboarding link, EmployeeInvitation row with an HONEST deliveryStatus,
 *     lifecycle → invitation_sent (when the employee is still invitable),
 *     expiry days + sections from Settings → Invite;
 *   • uses the shared invitation template (src/lib/invitation-email.ts).
 *
 * The bulk-selection contract of the New Joiners page is unchanged:
 *   { employeeIds: string[], mode: 'selected' | 'all', generateNewPassword?, password?, customMessage? }
 *   → { message, results[], summary{...}, adminWarning? }
 */
// Vercel serverless function timeout safeguard (see credentials route for details).
export const maxDuration = 60;
const MAX_BATCH_SIZE = 15; // lower than credentials — invite also sends emails

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/** Generate a strong random password (fallback when no policy is configured) */
function generateRandomPassword(length = 12): string {
  const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const digits = '0123456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;
  let pwd = '';
  pwd += upper[Math.floor(Math.random() * upper.length)];
  pwd += lower[Math.floor(Math.random() * lower.length)];
  pwd += digits[Math.floor(Math.random() * digits.length)];
  pwd += special[Math.floor(Math.random() * special.length)];
  for (let i = pwd.length; i < length; i++) {
    pwd += all[Math.floor(Math.random() * all.length)];
  }
  return pwd.split('').sort(() => Math.random() - 0.5).join('');
}

/** POST — Send invite emails to employees with login credentials */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const body = await request.json();
    const { employeeIds, mode, generateNewPassword, customMessage } = body;
    // BUG_400 — a custom password (optional) is honoured when supplied; otherwise
    // a fresh policy-compliant temporary password is generated for EVERY invite,
    // new account or existing one, so the email always carries real credentials.
    const customPassword: string | undefined = typeof body.password === 'string' && body.password ? body.password : undefined;
    void generateNewPassword; // kept for API compatibility — every invite now issues a fresh password
    void customMessage;

    if (!mode || !['selected', 'all'].includes(mode)) {
      return NextResponse.json({ error: 'mode must be selected or all' }, { status: 400, headers: corsHeaders() });
    }
    if (mode === 'selected' && (!employeeIds || employeeIds.length === 0)) {
      return NextResponse.json({ error: 'selected mode requires employeeIds' }, { status: 400, headers: corsHeaders() });
    }

    // Get admin info
    const admin = await db.user.findUnique({
      where: { id: decoded.userId as string },
      select: { id: true, name: true, role: true, tenantId: true, tenant: { select: { id: true, name: true, slug: true, domain: true, logo: true } } },
    });
    if (!admin) return NextResponse.json({ error: 'Admin not found' }, { status: 404, headers: corsHeaders() });

    // ─── Employee Module rules (Invite + Login & Security settings — DB-backed) ───
    // Access matrix: "Employee Profile" → Create; auto passwords follow the
    // Login & Security password policy; custom passwords are validated;
    // expiry days + sections come from Settings → Invite (BUG_400).
    let inviteLoginSecurity: LoginSecuritySection | undefined;
    let inviteExpiryDays = 7;
    let inviteSections: string[] = [];
    let tempValidity: string | null = null;
    try {
      const rules = await getEmpModuleRules(db, admin.tenantId || null);
      inviteLoginSecurity = rules.loginSecurity;
      inviteExpiryDays = Number(rules.invite.expiryDays) || 7;
      inviteSections = Array.isArray(rules.invite.sections) ? rules.invite.sections : [];
      tempValidity = rules.loginCredentials.tempValidity || null;
      const deny = empDenyReason(rules, String(decoded.role ?? ''), 'Employee Profile', 'Create');
      if (deny) return NextResponse.json({ error: deny }, { status: 403, headers: corsHeaders() });
      if (customPassword) {
        const pErr = checkPasswordPolicy(rules.loginSecurity, customPassword);
        if (pErr) return NextResponse.json({ error: pErr }, { status: 400, headers: corsHeaders() });
      }
    } catch (rulesErr) {
      console.warn('[invite POST] rules check failed (non-fatal):', rulesErr);
    }

    // Build where clause — SAME approach as /api/employees (using getDataScope)
    const scope = getDataScope(admin.role);
    const where: Record<string, unknown> = {};

    if (mode === 'selected') {
      where.id = { in: employeeIds };
    }

    // Data scope filtering — same as /api/employees and /api/employees/credentials GET
    if (scope === 'self' && admin.id) {
      where.userId = admin.id;
    } else if (scope === 'team' && admin.id) {
      const ownEmp = await db.employee.findFirst({
        where: { userId: admin.id, status: 'active' },
        select: { departmentId: true },
      });
      if (ownEmp) {
        where.departmentId = ownEmp.departmentId;
      }
    }
    // scope === 'all' → no additional filtering (tenant_admin, admin, super_admin can see all)

    const employees = await db.employee.findMany({
      where,
      select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, personalEmail: true, userId: true, phone: true, lifecycleStatus: true, user: { select: { id: true, role: true } } },
    });

    if (employees.length === 0) {
      return NextResponse.json({ error: 'No employees found' }, { status: 404, headers: corsHeaders() });
    }

    // ─── Batch limit: prevent Vercel function timeout ───
    // Each invite = bcrypt hash (~75ms) + DB updates + SMTP send (~500ms).
    // 15 employees ≈ 8s — under the 10s Hobby timeout.
    const totalCount = employees.length;
    const batch = employees.slice(0, MAX_BATCH_SIZE);
    const hasMore = totalCount > MAX_BATCH_SIZE;

    const tenantName = admin.tenant?.name || await tenantDisplayName(db, admin.tenantId || null).catch(() => '3Boxes HRMS');
    // Links must live on THIS app (token route + login route); the tenant domain
    // is not used for them (dispatchEmployeeInvitation builds both from origin).
    const origin = new URL(request.url).origin;

    const results: Array<{
      employeeId: string;
      name: string;
      email: string;
      password: string;
      success: boolean;
      emailSent: boolean;
      error?: string;
      /** If true, the email was sent using the Resend sandbox sender (onboarding@resend.dev)
       *  because the admin's configured FROM domain was not verified. The email was likely
       *  ONLY delivered to the Resend account holder — not to the intended employee. */
      usedFallbackFrom?: boolean;
      /** Human-readable warning explaining the sandbox limitation, for display in the UI. */
      emailWarning?: string;
      /** Onboarding portal link (token) created for this invite */
      onboardingLink?: string;
      /** Lifecycle moved to invitation_sent */
      lifecycleMoved?: boolean;
    }> = [];

    for (const emp of batch) {
      // BUG_400 — the LOGIN email (personal email first; official as fallback) is
      // both the account name and the recipient. The joiners page lists the
      // same address, so what HR sees is where the invite goes.
      const loginEmail = String(emp.personalEmail || '').trim() || String(emp.email || '').trim();
      if (!loginEmail) {
        results.push({ employeeId: emp.employeeId, name: `${emp.firstName} ${emp.lastName}`, email: '', password: '', success: false, emailSent: false, error: 'No email address on the employee record' });
        continue;
      }
      try {
        // Resolve the login account by the LOGIN email (linked user first)
        let userAccount = emp.userId ? await db.user.findUnique({ where: { id: emp.userId } }) : null;
        if (!userAccount) userAccount = await db.user.findUnique({ where: { email: loginEmail } }).catch(() => null);
        if (userAccount && String(userAccount.email || '').toLowerCase() !== loginEmail.toLowerCase()) {
          // linked account uses another address — never re-point it, look up by login email
          const byEmail = await db.user.findUnique({ where: { email: loginEmail } }).catch(() => null);
          if (byEmail) userAccount = byEmail;
        }

        // Fresh temporary password for EVERY invite (new and existing accounts)
        const pwd = customPassword || (inviteLoginSecurity ? generatePolicyPassword(inviteLoginSecurity) : generateRandomPassword());
        const hashedPwd = await hashPasswordFast(pwd);

        if (userAccount) {
          // Reset password + reactivate; mustChangePassword gates the first
          // login (BUG_352) — the temp password never sticks.
          await db.user.update({
            where: { id: userAccount.id },
            data: { password: hashedPwd, status: 'active', mustChangePassword: true },
          });
          await db.employee.update({ where: { id: emp.id }, data: { userId: userAccount.id } }).catch(() => null);
        } else {
          const newUser = await db.user.create({
            data: {
              email: loginEmail,
              password: hashedPwd,
              name: `${emp.firstName} ${emp.lastName}`,
              role: emp.user?.role || 'employee',
              tenantId: admin.tenantId,
              status: 'active',
              profileCompleted: false,
              mustChangePassword: true,
            },
          });
          await db.employee.update({ where: { id: emp.id }, data: { userId: newUser.id } }).catch(() => null);
          userAccount = newUser;
        }

        // Full invitation lifecycle: token + onboarding link + shared template
        // email + honest deliveryStatus + invitation_sent transition.
        const sent = await dispatchEmployeeInvitation({
          db,
          tenantId: admin.tenantId || null,
          employeeDbId: emp.id,
          employeeId: emp.employeeId,
          firstName: emp.firstName,
          lastName: emp.lastName,
          username: loginEmail,
          loginEmail,
          tempPassword: pwd,
          origin,
          expiryDays: inviteExpiryDays,
          tempValidity,
          sections: inviteSections,
          sentById: admin.id,
          sentByName: admin.name,
          reason: 'Invitation sent from New Joiners & Invites',
        });

        const emailSent = !!sent?.emailSent;
        const emailError = sent?.emailError || (sent ? undefined : 'Invitation could not be created');
        const usedFallbackFrom = !!sent?.usedFallbackFrom;

        console.log(
          `[INVITE] Invite ${emailSent ? 'sent' : 'failed'} for ${loginEmail} (tenant: ${tenantName})` +
          `${usedFallbackFrom ? ' [SANDBOX SENDER — not delivered to the joiner]' : ''}`,
        );

        const resultEntry: (typeof results)[number] = {
          employeeId: emp.employeeId,
          name: `${emp.firstName} ${emp.lastName}`,
          email: loginEmail,
          password: pwd,
          success: true,
          emailSent,
          error: emailError,
          ...(sent?.onboardingLink ? { onboardingLink: sent.onboardingLink } : {}),
          ...(sent ? { lifecycleMoved: sent.lifecycleMoved } : {}),
        };

        // If the provider fell back to the Resend sandbox, flag it so the UI
        // can warn the admin that the joiner did NOT receive the email.
        if (usedFallbackFrom) {
          resultEntry.usedFallbackFrom = true;
          resultEntry.emailWarning =
            (sent?.emailError || 'The email was sent via the Resend sandbox sender and was likely only delivered to the Resend account holder — not to this employee. ') +
            'Verify the sending domain (Resend → Domains) and set RESEND_FROM_EMAIL to a verified address, or configure the tenant SMTP at /settings → SMTP Email.';
        }

        results.push(resultEntry);
      } catch (err) {
        results.push({
          employeeId: emp.employeeId,
          name: `${emp.firstName} ${emp.lastName}`,
          email: loginEmail,
          password: '',
          success: false,
          emailSent: false,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    }

    const successCount = results.filter(r => r.success).length;
    const emailSentCount = results.filter(r => r.emailSent).length;
    const fallbackCount = results.filter(r => r.usedFallbackFrom).length;

    // Build a response that includes an admin-level warning if any emails used the sandbox fallback
    const response: Record<string, unknown> = {
      message: hasMore
        ? `Invites processed: ${successCount}/${results.length} of ${totalCount} successful, ${emailSentCount} emails sent. ${totalCount - MAX_BATCH_SIZE} remaining — call again to process the next batch.`
        : `Invites processed: ${successCount}/${results.length} successful, ${emailSentCount} emails sent`,
      results,
      summary: {
        total: results.length,
        succeeded: successCount,
        emailsSent: emailSentCount,
        failed: results.length - successCount,
        /** Number of emails that went through the sandbox fallback — these were
         *  likely NOT delivered to the intended employees. */
        fallbackSent: fallbackCount,
        totalCount,
        processedCount: results.length,
        remainingCount: hasMore ? totalCount - MAX_BATCH_SIZE : 0,
        partial: hasMore,
      },
    };

    // If ANY email used the sandbox fallback, add a top-level admin warning
    // so the UI can display a prominent notice to the administrator.
    if (fallbackCount > 0) {
      response.adminWarning =
        `${fallbackCount} invite email(s) were accepted only by the Resend sandbox sender — the joiners did NOT receive them. ` +
        `Verify the sending domain at https://resend.com/domains and set RESEND_FROM_EMAIL to a verified address ` +
        `(or configure the tenant SMTP at /settings → SMTP Email, then use "Test Connection" to confirm delivery).`;
    }

    return NextResponse.json(response, { headers: corsHeaders() });
  } catch (error) {
    console.error('[Invite POST] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
