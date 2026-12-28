import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  buildImportSchema, hrSectionsOf, type ImportSchemaBundle, type ImportField,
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
// GET /api/import/template?module=employees[&sample=1]
//
// Employees module (BUG_390–399): the workbook is generated from the SAME
// settings-aware registry as /api/import/schema (buildImportSchema) and
// contains ONLY HR-owned fields — the fields HR enters in Add Employee
// (Employee ID, names, emails, DOJ, employment type / sub type, department,
// sub department, designation, grade, skill, reporting manager, branch, cost
// centre, employee role, tenure / probation / contract, attendance policy,
// payment mode, assets, leave policy). Employee-owned details (DOB, gender,
// addresses, bank details, passport, experience & education, documents,
// PAN/Aadhaar…) are filled by the employee in onboarding and are excluded,
// as are the removed columns (Suffix / Alias, Employee Status, Company / Legal
// Entity — BUG_512) and fields Add Employee no longer carries (work phone,
// LinkedIn, CTC, pay group, biometric ID… — BUG_390).
//
// BUG_399 — Employee Settings drive the workbook: a field hidden or not
// staged "At Creation (HR)" in Field Configuration is dropped, "Required"
// follows the at-creation mandatory flag, and the Dropdown Values sheet lists
// the LIVE masters (departments, designations, branches, grades, sub
// departments, employment types / sub types, roles, shifts, policies).
//
//   Sheet 1 "Employee Import Template" — HR field headers (+ 2 sample rows for
//     ?sample=1: BUG_391 — a complete valid joiner with Employee ID blank, so
//     the Employee Settings series assigns the code, and a second partial row)
//   Sheet 2 "Instructions"             — Column | Required | Type | Description | Example
//   Sheet 3 "Dropdown Values"          — allowed values for every dropdown column
//
// Other modules (departments / designations / branches / leave-types /
// salary-structures) keep the legacy static template below.
// ─────────────────────────────────────────────────────────────────────────────

interface TemplateColumn {
  header: string;
  key: string;
  required: boolean;
  type: string;
  description: string;
  example: string;
}

const MODULE_TEMPLATES: Record<string, TemplateColumn[]> = {
  departments: [
    { header: 'Name', key: 'name', required: true, type: 'Text', description: 'Department name', example: 'Engineering' },
    { header: 'Code', key: 'code', required: true, type: 'Text', description: 'Unique department code', example: 'ENG' },
    { header: 'Company ID', key: 'companyId', required: false, type: 'Text', description: 'Company ID (if known)', example: 'clx123abc' },
    { header: 'Company Name', key: 'companyName', required: false, type: 'Lookup', description: 'Company name to look up (used if Company ID is blank)', example: 'Marq AI Tech Pvt Ltd' },
  ],
  designations: [
    { header: 'Title', key: 'title', required: true, type: 'Text', description: 'Designation title', example: 'Software Engineer' },
    { header: 'Department Name', key: 'departmentName', required: false, type: 'Lookup', description: 'Existing department name to link to', example: 'Engineering' },
    { header: 'Grade', key: 'grade', required: false, type: 'Text', description: 'Grade or band', example: 'E3' },
    { header: 'Level', key: 'level', required: false, type: 'Number', description: 'Numeric level (default 1)', example: '3' },
    { header: 'Min Salary', key: 'minSalary', required: false, type: 'Number', description: 'Minimum salary for this designation', example: '500000' },
    { header: 'Max Salary', key: 'maxSalary', required: false, type: 'Number', description: 'Maximum salary for this designation', example: '900000' },
  ],
  branches: [
    { header: 'Name', key: 'name', required: true, type: 'Text', description: 'Branch name', example: 'Mumbai HQ' },
    { header: 'Code', key: 'code', required: true, type: 'Text', description: 'Unique branch code', example: 'MUM-HQ' },
    { header: 'Company Name', key: 'companyName', required: false, type: 'Lookup', description: 'Company name to look up', example: 'Marq AI Tech Pvt Ltd' },
    { header: 'City', key: 'city', required: false, type: 'Text', description: 'City', example: 'Mumbai' },
    { header: 'State', key: 'state', required: false, type: 'Text', description: 'State or province', example: 'Maharashtra' },
    { header: 'Country', key: 'country', required: false, type: 'Text', description: 'Country', example: 'India' },
    { header: 'Is Head Office', key: 'isHeadOffice', required: false, type: 'Boolean', description: 'true or false', example: 'true' },
  ],
  'leave-types': [
    { header: 'Name', key: 'name', required: true, type: 'Text', description: 'Leave type name', example: 'Casual Leave' },
    { header: 'Code', key: 'code', required: true, type: 'Text', description: 'Unique code for this leave type', example: 'CL' },
    { header: 'Default Days', key: 'defaultDays', required: false, type: 'Number', description: 'Default number of days per year', example: '12' },
    { header: 'Is Paid', key: 'isPaid', required: false, type: 'Boolean', description: 'true for paid, false for unpaid (default true)', example: 'true' },
    { header: 'Carry Forward', key: 'carryForward', required: false, type: 'Boolean', description: 'Allow carry forward? (default false)', example: 'false' },
    { header: 'Max Carry Forward Days', key: 'maxCarryForwardDays', required: false, type: 'Number', description: 'Maximum days that can be carried forward', example: '5' },
  ],
  'salary-structures': [
    { header: 'Name', key: 'name', required: true, type: 'Text', description: 'Salary structure name', example: 'Standard CTC' },
    { header: 'Description', key: 'description', required: false, type: 'Text', description: 'Description of the salary structure', example: 'Standard compensation structure for all employees' },
    { header: 'Is Active', key: 'isActive', required: false, type: 'Boolean', description: 'true or false (default true)', example: 'true' },
  ],
};

