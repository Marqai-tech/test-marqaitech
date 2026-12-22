import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { createInvitation, writeAuditLog, INVITATION_DEFAULT_EXPIRY_DAYS } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';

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
    if (tenantId) {
      const rules = await getEmpModuleRules(db as any, tenantId);
      const deny = empDenyReason(rules, String(auth.role ?? ''), 'Employee Profile', 'Create');
      if (deny) return NextResponse.json({ error: deny }, { status: 403 });
    }
    const inviteExpiry = expiryDays
      || (tenantId ? (await getEmpModuleRules(db as any, tenantId)).invite.expiryDays : 0)
      || INVITATION_DEFAULT_EXPIRY_DAYS;

    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, personalEmail: true, lifecycleStatus: true },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404 });
    }

    // Transition employee lifecycle to invitation_sent (if currently pending_joining)
    if (employee.lifecycleStatus === 'pending_joining' || !employee.lifecycleStatus) {
      const { transitionLifecycle } = await import('@/lib/employee-lifecycle');
      try {
        await transitionLifecycle(db, employeeId, 'invitation_sent', {
          actorUserId: auth.userId,
          actorName: actorName || auth.email || null,
          reason: resend ? 'Invitation resent by HR' : 'Onboarding invitation sent by HR',
        });
      } catch {
        // Non-fatal
      }
    }

    const { token, expiresAt } = await createInvitation(db, employeeId, {
      sentById: auth.userId,
      sentByName: actorName || auth.email || null,
      expiryDays: inviteExpiry,
      emailTarget: emailTarget || employee.personalEmail || employee.email || undefined,
    });

    // Mark invitation as sent
    await db.employeeInvitation.update({
      where: { token },
      data: { status: 'sent', sentAt: new Date(), deliveryStatus: 'queued' },
    });

    // ─── EMAIL DELIVERY FIX (user bug report: "adding a new employee does not
    // send the email"). This route historically NEVER emailed anyone — it only
    // marked deliveryStatus 'queued' and returned the link (no queue consumer
    // existed), so HR's "Resend Invitation" silently delivered nothing. It now
    // actually dispatches the invitation email through the same provider chain
    // as the Add Employee flow and records an honest delivery result.
    const emailTargetResolved = emailTarget || employee.personalEmail || employee.email || '';
    let emailSent = false;
    let emailError: string | undefined;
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
          username: emailTargetResolved,
          // No tempPassword here — the temporary credentials were shared once
          // (Add Employee "Send now") and are never re-emailed. The joiner gets
          // the onboarding link + login URL and can use "Forgot Password".
          onboardingLink,
          loginUrl,
          credentialExpiryDays: inviteExpiry,
        });
        const inviteSubject = INVITATION_EMAIL_SUBJECT(tenantName);

        try {
          const { sendEmail } = await import('@/lib/email');
          const result = await sendEmail({
            to: emailTargetResolved,
            subject: inviteSubject,
            html: emailHtml,
          });
          // Honesty fix: the Resend sandbox only delivers to the Resend account
          // owner — usedFallbackFrom success must NOT count as delivered.
          const sandboxFallback = Boolean(result.usedFallbackFrom);
          emailSent = result.success && !sandboxFallback;
          if (!result.success) {
            emailError = result.error || 'Email service failed to deliver';
            if (result.sandboxWarning) emailError += ' — ' + result.sandboxWarning;
          } else if (sandboxFallback) {
            emailError = result.sandboxWarning
              || 'Email was sent via the Resend sandbox sender — the intended recipient did NOT receive it. Verify your sending domain at https://resend.com/domains and set RESEND_FROM_EMAIL to a verified address.';
          }
        } catch (primaryErr) {
          console.warn('[invitations POST] primary sendEmail threw:', primaryErr);
        }

        // Tenant-branded channel fallback when the primary did not deliver.
        if (!emailSent) {
          try {
            const { sendTenantEmail } = await import('@/lib/notification-channels');
            const alt = await sendTenantEmail(db, tenantId || '', {
              to: emailTargetResolved,
              subject: INVITATION_EMAIL_SUBJECT(tenantName),
              html: buildInvitationEmailHtml({
                tenantName,
                firstName: employee.firstName,
                lastName: employee.lastName,
                employeeId: employee.employeeId,
                username: emailTargetResolved,
                onboardingLink,
                loginUrl,
                credentialExpiryDays: inviteExpiry,
              }),
            });
            const altSandbox = Boolean(alt.usedFallbackFrom);
            if (alt.success && !altSandbox) {
              emailSent = true;
              emailError = undefined;
            } else if (!emailError) {
              emailError = alt.error || (altSandbox ? alt.sandboxWarning : undefined) || 'Email delivery failed';
            }
          } catch { /* keep the primary error */ }
        }
      } catch (buildErr) {
        console.error('[invitations POST] email build/send failed:', buildErr);
        emailError = 'Email sending failed';
      }

      await db.employeeInvitation.update({
        where: { token },
        data: {
          deliveryStatus: emailSent ? 'delivered' : 'failed',
          deliveryError: emailError || null,
        },
      }).catch(() => { /* non-fatal */ });
    } else {
      emailError = 'No email address on the employee record — nothing was sent';
    }
    await writeAuditLog(db, {
      userId: auth.userId,
      action: resend ? 'EMPLOYEE_INVITATION_RESENT' : 'EMPLOYEE_INVITATION_SENT',
      module: 'employees',
      details: `Invitation ${resend ? 'resent' : 'sent'} to ${emailTargetResolved}${emailSent ? ' (email delivered)' : emailError ? ` (email NOT delivered: ${emailError})` : ' (no email attempted)'}`,
      targetEmployeeId: employeeId,
      reason: `Expires at ${expiresAt.toISOString()}`,
    });

    // Return the link so HR can copy it, plus an honest email delivery result
    // so the UI can warn when the invitation did NOT actually reach the joiner.
    return NextResponse.json({
      ok: true,
      token,
      expiresAt,
      onboardingLink,
      emailTarget: emailTargetResolved,
      emailSent,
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
    if (!employeeId) {
      return NextResponse.json({ error: 'Missing employeeId' }, { status: 400 });
    }

    const db = await getDb(request);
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
