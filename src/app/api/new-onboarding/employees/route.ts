/**
 * /api/new-onboarding/employees — NEW ONBOARDING module (standalone).
 *
 * GET → Employee Onboarding list: server-side search, the 9 design filters
 *       (company, department, job title, reporting manager, joining date
 *       range, offer/document/verification/completion status), sorting and
 *       pagination + the screen's 7 stat cards + dropdown facets — all
 *       computed live from NewOnboarding* tables only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import type { Prisma } from '@/generated/prisma/client';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

const STATUS_LABELS: Record<string, string> = {
  in_progress: 'In Progress',
  awaiting_manager: 'Awaiting Manager Action',
  awaiting_integration: 'Awaiting Integration',
  completed: 'Completed',
  on_hold: 'On Hold',
};

function parseDate(v: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const q = (sp.get('q') || '').trim();
    const company = sp.get('company') || '';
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

    const where: Prisma.NewOnboardingEmployeeWhereInput = {};
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { employeeCode: { contains: q, mode: 'insensitive' } },
        { department: { contains: q, mode: 'insensitive' } },
        { onboardingId: { contains: q, mode: 'insensitive' } },
      ];
    }
    if (company) where.company = company;
    if (department) where.department = department;
    if (jobTitle) where.jobTitle = jobTitle;
    if (manager) where.reportingManager = manager;
    if (dateFrom || dateTo) {
      where.joiningDate = {};
      if (dateFrom) where.joiningDate.gte = dateFrom;
      if (dateTo) where.joiningDate.lte = new Date(dateTo.getTime() + 86399999);
    }
    if (offerStatus) where.offerStatus = offerStatus;
    if (documentStatus) where.documentStatus = documentStatus;
    if (verificationStatus) where.verificationStatus = verificationStatus;
    if (completionStatus) where.status = completionStatus;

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

    const [total, rows, statRows, companies, departments, jobTitles, managers] = await Promise.all([
      db.newOnboardingEmployee.count({ where }),
      db.newOnboardingEmployee.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.newOnboardingStat.findMany({ where: { scope: 'list' } }),
      db.newOnboardingEmployee.findMany({ select: { company: true }, distinct: ['company'] }),
      db.newOnboardingEmployee.findMany({ select: { department: true }, distinct: ['department'], orderBy: { department: 'asc' } }),
      db.newOnboardingEmployee.findMany({ select: { jobTitle: true }, distinct: ['jobTitle'], orderBy: { jobTitle: 'asc' } }),
      db.newOnboardingEmployee.findMany({ select: { reportingManager: true }, distinct: ['reportingManager'], orderBy: { reportingManager: 'asc' } }),
    ]);

    const stat = (key: string, fallback = 0) => statRows.find(s => s.key === key)?.value ?? fallback;

    // Average onboarding time (days) across completed records — live metric.
    const completed = await db.newOnboardingEmployee.findMany({
      where: { status: 'completed' },
      select: { joiningDate: true, updatedAt: true, completion: true },
    });
    let avgDays: number | null = null;
    if (completed.length) {
      const span = completed.filter(e => e.updatedAt > e.joiningDate);
      if (span.length) {
        avgDays = Math.round(span.reduce((a, e) => a + (e.updatedAt.getTime() - e.joiningDate.getTime()) / 86400000, 0) / span.length);
      }
    }

    return NextResponse.json({
      employees: rows.map(e => ({
        id: e.id,
        onboardingId: e.onboardingId,
        employeeCode: e.employeeCode,
        name: e.name,
        email: e.email,
        company: e.company,
        department: e.department,
        designation: e.designation,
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
      stats: {
        totalOnboardings: stat('total_onboardings', total),
        avgOnboardingDays: avgDays,
        tasksPending: stat('tasks_pending'),
        documentsPending: stat('documents_pending'),
        itSetupPending: stat('it_setup_pending'),
        trainingPending: stat('training_pending'),
        overdueTasks: stat('overdue_tasks'),
      },
      facets: {
        companies: companies.map(c => c.company),
        departments: departments.map(d => d.department),
        jobTitles: jobTitles.map(j => j.jobTitle).filter(Boolean),
        managers: managers.map(m => m.reportingManager),
      },
    }, { headers: CORS });
  } catch (error) {
    console.error('[new-onboarding/employees] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load employees' },
      { status: 500, headers: CORS },
    );
  }
}
