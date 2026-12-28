import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPlatformDb, getDbForTenant } from '@/lib/tenant-db';
import { getDesignationCompanyFilter, getAuthInfo, getCompanyFilter } from '@/lib/companyScope';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { isServerLiveSite } from '@/lib/tenant-filter';
import type { PrismaClient } from '@/generated/prisma/client';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/**
 * BUG_545 — data DB for a request. getDb() is the canonical router for tenant
 * users; a Super Admin must carry the SELECTED tenant (?tenantId=, or the
 * company whose tenant is implied by ?companyId=) so writes land in the same
 * tenant database the list reads — previously POST/PUT/DELETE ignored it and
 * answered "Department not found in the selected company".
 */
async function resolveScopedDb(req: NextRequest, role: string): Promise<PrismaClient> {
  const base = await getDb(req);
  if (role !== 'super_admin') return base;
  const url = new URL(req.url);
  const tenantId = url.searchParams.get('tenantId');
  const queryCompanyId = url.searchParams.get('companyId');
  let db = base;
  if (tenantId) {
    const tenant = await getPlatformDb().tenant.findUnique({ where: { id: tenantId }, select: { slug: true } });
    if (tenant?.slug) db = await getDbForTenant(tenant.slug);
  } else if (queryCompanyId) {
    let company = await db.company.findUnique({ where: { id: queryCompanyId }, select: { companyGroupId: true } }).catch(() => null);
    if (!company) company = await getPlatformDb().company.findUnique({ where: { id: queryCompanyId }, select: { companyGroupId: true } }).catch(() => null);
    if (company?.companyGroupId) {
      let group = await db.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
      if (!group) group = await getPlatformDb().companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
      if (group?.tenantId) {
        const tenant = await getPlatformDb().tenant.findUnique({ where: { id: group.tenantId }, select: { slug: true } });
        if (tenant?.slug) db = await getDbForTenant(tenant.slug);
      }
    }
  }
  return db;
}

