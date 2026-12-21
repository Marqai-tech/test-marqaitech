import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { DEFAULT_MASTERS, hrFields, type ImportField } from '@/lib/import-schema';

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
// Employees module (BUG_390–399): the workbook is generated from the shared
// field registry and contains ONLY HR-owned fields (the fields HR enters in
// Add Employee). Employee-owned details (DOB, gender, addresses, bank details,
// passport, experience & education, documents, PAN/Aadhaar…) are filled by the
// employee in onboarding and are intentionally excluded.
//
//   Sheet 1 "Employee Import Template" — HR field headers + 2 sample rows
//     (row 1 leaves Employee ID blank to demonstrate auto-generation from the
//      Employee Settings series; row 2 is a partial row with an explicit ID)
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

// ── Employees workbook helpers (registry-driven, HR-owned fields only) ──────

const TYPE_LABEL: Record<ImportField['type'], string> = {
  text: 'Text', select: 'Dropdown', date: 'Date', number: 'Number', email: 'Email',
  mobile: 'Phone', employee: 'Employee lookup', pin: 'PIN code', pan: 'PAN', aadhaar: 'Aadhaar',
  uan: 'UAN', esi: 'ESI', passport: 'Passport', ifsc: 'IFSC', account: 'Bank account', empid: 'Employee ID',
};

// Demo values for the few lookup columns whose masters live in the DB (they
// cannot be listed statically). Everything else uses field.example or the
// first value of the static DEFAULT_MASTERS list.
const DEMO_LOOKUPS: Record<string, string> = {
  legalEntities: 'Marq AI Tech Pvt Ltd',
  departments: 'Engineering',
  designations: 'Software Engineer',
};

/** Row 1 — filled with valid values; Employee ID blank (auto-generated). */
function sampleRow1(fields: ImportField[]): string[] {
  return fields.map((f) => {
    if (f.key === 'employeeId') return ''; // demonstrate auto-generation from the Employee ID series
    if (f.example) return f.example;
    if (f.type === 'select' && f.src) {
      const staticList = DEFAULT_MASTERS[f.src];
      if (staticList?.length) return staticList[0];
      if (DEMO_LOOKUPS[f.src]) return DEMO_LOOKUPS[f.src];
    }
    return '';
  });
}

/** Row 2 — partial row with an explicit Employee ID. */
const SAMPLE_ROW_2_KEYS: Record<string, string> = {
  employeeId: 'MARQ-001',
  firstName: 'Aarav',
  lastName: 'Sharma',
  personalEmail: 'aarav.sharma@gmail.com',
  officialEmail: 'aarav.s@marqaitech.com',
  doj: '2027-02-01',
  employmentType: 'Full-time',
  legalEntity: 'Marq AI Tech Pvt Ltd',
  department: 'Engineering',
  designation: 'Software Engineer',
};

function sampleRow2(fields: ImportField[]): string[] {
  return fields.map((f) => SAMPLE_ROW_2_KEYS[f.key] || '');
}

function employeesWorkbook(sample: boolean): NextResponse {
  const fields = hrFields(); // HR-owned fields only (BUG_390–399)

  // ── Sheet 1: Employee Import Template ──
  const headers = fields.map((f) => (f.req ? `${f.label} *` : f.label));
  const ws1 = xlsx.utils.aoa_to_sheet([headers, sampleRow1(fields), sampleRow2(fields)]);
  ws1['!cols'] = fields.map((f) => ({ wch: Math.max(f.label.length + 4, 14) }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws1, 'Employee Import Template');

  // ── Sheet 2: Instructions ──
  const instr: unknown[][] = [
    ['EMPLOYEE BULK IMPORT — INSTRUCTIONS'],
    [''],
    ['Required columns must have a value in every row.'],
    ['Dates: YYYY-MM-DD'],
    ['Leave Employee ID blank to auto-generate the next ID from the Employee ID series configured in Employee Settings'],
    ['Employee-owned details (DOB, address, bank, ID proofs, experience...) are filled by the employee in onboarding and are intentionally excluded'],
    ['Rows with errors can be downloaded as a validation report and valid rows imported'],
    ['Lookup columns (Legal Entity, Department, Designation, Reporting Manager...) must match existing records in the system.'],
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

  // ── Sheet 3: Dropdown Values ──
  const ddRows: unknown[][] = [['Field', 'Allowed Values']];
  for (const f of fields) {
    if (f.type === 'select' && f.src && DEFAULT_MASTERS[f.src]?.length) {
      ddRows.push([f.label, DEFAULT_MASTERS[f.src].join(', ')]);
    }
  }
  const ws3 = xlsx.utils.aoa_to_sheet(ddRows);
  ws3['!cols'] = [{ wch: 28 }, { wch: 90 }];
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
      return employeesWorkbook(searchParams.get('sample') === '1');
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
