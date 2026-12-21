/**
 * /api/new-onboarding/employees — NEW ONBOARDING module.
 *
 * GET → Employee Onboarding list. Data is NOT static: every call first
 * syncs the recruitment → preboarding → onboarding pipeline (joined
 * preboarding candidates become onboarding records) and then serves:
 *
 *   • server-side search + the design filters — department (options from
 *     the Company module's Department table), job title (options from
 *     Requisition creation — the designations/position titles recruiters
 *     picked), reporting manager (scoped to the selected department),
 *     joining-date range, offer / document / verification / completion
 *     status — sorting and pagination
 *   • the screen's 7 stat cards computed live from the task mirror
 *   • dropdown facets for the filter panel
 */
import { NextRequest, NextResponse } from 'next/server';
import { syncNewOnboardingFromPreboarding } from '@/lib/new-onboarding-sync';
import { resolveNewOnboardingScope, scopedEmployeeIds } from '@/lib/new-onboarding-api';
import type { Prisma, PrismaClient } from '@/generated/prisma/client';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const STATUS_LABELS: Record<string, string> = {
  in_progress: 'In Progress',
  awaiting_manager: 'Awaiting Manager Action',
  awaiting_integration: 'Awaiting Integration',
  completed: 'Completed',
  on_hold: 'On Hold',
};

const MANAGER_TITLE_RE = /manager|lead|head|director|supervisor|president|chief|\bvp\b|admin/i;

