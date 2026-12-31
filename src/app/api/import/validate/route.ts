import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  baseFields, FORMAT, parseImportDate, condMet, condText, fieldByKey,
  FIELD_TO_DB, normalizeEmployeeIdCell, employeeTypeToDb, employeeTypeToLabel,
  autoCodesEnabled, manualEmployeeIdNotice, MANUAL_ID_FIX, AUTO_CODES_OFF_ERROR, AUTO_CODES_OFF_FIX,
  DEMO_SHIFTS, DEFAULT_MASTERS,
  type ImportField,
} from '@/lib/import-schema';
import {
  pickSeries, composeCode, nextSeqFor, highestIssuedNumberFor, getEmpModuleRules, type SeriesRow,
} from '@/lib/employee-module-rules';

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
// POST /api/import/validate   —  step 3 of the Bulk Import flow (read-only)
//
// The UI parses the file client-side, maps columns to HRMS field keys and
// sends the mapped RECORDS here. The server validates every row against the
// LIVE database — nothing is written:
//
//   • mandatory fields — HR-OWNED fields only (BUG_397): the Employee Settings
//     overrides sent via `schema` are applied to the fields HR enters in Add
//     Employee; employee-owned details (DOB, gender, bank, PAN…) are never
//     demanded from the HR file even when marked required
//   • format checks (email / PAN / Aadhaar / UAN / IFSC / PIN / ESI / passport)
//   • dropdown values against LIVE masters (company module: departments,
//     designations, branches, legal entities; policies; reporting managers)
//   • conditional-mandatory rules (e.g. ESI Number when ESI Applicable = Yes)
//   • duplicates: inside the file AND against the DB (Employee ID / emails /
//     mobile number — BUG_456) plus a same-name warning (BUG_428)
//     — new mode: existing DB records are duplicates;
//       update mode: the DB record is required and diffed old → new
//   • Employee ID preview (BUG_396): a blank ID in new mode returns the code
//     the series will assign, WITHOUT consuming the running number. BUG_395 —
//     "Auto" / "Automatic" / "System generated" in the cell counts as blank.
//   • BUG_399 — Employee Settings drive the Employee ID rules: Bulk Operations
//     → "Auto-generate employee codes for blank rows" OFF makes a blank cell an
//     error; a typed ID outside Employee Code's "Allow manual override" is a
//     WARNING (only a malformed ID is an error — BUG_395). Dropdowns are checked
//     against the live Employee Configuration masters / Attendance shifts / roles.
//   • Update mode (BUG_507): rows match by Employee ID (any existing ID —
//     legacy codes included), an existing record is the row to UPDATE, and a
//     value that is unchanged against the record skips every check, so a file
//     exported from the system re-uploads without errors and only the columns
//     HR really changed are validated.
//
// Response: per-row results + summary counters the Validate step renders.
// ─────────────────────────────────────────────────────────────────────────────

type Issue = {
  field?: string;
  type: string;
  sev: 'Error' | 'Warning';
  value?: string;
  error: string;
  expected?: string;
  fix?: string;
};

type RowResult = {
  row: number;
  employeeId: string;
  /** BUG_396 — non-consuming preview of the code the series WILL assign when Employee ID is blank */
  employeeIdPreview?: string;
  name: string;
  status: 'valid' | 'warning' | 'error' | 'duplicate';
  issues: Issue[];
  changes: { key: string; label: string; section: string; old: string; nu: string; sensitive: boolean }[];
  include: boolean;
};

type Db = Awaited<ReturnType<typeof getDb>>;

const blank = (v: unknown) => v == null || String(v).trim() === '';
const normFull = (s: unknown) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

const SENSITIVE_KEYS = new Set([
  'bankName', 'accountNumber', 'accountHolder', 'accountType', 'ifsc', 'upi',
  'pan', 'aadhaar', 'uan', 'esiNumber', 'annualCtc', 'salaryTemplate',
]);

interface DbRefs {
  companies: { id: string; name: string }[];
  departments: { id: string; name: string; companyId: string; code?: string | null }[];
  designations: { id: string; title: string; departmentId: string; departmentName: string }[];
  branches: { id: string; name: string; companyId: string }[];
  employees: { id: string; employeeId: string; firstName: string; lastName: string; email: string }[];
  leavePolicies: { id: string; name: string }[];
  attendancePolicies: { id: string; name: string }[];
}

function resolveEmployeeRef(val: string, refs: DbRefs): { id?: string; err?: string } {
  const s = String(val).trim();
  // BUG_507 — "Name (EMP-ID)" as the export writes it; IDs may contain
  // dot / underscore / dash (legacy and series formats alike)
  const idm = s.match(/\(([A-Za-z0-9._-]+)\)\s*$/);
  if (idm) {
    const id = idm[1];
    const hit = refs.employees.find((e) => e.employeeId.toLowerCase() === id.toLowerCase());
    if (hit) return { id: hit.id };
    return { err: `Employee "${s}" not found` };
  }
  // a bare Employee ID (exact, case-insensitive) wins over a same-name match
  const byId = refs.employees.find((e) => e.employeeId.toLowerCase() === s.toLowerCase());
  if (byId) return { id: byId.id };
  const hits = refs.employees.filter((e) => normFull(`${e.firstName} ${e.lastName}`) === normFull(s));
  if (hits.length === 1) return { id: hits[0].id };
  if (hits.length > 1) return { err: `"${s}" matches ${hits.length} employees — use Employee ID` };
  return { err: `Employee "${s}" not found` };
}

function matchRef(list: { id: string; name: string }[], raw: string): { id: string; name: string } | null {
  const q = normFull(raw);
  if (!q) return null;
  const exact = list.find((x) => normFull(x.name) === q);
  if (exact) return exact;
  const contains = list.filter((x) => normFull(x.name).includes(q) || q.includes(normFull(x.name)));
  return contains.length === 1 ? contains[0] : null;
}

