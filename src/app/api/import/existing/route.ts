import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  FIELD_TO_DB, fmtImportDate, buildImportSchema, hrSectionsOf, employeeTypeToLabel,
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
// GET /api/import/existing?module=employees[&department=…&status=…]
//
// "Update Existing Employees" mode: exports the LIVE employee records with
// the HR-editable Add Employee field columns only (BUG_390–399) — the same
// settings-aware HR-owned registry as the import template (buildImportSchema:
// hidden / not-at-creation fields follow Employee Settings). Employee-owned
// sensitive details (DOB, gender, family, addresses, bank details,
// PAN/Aadhaar/UPI, emergency contacts…) are filled by the employee in
// onboarding and are NOT exported.
// HR edits the sheet in Excel and uploads it — employees are matched by
// Employee ID (BUG_507/508: the REAL Employee.employeeId of every record,
// whatever series issued it) and every change is shown old → new before
// anything is saved.
//
// BUG_392 — only columns with a value source are exported: the registry
// fields that map to an Employee column, a relation (department / designation /
// branch / reporting manager), a resolved policy name (leave / attendance
// policy) or a raw column (grade / sub department / skill). Registry fields the
// import only validates (probation period, confirmation date, asset
// allocation, employee sub type…) are not written by the import either, so an
// empty column for them would only invite edits that are never saved.
// ─────────────────────────────────────────────────────────────────────────────

/** Raw (non-Prisma) Employee columns the export reads — same set FIELD_TO_DB writes (grade / subDept / skill). */
type RawRow = { id: string; grade?: string | null; subDept?: string | null; skill?: string | null };

/** HR field key → relation on the Employee row (readable-name export). */
const RELATION_OF: Record<string, { field: string; pick: string }> = {
  department: { field: 'department', pick: 'name' },
  designation: { field: 'designation', pick: 'title' },
  workLocation: { field: 'branch', pick: 'name' },
  reportingManager: { field: 'reportingManager', pick: 'employee' },
};

