import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { createInvitation, writeAuditLog, INVITATION_DEFAULT_EXPIRY_DAYS } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';
import { summarizeInvitationDelivery } from '@/lib/invitation-delivery';

// §4.4 — HR sends an onboarding invitation (creates a secure expiring token)
export async function POST(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const body = await request.json();
    const { employeeId, expiryDays, emailTarget, actorName, resend } = body as {
      employeeId: string;
      expiryDays?: number;
      emailTarget?: string;
      actorName?: string;
      resend?: boolean;
    };

    if (!employeeId) {
      return NextResponse.json({ error: 'Missing employeeId' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    // ─── Employee Module rules (Invite settings — DB-backed) ───
    // Expiry comes from the Invite screen (Settings → Invite → expiryDays)
    // unless the caller explicitly overrides it.
    const tenantId = (auth as { tenantId?: string }).tenantId || null;
    // BUG_504/501 — the resend mirrors the original send: the Username row
    // follows the Login Credentials "Username Format" and the email carries the
    // same invite sections (and complete-by date) the joiner got at first send.
    let usernameFormat = 'Employee Code'; // DEFAULT_LOGIN_CREDENTIALS.usernameFormat
    let inviteSections: string[] | null = null;
    let tempValidity: string | null = null; // BUG_501 — validity note of the original email
    if (tenantId) {
      const rules = await getEmpModuleRules(db, tenantId);
      usernameFormat = String(rules.loginCredentials?.usernameFormat || 'Employee Code');
      tempValidity = (rules.loginCredentials as { tempValidity?: string | null } | undefined)?.tempValidity || null;
      inviteSections = Array.isArray(rules.invite?.sections) ? rules.invite.sections : null;
      const deny = empDenyReason(rules, String(auth.role ?? ''), 'Employee Profile', 'Create');
      if (deny) return NextResponse.json({ error: deny }, { status: 403 });
    }
    const inviteExpiry = expiryDays
      || (tenantId ? (await getEmpModuleRules(db, tenantId)).invite.expiryDays : 0)
      || INVITATION_DEFAULT_EXPIRY_DAYS;

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, personalEmail: true, lifecycleStatus: true, dateOfJoining: true },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    // BUG_504 — the recipient honours the per-employee loginEmailChoice pref
    // saved by Add Employee ('personal' | 'company'): an explicit emailTarget
    // from the caller always wins, the saved pref decides next, and the old
    // personal-first fallback applies when no pref was saved. The prefs getter
    // is optional-safe — it may not carry the key yet (parallel Add-Employee
    // rollout), in which case the fallback below stays personal-first.
    let loginEmailChoice: 'personal' | 'company' | null = null;
    // BUG_401 parity — "Complete your profile by" repeats on a resend so the
    // email is identical to the original send / Add-Employee preview.
    let completeByLabel: string | null = null;
    try {
      const { loadEmployeeCreationPrefs, profileCompletionDueDate } = await import('@/lib/employee-creation-prefs');
      const prefs = await loadEmployeeCreationPrefs(db, employeeId);
      const choice = (prefs as { loginEmailChoice?: string } | null | undefined)?.loginEmailChoice;
      loginEmailChoice = choice === 'company' ? 'company' : choice === 'personal' ? 'personal' : null;
      if (prefs?.profileCompletionDue) {
        completeByLabel = profileCompletionDueDate(prefs.profileCompletionDue, employee.dateOfJoining)?.label || null;
      }
    } catch { /* prefs are optional — fallbacks apply */ }
    const emailTargetResolved = emailTarget
      || (loginEmailChoice === 'company'
        ? (employee.email || employee.personalEmail || '')
        : (employee.personalEmail || employee.email || ''));

    // BUG_504 — the Username row follows the configured format: 'Employee Code'
    // shows the joiner's employee code (the login route accepts the Employee ID
    // as a username); otherwise the login email is the username.
    const username = usernameFormat === 'Employee Code' && employee.employeeId
      ? employee.employeeId
      : emailTargetResolved;

    // ─── Invitation lifecycle (BUG_483) ───
    // The lifecycle transition previously ran BEFORE the email was even sent
    // (and before the token existed), so a failed delivery still advanced the
    // employee to invitation_sent and the audit row claimed the invite went
    // out. The transition now happens AFTER the delivery attempt and only on
    // a REAL delivery; failures park the employee at credentialsStatus
    // 'invite_failed' (matching dispatchEmployeeInvitation) so the joiners
    // list shows an honest "Invite failed" badge with a working Resend.

    const { token, expiresAt } = await createInvitation(db, employeeId, {
      sentById: auth.userId,
      sentByName: actorName || auth.email || null,
      expiryDays: inviteExpiry,
      emailTarget: emailTargetResolved || undefined,
    });

    // ─── EMAIL DELIVERY FIX (user bug report: "adding a new employee does not
    // send the email"). This route historically NEVER emailed anyone — it only
    // marked deliveryStatus 'queued' and returned the link (no queue consumer
    // existed), so HR's "Resend Invitation" silently delivered nothing. It now
    // dispatches through the SHARED sender chain (BUG_483: sendInvitationEmail —
    // Resend → tenant SMTP fallback, sandbox "success" counted as a failure,
    // exactly like POST /api/employees and New Joiners → Send Invites) and the
    // invitation row only reads 'sent' once the provider confirmed delivery.
    let emailSent = false;
    let emailError: string | undefined;
    let usedFallbackFrom = false;
    const origin = new URL(request.url).origin;
    const onboardingLink = `${origin}/onboarding-portal?token=${token}`;
    if (emailTargetResolved) {
      const loginUrl = `${origin}/login`;
      let tenantName = '3Boxes HRMS';
      try {
        const tenantRow = tenantId
          ? await db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } })
          : null;
        if (tenantRow?.name) tenantName = tenantRow.name;
      } catch { /* cosmetic only */ }

      try {
        const { buildInvitationEmailHtml, INVITATION_EMAIL_SUBJECT } = await import('@/lib/invitation-email');
        const emailHtml = buildInvitationEmailHtml({
          tenantName,
          firstName: employee.firstName,
          lastName: employee.lastName,
          employeeId: employee.employeeId,
          username, // BUG_504 — employee code or login email per Username Format
          // No tempPassword here — the temporary credentials were shared once
          // (Add Employee "Send now" / New Joiners → Send Invites re-issues them)
          // and are never re-emailed by this link-only resend. The joiner gets
          // the onboarding link + login URL and can use "Forgot Password".
          onboardingLink,
          loginUrl,
          credentialExpiryDays: inviteExpiry,
          tempValidity: tempValidity || null, // BUG_501 — same validity note as the original
          sections: inviteSections, // BUG_501 — same sections as the original send
          completeBy: completeByLabel, // BUG_501 — same complete-by as the original send
        });
        const inviteSubject = INVITATION_EMAIL_SUBJECT(tenantName);
        const { sendInvitationEmail } = await import('@/lib/invitation-sender');
        const delivery = await sendInvitationEmail(
          db as unknown as Parameters<typeof sendInvitationEmail>[0],
          tenantId || '',
          { to: emailTargetResolved, subject: inviteSubject, html: emailHtml },
        );
        emailSent = delivery.emailSent;
        emailError = delivery.emailError;
        usedFallbackFrom = delivery.usedFallbackFrom;
        if (delivery.usedFallbackFrom && !emailError) {
          emailError = delivery.sandboxWarning || 'Email was sent via the Resend sandbox sender — the intended recipient did NOT receive it.';
        }
      } catch (sendErr) {
        console.error('[invitations POST] email send failed:', sendErr);
        emailError = sendErr instanceof Error ? sendErr.message : 'Email sending failed';
      }

      // BUG_483 — 'sent' only on a confirmed delivery; 'failed' otherwise.
      await db.employeeInvitation.update({
        where: { token },
        data: emailSent
          ? { status: 'sent', sentAt: new Date(), deliveryStatus: 'delivered', deliveryError: null }
          : { status: 'failed', sentAt: null, deliveryStatus: 'failed', deliveryError: emailError || null },
      }).catch(() => { /* non-fatal */ });
    } else {
      emailError = 'No email address on the employee record — nothing was sent';
      await db.employeeInvitation.update({
        where: { token },
        data: { status: 'failed', sentAt: null, deliveryStatus: 'failed', deliveryError: emailError },
      }).catch(() => { /* non-fatal */ });
    }
    // ─── BUG_483 — lifecycle + credentials follow the REAL delivery result ───
    // (mirrors dispatchEmployeeInvitation so every invite path behaves the
    // same: success advances the lifecycle + marks 'invited'; failure leaves
    // the lifecycle untouched, parks 'invite_failed' and alerts HR.)
    const employeeName = `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || emailTargetResolved;
    if (emailSent) {
      if (employee.lifecycleStatus === 'pending_joining' || !employee.lifecycleStatus) {
        const { transitionLifecycle } = await import('@/lib/employee-lifecycle');
        try {
          await transitionLifecycle(db, employeeId, 'invitation_sent', {
            actorUserId: auth.userId,
            actorName: actorName || auth.email || null,
            reason: resend ? 'Invitation resent by HR' : 'Onboarding invitation sent by HR',
          });
        } catch {
          // Non-fatal — invalid transitions are logged by the lifecycle lib.
        }
      }
      await db.employee.update({
        where: { id: employeeId },
        data: { credentialsStatus: 'invited', credentialsInvitedAt: new Date(), credentialsInvitedBy: auth.userId },
      }).catch(() => { /* non-fatal */ });

      await writeAuditLog(db, {
        userId: auth.userId,
        action: resend ? 'EMPLOYEE_INVITATION_RESENT' : 'EMPLOYEE_INVITATION_SENT',
        module: 'employees',
        details: `Invitation ${resend ? 'resent' : 'sent'} to ${emailTargetResolved} (email delivered)`,
        targetEmployeeId: employeeId,
        reason: `Expires at ${expiresAt.toISOString()}`,
      });
    } else {
      const prevEmp = await db.employee.findUnique({
        where: { id: employeeId },
        select: { credentialsStatus: true },
      }).catch(() => null);
      await db.employee.update({
        where: { id: employeeId },
        data: { credentialsStatus: 'invite_failed' },
      }).catch(() => { /* non-fatal */ });

      // Honest FAILED audit row (structured, like the sender writes it).
      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_INVITATION_FAILED',
        module: 'employees',
        details: `Invitation ${resend ? 'resent' : 'sent'} to ${emailTargetResolved} FAILED${emailError ? `: ${emailError}` : ''}`,
        targetEmployeeId: employeeId,
        fieldName: 'credentialsStatus',
        oldValue: prevEmp?.credentialsStatus || null,
        newValue: 'invite_failed',
        reason: emailError || 'Email delivery failed',
      });

      // HR alert (in-app bell) — same role set as dispatchEmployeeInvitation.
      try {
        if (tenantId) {
          const { createNotification } = await import('@/lib/notifications');
          const hrUsers = await db.user.findMany({
            where: { role: { in: ['hr_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'company_hr_admin'] }, status: 'active' },
            select: { id: true },
            take: 50,
          });
          for (const hrUser of hrUsers) {
            await createNotification({
              tenantId,
              userId: hrUser.id,
              title: 'Invitation email failed',
              message: `The invitation email to ${employeeName} (${emailTargetResolved || 'no email on record'}) could NOT be delivered${emailError ? `: ${emailError}` : ''}. Fix the sending domain / tenant SMTP, then use Resend.`,
              type: 'error',
              category: 'alert',
              link: '/employees/joiners',
            });
          }
        }
      } catch (notifyErr) {
        console.warn('[invitations POST] invite-failed HR alert failed (non-fatal):', notifyErr instanceof Error ? notifyErr.message : notifyErr);
      }
    }

    // Return the link so HR can copy it, plus an honest email delivery result
    // so the UI can warn when the invitation did NOT actually reach the joiner.
    // `emailSent` is true ONLY when a real provider accepted the message; the
    // classified `deliveryNote` tells HR exactly why nothing arrived (Resend
    // sandbox, no provider configured, provider error) and that the link can be
    // shared manually instead.
    const summary = summarizeInvitationDelivery({ emailSent, emailError, usedFallbackFrom });
    return NextResponse.json({
      ok: true,
      token,
      expiresAt,
      onboardingLink,
      emailTarget: emailTargetResolved,
      // BUG_504 — username per the Login Credentials "Username Format" so the
      // UI can show HR the same username the joiner sees in the email.
      username,
      emailSent,
      usedFallbackFrom,
      deliveryCode: summary.code,
      deliveryNote: summary.note,
      // This resend is link-only: the temporary password is never re-emailed
      // here, so the UI offers "Reset password" instead of a password copy.
      credentialsIncluded: false,
      ...(emailError ? { emailError } : {}),
      message: emailSent
        ? `Invitation ${resend ? 'resent' : 'sent'} successfully — email delivered to ${emailTargetResolved}`
        : `Invitation recorded, but the email was NOT delivered${emailError ? `: ${emailError}` : ''}`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[invitations POST] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §4.4 — HR lists all invitations for an employee
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const employeeId = searchParams.get('employeeId');
    const db = await getDb(request);

    // BUG_483 — tenant-wide latest-delivery map for the New Joiners page.
    // The /api/employees list payload carries credentialsStatus (now possibly
    // 'invite_failed') but NOT the EmployeeInvitation deliveryError, so the
    // page fetches this once to show WHY an invite failed. Rows are returned
    // newest-first and collapsed to the latest row per employee. Privileged
    // roles only — the per-employee contract below is unchanged.
    if (!employeeId) {
      const privileged = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'].includes(auth.role);
      if (!privileged) {
        return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
      }
      await ensureSchemaSynced();
      // BUG_400 — expiresAt / scheduledFor travel with the delivery info so the
      // New Joiners page can show Pending (scheduled, not yet mailed) and
      // Expired (link window over, never accepted) states next to Sent / Failed.
      const invites = await db.employeeInvitation.findMany({
        orderBy: { createdAt: 'desc' },
        select: { employeeId: true, status: true, deliveryStatus: true, deliveryError: true, sentAt: true, inviteCount: true, expiresAt: true, scheduledFor: true },
        take: 2000,
      });
      const byEmployee: Record<string, {
        status: string | null;
        deliveryStatus: string | null;
        deliveryError: string | null;
        sentAt: Date | null;
        inviteCount: number;
        expiresAt?: Date | null;
        scheduledFor?: Date | null;
      }> = {};
      for (const inv of invites) {
        if (byEmployee[inv.employeeId]) continue; // rows arrive newest-first
        byEmployee[inv.employeeId] = {
          status: inv.status || null,
          deliveryStatus: inv.deliveryStatus || null,
          deliveryError: inv.deliveryError || null,
          sentAt: inv.sentAt || null,
          inviteCount: inv.inviteCount || 0,
          expiresAt: inv.expiresAt || null,
          scheduledFor: inv.scheduledFor || null,
        };
      }
      return NextResponse.json({ byEmployee });
    }

    await ensureSchemaSynced();

    const invitations = await db.employeeInvitation.findMany({
      where: { employeeId },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({ invitations });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[invitations GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