export async function POST(req: NextRequest) {
  const db: Db = await getDb(req);
  try {
    const token = getTokenFromHeaders(req);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    const tenantId = decoded.tenantId as string;

    const body = await req.json();
    const mode: 'new' | 'update' = body.mode === 'update' ? 'update' : 'new';
    const clearBlanks: boolean = !!body.clearBlanks;
    const records: Record<string, string>[] = Array.isArray(body.records) ? body.records : [];
    // client-side schema (label → req/enabled overrides) — the UI always sends
    // what it fetched from /api/import/schema so validation matches the screen
    const schemaSections: { title: string; fields: ImportField[] }[] = Array.isArray(body.schema) ? body.schema : [];

    if (!records.length) {
      return NextResponse.json({ error: 'No rows to validate' }, { status: 400, headers: corsHeaders() });
    }
    if (records.length > 5000) {
      return NextResponse.json({ error: `File has ${records.length} rows — maximum is 5,000 per import` }, { status: 400, headers: corsHeaders() });
    }

    // ── BUG_399 — Employee Settings the validation acts on ──
    // Bulk Operations → "Auto-generate employee codes for blank rows" decides
    // whether a blank Employee ID cell is auto-filled (BUG_395) or required.
    let empRules: Awaited<ReturnType<typeof getEmpModuleRules>> | null = null;
    try {
      empRules = await getEmpModuleRules(db, tenantId);
    } catch { /* settings optional — defaults (auto codes ON) stand */ }
    const autoCodes = autoCodesEnabled(empRules?.bulkOperations);

    // ── Fields to validate: schema overrides when sent, base registry otherwise ──
    const flatFields: (ImportField & { section: string })[] = schemaSections.length
      ? schemaSections.flatMap((s) => s.fields.map((f) => ({ ...f, section: s.title })))
      : baseFields() as (ImportField & { section: string })[];
    const byKey = new Map(flatFields.map((f) => [f.key, f]));

    // ── LIVE reference data (loaded once, matched in memory) ──
    const TENANT_COMPANY = { companyGroup: { tenantId } };
    const [companies, departments, designations, branches, employees, leavePolicies, attendancePolicies] = await Promise.all([
      db.company.findMany({ where: TENANT_COMPANY, select: { id: true, name: true } }),
      db.department.findMany({ where: { company: TENANT_COMPANY, status: 'active' }, select: { id: true, name: true, companyId: true, code: true } }),
      db.designation.findMany({
        where: { department: { company: TENANT_COMPANY }, status: 'active' },
        select: { id: true, title: true, level: true, departmentId: true, department: { select: { name: true } } },
      }),
      db.branch.findMany({ where: { company: TENANT_COMPANY, status: 'active' }, select: { id: true, name: true, companyId: true } }),
      db.employee.findMany({
        select: { id: true, employeeId: true, firstName: true, lastName: true, email: true },
        take: 10000,
      }),
      db.leavePolicyRule.findMany({ where: { company: TENANT_COMPANY }, select: { id: true, name: true } }).catch(() => []),
      db.attendancePolicyConfig.findMany({ where: { company: TENANT_COMPANY }, select: { id: true, name: true } }).catch(() => []),
    ]);

    const refs: DbRefs = {
      companies: companies.map((c) => ({ id: c.id, name: c.name })),
      departments: departments.map((d) => ({ id: d.id, name: d.name, companyId: d.companyId, code: d.code ?? null })),
      designations: designations.map((d) => ({ id: d.id, title: d.title, departmentId: d.departmentId, departmentName: d.department?.name || '' })),
      branches: branches.map((b) => ({ id: b.id, name: b.name, companyId: b.companyId })),
      employees,
      leavePolicies: leavePolicies as { id: string; name: string }[],
      attendancePolicies: attendancePolicies as { id: string; name: string }[],
    };

    const MASTER_OF: Record<string, { id: string; name: string }[]> = {
      legalEntities: refs.companies,
      departments: refs.departments.map((d) => ({ id: d.id, name: d.name })),
      designations: refs.designations.map((d) => ({ id: d.id, name: d.title })),
      branches: refs.branches.map((b) => ({ id: b.id, name: b.name })),
      leavePolicies: refs.leavePolicies,
      attendancePolicies: refs.attendancePolicies,
    };

    // ── BUG_399 — live Employee Configuration masters (employment types,
    // employee sub types, sub departments, grades), Attendance → Shifts and the
    // Tenant Management roles back the "static" dropdowns, so a row is checked
    // against exactly what Add Employee offers even when the client sent an
    // older / no masters map (the client list is merged in, never the only
    // source). ──
    const configNames = async (type: string): Promise<string[]> => {
      try {
        const rows = await db.employeeMasterItem.findMany({
          where: { type, status: 'active' },
          select: { name: true },
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          take: 500,
        });
        return [...new Set(rows.map((r) => r.name).filter(Boolean))];
      } catch { return []; }
    };
    const [liveEmpTypes, liveSubTypes, liveSubDepts, liveGrades, liveShifts, liveRoles] = await Promise.all([
      configNames('employment_type'), configNames('employee_sub_type'), configNames('sub_department'), configNames('grade'),
      db.shift.findMany({ where: { company: { companyGroup: { tenantId } }, status: 'active' }, select: { name: true }, orderBy: { name: 'asc' }, take: 300 }).then((r) => r.map((s) => s.name)).catch(() => [] as string[]),
      db.role.findMany({ where: { OR: [{ tenantId }, { tenantId: null }], status: 'active' }, select: { key: true, name: true }, take: 300 }).then((r) => [...r.map((x) => x.name), ...r.map((x) => x.key)]).catch(() => [] as string[]),
    ]);
    // Grades page derives the grade master from designation levels — mirror it.
    const gradeCodeOf = (level: number): string => (level <= 1 ? 'E1' : level === 2 ? 'E2' : level === 3 ? 'E3' : level >= 4 ? 'M1' : `L${level}`);
    const LIVE_STATIC: Record<string, string[]> = {
      employeeTypes: liveEmpTypes,
      employeeSubtypes: liveSubTypes,
      subdepartments: [...new Set([...designations.map((d) => d.department?.name).filter(Boolean) as string[], ...liveSubDepts])],
      grades: [...new Set([...designations.map((d) => gradeCodeOf(Number(d.level) || 1)), ...liveGrades])].sort(),
      shifts: liveShifts.length ? liveShifts : [...DEMO_SHIFTS],
      employeeRoles: liveRoles,
    };
    const clientMasters: Record<string, string[]> = body.masters && typeof body.masters === 'object' ? body.masters : {};
    const staticOptions = (src: string): string[] => [...new Set([...(DEFAULT_MASTERS[src] || []), ...(LIVE_STATIC[src] || []), ...(clientMasters[src] || [])].map((s) => String(s || '').trim()).filter(Boolean))];

    // ── Existing employees for duplicate detection / update diffing ──
    // BUG_428/456 — the lookup covers Employee ID, BOTH emails and the mobile
    // number so in-file and DB duplicates of any of them are reported here.
    // BUG_395 — "Auto" in the Employee ID cell means the same as blank (the
    // series assigns the code), so it never takes part in the ID lookups.
    const rowIds = records.map((r) => normalizeEmployeeIdCell(r.employeeId)).filter(Boolean);
    const rowEmails = records.map((r) => String(r.officialEmail || '').trim()).filter(Boolean);
    const rowPersonalEmails = records.map((r) => String(r.personalEmail || '').trim()).filter(Boolean);
    const rowPhones = records.map((r) => String(r.mobile || '').replace(/\D/g, '')).filter(Boolean);
    const existing = await db.employee.findMany({
      where: {
        OR: [
          ...(rowIds.length ? [{ employeeId: { in: rowIds.slice(0, 5000) } }] : []),
          ...(rowEmails.length ? [{ email: { in: rowEmails.slice(0, 1000) } }] : []),
          ...(rowPersonalEmails.length ? [{ personalEmail: { in: rowPersonalEmails.slice(0, 1000) } }] : []),
          ...(rowPhones.length ? [{ phone: { in: rowPhones.slice(0, 1000) } }] : []),
        ],
      },
      select: {
        id: true, employeeId: true, email: true, firstName: true, lastName: true,
        salutation: true, middleName: true, displayName: true, personalEmail: true, phone: true,
        dateOfBirth: true, gender: true, bloodGroup: true, maritalStatus: true, marriageAnniversary: true,
        nationality: true, religion: true, fatherName: true, motherName: true, spouseName: true,
        childrenCount: true, physicallyChallenged: true, languagesKnown: true, address: true, city: true,
        state: true, zipCode: true, country: true, dateOfJoining: true, employeeType: true, shift: true,
        workMode: true, employeeStatus: true, costCenter: true, sourceOfHire: true, noticePeriodDays: true,
        workPhone: true, linkedinUrl: true, salary: true, variablePayPercentage: true, taxRegime: true,
        accountHolderName: true, bankName: true, accountType: true, bankAccountNo: true, bankIfscCode: true,
        upiId: true, emergencyContactName: true, emergencyContactRelation: true, emergencyContactPhone: true,
        passportNumber: true, passportExpiry: true, panNumber: true, aadhaarNumber: true,
        departmentId: true, designationId: true, branchId: true, reportingManagerId: true, leavePolicyId: true, attendancePolicyId: true,
        department: { select: { name: true } },
        designation: { select: { title: true } },
        branch: { select: { name: true } },
        reportingManager: { select: { firstName: true, lastName: true, employeeId: true } },
      },
    }).catch(() => []);
    const existingById = new Map(existing.map((e) => [e.employeeId, e] as [string, (typeof existing)[number]]));
    const existingByEmail = new Map(existing.map((e) => [e.email?.toLowerCase(), e] as [string | undefined, (typeof existing)[number]]));
    const existingByPersonalEmail = new Map(existing.map((e) => [e.personalEmail?.toLowerCase(), e] as [string | undefined, (typeof existing)[number]]).filter(([k]) => !!k) as [string, (typeof existing)[number]][]);
    const existingByPhone = new Map(existing.map((e) => [String(e.phone || '').replace(/\D/g, ''), e] as [string, (typeof existing)[number]]).filter(([k]) => !!k));
    // BUG_509 — raw (non-Prisma) Employee columns for the update-mode diff
    // (grade / sub department / skill — the columns Add Employee writes with
    // raw SQL). Missing columns simply diff as blank.
    type RawEmp = { id: string; grade: string | null; subDept: string | null; skill: string | null };
    const rawById = new Map<string, RawEmp>();
    if (mode === 'update' && existing.length) {
      try {
        const rawRows = await db.$queryRawUnsafe<RawEmp[]>(
          `SELECT id, "grade", "subDept", "skill" FROM "Employee" WHERE id = ANY($1::text[])`,
          existing.map((e) => e.id),
        );
        for (const r of rawRows || []) rawById.set(r.id, r);
      } catch { /* raw columns may not exist yet — treated as blank */ }
    }
    // BUG_428 — same-name (first + last, case-insensitive) index built from the
    // employee directory already loaded for the reporting-manager lookups
    const existingByName = new Map<string, { id: string; employeeId: string; firstName: string; lastName: string }[]>();
    for (const e of employees) {
      const key = normFull(`${e.firstName} ${e.lastName}`);
      if (!key) continue;
      const list = existingByName.get(key) || [];
      list.push(e);
      existingByName.set(key, list);
    }

    // ── Employee Code series (BUG_396 — read-only preview for blank IDs) ──
    // Loading the series rows + peeking at the counter never writes: the real
    // number is consumed only when the row is imported.
    let seriesRows: SeriesRow[] = [];
    try {
      seriesRows = await db.employeeCodeSeries.findMany({
        where: { tenantId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
    } catch { /* preview optional — falls back to the legacy generator on import */ }
    const seriesFloor = new Map<string, number>(); // seriesId → highest sequence already known
    const previewTaken = new Map<string, number>(); // seriesId → previews handed out so far
    // The series composer inserts the department CODE (e.g. "SD") when the series
    // has "Include Department Code" ON — the same value the import passes to
    // nextEmployeeCode, so the previewed code IS the code the import assigns.
    const deptCodeById = new Map(refs.departments.map((d) => [d.id, d.code || String(d.name || '').slice(0, 3).toUpperCase()]));
    const previewCodeFor = async (employmentType: string | null, deptId: string | null): Promise<string | null> => {
      const series = pickSeries(seriesRows, employmentType);
      if (!series) return null;
      let floor = seriesFloor.get(series.id);
      if (floor === undefined) {
        floor = Math.max(nextSeqFor(series) - 1, await highestIssuedNumberFor(db, series));
        seriesFloor.set(series.id, floor);
      }
      const n = (previewTaken.get(series.id) || 0) + 1;
      previewTaken.set(series.id, n);
      let code = composeCode(series, floor + n, deptId ? deptCodeById.get(deptId) || null : null);
      for (let bump = 1; bump < 50; bump++) {
        const taken = existingById.has(code) || !!(await db.employee.findUnique({ where: { employeeId: code }, select: { id: true } }).catch(() => null));
        if (!taken) break;
        code = composeCode(series, floor + n + bump, deptId ? deptCodeById.get(deptId) || null : null);
        previewTaken.set(series.id, n + bump);
      }
      return code;
    };

    const deptById = new Map(refs.departments.map((d) => [d.id, d.name]));
    const desigById = new Map(refs.designations.map((d) => [d.id, d.title]));
    const branchById = new Map(refs.branches.map((b) => [b.id, b.name]));
    const mgrById = new Map(refs.employees.map((e) => [e.id, `${e.firstName} ${e.lastName} (${e.employeeId})`]));
    const policyById = new Map(refs.leavePolicies.map((p) => [p.id, p.name]));
    const attById = new Map(refs.attendancePolicies.map((p) => [p.id, p.name]));
    // Readable current values for the update-mode diff / unchanged check. The
    // relation objects on the loaded record win over the ACTIVE master maps, so
    // an employee sitting on an inactive / legacy master still compares as
    // unchanged when the exported file names it (BUG_507).
    const DB_VALUE_OF: Record<string, (e: Record<string, unknown>) => string> = {
      department: (e) => (e.department as { name?: string } | null | undefined)?.name || deptById.get(e.departmentId as string) || '',
      designation: (e) => (e.designation as { title?: string } | null | undefined)?.title || desigById.get(e.designationId as string) || '',
      branch: (e) => (e.branch as { name?: string } | null | undefined)?.name || branchById.get(e.branchId as string) || '',
      manager: (e) => {
        const rm = e.reportingManager as { firstName?: string; lastName?: string; employeeId?: string } | null | undefined;
        if (rm) return `${rm.firstName || ''} ${rm.lastName || ''} (${rm.employeeId || ''})`.trim();
        return mgrById.get(e.reportingManagerId as string) || '';
      },
      leavePolicy: (e) => policyById.get(e.leavePolicyId as string) || '',
      attendancePolicy: (e) => attById.get(e.attendancePolicyId as string) || '',
    };
    // Readable-name lists used by the update-mode diff for reference columns.
    const REF_LISTS: Record<string, { id: string; name: string }[]> = {
      department: MASTER_OF.departments, designation: MASTER_OF.designations, branch: MASTER_OF.branches,
      leavePolicy: refs.leavePolicies, attendancePolicy: refs.attendancePolicies,
    };

    // ── Per-row validation ──
    const results: RowResult[] = [];
    const seenInFile = new Map<string, number>(); // employeeId → first row
    const seenEmailsInFile = new Map<string, number>();
    const seenPhonesInFile = new Map<string, number>(); // BUG_456 — mobile in-file duplicates
    const seenNamesInFile = new Map<string, number>(); // BUG_428 — same-name in-file duplicates
    const sum = { total: records.length, valid: 0, errors: 0, warnings: 0, duplicates: 0, unchanged: 0 };

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const row = Number(rec.__row || i + 1);
      const issues: Issue[] = [];
      const changes: RowResult['changes'] = [];
      const nameStr = `${rec.firstName || ''} ${rec.lastName || ''}`.trim() || `Row ${row}`;

      // BUG_395 — "Auto" / "Automatic" / "System generated" in the Employee ID
      // cell means exactly the same as blank: the Settings series assigns the
      // next code (new mode). Only a real typed ID is format-checked.
      const empIdRaw = normalizeEmployeeIdCell(rec.employeeId);
      // BUG_507 — update mode matches by Employee ID; the record is known BEFORE
      // the field loop so values that are UNCHANGED against the DB record skip
      // every check (a file exported from the system re-uploads without errors;
      // only the columns HR really changed are validated).
      const updHit = mode === 'update' ? (existingById.get(empIdRaw) || null) : null;
      const updRaw = updHit ? (rawById.get(updHit.id) || null) : null;
      const sameAsDb = (key: string, v: string): boolean => {
        if (!updHit) return false;
        const map = FIELD_TO_DB[key];
        if (!map) return false;
        const ex = updHit as unknown as Record<string, unknown>;
        if (map.reference && DB_VALUE_OF[map.reference]) {
          const oldReadable = DB_VALUE_OF[map.reference](ex);
          // the exported text itself (e.g. "Name (EMP-ID)") equal to the current
          // readable value — unchanged even when that master is inactive today
          if (normFull(oldReadable) === normFull(v)) return true;
          let newVal = v;
          const refMap = REF_LISTS[map.reference];
          if (refMap) {
            const hit = matchRef(refMap, v);
            if (!hit) return false;
            newVal = hit.name;
          } else if (map.reference === 'manager') {
            const ref = resolveEmployeeRef(v, refs);
            if (!ref.id) return false;
            newVal = mgrById.get(ref.id) || v;
          }
          return normFull(oldReadable) === normFull(newVal);
        }
        if (map.raw) return normFull(String(updRaw?.[map.raw] ?? '')) === normFull(v);
        if (!map.col) return false;
        const oldVal = ex[map.col];
        if (map.date) {
          const dNew = parseImportDate(v);
          const dOld = oldVal ? new Date(oldVal as string | Date) : null;
          return !!(dNew instanceof Date && dOld
            && dNew.getUTCFullYear() === dOld.getFullYear() && dNew.getUTCMonth() === dOld.getMonth() && dNew.getUTCDate() === dOld.getDate());
        }
        let nv = v;
        if (map.digitsOnly) nv = nv.replace(/\D/g, '');
        if (map.upper) nv = nv.toUpperCase();
        if (map.number) return Number(oldVal ?? NaN) === Number(nv);
        if (key === 'employeeType') return normFull(String(oldVal ?? '')) === normFull(employeeTypeToDb(nv));
        return normFull(oldVal == null ? '' : String(oldVal)) === normFull(nv);
      };

      // ── Mandatory + format + conditional checks ──
      for (const f of flatFields) {
        const v = String(rec[f.key] ?? '').trim();
        const isBlank = blank(v);
        // BUG_397 — ownership decides what bulk import may demand. ONLY HR-owned
        // fields (the ones HR enters in Add Employee) can be mandatory; the
        // employee-owned details (DOB, gender, PAN, bank, emergency, family,
        // address, passport…) are filled by the employee in onboarding, so a
        // blank cell is never an import error even when a settings override
        // marks them "required".
        const owner = f.owner || fieldByKey(f.key)?.owner || 'hr';

        if (mode === 'update') {
          // BUG_507 — UPDATE MODE: a blank cell means "keep the current value",
          // so no mandatory / conditional-mandatory error is raised for blanks
          // and only PROVIDED, CHANGED values are format / master-checked below.
          // Employee ID is not a data field here — it is the match key handled
          // by the update-matching block below (blank → error, present →
          // accepted as-is, never run through the series-format regex so
          // legacy IDs from the export re-import cleanly).
          if (isBlank || f.key === 'employeeId') continue;
          if (sameAsDb(f.key, v)) continue;
        } else {
          // Employee ID may be left blank (or "Auto", BUG_395) — the server
          // auto-generates it from the Settings series (Add Employee
          // behaviour). Never a mandatory error; the format is checked only
          // when a real ID is typed (BUG_507 — relaxed for legacy formats).
          if (f.key === 'employeeId' && !empIdRaw) continue;
          if (f.req && !f.cond && isBlank) {
            if (owner !== 'hr') continue;
            issues.push({
              field: f.label, type: 'Mandatory', sev: 'Error', value: v,
              error: `${f.label} is mandatory`,
              fix: f.key === 'employeeId'
                ? 'Leave the column blank to auto-generate from the Employee ID series, or provide the configured format'
                : `Fill the ${f.label} column`,
            });
            continue;
          }
          if (f.req && f.cond && !isBlank) { /* provided conditionally — fine */ }
          if (f.req && f.cond && isBlank && condMet(f, rec)) {
            if (owner !== 'hr') continue;
            issues.push({
              field: f.label, type: 'Conditional', sev: 'Error', value: v,
              error: `${f.label} is required ${condText(f)}`,
            });
            continue;
          }
          if (isBlank) continue;
        }

        // format validators (BUG_507 — both modes reach here only with a
        // provided, non-blank value)
        const fmt = FORMAT[f.type];
        if (fmt) {
          let test = v;
          if (fmt.digits) test = test.replace(/\D/g, '');
          if (fmt.up) test = test.toUpperCase();
          if (!fmt.re.test(test)) {
            issues.push({
              field: f.label, type: 'Format', sev: 'Error', value: v,
              error: `${f.label} is not in a valid format`,
              expected: fmt.exp, fix: fmt.fix,
            });
            continue;
          }
        }

        // date fields
        if (f.type === 'date') {
          const d = parseImportDate(v);
          if (d === 'bad') {
            issues.push({
              field: f.label, type: 'Format', sev: 'Error', value: v,
              error: `${f.label} is not a recognisable date`,
              expected: 'DD-MM-YYYY or YYYY-MM-DD', fix: 'Correct the date',
            });
            continue;
          }
        }

        // number bounds
        if (f.type === 'number') {
          const n = Number(v);
          if (Number.isNaN(n)) {
            issues.push({ field: f.label, type: 'Format', sev: 'Error', value: v, error: `${f.label} must be a number` });
            continue;
          }
          if (f.min !== undefined && n < f.min) {
            issues.push({ field: f.label, type: 'Range', sev: 'Error', value: v, error: `${f.label} must be ≥ ${f.min}` });
            continue;
          }
          if (f.max !== undefined && n > f.max) {
            issues.push({ field: f.label, type: 'Range', sev: 'Error', value: v, error: `${f.label} must be ≤ ${f.max}` });
            continue;
          }
        }

        // dropdown masters (live DB) + static masters
        if (f.type === 'select' && f.src) {
          const live = MASTER_OF[f.src];
          if (live) {
            // subdepartment behaves as department for relationship checking
            const hit = matchRef(live, v);
            if (!hit) {
              const opts = live.slice(0, 8).map((x) => x.name).join(', ');
              issues.push({
                field: f.label, type: 'Invalid value', sev: 'Error', value: v,
                error: `${f.label} not found`,
                expected: `${opts}${live.length > 8 ? '…' : ''}`,
                fix: `Select an existing ${f.label.toLowerCase()} from the Dropdown Values sheet`,
              });
            }
          } else {
            // static / configuration master — live Employee Configuration names
            // + the list sent by the schema (BUG_399)
            const opts = staticOptions(f.src);
            if (opts.length) {
              const hit = opts.find((o) => normFull(o) === normFull(v));
              if (!hit) {
                issues.push({
                  field: f.label, type: 'Invalid value', sev: 'Error', value: v,
                  error: `${f.label} not found`,
                  expected: opts.slice(0, 8).join(', ') + (opts.length > 8 ? '…' : ''),
                  fix: `Select an existing ${f.label.toLowerCase()} from the Dropdown Values sheet`,
                });
              }
            }
          }
        }

        // employee references (reporting manager / HRBP)
        if (f.type === 'employee' && f.src === 'employees') {
          const ref = resolveEmployeeRef(v, refs);
          if (ref.err) {
            issues.push({
              field: f.label, type: 'Invalid value', sev: 'Error', value: v,
              error: ref.err, fix: 'Use an existing employee name or "Name (Employee ID)"',
            });
          }
        }
      }

      // ── BUG_395/399 — Employee ID policy from Employee Settings (new mode) ──
      // A blank cell auto-generates only while Bulk Operations → "Auto-generate
      // employee codes for blank rows" is ON (an error when OFF). A TYPED id is
      // only an ERROR when malformed (format check in the loop above); when
      // Employee Code does not allow manual IDs it is reported as a WARNING so
      // HR sees the setting without losing the row.
      if (mode === 'new') {
        const idTypeKey = employeeTypeToDb(String(rec.employmentType || rec.employeeType || '')) || null;
        if (!empIdRaw) {
          if (!autoCodes) issues.push({ field: 'Employee ID', type: 'Settings', sev: 'Error', value: String(rec.employeeId || ''), error: AUTO_CODES_OFF_ERROR, fix: AUTO_CODES_OFF_FIX });
        } else if (FORMAT.empid.re.test(empIdRaw)) {
          const notice = manualEmployeeIdNotice(empRules?.employeeCode?.manual !== false, pickSeries(seriesRows, idTypeKey), empIdRaw);
          if (notice) issues.push({ field: 'Employee ID', type: 'Settings', sev: 'Warning', value: empIdRaw, error: notice, fix: MANUAL_ID_FIX });
        }
      }

      // ── Employment Information relationships ──
      const deptVal = String(rec.department || '').trim();
      const desigVal = String(rec.designation || '').trim();
      let resolvedDeptId: string | null = null;
      if (deptVal) {
        const dept = matchRef(MASTER_OF.departments, deptVal);
        resolvedDeptId = dept?.id || null;
      }
      // BUG_507 — in update mode the relationship is checked only when the
      // Department or the Designation really changed; the pair the employee
      // already has (whatever the master data says today) re-uploads unchanged.
      const desigChanged = mode === 'new' || !sameAsDb('designation', desigVal) || !sameAsDb('department', deptVal);
      if (desigVal && resolvedDeptId && desigChanged) {
        // prefer the designation under the chosen department (the same title may
        // exist under several departments)
        const desig = refs.designations.find((d) => d.departmentId === resolvedDeptId && normFull(d.title) === normFull(desigVal))
          || refs.designations.find((d) => normFull(d.title) === normFull(desigVal));
        if (desig && desig.departmentId !== resolvedDeptId) {
          issues.push({
            field: 'Designation', type: 'Relationship', sev: 'Error', value: desigVal,
            error: `Designation "${desigVal}" is not mapped to ${deptVal}`,
            expected: `A designation under ${deptVal}`,
            fix: `Choose a designation mapped to ${deptVal}, or fix the Department column`,
          });
        }
      }
      // contract end required for Contract / Intern / Consultant
      // BUG_507 — in update mode a blank Contract End Date means "keep the
      // current value", so this conditional error applies to NEW rows only.
      const empType = String(rec.employmentType || rec.employeeType || '').trim();
      if (mode === 'new' && /contract|intern|consultant/i.test(empType) && blank(rec.contractEnd) && byKey.get('contractEnd')) {
        issues.push({
          field: 'Contract End Date', type: 'Conditional', sev: 'Error', value: '',
          error: 'Contract End Date is required for Contract / Intern / Consultant',
        });
      }
      // BUG_626 — Contract End Date must not precede the Contract Start Date
      // (the start falls back to the Date of Joining, like Add Employee). The
      // "not in the past" rule is NOT applied here: historical imports carry
      // already-ended contracts legitimately.
      if (mode === 'new' && !blank(rec.contractEnd) && !blank(rec.contractStart ?? rec.doj)) {
        const csD = parseImportDate(String(rec.contractStart ?? rec.doj ?? ''));
        const ceD = parseImportDate(String(rec.contractEnd ?? ''));
        if (csD instanceof Date && ceD instanceof Date && ceD.getTime() < csD.getTime()) {
          issues.push({
            field: 'Contract End Date', type: 'Conditional', sev: 'Error', value: String(rec.contractEnd ?? ''),
            error: 'Contract End Date must be after the Contract Start Date',
            expected: 'An end date on or after the start date', fix: 'Correct the Contract End Date',
          });
        }
      }

      // ── Duplicates / update matching ──
      // (empIdRaw was normalised above — "Auto" counts as blank, BUG_395)
      const officialEmail = String(rec.officialEmail || '').trim().toLowerCase();
      const personalEmail = String(rec.personalEmail || '').trim().toLowerCase();
      // BUG_456 — mobile is compared on digits only (same normalisation as the
      // Employee.phone column and the Add Employee uniqueness check).
      const mobileDigits = String(rec.mobile || '').replace(/\D/g, '');
      const nameKey = normFull(`${rec.firstName || ''} ${rec.lastName || ''}`);
      let status: RowResult['status'] = issues.length ? 'error' : 'valid';
      let duplicate = false;

      if (empIdRaw) {
        const firstRow = seenInFile.get(empIdRaw);
        if (firstRow !== undefined) {
          issues.push({ field: 'Employee ID', type: 'Duplicate', sev: 'Error', value: empIdRaw, error: `Duplicate in file — already used on row ${firstRow}` });
          duplicate = true;
        } else {
          seenInFile.set(empIdRaw, row);
        }
      }
      const emailForDup = officialEmail || personalEmail;
      if (emailForDup) {
        const firstRow = seenEmailsInFile.get(emailForDup);
        if (firstRow !== undefined) {
          issues.push({ field: 'Email', type: 'Duplicate', sev: 'Error', value: emailForDup, error: `Email already used on row ${firstRow} in this file` });
          duplicate = true;
        } else {
          seenEmailsInFile.set(emailForDup, row);
        }
      }
      if (mobileDigits) {
        const firstRow = seenPhonesInFile.get(mobileDigits);
        if (firstRow !== undefined) {
          issues.push({ field: 'Mobile Number', type: 'Duplicate', sev: 'Error', value: rec.mobile, error: `Mobile number already used on row ${firstRow} in this file` });
          duplicate = true;
        } else {
          seenPhonesInFile.set(mobileDigits, row);
        }
      }
      if (nameKey && mode === 'new') {
        const firstRow = seenNamesInFile.get(nameKey);
        if (firstRow !== undefined) {
          issues.push({ field: 'Name', type: 'Duplicate', sev: 'Warning', value: nameStr, error: `Same name as row ${firstRow} in this file — confirm these are different people` });
        } else {
          seenNamesInFile.set(nameKey, row);
        }
      }

      // Update mode identifies the record by Employee ID only; new mode treats
      // ANY existing match (ID, official/personal email, mobile) as a duplicate.
      const dbHitById = existingById.get(empIdRaw) || null;
      const dbHit = mode === 'new'
        ? (dbHitById
          || existingByEmail.get(officialEmail)
          || existingByPersonalEmail.get(personalEmail)
          || existingByPhone.get(mobileDigits)
          || null)
        : dbHitById;

      if (mode === 'new') {
        if (dbHit) {
          const hitField = dbHit.employeeId === empIdRaw ? 'Employee ID'
            : officialEmail && dbHit.email?.toLowerCase() === officialEmail ? 'Official Email'
            : personalEmail && dbHit.personalEmail?.toLowerCase() === personalEmail ? 'Personal Email'
            : 'Mobile Number';
          const hitValue = hitField === 'Employee ID' ? empIdRaw
            : hitField === 'Official Email' ? officialEmail
            : hitField === 'Personal Email' ? personalEmail
            : rec.mobile;
          issues.push({
            field: hitField,
            type: 'Duplicate', sev: 'Error',
            value: hitValue,
            error: `Already exists in HRMS — ${dbHit.firstName} ${dbHit.lastName} (${dbHit.employeeId})`,
            expected: 'A unique Employee ID / email / mobile number', fix: 'Remove the row or change the ID / email / mobile number',
          });
          duplicate = true;
        }
        // BUG_428 — same-name guard: flagged as a WARNING so HR confirms the
        // person is a different employee before importing (same-name people
        // do exist; the Add Employee form blocks it with a 409).
        if (nameKey && !duplicate) {
          const sameName = (existingByName.get(nameKey) || []).filter((e) => e.employeeId !== empIdRaw);
          if (sameName.length) {
            const firstHit = sameName[0];
            issues.push({
              field: 'Name', type: 'Duplicate', sev: 'Warning', value: nameStr,
              error: `An employee with the same name already exists — ${firstHit.firstName} ${firstHit.lastName} (${firstHit.employeeId})${sameName.length > 1 ? ` and ${sameName.length - 1} more` : ''}`,
              expected: 'A different person', fix: 'Confirm this is a different person before importing',
            });
          }
        }
      } else {
        // update mode
        if (!empIdRaw) {
          issues.push({ field: 'Employee ID', type: 'Mandatory', sev: 'Error', value: '', error: 'Employee ID is required in update mode — it identifies the record to update' });
        } else if (!dbHit) {
          issues.push({
            field: 'Employee ID', type: 'Invalid value', sev: 'Error', value: empIdRaw,
            error: 'Employee not found in HRMS',
            expected: 'An existing Employee ID',
            fix: 'Use the Employee ID from the downloaded existing-employee file',
          });
        }
      }

      // ── Update mode: compute old → new changes ──
      if (mode === 'update' && dbHit) {
        const ex = dbHit as unknown as Record<string, unknown>;
        const rawRow = rawById.get(String(ex.id)) || null;
        for (const [key, map] of Object.entries(FIELD_TO_DB)) {
          if (!map.col && !map.raw) continue;
          const f = byKey.get(key);
          if (!f) continue;
          const rawVal = String(rec[key] ?? '').trim();
          const mapped = key === 'employeeId' ? false : true; // never "change" the identifier itself
          if (!mapped) continue;
          let newVal = rawVal;
          // BUG_509 — raw columns (grade / sub department / skill): blank keeps
          // the current value, a new value is diffed like any direct column
          if (map.raw) {
            if (!newVal && !clearBlanks) continue;
            const oldRaw = String(rawRow?.[map.raw] ?? '');
            if (normFull(oldRaw) !== normFull(newVal)) {
              changes.push({ key, label: f.label, section: f.section || '', old: oldRaw, nu: newVal === '' ? '(cleared)' : newVal, sensitive: SENSITIVE_KEYS.has(key) });
            }
            continue;
          }
          if (!map.col) continue;
          if (map.reference && DB_VALUE_OF[map.reference]) {
            // reference fields compare against the readable DB value
            if (!newVal) continue;
            const refMap = REF_LISTS[map.reference];
            if (refMap) {
              const hit = matchRef(refMap, newVal);
              if (!hit) continue;
              newVal = hit.name;
            } else if (map.reference === 'manager') {
              const ref = resolveEmployeeRef(newVal, refs);
              if (!ref.id) continue;
              newVal = mgrById.get(ref.id) || newVal;
            }
            const oldVal = DB_VALUE_OF[map.reference](ex);
            if (normFull(oldVal) !== normFull(newVal)) {
              changes.push({ key, label: f.label, section: f.section || '', old: oldVal, nu: newVal, sensitive: SENSITIVE_KEYS.has(key) });
            }
            continue;
          }
          const oldVal = ex[map.col];
          if (map.date) {
            const dNew = parseImportDate(newVal);
            const dOld = oldVal ? new Date(oldVal as string | Date) : null;
            const same = dNew instanceof Date && dOld && dNew.getUTCFullYear() === dOld.getFullYear() && dNew.getUTCMonth() === dOld.getMonth() && dNew.getUTCDate() === dOld.getDate();
            if (!same && (dNew instanceof Date || newVal)) {
              if (newVal || clearBlanks) {
                changes.push({ key, label: f.label, section: f.section || '', old: dOld ? new Date(dOld).toISOString().slice(0, 10) : '', nu: dNew instanceof Date ? dNew.toISOString().slice(0, 10) : newVal, sensitive: SENSITIVE_KEYS.has(key) });
              }
            }
            continue;
          }
          if (map.digitsOnly) newVal = newVal.replace(/\D/g, '');
          if (map.upper) newVal = newVal.toUpperCase();
          if (map.number) {
            const nNew = newVal === '' ? null : Number(newVal);
            const nOld = oldVal == null ? null : Number(oldVal);
            if (nNew !== nOld && (newVal !== '' || clearBlanks)) {
              changes.push({ key, label: f.label, section: f.section || '', old: nOld == null ? '' : String(nOld), nu: nNew == null ? '(cleared)' : String(nNew), sensitive: SENSITIVE_KEYS.has(key) });
            }
            continue;
          }
          const oldStr = oldVal == null ? '' : String(oldVal);
          if (newVal === '' && !clearBlanks) continue;
          // BUG_507 — the export writes the dropdown label ("Full-time") while
          // the column stores the DB value ("full_time"): compare like for like
          const compareNew = key === 'employeeType' ? employeeTypeToDb(newVal) : newVal;
          if (normFull(oldStr) !== normFull(compareNew)) {
            changes.push({ key, label: f.label, section: f.section || '', old: key === 'employeeType' ? employeeTypeToLabel(oldStr) : oldStr, nu: newVal === '' ? '(cleared)' : newVal, sensitive: SENSITIVE_KEYS.has(key) });
          }
        }
        if (!changes.length) sum.unchanged++;
      }

      if (duplicate) status = 'duplicate';
      else if (issues.some((x) => x.sev === 'Error')) status = 'error';
      else if (issues.length) status = 'warning';

      if (status === 'valid') sum.valid++;
      else if (status === 'warning') sum.warnings++;
      else if (status === 'duplicate') sum.duplicates++;
      else sum.errors++;

      // BUG_396 — blank Employee ID in new mode: return the code the series WILL
      // assign (non-consuming peek) so the Validate and Import steps can show
      // it. Only rows that WILL be imported get a number (import skips rows with
      // errors), so the previewed sequence is exactly what the import assigns.
      let employeeIdPreview: string | undefined;
      const include = status === 'valid' || status === 'warning';
      if (mode === 'new' && !empIdRaw && include) {
        try {
          // Same employment-type normalisation as the import (bulk route) so the
          // preview picks the SAME series nextEmployeeCode will use.
          const typeRaw = String(rec.employmentType || rec.employeeType || '').toLowerCase();
          const TYPE_NORM: Record<string, string> = {
            'full-time': 'full_time', fulltime: 'full_time', 'part-time': 'part_time', parttime: 'part_time',
            contract: 'contract', intern: 'intern', consultant: 'consultant', temporary: 'temporary',
          };
          const typeKey = TYPE_NORM[typeRaw] || typeRaw.replace(/\s+/g, '_');
          employeeIdPreview = (await previewCodeFor(typeKey || null, resolvedDeptId)) || undefined;
        } catch { /* preview optional */ }
      }

      results.push({
        row,
        employeeId: empIdRaw || (dbHit ? dbHit.employeeId : '') || '',
        ...(employeeIdPreview ? { employeeIdPreview } : {}),
        name: nameStr,
        status,
        issues,
        changes,
        include,
      });
    }

    return NextResponse.json({ mode, results, sum, existingCount: existing.length }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('[Import Validate] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