/** Policy id columns exported by NAME (no Employee relation in the Prisma model): resolved below. */
const POLICY_OF: Record<string, { col: string; list: string }> = {
  leavePolicy: { col: 'leavePolicyId', list: 'leavePolicies' },
  attendancePolicy: { col: 'attendancePolicyId', list: 'attendancePolicies' },
};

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

    // ── Export columns: HR-owned registry fields with a value source ──
    // (BUG_390/392) — from the SAME settings-aware registry as the template
    // and Map Fields. Order = registry order, so the workbook matches the
    // import template; Employee ID is always first (the update match key).
    const bundle = await buildImportSchema(db, tenantId);
    const hrFields = hrSectionsOf(bundle.sections).flatMap((s) => s.fields);
    const exportFields: ImportField[] = hrFields.filter((f) => {
      const map = FIELD_TO_DB[f.key];
      return f.key === 'employeeId' || !!(map && (map.col || map.raw || RELATION_OF[f.key] || POLICY_OF[f.key]));
    });
    // No asterisks in the export: in Update mode a blank cell means "keep the
    // current value", so nothing is mandatory here except the Employee ID match key.
    const headers = exportFields.map((f) => f.label);

    // Prisma select — direct columns + relations + the raw-column ids
    const select: Record<string, unknown> = { id: true };
    for (const f of exportFields) {
      const map = FIELD_TO_DB[f.key];
      if (map?.col) select[map.col] = true;
      const rel = RELATION_OF[f.key];
      if (rel) {
        select[rel.field] = rel.pick === 'employee'
          ? { select: { firstName: true, lastName: true, employeeId: true } }
          : { select: { [rel.pick]: true } };
      }
    }

    const employees = await db.employee.findMany({
      where: {
        AND: [
          deptFilter && deptFilter !== 'All departments' ? { department: { name: deptFilter } } : {},
          statusFilter && statusFilter !== 'All statuses' ? { employeeStatus: statusFilter.toLowerCase() } : {},
        ].filter((x) => Object.keys(x as object).length > 0),
      },
      select: select as never,
      orderBy: { employeeId: 'asc' },
      take: 5000,
    });

    // ── Policy id → name (BUG_507 — the old export wrote the raw policy id, so
    // a re-uploaded file failed "Leave Policy not found"). The ids come from
    // this tenant's own employee rows, so a plain id lookup is enough. ──
    const policyNameById = new Map<string, string>();
    try {
      const policyIds = employees
        .map((e) => Object.values(POLICY_OF).map((p) => (e as Record<string, unknown>)[p.col]).filter(Boolean) as string[])
        .flat();
      const uniq = [...new Set(policyIds)];
      if (uniq.length) {
        const names = await Promise.all([
          db.leavePolicyRule.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } }).catch(() => [] as { id: string; name: string }[]),
          db.attendancePolicyConfig.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } }).catch(() => [] as { id: string; name: string }[]),
        ]);
        for (const p of names.flat()) policyNameById.set(p.id, p.name);
      }
    } catch { /* ids without a name export blank — the import keeps the current value */ }

    // ── Raw Employee columns (grade / subDept / skill) — BUG_452 pattern ──
    const rawById = new Map<string, RawRow>();
    try {
      const ids = employees.map((e) => (e as { id: string }).id).filter(Boolean);
      if (ids.length) {
        const rawRows = await db.$queryRawUnsafe<RawRow[]>(
          `SELECT id, "grade", "subDept", "skill" FROM "Employee" WHERE id = ANY($1::text[])`,
          ids,
        );
        for (const r of rawRows || []) rawById.set(r.id, r);
      }
    } catch { /* raw columns may not exist yet — exported blank, harmless */ }

    const rows = employees.map((e) => {
      const rec = e as unknown as Record<string, unknown>;
      const raw = rawById.get(String(rec.id)) || ({} as RawRow);
      const out: Record<string, string> = {};
      for (const f of exportFields) {
        const map = FIELD_TO_DB[f.key];
        const rel = RELATION_OF[f.key];
        if (rel) {
          const r = rec[rel.field] as Record<string, string> | null;
          if (!r) { out[f.label] = ''; continue; }
          out[f.label] = rel.pick === 'employee'
            ? `${r.firstName || ''} ${r.lastName || ''} (${r.employeeId || ''})`.trim()
            : String(r[rel.pick] ?? '');
          continue;
        }
        const pol = POLICY_OF[f.key];
        if (pol) { out[f.label] = policyNameById.get(String(rec[pol.col] ?? '')) || ''; continue; }
        if (map?.raw) { out[f.label] = String(raw[map.raw] ?? ''); continue; }
        if (!map?.col) { out[f.label] = ''; continue; }
        const v = rec[map.col];
        if (v instanceof Date) out[f.label] = fmtImportDate(v);
        else if (v === null || v === undefined) out[f.label] = '';
        else if (f.key === 'employeeType') out[f.label] = employeeTypeToLabel(String(v));
        else out[f.label] = String(v);
      }
      return out;
    });

    // ── Workbook: Employee Details + Instructions ──
    const dataRows = rows.map((r) => exportFields.map((f) => r[f.label] ?? ''));

    const wb = xlsx.utils.book_new();
    const ws1: xlsx.WorkSheet = {};
    headers.forEach((h, i) => { ws1[xlsx.utils.encode_cell({ r: 0, c: i })] = { t: 's', v: h }; });
    dataRows.forEach((row, ri) => {
      row.forEach((v, ci) => { ws1[xlsx.utils.encode_cell({ r: ri + 1, c: ci })] = { t: 's', v: String(v ?? '') }; });
    });
    ws1['!ref'] = xlsx.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(1, dataRows.length), c: headers.length - 1 } });
    ws1['!cols'] = exportFields.map((f) => ({ wch: Math.max(f.label.length + 2, 14) }));
    xlsx.utils.book_append_sheet(wb, ws1, 'Employee Details');

    const instr: unknown[][] = [
      ['EXISTING EMPLOYEES — UPDATE EXPORT'],
      [''],
      [`${rows.length} employee records exported with the ${exportFields.length} HR-editable Add Employee fields (Employee ID + every field HR maintains in Add Employee that the import saves).`],
      [''],
      ['HOW TO USE'],
      ['1. Edit values in Excel — keep the header row exactly as provided.'],
      ['2. Employees are matched by Employee ID — do not change that column (the IDs are the real codes on record, whatever series issued them).'],
      ['3. Upload on Employees → Bulk Import → Update Existing Employees.'],
      ['4. Only the columns you changed are validated and applied; every change is audit-logged (old → new) with the import batch ID.'],
      ['5. Blank cells keep the current HRMS value — a cell is never cleared by leaving it empty.'],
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
