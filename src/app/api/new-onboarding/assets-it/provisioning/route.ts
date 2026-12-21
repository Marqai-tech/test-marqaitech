/**
 * /api/new-onboarding/assets-it/provisioning — NEW ONBOARDING module.
 *
 * GET → the IT Provisioning Requests table (design image 2): server-side
 * search (employee, email, request id), status filter, date-range filter,
 * sorting and pagination + per-status counts for the status filter badge.
 * Also returns the full audit event trail per row (for View Details /
 * View Access History).
 */
import { NextRequest, NextResponse } from 'next/server';
import { resolveNewOnboardingScope } from '@/lib/new-onboarding-api';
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

export async function GET(request: NextRequest) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db } = scope;

  try {
    const sp = request.nextUrl.searchParams;

    // single-record detail (View Details / View Access History modals)
    const id = sp.get('id');
    if (id) {
      const record = await db.newOnboardingProvisioning.findUnique({
        where: { id },
        include: { events: { orderBy: { createdAt: 'asc' } } },
      });
      if (!record) return NextResponse.json({ error: 'Provisioning request not found' }, { status: 404, headers: CORS });
      return NextResponse.json({ record, events: record.events }, { headers: CORS });
    }

    const q = (sp.get('q') || '').trim();
    const status = sp.get('status') || '';
    const dateFrom = sp.get('dateFrom') ? new Date(sp.get('dateFrom') as string) : null;
    const dateTo = sp.get('dateTo') ? new Date(sp.get('dateTo') as string) : null;
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize')) || 5));
    const sortBy = sp.get('sortBy') || 'requestId';
    const sortDir = sp.get('sortDir') === 'asc' ? 'asc' : 'desc';

    const andClauses: Prisma.NewOnboardingProvisioningWhereInput[] = [];
    if (q) {
      andClauses.push({
        OR: [
          { employeeName: { contains: q, mode: 'insensitive' } },
          { employeeCode: { contains: q, mode: 'insensitive' } },
          { requestId: { contains: q, mode: 'insensitive' } },
          { officialEmail: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (status) andClauses.push({ status });
    if (dateFrom || dateTo) {
      const range: Prisma.DateTimeFilter = {};
      if (dateFrom) range.gte = dateFrom;
      if (dateTo) range.lte = new Date(dateTo.getTime() + 86399999);
      andClauses.push({ requestDate: range });
    }
    const where: Prisma.NewOnboardingProvisioningWhereInput = andClauses.length ? { AND: andClauses } : {};

    const sortMap: Record<string, Prisma.NewOnboardingProvisioningOrderByWithRelationInput> = {
      requestId: { requestId: sortDir },
      employeeCode: { employeeCode: sortDir },
      employeeName: { employeeName: sortDir },
      requestDate: { requestDate: sortDir },
      status: { status: sortDir },
    };
    const orderBy = sortMap[sortBy] || { requestId: 'desc' as const };

    const [total, rows, statusCounts] = await Promise.all([
      db.newOnboardingProvisioning.count({ where }),
      db.newOnboardingProvisioning.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.newOnboardingProvisioning.groupBy({ by: ['status'], _count: { _all: true } }),
    ]);

    return NextResponse.json(
      {
        requests: rows,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        statusCounts: Object.fromEntries(statusCounts.map(g => [g.status, g._count._all])),
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/assets-it/provisioning] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load provisioning requests' },
      { status: 500, headers: CORS },
    );
  }
}
