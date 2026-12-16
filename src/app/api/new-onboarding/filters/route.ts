/**
 * /api/new-onboarding/filters — NEW ONBOARDING module.
 *
 * GET → dropdown options for the Employee Onboarding filter panel and the
 *       assign-buddy / assign-mentor modals, all pulled live from the
 *       source modules:
 *
 *   ?department=<name>  → managers scoped to that department (when a
 *                         department is selected only that department's
 *                         managers are offered)
 *
 *   • departments  → Company module (Department table of the scoped company)
 *   • jobTitles    → Requisition creation (designations + typed position
 *                    titles + job-posting titles published from requisitions)
 *   • managers     → department-scoped reporting managers (see above)
 *   • employees    → active employees of the scoped company, for the
 *                    Assign Buddy / Assign Mentor modals
 */
import { NextRequest, NextResponse } from 'next/server';
import { resolveNewOnboardingScope } from '@/lib/new-onboarding-api';
import { loadManagerOptions } from '../employees/route';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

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
    const department = request.nextUrl.searchParams.get('department') || '';

    const [departments, jobTitles, managers, employees] = await Promise.all([
      db.department.findMany({
        where: { status: 'active', ...(companyId ? { companyId } : {}) },
        orderBy: { name: 'asc' },
        select: { name: true },
      }),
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
        try {
          const raw = (await db.$queryRawUnsafe(
            `SELECT DISTINCT "positionTitle" FROM "Requisition" WHERE "positionTitle" IS NOT NULL AND "positionTitle" <> ''`,
          )) as Array<{ positionTitle: string }>;
          raw.forEach(r => titles.add(r.positionTitle));
        } catch { /* runtime column may be absent */ }
        const postings = await db.jobPosting.findMany({
          where: { requisitionId: { not: null } },
          select: { title: true },
        });
        postings.forEach(p => p.title && titles.add(p.title));
        return [...titles].filter(Boolean).sort((a, b) => a.localeCompare(b));
      })(),
      loadManagerOptions(db, companyId, department),
      db.employee.findMany({
        where: { status: 'active', ...(companyId ? { companyId } : {}) },
        orderBy: [{ firstName: 'asc' }],
        select: { id: true, firstName: true, lastName: true, employeeId: true },
        take: 500,
      }),
    ]);

    return NextResponse.json(
      {
        departments: departments.map(d => d.name),
        jobTitles,
        managers,
        employees: employees.map(e => ({
          id: e.id,
          name: `${e.firstName} ${e.lastName}`.trim(),
          employeeCode: e.employeeId,
        })),
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/filters] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load filter options' },
      { status: 500, headers: CORS },
    );
  }
}
