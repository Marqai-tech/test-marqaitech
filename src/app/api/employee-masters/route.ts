import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { getCompanyFilter } from '@/lib/companyScope';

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

// ─── Master types ───
// grades | employmentTypes | customFields | exitReasons (page keys)
// + Company Module masters (Dec 2026): cost centers, sub departments,
//   employee sub types, contractors, roles, banks, countries, currencies.
const TYPES: Record<string, string> = {
  grades: 'grade',
  grade: 'grade',
  employmenttypes: 'employment_type',
  employmenttype: 'employment_type',
  customfields: 'custom_field',
  customfield: 'custom_field',
  exitreasons: 'exit_reason',
  exitreason: 'exit_reason',
  costcenter: 'cost_center',
  costcenters: 'cost_center',
  cost_center: 'cost_center',
  subdept: 'sub_department',
  subdepartments: 'sub_department',
  subdepartment: 'sub_department',
  sub_department: 'sub_department',
  empsub: 'employee_sub_type',
  employeesubtypes: 'employee_sub_type',
  employeesubtype: 'employee_sub_type',
  employee_subtype: 'employee_sub_type',
  employee_sub_type: 'employee_sub_type',
  contractor: 'contractor',
  contractors: 'contractor',
  role: 'role',
  roles: 'role',
  bank: 'bank',
  banks: 'bank',
  country: 'country',
  countries: 'country',
  currency: 'currency',
  currencies: 'currency',
};
function normType(raw: string | null): string | null {
  if (!raw) return null;
  return TYPES[raw.toLowerCase().replace(/[\s_-]+/g, '')] || null;
}

// Reference-UI defaults, seeded the first time a master is read (per scope).
const DEFAULTS: Record<string, Array<{ name: string; code: string; extra: string; section?: string; options?: string; mandatory?: boolean }>> = {
  grade: [
    { name: 'L1', code: 'Executive', extra: '₹ 40L+' },
    { name: 'L2', code: 'Manager', extra: '₹ 18–40L' },
    { name: 'L3', code: 'Senior', extra: '₹ 9–18L' },
    { name: 'L4', code: 'Associate', extra: '₹ 4–9L' },
  ],
  employment_type: [
    { name: 'Full-time', code: 'FT', extra: 'Yes' },
    { name: 'Part-time', code: 'PT', extra: 'Yes' },
    { name: 'Contract', code: 'CT', extra: 'No' },
    { name: 'Intern', code: 'IN', extra: 'No' },
  ],
  custom_field: [
    { name: 'T-shirt Size', code: 'Dropdown', extra: 'Personal', section: 'Personal' },
    { name: 'Laptop Preference', code: 'Dropdown', extra: 'Job', section: 'Job' },
    { name: 'Vaccination Status', code: 'Yes/No', extra: 'Personal', section: 'Personal' },
  ],
  exit_reason: [
    { name: 'Better opportunity', code: 'Voluntary', extra: '—' },
    { name: 'Relocation', code: 'Voluntary', extra: '—' },
    { name: 'Performance', code: 'Involuntary', extra: '—' },
  ],
  // ─── Company Module masters (reference "Company Module Masters" doc) ───
  cost_center: [
    { name: 'Corporate', code: 'CC-001', extra: 'Group overheads' },
    { name: 'Engineering', code: 'CC-002', extra: 'Product development' },
    { name: 'Operations', code: 'CC-003', extra: 'Delivery & support' },
    { name: 'Sales & Marketing', code: 'CC-004', extra: 'Growth functions' },
  ],
  sub_department: [
    { name: 'Frontend', code: 'SDP-001', extra: 'Software Development' },
    { name: 'Backend', code: 'SDP-002', extra: 'Software Development' },
    { name: 'Automation', code: 'SDP-003', extra: 'Quality Assurance' },
    { name: 'Logistics', code: 'SDP-004', extra: 'Operations' },
  ],
  employee_sub_type: [
    { name: 'Permanent', code: 'EST-001', extra: 'Full-time' },
    { name: 'Trainee', code: 'EST-002', extra: 'Full-time' },
    { name: 'Fixed-term', code: 'EST-003', extra: 'Contract' },
    { name: 'Summer intern', code: 'EST-004', extra: 'Intern' },
  ],
  contractor: [
    { name: 'Sai Manpower Services', code: 'VND-001', extra: 'Labour supply' },
    { name: 'Shree Facility Mgmt', code: 'VND-002', extra: 'Housekeeping & security' },
  ],
  role: [
    { name: 'Tenant Admin', code: 'ROL-001', extra: 'Full tenant control' },
    { name: 'HR Admin', code: 'ROL-002', extra: 'People processes' },
    { name: 'HR Executive', code: 'ROL-003', extra: 'Day-to-day HR ops' },
    { name: 'Manager', code: 'ROL-004', extra: 'Team approvals' },
    { name: 'Employee', code: 'ROL-005', extra: 'Self service' },
  ],
  bank: [
    { name: 'HDFC Bank', code: 'Madhapur', extra: 'HDFC0001234' },
    { name: 'ICICI Bank', code: 'Gachibowli', extra: 'ICIC0004567' },
    { name: 'State Bank of India', code: 'Hitech City', extra: 'SBIN0012345' },
  ],
  country: [
    { name: 'India', code: 'CTY-001', extra: 'IN' },
    { name: 'United Arab Emirates', code: 'CTY-002', extra: 'AE' },
    { name: 'United States', code: 'CTY-003', extra: 'US' },
  ],
  currency: [
    { name: 'Indian Rupee (INR)', code: 'CUR-001', extra: '1.00' },
    { name: 'US Dollar (USD)', code: 'CUR-002', extra: '84.20' },
    { name: 'UAE Dirham (AED)', code: 'CUR-003', extra: '22.93' },
  ],
};