function parseDate(v: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db, companyId } = scope;

  try {
    // ── 1. live pipeline sync (idempotent) ──
    await syncNewOnboardingFromPreboarding(db);

    const sp = request.nextUrl.searchParams;
    const q = (sp.get('q') || '').trim();
    const department = sp.get('department') || '';
    const jobTitle = sp.get('jobTitle') || '';
    const manager = sp.get('manager') || '';
    const dateFrom = parseDate(sp.get('dateFrom'));
    const dateTo = parseDate(sp.get('dateTo'));
    const offerStatus = sp.get('offerStatus') || '';
    const documentStatus = sp.get('documentStatus') || '';
    const verificationStatus = sp.get('verificationStatus') || '';
    const completionStatus = sp.get('completionStatus') || '';
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize')) || 10));
    const sortBy = sp.get('sortBy') || 'onboardingId';
    const sortDir = sp.get('sortDir') === 'desc' ? 'desc' : 'asc';

    // ── 2. company scope (CompanySwitcher / own company) ──
    const empIds = await scopedEmployeeIds(db, companyId);

    const where: Prisma.NewOnboardingEmployeeWhereInput = {};
    if (empIds) {
      where.employeeRecordId = empIds.length ? { in: empIds } : { in: ['__none__'] };
    }
    const andClauses: Prisma.NewOnboardingEmployeeWhereInput[] = [];
    if (q) {
      andClauses.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { employeeCode: { contains: q, mode: 'insensitive' } },
          { department: { contains: q, mode: 'insensitive' } },
          { onboardingId: { contains: q, mode: 'insensitive' } },
          { designation: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (department) where.department = department;
    if (jobTitle) andClauses.push({ OR: [{ designation: jobTitle }, { jobTitle }] });
    if (manager) where.reportingManager = manager;
    if (dateFrom || dateTo) {
      where.joiningDate = {};
      if (dateFrom) where.joiningDate.gte = dateFrom;
      if (dateTo) where.joiningDate.lte = new Date(dateTo.getTime() + 86399999);
    }
    if (offerStatus) where.offerStatus = offerStatus;
    if (documentStatus) where.documentStatus = documentStatus;
    if (verificationStatus) where.verificationStatus = verificationStatus;
    if (completionStatus === 'completed') where.completion = 100;
    else if (completionStatus === 'in_progress') { where.completion = { gt: 0, lt: 100 }; }
    else if (completionStatus === 'not_started') where.completion = 0;
    if (andClauses.length) where.AND = andClauses;

    const sortMap: Record<string, Prisma.NewOnboardingEmployeeOrderByWithRelationInput> = {
      onboardingId: { onboardingId: sortDir },
      employeeCode: { employeeCode: sortDir },
      name: { name: sortDir },
      department: { department: sortDir },
      designation: { designation: sortDir },
      joiningDate: { joiningDate: sortDir },
      reportingManager: { reportingManager: sortDir },
      buddyMentor: { buddyMentor: sortDir },
      completion: { completion: sortDir },
      pendingTasks: { pendingTasks: sortDir },
      overdueTasks: { overdueTasks: sortDir },
      status: { status: sortDir },
    };
    const orderBy = sortMap[sortBy] || { onboardingId: 'asc' as const };

    const [total, rows] = await Promise.all([
      db.newOnboardingEmployee.count({ where }),
      db.newOnboardingEmployee.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    // ── 3. live stat cards (scoped, ignoring the panel filters) ──
    const scopeWhere: Prisma.NewOnboardingEmployeeWhereInput = empIds
      ? { employeeRecordId: empIds.length ? { in: empIds } : { in: ['__none__'] } }
      : {};
    const allRecs = await db.newOnboardingEmployee.findMany({
      where: scopeWhere,
      select: {
        id: true, status: true, joiningDate: true, completion: true,
        pendingTasks: true, overdueTasks: true, documentStatus: true, verificationStatus: true,
      },
    });
    const recIds = allRecs.map(r => r.id);
    const allTasks = recIds.length
      ? await db.newOnboardingTask.findMany({
          where: { employeeId: { in: recIds } },
          select: { employeeId: true, status: true, category: true, dueDate: true, completedAt: true },
        })
      : [];

    const pendingTaskRows = allTasks.filter(t => t.status !== 'completed');
    const now = Date.now();
    const avgDays = (() => {
      const completedRecs = allRecs.filter(r => r.status === 'completed' && r.completion === 100);
      if (!completedRecs.length) return null;
      // days from joining → the record's last completed task
      let span = 0;
      let n = 0;
      for (const rec of completedRecs) {
        const lastDone = Math.max(
          ...allTasks.filter(t => t.employeeId === rec.id && t.status === 'completed').map(t => t.completedAt?.getTime() || 0),
          0,
        );
        if (lastDone > rec.joiningDate.getTime()) {
          span += (lastDone - rec.joiningDate.getTime()) / 86400000;
          n += 1;
        }
      }
      return n ? Math.round(span / n) : null;
    })();

    const stats = {
      totalOnboardings: allRecs.length,
      avgOnboardingDays: avgDays,
      tasksPending: pendingTaskRows.length,
      documentsPending: pendingTaskRows.filter(t => t.category === 'document').length,
      itSetupPending: pendingTaskRows.filter(t => t.category === 'it_setup').length,
      trainingPending: pendingTaskRows.filter(t => t.category === 'training').length,
      overdueTasks: pendingTaskRows.filter(t => t.dueDate.getTime() < now).length,
    };

    // ── 4. dropdown facets ──
    const [departments, jobTitles, managers] = await Promise.all([
      // Department options → Company module (Department table)
      db.department.findMany({
        where: {
          status: 'active',
          ...(companyId ? { companyId } : {}),
        },
        orderBy: { name: 'asc' },
        select: { name: true },
      }),
      // Job Title options → Requisition creation (designation titles +
      // typed position titles + job-posting titles linked to requisitions)
      (async () => {
        const reqs = await db.requisition.findMany({
          where: companyId ? { companyId } : {},
          select: { designationId: true },
        });
        const desigIds = [...new Set(reqs.map(r => r.designationId).filter((x): x is string => Boolean(x)))];
        const designations = desigIds.length
          ? await db.designation.findMany({ where: { id: { in: desigIds } }, select: { title: true } })
          : [];
        const titles = new Set<string>(designations.map(d => d.title));
        // raw runtime column (typed position titles like "Data Engineer")
        try {
          const raw = (await db.$queryRawUnsafe(
            `SELECT DISTINCT "positionTitle" FROM "Requisition" WHERE "positionTitle" IS NOT NULL AND "positionTitle" <> ''`,
          )) as Array<{ positionTitle: string }>;
          raw.forEach(r => titles.add(r.positionTitle));
        } catch { /* column may not exist yet — fine */ }
        // job postings published from requisitions
        const postings = await db.jobPosting.findMany({
          where: { requisitionId: { not: null } },
          select: { title: true },
        });
        postings.forEach(p => p.title && titles.add(p.title));
        return [...titles].filter(Boolean).sort((a, b) => a.localeCompare(b));
      })(),
      // Reporting Manager options — scoped to the applied department filter
      loadManagerOptions(db, companyId, department),
    ]);

    return NextResponse.json(
      {
        employees: rows.map(e => ({
          id: e.id,
          onboardingId: e.onboardingId,
          employeeCode: e.employeeCode,
          name: e.name,
          email: e.email,
          company: e.company,
          department: e.department,
          designation: e.designation,
          jobTitle: e.jobTitle,
          joiningDate: e.joiningDate.toISOString(),
          reportingManager: e.reportingManager,
          buddyMentor: e.buddyMentor,
          completion: e.completion,
          pendingTasks: e.pendingTasks,
          overdueTasks: e.overdueTasks,
          status: e.status,
          statusLabel: STATUS_LABELS[e.status] || e.status,
          offerStatus: e.offerStatus,
          documentStatus: e.documentStatus,
          verificationStatus: e.verificationStatus,
        })),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        stats,
        facets: {
          departments: departments.map(d => d.name),
          jobTitles,
          managers,
        },
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/employees] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load employees' },
      { status: 500, headers: CORS },
    );
  }
}

/**
 * Reporting-manager dropdown options, scoped by department: when a
 * department is selected only that department's managers are offered
 * (department head, employees who manage that department's people,
 * management designees and manager-grade titles within the department),
 * otherwise all managers across the company.
 */
export async function loadManagerOptions(
  db: PrismaClient,
  companyId: string | null,
  departmentName: string,
): Promise<string[]> {
  const dept = departmentName
    ? await db.department.findFirst({
        where: { name: departmentName, ...(companyId ? { companyId } : {}) },
        select: { id: true, headId: true },
      })
    : null;

  const ids = new Set<string>();
  if (dept?.headId) ids.add(dept.headId);

  // employees with direct reports inside the scoped department
  const reporters = await db.employee.findMany({
    where: {
      ...(dept ? { departmentId: dept.id } : {}),
      ...(companyId ? { companyId } : {}),
      reportingManagerId: { not: null },
    },
    select: { reportingManagerId: true },
    take: 500,
  });
  reporters.forEach(r => r.reportingManagerId && ids.add(r.reportingManagerId));

  if (!dept) {
    // no department filter → include every department head too
    const heads = await db.department.findMany({
      where: { ...(companyId ? { companyId } : {}) },
      select: { headId: true },
    });
    heads.forEach(h => h.headId && ids.add(h.headId));
  }

  // management designees + manager-grade titles within the scope
  const scoped = await db.employee.findMany({
    where: {
      ...(dept ? { departmentId: dept.id } : {}),
      ...(companyId ? { companyId } : {}),
    },
    include: { designation: { select: { title: true } } },
    take: 1000,
  });
  for (const e of scoped) {
    if (e.isManagement || MANAGER_TITLE_RE.test(e.designation?.title || '')) ids.add(e.id);
  }

  const names = new Set<string>();
  // distinct managers already stored on the (department-scoped) onboarding rows
  const rowManagers = await db.newOnboardingEmployee.findMany({
    where: departmentName ? { department: departmentName } : {},
    select: { reportingManager: true },
  });
  rowManagers.forEach(r => r.reportingManager && r.reportingManager !== '—' && names.add(r.reportingManager));

  if (ids.size) {
    const mgrs = await db.employee.findMany({
      where: { id: { in: [...ids] } },
      select: { firstName: true, lastName: true },
    });
    mgrs.forEach(m => names.add(`${m.firstName} ${m.lastName}`.trim()));
  }
  return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
}
