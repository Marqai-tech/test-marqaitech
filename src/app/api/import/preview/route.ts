import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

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
// POST /api/import/preview   —  REVIEW step (read-only, writes nothing)
//
// The UI flow is: pick module → pick company (default = logged-in admin's own
// company, or ALL their companies when they belong to several) → upload Excel
// → REVIEW (this endpoint) → confirm → POST /api/import/bulk.
//
// This endpoint parses the uploaded sheet and validates EVERY row against the
// live database so the review table can show real DB-backed data:
//
//   • Company column ("companyName") is matched against the COMPANY MASTER
//     (Company table of the tenant) — by exact name, then by code. Unmatched
//     companies surface as row errors BEFORE anything is written.
//   • Department / designation names are matched against the departments and
//     designations that actually exist in the DB for the resolved company,
//     with the exact DB name echoed back ("matched from DB").
//   • Duplicate employees are detected in the DB (by employeeId or email) and
//     the EXISTING employee record (name / email / status) is returned so the
//     reviewer sees "this row will UPDATE <existing employee>" instead of a
//     raw unique-constraint failure at import time.
//
// Row status: 'new' (creates a record) | 'update' (upserts an existing one)
//             | 'error' (would be skipped at import time).
// ─────────────────────────────────────────────────────────────────────────────

interface ReviewRow {
  row: number;
  status: 'new' | 'update' | 'error';
  fields: Record<string, string>;
  company: { id: string; name: string; matchedFrom: 'row' | 'selected' } | null;
  companyRaw: string | null;
  dbMatch: { department: string | null; designation: string | null; existingName: string | null };
  messages: string[];
}

type Db = Awaited<ReturnType<typeof getDb>>;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

function getCellValue(row: Record<string, unknown>, key: string): unknown {
  if (row[key] !== undefined) return row[key];
  const lowerKey = key.toLowerCase();
  for (const k of Object.keys(row)) {
    if (k.toLowerCase().replace(/[^a-z0-9]/g, '') === lowerKey.replace(/[^a-z0-9]/g, '')) {
      return row[k];
    }
  }
  return undefined;
}

function getStringVal(row: Record<string, unknown>, key: string): string | undefined {
  const val = getCellValue(row, key);
  if (val === undefined || val === null || val === '') return undefined;
  return String(val).trim();
}

function parseDate(val: unknown): Date | undefined {
  if (!val) return undefined;
  if (val instanceof Date) return val;
  const s = String(val).trim();
  if (!s) return undefined;
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (!isNaN(d.getTime())) return d;
  }
  const d = new Date(s);
  return isNaN(d.getTime()) ? undefined : d;
}

function fmtDate(val: unknown): string {
  const d = parseDate(val);
  if (!d) return val ? String(val).trim() : '';
  return d.toISOString().slice(0, 10);
}

// Company Master matching: exact (normalised) name → exact code → unique
// "name contains" fallback. Returns the DB company or null.
function matchCompanyMaster(
  raw: string,
  master: { id: string; name: string; code: string | null }[]
): { id: string; name: string } | null {
  const q = norm(raw);
  if (!q) return null;
  const exact = master.find((c) => norm(c.name) === q);
  if (exact) return { id: exact.id, name: exact.name };
  const byCode = master.find((c) => c.code && norm(c.code) === q);
  if (byCode) return { id: byCode.id, name: byCode.name };
  const contains = master.filter((c) => norm(c.name).includes(q) || q.includes(norm(c.name)));
  if (contains.length === 1) return { id: contains[0].id, name: contains[0].name };
  return null;
}

