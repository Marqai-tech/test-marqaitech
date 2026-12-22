import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import {
  PROFILE_SECTIONS,
  SECTION_KEY_TO_NAME,
  applySectionAction,
  transitionLifecycle,
  allSectionsVerified,
  writeAuditLog,
  createActivationApprovalChain,
  type SectionAction,
} from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';

// §6.1 — HR verifies / needs-correction / send-back a single section
export async function PATCH(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    // Only HR/admin/manager roles can verify sections
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'manager', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const body = await request.json();
    const {
      employeeId,
      sectionKey,
      action,
      remarks,
      actorName,
    } = body as {
      employeeId: string;
      sectionKey: string;
      action: SectionAction;
      remarks?: string;
      actorName?: string;
    };

    if (!employeeId || !sectionKey || !action) {
      return NextResponse.json({ error: 'Missing required fields: employeeId, sectionKey, action' }, { status: 400 });
    }
    if (!SECTION_KEY_TO_NAME[sectionKey]) {
      return NextResponse.json({ error: 'Invalid sectionKey' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    // §7.3 — mandatory remarks for correction actions
    if ((action === 'needs_correction' || action === 'send_back' || action === 'return_all') && !remarks?.trim()) {
      return NextResponse.json(
        { error: 'Correction remarks are mandatory for needs_correction / send_back / return_all actions (§7.3)' },
        { status: 400 }
      );
    }

    // §6.2 — verify_all / return_all fan out across every employee-filled
    // section. BUG_415: the old code first applied the action to the anchor
    // section (often 'overview', which has no DB row) and threw
    // "Profile section overview not found"; the fan-out also verified even
    // not_started rows. Now: no anchor write for *_all, and the fan-out only
    // touches employee-filled sections with a meaningful status.
    const EMPLOYEE_SECTION_KEYS = [
      'personal', 'address', 'bank', 'emergency', 'family', 'overseas',
      'experience', 'documents',
    ];
    if (action === 'verify_all' || action === 'return_all') {
      const sections = await db.employeeProfileSection.findMany({
        where: { employeeId, sectionKey: { in: EMPLOYEE_SECTION_KEYS } },
        select: { sectionKey: true, status: true },
      });
      for (const s of sections) {
        if (
          action === 'verify_all' &&
          ['submitted', 'under_review', 'needs_correction', 'resubmitted'].includes(s.status)
        ) {
          await applySectionAction(db, employeeId, s.sectionKey, 'verify', {
            remarks: remarks || null,
            actorUserId: auth.userId,
            actorName: actorName || auth.email || null,
            actorRole: auth.role,
          });
        }
        if (action === 'return_all' && s.status !== 'not_started') {
          await applySectionAction(db, employeeId, s.sectionKey, 'send_back', {
            remarks: remarks || null,
            actorUserId: auth.userId,
            actorName: actorName || auth.email || null,
            actorRole: auth.role,
          });
        }
      }
    } else {
      await applySectionAction(db, employeeId, sectionKey, action, {
        remarks: remarks || null,
        actorUserId: auth.userId,
        actorName: actorName || auth.email || null,
        actorRole: auth.role,
      });
    }

    // §7 — if any section was sent back for correction, move employee lifecycle to needs_correction
    if (action === 'needs_correction' || action === 'send_back' || action === 'return_all') {
      try {
        await transitionLifecycle(db, employeeId, 'needs_correction', {
          actorUserId: auth.userId,
          actorName: actorName || auth.email || null,
          reason: `Section "${SECTION_KEY_TO_NAME[sectionKey]}" returned for correction`,
          remarks: remarks || null,
        });
      } catch {
        // Non-fatal — employee might already be in needs_correction
      }
    }

    // §6.1 — if a section was verified, check if ALL sections are now verified → move to pending_approval
    if (action === 'verify' || action === 'verify_all') {
      const allVerified = await allSectionsVerified(db, employeeId);
      if (allVerified) {
        // Create the activation approval chain + transition to pending_approval
        if (auth.tenantId) {
          await createActivationApprovalChain(db, employeeId, auth.tenantId);
        }
        try {
          await transitionLifecycle(db, employeeId, 'pending_approval', {
            actorUserId: auth.userId,
            actorName: actorName || auth.email || null,
            reason: 'All profile sections verified — moving to activation approval',
          });
        } catch {
          // Non-fatal
        }
      }
    }

    await writeAuditLog(db, {
      userId: auth.userId,
      action: `HR_SECTION_${action.toUpperCase()}`,
      module: 'employees',
      details: `HR ${action} on section "${SECTION_KEY_TO_NAME[sectionKey]}"`,
      targetEmployeeId: employeeId,
      section: sectionKey,
      reason: remarks || null,
    });

    return NextResponse.json({ ok: true, message: `Section ${action} applied` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[section-verification PATCH] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// §6 — HR fetches all section verification history for an employee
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

    const [sections, history, employee] = await Promise.all([
      db.employeeProfileSection.findMany({
        where: { employeeId },
        orderBy: { sectionKey: 'asc' },
      }),
      db.employeeSectionVerification.findMany({
        where: { employeeId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      db.employee.findUnique({
        where: { id: employeeId },
        select: { id: true, employeeId: true, firstName: true, lastName: true, lifecycleStatus: true },
      }),
    ]);

    return NextResponse.json({
      employee,
      sections: sections.map((s) => ({
        ...s,
        data: s.data ? JSON.parse(s.data) : null,
        previousData: s.previousData ? JSON.parse(s.previousData) : null,
      })),
      history,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[section-verification GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