const VALID_MODULES = [...Object.keys(MODULE_TEMPLATES), 'employees'];

// ── Employees workbook helpers (settings-aware registry, HR-owned fields only) ──

const TYPE_LABEL: Record<ImportField['type'], string> = {
  text: 'Text', select: 'Dropdown', date: 'Date', number: 'Number', email: 'Email',
  mobile: 'Phone', employee: 'Employee lookup', pin: 'PIN code', pan: 'PAN', aadhaar: 'Aadhaar',
  uan: 'UAN', esi: 'ESI', passport: 'Passport', ifsc: 'IFSC', account: 'Bank account', empid: 'Employee ID',
};

// Demo values for the few lookup columns whose masters live in the DB (they
// cannot be listed statically): the fallback when the request has no token or
// the tenant has no such record yet.
const DEMO_LOOKUPS: Record<string, string> = {
  departments: 'Engineering',
  designations: 'Software Engineer',
  branches: 'Head Office',
};

interface LiveLookups {
  department?: string;
  designation?: string;
  branch?: string;
  manager?: string;
  subType?: string;
  grade?: string;
}

type TemplateDb = Awaited<ReturnType<typeof getDb>>;

/**
 * BUG_391 — the sample rows' lookup columns must be VALID in the tenant, so
 * the workbook reads the first live Department / Designation / Branch /
 * employee (reporting manager) / sub type / grade for the caller's tenant.
 * Best-effort: without a token, or on any DB failure, the static DEMO_LOOKUPS
 * are used.
 */
