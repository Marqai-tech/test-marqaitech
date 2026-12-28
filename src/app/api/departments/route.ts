import { NextRequest, NextResponse } from 'next/server';
import { getDb, getPlatformDb, getDbForTenant } from '@/lib/tenant-db';
import { getCompanyFilter, getAuthInfo } from '@/lib/companyScope';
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
 * tenant database the list reads — previously POST/PUT/DELETE ignored it.
 */
async function resolveScopedDb(req: NextRequest, role: string): Promise<PrismaClient> {
  const base = await getDb(req);
  if (role !== 'super_admin') return base;
  const url = new URL(req.url);
  const tenantId = url.searchParams.get('tenantId');
  const queryCompanyId = url.searchParams.get('companyId');
  let db = base;
  if (tenantId) {
    const tenant = await getPlatformDb().tenant.findUnique({
      where: { id: tenantId },
      select: { slug: true },
    });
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

/**
 * Tenant ownership check for writes. On the shared platform DB the record's
 * tenant must match the caller's; on a dedicated tenant DB the database is the
 * boundary (JWT tenantIds of legacy / QA accounts may differ).
 */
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

    const companyFilter = await getCompanyFilter(req);
    if (companyFilter === null) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }

    const page = parseInt(url.searchParams.get('page') || '1');
    const limit = parseInt(url.searchParams.get('limit') || '100');

    // getCompanyFilter() already reads ?companyId= from the URL for admins
    // (via resolveCompanyScope), so no manual queryCompanyId handling needed.
    // status is a required field with DB default 'active' (schema.prisma),
    // so every row has a status — filtering on 'active' alone is correct.
    // (A status:null OR-clause here throws PrismaClientValidationError on
    // this non-nullable column and empties the whole list — do not add it.)
    const where: Record<string, unknown> = { status: 'active', ...companyFilter };

    const departments = await db.department.findMany({
      where,
      orderBy: { name: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        company: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        _count: { select: { employees: true, designations: true } },
      },
    });

    // C-28/C-29 FIX (revised): Deduplicate departments by NAME only.
    // The previous logic deduped by (name+code), but the requisition
    // dropdown only displays the department name — so two departments
    // sharing the same NAME (even with different codes, e.g. "Engineering"
    // with code "ENG" in one company and "ENG2" in another) appeared as
    // visually duplicated entries in the dropdown.
    // We now dedup by the lowercase+trimmed NAME, keeping the first
    // occurrence. The company name is still attached to each department
    // in the `company` field for downstream use (e.g. audit / tooltips).
    //
    // C-31 OPT-OUT: callers that display the company name in their
    // dropdown label (e.g. the interview-scheduling modal, which shows
    // "Software Development — Acme Global") can pass `?noDedupe=1` to
    // bypass dedup. This is needed because, without a companyId scope,
    // dedup would otherwise hide every duplicate-named department from
    // a different company — including the one HR is trying to select
    // panel members for. When `noDedupe=1` is set, ALL departments from
    // ALL in-scope companies are returned (each carrying its company
    // relation), so the UI can show "DepartmentName — CompanyName" and
    // the user can disambiguate manually.
    const noDedupe = url.searchParams.get('noDedupe') === '1';
    let deduped = departments;
    if (!noDedupe) {
      const seen = new Set<string>();
      deduped = departments.filter((d) => {
        const key = `${(d.name || '').toLowerCase().trim()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }

    // NEW-8: attach department head info. headId stores an Employee id;
    // resolve it to a display name + linked login user so the UI can show
    // "Department Head" and the requisition engine can address the manager.
    const headIds = Array.from(new Set(deduped.map((d) => d.headId).filter((v): v is string => !!v)));
    const headMap = new Map<string, { id: string; name: string; email: string | null; userId: string | null; departmentId: string }>();
    if (headIds.length > 0) {
      const heads = await db.employee.findMany({
        where: { id: { in: headIds } },
        select: { id: true, firstName: true, lastName: true, email: true, departmentId: true, user: { select: { id: true } } },
      });
      for (const h of heads) {
        headMap.set(h.id, {
          id: h.id,
          name: [h.firstName, h.lastName].filter(Boolean).join(' ') || h.email,
          email: h.email,
          userId: h.user?.id || null,
          departmentId: h.departmentId,
        });
      }
    }
    const withHead = deduped.map((d) => ({ ...d, head: d.headId ? (headMap.get(d.headId) || null) : null }));

    return NextResponse.json({
      data: withHead,
      pagination: { page, limit, total: withHead.length, totalPages: Math.ceil(withHead.length / limit) || 0 },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Departments GET error:', error);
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
    // Only admins create / edit / delete organisation masters
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, auth.role);

    const body = await req.json();
    const { name, code, companyId, branchId, headId, parentDepartmentId, status } = body;

    if (!name) {
      return NextResponse.json({ error: 'Name is required' }, { status: 400, headers: corsHeaders() });
    }

    // If companyId not provided in body, resolve from user's scope
    let resolvedCompanyId = companyId;
    if (!resolvedCompanyId) {
      const companyFilter = await getCompanyFilter(req);
      if (companyFilter && 'companyId' in companyFilter) {
        resolvedCompanyId = companyFilter.companyId as string;
      }
    }

    if (!resolvedCompanyId) {
      return NextResponse.json({ error: 'companyId is required' }, { status: 400, headers: corsHeaders() });
    }

    // Company must exist and belong to the caller's tenant
    const company = await db.company.findUnique({
      where: { id: resolvedCompanyId },
      select: { id: true, companyGroup: { select: { tenantId: true } } },
    });
    if (!company) {
      return NextResponse.json({ error: 'Company not found in the selected tenant. Refresh the company switcher.' }, { status: 404, headers: corsHeaders() });
    }
    if (!belongsToCallerTenant(company.companyGroup?.tenantId, auth.tenantId, auth.role, db)) {
      return NextResponse.json({ error: 'Company does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    const department = await db.department.create({
      data: {
        name,
        code: code || name.substring(0, 3).toUpperCase(),
        companyId: resolvedCompanyId,
        branchId: branchId || null,
        headId: headId || null,
        parentDepartmentId: parentDepartmentId || null,
        status: status || 'active',
      },
      include: {
        company: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
      },
    });

    return NextResponse.json({ department }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('Departments POST error:', error);
    return NextResponse.json({ error: 'Failed to create department' }, { status: 500, headers: corsHeaders() });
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
    const { id, ...updateData } = body;

    if (!id) {
      return NextResponse.json({ error: 'Department ID is required' }, { status: 400, headers: corsHeaders() });
    }

    const existing = await db.department.findUnique({
      where: { id },
      include: { company: { select: { companyGroup: { select: { tenantId: true } } } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Department not found' }, { status: 404, headers: corsHeaders() });
    }

    // Tenant ownership (shared DB) + company switcher scope for non-admins
    if (!belongsToCallerTenant(existing.company?.companyGroup?.tenantId, auth.tenantId, auth.role, db)) {
      return NextResponse.json({ error: 'Forbidden: cannot modify department outside your tenant' }, { status: 403, headers: corsHeaders() });
    }
    const companyFilter = await getCompanyFilter(req);
    if (companyFilter && 'companyId' in companyFilter && auth.role !== 'super_admin' && existing.companyId !== companyFilter.companyId) {
      return NextResponse.json({ error: 'Forbidden: cannot modify department outside your company' }, { status: 403, headers: corsHeaders() });
    }
    // companyId cannot be re-pointed through the generic update
    delete (updateData as Record<string, unknown>).companyId;

    const department = await db.department.update({
      where: { id },
      data: updateData,
      include: {
        company: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
      },
    });

    return NextResponse.json({ department }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Departments PUT error:', error);
    return NextResponse.json({ error: 'Failed to update department' }, { status: 500, headers: corsHeaders() });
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
      return NextResponse.json({ error: 'Department ID is required' }, { status: 400, headers: corsHeaders() });
    }

    const existing = await db.department.findUnique({
      where: { id },
      include: { company: { select: { companyGroup: { select: { tenantId: true } } } }, _count: { select: { employees: true, designations: true } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Department not found' }, { status: 404, headers: corsHeaders() });
    }

    if (!belongsToCallerTenant(existing.company?.companyGroup?.tenantId, auth.tenantId, auth.role, db)) {
      return NextResponse.json({ error: 'Forbidden: cannot delete department outside your tenant' }, { status: 403, headers: corsHeaders() });
    }
    // Non-admin users can only delete departments in their own company
    const companyFilter = await getCompanyFilter(req);
    if (companyFilter && 'companyId' in companyFilter && auth.role !== 'super_admin' && existing.companyId !== companyFilter.companyId) {
      return NextResponse.json({ error: 'Forbidden: cannot delete department outside your company' }, { status: 403, headers: corsHeaders() });
    }
    if ((existing._count?.employees || 0) > 0 || (existing._count?.designations || 0) > 0) {
      return NextResponse.json(
        { error: `Cannot delete "${existing.name}": it has ${existing._count.employees} employee(s) and ${existing._count.designations} designation(s). Move them first.`, code: 'IN_USE' },
        { status: 409, headers: corsHeaders() },
      );
    }

    await db.department.delete({ where: { id } });
    return NextResponse.json({ message: 'Department deleted' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Departments DELETE error:', error);
    return NextResponse.json({ error: 'Failed to delete department' }, { status: 500, headers: corsHeaders() });
  }
}
