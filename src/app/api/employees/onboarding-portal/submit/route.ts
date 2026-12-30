import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import {
  isTransitionAllowed,
  transitionLifecycle,
  writeAuditLog,
  LIFECYCLE_STATUS_LABELS,
  type LifecycleStatus,
} from '@/lib/employee-lifecycle';
import { createNotification } from '@/lib/notifications';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { portalSectionsFromInvite } from '@/lib/employee-module-defaults';
import { describeSlots, loadDocumentCheckContext, loadDocumentRequirements } from '../_lib/mandatory-docs';

// BUG_367 — sections that are optional by nature in the wizard (Overseas is
// explicitly optional and can be saved blank). They are never part of the
// hard-required set here, even when HR ticked them in Settings > Invite —
// otherwise the joiner reaches 100% in the UI and gets "Missing: overseas".
const OPTIONAL_PORTAL_SECTIONS = new Set(['overseas']);

// BUG_462 — who gets told when a joiner submits the profile for verification.
const HR_NOTIFY_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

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

    // Required sections = what HR selected in Settings > Invite. Falls back
    // to the standard joiner sections (same list portalSectionsFromInvite uses
    // when there is no setting) — never the HR-owned / removed keys that
    // PROFILE_SECTIONS also carries (BUG_365/474). Overseas is optional
    // (BUG_367) and is dropped from the hard-required set in both cases.
    const optionalFree = (keys: string[]) => keys.filter((k) => !OPTIONAL_PORTAL_SECTIONS.has(k));
    let requiredKeys: string[] = optionalFree(portalSectionsFromInvite(null));
    try {
      const tenantId = auth.tenantId || '';
      const inviteRow = tenantId
        ? await db.employeeModuleSetting.findUnique({
            where: { tenantId_section: { tenantId, section: 'invite' } },
          }).catch(() => null)
        : null;
      const invite = inviteRow ? JSON.parse(inviteRow.value) : null;
      const enabled = portalSectionsFromInvite(invite);
      if (Array.isArray(enabled) && enabled.length) requiredKeys = optionalFree(enabled);
    } catch { /* fall back to the standard joiner section list */ }

    // Overseas (optional) is only validated when the joiner actually entered
    // something — that happens in the sections API on save, never here.

    // Check every required section has been submitted at least once
    const sections = await db.employeeProfileSection.findMany({
      where: { employeeId: employee.id },
      select: { sectionKey: true, status: true, submittedAt: true, data: true },
    });

    // Every required section must have been submitted at least once — checked
    // per key (a submitted optional section must not hide a missing required one).
    const submittedSections = sections.filter((s) => s.submittedAt !== null);
    const missingKeys = requiredKeys.filter((k) => !submittedSections.some((s) => s.sectionKey === k));
    if (missingKeys.length > 0) {
      return NextResponse.json({
        error: `Please submit all ${requiredKeys.length} required sections before submitting for verification`,
        missingSections: missingKeys,
      }, { status: 400 });
    }

    // BUG_431 — a section HR sent back for correction blocks re-submission:
    // its submittedAt is still set (audit trail), but status is
    // needs_correction, so the profile is NOT complete until it is fixed and
    // re-submitted. A draft saved after the correction (status back to
    // in_progress while submittedAt remains) counts as "not re-submitted" too.
    const sectionStatus = (k: string) => sections.find((s) => s.sectionKey === k)?.status || 'not_started';
    const correctionKeys = requiredKeys.filter((k) => sectionStatus(k) === 'needs_correction');
    if (correctionKeys.length > 0) {
      return NextResponse.json({
        error: `HR sent ${correctionKeys.length} section${correctionKeys.length > 1 ? 's' : ''} back for correction (${correctionKeys.join(', ')}). Fix ${correctionKeys.length > 1 ? 'them' : 'it'} before submitting again.`,
        missingSections: correctionKeys,
      }, { status: 400 });
    }
    const draftAfterCorrection = requiredKeys.filter((k) => sectionStatus(k) === 'in_progress');
    if (draftAfterCorrection.length > 0) {
      return NextResponse.json({
        error: `${draftAfterCorrection.length} section${draftAfterCorrection.length > 1 ? 's are' : ' is'} still saved as a draft (${draftAfterCorrection.join(', ')}). Open ${draftAfterCorrection.length > 1 ? 'them' : 'it'} and click Save & Continue before submitting again.`,
        missingSections: draftAfterCorrection,
      }, { status: 400 });
    }

    // BUG_459 — the Documents step is only complete when every mandatory
    // slot has an uploaded file (Document rows + the Experience / Bank
    // section JSON decide which slots are mandatory). A joiner can remove a
    // file after saving the step, so the final submit re-checks it here.
    if (requiredKeys.includes('documents')) {
      // Document Requirements — the HR-configured slot list decides which
      // documents are mandatory (null → the built-in list).
      const configured = await loadDocumentRequirements(db, auth.tenantId);
      const docCtx = await loadDocumentCheckContext(db, employee.id, sections, configured);
      if (docCtx.missing.length > 0) {
        return NextResponse.json({
          error: `Please upload the mandatory documents before submitting: ${describeSlots(docCtx.missing)}`,
          missingDocuments: docCtx.missing.map((s) => s.key),
          missingSections: ['documents'],
        }, { status: 400 });
      }
    }

    // BUG_462 — lifecycle recovery. invitation_sent → submitted_for_verification
    // (and pending_joining → …) are now legal edges in employee-lifecycle.ts, so
    // a joiner who never passed through profile_in_progress submits directly in
    // one history row. The walk below stays as a safety net for a joiner stuck
    // before those edges existed, and for a legacy row with no status at all.
    // After a correction round the lifecycle is needs_correction / resubmitted;
    // those go straight to submitted_for_verification (BUG_431/462). Anything
    // else that cannot reach it is a real dead-end and gets a clear message
    // instead of a 500.
    const current = (employee.lifecycleStatus as LifecycleStatus | null) || null;
    const actor = { actorUserId: auth.userId, actorName: `${employee.firstName} ${employee.lastName}` };
    // Already submitted for verification → the transition below is a no-op.
    if (current !== 'submitted_for_verification' && !isTransitionAllowed(current, 'submitted_for_verification')) {
      if (current === 'pending_joining' || current === 'invitation_sent' || !current) {
        if (!current) {
          // Legacy employee without a lifecycle status — treated as pending_joining everywhere else.
          await transitionLifecycle(db, employee.id, 'pending_joining', { ...actor, reason: 'Auto-advance: legacy employee without lifecycle status (joiner recovery)' });
        }
        await transitionLifecycle(db, employee.id, 'profile_in_progress', {
          ...actor,
          reason: 'Auto-advance: all required sections submitted (joiner recovery)',
        });
      } else {
        const label = current ? (LIFECYCLE_STATUS_LABELS[current] || current) : 'unknown';
        const hint = current === 'active'
          ? 'Your account is already active — nothing is pending.'
          : 'Please contact HR if you believe this is a mistake.';
        return NextResponse.json({
          error: `Your profile cannot be submitted for verification from its current status ("${label}"). ${hint}`,
        }, { status: 409 });
      }
    }

    // Transition to submitted_for_verification
    await transitionLifecycle(db, employee.id, 'submitted_for_verification', {
      ...actor,
      reason: employee.lifecycleStatus === 'needs_correction' || employee.lifecycleStatus === 'resubmitted'
        ? 'Employee resubmitted corrected profile for HR verification'
        : 'Employee submitted completed profile for HR verification',
    });

    // BUG_462 — tell HR / admin users the profile is ready for verification.
    // Best-effort: a notification failure must never fail the submit.
    try {
      const tenantId = auth.tenantId;
      if (tenantId) {
        const hrUsers = await db.user.findMany({
          where: { tenantId, role: { in: HR_NOTIFY_ROLES }, status: 'active', id: { not: auth.userId } },
          select: { id: true },
          take: 50,
        });
        const who = `${employee.firstName || ''} ${employee.lastName || ''}`.trim() || employee.employeeId;
        const message = `${who} (${employee.employeeId}) submitted profile for verification`;
        for (const u of hrUsers) {
          await createNotification({
            tenantId,
            userId: u.id,
            title: 'Profile submitted for verification',
            message,
            type: 'info',
            category: 'workflow',
            link: '/employees/onboarding-tracker',
          });
        }
      }
    } catch (notifErr) {
      console.warn('[onboarding-portal/submit POST] HR notification skipped:', (notifErr as Error)?.message);
    }

    // GATE RELEASE: for Add-Employee joiners the wizard IS their profile
    // completion screen (BUG_340). Their User row starts with
    // profileCompleted=false, which keeps the dashboard gate locked even
    // after this submit — the joiner would bounce back to the gate forever.
    // Setting it here releases the gate; module access then follows the
    // role-based rules stored in EmployeeModuleSetting like any other account.
    try {
      await db.user.update({
        where: { id: auth.userId },
        data: { profileCompleted: true },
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
    // exist yet (schema not synced), fall back to a query without it (the
    // lifecycle fields are therefore optional on the row type).
    type PortalEmployeeRow = {
      id: string;
      employeeId: string;
      firstName: string;
      lastName: string;
      email: string;
      personalEmail: string | null;
      lifecycleStatus?: string | null;
      activatedAt?: Date | null;
      onboardingCompletedAt?: Date | null;
      status: string;
      employeeStatus: string | null;
      department?: { name: string } | null;
      designation?: { title: string } | null;
      reportingManager?: { firstName: string; lastName: string; email: string } | null;
    };
    let employee: PortalEmployeeRow | null = null;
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
    // HRMS_BUG_571 / HRMS_BUG_579 — the shell lock follows the exit access
    // state: a separated employee whose last working day is still running keeps
    // the shell open; once the LWD is over (or the account is deactivated) the
    // shell locks exactly like an unactivated joiner.
    let essLocked = !active;
    let exitState: 'n/a' | 'lwd_open' | 'deactivated' = 'n/a';
    try {
      const { resolveExitAccess } = await import('@/lib/exit-access');
      const exit = await resolveExitAccess(db as unknown as Parameters<typeof resolveExitAccess>[0], { userId: String(auth.userId), role: String((auth as { role?: string }).role || '') });
      if (exit.deactivated) { essLocked = true; exitState = 'deactivated'; }
      else if (exit.lastWorkingDayOpen) { essLocked = false; exitState = 'lwd_open'; }
    } catch { /* exit lookup failed — lifecycle status alone decides */ }
    const canAccessEss = !essLocked;

    // BUG_302 — include sectionName + submittedAt so the submitted-status page
    // can render every section with its NAME and its submitted date/time even
    // when the full sections GET is unavailable. Additive keys only — the gate
    // (EssAccessGate) reads lifecycleStatus and is unaffected.
    let sections: Array<{ sectionKey: string; sectionName: string; status: string; remarks: string | null; submittedAt: Date | null }> = [];
    try {
      sections = await db.employeeProfileSection.findMany({
        where: { employeeId: employee.id },
        select: { sectionKey: true, sectionName: true, status: true, remarks: true, submittedAt: true },
      });
    } catch {
      // EmployeeProfileSection table might not exist — non-fatal
    }

    // Enabled sections for the wizard (BUG_340/BUG_353) — best-effort.
    let enabledSections: string[] = [];
    try {
      const tenantId = auth.tenantId || '';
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
      // HRMS_BUG_571 — shell lock decision (exit-aware); exitState explains it
      essLocked,
      exitState,
      sections: sections.map((s) => ({ sectionKey: s.sectionKey, sectionName: s.sectionName, status: s.status, remarks: s.remarks, submittedAt: s.submittedAt })),
      enabledSections,
      lifecycleStatus,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/submit GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
