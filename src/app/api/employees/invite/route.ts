import { NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { hashPasswordFast, getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { getDataScope } from '@/lib/roleAccess';
import { getEmpModuleRules, empDenyReason, generatePolicyPassword, checkPasswordPolicy } from '@/lib/employee-module-rules';
import { dispatchEmployeeInvitation, tenantDisplayName } from '@/lib/invitation-sender';
import type { LoginSecuritySection, LoginCredentialsSection } from '@/lib/employee-module-defaults';
// BUG_500/501 — per-employee "Send credentials to" + "Profile Completion Due"
// saved by Add Employee drive the recipient and the complete-by line here.
import { loadEmployeeCreationPrefs, profileCompletionDueDate } from '@/lib/employee-creation-prefs';
// Directory "view password" — keep the plaintext mirror in sync with the hash
import { ensureDisplayPasswordColumn, storeDisplayPassword } from '@/lib/display-password';

/**
 * POST /api/employees/invite — New Joiners & Invites → "Send Invites"
 * (bug sheet HRMS_BUG_400; BUG_504/501/505 — Employee Settings integration).
 *
 * Per selected joiner this now:
 *   • sends to the LOGIN email — personalEmail when present (logins are created
 *     on the personal email by Add Employee), official email only as fallback;
 *     the old behaviour mailed the OFFICIAL address the joiner cannot log in with;
 *   • carries real credentials: a fresh policy-compliant temporary password is
 *     generated for a new AND an existing account (mustChangePassword on first
 *     login) — EXCEPT when Login Credentials autoCreate=false, when the email
 *     goes out link-only and no User account is created or updated;
 *   • the Username row follows the Login Credentials "Username Format":
 *     'Employee Code' → the joiner's employee code (the login route accepts the
 *     Employee ID as a username); otherwise the login email. User accounts
 *     always keep a REAL email — a code is never written into User.email;
 *   • "HR sets manually" initial password → a request without body.password is
 *     rejected with a clear 400 instead of silently auto-generating;
 *   • "Send Credentials" = a manual / don't-send-automatically variant → a
 *     request without an explicit send flag (send/sendNow/forceSend: true)
 *     emails NOBODY and flags each result sendTimingSkipped + settingsNotice;
 *     an explicit HR action is always honoured;
 *   • copyToManager → after a real delivery the reporting manager gets a short
 *     FYI (no password); best-effort, never fails the request;
 *   • goes through the full invitation lifecycle — secure expiring token +
 *     onboarding link, EmployeeInvitation row with an HONEST deliveryStatus,
 *     lifecycle → invitation_sent (when the employee is still invitable),
 *     expiry days + sections from Settings → Invite;
 *   • uses the shared invitation template (src/lib/invitation-email.ts).
 *
 * The bulk-selection contract of the New Joiners page is unchanged:
 *   { employeeIds: string[], mode: 'selected' | 'all', generateNewPassword?, password?, customMessage?, send? }
 *   → { message, results[], summary{...}, adminWarning?, settingsNotice?, autoCreateNotice? }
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

/** Minimal HTML escaping for the manager copy email body (BUG_505). */
function escHtml(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
  // Directory "view password": make sure the plaintext mirror column exists
  // before this route writes it (idempotent, non-fatal). No platform mirror is
  // used here — the invite flow only creates/updates the tenant-DB User row.
  await ensureDisplayPasswordColumn(db);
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
    // BUG_505 — the Login Credentials section now drives the runtime behaviour:
    // initial-password mode, send timing, copy-to-manager, auto-create.
    let inviteLoginCred: LoginCredentialsSection | undefined;
    let inviteExpiryDays = 7;
    let inviteSections: string[] = [];
    let tempValidity: string | null = null;
    try {
      const rules = await getEmpModuleRules(db, admin.tenantId || null);
      inviteLoginSecurity = rules.loginSecurity;
      inviteLoginCred = rules.loginCredentials;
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

    // BUG_505 — "HR sets manually" initial password: never silently auto-generate
    // a throwaway one. The invite always carries real credentials, so when the
    // Login Credentials setting says HR provides the password, the request MUST
    // include one.
    if (inviteLoginCred?.initialPassword === 'HR sets manually' && !customPassword) {
      return NextResponse.json(
        { error: 'Initial password must be provided by HR (Login Credentials setting)' },
        { status: 400, headers: corsHeaders() },
      );
    }

    // BUG_505 — "Send Credentials" timing. When the tenant configured a manual /
    // don't-send-automatically variant, a request WITHOUT an explicit send flag
    // does not email anyone (the joiner stays "not invited") and the response
    // carries a clear per-result flag. An explicit HR action (send: true /
    // sendNow: true / forceSend: true in the body) is ALWAYS honoured — the
    // setting never blocks a deliberate send.
    const explicitSend = body.send === true || body.sendNow === true || body.forceSend === true;
    const sendWhenLC = String(inviteLoginCred?.sendWhen || '').toLowerCase();
    const sendTimingManual = sendWhenLC.includes('manual')
      || sendWhenLC.includes("don't send")
      || sendWhenLC.includes('do not send');
    const sendGatedBySettings = sendTimingManual && !explicitSend;

    // BUG_505 — autoCreate=false: the invitation + email still go out (link-only,
    // no fresh credentials), but NO User account is created or updated here.
    const autoCreateAccounts = inviteLoginCred ? inviteLoginCred.autoCreate !== false : true;

    // BUG_504 — username format: 'Employee Code' shows the employee's code as the
    // username (the login route accepts the Employee ID as a username); otherwise
    // the login email is the username. User accounts ALWAYS keep a real email —
    // a non-email code is never written into User.email.
    const usernameFormat = String(inviteLoginCred?.usernameFormat || 'Employee Code');
    const usernameFor = (empCode: string, loginEmailAddr: string): string =>
      usernameFormat === 'Employee Code' && empCode ? empCode : loginEmailAddr;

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
      select: {
        id: true, employeeId: true, firstName: true, lastName: true, email: true, personalEmail: true, userId: true, phone: true, lifecycleStatus: true, dateOfJoining: true,
        user: { select: { id: true, role: true } },
        // BUG_505 — reporting manager for the copy-to-manager FYI email
        reportingManager: { select: { email: true, personalEmail: true, firstName: true, lastName: true, employeeId: true } },
      },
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
      /** BUG_504 — username shown in the email (employee code or login email) */
      username?: string;
      /** Classified delivery reason + short note for the UI (see invitation-delivery.ts) */
      deliveryCode?: string;
      deliveryNote?: string;
      /** BUG_505 — invite NOT emailed: Login Credentials "Send Credentials" is a manual variant */
      sendTimingSkipped?: boolean;
      /** BUG_505 — reporting-manager FYI copy delivered */
      managerCopied?: boolean;
      /** BUG_505 — no User account created/updated (Login Credentials autoCreate=false) */
      autoCreateSkipped?: boolean;
    }> = [];

    for (const emp of batch) {
      // BUG_400 — the LOGIN email is both the account name and the recipient.
      // BUG_500 — it follows the per-employee "Send credentials to" choice saved
      // by Add Employee: 'company' → the official (company) address first, else
      // the personal address first; official as fallback. The joiners page
      // lists the same address, so what HR sees is where the invite goes.
      let loginChoice: 'personal' | 'company' = 'personal';
      let profileCompletionDue: string | null = null;
      try {
        const prefs = await loadEmployeeCreationPrefs(db as unknown as Parameters<typeof loadEmployeeCreationPrefs>[0], emp.id);
        const choice = (prefs as { loginEmailChoice?: string | null } | null | undefined)?.loginEmailChoice;
        loginChoice = choice === 'company' ? 'company' : 'personal';
        profileCompletionDue = (prefs as { profileCompletionDue?: string | null } | null | undefined)?.profileCompletionDue || null;
      } catch { /* prefs optional */ }
      const officialAddr = String(emp.email || '').trim();
      const personalAddr = String(emp.personalEmail || '').trim();
      const loginEmail = (loginChoice === 'company' ? (officialAddr || personalAddr) : (personalAddr || officialAddr)).toLowerCase();
      if (!loginEmail) {
        results.push({ employeeId: emp.employeeId, name: `${emp.firstName} ${emp.lastName}`, email: '', password: '', success: false, emailSent: false, error: 'No email address on the employee record' });
        continue;
      }

      // BUG_504 — the Username row of the email follows the configured format.
      const username = usernameFor(emp.employeeId, loginEmail);

      // BUG_505 — send-timing gate: without an explicit send flag, a manual /
      // don't-send-automatically "Send Credentials" setting skips the email.
      if (sendGatedBySettings) {
        results.push({
          employeeId: emp.employeeId,
          name: `${emp.firstName} ${emp.lastName}`,
          email: loginEmail,
          username,
          password: '',
          success: false,
          emailSent: false,
          sendTimingSkipped: true,
          error: `Invitation not sent — Employee Settings send timing ('${String(inviteLoginCred?.sendWhen || 'Manually by HR')}'). Repeat with an explicit send request (send: true) to deliver now.`,
        });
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

        // Fresh temporary password for EVERY invite (new and existing accounts) —
        // BUG_505: skipped entirely when Login Credentials autoCreate=false (the
        // email goes out link-only; no User account is created or updated).
        // BUG_505 — "Ask for a new password at first login" (forceChange) from
        // the Login Credentials setting (the temporary password never sticks
        // unless the tenant explicitly turned the prompt off).
        const forceChange = inviteLoginCred ? inviteLoginCred.forceChange !== false : true;
        let pwd: string | undefined;
        if (autoCreateAccounts) {
          pwd = customPassword || (inviteLoginSecurity ? generatePolicyPassword(inviteLoginSecurity) : generateRandomPassword());
          const hashedPwd = await hashPasswordFast(pwd);

          if (userAccount) {
            // Reset password + reactivate; mustChangePassword gates the first
            // login (BUG_352) — the temp password never sticks.
            await db.user.update({
              where: { id: userAccount.id },
              data: { password: hashedPwd, status: 'active', mustChangePassword: forceChange },
            });
            // Directory "view password": mirror the temp password onto the account.
            // Platform DB too — the login ladder checks the platform row FIRST,
            // so a mirror only in the tenant DB would leave the Directory
            // showing "Not set" while the platform login actually works.
            await storeDisplayPassword(db, getPlatformDb(), userAccount.id, pwd, loginEmail);
            await db.employee.update({ where: { id: emp.id }, data: { userId: userAccount.id } }).catch(() => null);
          } else {
            // BUG_550 — a NEW account inherits the Employee Role chosen on Add
            // Employee (Company > Masters > Roles name → RBAC key through
            // resolveEmployeeRole); 'employee' when none was recorded.
            let intendedKey = 'employee';
            let intendedRoleName = '';
            try {
              const { loadEmployeeCreationPrefs, resolveEmployeeRole } = await import('@/lib/employee-creation-prefs');
              const prefs = await loadEmployeeCreationPrefs(db as unknown as Parameters<typeof loadEmployeeCreationPrefs>[0], emp.id);
              intendedRoleName = String((prefs as { roleName?: string | null } | null)?.roleName || '').trim();
              if (intendedRoleName) {
                intendedKey = (await resolveEmployeeRole(db as unknown as Parameters<typeof resolveEmployeeRole>[0], intendedRoleName, admin.tenantId || null)).key;
              }
            } catch { /* prefs optional */ }
            const newUser = await db.user.create({
              data: {
                email: loginEmail,
                password: hashedPwd,
                name: `${emp.firstName} ${emp.lastName}`,
                role: emp.user?.role || intendedKey,
                tenantId: admin.tenantId,
                status: 'active',
                profileCompleted: false,
                mustChangePassword: forceChange,
              },
            });
            await db.employee.update({ where: { id: emp.id }, data: { userId: newUser.id } }).catch(() => null);
            userAccount = newUser;
            // Directory "view password": mirror the temp password onto the new account
            // (tenant + platform — see the note above).
            await storeDisplayPassword(db, getPlatformDb(), newUser.id, pwd, loginEmail);
            // BUG_550 — RBAC assignment for the exact resolved role (best-effort).
            if (intendedRoleName) {
              try {
                const { resolveEmployeeRole } = await import('@/lib/employee-creation-prefs');
                await resolveEmployeeRole(
                  db as unknown as Parameters<typeof resolveEmployeeRole>[0],
                  intendedRoleName,
                  admin.tenantId || null,
                  { assignUserId: newUser.id, assignedBy: admin.id },
                );
              } catch { /* assignment is best-effort */ }
            }
          }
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
          username, // BUG_504 — employee code or login email per Username Format
          loginEmail,
          tempPassword: pwd || undefined, // autoCreate=false → link-only email
          origin,
          expiryDays: inviteExpiryDays,
          tempValidity,
          sections: inviteSections,
          // BUG_501 — the "Complete your profile by" date from Add Employee's
          // Profile Completion Due repeats on the invite, exactly like the
          // preview and the immediate send.
          completeBy: profileCompletionDue && emp.dateOfJoining
            ? (profileCompletionDueDate(profileCompletionDue, emp.dateOfJoining)?.label || null)
            : null,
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
          username,
          password: pwd || '',
          success: true,
          emailSent,
          error: emailError,
          ...(autoCreateAccounts ? {} : { autoCreateSkipped: true }),
          ...(sent?.onboardingLink ? { onboardingLink: sent.onboardingLink } : {}),
          ...(sent?.deliveryCode ? { deliveryCode: sent.deliveryCode } : {}),
          ...(sent?.deliveryNote ? { deliveryNote: sent.deliveryNote } : {}),
          ...(sent ? { lifecycleMoved: sent.lifecycleMoved } : {}),
        };

        // BUG_505 — copy-to-manager: after a REAL delivery, the reporting
        // manager (when one is set and has an email) receives a short FYI —
        // subject 'Invitation sent to <employee name>'. The password is
        // deliberately NOT included. Best-effort: never fails the request.
        if (emailSent && inviteLoginCred?.copyToManager === true) {
          const mgr = emp.reportingManager || null;
          const mgrEmail = String(mgr?.email || '').trim() || String(mgr?.personalEmail || '').trim();
          if (mgrEmail) {
            try {
              const { sendEmail } = await import('@/lib/email');
              const empName = `${emp.firstName} ${emp.lastName}`.trim();
              const mgrName = [mgr?.firstName, mgr?.lastName].filter(Boolean).join(' ') || 'there';
              const copyHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:0;background:#f8fafc;font-family:'Segoe UI',Tahoma,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 0;"><tr><td align="center">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;border:1px solid #e2e8f0;padding:28px;">
<tr><td>
<p style="margin:0 0 4px;font-size:18px;color:#0f172a;font-weight:700;">Hi ${escHtml(mgrName)},</p>
<p style="margin:12px 0;font-size:14px;color:#334155;line-height:1.6;">The HRMS login invitation for <strong>${escHtml(empName)}</strong>${emp.employeeId ? ` (${escHtml(emp.employeeId)})` : ''} was sent to <strong>${escHtml(loginEmail)}</strong>.</p>
<p style="margin:12px 0;font-size:14px;color:#334155;line-height:1.6;">Username shown in the email: <strong style="font-family:monospace;">${escHtml(username)}</strong><br/>This copy is for your records — the temporary password is deliberately NOT included. The employee changes the password at first login.</p>
<p style="margin:16px 0 0;font-size:12px;color:#64748b;">Sent by ${escHtml(admin.name)} &middot; ${escHtml(tenantName)} HRMS</p>
</td></tr></table></td></tr></table></body></html>`;
              const copy = await sendEmail({ to: mgrEmail, subject: `Invitation sent to ${empName}`, html: copyHtml });
              if (copy.success && !copy.usedFallbackFrom) resultEntry.managerCopied = true;
            } catch (copyErr) {
              console.warn('[invite POST] manager copy email failed (non-fatal):', copyErr);
            }
          }
        }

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
    // BUG_505 — settings-driven outcomes surfaced in the summary
    const skippedTimingCount = results.filter(r => r.sendTimingSkipped).length;
    const autoCreateSkippedCount = results.filter(r => r.autoCreateSkipped).length;
    const managerCopyCount = results.filter(r => r.managerCopied).length;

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
        /** BUG_505 — invites NOT emailed because Login Credentials "Send
         *  Credentials" is a manual / don't-send-automatically variant. */
        skippedSendTiming: skippedTimingCount,
        /** BUG_505 — invites sent link-only because Login Credentials
         *  autoCreate=false (no User account created/updated). */
        autoCreateSkipped: autoCreateSkippedCount,
        /** BUG_505 — reporting-manager FYI copies actually delivered. */
        managerCopiesSent: managerCopyCount,
        totalCount,
        processedCount: results.length,
        remainingCount: hasMore ? totalCount - MAX_BATCH_SIZE : 0,
        partial: hasMore,
      },
    };

    // BUG_505 — clear top-level flag so the UI can say "Invitation not sent —
    // Employee Settings send timing" when the send-timing gate fired.
    if (skippedTimingCount > 0) {
      response.settingsNotice = `Invitation not sent — Employee Settings send timing ('${String(inviteLoginCred?.sendWhen || 'Manually by HR')}'). Repeat the request with send: true to deliver now.`;
    }
    if (autoCreateSkippedCount > 0) {
      response.autoCreateNotice = `Login Credentials setting "Auto-create login for every employee" is OFF — ${autoCreateSkippedCount} invitation(s) were sent as link-only emails without creating or updating User accounts.`;
    }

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
