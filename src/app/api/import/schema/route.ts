import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { getEmpModuleRules } from '@/lib/employee-module-rules';
import {
  BASE_SECTIONS, DEFAULT_MASTERS, schemaCounts,
  type ImportSection, type ImportField,
} from '@/lib/import-schema';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/import/schema
//
// Single source of truth for the Bulk Import UI (and the import template):
// the employee field registry merged with the tenant's Employee Settings
// (/employees/configuration + /employees/settings — profile_fields
// mandatory / visible overrides) and LIVE master options from the Company
// module (companies, branches, departments, designations, grades) + policies.
//
// BUG_399 — the masters also come from the Employee Configuration masters
// (EmployeeMasterItem: employment types, employee sub types, sub departments,
// grades) and the Tenant Management roles (Employee Role column), so the
// dropdowns the import validates against are the ones Add Employee offers.
//
// Powers: template card counts ("N fields in 17 sections · N mandatory ·
// N conditional" + the HR-only hrCounts mirror), the Map Fields dropdown
// (grouped by section, HR-owner fields only), server-side validation and the
// final import.
// ─────────────────────────────────────────────────────────────────────────────

/** Grade code from a designation level — same rule as Company → Grades / Add Employee. */
const gradeCodeOf = (level: number): string => (level <= 1 ? 'E1' : level === 2 ? 'E2' : level === 3 ? 'E3' : level >= 4 ? 'M1' : `L${level}`);

