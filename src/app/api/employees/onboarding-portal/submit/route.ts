import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { transitionLifecycle, writeAuditLog, PROFILE_SECTIONS } from '@/lib/employee-lifecycle';
import { ensureSchemaSynced } from '@/lib/schema-sync';

// §5.4 — Employee submits the entire completed profile for HR verification.
// All sections must have been individually submitted first.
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

    // Check all 13 sections have been submitted at least once
    const sections = await db.employeeProfileSection.findMany({
      where: { employeeId: employee.id },
      select: { sectionKey: true, status: true, submittedAt: true },
    });

    const submittedSections = sections.filter((s) => s.submittedAt !== null);
    if (submittedSections.length < PROFILE_SECTIONS.length) {
      const missingKeys = PROFILE_SECTIONS.map((s) => s.key).filter(
        (k) => !submittedSections.some((s) => s.sectionKey === k)
      );
      return NextResponse.json({
        error: `Please submit all ${PROFILE_SECTIONS.length} sections before submitting for verification`,
        missingSections: missingKeys,
      }, { status: 400 });
    }

    // Transition to submitted_for_verification
    await transitionLifecycle(db, employee.id, 'submitted_for_verification', {
      actorUserId: auth.userId,
      actorName: `${employee.firstName} ${employee.lastName}`,
      reason: 'Employee submitted completed profile for HR verification',
    });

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
        activatedAt: true,
        onboardingCompletedAt: true,
        department: { select: { name: true } },
        designation: { select: { name: true } },
        reportingManager: { select: { firstName: true, lastName: true, email: true } },
      },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Employee record not found' }, { status: 404 });
    }

    const sections = await db.employeeProfileSection.findMany({
      where: { employeeId: employee.id },
      select: { sectionKey: true, status: true, remarks: true },
    });

    const active = employee.lifecycleStatus === 'active';
    const canAccessEss = active;

    return NextResponse.json({
      employee,
      active,
      canAccessEss,
      sections: sections.map((s) => ({ sectionKey: s.sectionKey, status: s.status, remarks: s.remarks })),
      lifecycleStatus: employee.lifecycleStatus || 'pending_joining',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[onboarding-portal/submit GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