export async function POST(req: NextRequest) {
  const db: Db = await getDb(req);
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
    const userId = decoded.userId as string;
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant ID not found in token' }, { status: 401, headers: corsHeaders() });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const importModule = (formData.get('module') as string | null) || 'employees';
    const selectedCompanyId = (formData.get('companyId') as string | null) || null;

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400, headers: corsHeaders() });
    }
    const fileName = file.name.toLowerCase();
    if (!fileName.endsWith('.xlsx') && !fileName.endsWith('.xls')) {
      return NextResponse.json({ error: 'Invalid file type. Only .xlsx and .xls files are supported.' }, { status: 400, headers: corsHeaders() });
    }

    // ── Company Master for the tenant ──
    const companyMaster = await db.company.findMany({
      where: { companyGroup: { tenantId } },
      select: { id: true, name: true, code: true, status: true },
      orderBy: { name: 'asc' },
    });

    // Validate the selected company belongs to this tenant's master list;
    // if missing/invalid, fall back to the caller's own employee company,
    // then to the first company of the Company Master — the same resolution
    // order POST /api/import/bulk uses.
    const selectedCompany = companyMaster.find((c) => c.id === selectedCompanyId) || null;
    let resolvedCompanyId = selectedCompany?.id ?? null;
    if (!resolvedCompanyId && userId) {
      const user = await db.user.findUnique({
        where: { id: userId },
        select: { employee: { select: { companyId: true } } },
      });
      if (user?.employee?.companyId) resolvedCompanyId = user.employee.companyId;
    }
    if (!resolvedCompanyId) resolvedCompanyId = companyMaster[0]?.id ?? null;

    if (!resolvedCompanyId) {
      return NextResponse.json(
        { error: 'No company found for your tenant. Please create a company first.' },
        { status: 400, headers: corsHeaders() }
      );
    }
    const selectedCompanyName =
      companyMaster.find((c) => c.id === resolvedCompanyId)?.name || 'Selected company';

    // ── Parse Excel ──
    const buffer = Buffer.from(await file.arrayBuffer());
    const workbook = xlsx.read(buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) {
      return NextResponse.json({ error: 'Excel file has no sheets' }, { status: 400, headers: corsHeaders() });
    }
    const rows: Record<string, unknown>[] = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
    if (rows.length === 0) {
      return NextResponse.json({ error: 'Excel file is empty' }, { status: 400, headers: corsHeaders() });
    }

    // ── DB reference data (loaded ONCE, matching is done in memory) ──
    const departments = await db.department.findMany({
      where: { companyId: { in: companyMaster.map((c) => c.id) } },
      select: { id: true, name: true, code: true, companyId: true },
    });
    const designations = await db.designation.findMany({
      where: { departmentId: { in: departments.map((d) => d.id) } },
      select: { id: true, title: true, departmentId: true },
    });

    // Existing employees — only the ones this file could touch (by employeeId
    // or email) to keep the query small even for large tenants.
    const rowEmployeeIds = rows.map((r) => getStringVal(r, 'employeeId')).filter((v): v is string => !!v);
    const rowEmails = rows.map((r) => getStringVal(r, 'email')).filter((v): v is string => !!v);
    const existingEmployees = await db.employee.findMany({
      where: {
        OR: [
          { employeeId: { in: rowEmployeeIds } },
          { email: { in: rowEmails } },
        ],
      },
      select: {
        id: true,
        employeeId: true,
        email: true,
        firstName: true,
        lastName: true,
        status: true,
        department: { select: { name: true } },
        designation: { select: { title: true } },
      },
    });
    const empById = new Map(existingEmployees.map((e) => [e.employeeId, e]));
    const empByEmail = new Map(existingEmployees.map((e) => [e.email.toLowerCase(), e]));

    const reviewRows: ReviewRow[] = [];
    const summary = { new: 0, update: 0, error: 0 };

    // ── Per-module review ──
    if (importModule === 'employees') {
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowIndex = i + 2;
        const messages: string[] = [];
        let status: ReviewRow['status'] = 'new';

        const employeeId = getStringVal(row, 'employeeId');
        const firstName = getStringVal(row, 'firstName');
        const lastName = getStringVal(row, 'lastName');
        const email = getStringVal(row, 'email');
        const deptName = getStringVal(row, 'departmentName');
        const desigTitle = getStringVal(row, 'designationTitle');
        const companyNameRaw = getStringVal(row, 'companyName');

        // Required fields
        if (!employeeId || !firstName || !lastName || !email) {
          const missing = [
            !employeeId && 'employeeId',
            !firstName && 'firstName',
            !lastName && 'lastName',
            !email && 'email',
          ].filter(Boolean).join(', ');
          summary.error++;
          reviewRows.push({
            row: rowIndex,
            status: 'error',
            fields: { 'Employee ID': employeeId || '', Name: `${firstName || ''} ${lastName || ''}`.trim(), Email: email || '' },
            company: null,
            companyRaw: companyNameRaw || null,
            dbMatch: { department: null, designation: null, existingName: null },
            messages: [`Missing required field(s): ${missing}`],
          });
          continue;
        }

        // Company match against Company Master (row column wins over selection)
        let companyId = resolvedCompanyId;
        let companyRef: ReviewRow['company'] = { id: resolvedCompanyId, name: selectedCompanyName, matchedFrom: 'selected' };
        if (companyNameRaw) {
          const matched = matchCompanyMaster(companyNameRaw, companyMaster);
          if (!matched) {
            summary.error++;
            reviewRows.push({
              row: rowIndex,
              status: 'error',
              fields: { 'Employee ID': employeeId, Name: `${firstName} ${lastName}`.trim(), Email: email },
              company: null,
              companyRaw: companyNameRaw,
              dbMatch: { department: null, designation: null, existingName: null },
              messages: [`Company "${companyNameRaw}" not found in Company Master — fix the name/code or leave it blank to use "${selectedCompanyName}".`],
            });
            continue;
          }
          companyId = matched.id;
          companyRef = { id: matched.id, name: matched.name, matchedFrom: 'row' };
          if (norm(matched.name) !== norm(companyNameRaw)) {
            messages.push(`Company "${companyNameRaw}" matched to "${matched.name}" from Company Master by code.`);
          } else {
            messages.push(`Company matched from Company Master: ${matched.name}.`);
          }
        }

        // Duplicate / update detection in DB (by employeeId, then by email)
        const existingByEmpId = empById.get(employeeId);
        const existingByEmail = empByEmail.get(email.toLowerCase());
        const existing = existingByEmpId || existingByEmail;
        if (existingByEmpId) {
          status = 'update';
          messages.push(`Employee ID ${employeeId} already exists (${existingByEmpId.firstName} ${existingByEmpId.lastName}) — this row will UPDATE that record.`);
        } else if (existingByEmail) {
          status = 'update';
          messages.push(`Email ${email} already belongs to ${existingByEmail.employeeId} (${existingByEmail.firstName} ${existingByEmail.lastName}) — the existing login account will be reused.`);
        }

        // Department match within the resolved company
        const companyDepts = departments.filter((d) => d.companyId === companyId);
        let departmentId: string | null = null;
        let dbDept: string | null = null;
        if (deptName) {
          const dept = companyDepts.find((d) => norm(d.name) === norm(deptName) || (d.code && norm(d.code) === norm(deptName)));
          if (dept) {
            departmentId = dept.id;
            dbDept = dept.name;
            if (norm(dept.name) !== norm(deptName)) messages.push(`Department "${deptName}" matched to "${dept.name}" in DB by code.`);
          } else {
            messages.push(`Department "${deptName}" not found in DB for ${companyRef.name} — the first department of the company will be used.`);
          }
        }
        if (!departmentId) {
          const firstDept = companyDepts[0];
          departmentId = firstDept?.id ?? null;
          dbDept = firstDept?.name ?? null;
          if (!firstDept) {
            messages.push(`No departments exist for ${companyRef.name} in DB yet — import this row after creating one.`);
          }
        }

        // Designation match within the department
        let dbDesig: string | null = null;
        if (departmentId) {
          const deptDesigs = designations.filter((d) => d.departmentId === departmentId);
          if (desigTitle) {
            const desig = deptDesigs.find((d) => norm(d.title) === norm(desigTitle));
            if (desig) {
              dbDesig = desig.title;
            } else {
              messages.push(`Designation "${desigTitle}" not found in DB — the first designation of the department will be used.`);
            }
          }
          if (!dbDesig) {
            dbDesig = deptDesigs[0]?.title ?? null;
            if (!dbDesig) messages.push(`No designations exist under department "${dbDept}" in DB yet.`);
          }
        }

        summary[status]++;
        reviewRows.push({
          row: rowIndex,
          status,
          fields: {
            'Employee ID': employeeId,
            Name: `${firstName} ${lastName}`.trim(),
            Email: email,
            Phone: getStringVal(row, 'phone') || '',
            'Date of Joining': fmtDate(getCellValue(row, 'dateOfJoining')),
            Department: deptName || '',
            Designation: desigTitle || '',
          },
          company: companyRef,
          companyRaw: companyNameRaw || null,
          dbMatch: {
            department: dbDept,
            designation: dbDesig,
            existingName: existing ? `${existing.firstName} ${existing.lastName}` : null,
          },
          messages,
        });
      }
    } else if (importModule === 'departments' || importModule === 'branches') {
      const existingItems =
        importModule === 'departments'
          ? departments
          : await db.branch.findMany({
              where: { companyId: { in: companyMaster.map((c) => c.id) } },
              select: { id: true, name: true, code: true, companyId: true },
            });
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowIndex = i + 2;
        const messages: string[] = [];
        let status: ReviewRow['status'] = 'new';

        const name = getStringVal(row, 'name');
        const code = getStringVal(row, 'code');
        const companyNameRaw = getStringVal(row, 'companyName');

        if (!name || !code) {
          summary.error++;
          reviewRows.push({
            row: rowIndex,
            status: 'error',
            fields: { Name: name || '', Code: code || '' },
            company: null,
            companyRaw: companyNameRaw || null,
            dbMatch: { department: null, designation: null, existingName: null },
            messages: [`Missing required field(s): ${[!name && 'name', !code && 'code'].filter(Boolean).join(', ')}`],
          });
          continue;
        }

        let companyId = resolvedCompanyId;
        let companyRef: ReviewRow['company'] = { id: resolvedCompanyId, name: selectedCompanyName, matchedFrom: 'selected' };
        if (companyNameRaw) {
          const matched = matchCompanyMaster(companyNameRaw, companyMaster);
          if (!matched) {
            summary.error++;
            reviewRows.push({
              row: rowIndex,
              status: 'error',
              fields: { Name: name, Code: code },
              company: null,
              companyRaw: companyNameRaw,
              dbMatch: { department: null, designation: null, existingName: null },
              messages: [`Company "${companyNameRaw}" not found in Company Master — fix the name/code or leave it blank to use "${selectedCompanyName}".`],
            });
            continue;
          }
          companyId = matched.id;
          companyRef = { id: matched.id, name: matched.name, matchedFrom: 'row' };
          messages.push(`Company matched from Company Master: ${matched.name}.`);
        }

        const dup = existingItems.find(
          (d) => d.companyId === companyId && (norm(d.name) === norm(name) || (d.code && norm(d.code) === norm(code)))
        );
        if (dup) {
          status = 'update';
          messages.push(`"${dup.name}" already exists in ${companyRef.name} (DB) — this row will UPDATE that record.`);
        }

        summary[status]++;
        reviewRows.push({
          row: rowIndex,
          status,
          fields: { Name: name, Code: code, City: getStringVal(row, 'city') || '' },
          company: companyRef,
          companyRaw: companyNameRaw || null,
          dbMatch: { department: null, designation: null, existingName: dup ? dup.name : null },
          messages,
        });
      }
    } else if (importModule === 'designations') {
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowIndex = i + 2;
        const messages: string[] = [];
        let status: ReviewRow['status'] = 'new';

        const title = getStringVal(row, 'title');
        const deptName = getStringVal(row, 'departmentName');

        if (!title) {
          summary.error++;
          reviewRows.push({
            row: rowIndex,
            status: 'error',
            fields: { Title: title || '', Department: deptName || '' },
            company: null,
            companyRaw: null,
            dbMatch: { department: null, designation: null, existingName: null },
            messages: ['Missing required field(s): title'],
          });
          continue;
        }

        const companyDepts = departments.filter((d) => d.companyId === resolvedCompanyId);
        let departmentId: string | null = null;
        let dbDept: string | null = null;
        if (deptName) {
          const dept = companyDepts.find((d) => norm(d.name) === norm(deptName) || (d.code && norm(d.code) === norm(deptName)));
          if (dept) {
            departmentId = dept.id;
            dbDept = dept.name;
          } else {
            messages.push(`Department "${deptName}" not found in DB for ${selectedCompanyName} — the first department will be used.`);
          }
        }
        if (!departmentId) {
          departmentId = companyDepts[0]?.id ?? null;
          dbDept = companyDepts[0]?.name ?? null;
          if (!dbDept) messages.push(`No departments exist for ${selectedCompanyName} in DB yet.`);
        }

        let dbDesig: string | null = null;
        if (departmentId) {
          const dup = designations.find((d) => d.departmentId === departmentId && norm(d.title) === norm(title));
          if (dup) {
            status = 'update';
            dbDesig = dup.title;
            messages.push(`Designation "${dup.title}" already exists under "${dbDept}" (DB) — this row will UPDATE that record.`);
          }
        }

        summary[status]++;
        reviewRows.push({
          row: rowIndex,
          status,
          fields: { Title: title, Department: deptName || '', Grade: getStringVal(row, 'grade') || '' },
          company: { id: resolvedCompanyId, name: selectedCompanyName, matchedFrom: 'selected' },
          companyRaw: null,
          dbMatch: { department: dbDept, designation: dbDesig, existingName: null },
          messages,
        });
      }
    } else {
      return NextResponse.json(
        { error: `Preview is not available for module "${importModule}".` },
        { status: 400, headers: corsHeaders() }
      );
    }

    return NextResponse.json(
      {
        module: importModule,
        total: rows.length,
        companyId: resolvedCompanyId,
        companyName: selectedCompanyName,
        companyOptions: companyMaster.map((c) => ({ id: c.id, name: c.name, code: c.code })),
        summary,
        rows: reviewRows,
      },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[Import Preview] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
