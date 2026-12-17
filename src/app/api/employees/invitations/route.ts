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

    // Build the onboarding link (sent in the email)
    const origin = new URL(request.url).origin;
    const onboardingLink = `${origin}/onboarding-portal?token=${token}`;

    await writeAuditLog(db, {
      userId: auth.userId,
      action: resend ? 'EMPLOYEE_INVITATION_RESENT' : 'EMPLOYEE_INVITATION_SENT',
      module: 'employees',
      details: `Invitation ${resend ? 'resent' : 'sent'} to ${emailTarget || employee.personalEmail || employee.email}`,
      targetEmployeeId: employeeId,
      reason: `Expires at ${expiresAt.toISOString()}`,
    });

    // In production, an email-sending job would pick this up.  For now, return
    // the link so HR can copy it (or the email service will dispatch it).
    return NextResponse.json({
      ok: true,
      token,
      expiresAt,
      onboardingLink,
      emailTarget: emailTarget || employee.personalEmail || employee.email,
      message: `Invitation ${resend ? 'resent' : 'sent'} successfully`,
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
