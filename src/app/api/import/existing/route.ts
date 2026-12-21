import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { hrFields, type ImportField } from '@/lib/import-schema';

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
// GET /api/import/existing?department=…&status=…
//
// "Update Existing Employees" mode: exports the LIVE employee records with
// the HR-editable Add Employee field columns only (BUG_390–399) — the same
// HR-owned registry as the import template. Employee-owned sensitive details
// (DOB, gender, family, addresses, bank details, PAN/Aadhaar/UPI, emergency
// contacts…) are filled by the employee in onboarding and are NOT exported.
// HR edits the sheet in Excel and uploads it — employees are matched by
// Employee ID and every change is shown old → new before anything is saved.
// ─────────────────────────────────────────────────────────────────────────────

function fmtDate(d: Date | null): string {
  if (!d) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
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

    const { searchParams } = new URL(req.url);
    const deptFilter = searchParams.get('department');
    const statusFilter = searchParams.get('status');

    // HR-owned registry fields only (BUG_390–399) — drives the export headers
    // so the workbook matches the import template exactly.
    const flat: (ImportField & { section: string })[] = hrFields();

    // DB→label export map (inverse of FIELD_TO_DB) — HR-editable columns only:
    // Employee ID (for matching) + every field HR maintains in Add Employee.
    // Employee-owned columns (DOB, gender, family, addresses, bank details,
    // PAN, Aadhaar, UPI, emergency contacts, passport…) are intentionally
    // absent — they are filled by the employee in onboarding.
    const EXPORT_COLS: Record<string, string> = {
      employeeId: 'Employee ID', salutation: 'Salutation', firstName: 'First Name', middleName: 'Middle Name',
      lastName: 'Last Name', displayName: 'Alias / Display Name', personalEmail: 'Personal Email',
      phone: 'Mobile Number', dateOfJoining: 'Date of Joining', employeeType: 'Employee Type',
      shift: 'Shift', workMode: 'Work Mode', employeeStatus: 'Employment Status', costCenter: 'Cost Center',
      sourceOfHire: 'Source of Hire', noticePeriodDays: 'Notice Period (days)', email: 'Official Email',
      workPhone: 'Work Phone / Extension', linkedinUrl: 'LinkedIn Profile', salary: 'Annual CTC (INR)',
      variablePayPercentage: 'Variable Pay (%)', taxRegime: 'Tax Regime',
    };

    const employees = await db.employee.findMany({
      where: {
        AND: [
          deptFilter && deptFilter !== 'All departments' ? { department: { name: deptFilter } } : {},
          statusFilter && statusFilter !== 'All statuses' ? { employeeStatus: statusFilter.toLowerCase() } : {},
        ].filter((x) => Object.keys(x as object).length > 0),
      },
      select: {
        id: true,
        ...Object.fromEntries(Object.keys(EXPORT_COLS).map((k) => [k, true])),
        department: { select: { name: true } },
        designation: { select: { title: true } },
        branch: { select: { name: true } },
        reportingManager: { select: { firstName: true, lastName: true, employeeId: true } },
      },
      orderBy: { employeeId: 'asc' },
      take: 5000,
    });

    // Reference lookups for readable values (Employee.companyId is a plain
    // column without a relation — resolve the company name through the
    // primary EmployeeCompanyMapping).
    const companies = await db.company.findMany({
      where: { companyGroup: { tenantId } },
      select: { id: true, name: true },
    });
    const companyById = new Map(companies.map((c) => [c.id, c.name]));
    const mappings = await db.employeeCompanyMapping.findMany({
      where: { employeeId: { in: employees.map((e) => e.id) }, isPrimary: true },
      select: { employeeId: true, companyId: true },
    }).catch(() => []);
    const companyByEmp = new Map(mappings.map((m) => [m.employeeId, m.companyId]));

    const TYPE_OF: Record<string, string> = {
      full_time: 'Full-time', part_time: 'Part-time', contract: 'Contract', intern: 'Intern', consultant: 'Consultant',
      fulltime: 'Full-time', internship: 'Intern',
    };
    const STATUS_OF: Record<string, string> = {
      confirmed: 'Confirmed', probation: 'Probation', pending_joining: 'Pending Joining',
      pendingjoining: 'Pending Joining', contract: 'Contract', intern: 'Probation',
    };

    const rows = employees.map((e: Record<string, unknown>) => {
      const out: Record<string, string> = {};
      for (const [col, label] of Object.entries(EXPORT_COLS)) {
        const v = e[col];
        if (v instanceof Date) out[label] = fmtDate(v);
        else if (v === null || v === undefined) out[label] = '';
        else if (col === 'employeeType') out[label] = TYPE_OF[String(v).toLowerCase()] || String(v);
        else if (col === 'employeeStatus') out[label] = STATUS_OF[String(v).toLowerCase()] || String(v);
        else out[label] = String(v);
      }
      out['Department'] = (e.department as { name: string } | null)?.name || '';
      out['Designation'] = (e.designation as { title: string } | null)?.title || '';
      out['Work Location / Branch'] = (e.branch as { name: string } | null)?.name || '';
      const mgr = e.reportingManager as { firstName: string; lastName: string; employeeId: string } | null;
      out['Reporting Manager'] = mgr ? `${mgr.firstName} ${mgr.lastName} (${mgr.employeeId})` : '';
      const coId = companyByEmp.get(e.id as string);
      out['Legal Entity'] = coId ? (companyById.get(coId) || '') : '';
      return out;
    });

    // ── Workbook: Employee Details + Instructions ──
    const headers = flat.map((f) => (f.req ? `${f.label} *` : f.label));
    const dataRows = rows.map((r) => flat.map((f) => r[f.label] ?? ''));

    const wb = xlsx.utils.book_new();
    const ws1: xlsx.WorkSheet = {};
    headers.forEach((h, i) => { ws1[xlsx.utils.encode_cell({ r: 0, c: i })] = { t: 's', v: h }; });
    dataRows.forEach((row, ri) => {
      row.forEach((v, ci) => { ws1[xlsx.utils.encode_cell({ r: ri + 1, c: ci })] = { t: 's', v: String(v ?? '') }; });
    });
    ws1['!ref'] = xlsx.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, dataRows.length), c: headers.length - 1 } });
    ws1['!cols'] = flat.map((f) => ({ wch: Math.max(f.label.length + 2, 14) }));
    xlsx.utils.book_append_sheet(wb, ws1, 'Employee Details');

    const instr: unknown[][] = [
      ['EXISTING EMPLOYEES — UPDATE EXPORT'], [''],
      [`${rows.length} employee records exported with the ${flat.length} HR-editable fields (Employee ID + every field HR maintains in Add Employee).`],
      [''],
      ['HOW TO USE'],
      ['1. Edit values in Excel — keep the header row exactly as provided.'],
      ['2. Employees are matched by Employee ID — do not change that column.'],
      ['3. Upload on Employees → Bulk Import → Update Existing Employees.'],
      ['4. Every change is shown old → new for review before anything is saved.'],
      ['5. Blank cells keep the current value unless "Clear HRMS values where Excel cell is blank" is ticked.'],
      [''],
      ['Employee-owned details (DOB, gender, family, addresses, bank details, PAN/Aadhaar/UPI, emergency contacts, passport, experience & education, documents) are filled by the employee in onboarding and are intentionally excluded from this export.'],
    ];
    const ws2 = xlsx.utils.aoa_to_sheet(instr);
    ws2['!cols'] = [{ wch: 90 }, { wch: 20 }, { wch: 20 }];
    xlsx.utils.book_append_sheet(wb, ws2, 'Instructions');

    const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return new NextResponse(buf, {
      status: 200,
      headers: {
        ...corsHeaders(),
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="Existing_Employees_${stamp}.xlsx"`,
        'X-Export-Count': String(rows.length),
      },
    });
  } catch (error: unknown) {
    console.error('[Import Existing] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
