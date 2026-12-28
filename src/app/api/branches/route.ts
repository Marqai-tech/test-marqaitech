import { NextRequest, NextResponse } from 'next/server';
import { getCompanyFilter, getAuthInfo, resolveCompanyScope } from '@/lib/companyScope';
import { getDb, getPlatformDb, getDbForTenant } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { validateEmail, validatePhone } from '@/lib/validators';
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

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const tenantId = url.searchParams.get('tenantId');
    const queryCompanyId = url.searchParams.get('companyId');

    // Decode JWT to get role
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

    // ─── Resolve tenant DB ───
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

    // ─── Company-scoped data visibility ───
    const companyFilter = await getCompanyFilter(req);
    if (companyFilter === null) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    const page = parseInt(url.searchParams.get('page') || '1');
    const limit = parseInt(url.searchParams.get('limit') || '100');
    const search = url.searchParams.get('search');

    // getCompanyFilter() already reads ?companyId= from the URL for admins
    // (via resolveCompanyScope), so no manual queryCompanyId handling needed.
    // DEF-01 (Critical): ALWAYS apply a companyId filter so branches from
    // OTHER companies (e.g. "Apex directed Services ltd" in a TechCorp Global
    // session) never leak into the response. When the admin has no company
    // selected (scope.companyId is null → companyFilter is {} for admins),
    // resolve a companyId via:
    //   1. The user's own Employee record (admin may still have one)
    //   2. The first active company in the tenant (final fallback)
    // Same pattern used by the policies API (DEF-01 mirror fix).
    let resolvedCompanyId: string | undefined;
    if (companyFilter && typeof (companyFilter as Record<string, unknown>).companyId === 'string') {
      resolvedCompanyId = (companyFilter as Record<string, unknown>).companyId as string;
    }
    if (!resolvedCompanyId) {
      // Admin with no company in the switcher — try the user's Employee row.
      try {
        const scope = await resolveCompanyScope(req);
        if (scope?.userId) {
          const ownEmp = await db.employee.findFirst({
            where: { userId: scope.userId, status: 'active' },
            select: { companyId: true },
          }).catch(() => null);
          if (ownEmp?.companyId) {
            resolvedCompanyId = ownEmp.companyId;
          }
        }
      } catch { /* non-fatal — fall through to next fallback */ }
    }
    if (!resolvedCompanyId) {
      // Final fallback: first active company in the tenant DB.
      try {
        const fc = await db.company.findFirst({
          where: { status: 'active' },
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        }).catch(() => null);
        if (fc?.id) resolvedCompanyId = fc.id;
      } catch { /* non-fatal */ }
    }

    const where: Record<string, unknown> = { status: 'active' };
    if (resolvedCompanyId) {
      where.companyId = resolvedCompanyId;
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
        { city: { contains: search, mode: 'insensitive' } },
      ];
    }

    const branches = await db.branch.findMany({
      where,
      orderBy: { name: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        company: { select: { id: true, name: true, code: true } },
        _count: { select: { employees: true } },
      },
    });

    const total = await db.branch.count({ where });

    return NextResponse.json({
      data: branches,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Branches GET error:', error);
    return NextResponse.json({
      data: [],
      pagination: { page: 1, limit: 100, total: 0, totalPages: 0 },
    }, { headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest) {
  try {
    // ─── Auth + company scoping for mutations ───
    const authInfo = await getAuthInfo(req);
    if (!authInfo) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, authInfo.role);

    // Only admins can create branches
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(authInfo.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const body = await req.json();
    const {
      name, code, companyId, country, state, city, address, zipCode, phone, email, status,
      // ─── Company Module UI extension (Dec 2026) ───
      plantId, address2, address3, taluka, district, stdCode, faxNo,
      contactPerson, mobileNumber, esiNumber, esiBranchOffice, profTaxRegNo,
      gstNumber, shopsEstNumber, shopsEstFrom, shopsEstTo,
    } = body;

    if (!name || !companyId) {
      return NextResponse.json({ error: 'Name and companyId are required' }, { status: 400, headers: corsHeaders() });
    }

    // Date-like extension fields arrive as ISO strings from the UI — convert
    // them to Date objects for Prisma (null/empty stays null).
    const toDateOrNull = (v: unknown): Date | null => {
      if (!v || typeof v !== 'string') return null;
      const d = new Date(v);
      return isNaN(d.getTime()) ? null : d;
    };

    // ─── Server-side validation ───
    if (phone && typeof phone === 'string') {
      const phoneResult = validatePhone(phone);
      if (!phoneResult.valid) {
        return NextResponse.json({ error: phoneResult.error }, { status: 400, headers: corsHeaders() });
      }
    }
    if (email && typeof email === 'string') {
      const emailResult = validateEmail(email);
      if (!emailResult.valid) {
        return NextResponse.json({ error: emailResult.error }, { status: 400, headers: corsHeaders() });
      }
    }

    // Verify the company exists and belongs to the admin's tenant (for non-super_admin)
    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { id: true, companyGroup: { select: { tenantId: true } } },
    });
    if (!company) {
      return NextResponse.json({ error: 'Company not found' }, { status: 404, headers: corsHeaders() });
    }
    if (authInfo.role !== 'super_admin' && company.companyGroup.tenantId !== authInfo.tenantId) {
      return NextResponse.json({ error: 'Company does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    // If a plant is linked, it must belong to the same company
    let plantLink: string | null = null;
    if (plantId) {
      const plant = await db.plant.findUnique({ where: { id: String(plantId) }, select: { id: true, companyId: true } }).catch(() => null);
      if (!plant) {
        return NextResponse.json({ error: 'Linked plant not found' }, { status: 404, headers: corsHeaders() });
      }
      if (plant.companyId !== companyId) {
        return NextResponse.json({ error: 'The selected plant belongs to a different company' }, { status: 400, headers: corsHeaders() });
      }
      plantLink = plant.id;
    }

    const branch = await db.branch.create({
      data: {
        name,
        code: code || name.substring(0, 3).toUpperCase(),
        companyId,
        country: country || 'India',
        state,
        city,
        address,
        zipCode,
        phone,
        email,
        status: status || 'active',
        // ─── Company Module UI extension (Dec 2026) ───
        plantId: plantLink,
        address2: address2 || null,
        address3: address3 || null,
        taluka: taluka || null,
        district: district || null,
        stdCode: stdCode || null,
        faxNo: faxNo || null,
        contactPerson: contactPerson || null,
        mobileNumber: mobileNumber || null,
        esiNumber: esiNumber || null,
        esiBranchOffice: esiBranchOffice || null,
        profTaxRegNo: profTaxRegNo || null,
        gstNumber: gstNumber ? String(gstNumber).toUpperCase() : null,
        shopsEstNumber: shopsEstNumber || null,
        shopsEstFrom: toDateOrNull(shopsEstFrom),
        shopsEstTo: toDateOrNull(shopsEstTo),
      },
      include: {
        company: { select: { id: true, name: true, code: true } },
      },
    });

    return NextResponse.json({ branch }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('Branches POST error:', error);
    return NextResponse.json({ error: 'Failed to create branch' }, { status: 500, headers: corsHeaders() });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const authInfo = await getAuthInfo(req);
    if (!authInfo) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, authInfo.role);

    // Only admins can update branches
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(authInfo.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const body = await req.json();
    const { id, ...updateData } = body;

    if (!id) {
      return NextResponse.json({ error: 'Branch ID is required' }, { status: 400, headers: corsHeaders() });
    }

    const existing = await db.branch.findUnique({
      where: { id },
      include: { company: { select: { id: true, companyGroup: { select: { tenantId: true } } } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Branch not found' }, { status: 404, headers: corsHeaders() });
    }

    // Verify ownership for non-super_admin
    if (authInfo.role !== 'super_admin' && existing.company?.companyGroup?.tenantId !== authInfo.tenantId) {
      return NextResponse.json({ error: 'Branch does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    // ─── Server-side validation ───
    if (updateData.phone && typeof updateData.phone === 'string') {
      const phoneResult = validatePhone(updateData.phone);
      if (!phoneResult.valid) {
        return NextResponse.json({ error: phoneResult.error }, { status: 400, headers: corsHeaders() });
      }
    }
    if (updateData.email && typeof updateData.email === 'string') {
      const emailResult = validateEmail(updateData.email);
      if (!emailResult.valid) {
        return NextResponse.json({ error: emailResult.error }, { status: 400, headers: corsHeaders() });
      }
    }

    // ─── Company Module UI extension (Dec 2026): normalise extended fields ───
    // DateTime fields arrive as ISO strings from the UI — Prisma needs Date
    // objects; empty strings become null. plantId is validated when set.
    for (const df of ['shopsEstFrom', 'shopsEstTo']) {
      if (updateData[df] !== undefined) {
        const v = updateData[df];
        if (v === null || v === '') { updateData[df] = null; continue; }
        const d = new Date(String(v));
        updateData[df] = isNaN(d.getTime()) ? null : d;
      }
    }
    if (typeof updateData.gstNumber === 'string' && updateData.gstNumber) {
      updateData.gstNumber = updateData.gstNumber.toUpperCase();
    }
    if (updateData.plantId !== undefined) {
      const pid = updateData.plantId;
      if (pid === null || pid === '' || pid === 'none') {
        updateData.plantId = null;
      } else {
        const plant = await db.plant.findUnique({ where: { id: String(pid) }, select: { id: true, companyId: true } }).catch(() => null);
        if (!plant) {
          return NextResponse.json({ error: 'Linked plant not found' }, { status: 404, headers: corsHeaders() });
        }
        if (plant.companyId !== existing.companyId) {
          return NextResponse.json({ error: 'The selected plant belongs to a different company' }, { status: 400, headers: corsHeaders() });
        }
        updateData.plantId = plant.id;
      }
    }

    const branch = await db.branch.update({
      where: { id },
      data: updateData,
      include: {
        company: { select: { id: true, name: true, code: true } },
      },
    });

    return NextResponse.json({ branch }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Branches PUT error:', error);
    return NextResponse.json({ error: 'Failed to update branch' }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const authInfo = await getAuthInfo(req);
    if (!authInfo) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    }
    // BUG_545 — Super Admin writes carry the selected tenant
    const db = await resolveScopedDb(req, authInfo.role);

    // Only admins can delete branches
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(authInfo.role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Branch ID is required' }, { status: 400, headers: corsHeaders() });
    }

    const existing = await db.branch.findUnique({
      where: { id },
      include: { company: { select: { id: true, companyGroup: { select: { tenantId: true } } } } },
    });
    if (!existing) {
      return NextResponse.json({ error: 'Branch not found' }, { status: 404, headers: corsHeaders() });
    }

    // Verify ownership for non-super_admin
    if (authInfo.role !== 'super_admin' && existing.company?.companyGroup?.tenantId !== authInfo.tenantId) {
      return NextResponse.json({ error: 'Branch does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    await db.branch.delete({ where: { id } });
    return NextResponse.json({ message: 'Branch deleted' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('Branches DELETE error:', error);
    return NextResponse.json({ error: 'Failed to delete branch' }, { status: 500, headers: corsHeaders() });
  }
}