// Legacy JSON-blob keys in EmployeeSetting.configurationMasters → master types
const LEGACY_KEYS: Record<string, string> = {
  grade: 'grades',
  employment_type: 'employmentTypes',
  custom_field: 'customFields',
  exit_reason: 'exitReasons',
};

async function ensureTable(db: any) {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "EmployeeMasterItem" (
      "id" TEXT NOT NULL,
      "type" TEXT NOT NULL,
      "companyId" TEXT,
      "name" TEXT NOT NULL,
      "code" TEXT,
      "extra" TEXT,
      "section" TEXT,
      "options" TEXT,
      "mandatory" BOOLEAN NOT NULL DEFAULT false,
      "costCenter" TEXT,
      "description" TEXT,
      "status" TEXT NOT NULL DEFAULT 'active',
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
      CONSTRAINT "EmployeeMasterItem_pkey" PRIMARY KEY ("id")
    )`);
  await db.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS "EmployeeMasterItem_type_companyId_idx" ON "EmployeeMasterItem"("type", "companyId")`,
  );
}

// Resolve the company scope for a request: companyId string or null (global)
async function resolveCompanyId(request: Request): Promise<string | null> {
  try {
    const filter = await getCompanyFilter(request);
    if (filter && typeof filter === 'object' && 'companyId' in filter) {
      return (filter as any).companyId ?? null;
    }
  } catch { /* fall through */ }
  const q = new URL(request.url).searchParams.get('companyId');
  return q || null;
}