async function liveLookups(db: TemplateDb, tenantId: string): Promise<LiveLookups> {
  const out: LiveLookups = {};
  try {
    const TENANT_COMPANY = { company: { companyGroup: { tenantId } } };
    const dept = await db.department.findFirst({ where: { ...TENANT_COMPANY, status: 'active' }, select: { id: true, name: true }, orderBy: { name: 'asc' } }).catch(() => null);
    const [desig, branch, mgr, subType, grade] = await Promise.all([
      // the designation must sit UNDER the chosen department, else the sample
      // row would fail the Designation → Department relationship check
      db.designation.findFirst({
        where: { ...TENANT_COMPANY, status: 'active', ...(dept?.id ? { departmentId: dept.id } : {}) },
        select: { title: true }, orderBy: { title: 'asc' },
      }).catch(() => null),
      db.branch.findFirst({ where: { ...TENANT_COMPANY, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => null),
      db.employee.findFirst({ select: { firstName: true, lastName: true, employeeId: true }, orderBy: { firstName: 'asc' } }).catch(() => null),
      db.employeeMasterItem.findFirst({ where: { type: 'employee_sub_type', status: 'active' }, select: { name: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }).catch(() => null),
      db.employeeMasterItem.findFirst({ where: { type: 'grade', status: 'active' }, select: { name: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }).catch(() => null),
    ]);
    if (dept?.name) out.department = dept.name;
    if (desig?.title) out.designation = desig.title;
    if (branch?.name) out.branch = branch.name;
    if (mgr) out.manager = `${mgr.firstName} ${mgr.lastName} (${mgr.employeeId})`;
    if (subType?.name) out.subType = subType.name;
    if (grade?.name) out.grade = grade.name;
  } catch {
    /* static demo values stand */
  }
  return out;
}

/** Employee-owned / non-Add-Employee columns the template no longer carries — listed once in the Instructions sheet (BUG_390/393/512). */
const EXCLUDED_NOTE = 'Employee-owned details (DOB, gender, addresses, family, bank details, PAN / Aadhaar / UAN / ESI, passport, emergency contact, previous company, education, documents) are filled by the employee in onboarding and are intentionally excluded. Removed columns (Suffix, Alias, Employee Status, Company / Legal Entity, UPI, Nominees, Statutory, Health, Driving Licence, Domicile) and fields Add Employee no longer carries (work phone, LinkedIn, work mode, source of hire, CTC / pay group, biometric ID, transport, weekly off) are not import columns either.';

/**
 * Row 1 (BUG_391) — a complete, valid new joiner with the Employee ID blank
 * (auto-generated from the Employee Settings series — BUG_395/396). Only HR
 * fields are filled; employee-owned details are left for onboarding.
 */
function sampleRow1(fields: ImportField[], live: LiveLookups): string[] {
  const values: Record<string, string> = {
    salutation: 'Ms.',
    firstName: 'Sneha',
    lastName: 'Reddy',
    employeeType: 'Full-time',
    personalEmail: 'sneha.reddy@gmail.com',
    mobile: '9876543210',
    officialEmail: 'sneha.r@marqaitech.com',
    doj: '2027-01-05',
    employeeSubtype: live.subType || 'Permanent',
    department: live.department || DEMO_LOOKUPS.departments,
    designation: live.designation || DEMO_LOOKUPS.designations,
    // Grade is optional — only filled when the tenant really has a grade master
    grade: live.grade || '',
    reportingManager: live.manager || 'Rohan Kulkarni (MARQ-001)',
    workLocation: live.branch || DEMO_LOOKUPS.branches,
  };
  return fields.map((f) => (f.key === 'employeeId' ? '' : values[f.key] ?? ''));
}

/**
 * Row 2 (BUG_391) — a second valid joiner with the Employee ID blank as well
 * (a typed sample ID could collide with a real employee; the Instructions
 * sheet explains manual IDs).
 */
function sampleRow2(fields: ImportField[], live: LiveLookups): string[] {
  const values: Record<string, string> = {
    salutation: 'Mr.',
    firstName: 'Aarav',
    lastName: 'Sharma',
    employeeType: 'Full-time',
    personalEmail: 'aarav.sharma@gmail.com',
    mobile: '9876501234',
    doj: '2027-02-01',
    employeeSubtype: live.subType || 'Permanent',
    department: live.department || DEMO_LOOKUPS.departments,
    designation: live.designation || DEMO_LOOKUPS.designations,
    reportingManager: live.manager || 'Rohan Kulkarni (MARQ-001)',
    workLocation: live.branch || DEMO_LOOKUPS.branches,
  };
  return fields.map((f) => (f.key === 'employeeId' ? '' : values[f.key] ?? ''));
}

function employeesWorkbook(sample: boolean, live: LiveLookups, bundle: ImportSchemaBundle): NextResponse {
  // HR-owned fields of the settings-aware registry (BUG_390–399): the same
  // columns the Map Fields step offers and the export writes.
  const fields = hrSectionsOf(bundle.sections).flatMap((s) => s.fields);

  // ── Sheet 1: Employee Import Template ──
  // BUG_391 — the sample file carries the two complete example rows; the plain
  // template ships the header row only (nothing to delete before filling).
  const headers = fields.map((f) => (f.req ? `${f.label} *` : f.label));
  const ws1 = sample
    ? xlsx.utils.aoa_to_sheet([headers, sampleRow1(fields, live), sampleRow2(fields, live)])
    : xlsx.utils.aoa_to_sheet([headers]);
  ws1['!cols'] = fields.map((f) => ({ wch: Math.max(f.label.length + 4, 14) }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws1, 'Employee Import Template');

  // ── Sheet 2: Instructions ──
  // BUG_395/399 — the Employee ID rule follows Employee Settings: the series
  // assigns the code for blank cells while "Auto-generate employee codes for
  // blank rows" is ON; a typed ID must be allowed by the series (Allow manual
  // override) and follow a sane code format.
  const idRule = bundle.settings.autoCodes
    ? 'Employee ID: leave it blank (or type Auto) to auto-generate the next ID from the Employee ID series in Employee Settings (Employee Code).'
    : 'Employee ID: REQUIRED in every row — "Auto-generate employee codes for blank rows" is OFF in Employee Settings → Bulk Operations.';
  const manualRule = bundle.settings.manualIds
    ? ' A typed ID is accepted when the series allows manual override (Employee Settings → Employee Code) and follows the configured format.'
    : ' Employee Settings → Employee Code has "Allow manual override" OFF — leave the cell blank (typed IDs are reported with a warning).';
  const partialRule = bundle.settings.validateFirst
    ? 'Employee Settings → Bulk Operations → "Validate all rows before committing" is ON: fix every row before importing. Rows with errors can be downloaded as a validation report; the valid rows can still be imported as a partial import.'
    : 'Rows with errors can be downloaded as a validation report and the valid rows imported (partial import).';
  const instr: unknown[][] = [
    ['EMPLOYEE BULK IMPORT — INSTRUCTIONS'],
    [''],
    ['Columns marked * are required in every row (Add New Employees). Blank cells keep the current value in Update Existing Employees.'],
    ['Dates: DD-MM-YYYY or YYYY-MM-DD'],
    [`${idRule}${manualRule} Employee ID is required for Update Existing Employees — employees are matched by it.`],
    [EXCLUDED_NOTE],
    ['Company Email ID is optional — the personal email is used as the login when it is blank.'],
    [partialRule],
    ['Lookup columns (Employment Type, Employee Sub Type, Department, Sub Department, Designation, Grade, Shift, Reporting Manager, Branch / Work Location, Employee Role, policies) must match existing records in the system — see the Dropdown Values sheet.'],
    [''],
    ['Column', 'Required', 'Type', 'Description', 'Example'],
    ...fields.map((f) => [
      f.label,
      f.req ? 'Yes' : 'No',
      TYPE_LABEL[f.type] || 'Text',
      f.desc || '',
      f.example || '',
    ]),
  ];
  const ws2 = xlsx.utils.aoa_to_sheet(instr);
  ws2['!cols'] = [{ wch: 28 }, { wch: 10 }, { wch: 16 }, { wch: 70 }, { wch: 30 }];
  xlsx.utils.book_append_sheet(wb, ws2, 'Instructions');

  // ── Sheet 3: Dropdown Values (BUG_399 — live masters of THIS tenant) ──
  const ddRows: unknown[][] = [['Field', 'Allowed Values']];
  for (const f of fields) {
    if (f.type !== 'select' || !f.src) continue;
    if (f.src === 'banks') continue; // retired from the HR template (bank details are employee-owned)
    const opts = bundle.masters[f.src] || [];
    ddRows.push([f.label, opts.length ? opts.join(', ') : '(none configured yet — add them in Company / Employee Configuration)']);
  }
  ddRows.push(['Reporting Manager', 'Any existing employee — "Name (Employee ID)", a bare Employee ID or a unique full name']);
  const ws3 = xlsx.utils.aoa_to_sheet(ddRows);
  ws3['!cols'] = [{ wch: 28 }, { wch: 120 }];
  xlsx.utils.book_append_sheet(wb, ws3, 'Dropdown Values');

  const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
  return new NextResponse(buf, {
    status: 200,
    headers: {
      ...corsHeaders(),
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${sample ? 'Employee_Import_Sample' : 'Employee_Import_Template'}.xlsx"`,
    },
  });
}

// ── GET handler ────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const templateModule = searchParams.get('module');

    if (!templateModule || !VALID_MODULES.includes(templateModule)) {
      return NextResponse.json(
        { error: `Invalid module. Must be one of: ${VALID_MODULES.join(', ')}` },
        { status: 400, headers: corsHeaders() }
      );
    }

    if (templateModule === 'employees') {
      const wantSample = searchParams.get('sample') === '1';
      // BUG_390/399 — the SAME settings-aware registry as Map Fields / validation
      // (tenant Employee Settings: required + visible at creation, live masters).
      // Without a token the base registry + static masters stand.
      let bundle: ImportSchemaBundle = await buildImportSchema(null, null);
      let live: LiveLookups = {};
      try {
        const token = getTokenFromHeaders(req);
        const tenantId = token ? (await verifyToken(token))?.tenantId as string | undefined : undefined;
        if (tenantId) {
          const db = await getDb(req);
          bundle = await buildImportSchema(db, tenantId);
          // BUG_391 — only the sample needs the live lookup values
          live = wantSample ? await liveLookups(db, tenantId) : {};
        }
      } catch { /* base registry + demo values stand */ }
      return employeesWorkbook(wantSample, live, bundle);
    }

    const columns = MODULE_TEMPLATES[templateModule];

    // ── Create workbook ──
    const wb = xlsx.utils.book_new();

    // ── Sheet 1: Template with headers and example row ──
    const templateHeaders = columns.map(c => c.header);
    const exampleRow = columns.map(c => c.example);
    const templateData = [templateHeaders, exampleRow];
    const ws1 = xlsx.utils.aoa_to_sheet(templateData);

    // Set column widths
    ws1['!cols'] = columns.map(c => ({
      wch: Math.max(c.header.length + 4, c.example.length + 2, 16),
    }));

    xlsx.utils.book_append_sheet(wb, ws1, 'Template');

    // ── Sheet 2: Instructions ──
    const instructionHeaders = ['Column', 'Key', 'Required', 'Type', 'Description', 'Example'];
    const instructionRows = columns.map(c => [
      c.header,
      c.key,
      c.required ? 'Yes' : 'No',
      c.type,
      c.description,
      c.example,
    ]);

    const ws2Data: unknown[][] = [
      ['BULK IMPORT INSTRUCTIONS'],
      [''],
      ['Module:', templateModule],
      [''],
      ['Required columns must have values in every row.'],
      ['Dates should be in YYYY-MM-DD format.'],
      ['Boolean values: use true/false, yes/no, or 1/0.'],
      ['Lookup columns (Department Name, Company Name, etc.) must match existing records in the system.'],
      ['Rows with validation errors will be skipped; others will still be imported.'],
      [''],
      instructionHeaders,
      ...instructionRows,
    ];

    const ws2 = xlsx.utils.aoa_to_sheet(ws2Data);
    ws2['!cols'] = [
      { wch: 28 }, // Column
      { wch: 22 }, // Key
      { wch: 10 }, // Required
      { wch: 10 }, // Type
      { wch: 60 }, // Description
      { wch: 30 }, // Example
    ];

    xlsx.utils.book_append_sheet(wb, ws2, 'Instructions');

    // ── Generate buffer ──
    const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    // ── Return file ──
    const fileName = `${templateModule}-import-template.xlsx`;
    return new NextResponse(buf, {
      status: 200,
      headers: {
        ...corsHeaders(),
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
      },
    });
  } catch (error: unknown) {
    console.error('[Import Template] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
