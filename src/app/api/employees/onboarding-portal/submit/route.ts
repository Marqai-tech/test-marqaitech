import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { transitionLifecycle, writeAuditLog, PROFILE_SECTIONS } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { portalSectionsFromInvite } from '@/lib/employee-module-defaults';

// §5.4 — Employee submits the entire completed profile for HR verification.
// All ENABLED sections must have been individually submitted first — the
// joiner only fills what HR selected in Settings > Invite (BUG_340/BUG_353).
export async function POST(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const employee = await db.employee.findFirst({
      where: { userId: auth.userId },
      select: { id: true, employeeId: true, firstName: true, lastName: true, lifecycleStatus: true },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    // Required sections = what HR selected in Settings > Invite (falls back
    // to the full list when the setting cannot be read).
    let requiredKeys: string[] = PROFILE_SECTIONS.map((s) => s.key);
    try {
      const tenantId = (auth as any).tenantId || '';
      const inviteRow = tenantId
        ? await db.employeeModuleSetting.findUnique({
            where: { tenantId_section: { tenantId, section: 'invite' } },
          }).catch(() => null)
        : null;
      const invite = inviteRow ? JSON.parse(inviteRow.value) : null;
      const enabled = portalSectionsFromInvite(invite);
      if (Array.isArray(enabled) && enabled.length) requiredKeys = enabled;
    } catch { /* fall back to the full section list */ }

    // Check every required section has been submitted at least once
    const sections = await db.employeeProfileSection.findMany({
      where: { employeeId: employee.id },
      select: { sectionKey: true, status: true, submittedAt: true },
    });

    const submittedSections = sections.filter((s) => s.submittedAt !== null);
    if (submittedSections.length < requiredKeys.length) {
      const missingKeys = requiredKeys.filter(
        (k) => !submittedSections.some((s) => s.sectionKey === k)
      );
      return NextResponse.json({
        error: `Please submit all ${requiredKeys.length} required sections before submitting for verification`,
        missingSections: missingKeys,
      }, { status: 400 });
    }

    // BUG_431 — a section HR sent back for correction blocks re-submission:
    // its submittedAt is still set (audit trail), but status is
    // needs_correction, so the profile is NOT complete until it is fixed.
    const correctionKeys = requiredKeys.filter((k) => {
      const row = sections.find((s) => s.sectionKey === k);
      return row && row.status === 'needs_correction';
    });
    if (correctionKeys.length > 0) {
      return NextResponse.json({
        error: `HR sent ${correctionKeys.length} section${correctionKeys.length > 1 ? 's' : ''} back for correction (${correctionKeys.join(', ')}). Fix ${correctionKeys.length > 1 ? 'them' : 'it'} before submitting again.`,
        missingSections: correctionKeys,
      }, { status: 400 });
    }

    // LIVE BUG self-heal (joiners stuck before the section-submit fix):
    // joiners whose sections were all submitted while the lifecycle was
    // still invitation_sent / pending_joining could never complete this
    // final step — "Invalid lifecycle transition". When every required
    // section is already submitted, walk the lifecycle through
    // profile_in_progress first so the transition below is always valid.
    if (
      employee.lifecycleStatus === 'invitation_sent' ||
      employee.lifecycleStatus === 'pending_joining' ||
      !employee.lifecycleStatus
    ) {
      await transitionLifecycle(db, employee.id, 'profile_in_progress', {
        actorUserId: auth.userId,
        actorName: `${employee.firstName} ${employee.lastName}`,
        reason: 'Auto-advance: all required sections submitted (joiner recovery)',
      });
    }

    // Transition to submitted_for_verification
    await transitionLifecycle(db, employee.id, 'submitted_for_verification', {
      actorUserId: auth.userId,
      actorName: `${employee.firstName} ${employee.lastName}`,
      reason: 'Employee submitted completed profile for HR verification',
    });

    // GATE RELEASE: for Add-Employee joiners the wizard IS their profile
    // completion screen (BUG_340). Their User row starts with
    // profileCompleted=false, which keeps the dashboard gate locked even
    // after this submit — the joiner would bounce back to the gate forever.
    // Setting it here releases the gate; module access then follows the
    // role-based rules stored in EmployeeModuleSetting like any other account.
    try {
      await db.user.update({
        where: { id: auth.userId },
        data: { profileCompleted: true } as any,
      });
    } catch (gateErr) {
      // Column not present on a not-yet-synced schema — schema-sync adds it on
      // the next build; the login/me routes self-heal it too.
      console.warn('[onboarding-portal/submit POST] profileCompleted release skipped:', (gateErr as Error)?.message);
    }

    await writeAuditLog(db, {
      userId: auth.userId,
      action: 'EMPLOYEE_PROFILE_SUBMITTED',
      module: 'employees',
      details: 'Employee submitted completed profile for HR verification',
      targetEmployeeId: employee.id,
    });

    return NextResponse.json({
      ok: true,
      message: 'Profile submitted for HR verification. You will be notified once verification is complete.',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/submit POST] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §5.4 / §10.1 — GET the onboarding status for the authenticated employee
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    // Try to fetch the employee with lifecycleStatus. If the column doesn't
    // exist yet (schema not synced), fall back to a query without it.
    let employee: any = null;
    try {
      employee = await db.employee.findFirst({
        where: { userId: auth.userId },
        select: {
          id: true,
          employeeId: true,
          firstName: true,
          lastName: true,
          email: true,
          personalEmail: true,
          lifecycleStatus: true,
          activatedAt: true,
          onboardingCompletedAt: true,
          status: true,
          employeeStatus: true,
          department: { select: { name: true } },
          designation: { select: { title: true } },
          reportingManager: { select: { firstName: true, lastName: true, email: true } },
        },
      });
    } catch (colErr) {
      // lifecycleStatus column might not exist — fall back to basic query
      console.warn('[onboarding-portal/submit GET] lifecycleStatus query failed, falling back:', (colErr as Error)?.message);
      try {
        employee = await db.employee.findFirst({
          where: { userId: auth.userId },
          select: {
            id: true,
            employeeId: true,
            firstName: true,
            lastName: true,
            email: true,
            personalEmail: true,
            status: true,
            employeeStatus: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
            reportingManager: { select: { firstName: true, lastName: true, email: true } },
          },
        });
      } catch (fallbackErr) {
        console.error('[onboarding-portal/submit GET] Fallback query also failed:', fallbackErr);
        return NextResponse.json({ error: 'Could not load employee record' }, { status: 500 });
      }
    }

    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    // Determine the effective lifecycle status.
    // For legacy employees (created before the lifecycle system), lifecycleStatus
    // may be null. In that case, if the legacy `status` is 'active', treat the
    // employee as 'active' so they can access the ESS portal.
    let lifecycleStatus = employee.lifecycleStatus || null;
    if (!lifecycleStatus) {
      // Legacy employee — derive from status/employeeStatus
      if (employee.status === 'active' && employee.employeeStatus !== 'pending_joining') {
        lifecycleStatus = 'active';
      } else if (employee.employeeStatus === 'pending_joining') {
        lifecycleStatus = 'pending_joining';
      } else {
        // Default to active for legacy employees with status='active'
        lifecycleStatus = employee.status === 'active' ? 'active' : 'pending_joining';
      }
    }

    const active = lifecycleStatus === 'active';
    const canAccessEss = active;

    let sections: any[] = [];
    try {
      sections = await db.employeeProfileSection.findMany({
        where: { employeeId: employee.id },
        select: { sectionKey: true, status: true, remarks: true },
      });
    } catch {
      // EmployeeProfileSection table might not exist — non-fatal
    }

    // Enabled sections for the wizard (BUG_340/BUG_353) — best-effort.
    let enabledSections: string[] = [];
    try {
      const tenantId = (auth as any).tenantId || '';
      const inviteRow = tenantId
        ? await db.employeeModuleSetting.findUnique({
            where: { tenantId_section: { tenantId, section: 'invite' } },
          }).catch(() => null)
        : null;
      const invite = inviteRow ? JSON.parse(inviteRow.value) : null;
      enabledSections = portalSectionsFromInvite(invite);
    } catch { enabledSections = []; }

    return NextResponse.json({
      employee,
      active,
      canAccessEss,
      sections: sections.map((s) => ({ sectionKey: s.sectionKey, status: s.status, remarks: s.remarks })),
      enabledSections,
      lifecycleStatus,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/submit GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
