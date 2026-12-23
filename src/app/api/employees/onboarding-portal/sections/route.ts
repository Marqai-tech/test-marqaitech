import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import {
  PROFILE_SECTIONS,
  SECTION_KEY_TO_NAME,
  transitionLifecycle,
  writeAuditLog,
  type LifecycleStatus,
} from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { portalSectionsFromInvite } from '@/lib/employee-module-defaults';
import { validateSectionData, buildEmployeeWriteBack, buildEmployeeExtraWriteBack } from '@/lib/onboarding-validation';
import { EXTRA_PROFILE_KEYS, ensureEmployeeProfileColumns } from '@/lib/employee-profile-columns';

// §5.2 — GET all profile sections for the authenticated employee (onboarding portal)
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);

    // Find the employee record for this user.
    // "Set by HR" rail: the wizard's right column shows the HR-owned fields
    // (employee code, joining date, department, designation, manager,
    // location, employment type) exactly like the design mock.
    const employee = await db.employee.findFirst({
      where: { userId: auth.userId },
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        email: true,
        personalEmail: true,
        lifecycleStatus: true,
        employeeStatus: true,
        status: true,
        dateOfJoining: true,
        employeeType: true,
        department: { select: { id: true, name: true } },
        designation: { select: { id: true, title: true } },
        branch: { select: { id: true, name: true } },
        reportingManager: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    // Ensure schema is synced (self-heal)
    await ensureSchemaSynced();

    // Get all existing section rows for this employee
    const existingSections = await db.employeeProfileSection.findMany({
      where: { employeeId: employee.id },
    });
    const sectionMap = new Map(existingSections.map((s) => [s.sectionKey, s]));

    // Build the full 13-section list, creating missing rows on the fly (in-memory only)
    const sections = PROFILE_SECTIONS.map((sec) => {
      const row = sectionMap.get(sec.key);
      return {
        sectionKey: sec.key,
        sectionName: sec.name,
        status: row?.status || 'not_started',
        data: row?.data ? JSON.parse(row.data) : null,
        remarks: row?.remarks || null,
        draftSavedAt: row?.draftSavedAt || null,
        submittedAt: row?.submittedAt || null,
        verifiedAt: row?.verifiedAt || null,
        verifiedByName: row?.verifiedByName || null,
        resubmittedAt: row?.resubmittedAt || null,
        submissionVersion: row?.submissionVersion || 0,
      };
    });

    const verifiedCount = sections.filter((s) => s.status === 'verified').length;
    const submittedCount = sections.filter((s) => s.status === 'submitted' || s.status === 'under_review' || s.status === 'verified').length;

    // BUG_340/BUG_353: the joiner fills ONLY the sections HR selected in
    // Settings > Invite > "What the joiner fills". The wizard hides the rest
    // and the final submit only requires these.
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
    } catch {
      enabledSections = ['personal', 'address', 'bank', 'documents', 'emergency'];
    }

    return NextResponse.json({
      employee: {
        id: employee.id,
        employeeId: employee.employeeId,
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
        personalEmail: employee.personalEmail,
        lifecycleStatus: employee.lifecycleStatus || 'pending_joining',
        // ── "Set by HR" rail (design right column) ──
        dateOfJoining: employee.dateOfJoining || null,
        department: employee.department?.name || null,
        designation: employee.designation?.title || null,
        managerName: employee.reportingManager
          ? `${employee.reportingManager.firstName || ''} ${employee.reportingManager.lastName || ''}`.trim()
          : null,
        location: employee.branch?.name || null,
        employmentType: employee.employeeType || null,
      },
      sections,
      enabledSections,
      summary: {
        total: sections.length,
        notStarted: sections.filter((s) => s.status === 'not_started').length,
        inProgress: sections.filter((s) => s.status === 'in_progress').length,
        submitted: sections.filter((s) => s.status === 'submitted').length,
        underReview: sections.filter((s) => s.status === 'under_review').length,
        verified: verifiedCount,
        needsCorrection: sections.filter((s) => s.status === 'needs_correction').length,
        resubmitted: sections.filter((s) => s.status === 'resubmitted').length,
        completionPercentage: Math.round((submittedCount / sections.length) * 100),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/sections GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §5.2 — Save a single section as draft (employee side)
export async function POST(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { sectionKey, data, action } = body as { sectionKey: string; data: Record<string, unknown>; action: 'draft' | 'submit' };

    if (!sectionKey || !SECTION_KEY_TO_NAME[sectionKey]) {
      return NextResponse.json({ error: 'Invalid sectionKey' }, { status: 400 });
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

    const sectionName = SECTION_KEY_TO_NAME[sectionKey];
    const dataJson = JSON.stringify(data || {});
    const now = new Date();

    // §5.2 — upsert the section row
    if (action === 'draft') {
      const status = 'in_progress';
      // Don't overwrite a verified/submitted section's status if it's already
      // been submitted — only allow drafting when the section is not_started,
      // in_progress, needs_correction, or resubmitted.
      const existing = await db.employeeProfileSection.findUnique({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
      });
      const allowedDraftStatuses = ['not_started', 'in_progress', 'needs_correction', 'resubmitted'];
      const newStatus = existing && !allowedDraftStatuses.includes(existing.status) ? existing.status : status;

      await db.employeeProfileSection.upsert({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
        create: {
          employeeId: employee.id,
          sectionKey,
          sectionName,
          status: newStatus,
          data: dataJson,
          draftSavedAt: now,
        },
        update: {
          status: newStatus,
          data: dataJson,
          draftSavedAt: now,
        },
      });

      // Move employee to profile_in_progress if currently pending_joining or invitation_sent
      if (employee.lifecycleStatus === 'pending_joining' || employee.lifecycleStatus === 'invitation_sent' || !employee.lifecycleStatus) {
        try {
          await transitionLifecycle(db, employee.id, 'profile_in_progress', {
            actorUserId: auth.userId,
            actorName: `${employee.firstName} ${employee.lastName}`,
            reason: 'Employee started filling profile sections',
          });
        } catch {
          // Non-fatal
        }
      }

      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_PROFILE_DRAFT_SAVED',
        module: 'employees',
        details: `Draft saved for section "${sectionName}"`,
        targetEmployeeId: employee.id,
        section: sectionKey,
      });

      return NextResponse.json({ ok: true, status, message: 'Draft saved' });
    }

    if (action === 'submit') {
      // BUG_366 — server-side mirror of the wizard's mandatory-field
      // validation. A section can never be marked submitted with empty
      // mandatory fields, so Review & Submit statuses (BUG_367) stay honest.
      const fieldErrors = validateSectionData(sectionKey, (data || {}) as Record<string, any>);
      if (Object.keys(fieldErrors).length > 0) {
        return NextResponse.json({
          error: 'Please fill all the highlighted mandatory fields before continuing.',
          fields: fieldErrors,
        }, { status: 400 });
      }

      // §5.4 — Submit the section for HR verification
      const status = 'submitted';
      // Fetch current to preserve previousData (§7.5 — retain previous submission)
      const existing = await db.employeeProfileSection.findUnique({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
      });

      const previousData = existing?.data
        ? JSON.stringify([...(JSON.parse(existing.previousData || '[]') as unknown[]), { version: existing.submissionVersion, data: JSON.parse(existing.data), submittedAt: existing.submittedAt }])
        : JSON.stringify([]);

      const newVersion = (existing?.submissionVersion || 0) + 1;

      // LIVE BUG (joiner stuck at final submit): only the DRAFT branch moved
      // the lifecycle forward. A joiner who fills every section and clicks
      // "Save & Continue" (action: 'submit') straight through NEVER passes
      // through profile_in_progress — the final /submit then fails with
      // "Invalid lifecycle transition: invitation_sent →
      // submitted_for_verification" and the joiner is stuck forever. Move
      // the lifecycle forward on submit too, exactly like the draft branch.
      if (employee.lifecycleStatus === 'pending_joining' || employee.lifecycleStatus === 'invitation_sent' || !employee.lifecycleStatus) {
        try {
          await transitionLifecycle(db, employee.id, 'profile_in_progress', {
            actorUserId: auth.userId,
            actorName: `${employee.firstName} ${employee.lastName}`,
            reason: 'Employee submitted an onboarding section',
          });
        } catch {
          // Non-fatal — the section itself was validated and will be saved.
        }
      }

      await db.employeeProfileSection.upsert({
        where: { employeeId_sectionKey: { employeeId: employee.id, sectionKey } },
        create: {
          employeeId: employee.id,
          sectionKey,
          sectionName,
          status,
          data: dataJson,
          previousData,
          submittedAt: now,
          submissionVersion: newVersion,
        },
        update: {
          status,
          data: dataJson,
          previousData,
          submittedAt: now,
          submissionVersion: newVersion,
          // Clear any prior correction remarks when resubmitting
          remarks: null,
        },
      });

      // BUG_378 — write the employee-entered values through to the Employee
      // record so they appear in My Profile immediately. HR-owned columns
      // are never touched here; the write-back only fills employee fields.
      try {
        const patch = buildEmployeeWriteBack(sectionKey, (data || {}) as Record<string, any>);
        if (patch && Object.keys(patch).length) {
          await db.employee.update({ where: { id: employee.id }, data: patch });
        }
      } catch (e) {
        // Non-fatal: the section JSON is the source of truth for the wizard.
        console.warn('[onboarding-portal/sections POST] write-back skipped:', e instanceof Error ? e.message : e);
      }

      // RAW-column write-back (2026-12-21) — current address, experience &
      // education summaries and statutory ids live in runtime extra columns
      // that Prisma cannot update (P2009). Without this the HR-side employee
      // detail page showed '—' for everything the joiner filled in those
      // sections even after approval.
      try {
        const extraPatch = buildEmployeeExtraWriteBack(sectionKey, (data || {}) as Record<string, any>);
        const pairs = Object.entries(extraPatch).filter(([k]) => (EXTRA_PROFILE_KEYS as readonly string[]).includes(k));
        if (pairs.length) {
          await ensureEmployeeProfileColumns(db);
          const sets = pairs.map(([col], i) => `"${col}" = $${i + 1}`).join(', ');
          const params: unknown[] = pairs.map(([, val]) => val);
          params.push(employee.id);
          await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets} WHERE "id" = $${params.length}`, ...params);
        }
      } catch (e) {
        // Non-fatal: the section JSON remains the source of truth.
        console.warn('[onboarding-portal/sections POST] raw write-back skipped:', e instanceof Error ? e.message : e);
      }

      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_PROFILE_SECTION_SUBMITTED',
        module: 'employees',
        details: `Section "${sectionName}" submitted for verification (v${newVersion})`,
        targetEmployeeId: employee.id,
        section: sectionKey,
      });

      return NextResponse.json({ ok: true, status, message: 'Section submitted for verification' });
    }

    return NextResponse.json({ error: 'Invalid action. Use "draft" or "submit".' }, { status: 400 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/sections POST] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
