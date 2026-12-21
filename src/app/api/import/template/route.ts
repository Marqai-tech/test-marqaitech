import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  BASE_SECTIONS, DEFAULT_MASTERS, schemaCounts, condText,
  type ImportField,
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
// module=employees (NEW): generates the LIVE Employee import template from the
// Employee Settings-driven field registry — 3 sheets:
//   • Employee Details  — one column per field (' *' suffix on mandatory),
//                         header comment = description, example row on top
//   • Instructions      — per-field table + rules
//   • Dropdown Values   — every select master as its own column block
// &sample=1 appends 8 ready-to-upload test rows.
//
// Legacy modules (departments, designations, branches, leave-types,
// salary-structures) keep the original single-sheet behaviour.
// ─────────────────────────────────────────────────────────────────────────────

// ── Legacy module definitions (unchanged behaviour) ────────────────────────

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

// ── Employees: sample rows for the "Sample test file" download ─────────────

const SAMPLE_ROWS: Record<string, string>[] = [
  {
    'Employee ID': '', 'Salutation': 'Ms.', 'First Name': 'Sneha', 'Last Name': 'Reddy', 'Employee Type': 'Full-time',
    'Personal Email': 'sneha.reddy.test@gmail.com', 'Mobile Number': '9876543210', 'Date of Birth': '14-04-2001', 'Gender': 'Female',
    'Marital Status': 'Single', 'Date of Joining': '05-01-2027', 'Legal Entity': '__FIRST_COMPANY__',
    'Department': '__FIRST_DEPT__', 'Designation': '__FIRST_DESIG__', 'Official Email': 'sneha.r.test@marqaitech.com',
    'Employment Status': 'Pending Joining', 'Annual CTC (INR)': '537744', 'Payment Mode': 'Bank Transfer',
  },
  {
    'Employee ID': '', 'Salutation': 'Mr.', 'First Name': 'Vikram', 'Last Name': 'Iyer', 'Employee Type': 'Full-time',
    'Personal Email': 'vikram.iyer.test@gmail.com', 'Mobile Number': '9876543211', 'Date of Birth': '16-09-2000', 'Gender': 'Male',
    'Marital Status': 'Single', 'Date of Joining': '16-09-2026', 'Legal Entity': '__FIRST_COMPANY__',
    'Department': '__FIRST_DEPT__', 'Designation': '__FIRST_DESIG__', 'Official Email': 'vikram.i.test@marqaitech.com',
    'Employment Status': 'Probation', 'Annual CTC (INR)': '520000',
  },
  {
    'Employee ID': '', 'Salutation': 'Ms.', 'First Name': 'Kavya', 'Last Name': 'Joshi', 'Employee Type': 'Intern',
    'Personal Email': 'kavya.joshi.test@gmail.com', 'Mobile Number': '9876543212', 'Date of Birth': '05-02-2003', 'Gender': 'Female',
    'Marital Status': 'Single', 'Date of Joining': '01-07-2026', 'Legal Entity': '__FIRST_COMPANY__',
    'Department': '__FIRST_DEPT__', 'Designation': '__FIRST_DESIG__', 'Official Email': 'kavya.j.test@marqaitech.com',
    'Employment Status': 'Probation', 'Annual CTC (INR)': '300000',
  },
];

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

// ── Employees workbook builder ──────────────────────────────────────────────

