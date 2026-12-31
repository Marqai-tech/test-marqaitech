import { NextResponse } from 'next/server';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { getCompanyFilter, resolveCompanyScope } from '@/lib/companyScope';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';
import { duplicateKey, duplicateKeyOf, duplicateMessage, hideDuplicateMasterItems } from '@/lib/master-duplicates';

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
  // BUG_552 — 'Probation' is an employee STATUS, never an employment type.
  // The reference list is Full-time / Part-time / Contract / Intern only;
  // sub types such as Permanent / Trainee live under the Employee Sub Types
  // master (BUG_546) and 'Probation' tracking belongs to the Probation module.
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
  // HRMS_BUG_564 — the exit-reason master carries BOTH separation lists, told
  // apart by the code: 'Voluntary' = resignation reasons (employee side),
  // 'Involuntary' = termination types (HR side). Each list is clean: no
  // duplicates, no 'Unknown', and 'Performance' is a termination type only.
  exit_reason: [
    { name: 'Better opportunity', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Higher studies', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Relocation', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Personal / family', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Work-life balance', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Manager relationship', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Compensation', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Career growth', code: 'Voluntary', extra: 'Resignation reason' },
    { name: 'Performance', code: 'Involuntary', extra: 'Termination type' },
    { name: 'Misconduct', code: 'Involuntary', extra: 'Termination type' },
    { name: 'Redundancy / Restructuring', code: 'Involuntary', extra: 'Termination type' },
    { name: 'Absconding', code: 'Involuntary', extra: 'Termination type' },
    { name: 'Non-performance during probation', code: 'Involuntary', extra: 'Termination type' },
    { name: 'Other', code: 'Involuntary', extra: 'Termination type' },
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

// Default ID-format prefixes (mirrors /api/company-settings DEFAULT_SETTINGS.idFormats)
const ID_PREFIX: Record<string, string> = {
  cost_center: 'CC', sub_department: 'SDP', designation: 'DSG', grade: 'GRD',
  employment_type: 'ET', employee_sub_type: 'EST', contractor: 'VND', role: 'ROL',
  bank: 'BNK', country: 'CTY', currency: 'CUR', custom_field: 'CF', exit_reason: 'EXR',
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

// ─── BUG_545 — tenant scoping ───
// Masters belong to the TENANT, not to one company switcher selection.
// Before: the list matched `companyId` EXACTLY (null vs a selected company),
// so rows created by a Tenant Admin viewing "all companies" (companyId null)
// were invisible to a Super Admin with a company selected — and vice versa —
// and never reached the Employee module dropdowns. Now:
//   * dedicated tenant DB → every row in that DB is the tenant's → list all;
//   * shared platform DB   → tenant-wide rows (companyId null) + rows of the
//     companies belonging to the caller's / selected tenant.
//   * Super Admin calls carry the selected tenant via ?tenantId= (getDb
//     routes to that tenant's database) — the masters page appends it.
interface MasterScope {
  companyId: string | null;
  tenantId: string | null;
  /** null = dedicated tenant DB (no restriction); otherwise tenant company ids (shared mode) */
  tenantCompanyIds: string[] | null;
  shared: boolean;
  isAdmin: boolean;
}

async function resolveScope(request: Request, db: any, decoded: any): Promise<MasterScope> {
  const role = (decoded.role as string) || 'employee';
  const qTenant = new URL(request.url).searchParams.get('tenantId') || '';
  const tenantId = (role === 'super_admin' ? qTenant : (decoded.tenantId as string) || '') || null;

  let companyId: string | null = null;
  let isAdmin = false;
  try {
    const scope = await resolveCompanyScope(request);
    if (scope) {
      isAdmin = scope.scope === 'all';
      companyId = scope.companyId || null;
    }
  } catch { /* fall through */ }
  if (!companyId) companyId = new URL(request.url).searchParams.get('companyId') || null;

  // The platform DB is shared between tenants without a dedicated database.
  const shared = db === getPlatformDb();
  let tenantCompanyIds: string[] | null = null;
  if (shared && tenantId) {
    try {
      const companies = await db.company.findMany({
        where: { companyGroup: { tenantId } },
        select: { id: true },
      });
      tenantCompanyIds = companies.map((c: { id: string }) => c.id);
    } catch { tenantCompanyIds = null; }
  }
  return { companyId, tenantId, tenantCompanyIds: shared ? tenantCompanyIds : null, shared, isAdmin };
}

function listWhere(type: string, scope: MasterScope): Record<string, unknown> {
  if (scope.shared && scope.tenantCompanyIds !== null) {
    return { type, OR: [{ companyId: null }, { companyId: { in: scope.tenantCompanyIds } }] };
  }
  return { type };
}

// ─── HRMS_BUG_288 / HRMS_BUG_289 — duplicate masters ──────────────────────────
// Keys / list de-duplication live in src/lib/master-duplicates.ts (pure, tested).
interface DuplicateRow { id: string; name: string; code: string | null; extra: string | null; status: string }

/**
 * Finds the row that already occupies `name` (and parent `extra` for parented
 * types) within the caller's tenant scope. `excludeId` is the row being updated.
 */
async function findDuplicate(
  db: Awaited<ReturnType<typeof getDb>>, type: string, scope: MasterScope,
  name: string, extra: unknown, excludeId?: string | null,
): Promise<DuplicateRow | null> {
  const key = duplicateKeyOf(type, name, extra);
  if (!key) return null;
  const rows: DuplicateRow[] = await db.employeeMasterItem.findMany({
    where: listWhere(type, scope),
    select: { id: true, name: true, code: true, extra: true, status: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.find((r) => r.id !== excludeId && duplicateKey(type, r) === key) || null;
}

// ─── BUG_546 — ID generation (EST-001 …) ───
// Next number = highest numeric suffix among the tenant's existing codes of
// the type + 1 (the old client-side `items.length + 1` collided whenever the
// list was filtered). The format comes from Company Settings → ID formats.
async function nextCodeFor(db: any, type: string, scope: MasterScope): Promise<string> {
  let fmt = { prefix: ID_PREFIX[type] || (type.slice(0, 3).toUpperCase()), separator: '-', digits: 3 };
  try {
    const tenantKey = scope.tenantId || '';
    const row = await db.employeeModuleSetting.findUnique({
      where: { tenantId_section: { tenantId: tenantKey, section: 'company_module' } },
    });
    const cfg = row?.value ? JSON.parse(row.value) : null;
    const f = cfg?.idFormats?.[type];
    if (f && typeof f === 'object') {
      fmt = {
        prefix: String(f.prefix || fmt.prefix),
        separator: f.separator == null ? fmt.separator : String(f.separator),
        digits: Number(f.digits) > 0 ? Number(f.digits) : fmt.digits,
      };
    }
  } catch { /* defaults */ }
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc(fmt.prefix)}${esc(fmt.separator)}(\\d+)$`);
  const rows = await db.employeeMasterItem.findMany({
    where: listWhere(type, scope),
    select: { code: true },
  });
  let max = 0;
  for (const r of rows) {
    const m = re.exec(String(r.code || ''));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `${fmt.prefix}${fmt.separator}${String(max + 1).padStart(fmt.digits, '0')}`;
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
    } else if (type === 'employee_sub_type') {
      // BUG_546 — 'Used' for sub types: Employee.employeeSubType is a runtime
      // column (not in the Prisma schema), so count it through raw SQL.
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT "employeeSubType" AS "name", COUNT(*)::int AS "n" FROM "Employee" WHERE "employeeSubType" IS NOT NULL AND "employeeSubType" <> '' GROUP BY "employeeSubType"`,
        ) as Array<{ name: string; n: number }>;
        for (const r of rows) counts[r.name] = Number(r.n) || 0;
      } catch { /* column missing on this tenant DB */ }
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

function authDenied() {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
}

// ─── HRMS_BUG_551 — masters are HR / admin configuration ────────────────────
// Reads stay open (every dropdown in the app consumes them, including the ESS
// onboarding wizard's bank / country pickers) but writes change tenant-wide
// configuration, so they are restricted to the same admin set the Company
// module UI uses (the Create / Edit / Delete buttons are rendered only for
// these roles — src/app/(dashboard)/company/masters/*). Deny-by-default with
// a structured log line, matching the /api/rbac deny logging.
const MASTER_WRITE_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin'];
function masterWriteDenied(
  request: Request,
  decoded: Record<string, unknown> | null,
): NextResponse {
  console.warn(JSON.stringify({
    level: 'DENY',
    tag: '[RBAC][DENY]',
    at: new Date().toISOString(),
    permission: 'company_masters:write',
    reason: 'role not allowed to modify company masters',
    userId: decoded?.userId ?? null,
    userRole: decoded?.role ?? null,
    tenantId: decoded?.tenantId ?? null,
    method: request.method,
    path: new URL(request.url).pathname,
  }));
  return NextResponse.json(
    {
      error: 'Access denied: only administrators can modify company masters.',
      code: 'PERMISSION_DENIED',
      required: 'company_masters:write',
    },
    { status: 403, headers: corsHeaders() },
  );
}

/**
 * GET /api/employee-masters?type=grades
 * Returns the master items for the caller's TENANT scope (BUG_545) — all
 * rows in a dedicated tenant DB, or tenant-wide + tenant-company rows in the
 * shared platform DB. Seeds reference defaults (migrating any legacy JSON-blob
 * rows) the first time. Response: { items, nextCode, scope }.
 *
 * Query options:
 *   employeeType | employeeTypeId  → (BUG_547) sub types under an Employee
 *                                    Type: matches the parent type NAME or CODE
 *                                    (extra column) or an employment_type row id.
 *   includeStatusTypes=1           → (BUG_552) also return 'Probation' rows
 *                                    stored as employment types (hidden by
 *                                    default: Probation is a status).
 *   activeOnly=1                  → only status='active' rows.
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return authDenied();
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const url = new URL(request.url);
    const type = normType(url.searchParams.get('type'));
    if (!type) {
      return NextResponse.json({ error: 'type must be one of: grades, employmentTypes, customFields, exitReasons, costCenters, subDepartments, employeeSubTypes, contractors, roles, banks, countries, currencies' }, { status: 400, headers: corsHeaders() });
    }

    await ensureTable(db);
    const scope = await resolveScope(request, db, decoded);

    let items: any[] = await db.employeeMasterItem.findMany({
      where: listWhere(type, scope),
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
              type, companyId: null,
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

      if (!migrated && DEFAULTS[type]) {
        await db.employeeMasterItem.createMany({
          data: DEFAULTS[type].map((d, i) => ({
            type, companyId: null,
            name: d.name, code: d.code, extra: d.extra,
            section: d.section || null, options: d.options || null,
            mandatory: !!d.mandatory, status: 'active', sortOrder: i,
          })),
        });
      }

      items = await db.employeeMasterItem.findMany({
        where: listWhere(type, scope),
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
    }

    // HRMS_BUG_564 / HRMS_BUG_593 — reconcile the exit-reason master on an
    // existing scope: add the canonical names that are missing, make sure every
    // canonical row carries its Voluntary (resignation reason) / Involuntary
    // (termination type) code, and deactivate 'Unknown' rows plus exact
    // duplicate names (the lowest sortOrder row wins). Idempotent and bounded.
    if (type === 'exit_reason') {
      try {
        const canon = DEFAULTS.exit_reason;
        const canonByKey = new Map(canon.map((d) => [d.name.trim().toLowerCase(), d]));
        const lower = (v: unknown) => String(v || '').trim().toLowerCase();
        const active = items.filter((it) => lower(it.status || 'active') === 'active');
        const activeKeys = new Set(active.map((it) => lower(it.name)).filter(Boolean));
        const toCreate = canon.filter((d) => !activeKeys.has(d.name.trim().toLowerCase()));
        let changed = false;
        if (toCreate.length) {
          const maxSort = items.reduce((m, it) => Math.max(m, Number(it.sortOrder) || 0), 0);
          await db.employeeMasterItem.createMany({
            data: toCreate.map((d, i) => ({ type, companyId: null, name: d.name, code: d.code, extra: d.extra, status: 'active', sortOrder: maxSort + 1 + i })),
          });
          changed = true;
        }
        for (const it of active) {
          const d = canonByKey.get(lower(it.name));
          if (d && lower(it.code) !== d.code.toLowerCase()) {
            await db.employeeMasterItem.update({ where: { id: it.id }, data: { code: d.code, extra: d.extra } });
            changed = true;
          }
        }
        const seen = new Set<string>();
        for (const it of [...items].sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0))) {
          const k = lower(it.name);
          if (!k || lower(it.status || 'active') !== 'active') continue;
          if (k === 'unknown' || seen.has(k)) {
            await db.employeeMasterItem.update({ where: { id: it.id }, data: { status: 'inactive' } });
            changed = true;
            continue;
          }
          seen.add(k);
        }
        if (changed) {
          items = await db.employeeMasterItem.findMany({
            where: listWhere(type, scope),
            orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          });
        }
      } catch (reconcileErr) {
        console.warn('[employee-masters] exit_reason reconcile skipped:', reconcileErr instanceof Error ? reconcileErr.message : reconcileErr);
      }
    }

    // BUG_552 — 'Probation' is a status: keep it out of the employment-type
    // list (Add Employee reads this endpoint) unless explicitly requested.
    const includeStatusTypes = url.searchParams.get('includeStatusTypes') === '1';
    if (type === 'employment_type' && !includeStatusTypes) {
      items = items.filter((it: any) => String(it.name || '').trim().toLowerCase() !== 'probation');
    }
    if (type === 'employment_type' && includeStatusTypes) {
      items = items.map((it: any) => (String(it.name || '').trim().toLowerCase() === 'probation' ? { ...it, isStatus: true } : it));
    }

    // BUG_547 — sub types filtered by parent Employee Type (name, code or id)
    if (type === 'employee_sub_type') {
      const parent = (url.searchParams.get('employeeType') || url.searchParams.get('employeeTypeId') || '').trim();
      if (parent) {
        const parentRow = await db.employeeMasterItem.findFirst({
          where: { id: parent, type: 'employment_type' },
          select: { id: true, name: true, code: true },
        }).catch(() => null);
        const keys = new Set<string>(
          [parent, parentRow?.name, parentRow?.code].filter(Boolean).map((k) => String(k).trim().toLowerCase()),
        );
        items = items.filter((it: any) => {
          const extra = String(it.extra || '').trim().toLowerCase();
          for (const k of keys) if (extra === k || extra.includes(k)) return true;
          return false;
        });
      }
    }

    if (url.searchParams.get('activeOnly') === '1') {
      items = items.filter((it: any) => String(it.status || 'active').toLowerCase() === 'active');
    }

    // HRMS_BUG_288 / HRMS_BUG_289 — duplicate rows (same name in the tenant; for
    // sub departments / sub types same name under the same parent) are hidden
    // from this list and from every dropdown that reads it. The canonical row
    // (lowest sortOrder, active preferred) is kept; the duplicates stay in the
    // table because employees may reference them — nothing is deleted.
    // ?includeDuplicates=1 returns the raw rows for diagnostics.
    let duplicatesHidden = 0;
    if (url.searchParams.get('includeDuplicates') !== '1') {
      const deduped = hideDuplicateMasterItems(type, items);
      items = deduped.items;
      duplicatesHidden = deduped.hidden;
    }

    // Enrich with usage counts + the server-computed Next ID
    const counts = await usageCounts(db, type);
    const nextCode = await nextCodeFor(db, type, scope).catch(() => null);
    const data = items.map((it: any) => ({
      ...it,
      count: counts[it.name] ?? counts[it.code] ?? 0,
    }));

    return NextResponse.json(
      { items: data, nextCode, duplicatesHidden, scope: { tenantId: scope.tenantId, companyId: scope.companyId, shared: scope.shared } },
      { headers: corsHeaders() },
    );
  } catch (error) {
    console.error('[EmployeeMasters GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

// A company-scoped caller may only touch tenant-wide rows or its own company's rows
function canTouch(existing: any, scope: MasterScope): boolean {
  if (!existing.companyId) return true;
  if (scope.isAdmin) {
    if (scope.shared && scope.tenantCompanyIds !== null) return scope.tenantCompanyIds.includes(existing.companyId);
    return true;
  }
  return !scope.companyId || existing.companyId === scope.companyId;
}

/**
 * POST /api/employee-masters
 * Body: { type, name, code?, extra?, section?, options?, mandatory?, status?, companyId? }
 * The row is saved under the caller's tenant (BUG_545); when `code` is missing
 * or already used the server issues the next ID in the Company Settings format
 * (BUG_546: EST-001 …). Employment types cannot be named 'Probation' (BUG_552).
 */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return authDenied();
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // HRMS_BUG_551 — deny-by-default role check: an ESS / employee account
    // must not be able to create company masters (previously only a valid
    // token was required).
    if (!MASTER_WRITE_ROLES.includes(String(decoded.role || ''))) return masterWriteDenied(request, decoded);

    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Request body must be valid JSON' }, { status: 400, headers: corsHeaders() });

    const type = normType(body.type);
    if (!type) return NextResponse.json({ error: 'type must be one of: grades, employmentTypes, customFields, exitReasons, costCenters, subDepartments, employeeSubTypes, contractors, roles, banks, countries, currencies' }, { status: 400, headers: corsHeaders() });
    if (!body.name || typeof body.name !== 'string') return NextResponse.json({ error: 'name is required' }, { status: 400, headers: corsHeaders() });

    await ensureTable(db);
    const scope = await resolveScope(request, db, decoded);

    // BUG_552 — Probation is an employee status (Probation module), not an
    // employment type; sub types such as Permanent / Trainee go under Employee
    // Sub Types.
    if (type === 'employment_type' && String(body.name).trim().toLowerCase() === 'probation') {
      return NextResponse.json(
        { error: 'Probation is an employee status, not an employment type. Track it from Probation Management; add employment types such as Full-time, Part-time, Contract or Intern.' , code: 'PROBATION_IS_STATUS' },
        { status: 400, headers: corsHeaders() },
      );
    }

    // Company scope of the new row: explicit companyId, else the caller's
    // selected / own company. Non-admins cannot write into another company.
    let companyId: string | null = null;
    if (scope.isAdmin && typeof body.companyId === 'string' && body.companyId) companyId = body.companyId;
    if (!companyId) companyId = scope.companyId;
    if (scope.shared && scope.tenantCompanyIds !== null && companyId && !scope.tenantCompanyIds.includes(companyId)) {
      return NextResponse.json({ error: 'Forbidden: company does not belong to your tenant' }, { status: 403, headers: corsHeaders() });
    }

    // BUG_546 — server-issued unique ID when the client sends none or a taken one
    let code = body.code != null && body.code !== '' ? String(body.code).trim() : '';
    if (code) {
      const taken = await db.employeeMasterItem.findFirst({ where: { ...listWhere(type, scope), code }, select: { id: true } });
      if (taken) code = '';
    }
    if (!code) code = await nextCodeFor(db, type, scope).catch(() => body.name.trim().substring(0, 3).toUpperCase());

    // BUG_547 — parent Employee Type for sub types: accept employeeType(_id)
    // (name / code / row id) in addition to `extra` sent by the generic page.
    let extra = body.extra ?? null;
    if (type === 'employee_sub_type' && !extra) {
      const parent = String(body.employeeType || body.employeeTypeId || '').trim();
      if (parent) {
        const parentRow = await db.employeeMasterItem.findFirst({
          where: { id: parent, type: 'employment_type' }, select: { id: true, name: true, code: true },
        }).catch(() => null);
        extra = parentRow?.name || parent;
      }
    }

    const last = await db.employeeMasterItem.findFirst({
      where: listWhere(type, scope),
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });

    // HRMS_BUG_288 / HRMS_BUG_289 — one row per name (per parent) per tenant:
    // reject the create instead of growing silent duplicates that show up twice
    // in the masters list and in every dropdown that reads it.
    const dup = await findDuplicate(db, type, scope, body.name.trim(), extra, null);
    if (dup) {
      return NextResponse.json(
        { error: duplicateMessage(type, type.replace(/_/g, ' '), dup), code: 'DUPLICATE_NAME', duplicateOf: dup.id },
        { status: 409, headers: corsHeaders() },
      );
    }

    const item = await db.employeeMasterItem.create({
      data: {
        type, companyId,
        name: body.name.trim(),
        code,
        extra: extra ?? null,
        section: body.section ?? (type === 'custom_field' ? 'Personal' : null),
        options: body.options ?? null,
        mandatory: !!body.mandatory,
        costCenter: body.costCenter ?? null,
        description: body.description ?? null,
        status: body.status || 'active',
        sortOrder: (last?.sortOrder ?? -1) + 1,
      },
    });

    return NextResponse.json({ item, code }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters POST] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * PUT /api/employee-masters
 * Body: { id, name?, code?, extra?, section?, options?, mandatory?, status?, employeeType? }
 */
export async function PUT(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return authDenied();
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // HRMS_BUG_551 — deny-by-default role check (see POST above)
    if (!MASTER_WRITE_ROLES.includes(String(decoded.role || ''))) return masterWriteDenied(request, decoded);

    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const body = await request.json().catch(() => null);
    if (!body?.id) return NextResponse.json({ error: 'id is required' }, { status: 400, headers: corsHeaders() });

    await ensureTable(db);
    const scope = await resolveScope(request, db, decoded);

    const existing = await db.employeeMasterItem.findUnique({ where: { id: body.id } });
    if (!existing) return NextResponse.json({ error: 'Item not found' }, { status: 404, headers: corsHeaders() });

    // Scope guard (BUG_545): tenant-wide rows and own-company rows only
    if (!canTouch(existing, scope)) {
      return NextResponse.json({ error: 'Forbidden: item belongs to another company or tenant' }, { status: 403, headers: corsHeaders() });
    }

    // BUG_552 — Probation is an employee status, not an employment type: block
    // RENAMING a type to "Probation". HRMS_BUG_287 — the rule used to fire for
    // the legacy "Probation" row itself (the edit form echoes its name), so it
    // could never be edited or deactivated; that row may now be renamed or set
    // inactive — only new "Probation" names are rejected (POST + PUT rename).
    const existingIsProbation = String(existing.name || '').trim().toLowerCase() === 'probation';
    if (existing.type === 'employment_type' && !existingIsProbation && body.name != null && String(body.name).trim().toLowerCase() === 'probation') {
      return NextResponse.json({ error: 'Probation is an employee status, not an employment type.' , code: 'PROBATION_IS_STATUS' }, { status: 400, headers: corsHeaders() });
    }

    // HRMS_BUG_288 / HRMS_BUG_289 — keep names (per parent) and codes unique on
    // update too, excluding the row itself.
    const nextName = body.name != null ? String(body.name).trim() : String(existing.name || '');
    let nextExtra: unknown = body.extra != null ? body.extra : existing.extra;
    if (existing.type === 'employee_sub_type' && body.employeeType != null && body.extra == null) {
      nextExtra = String(body.employeeType);
    }
    const dup = await findDuplicate(db, existing.type, scope, nextName, nextExtra, existing.id);
    if (dup) {
      return NextResponse.json(
        { error: duplicateMessage(existing.type, existing.type.replace(/_/g, ' '), dup), code: 'DUPLICATE_NAME', duplicateOf: dup.id },
        { status: 409, headers: corsHeaders() },
      );
    }
    if (body.code != null && String(body.code).trim() && String(body.code).trim() !== String(existing.code || '')) {
      const codeTaken = await db.employeeMasterItem.findFirst({
        where: { ...listWhere(existing.type, scope), code: String(body.code).trim(), NOT: { id: existing.id } },
        select: { id: true, name: true },
      });
      if (codeTaken) {
        return NextResponse.json(
          { error: `ID "${String(body.code).trim()}" is already used by ${codeTaken.name}. Use another ID.`, code: 'DUPLICATE_CODE', duplicateOf: codeTaken.id },
          { status: 409, headers: corsHeaders() },
        );
      }
    }

    const data: any = {};
    if (body.name != null) data.name = String(body.name).trim();
    if (body.code != null && String(body.code).trim()) data.code = String(body.code).trim();
    if (body.extra != null) data.extra = body.extra;
    if (body.section != null) data.section = body.section;
    if (body.options != null) data.options = body.options;
    if (body.mandatory != null) data.mandatory = !!body.mandatory;
    if (body.costCenter != null) data.costCenter = body.costCenter;
    if (body.description != null) data.description = body.description;
    if (body.status != null) data.status = body.status;
    if (body.sortOrder != null) data.sortOrder = body.sortOrder;
    // BUG_547 — re-parent a sub type under another Employee Type
    if (existing.type === 'employee_sub_type' && body.employeeType != null && body.extra == null) {
      const parent = String(body.employeeType || '').trim();
      if (parent) {
        const parentRow = await db.employeeMasterItem.findFirst({
          where: { id: parent, type: 'employment_type' }, select: { id: true, name: true },
        }).catch(() => null);
        data.extra = parentRow?.name || parent;
      } else {
        data.extra = null;
      }
    }

    const item = await db.employeeMasterItem.update({ where: { id: body.id }, data });
    return NextResponse.json({ item }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters PUT] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * DELETE /api/employee-masters?id=xxx
 * Rows in use by employees cannot be deleted (409) — the page has always
 * promised this; now the API enforces it.
 */
export async function DELETE(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return authDenied();
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // HRMS_BUG_551 — deny-by-default role check (see POST above)
    if (!MASTER_WRITE_ROLES.includes(String(decoded.role || ''))) return masterWriteDenied(request, decoded);

    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const id = new URL(request.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400, headers: corsHeaders() });

    await ensureTable(db);
    const scope = await resolveScope(request, db, decoded);

    const existing = await db.employeeMasterItem.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: 'Item not found' }, { status: 404, headers: corsHeaders() });

    if (!canTouch(existing, scope)) {
      return NextResponse.json({ error: 'Forbidden: item belongs to another company or tenant' }, { status: 403, headers: corsHeaders() });
    }

    const counts = await usageCounts(db, existing.type);
    const used = counts[existing.name] ?? (existing.code ? counts[existing.code] : undefined) ?? 0;
    if (used > 0) {
      return NextResponse.json(
        { error: `Cannot delete "${existing.name}": it is used by ${used} employee record(s). Mark it inactive instead.`, code: 'IN_USE', used },
        { status: 409, headers: corsHeaders() },
      );
    }

    await db.employeeMasterItem.delete({ where: { id } });
    return NextResponse.json({ message: 'Item deleted' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeMasters DELETE] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