/** Active names of an Employee Configuration master type (all company scopes + tenant-wide). */
async function configMasterNames(db: Awaited<ReturnType<typeof getDb>>, type: string): Promise<string[]> {
  try {
    const rows = await db.employeeMasterItem.findMany({
      where: { type, status: 'active' },
      select: { name: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    });
    return [...new Set(rows.map((r) => r.name).filter(Boolean))];
  } catch {
    return []; // table / model not available in this DB — static defaults stand
  }
}

export async function GET(req: NextRequest) {
  try {
    const token = getTokenFromHeaders(req);
    if (!token) {
      return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    }
    const decoded = await verifyToken(token);
    if (!decoded) {
      return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    }
    const tenantId = decoded.tenantId as string;
    const db = await getDb(req);
    const TENANT_COMPANY = { companyGroup: { tenantId } };

    // ── LIVE masters from the tenant DB (Company module is the source) ──
    const [companies, branches, departments, designations, employees, leavePolicies, attendancePolicies] = await Promise.all([
      db.company.findMany({ where: TENANT_COMPANY, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => [] as { name: string }[]),
      db.branch.findMany({ where: { company: TENANT_COMPANY, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => [] as { name: string }[]),
      db.department.findMany({ where: { company: TENANT_COMPANY, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => [] as { name: string }[]),
      db.designation.findMany({
        where: { department: { company: TENANT_COMPANY }, status: 'active' },
        select: { title: true, level: true, department: { select: { name: true } } },
        orderBy: { title: 'asc' },
      }).catch(() => [] as { title: string; level: number; department: { name: string } }[]),
      db.employee.findMany({
        select: { firstName: true, lastName: true, employeeId: true },
        orderBy: { firstName: 'asc' },
        take: 2000,
      }).catch(() => [] as { firstName: string; lastName: string; employeeId: string }[]),
      db.leavePolicyRule.findMany({
        where: { company: TENANT_COMPANY },
        select: { name: true },
        orderBy: { name: 'asc' },
      }).catch(() => [] as { name: string }[]),
      db.attendancePolicyConfig.findMany({
        where: { company: TENANT_COMPANY },
        select: { name: true },
        orderBy: { name: 'asc' },
      }).catch(() => [] as { name: string }[]),
    ]);

    // Grades page (/company/grades) derives the grade master from designation
    // levels — mirror that here (same E1/E2/E3/M1 codes as Company → Grades and
    // the Add Employee form) so Import dropdowns match the Company module.
    // BUG_399 — the Employee Configuration masters (employment types, employee
    // sub types, sub departments, grades) and the Tenant Management roles are
    // merged in too, so the import validates against exactly what Add Employee
    // offers.
    const [configEmpTypes, configSubTypes, configSubDepts, configGrades, tenantRoles] = await Promise.all([
      configMasterNames(db, 'employment_type'),
      configMasterNames(db, 'employee_sub_type'),
      configMasterNames(db, 'sub_department'),
      configMasterNames(db, 'grade'),
      db.role.findMany({
        where: { OR: [{ tenantId }, { tenantId: null }], status: 'active' },
        select: { key: true, name: true },
        orderBy: { level: 'asc' },
        take: 300,
      }).catch(() => [] as { key: string; name: string }[]),
    ]);
    const union = (base: string[], extra: string[]): string[] => [...new Set([...base, ...extra].map((s) => String(s || '').trim()).filter(Boolean))];
    const grades = union([...new Set(designations.map((d) => gradeCodeOf(Number(d.level) || 1)))].sort(), configGrades);
    const subdepartments = union([...new Set(designations.map((d) => d.department?.name).filter(Boolean))] as string[], configSubDepts);

    const masters: Record<string, string[]> = {
      ...DEFAULT_MASTERS,
      legalEntities: companies.map((c) => c.name),
      branches: branches.map((b) => b.name),
      departments: departments.map((d) => d.name),
      designations: designations.map((d) => d.title),
      grades,
      subdepartments,
      employees: employees.map((e) => `${e.firstName} ${e.lastName} (${e.employeeId})`.trim()),
      leavePolicies: leavePolicies.map((p) => p.name),
      attendancePolicies: attendancePolicies.map((p) => p.name),
      shifts: ['General (9:30-18:30)', 'Morning (6-15)', 'Night (21-6)', 'Flexible'],
      banks: ['HDFC Bank', 'ICICI Bank', 'State Bank of India', 'Axis Bank', 'Kotak Mahindra', 'Other'],
      // BUG_390/399 — Employee Configuration masters + Tenant Management roles
      employeeTypes: union(DEFAULT_MASTERS.employeeTypes, configEmpTypes),
      employeeSubtypes: union(DEFAULT_MASTERS.employeeSubtypes, configSubTypes),
      // role NAMES and KEYS from Tenant Management; the import resolves a cell by
      // role name OR role key
      employeeRoles: union(tenantRoles.map((r) => r.name || ''), tenantRoles.map((r) => r.key)),
    };

    // ── Employee Settings overrides (profile_fields — mandatory / visible) ──
    // The Configuration page stores ProfileField rows keyed by field LABEL
    // under EmployeeModuleSetting 'profile_fields'.
    //
    // BUG_397 — the overrides drive the HR BULK IMPORT, so they are applied
    // ONLY to HR-owned registry fields (the ones HR enters in Add Employee):
    //   • employee-owned fields (DOB, gender, bank, PAN, emergency…) keep the
    //     registry defaults — their "mandatory" belongs to onboarding, not to
    //     the HR file (defaults mark Gender / Date of Birth / Bank Name /
    //     Reporting Manager / Grade as M, which made every HR-template row fail);
    //   • a row that is system-locked, or staged outside "At Creation (HR)"
    //     (During Onboarding / Before Confirmation / Optional), is NOT an
    //     at-creation requirement — its req override is ignored so the import
    //     never demands a field the Configuration says HR fills later;
    //   • visibility still hides the field from the import when vis = false.
    const overrides: Record<string, { req?: boolean; vis?: boolean; lock?: boolean; stage?: string }> = {};
    try {
      const rules = await getEmpModuleRules(db, tenantId);
      const pf = rules?.profileFields as { sections?: Record<string, { n: string; req?: boolean; vis?: boolean; lock?: boolean; stage?: string }[]> } | undefined;
      if (pf?.sections) {
        for (const rows of Object.values(pf.sections)) {
          for (const row of rows || []) {
            if (row?.n && !overrides[row.n]) overrides[row.n] = row;
          }
        }
      }
    } catch { /* config optional — base registry stands */ }

    // Merge overrides over the base registry (HR-owned fields only)
    const sections: ImportSection[] = BASE_SECTIONS.map((s) => ({
      title: s.title,
      fields: s.fields
        .map((f): ImportField & { enabled?: boolean } => {
          const o = f.owner === 'hr' ? overrides[f.label] : undefined;
          if (!o) return { ...f, enabled: true };
          const out: ImportField & { enabled?: boolean } = { ...f, enabled: true };
          const atCreation = !o.lock && (!o.stage || o.stage === 'At Creation (HR)');
          if (atCreation && o.req !== undefined) out.req = !!o.req;
          if (o.vis === false) out.enabled = false;
          return out;
        })
        .filter((f) => f.enabled !== false),
    })).filter((s) => s.fields.length > 0);

    const counts = schemaCounts(sections);

    // HR-owned subset (BUG_390–399) — same shape as `counts` but computed over
    // the owner==='hr' fields only, so the UI can show the HR-facing template
    // size ("N HR fields in N sections · N mandatory · N conditional") next to
    // the full-registry counts.
    const hrSections = sections
      .map((s) => ({ title: s.title, fields: s.fields.filter((f) => f.owner === 'hr') }))
      .filter((s) => s.fields.length > 0);
    const hrCounts = schemaCounts(hrSections);

    return NextResponse.json(
      {
        version: 1,
        sections,
        counts,
        hrCounts,
        masters,
      },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[Import Schema] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
