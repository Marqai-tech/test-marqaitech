/**
 * /api/new-onboarding/assets-it/allocations — NEW ONBOARDING module.
 *
 * GET → the Asset Allocation Records table (design image 3) and the
 * Assets Overview board (design image 1): server-side search (employee,
 * asset id, asset name), status / category filters, sorting, pagination,
 * per-status counts. Includes the per-row audit trail (for View Asset
 * History) via ?id= — single record detail with its events.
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

    // single-record detail (View Details / View Asset History modals)
    const id = sp.get('id');
    if (id) {
      const record = await db.newOnboardingAssetAllocation.findUnique({
        where: { id },
        include: { events: { orderBy: { createdAt: 'asc' } } },
      });
      if (!record) return NextResponse.json({ error: 'Allocation not found' }, { status: 404, headers: CORS });
      return NextResponse.json({ record, events: record.events }, { headers: CORS });
    }

    const q = (sp.get('q') || '').trim();
    const status = sp.get('status') || '';
    const category = sp.get('category') || '';
    const view = sp.get('view') || 'allocation'; // allocation | overview
    const page = Math.max(1, Number(sp.get('page')) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(sp.get('pageSize')) || (view === 'overview' ? 10 : 5)));
    const sortBy = sp.get('sortBy') || 'assignedDate';
    const sortDir = sp.get('sortDir') === 'asc' ? 'asc' : 'desc';

    const andClauses: Prisma.NewOnboardingAssetAllocationWhereInput[] = [];
    if (q) {
      andClauses.push({
        OR: [
          { employeeName: { contains: q, mode: 'insensitive' } },
          { employeeCode: { contains: q, mode: 'insensitive' } },
          { assetTag: { contains: q, mode: 'insensitive' } },
          { assetName: { contains: q, mode: 'insensitive' } },
          { serialNumber: { contains: q, mode: 'insensitive' } },
        ],
      });
    }
    if (status) andClauses.push({ status });
    if (category) andClauses.push({ category });
    const where: Prisma.NewOnboardingAssetAllocationWhereInput = andClauses.length ? { AND: andClauses } : {};

    const sortMap: Record<string, Prisma.NewOnboardingAssetAllocationOrderByWithRelationInput> = {
      assignedDate: { assignedDate: sortDir },
      assetTag: { assetTag: sortDir },
      assetName: { assetName: sortDir },
      employeeName: { employeeName: sortDir },
      employeeCode: { employeeCode: sortDir },
      category: { category: sortDir },
      status: { status: sortDir },
    };
    const orderBy = sortMap[sortBy] || { assignedDate: 'desc' as const };

    const [total, rows, statusCounts, categories] = await Promise.all([
      db.newOnboardingAssetAllocation.count({ where }),
      db.newOnboardingAssetAllocation.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      db.newOnboardingAssetAllocation.groupBy({ by: ['status'], _count: { _all: true } }),
      db.newOnboardingAssetAllocation.groupBy({ by: ['category'], _count: { _all: true } }),
    ]);

    return NextResponse.json(
      {
        records: rows,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        statusCounts: Object.fromEntries(statusCounts.map(g => [g.status, g._count._all])),
        categories: categories.map(g => g.category).sort(),
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/assets-it/allocations] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load allocations' },
      { status: 500, headers: CORS },
    );
  }
}
