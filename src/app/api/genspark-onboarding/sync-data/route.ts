/**
 * GENSPARK ONBOARDING — sync-data endpoint.
 *
 * Feeds the Genspark Onboarding module with LIVE master data owned by other
 * modules (single source of truth — no re-entry):
 *
 *   • departments        ← Employee module (Department master, with HOD headId)
 *   • designations       ← Employee module (Designation master)
 *   • leavePolicies      ← Leave module → Leave Setup tab → Create Policy
 *                          (/api/policies?category=leave — Policy model)
 *   • attendancePolicies ← Attendance module → Policy Rules tab → Add Policy
 *                          (AttendancePolicyVersion model)
 *   • companyPolicies    ← all other active Policy rows (policy library sync)
 *   • managers           ← HODs (Department.headId) + managers (direct reports,
 *                          isManagement, manager-ish titles)
 *   • employees          ← active employees (buddy pool / point-of-contact)
 *   • itOwners / hrTeam  ← IT Admin role or IT department / HR department
 *   • joiners            ← PREBOARDING-COMPLETE employees only (offer accepted
 *                          → preboarding done → employee ID + account created).
 *                          These are the only people who enter Onboarding.
 *   • requisitions       ← Recruitment requisitions (open/approved/in_progress)
 *   • approvalWorkflow   ← dynamic approval workflow (Setting model) —
 *                          defaults to one tier: Tenant Admin
 *   • me                 ← the caller's own employee row (Issued-by etc.)
 *
 * Conventions mirror src/lib/genspark-onboarding-api.ts (Bearer token,
 * getDb(request) tenant routing, company scope). For scope-'all' roles
 * (hr_admin & friends) the ?companyId= query wins; when absent we fall
 * back to the caller's own Employee row so an admin without a company
 * switcher selection still gets their company's data instead of a
 * cross-company dump.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getTokenFromHeaders, verifyToken } from '@/lib/auth';
import { GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

const MANAGER_TITLE_RE = /manager|lead|head|director|supervisor|president|chief|\bvp\b/i;
const DEFAULT_APPROVAL_TIERS = [
  { tier: 1, approverType: 'tenant_admin', approverUserId: null, label: 'Tenant Admin' },
];

function full_name(first?: string | null, last?: string | null) {
  return [first, last].filter(Boolean).join(' ').trim();
}

export async function GET(req: NextRequest) {
  try {
    const db = await getDb(req);
    const token = getTokenFromHeaders(req);
    if (!token) return goErr('No token provided', 401);
    const decoded = (await verifyToken(token).catch(() => null)) as
      | { userId?: string; role?: string; tenantId?: string }
      | null;
    if (!decoded?.userId) return goErr('Invalid or expired token', 401);

    const { searchParams } = new URL(req.url);

    // ── Company scope ────────────────────────────────────────────────
    // 1. explicit ?companyId= (company switcher / effectiveCompanyId)
    // 2. caller's own Employee row (admin without a selection)
    // 3. null → unscoped (last-resort only)
    let companyId: string | null = searchParams.get('companyId') || null;
    let meEmployee: { id: string; name: string; employeeId: string | null } | null = null;
    if (!companyId) {
      const own = await db.employee
        .findFirst({
          where: { userId: decoded.userId, status: 'active' },
          select: { companyId: true, id: true, firstName: true, lastName: true, employeeId: true },
        })
        .catch(() => null);
      if (own) {
        companyId = own.companyId ?? null;
        meEmployee = { id: own.id, name: full_name(own.firstName, own.lastName), employeeId: own.employeeId };
      }
    } else {
      const own = await db.employee
        .findFirst({
          where: { userId: decoded.userId, status: 'active' },
          select: { id: true, firstName: true, lastName: true, employeeId: true },
        })
        .catch(() => null);
      if (own) meEmployee = { id: own.id, name: full_name(own.firstName, own.lastName), employeeId: own.employeeId };
    }
    const companyFilter = companyId ? { companyId } : {};

    // ── Parallel fetch of all sync sources ───────────────────────────
    const [
      departments,
      designations,
      leavePolicies,
      attendancePolicies,
      companyPolicies,
      employees,
      requisitions,
      approvalRow,
      roleRows,
    ] = await Promise.all([
      db.department
        .findMany({
          where: { status: 'active', ...companyFilter },
          orderBy: { name: 'asc' },
          select: { id: true, name: true, headId: true },
          take: 200,
        })
        .catch(() => []),
      db.designation
        .findMany({
          where: { status: 'active', department: { ...companyFilter } },
          orderBy: { title: 'asc' },
          select: { id: true, title: true, departmentId: true },
          take: 500,
        })
        .catch(() => []),
      db.policy
        .findMany({
          where: { category: 'leave', ...companyFilter },
          orderBy: [{ status: 'asc' }, { title: 'asc' }],
          select: { id: true, title: true, category: true, version: true, status: true, description: true, effectiveDate: true },
          take: 100,
        })
        .catch(() => []),
      db.attendancePolicyVersion
        .findMany({
          where: { status: 'active', ...companyFilter },
          orderBy: { createdAt: 'desc' },
          select: { id: true, name: true, policyCode: true, version: true, policyStatus: true, versionStatus: true, description: true, effectiveFrom: true },
          take: 100,
        })
        .catch(() => []),
      db.policy
        .findMany({
          where: { ...companyFilter, NOT: { category: 'leave' } },
          orderBy: [{ status: 'asc' }, { title: 'asc' }],
          select: { id: true, title: true, category: true, version: true, status: true, description: true, effectiveDate: true },
          take: 200,
        })
        .catch(() => []),
      db.employee
        .findMany({
          where: { status: 'active', ...companyFilter },
          orderBy: { firstName: 'asc' },
          select: {
            id: true, firstName: true, lastName: true, employeeId: true, userId: true,
            departmentId: true, designationId: true, isManagement: true, reportingManagerId: true,
            email: true, personalEmail: true, phone: true, dateOfJoining: true, employeeType: true,
            designation: { select: { title: true } },
            department: { select: { id: true, name: true } },
          },
          take: 800,
        })
        .catch(() => []),
      db.requisition
        .findMany({
          where: { status: { in: ['open', 'approved', 'in_progress'] }, ...companyFilter },
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, requisitionId: true, departmentId: true, designationId: true,
            numberOfOpenings: true, positionType: true, employmentType: true, status: true, approvalStatus: true,
            department: { select: { name: true } },
            designation: { select: { title: true } },
          },
          take: 150,
        })
        .catch(() => []),
      // Dynamic approval workflow (genspark-onboarding settings) — default: Tenant Admin ×1
      db.setting
        .findFirst({
          where: { category: 'genspark-onboarding', key: 'approvalWorkflow', companyId: companyId ?? null },
          select: { value: true, dataType: true },
        })
        .catch(() => null),
      // Role profiles (Company → Roles & Permissions) — the Role Profile
      // picker on Assets & IT → IT Provisioning sources these names.
      db.role
        .findMany({
          where: { status: 'active', OR: [{ companyId: null }, ...(companyId ? [{ companyId }] : [])] },
          orderBy: { level: 'asc' },
          select: { name: true, key: true },
          take: 60,
        })
        .catch(() => []),
    ]);

    // Departments: dedupe by name (same rule as /api/departments).
    const seen = new Set<string>();
    const deptNames = departments
      .filter((d) => {
        const key = (d.name || '').toLowerCase().trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((d) => d.name);

    // ── Managers: HODs (headId) ∪ direct-report managers ∪ isManagement ∪ title regex ──
    const headIds = new Set(departments.map((d) => d.headId).filter(Boolean) as string[]);
    let reporterIds: string[] = [];
    try {
      const grouped = await db.employee.groupBy({
        by: ['reportingManagerId'],
        where: { status: 'active', reportingManagerId: { not: null }, ...companyFilter },
        _count: { _all: true },
      });
      reporterIds = grouped.map((g) => g.reportingManagerId as string);
    } catch {
      reporterIds = [];
    }
    const managerIds = new Set<string>([...headIds, ...reporterIds]);
    const empRows = employees as Array<Record<string, any>>;
    const empById = new Map(empRows.map((e) => [e.id, e]));

    // Role lookup (IT Admin detection) for employees that have a user account.
    const userIds = empRows.map((e) => e.userId).filter(Boolean) as string[];
    const roleByUser = new Map<string, string>();
    if (userIds.length) {
      const users = await db.user
        .findMany({ where: { id: { in: userIds } }, select: { id: true, role: true } })
        .catch(() => [] as Array<{ id: string; role: string }>);
      users.forEach((u) => roleByUser.set(u.id, u.role));
    }

    const employeesOut = empRows.map((e) => ({
      id: e.id,
      name: full_name(e.firstName, e.lastName) || e.employeeId || 'Unknown',
      employeeId: e.employeeId,
      userId: e.userId,
      departmentId: e.departmentId,
      departmentName: e.department?.name || '',
      designation: e.designation?.title || '',
      title: e.designation?.title || '',
      email: e.email,
      personalEmail: e.personalEmail,
      phone: e.phone,
      dateOfJoining: e.dateOfJoining ? e.dateOfJoining.toISOString().slice(0, 10) : null,
      isHead: headIds.has(e.id),
      isManager: managerIds.has(e.id) || !!e.isManagement || MANAGER_TITLE_RE.test(e.designation?.title || ''),
      role: e.userId ? roleByUser.get(e.userId) || null : null,
    }));
    const managersOut = employeesOut
      .filter((e) => e.isManager)
      .map((e) => ({
        id: e.id, name: e.name, employeeId: e.employeeId, userId: e.userId,
        departmentId: e.departmentId, departmentName: e.departmentName,
        title: e.designation, isHead: e.isHead,
      }));
    const itOwnersOut = employeesOut.filter(
      (e) => e.role === 'it_admin' || /information technology|^it(\s|$|-| &)/i.test(e.departmentName || ''),
    );
    const hrTeamOut = employeesOut.filter((e) => /human resource|^hr(\s|$|-| &)/i.test(e.departmentName || ''));
    // Payroll owners — Finance/Payroll/Accounts team (feeds the Payroll Owner
    // field on Start Onboarding instead of the hardcoded prototype name)
    const payrollOwnersOut = employeesOut.filter(
      (e) => /finance|payroll|account/i.test(e.departmentName || '') || /payroll/i.test(e.designation || ''),
    );
    // De-duplicate owner pickers by name — duplicate Employee rows for the
    // same person must not produce duplicate dropdown options.
    const uniqByName = <T extends { name: string }>(arr: T[]) => Array.from(new Map(arr.map(x => [String(x.name || '').toLowerCase().trim(), x])).values());
    for (const list of [managersOut, itOwnersOut, hrTeamOut, payrollOwnersOut]) list.splice(0, list.length, ...uniqByName(list));

    // ── Joiners: ONLY preboarding-complete employees enter onboarding ──
    // Gate = PreboardingCandidate.employeeId is set (convert-to-employee ran:
    // offer accepted → documents + BGV done → employee ID + account created).
    let joinersOut: Array<Record<string, unknown>> = [];
    try {
      const pcs = await db.preboardingCandidate.findMany({
        where: { employeeId: { not: null } },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      });
      const empLinkIds = Array.from(new Set(pcs.map((p) => p.employeeId as string)));
      // Fetch by link id first, then filter by company scope IN CODE: a
      // preboarding-converted employee with companyId = NULL (legacy rows /
      // test flows) belongs to the tenant too — silently dropping it left the
      // Ready-to-Onboard queue empty even though the joiner exists.
      const linkedAll = empLinkIds.length
        ? await db.employee.findMany({
            where: { id: { in: empLinkIds } },
            select: {
              id: true, employeeId: true, firstName: true, lastName: true, email: true,
              personalEmail: true, phone: true, departmentId: true, designationId: true,
              dateOfJoining: true, employeeType: true, salary: true, userId: true, companyId: true,
              department: { select: { name: true } },
              designation: { select: { title: true } },
            },
          }).catch(() => [])
        : [];
      // NOTE: no company-scoping drop — the onboarding module is tenant-wide
      // (the state endpoint likewise lists onboardings across companies); the
      // ?companyId= context from the UI must not hide joiners whose Employee
      // row belongs to another company entity, or the Ready-to-Onboard queue
      // silently loses preboarding-complete joiners.
      const linked = linkedAll as Array<any>;
      const linkedById = new Map(linked.map((e: any) => [e.id, e]));
      joinersOut = pcs
        .map((p: any) => {
          const emp = linkedById.get(p.employeeId) as any;
          if (!emp) return null; // employee row missing — skip
          let portalEmail: string | null = null;
          let portalPhone: string | null = null;
          try {
            const pd = typeof p.portalDetails === 'string' ? JSON.parse(p.portalDetails || '{}') : p.portalDetails || {};
            portalEmail = pd?.personal?.email || pd?.personal?.personalEmail || null;
            portalPhone = pd?.personal?.mobileNumber || pd?.personal?.phone || null;
          } catch { /* portal details not parsed */ }
          return {
            id: p.id,
            name: p.candidateName || full_name(emp.firstName, emp.lastName),
            email: emp.personalEmail || p.candidateEmail || portalEmail || emp.email || '',
            phone: emp.phone || p.candidatePhone || portalPhone || '',
            employeeId: emp.employeeId,           // ← from preboarding (Marq###)
            employeeDbId: emp.id,
            departmentId: emp.departmentId,
            departmentName: emp.department?.name || '',
            designation: emp.designation?.title || '',
            doj: emp.dateOfJoining ? emp.dateOfJoining.toISOString().slice(0, 10) : (p.joiningDate ? p.joiningDate.toISOString().slice(0, 10) : null),
            requisitionId: p.requisitionId || null,
            preboardingStage: p.preboardingStage,
            status: p.status,
            salary: emp.salary ?? null,
            employeeType: emp.employeeType || 'full_time',
            portalEmail,
            portalPhone,
          };
        })
        .filter(Boolean);

      // ── Exclude joiners whose onboarding already started (Start Onboarding
      //    wizard created their OnboardingTask rows / set onboardingStatus) —
      //    they belong to the onboarding population now, not the queue. ──
      try {
        const allLinkIds = Array.from(new Set(joinersOut.map((j: any) => j.employeeDbId).filter(Boolean))) as string[];
        const started = new Set<string>();
        if (allLinkIds.length) {
          const taskRows = (await db.$queryRawUnsafe(
            `SELECT DISTINCT "employeeId" FROM "OnboardingTask" WHERE "employeeId" = ANY($1::text[])`,
            allLinkIds,
          ).catch(() => [])) as Array<{ employeeId: string }>;
          taskRows.forEach((r) => started.add(r.employeeId));
          const statusRows = (await db.$queryRawUnsafe(
            `SELECT "id" FROM "Employee" WHERE "id" = ANY($1::text[])
               AND COALESCE("onboardingStatus",'') <> ''`,
            allLinkIds,
          ).catch(() => [])) as Array<{ id: string }>;
          statusRows.forEach((r) => started.add(r.id));
        }
        if (started.size) joinersOut = joinersOut.filter((j: any) => !started.has(j.employeeDbId));
      } catch { /* queue stays as-is on failure */ }
    } catch (e) {
      console.error('[genspark-onboarding/sync-data] joiners fetch failed:', e);
    }

    // ── Work locations (Branch master — office names feed the Work Location
    //    dropdown on Start Onboarding instead of hardcoded prototype cities) ──
    let locations: string[] = [];
    try {
      const branchRows = await db.branch.findMany({
        where: { status: 'active' },
        select: { name: true, city: true },
        orderBy: { name: 'asc' },
        take: 50,
      });
      locations = [...new Set(branchRows.map((b) => b.name || b.city || '').filter(Boolean))] as string[];
    } catch { /* keep empty — client falls back to settings */ }

    // ── Companies (Company master — feeds the Company/Entity field so records
    //    stop carrying prototype names like "TechNova Solutions") ──
    let companies: string[] = [];
    try {
      const companyRows = await db.company.findMany({
        where: { status: 'active' },
        select: { name: true },
        orderBy: { name: 'asc' },
        take: 50,
      });
      companies = companyRows.map((c) => c.name).filter(Boolean) as string[];
    } catch { /* keep empty — client falls back */ }

    // ── Approval workflow ────────────────────────────────────────────
    let approvalWorkflow: { tiers: Array<{ tier: number; approverType: string; approverUserId: string | null; label?: string }>; source: string } = {
      tiers: DEFAULT_APPROVAL_TIERS,
      source: 'default',
    };
    if (approvalRow?.value) {
      try {
        const parsed = typeof approvalRow.value === 'string' ? JSON.parse(approvalRow.value) : approvalRow.value;
        if (parsed && Array.isArray(parsed.tiers) && parsed.tiers.length) {
          approvalWorkflow = { tiers: parsed.tiers, source: 'saved' };
        }
      } catch { /* keep default */ }
    }

    // Role profiles for the IT provisioning picker — deduped display names
    // (the Role table can hold both "IT Admin" and "IT Administrator").
    const seenRole = new Set<string>();
    const roleProfiles = (roleRows as Array<{ name: string; key: string }>)
      .filter((r) => {
        const k = (r.name || '').toLowerCase().trim();
        if (!k || seenRole.has(k)) return false;
        seenRole.add(k);
        return true;
      })
      .map((r) => r.name);

    return NextResponse.json(
      {
        departments: deptNames,
        departmentsFull: departments.map((d) => ({ id: d.id, name: d.name, headId: d.headId })),
        designations: designations.map((d) => ({ id: d.id, title: d.title, departmentId: d.departmentId })),
        leavePolicies: leavePolicies.map((p) => ({
          id: p.id,
          title: p.title,
          version: p.version,
          status: p.status,
          description: p.description,
          effectiveDate: p.effectiveDate ? p.effectiveDate.toISOString().slice(0, 10) : null,
        })),
        attendancePolicies: attendancePolicies.map((p) => ({
          id: p.id,
          name: p.name,
          policyCode: p.policyCode,
          version: p.version,
          policyStatus: p.policyStatus,
          versionStatus: p.versionStatus,
          description: p.description,
          effectiveFrom: p.effectiveFrom ? p.effectiveFrom.toISOString().slice(0, 10) : null,
        })),
        companyPolicies: companyPolicies.map((p) => ({
          id: p.id,
          title: p.title,
          category: p.category,
          version: p.version,
          status: p.status,
          description: p.description,
          effectiveDate: p.effectiveDate ? p.effectiveDate.toISOString().slice(0, 10) : null,
        })),
        managers: managersOut,
        employees: employeesOut,
        itOwners: itOwnersOut.map((e) => ({ id: e.id, name: e.name, employeeId: e.employeeId, designation: e.designation })),
        roleProfiles,
        hrTeam: hrTeamOut.map((e) => ({ id: e.id, name: e.name, employeeId: e.employeeId, designation: e.designation })),
        payrollOwners: payrollOwnersOut.map((e) => ({ id: e.id, name: e.name, employeeId: e.employeeId, designation: e.designation })),
        locations,
        companies,
        joiners: joinersOut,
        requisitions: requisitions.map((r: any) => ({
          id: r.id,
          code: r.requisitionId,
          department: r.department?.name || '',
          departmentId: r.departmentId,
          designation: r.designation?.title || '',
          designationId: r.designationId,
          openings: r.numberOfOpenings,
          positionType: r.positionType,
          employmentType: r.employmentType,
          status: r.status,
          approvalStatus: r.approvalStatus,
        })),
        approvalWorkflow,
        me: meEmployee,
        companyId,
        syncedAt: new Date().toISOString(),
      },
      { headers: GO_CORS },
    );
  } catch (error) {
    console.error('[genspark-onboarding/sync-data] GET error:', error);
    return goErr('Failed to load sync data', 500);
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: GO_CORS });
}