/** Tenant ownership for writes — enforced on the shared platform DB only (a dedicated DB is the boundary). */
function belongsToCallerTenant(recordTenantId: string | null | undefined, callerTenantId: string | null, role: string, db: unknown): boolean {
  if (role === 'super_admin') return true;
  if (db !== getPlatformDb()) return true;
  return !recordTenantId || recordTenantId === callerTenantId;
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const tenantId = url.searchParams.get('tenantId');
    const queryCompanyId = url.searchParams.get('companyId');

    let jwtRole = 'employee';
    try {
      const token = getTokenFromHeaders(req);
      if (token) {
        const decoded = await verifyToken(token);
        if (decoded) jwtRole = (decoded.role as string) || 'employee';
      }
    } catch {}

    // ─── GOLDEN RULE: Super_admin without tenant/company on LIVE = empty ───
    if (jwtRole === 'super_admin' && !tenantId && !queryCompanyId && isServerLiveSite(req)) {
      return NextResponse.json({ data: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 0 } }, { headers: corsHeaders() });
    }

    // ─── For super_admin, resolve the correct tenant DB ───
    let db = await getDb(req);

    if (jwtRole === 'super_admin') {
      if (tenantId) {
        const tenant = await getPlatformDb().tenant.findUnique({
          where: { id: tenantId },
          select: { slug: true },
        });
        if (tenant?.slug) {
          db = await getDbForTenant(tenant.slug);
        }
      } else if (queryCompanyId) {
        let company = await db.company.findUnique({ where: { id: queryCompanyId }, select: { companyGroupId: true } }).catch(() => null);
        if (!company) company = await getPlatformDb().company.findUnique({ where: { id: queryCompanyId }, select: { companyGroupId: true } }).catch(() => null);
        if (company?.companyGroupId) {
          let group = await db.companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (!group) group = await getPlatformDb().companyGroup.findUnique({ where: { id: company.companyGroupId }, select: { tenantId: true } }).catch(() => null);
          if (group?.tenantId) {
            const tenant = await getPlatformDb().tenant.findUnique({ where: { id: group.tenantId }, select: { slug: true } });
            if (tenant?.slug) db = await getDbForTenant(tenant.slug);
          }
        }
      }
    }

    const designationFilter = await getDesignationCompanyFilter(req);
    if (designationFilter === null) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }

    const departmentId = url.searchParams.get('departmentId');
    const page = parseInt(url.searchParams.get('page') || '1');
    const limit = parseInt(url.searchParams.get('limit') || '100');

    // getDesignationCompanyFilter() already reads ?companyId= from the URL for admins
    // (via resolveCompanyScope), so no manual queryCompanyId handling needed.
    // status is a required field with DB default 'active' (schema.prisma),
    // so every row has a status — filtering on 'active' alone is correct.
    // (A status:null OR-clause here throws PrismaClientValidationError on
    // this non-nullable column and empties the whole list — do not add it.)
    const where: Record<string, unknown> = { status: 'active' };

    if (departmentId) {
      where.departmentId = departmentId;
    }

    // Apply company scoping via Department relation
    if (Object.keys(designationFilter).length > 0) {
      where.department = { ...designationFilter };
    }

    const includeCounts = url.searchParams.get('includeCounts') === '1';

    const designations = await db.designation.findMany({
      where,
      orderBy: [{ level: 'asc' }, { title: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
      include: {
        department: { select: { id: true, name: true, companyId: true } },
        ...(includeCounts ? { _count: { select: { employees: true } } } : {}),
      },
    });

    // C-29 FIX (revised): Deduplicate by TITLE only for flat, unscoped
    // pickers. When the caller scopes the list itself (?departmentId=… or
    // ?noDedupe=1 — e.g. the requisition form filters client-side by
    // department), title-dedup would HIDE another department's designation
    // that shares a title (e.g. "Manager" in Engineering AND in Sales) and
    // leave that department's dropdown incomplete.
    const noDedupe = url.searchParams.get('noDedupe') === '1';
    let deduped = designations;
    if (!departmentId && !noDedupe) {
      const seen = new Set<string>();
      deduped = designations.filter((d) => {
        const key = `${(d.title || '').toLowerCase().trim()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    return NextResponse.json({
      data: deduped,
      pagination: { page, limit, total: deduped.length, totalPages: Math.ceil(deduped.length / limit) || 0 },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Designations GET error:', error);
    return NextResponse.json({
      data: [],
      pagination: { page: 1, limit: 100, total: 0, totalPages: 0 },
    }, { headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest) {
  try {
    // ─── Tenant status guard: block writes for suspended/inactive tenants ───
    const tenantBlock = await checkTenantStatusOrBlock(req, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const auth = await getAuthInfo(req);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, auth.role);

    const body = await req.json();
    const { title, departmentId, level, minSalary, maxSalary, status } = body;

    if (!title || !departmentId) {
      return NextResponse.json({ error: 'Title and departmentId are required' }, { status: 400, headers: corsHeaders() });
    }

    // ─── Type-safe conversion ───
    // Frontend form sends strings; Prisma requires Int/Float
    const parsedLevel = level != null && level !== '' ? Number(level) : 1;
    const parsedMinSalary = minSalary != null && minSalary !== '' ? Number(minSalary) : null;
    const parsedMaxSalary = maxSalary != null && maxSalary !== '' ? Number(maxSalary) : null;

    if (isNaN(parsedLevel)) {
      return NextResponse.json({ error: 'Level must be a valid number' }, { status: 400, headers: corsHeaders() });
    }
    if (parsedMinSalary !== null && isNaN(parsedMinSalary)) {
      return NextResponse.json({ error: 'Min Salary must be a valid number' }, { status: 400, headers: corsHeaders() });
    }
    if (parsedMaxSalary !== null && isNaN(parsedMaxSalary)) {
      return NextResponse.json({ error: 'Max Salary must be a valid number' }, { status: 400, headers: corsHeaders() });
    }

    // Verify the department exists in the scoped DB and belongs to the
    // caller's tenant (BUG_545) and, for non-admins, to the selected company.
    const department = await db.department.findUnique({
      where: { id: departmentId },
      include: { company: { select: { companyGroup: { select: { tenantId: true } } } } },
    });
    if (!department) {
      return NextResponse.json({ error: 'Department not found in the selected tenant / company. Refresh the company switcher.' }, { status: 404, headers: corsHeaders() });
    }
    if (!belongsToCallerTenant(department.company?.companyGroup?.tenantId, auth.tenantId, auth.role, db)) {
      return NextResponse.json({ error: 'Department does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }
    const companyFilter = await getCompanyFilter(req);
    if (auth.role !== 'super_admin' && companyFilter && 'companyId' in companyFilter && department.companyId !== (companyFilter.companyId as string)) {
      return NextResponse.json({ error: 'Department not found in the selected company. Please select a valid department for this company.' }, { status: 403, headers: corsHeaders() });
    }

    const designation = await db.designation.create({
      data: {
        title,
        departmentId,
        level: parsedLevel,
        minSalary: parsedMinSalary,
        maxSalary: parsedMaxSalary,
        status: status || 'active',
      },
      include: {
        department: { select: { id: true, name: true } },
      },
    });

    return NextResponse.json({ designation }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('Designations POST error:', error);
    const message = error instanceof Error ? error.message : 'Failed to create designation';
    return NextResponse.json({ error: 'Failed to create designation', detail: message }, { status: 500, headers: corsHeaders() });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const auth = await getAuthInfo(req);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }
    const tenantBlock = await checkTenantStatusOrBlock(req, corsHeaders);
    if (tenantBlock) return tenantBlock;
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, auth.role);

    const body = await req.json();
    const { id, level, minSalary, maxSalary, ...restUpdateData } = body;

    if (!id) {
      return NextResponse.json({ error: 'Designation ID is required' }, { status: 400, headers: corsHeaders() });
    }

    // ─── Type-safe conversion for numeric fields ───
    const updateData: Record<string, unknown> = { ...restUpdateData };
    if (level !== undefined) {
      const parsed = level !== '' ? Number(level) : 1;
      if (isNaN(parsed)) {
        return NextResponse.json({ error: 'Level must be a valid number' }, { status: 400, headers: corsHeaders() });
      }
      updateData.level = parsed;
    }
    if (minSalary !== undefined) {
      updateData.minSalary = minSalary !== '' && minSalary !== null ? Number(minSalary) : null;
      if (updateData.minSalary !== null && isNaN(updateData.minSalary as number)) {
        return NextResponse.json({ error: 'Min Salary must be a valid number' }, { status: 400, headers: corsHeaders() });
      }
    }
    if (maxSalary !== undefined) {
      updateData.maxSalary = maxSalary !== '' && maxSalary !== null ? Number(maxSalary) : null;
      if (updateData.maxSalary !== null && isNaN(updateData.maxSalary as number)) {
        return NextResponse.json({ error: 'Max Salary must be a valid number' }, { status: 400, headers: corsHeaders() });
      }
    }

    const existing = await db.designation.findUnique({
      where: { id },
      include: { department: { include: { company: { select: { companyGroup: { select: { tenantId: true } } } } } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Designation not found' }, { status: 404, headers: corsHeaders() });
    }

    // Tenant ownership (BUG_545) + non-admin company scope
    if (!belongsToCallerTenant(existing.department.company?.companyGroup?.tenantId, auth.tenantId, auth.role, db)) {
      return NextResponse.json({ error: 'Forbidden: cannot modify designation outside your tenant' }, { status: 403, headers: corsHeaders() });
    }
    const companyFilter = await getCompanyFilter(req);
    if (auth.role !== 'super_admin' && companyFilter && 'companyId' in companyFilter && existing.department.companyId !== companyFilter.companyId) {
      return NextResponse.json({ error: 'Forbidden: cannot modify designation outside your company' }, { status: 403, headers: corsHeaders() });
    }

    const designation = await db.designation.update({
      where: { id },
      data: updateData,
      include: {
        department: { select: { id: true, name: true } },
      },
    });

    return NextResponse.json({ designation }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Designations PUT error:', error);
    const message = error instanceof Error ? error.message : 'Failed to update designation';
    return NextResponse.json({ error: 'Failed to update designation', detail: message }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const auth = await getAuthInfo(req);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }
    const tenantBlock = await checkTenantStatusOrBlock(req, corsHeaders);
    if (tenantBlock) return tenantBlock;
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, auth.role);

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Designation ID is required' }, { status: 400, headers: corsHeaders() });
    }

    const existing = await db.designation.findUnique({
      where: { id },
      include: { department: { include: { company: { select: { companyGroup: { select: { tenantId: true } } } } } }, _count: { select: { employees: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Designation not found' }, { status: 404, headers: corsHeaders() });
    }

    // Tenant ownership (BUG_545) + non-admin company scope
    if (!belongsToCallerTenant(existing.department.company?.companyGroup?.tenantId, auth.tenantId, auth.role, db)) {
      return NextResponse.json({ error: 'Forbidden: cannot delete designation outside your tenant' }, { status: 403, headers: corsHeaders() });
    }
    const companyFilter = await getCompanyFilter(req);
    if (auth.role !== 'super_admin' && companyFilter && 'companyId' in companyFilter && existing.department.companyId !== companyFilter.companyId) {
      return NextResponse.json({ error: 'Forbidden: cannot delete designation outside your company' }, { status: 403, headers: corsHeaders() });
    }
    if ((existing._count?.employees || 0) > 0) {
      return NextResponse.json(
        { error: `Cannot delete "${existing.title}": it is held by ${existing._count.employees} employee(s). Reassign them first.`, code: 'IN_USE' },
        { status: 409, headers: corsHeaders() },
      );
    }

    await db.designation.delete({ where: { id } });
    return NextResponse.json({ message: 'Designation deleted' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Designations DELETE error:', error);
    const message = error instanceof Error ? error.message : 'Failed to delete designation';
    return NextResponse.json({ error: 'Failed to delete designation', detail: message }, { status: 500, headers: corsHeaders() });
  }
}
