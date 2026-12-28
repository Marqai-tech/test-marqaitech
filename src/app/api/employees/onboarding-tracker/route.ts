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
import type { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { LIFECYCLE_STATUS_LABELS, type LifecycleStatus } from '@/lib/employee-lifecycle';
import { getTokenFromHeaders } from '@/lib/auth';
import { employeeIdsWithStoredPhoto, employeePhotoApiPath } from '@/lib/profile-photo';
// BUG_422/454 — activation gate computed from EmployeeProfileSection rows.
import {
  EMPLOYEE_SECTION_KEYS,
  employeeSectionName,
  pendingActivationSections,
  describePendingSections,
} from '../_lib/activation-gate';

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

/** Raw-SQL fallback shape (snake_case aliases). The Prisma path returns the
 *  relations; both are normalised into the joiner payload below. */
type TrackerEmployeeRow = {
  id: string;
  employeeId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  personalEmail?: string | null;
  phone?: string | null;
  lifecycleStatus?: string | null;
  employeeType?: string | null;
  dateOfJoining?: Date | string | null;
  credentialsInvitedAt?: Date | string | null;
  hrApproved?: boolean | null;
  activatedAt?: Date | string | null;
  onboardingCompletedAt?: Date | string | null;
  updatedAt?: Date | string | null;
  department?: { name: string } | null;
  designation?: { title?: string | null; name?: string | null } | null;
  branch?: { name: string } | null;
  reportingManager?: { firstName?: string | null; lastName?: string | null } | null;
  user?: { role?: string | null } | null;
  createdAt?: Date | string | null;
  // raw-SQL aliases
  dept_name?: string | null;
  desig_title?: string | null;
  branch_name?: string | null;
  mgr_first?: string | null;
  mgr_last?: string | null;
  user_role?: string | null;
};

type SectionSummaryRow = {
  employeeId: string;
  sectionKey: string;
  sectionName: string;
  status: string;
  submittedAt: Date | null;
  verifiedAt: Date | null;
  verifiedByName: string | null;
  remarks: string | null;
  submissionVersion: number;
};

/** Minimal query surface employeeIdsWithStoredPhoto() needs. */
type RawQueryDb = { $queryRawUnsafe: (sql: string, ...values: unknown[]) => Promise<unknown> };

// ─── BUG_428 — duplicate joiners ────────────────────────────────────────────
// Add Employee and the bulk-import validator BLOCK new duplicates (same mobile,
// personal email or first + last name), but rows that were created before that
// guard (QA: 'Rhea Kapoor' as MARQ-005 and MARQ-006) must still be surfaced.
// Every joiner is compared against the other onboarding joiners and against
// any employee sharing a mobile (digits only, +91 / 0 / 91 variants), an email
// (official or personal, case-insensitive) or a first + last name.
export type DuplicateMatch = {
  /** DB id of the other record — the detail page links to it. */
  id: string;
  employeeId: string;
  name: string;
  field: 'mobile' | 'email' | 'name';
  lifecycleStatus: string;
};

/** All spellings of one mobile that should count as the same number. */
function phoneVariants(raw: string | null | undefined): string[] {
  const text = (raw || '').trim();
  if (!text) return [];
  const digits = text.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  if (local.length === 10) return [local, `+91${local}`, `91${local}`, `0${local}`];
  return [text];
}

const emailsOf = (e: { email?: string | null; personalEmail?: string | null }): string[] =>
  [e.email, e.personalEmail]
    .map((m) => (m || '').trim().toLowerCase())
    .filter((m) => m !== '');

const nameKeyOf = (e: { firstName?: string | null; lastName?: string | null }): string | null => {
  const f = (e.firstName || '').trim().toLowerCase();
  const l = (e.lastName || '').trim().toLowerCase();
  return f && l ? `name:${f}\u0000${l}` : null;
};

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
    // BUG_416/469 — the detail page (/employees/onboarding-tracker/[id])
    // loads ONE joiner's header data here; it bypasses the lifecycle filter so
    // an employee that left onboarding (e.g. exited) still resolves.
    const onlyEmployeeId = searchParams.get('employeeId');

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
    let employees: TrackerEmployeeRow[] = [];
    try {
      employees = await db.employee.findMany({
        where: onlyEmployeeId
          ? { id: onlyEmployeeId }
          : { lifecycleStatus: { in: lifecycleFilter } },
        include: {
          department: { select: { name: true } },
          // Designation has no `name` column — selecting it threw a Prisma
          // validation error and silently forced the raw-SQL fallback below.
          designation: { select: { title: true } },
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
        if (onlyEmployeeId) {
          employees = await db.$queryRawUnsafe<TrackerEmployeeRow[]>(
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
             WHERE e."id" = $1 LIMIT 1`,
            onlyEmployeeId,
          );
        } else {
          const placeholders = lifecycleFilter.map((_, i) => `$${i + 1}`).join(',');
          employees = await db.$queryRawUnsafe<TrackerEmployeeRow[]>(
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
          );
        }
      } catch {
        // If lifecycleStatus column doesn't exist yet, fall back to employeeStatus
        try {
          employees = await db.employee.findMany({
            where: onlyEmployeeId
              ? { id: onlyEmployeeId }
              : { OR: [
                { employeeStatus: 'pending_joining' },
                { employeeStatus: 'probation' },
              ] },
            include: {
              department: { select: { name: true } },
              designation: { select: { title: true } },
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

    // BUG_428 — duplicate joiners (same mobile / email / name). One query
    // pulls every OTHER onboarding joiner plus any employee that shares a
    // key with one of the listed rows; the index below then resolves the
    // earliest record for each key as the "original" the joiner duplicates.
    const duplicateOf = await resolveDuplicates(db, employees, lifecycleFilter);

    // For each employee, fetch their section verification summary
    const employeeIds = employees.map((e) => e.id);
    const sectionSummaries = new Map<string, SectionSummaryRow[]>();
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
          const list = sectionSummaries.get(s.employeeId) || [];
          list.push(s);
          sectionSummaries.set(s.employeeId, list);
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
      photoMap = await employeeIdsWithStoredPhoto(db as unknown as RawQueryDb, employeeIds);
    } catch { /* non-fatal — fall back to initials avatars */ }
    const reqToken = getTokenFromHeaders(request);
    const joiners = employees.map((e) => {
      const dept = e.department?.name || e.dept_name || '—';
      const desig = e.designation?.title || e.designation?.name || e.desig_title || '—';
      const branch = e.branch?.name || e.branch_name || '—';
      const mgr = e.reportingManager
        ? `${e.reportingManager.firstName || e.mgr_first || ''} ${e.reportingManager.lastName || e.mgr_last || ''}`.trim()
        : '—';
      const lifecycleStatus = (e.lifecycleStatus || 'pending_joining') as LifecycleStatus;
      const sections = sectionSummaries.get(e.id) || [];

      // Only the 8 employee-filled sections count (BUG_474 — the summary used the
      // full 15-key PROFILE_SECTIONS list, so denominators never matched the UI).
      const employeeRows = sections.filter((s) => EMPLOYEE_SECTION_KEYS.includes(s.sectionKey));
      const verifiedCount = employeeRows.filter((s) => s.status === 'verified').length;
      const submittedCount = employeeRows.filter((s) => ['submitted', 'under_review', 'verified'].includes(s.status)).length;
      const needsCorrectionCount = employeeRows.filter((s) => s.status === 'needs_correction').length;
      const completionPct = Math.round((submittedCount / EMPLOYEE_SECTION_KEYS.length) * 100);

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
        // BUG_428 — non-null when another record shares this joiner's mobile,
        // email or first + last name (list + detail page render a flag).
        duplicateOf: duplicateOf.get(e.id) || null,
        activatedAt: e.activatedAt || null,
        onboardingCompletedAt: e.onboardingCompletedAt || null,
        // Section summary
        // Only employee-filled sections are listed (HR-owned / legacy rows are not
        // part of tracker verification — BUG_418/419).
        sections: employeeRows.map((s) => ({
          sectionKey: s.sectionKey,
          sectionName: s.sectionName || employeeSectionName(s.sectionKey),
          status: s.status,
          submittedAt: s.submittedAt,
          verifiedAt: s.verifiedAt,
          verifiedByName: s.verifiedByName,
          remarks: s.remarks,
          submissionVersion: s.submissionVersion,
        })),
        sectionSummary: {
          total: EMPLOYEE_SECTION_KEYS.length,
          verified: verifiedCount,
          submitted: submittedCount,
          needsCorrection: needsCorrectionCount,
          notStarted: EMPLOYEE_SECTION_KEYS.length - employeeRows.length,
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
 * BUG_428 — earliest other record per joiner sharing a mobile (digits), an
 * email (official or personal) or a first + last name. Never fails the list:
 * any lookup error simply leaves every joiner unflagged.
 */
async function resolveDuplicates(
  db: Awaited<ReturnType<typeof getDb>>,
  employees: TrackerEmployeeRow[],
  lifecycleFilter: string[],
): Promise<Map<string, DuplicateMatch>> {
  const out = new Map<string, DuplicateMatch>();
  if (employees.length === 0) return out;
  type Candidate = {
    id: string;
    employeeId: string | null;
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    personalEmail: string | null;
    phone: string | null;
    lifecycleStatus: string | null;
    createdAt: Date;
  };
  const phones = new Set<string>();
  const emails = new Set<string>();
  const firstNames = new Set<string>();
  const lastNames = new Set<string>();
  for (const e of employees) {
    for (const p of phoneVariants(e.phone)) phones.add(p);
    for (const m of emailsOf(e)) emails.add(m);
    const f = (e.firstName || '').trim();
    const l = (e.lastName || '').trim();
    if (f) firstNames.add(f);
    if (l) lastNames.add(l);
  }
  const conditions: Prisma.EmployeeWhereInput[] = [{ lifecycleStatus: { in: lifecycleFilter } }];
  if (phones.size) conditions.push({ phone: { in: [...phones] } });
  if (emails.size) {
    conditions.push(
      { email: { in: [...emails], mode: 'insensitive' } },
      { personalEmail: { in: [...emails], mode: 'insensitive' } },
    );
  }
  if (firstNames.size && lastNames.size) {
    conditions.push(
      { firstName: { in: [...firstNames], mode: 'insensitive' }, lastName: { in: [...lastNames], mode: 'insensitive' } },
    );
  }
  let candidates: Candidate[];
  try {
    candidates = await db.employee.findMany({
      where: { OR: conditions },
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        email: true,
        personalEmail: true,
        phone: true,
        lifecycleStatus: true,
        createdAt: true,
      },
      take: 2000,
    });
  } catch {
    return out;
  }

  // key → every record sharing it.
  const index = new Map<string, Candidate[]>();
  const push = (key: string, c: Candidate) => {
    const list = index.get(key) || [];
    list.push(c);
    index.set(key, list);
  };
  for (const c of candidates) {
    for (const p of phoneVariants(c.phone)) push(`mobile:${p}`, c);
    for (const m of emailsOf(c)) push(`email:${m}`, c);
    const nk = nameKeyOf(c);
    if (nk) push(nk, c);
  }
  const keysOf = (e: TrackerEmployeeRow): [string, DuplicateMatch['field']][] => {
    const keys: [string, DuplicateMatch['field']][] = [];
    for (const p of phoneVariants(e.phone)) keys.push([`mobile:${p}`, 'mobile']);
    for (const m of emailsOf(e)) keys.push([`email:${m}`, 'email']);
    const nk = nameKeyOf(e);
    if (nk) keys.push([nk, 'name']);
    return keys;
  };
  for (const e of employees) {
    let best: { match: DuplicateMatch; createdAt: Date } | null = null;
    for (const [key, field] of keysOf(e)) {
      for (const other of index.get(key) || []) {
        if (other.id === e.id) continue;
        const createdAt = other.createdAt;
        if (!best || createdAt < best.createdAt) {
          best = {
            createdAt,
            match: {
              id: other.id,
              employeeId: other.employeeId || other.id,
              name: `${other.firstName || ''} ${other.lastName || ''}`.trim() || 'Employee',
              field,
              lifecycleStatus: other.lifecycleStatus || 'active',
            },
          };
        }
      }
    }
    if (best) out.set(e.id, best.match);
  }
  return out;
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
      // ─── Dynamic approver gate (Employees > Approval Config) ───
      // When HR configured an Employee Activation workflow, the resolved
      // approvers of its tiers (or the super_admin/tenant_admin/ceo override
      // audience) replace the static HR-role shortcut — assignment is per
      // request type, exactly like termination / resignation / transfer.
      let activationConfigured = false;
      try {
        const { loadActiveWorkflowTiers } = await import('@/lib/approvalScopes');
        const { resolveTierApprovers } = await import('@/lib/approverResolve');
        const wfTiers = await loadActiveWorkflowTiers(db as unknown as Record<string, unknown>, auth.tenantId, 'employee_activation');
        if (wfTiers && wfTiers.length) {
          activationConfigured = true;
          const overrideAudience = ['super_admin', 'tenant_admin', 'ceo'].includes(auth.role);
          if (!overrideAudience) {
            const allowedUserIds = new Set<string>();
            for (const tier of wfTiers) {
              try {
                const resolved = await resolveTierApprovers(db as unknown as Record<string, unknown>, tier, employeeId);
                for (const uid of resolved.userIds || []) allowedUserIds.add(uid);
              } catch { /* skip unresolvable tier */ }
            }
            if (!allowedUserIds.has(auth.userId)) {
              return NextResponse.json({ error: 'Forbidden — you are not an assigned approver in the Employee Activation workflow. Ask HR to add you under Employees > Approval Config.' }, { status: 403, headers: corsHeaders() });
            }
          }
        }
      } catch (e) {
        console.warn('[onboarding-tracker] activation workflow gate failed (non-fatal, legacy role path):', e);
      }
      // BUG_513 — honest gate: when no Employee Activation workflow is
      // configured (or it is saved as Draft) activation is refused instead of
      // falling back to the legacy admin/HR role shortcut. super_admin /
      // tenant_admin / ceo keep the direct-activation bypass above.
      if (!activationConfigured) {
        return NextResponse.json({ error: 'Activation workflow is not configured - set it up in Approval Workflow Settings' }, { status: 409, headers: corsHeaders() });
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
      // BUG_422/454 — activation is gated on profile verification. Computed
      // from EmployeeProfileSection rows directly: every employee section the
      // tenant requires must exist AND be 'verified' (allSectionsVerified()
      // only inspects rows that exist, so an untouched section passed).
      const pendingSections = await pendingActivationSections(db, employeeId, auth.tenantId);
      if (pendingSections.length > 0) {
        await writeAuditLog(db, {
          userId: auth.userId,
          action: 'EMPLOYEE_ACTIVATION_BLOCKED',
          module: 'employees',
          details: `Activation blocked — ${pendingSections.length} section(s) not verified: ${describePendingSections(pendingSections)}`,
          targetEmployeeId: employeeId,
          reason: comments || null,
        });
        return NextResponse.json({
          error: `Cannot activate — ${pendingSections.length} profile section${pendingSections.length === 1 ? ' is' : 's are'} not verified: ${describePendingSections(pendingSections)}. Verify ${pendingSections.length === 1 ? 'it' : 'them'} in the Onboarding Tracker first.`,
          code: 'SECTIONS_NOT_VERIFIED',
          pendingSections,
        }, { status: 400, headers: corsHeaders() });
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