function buildEmployeesWorkbook(fieldsBySection: { title: string; fields: ImportField[] }[], masters: Record<string, string[]>, sample: boolean, ctxNames: { company?: string; dept?: string; desig?: string }) {
  const wb = xlsx.utils.book_new();
  const flat: (ImportField & { section: string })[] = fieldsBySection.flatMap((s) => s.fields.map((f) => ({ ...f, section: s.title })));

  // ── Sheet 1: Employee Details ──
  const headers = flat.map((f) => (f.req ? `${f.label} *` : f.label));
  const headerCell: xlsx.CellObject[] = headers.map((h, i) => ({
    t: 's', v: h, c: flat[i].desc ? [{ text: flat[i].desc || '' }] : undefined,
  }));
  const dataRows = sample
    ? SAMPLE_ROWS.map((r) => flat.map((f) => {
        const v = r[f.label];
        if (v === undefined) return '';
        return v
          .replace('__FIRST_COMPANY__', ctxNames.company || '')
          .replace('__FIRST_DEPT__', ctxNames.dept || '')
          .replace('__FIRST_DESIG__', ctxNames.desig || '');
      }))
    : [];

  const ws1: xlsx.WorkSheet = {};
  headerCell.forEach((c, i) => { ws1[xlsx.utils.encode_cell({ r: 0, c: i })] = c; });
  ws1['!ref'] = xlsx.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, dataRows.length), c: headers.length - 1 } });
  dataRows.forEach((row, ri) => {
    row.forEach((v, ci) => { ws1[xlsx.utils.encode_cell({ r: ri + 1, c: ci })] = { t: 's', v: String(v ?? '') }; });
  });
  ws1['!cols'] = flat.map((f) => ({ wch: Math.max(f.label.length + 4, (f.example || '').length + 2, 14) }));
  xlsx.utils.book_append_sheet(wb, ws1, 'Employee Details');

  // ── Sheet 2: Instructions ──
  const counts = schemaCounts(fieldsBySection);
  const instr: unknown[][] = [
    ['EMPLOYEE IMPORT — INSTRUCTIONS'],
    [''],
    [`Fields: ${counts.fields} · Mandatory: ${counts.mandatory} · Conditional: ${counts.conditional} · Sections: ${counts.sections}`],
    ['Generated live from Employee Settings — the same fields and rules as Add Employee.'],
    [''],
    ['HOW TO USE'],
    ['1. Keep the header row exactly as provided (column order can change, names cannot).'],
    ['2. One employee per row. Mandatory columns are marked with " *".'],
    ['3. Employee ID: leave blank to auto-generate from the Employee ID series configured in Employee Settings.'],
    ['4. Dates: use DD-MM-YYYY (or YYYY-MM-DD).'],
    ['5. Dropdown columns must match a value from the "Dropdown Values" sheet.'],
    ['6. Reporting Manager: existing employee name or "Name (Employee ID)".'],
    ['7. Conditional fields are mandatory only when their condition is met (see the Condition column below).'],
    ['8. Upload on Employees → Bulk Import → Add New Employees. Rows are validated before anything is saved.'],
    [''],
    ['FIELD REFERENCE'],
    ['Section', 'Field', 'Key', 'Mandatory', 'Type', 'Dropdown Source', 'Condition', 'Description', 'Example'],
    ...flat.map((f) => [
      f.section, f.label, f.key,
      f.req ? (f.cond ? 'Conditional' : 'Yes') : 'No',
      f.type, f.src || '', condText(f), f.desc || '', f.example || '',
    ]),
  ];
  const ws2 = xlsx.utils.aoa_to_sheet(instr);
  ws2['!cols'] = [{ wch: 30 }, { wch: 30 }, { wch: 20 }, { wch: 11 }, { wch: 10 }, { wch: 20 }, { wch: 34 }, { wch: 52 }, { wch: 24 }];
  xlsx.utils.book_append_sheet(wb, ws2, 'Instructions');

  // ── Sheet 3: Dropdown Values ──
  const ddSrcs = [...new Set(flat.filter((f) => f.src && !f.src.startsWith('sub')).map((f) => f.src as string))];
  const ddHeaders = ddSrcs.map((s) => s.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()).trim());
  const maxLen = Math.max(1, ...ddSrcs.map((s) => (masters[s] || []).length));
  const ddRows: string[][] = [];
  for (let i = 0; i < maxLen; i++) ddRows.push(ddSrcs.map((s) => masters[s]?.[i] || ''));
  const ws3 = xlsx.utils.aoa_to_sheet([ddHeaders, ...ddRows]);
  ws3['!cols'] = ddHeaders.map((h) => ({ wch: Math.max(h.length + 6, 18) }));
  xlsx.utils.book_append_sheet(wb, ws3, 'Dropdown Values');

  return { wb, counts, total: flat.length };
}

