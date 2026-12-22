/**
 * §6 / §14 — HR Onboarding Tracker API
 *
 *   GET   /api/employees/onboarding-tracker
 *         Returns employees in onboarding lifecycle stages with their
 *         section verification status, so HR can verify / send-back / activate.
 *
 *   PATCH /api/employees/onboarding-tracker
 *         Legacy single-action endpoint — kept for back-compat.
 *         For section verification use PATCH /api/employees/section-verification
 *         For activation use PATCH /api/employees/activation/[id]
 *
 * Lifecycle stages (§12.1):
 *   pending_joining | invitation_sent | profile_in_progress |
 *   submitted_for_verification | verification_in_progress |
 *   needs_correction | resubmitted | pending_approval | active
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { PROFILE_SECTIONS, LIFECYCLE_STATUS_LABELS, type LifecycleStatus } from '@/lib/employee-lifecycle';
import { getTokenFromHeaders } from '@/lib/auth';
import { employeeIdsWithStoredPhoto, employeePhotoApiPath } from '@/lib/profile-photo';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// Onboarding-relevant lifecycle statuses (excludes 'draft' and 'exited')
const ONBOARDING_STATUSES: LifecycleStatus[] = [
  'pending_joining',
  'invitation_sent',
  'profile_in_progress',
  'submitted_for_verification',
  'verification_in_progress',
  'needs_correction',
  'resubmitted',
  'pending_approval',
  'active',
];

/**
 * GET /api/employees/onboarding-tracker
 *   ?stage=pending_joining|invitation_sent|profile_in_progress|submitted|needs_correction|pending_approval|active
 */
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const { searchParams } = new URL(request.url);
    const stage = searchParams.get('stage');

    // Build the where clause — filter by lifecycleStatus
    let lifecycleFilter: string[] = [];
    if (stage === 'pending_joining') lifecycleFilter = ['pending_joining'];
    else if (stage === 'invitation_sent') lifecycleFilter = ['invitation_sent'];
    else if (stage === 'profile_in_progress') lifecycleFilter = ['profile_in_progress'];
    else if (stage === 'submitted') lifecycleFilter = ['submitted_for_verification', 'verification_in_progress'];
    else if (stage === 'needs_correction') lifecycleFilter = ['needs_correction', 'resubmitted'];
    else if (stage === 'pending_approval') lifecycleFilter = ['pending_approval'];
    else if (stage === 'active') lifecycleFilter = ['active'];
    else lifecycleFilter = ONBOARDING_STATUSES as string[];

    // Fetch employees in onboarding lifecycle stages
    let employees: any[] = [];
    try {
      employees = await db.employee.findMany({
        where: {
          lifecycleStatus: { in: lifecycleFilter },
        },
        include: {
          department: { select: { name: true } },
          designation: { select: { title: true, name: true } },
          branch: { select: { name: true } },
          reportingManager: { select: { id: true, firstName: true, lastName: true } },
          user: { select: { role: true, email: true } },
        },
        orderBy: { dateOfJoining: 'desc' },
        take: 200,
      });
    } catch {
      // Fallback to raw SQL if schema drift
      try {
        const placeholders = lifecycleFilter.map((_, i) => `$${i + 1}`).join(',');
        employees = await db.$queryRawUnsafe(
          `SELECT e.*, d."name" as dept_name, des."title" as desig_title,
                  b."name" as branch_name,
                  rm."firstName" as mgr_first, rm."lastName" as mgr_last,
                  u."role" as user_role, u."email" as user_email
           FROM "Employee" e
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" des ON des."id" = e."designationId"
           LEFT JOIN "Branch" b ON b."id" = e."branchId"
           LEFT JOIN "Employee" rm ON rm."id" = e."reportingManagerId"
           LEFT JOIN "User" u ON u."id" = e."userId"
           WHERE e."lifecycleStatus" IN (${placeholders})
           ORDER BY e."dateOfJoining" DESC LIMIT 200`,
          ...lifecycleFilter,
        ) as any[];
      } catch {
        // If lifecycleStatus column doesn't exist yet, fall back to employeeStatus
        try {
          employees = await db.employee.findMany({
            where: {
              OR: [
                { employeeStatus: 'pending_joining' },
                { employeeStatus: 'probation' },
              ],
            },
            include: {
              department: { select: { name: true } },
              designation: { select: { title: true, name: true } },
              branch: { select: { name: true } },
              reportingManager: { select: { id: true, firstName: true, lastName: true } },
              user: { select: { role: true, email: true } },
            },
            orderBy: { dateOfJoining: 'desc' },
            take: 200,
          });
        } catch {
          employees = [];
        }
      }
    }

    // For each employee, fetch their section verification summary
    const employeeIds = employees.map((e: any) => e.id);
    let sectionSummaries: Record<string, any[]> = {};
    if (employeeIds.length > 0) {
      try {
        const sections = await db.employeeProfileSection.findMany({
          where: { employeeId: { in: employeeIds } },
          select: {
            employeeId: true,
            sectionKey: true,
            sectionName: true,
            status: true,
            submittedAt: true,
            verifiedAt: true,
            verifiedByName: true,
            remarks: true,
            submissionVersion: true,
          },
        });
        for (const s of sections) {
          if (!sectionSummaries[s.employeeId]) sectionSummaries[s.employeeId] = [];
          sectionSummaries[s.employeeId].push(s);
        }
      } catch {
        // table might not exist yet — non-fatal
      }
    }

    // Map to the joiner format expected by the UI
    // Photo URLs (bug-sheet request: show the real profile pic wherever the
    // joiner appears) + HR approval flag (flag 0/1).
    let photoMap = new Set<string>();
    try {
      photoMap = await employeeIdsWithStoredPhoto(db as any, employees.map((e: any) => e.id));
    } catch { /* non-fatal — fall back to initials avatars */ }
    const reqToken = getTokenFromHeaders(request);
    const joiners = employees.map((e: any) => {
      const dept = e.department?.name || e.dept_name || '—';
      const desig = e.designation?.title || e.designation?.name || e.desig_title || '—';
      const branch = e.branch?.name || e.branch_name || '—';
      const mgr = e.reportingManager
        ? `${e.reportingManager.firstName || e.mgr_first || ''} ${e.reportingManager.lastName || e.mgr_last || ''}`.trim()
        : '—';
      const lifecycleStatus = (e.lifecycleStatus || 'pending_joining') as LifecycleStatus;
      const sections = sectionSummaries[e.id] || [];

      // Compute section summary
      const verifiedCount = sections.filter((s: any) => s.status === 'verified').length;
      const submittedCount = sections.filter((s: any) => ['submitted', 'under_review', 'verified'].includes(s.status)).length;
      const needsCorrectionCount = sections.filter((s: any) => s.status === 'needs_correction').length;
      const completionPct = sections.length > 0
        ? Math.round((submittedCount / PROFILE_SECTIONS.length) * 100)
        : 0;

      return {
        id: e.id,
        employeeId: e.employeeId || e.id,
        name: `${e.firstName || ''} ${e.lastName || ''}`.trim() || 'Employee',
        firstName: e.firstName,
        lastName: e.lastName,
        email: e.email,
        personalEmail: e.personalEmail,
        photoUrl: photoMap.has(e.id) ? employeePhotoApiPath(e.id, request.url, reqToken) : null,
        hrApproved: e.hrApproved === true,
        desig,
        dept,
        branch,
        mgr,
        type: e.employeeType || 'full_time',
        doj: e.dateOfJoining,
        invited: e.credentialsInvitedAt ? new Date(e.credentialsInvitedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '—',
        lifecycleStatus,
        lifecycleLabel: LIFECYCLE_STATUS_LABELS[lifecycleStatus] || lifecycleStatus,
        activatedAt: e.activatedAt || null,
        onboardingCompletedAt: e.onboardingCompletedAt || null,
        // Section summary
        sections: sections.map((s: any) => ({
          sectionKey: s.sectionKey,
          sectionName: s.sectionName,
          status: s.status,
          submittedAt: s.submittedAt,
          verifiedAt: s.verifiedAt,
          verifiedByName: s.verifiedByName,
          remarks: s.remarks,
          submissionVersion: s.submissionVersion,
        })),
        sectionSummary: {
          total: PROFILE_SECTIONS.length,
          verified: verifiedCount,
          submitted: submittedCount,
          needsCorrection: needsCorrectionCount,
          notStarted: PROFILE_SECTIONS.length - sections.length,
          completionPercentage: completionPct,
        },
        // Legacy fields for back-compat with older UI code
        stage: lifecycleStatus,
        pct: completionPct,
        submitted: e.updatedAt ? new Date(e.updatedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '',
        role: e.user?.role || e.user_role || 'employee',
      };
    });

    return NextResponse.json({ joiners, total: joiners.length }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[OnboardingTracker GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * PATCH /api/employees/onboarding-tracker
 *   Legacy single-action endpoint. Most actions are now handled by dedicated
 *   endpoints, but we keep this for back-compat with older UI code that calls
 *   it with { action: 'activate' | 'resubmit' | ... }.
 *
 *   { employeeId, action, comments? }
 *   action: 'activate' | 'resubmit'
 */
export async function PATCH(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const body = await request.json();
    const { employeeId, action, comments } = body;
    if (!employeeId || !action) {
      return NextResponse.json({ error: 'employeeId and action are required' }, { status: 400, headers: corsHeaders() });
    }

    // Delegate to the lifecycle library for the two remaining actions
    const { transitionLifecycle, writeAuditLog } = await import('@/lib/employee-lifecycle');

    if (action === 'activate') {
      // Direct activate — only for admin/HR (shortcut for seeded employees)
      if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'super_admin'].includes(auth.role)) {
        return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403, headers: corsHeaders() });
      }
      // BUG_454 — an Active employee must have the mandatory Branch / Work
      // Location and Reporting Manager set (QA: Active rows with '—' manager).
      try {
        const empRow = await db.employee.findUnique({
          where: { id: employeeId },
          select: { branchId: true, reportingManagerId: true, firstName: true, lastName: true },
        });
        if (empRow && (!empRow.branchId || !empRow.reportingManagerId)) {
          const missing = [!empRow.branchId ? 'Branch / Work Location' : null, !empRow.reportingManagerId ? 'Reporting Manager' : null].filter(Boolean).join(' and ');
          return NextResponse.json({
            error: `Cannot activate ${empRow.firstName || 'this employee'} — set the mandatory ${missing} on the employee record first (Edit Employee).`,
          }, { status: 400, headers: corsHeaders() });
        }
      } catch (e) {
        console.warn('[onboarding-tracker] activate guard failed (non-fatal):', e);
      }
      try {
        await transitionLifecycle(db, employeeId, 'active', {
          actorUserId: auth.userId,
          actorName: auth.email || null,
          reason: comments || 'Direct activation by HR',
        });
      } catch (e) {
        return NextResponse.json({ error: (e as Error).message }, { status: 400, headers: corsHeaders() });
      }
      await writeAuditLog(db, {
        userId: auth.userId,
        action: 'EMPLOYEE_ACTIVATION_DIRECT',
        module: 'employees',
        details: `Direct activation by HR${comments ? ` · ${comments}` : ''}`,
        targetEmployeeId: employeeId,
        reason: comments || null,
        approvalStatus: 'approved',
      });
      return NextResponse.json({ message: 'Employee activated', employeeId, newStatus: 'active' }, { headers: corsHeaders() });
    }

    if (action === 'resubmit') {
      // Employee resubmitted after correction — handled by section-verification
      try {
        await transitionLifecycle(db, employeeId, 'resubmitted', {
          actorUserId: auth.userId,
          actorName: auth.email || null,
          reason: 'Resubmitted after correction',
        });
      } catch {
        // Non-fatal
      }
      return NextResponse.json({ message: 'Marked as resubmitted', employeeId }, { headers: corsHeaders() });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}. Use /api/employees/section-verification or /api/employees/activation/[id] instead.` }, { status: 400, headers: corsHeaders() });
  } catch (error) {
    console.error('[OnboardingTracker PATCH] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
