import { NextRequest, NextResponse } from 'next/server';
import { getDb, getDbForTenantById } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';
import { validateEmail, validatePhone } from '@/lib/validators';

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

async function requireAuth(req: NextRequest) {
  const token = getTokenFromHeaders(req);
  if (!token) return null;
  const decoded = await verifyToken(token);
  if (!decoded) return null;
  return decoded;
}

/**
 * BUG_545 — tenant id for a write: a Super Admin carries the SELECTED tenant
 * (?tenantId= or body.tenantId); tenant users stay on their own tenant.
 */
function scopedTenantIdFor(req: NextRequest, role: string, callerTenantId: string, body?: { tenantId?: unknown }): string | null {
  if (role !== 'super_admin') return callerTenantId || null;
  const q = new URL(req.url).searchParams.get('tenantId');
  if (q) return q;
  if (body && typeof body.tenantId === 'string' && body.tenantId) return body.tenantId;
  return callerTenantId || null;
}

// ─── Belt-and-suspenders schema safety (per-process, cached) ───
// The build-time tenant-schema-sync.js creates the Plant table + Branch
// extension columns on every tenant DB. This helper re-asserts them on the
// resolved tenant DB so a missed build sync can never 500 the module.
const SCHEMA_OK = new WeakSet<object>();
async function ensurePlantSchema(db: any) {
  if (!db || SCHEMA_OK.has(db)) return;
  try {
    await db.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "Plant" (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "code" TEXT,
        "companyId" TEXT NOT NULL,
        "establishmentDate" TIMESTAMP(3),
        "address1" TEXT,
        "address2" TEXT,
        "address3" TEXT,
        "pinCode" TEXT,
        "taluka" TEXT,
        "city" TEXT,
        "district" TEXT,
        "state" TEXT,
        "country" TEXT,
        "stdCode" TEXT,
        "phone" TEXT,
        "faxNo" TEXT,
        "email" TEXT,
        "contactPerson" TEXT,
        "mobileNumber" TEXT,
        "pfDate" TIMESTAMP(3),
        "pfSubCode" TEXT,
        "profTaxRegNo" TEXT,
        "lwfReg" TEXT,
        "tin" TEXT,
        "licences" JSONB,
        "status" TEXT NOT NULL DEFAULT 'active',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Plant_pkey" PRIMARY KEY ("id")
      )`);
    await db.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Plant_companyId_idx" ON "Plant"("companyId")`);
    for (const col of ['plantId', 'address2', 'address3', 'taluka', 'district', 'stdCode', 'faxNo', 'contactPerson', 'mobileNumber', 'esiNumber', 'esiBranchOffice', 'profTaxRegNo', 'gstNumber', 'shopsEstNumber']) {
      await db.$executeRawUnsafe(`ALTER TABLE "Branch" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
    }
    for (const col of ['shopsEstFrom', 'shopsEstTo']) {
      await db.$executeRawUnsafe(`ALTER TABLE "Branch" ADD COLUMN IF NOT EXISTS "${col}" TIMESTAMP(3)`);
    }
    for (const col of ['companyType', 'industryType', 'natureOfBusiness', 'address2', 'address3', 'taluka', 'district', 'stdCode', 'faxNo', 'pan', 'tan', 'tin', 'pfNumber', 'gratuityRegNo']) {
      await db.$executeRawUnsafe(`ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
    }
    for (const col of ['establishmentDate', 'pfFromDate', 'pfToDate']) {
      await db.$executeRawUnsafe(`ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "${col}" TIMESTAMP(3)`);
    }
    await db.$executeRawUnsafe(`ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "regAddress" JSONB`);
    SCHEMA_OK.add(db);
  } catch (e) {
    // Non-fatal: build-time sync likely already created everything.
    console.warn('[plants] proactive schema ensure failed (non-fatal):', e instanceof Error ? e.message : e);
  }
}

// Normalise the licence register: [{ name, number, fromDate, toDate }]
function cleanLicences(raw: unknown): any[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l: any) => l && (l.number || l.name))
    .map((l: any) => ({
      name: String(l.name || ''),
      number: String(l.number || ''),
      fromDate: l.fromDate || null,
      toDate: l.toDate || null,
    }));
}