// Best-effort usage counts
async function usageCounts(db: any, type: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  try {
    if (type === 'employment_type') {
      const groups = await db.employee.groupBy({ by: ['employeeType'], _count: { _all: true } });
      const MAP: Record<string, string> = {
        FT: 'full_time', 'Full-time': 'full_time', PT: 'part_time', 'Part-time': 'part_time',
        CT: 'contract', Contract: 'contract', Temporary: 'temporary', TM: 'temporary',
        Consultant: 'consultant', CN: 'consultant', IN: 'internship', Intern: 'internship',
      };
      for (const g of groups) {
        const t = (g.employeeType || '').toLowerCase();
        for (const [alias, canon] of Object.entries(MAP)) {
          if (canon === t || alias.toLowerCase() === t) {
            counts[alias] = g._count?._all || g._count || 0;
            if (!counts[canon]) counts[canon] = counts[alias];
          }
        }
      }
    } else if (type === 'exit_reason') {
      const groups = await db.separation.groupBy({ by: ['reason'], _count: { _all: true } });
      for (const g of groups) counts[g.reason] = g._count?._all || g._count || 0;
    } else if (type === 'sub_department') {
      // Sub departments live as Employee.subDepartment name strings
      const groups = await db.employee.groupBy({ by: ['subDepartment'], _count: { _all: true } }).catch(() => []);
      for (const g of groups) if (g.subDepartment) counts[g.subDepartment] = g._count?._all || g._count || 0;
    } else if (type === 'contractor') {
      const groups = await db.employee.groupBy({ by: ['contractorName'], _count: { _all: true } }).catch(() => []);
      for (const g of groups) if (g.contractorName) counts[g.contractorName] = g._count?._all || g._count || 0;
    } else if (type === 'bank') {
      const groups = await db.employee.groupBy({ by: ['bankName'], _count: { _all: true } }).catch(() => []);
      for (const g of groups) if (g.bankName) counts[g.bankName] = g._count?._all || g._count || 0;
    } else if (type === 'role') {
      const groups = await db.user.groupBy({ by: ['role'], _count: { _all: true } }).catch(() => []);
      for (const g of groups) if (g.role) counts[g.role] = g._count?._all || g._count || 0;
    } else if (type === 'cost_center') {
      const groups = await db.employee.groupBy({ by: ['costCenter'], _count: { _all: true } }).catch(() => []);
      for (const g of groups) if (g.costCenter) counts[g.costCenter] = g._count?._all || g._count || 0;
    }
  } catch { /* non-critical */ }
  return counts;
}