// ── GET handler ─────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const templateModule = searchParams.get('module') || 'employees';
    const sample = searchParams.get('sample') === '1';

    // ── Employees: live template from the Employee Settings registry ──
    if (templateModule === 'employees') {
      const token = getTokenFromHeaders(req);
      if (!token) {
        return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
      }
      const decoded = await verifyToken(token);
      if (!decoded) {
        return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
      }
      const db = await getDb(req);
      const tenantId = decoded.tenantId as string;

      // Live masters (same resolution as /api/import/schema)
      const TENANT_COMPANY = { companyGroup: { tenantId } };
      const [companies, departments, designations] = await Promise.all([
        db.company.findMany({ where: TENANT_COMPANY, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => []),
        db.department.findMany({ where: { company: TENANT_COMPANY, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' } }).catch(() => []),
        db.designation.findMany({ where: { department: { company: TENANT_COMPANY }, status: 'active' }, select: { title: true }, orderBy: { title: 'asc' } }).catch(() => []),
      ]);
      const masters: Record<string, string[]> = {
        ...DEFAULT_MASTERS,
        legalEntities: companies.map((c: { name: string }) => c.name),
        departments: departments.map((d: { name: string }) => d.name),
        designations: designations.map((d: { title: string }) => d.title),
      };
      const ctxNames = {
        company: masters.legalEntities[0],
        dept: masters.departments[0],
        desig: masters.designations[0],
      };

      const { wb, counts } = buildEmployeesWorkbook(BASE_SECTIONS, masters, sample, ctxNames);
      const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
      const fileName = sample
        ? `Employee_Import_Sample_${stamp()}.xlsx`
        : `Employee_Import_Template_${stamp()}.xlsx`;
      return new NextResponse(buf, {
        status: 200,
        headers: {
          ...corsHeaders(),
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'X-Template-Fields': String(counts.fields),
          'X-Template-Sections': String(counts.sections),
          'X-Template-Mandatory': String(counts.mandatory),
        },
      });
    }

    // ── Legacy single-sheet modules ──
    if (!MODULE_TEMPLATES[templateModule]) {
      return NextResponse.json(
        { error: `Invalid module. Must be one of: ${['employees', ...Object.keys(MODULE_TEMPLATES)].join(', ')}` },
        { status: 400, headers: corsHeaders() }
      );
    }
    const columns = MODULE_TEMPLATES[templateModule];
    const wb = xlsx.utils.book_new();
    const templateData = [columns.map((c) => c.header), columns.map((c) => c.example)];
    const ws1 = xlsx.utils.aoa_to_sheet(templateData);
    ws1['!cols'] = columns.map((c) => ({ wch: Math.max(c.header.length + 4, c.example.length + 2, 16) }));
    xlsx.utils.book_append_sheet(wb, ws1, 'Template');

    const instructionRows = columns.map((c) => [c.header, c.key, c.required ? 'Yes' : 'No', c.type, c.description, c.example]);
    const ws2Data: unknown[][] = [
      ['BULK IMPORT INSTRUCTIONS'], [''],
      ['Module:', templateModule], [''],
      ['Required columns must have values in every row.'],
      ['Dates should be in YYYY-MM-DD format.'],
      ['Boolean values: use true/false, yes/no, or 1/0.'],
      ['Lookup columns (Department Name, Company Name, etc.) must match existing records in the system.'],
      ['Rows with validation errors will be skipped; others will still be imported.'],
      [''], ['Column', 'Key', 'Required', 'Type', 'Description', 'Example'],
      ...instructionRows,
    ];
    const ws2 = xlsx.utils.aoa_to_sheet(ws2Data);
    ws2['!cols'] = [{ wch: 28 }, { wch: 22 }, { wch: 10 }, { wch: 10 }, { wch: 60 }, { wch: 30 }];
    xlsx.utils.book_append_sheet(wb, ws2, 'Instructions');

    const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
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
