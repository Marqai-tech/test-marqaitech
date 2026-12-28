/**
 * GET  /api/company-settings  — read the Company Module settings for the tenant
 * PUT  /api/company-settings  — save them (admin roles only)
 *
 * Settings live in EmployeeModuleSetting (tenantId, section='company_module',
 * value = JSON payload) so they stay per-tenant and survive across the
 * dedicated-tenant-database architecture. The GET seeds reference defaults
 * the first time (mirrors the "Company Module Masters" document):
 *
 *   plantsPerCompany ......... max plants per company (default 2)
 *   branchMustLinkPlant ...... locked true (reference: required)
 *   enableSubDepartments ..... sub-department master on/off
 *   enableCostCenters ........ cost-center master on/off (payroll costing)
 *   enableContractor ......... contractor master on/off
 *   idFormats ................ prefix/separator/digits for auto-generated IDs
 *   orgDefaults .............. FY start, base currency, date format, timezone
 *   validations .............. format toggles + expiry reminder window
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb, getDbForTenantById } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const SECTION = 'company_module';

export const DEFAULT_SETTINGS = {
  plantsPerCompany: 2,
  branchMustLinkPlant: true,
  enableSubDepartments: true,
  enableCostCenters: true,
  enableContractor: true,
  orgDefaults: {
    fyStart: 'April',
    baseCurrency: 'Indian Rupee (INR)',
    defaultCountry: 'India',
    dateFormat: 'dd/mm/yyyy',
    timezone: '(GMT+5:30) Asia/Kolkata',
    weekStartsOn: 'Monday',
  },
  idFormats: {
    cost_center: { prefix: 'CC', separator: '-', digits: 3 },
    sub_department: { prefix: 'SDP', separator: '-', digits: 3 },
    designation: { prefix: 'DSG', separator: '-', digits: 3 },
    grade: { prefix: 'GRD', separator: '-', digits: 3 },
    employment_type: { prefix: 'ET', separator: '-', digits: 3 },
    employee_sub_type: { prefix: 'EST', separator: '-', digits: 3 },
    contractor: { prefix: 'VND', separator: '-', digits: 3 },
    role: { prefix: 'ROL', separator: '-', digits: 3 },
    bank: { prefix: 'BNK', separator: '-', digits: 3 },
    country: { prefix: 'CTY', separator: '-', digits: 3 },
    currency: { prefix: 'CUR', separator: '-', digits: 3 },
  },
  validations: {
    autoFillFromPin: true,
    allowManualLocation: false,
    offerSameAsCorporate: true,
    PAN: true,
    TAN: true,
    'GST Number': true,
    'IFSC Code': true,
    'Email Id.': true,
    'Mobile Number': true,
    expiryReminderDays: 30,
    expiryNotify: 'Tenant Admin + HR Admin',
  },
};

function mergeDeep(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = mergeDeep(base[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Settings are stored per tenant (EmployeeModuleSetting.tenantId). Tenant users
 * are keyed by their own tenant; a Super Admin carries the SELECTED tenant via
 * ?tenantId= (BUG_545 — "Super admin actions must carry the selected tenant"),
 * falling back to the canonical getDb() router (test platform / demo rules).
 */
async function resolveTenantDb(req: NextRequest) {
  const token = getTokenFromHeaders(req);
  if (!token) return { db: null, decoded: null, tenantId: '' };
  const decoded = await verifyToken(token);
  if (!decoded) return { db: null, decoded: null, tenantId: '' };
  const role = (decoded.role as string) || '';
  const queryTenantId = new URL(req.url).searchParams.get('tenantId') || '';
  const tenantId = role === 'super_admin' ? (queryTenantId || (decoded.tenantId as string) || '') : ((decoded.tenantId as string) || '');
  const db = tenantId ? await getDbForTenantById(tenantId) : await getDb(req);
  return { db, decoded, tenantId };
}

// GET /api/company-settings
export async function GET(req: NextRequest) {
  try {
    const { db, decoded, tenantId } = await resolveTenantDb(req);
    if (!db || !decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });

    let value: Record<string, unknown> | null = null;
    try {
      const row = await db.employeeModuleSetting.findUnique({
        where: { tenantId_section: { tenantId, section: SECTION } },
      });
      if (row?.value) {
        value = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
      }
    } catch {
      // EmployeeModuleSetting table may not exist on a fresh tenant DB yet —
      // defaults are returned below and PUT will create it lazily.
    }

    return NextResponse.json(
      { settings: value ? mergeDeep(DEFAULT_SETTINGS, value) : DEFAULT_SETTINGS, defaults: DEFAULT_SETTINGS, tenantId },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[company-settings GET] Error:', error);
    return NextResponse.json({ settings: DEFAULT_SETTINGS, defaults: DEFAULT_SETTINGS }, { headers: corsHeaders() });
  }
}

// PUT /api/company-settings — admin only, deep-merges over the stored payload
export async function PUT(req: NextRequest) {
  try {
    const block = await checkTenantStatusOrBlock(req, corsHeaders);
    if (block) return block;

    const { db, decoded, tenantId } = await resolveTenantDb(req);
    if (!db || !decoded) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const role = (decoded.role as string) || 'employee';
    if (!['super_admin', 'tenant_admin', 'ceo', 'admin'].includes(role)) {
      return NextResponse.json({ error: 'Only admins can save company settings' }, { status: 403, headers: corsHeaders() });
    }
    if (!tenantId) return NextResponse.json({ error: 'Tenant context missing — select a tenant first' }, { status: 400, headers: corsHeaders() });

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Request body must be a JSON object' }, { status: 400, headers: corsHeaders() });
    }

    // Clamp the structural limits that the reference doc treats as fixed
    const patch = body as Record<string, unknown>;
    if (patch.plantsPerCompany !== undefined) {
      const n = Number(patch.plantsPerCompany);
      patch.plantsPerCompany = Number.isFinite(n) && n >= 1 && n <= 10 ? Math.floor(n) : DEFAULT_SETTINGS.plantsPerCompany;
    }
    if (patch.branchMustLinkPlant !== undefined && patch.branchMustLinkPlant === false) {
      // Reference: branches always link to a plant — locked requirement
      patch.branchMustLinkPlant = true;
    }

    let stored: Record<string, unknown> = {};
    try {
      const row = await db.employeeModuleSetting.findUnique({
        where: { tenantId_section: { tenantId, section: SECTION } },
      });
      if (row?.value) stored = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    } catch { /* first save */ }

    const merged = mergeDeep(mergeDeep(DEFAULT_SETTINGS, stored), patch);

    await db.employeeModuleSetting.upsert({
      where: { tenantId_section: { tenantId, section: SECTION } },
      create: { tenantId, section: SECTION, value: JSON.stringify(merged), updatedById: (decoded.id as string) || null },
      update: { value: JSON.stringify(merged), updatedById: (decoded.id as string) || null },
    });

    return NextResponse.json({ settings: merged, message: 'Settings saved' }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('[company-settings PUT] Error:', error);
    return NextResponse.json({ error: 'Failed to save settings' }, { status: 500, headers: corsHeaders() });
  }
}