/**
 * GET /api/employee-masters?type=grades
 * Returns the master items for the caller's company scope. Seeds reference
 * defaults (migrating any legacy JSON-blob rows) the first time.
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const type = normType(new URL(request.url).searchParams.get('type'));
    if (!type) {
      return NextResponse.json({ error: 'type must be one of: grades, employmentTypes, customFields, exitReasons' }, { status: 400, headers: corsHeaders() });
    }
    const companyId = await resolveCompanyId(request);

    await ensureTable(db);

    let items: any[] = await db.employeeMasterItem.findMany({
      where: { type, companyId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    // First read for this scope: migrate legacy JSON blob, else seed defaults.
    if (items.length === 0) {
      let migrated = false;
      try {
        const legacyRow = await db.$queryRawUnsafe(
          `SELECT "value" FROM "EmployeeSetting" WHERE "key" = 'employee_module_settings' LIMIT 1`,
        ) as any[];
        if (legacyRow?.[0]?.value) {
          let value = legacyRow[0].value;
          if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = null; } }
          const legacy = value?.configurationMasters?.[LEGACY_KEYS[type]];
          if (Array.isArray(legacy) && legacy.length > 0) {
            const seed = legacy.filter((r: any) => r?.name).map((r: any, i: number) => ({
              id: `emi-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
              type, companyId,
              name: String(r.name), code: r.code != null ? String(r.code) : null,
              extra: r.extra != null ? String(r.extra) : null,
              section: type === 'custom_field' ? (r.extra || null) : null,
              options: r.options || null,
              mandatory: !!r.mandatory,
              status: r.status || 'active',
              sortOrder: i,
            }));
            if (seed.length) {
              await db.employeeMasterItem.createMany({ data: seed });
              migrated = true;
            }
          }
        }
      } catch { /* no legacy data */ }

      if (!migrated) {
        await db.employeeMasterItem.createMany({
          data: DEFAULTS[type].map((d, i) => ({
            type, companyId,
            name: d.name, code: d.code, extra: d.extra,
            section: d.section || null, options: d.options || null,
            mandatory: !!d.mandatory, status: 'active', sortOrder: i,
          })),
        });
      }

      items = await db.employeeMasterItem.findMany({
        where: { type, companyId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
    }

    // Enrich with usage counts
    const counts = await usageCounts(db, type);
    const data = items.map((it: any) => ({
      ...it,
      count: counts[it.name] ?? counts[it.code] ?? 0,
    }));

    return NextResponse.json({ items: data }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * POST /api/employee-masters
 * Body: { type, name, code?, extra?, section?, options?, mandatory?, status? }
 */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400, headers: corsHeaders() });

    const type = normType(body.type);
    if (!type) return NextResponse.json({ error: 'type must be one of: grades, employmentTypes, customFields, exitReasons' }, { status: 400, headers: corsHeaders() });
    if (!body.name || typeof body.name !== 'string') return NextResponse.json({ error: 'name is required' }, { status: 400, headers: corsHeaders() });

    const companyId = await resolveCompanyId(request);
    await ensureTable(db);

    const last = await db.employeeMasterItem.findFirst({
      where: { type, companyId },
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });

    const item = await db.employeeMasterItem.create({
      data: {
        type, companyId,
        name: body.name.trim(),
        code: body.code ? String(body.code).trim() : body.name.trim().substring(0, 3).toUpperCase(),
        extra: body.extra ?? null,
        section: body.section ?? (type === 'custom_field' ? 'Personal' : null),
        options: body.options ?? null,
        mandatory: !!body.mandatory,
        costCenter: body.costCenter ?? null,
        description: body.description ?? null,
        status: body.status || 'active',
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });

    return NextResponse.json({ item }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters POST] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * PUT /api/employee-masters
 * Body: { id, name?, code?, extra?, section?, options?, mandatory?, status? }
 */
export async function PUT(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const body = await request.json().catch(() => null);
    if (!body?.id) return NextResponse.json({ error: 'id is required' }, { status: 400, headers: corsHeaders() });

    await ensureTable(db);

    const existing = await db.employeeMasterItem.findUnique({ where: { id: body.id } });
    if (!existing) return NextResponse.json({ error: 'Item not found' }, { status: 404, headers: corsHeaders() });

    // Scope guard: a company-scoped caller cannot touch other companies' rows
    const companyId = await resolveCompanyId(request);
    if (companyId && existing.companyId && existing.companyId !== companyId) {
      return NextResponse.json({ error: 'Forbidden: item belongs to another company' }, { status: 403, headers: corsHeaders() });
    }

    const data: any = {};
    if (body.name != null) data.name = String(body.name).trim();
    if (body.code != null) data.code = String(body.code).trim();
    if (body.extra != null) data.extra = body.extra;
    if (body.section != null) data.section = body.section;
    if (body.options != null) data.options = body.options;
    if (body.mandatory != null) data.mandatory = !!body.mandatory;
    if (body.costCenter != null) data.costCenter = body.costCenter;
    if (body.description != null) data.description = body.description;
    if (body.status != null) data.status = body.status;
    if (body.sortOrder != null) data.sortOrder = body.sortOrder;

    const item = await db.employeeMasterItem.update({ where: { id: body.id }, data });
    return NextResponse.json({ item }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters PUT] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * DELETE /api/employee-masters?id=xxx
 */
export async function DELETE(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const id = new URL(request.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400, headers: corsHeaders() });

    await ensureTable(db);

    const existing = await db.employeeMasterItem.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Item not found' }, { status: 404, headers: corsHeaders() });

    const companyId = await resolveCompanyId(request);
    if (companyId && existing.companyId && existing.companyId !== companyId) {
      return NextResponse.json({ error: 'Forbidden: item belongs to another company' }, { status: 403, headers: corsHeaders() });
    }

    await db.employeeMasterItem.delete({ where: { id } });
    return NextResponse.json({ message: 'Item deleted' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters DELETE] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