// Date fields the API accepts (ISO strings from the UI <input type="date">)
const PLANT_DATE_FIELDS = ['establishmentDate', 'pfDate'] as const;
function toDateOrNull(v: unknown): Date | null {
  if (!v || typeof v !== 'string') return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

function pickPlantData(body: Record<string, unknown>) {
  const data: Record<string, unknown> = {};
  const strFields = ['name', 'code', 'address1', 'address2', 'address3', 'pinCode', 'taluka', 'city', 'district', 'state', 'country', 'stdCode', 'phone', 'faxNo', 'email', 'contactPerson', 'mobileNumber', 'pfSubCode', 'profTaxRegNo', 'lwfReg', 'tin', 'status'];
  for (const f of strFields) {
    if (body[f] !== undefined) data[f] = body[f] === null || body[f] === '' ? null : String(body[f]);
  }
  for (const f of PLANT_DATE_FIELDS) {
    if (body[f] !== undefined) data[f] = toDateOrNull(body[f]);
  }
  if (body.licences !== undefined) data.licences = cleanLicences(body.licences);
  return data;
}

// GET /api/plants — list plants (tenant-scoped; optional ?companyId=)
export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const decoded = await requireAuth(req);
    if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const role = (decoded.role as string) || 'employee';
    const callerTenantId = decoded.tenantId as string;

    const { searchParams } = new URL(req.url);
    const requestedTenantId = searchParams.get('tenantId');
    const requestedCompanyId = searchParams.get('companyId');

    const effectiveTenantId = role === 'super_admin' ? requestedTenantId || null : callerTenantId;
    const dataDb = effectiveTenantId ? await getDbForTenantById(effectiveTenantId) : db;
    await ensurePlantSchema(dataDb);

    const where: Record<string, unknown> = {};
    if (requestedCompanyId) {
      where.companyId = requestedCompanyId;
      if (role !== 'super_admin') {
        where.company = { companyGroup: { tenantId: callerTenantId } };
      }
    } else if (effectiveTenantId) {
      const groups = await dataDb.companyGroup.findMany({ where: { tenantId: effectiveTenantId }, select: { id: true } });
      const companies = await dataDb.company.findMany({ where: { companyGroupId: { in: groups.map((g) => g.id) } }, select: { id: true } });
      where.companyId = { in: companies.map((c) => c.id) };
    }

    const plants = await dataDb.plant.findMany({
      where,
      include: {
        company: { select: { id: true, name: true, code: true } },
        _count: { select: { branches: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return NextResponse.json({ plants }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('Get plants error:', error);
    return NextResponse.json({ plants: [] }, { headers: corsHeaders() });
  }
}

// POST /api/plants — create (super_admin / tenant_admin / ceo / admin)
export async function POST(req: NextRequest) {
  const db = await getDb(req);
  try {
    const tenantBlock = await checkTenantStatusOrBlock(req, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const decoded = await requireAuth(req);
    if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const role = (decoded.role as string) || 'employee';
    const callerTenantId = decoded.tenantId as string;
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(role)) {
      return NextResponse.json({ error: 'Only admins can create plants' }, { status: 403, headers: corsHeaders() });
    }

    const body = await req.json();
    const companyId = body.companyId;
    if (!body.name || !companyId) {
      return NextResponse.json({ error: 'Plant name and company are required' }, { status: 400, headers: corsHeaders() });
    }

    const targetTenantId = role === 'super_admin' ? (body.tenantId || callerTenantId) : callerTenantId;
    const dataDb = targetTenantId ? await getDbForTenantById(targetTenantId) : db;
    await ensurePlantSchema(dataDb);

    // Company must belong to the caller's tenant
    const company = await dataDb.company.findUnique({
      where: { id: companyId },
      include: { companyGroup: { select: { id: true, name: true, tenantId: true } } },
    });
    if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404, headers: corsHeaders() });
    if (role !== 'super_admin' && company.companyGroup?.tenantId !== callerTenantId) {
      return NextResponse.json({ error: 'Company does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    // Plant limit from Company Settings (default 2, per the reference doc)
    let maxPlants = 2;
    try {
      const s = await dataDb.employeeModuleSetting.findUnique({
        where: { tenantId_section: { tenantId: targetTenantId || callerTenantId || '', section: 'company_module' } },
      });
      const cfg = s?.value ? JSON.parse(s.value) : null;
      if (cfg?.plantsPerCompany && Number(cfg.plantsPerCompany) > 0) maxPlants = Number(cfg.plantsPerCompany);
    } catch { /* default 2 */ }

    const current = await dataDb.plant.count({ where: { companyId } });
    if (current >= maxPlants) {
      return NextResponse.json(
        { error: `Plant limit reached (${current} of ${maxPlants} used for "${company.name}"). Change it in Company Settings.`, code: 'PLANT_LIMIT_REACHED', limit: maxPlants, current },
        { status: 403, headers: corsHeaders() }
      );
    }

    // Duplicate plant name within the company
    const dup = await dataDb.plant.findFirst({ where: { companyId, name: { equals: String(body.name).trim(), mode: 'insensitive' } } });
    if (dup) {
      return NextResponse.json({ error: 'A plant with this name already exists for this company' }, { status: 400, headers: corsHeaders() });
    }

    if (body.email) {
      const emailResult = validateEmail(String(body.email));
      if (!emailResult.valid) return NextResponse.json({ error: emailResult.error }, { status: 400, headers: corsHeaders() });
    }
    if (body.mobileNumber) {
      const phoneResult = validatePhone(String(body.mobileNumber));
      if (!phoneResult.valid) return NextResponse.json({ error: phoneResult.error }, { status: 400, headers: corsHeaders() });
    }

    const data = pickPlantData(body);
    data.companyId = companyId;
    data.name = String(body.name).trim();

    const plant = await dataDb.plant.create({
      data: data as any,
      include: { company: { select: { id: true, name: true, code: true } }, _count: { select: { branches: true } } },
    });

    return NextResponse.json({ plant }, { status: 201, headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('Create plant error:', error);
    return NextResponse.json({ error: 'Failed to create plant' }, { status: 500, headers: corsHeaders() });
  }
}

// PUT /api/plants — update
export async function PUT(req: NextRequest) {
  const db = await getDb(req);
  try {
    const tenantBlock = await checkTenantStatusOrBlock(req, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const decoded = await requireAuth(req);
    if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const role = (decoded.role as string) || 'employee';
    const callerTenantId = decoded.tenantId as string;
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(role)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403, headers: corsHeaders() });
    }

    const body = await req.json();
    if (!body.id) return NextResponse.json({ error: 'Plant ID is required' }, { status: 400, headers: corsHeaders() });

    // BUG_545 — Super Admin carries the selected tenant
    const scopedTenantId = scopedTenantIdFor(req, role, callerTenantId, body);
    const updateDb = scopedTenantId ? await getDbForTenantById(scopedTenantId) : db;
    await ensurePlantSchema(updateDb);

    const existing = await updateDb.plant.findUnique({
      where: { id: body.id },
      include: { company: { include: { companyGroup: { select: { tenantId: true } } } } },
    });
    if (!existing) return NextResponse.json({ error: 'Plant not found' }, { status: 404, headers: corsHeaders() });
    if (role !== 'super_admin' && existing.company?.companyGroup?.tenantId !== callerTenantId) {
      return NextResponse.json({ error: 'Plant does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    if (body.email) {
      const emailResult = validateEmail(String(body.email));
      if (!emailResult.valid) return NextResponse.json({ error: emailResult.error }, { status: 400, headers: corsHeaders() });
    }
    if (body.mobileNumber) {
      const phoneResult = validatePhone(String(body.mobileNumber));
      if (!phoneResult.valid) return NextResponse.json({ error: phoneResult.error }, { status: 400, headers: corsHeaders() });
    }

    const data = pickPlantData(body);
    const plant = await updateDb.plant.update({
      where: { id: body.id },
      data: data as any,
      include: { company: { select: { id: true, name: true, code: true } }, _count: { select: { branches: true } } },
    });

    return NextResponse.json({ plant }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('Update plant error:', error);
    return NextResponse.json({ error: 'Failed to update plant' }, { status: 500, headers: corsHeaders() });
  }
}

// DELETE /api/plants?id=xxx
export async function DELETE(req: NextRequest) {
  const db = await getDb(req);
  try {
    const tenantBlock = await checkTenantStatusOrBlock(req, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const decoded = await requireAuth(req);
    if (!decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const role = (decoded.role as string) || 'employee';
    const callerTenantId = decoded.tenantId as string;
    if (!['super_admin', 'tenant_admin', 'ceo'].includes(role)) {
      return NextResponse.json({ error: 'Only admins can delete plants' }, { status: 403, headers: corsHeaders() });
    }

    const id = new URL(req.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'Plant ID is required' }, { status: 400, headers: corsHeaders() });

    // BUG_545 — Super Admin carries the selected tenant
    const scopedTenantId = scopedTenantIdFor(req, role, callerTenantId);
    const deleteDb = scopedTenantId ? await getDbForTenantById(scopedTenantId) : db;
    await ensurePlantSchema(deleteDb);

    const existing = await deleteDb.plant.findUnique({
      where: { id },
      include: { company: { include: { companyGroup: { select: { tenantId: true } } } } },
    });
    if (!existing) return NextResponse.json({ error: 'Plant not found' }, { status: 404, headers: corsHeaders() });
    if (role !== 'super_admin' && existing.company?.companyGroup?.tenantId !== callerTenantId) {
      return NextResponse.json({ error: 'Plant does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    // Detach branches pointing at this plant so the FK never blocks the delete
    await deleteDb.branch.updateMany({ where: { plantId: id }, data: { plantId: null } });
    await deleteDb.plant.delete({ where: { id } });

    return NextResponse.json({ message: 'Plant deleted' }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('Delete plant error:', error);
    return NextResponse.json({ error: 'Failed to delete plant' }, { status: 500, headers: corsHeaders() });
  }
}
