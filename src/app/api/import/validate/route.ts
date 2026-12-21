import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  baseFields, FORMAT, parseImportDate, condMet, condText,
  FIELD_TO_DB, type ImportField,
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
// POST /api/import/validate   —  step 3 of the Bulk Import flow (read-only)
//
// The UI parses the file client-side, maps columns to HRMS field keys and
// sends the mapped RECORDS here. The server validates every row against the
// LIVE database — nothing is written:
//
//   • mandatory fields (per Employee Settings overrides sent via `schema`)
//   • format checks (email / PAN / Aadhaar / UAN / IFSC / PIN / ESI / passport)
//   • dropdown values against LIVE masters (company module: departments,
//     designations, branches, legal entities; policies; reporting managers)
//   • conditional-mandatory rules (e.g. ESI Number when ESI Applicable = Yes)
//   • duplicates: inside the file AND against the DB (Employee ID / email)
//     — new mode: existing DB records are duplicates;
//       update mode: the DB record is required and diffed old → new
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
  departments: { id: string; name: string; companyId: string }[];
  designations: { id: string; title: string; departmentId: string; departmentName: string }[];
  branches: { id: string; name: string; companyId: string }[];
  employees: { id: string; employeeId: string; firstName: string; lastName: string; email: string }[];
  leavePolicies: { id: string; name: string }[];
  attendancePolicies: { id: string; name: string }[];
}

function resolveEmployeeRef(val: string, refs: DbRefs): { id?: string; err?: string } {
  const s = String(val).trim();
  const idm = s.match(/\(([A-Za-z0-9-]+)\)\s*$/) || s.match(/^([A-Za-z0-9]+-[A-Za-z0-9]+)$/);
  if (idm) {
    const id = idm[1];
    const hit = refs.employees.find((e) => e.employeeId === id);
    if (hit) return { id: hit.id };
    return { err: `Employee "${s}" not found` };
  }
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

    // ── Fields to validate: schema overrides when sent, base registry otherwise ──
    const flatFields: (ImportField & { section: string })[] = schemaSections.length
      ? schemaSections.flatMap((s) => s.fields.map((f) => ({ ...f, section: s.title })))
      : baseFields() as (ImportField & { section: string })[];
    const byKey = new Map(flatFields.map((f) => [f.key, f]));

    // ── LIVE reference data (loaded once, matched in memory) ──
    const TENANT_COMPANY = { companyGroup: { tenantId } };
    const [companies, departments, designations, branches, employees, leavePolicies, attendancePolicies] = await Promise.all([
      db.company.findMany({ where: TENANT_COMPANY, select: { id: true, name: true } }),
      db.department.findMany({ where: { company: TENANT_COMPANY, status: 'active' }, select: { id: true, name: true, companyId: true } }),
      db.designation.findMany({
        where: { department: { company: TENANT_COMPANY }, status: 'active' },
        select: { id: true, title: true, departmentId: true, department: { select: { name: true } } },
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
      departments: departments.map((d) => ({ id: d.id, name: d.name, companyId: d.companyId })),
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

    // ── Existing employees for duplicate detection / update diffing ──
    const rowIds = records.map((r) => String(r.employeeId || '').trim()).filter(Boolean);
    const rowEmails = records.map((r) => String(r.officialEmail || '').trim()).filter(Boolean);
    const existing = await db.employee.findMany({
      where: {
        OR: [
          ...(rowIds.length ? [{ employeeId: { in: rowIds.slice(0, 1000) } }] : []),
          ...(rowEmails.length ? [{ email: { in: rowEmails.slice(0, 1000) } }] : []),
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
        departmentId: true, designationId: true, branchId: true, reportingManagerId: true, leavePolicyId: true,
        department: { select: { name: true } },
        designation: { select: { title: true } },
        branch: { select: { name: true } },
        reportingManager: { select: { firstName: true, lastName: true, employeeId: true } },
      },
    }).catch(() => []);
    const existingById = new Map(existing.map((e) => [e.employeeId, e]));
    const existingByEmail = new Map(existing.map((e) => [e.email?.toLowerCase(), e]));

    const deptById = new Map(refs.departments.map((d) => [d.id, d.name]));
    const desigById = new Map(refs.designations.map((d) => [d.id, d.title]));
    const branchById = new Map(refs.branches.map((b) => [b.id, b.name]));
    const mgrById = new Map(refs.employees.map((e) => [e.id, `${e.firstName} ${e.lastName} (${e.employeeId})`]));
    const policyById = new Map(refs.leavePolicies.map((p) => [p.id, p.name]));
    const attById = new Map(refs.attendancePolicies.map((p) => [p.id, p.name]));
    const DB_VALUE_OF: Record<string, (e: Record<string, unknown>) => string> = {
      department: (e) => deptById.get(e.departmentId as string) || '',
      designation: (e) => desigById.get(e.designationId as string) || '',
      branch: (e) => branchById.get(e.branchId as string) || '',
      manager: (e) => mgrById.get(e.reportingManagerId as string) || '',
      leavePolicy: (e) => policyById.get(e.leavePolicyId as string) || '',
      attendancePolicy: (e) => attById.get(e.attendancePolicyId as string) || '',
    };

    // ── Per-row validation ──
    const results: RowResult[] = [];
    const seenInFile = new Map<string, number>(); // employeeId → first row
    const seenEmailsInFile = new Map<string, number>();
    const sum = { total: records.length, valid: 0, errors: 0, warnings: 0, duplicates: 0, unchanged: 0 };

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const row = Number(rec.__row || i + 1);
      const issues: Issue[] = [];
      const changes: RowResult['changes'] = [];
      const nameStr = `${rec.firstName || ''} ${rec.lastName || ''}`.trim() || `Row ${row}`;

      // ── Mandatory + format + conditional checks ──
      for (const f of flatFields) {
        const v = String(rec[f.key] ?? '').trim();
        const isBlank = blank(v);
        // Employee ID may be left blank — the server auto-generates it from
        // the Settings series (Add Employee behaviour). Never a mandatory
        // error; format is still checked when a value IS provided.
        if (f.key === 'employeeId' && isBlank) continue;
        if (f.req && !f.cond && isBlank) {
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
          issues.push({
            field: f.label, type: 'Conditional', sev: 'Error', value: v,
            error: `${f.label} is required ${condText(f)}`,
          });
          continue;
        }
        if (isBlank) continue;

        // format validators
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
            // static master — fuzzy match against the list sent by the schema
            const opts = (body.masters?.[f.src] || []) as string[];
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

      // ── Employment Information relationships ──
      const deptVal = String(rec.department || '').trim();
      const desigVal = String(rec.designation || '').trim();
      let resolvedDeptId: string | null = null;
      if (deptVal) {
        const dept = matchRef(MASTER_OF.departments, deptVal);
        resolvedDeptId = dept?.id || null;
      }
      if (desigVal && resolvedDeptId) {
        const desig = refs.designations.find((d) => normFull(d.title) === normFull(desigVal));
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
      const empType = String(rec.employmentType || rec.employeeType || '').trim();
      if (/contract|intern|consultant/i.test(empType) && blank(rec.contractEnd) && byKey.get('contractEnd')) {
        issues.push({
          field: 'Contract End Date', type: 'Conditional', sev: 'Error', value: '',
          error: 'Contract End Date is required for Contract / Intern / Consultant',
        });
      }

      // ── Duplicates / update matching ──
      const empIdRaw = String(rec.employeeId || '').trim();
      const officialEmail = String(rec.officialEmail || '').trim().toLowerCase();
      const personalEmail = String(rec.personalEmail || '').trim().toLowerCase();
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

      const dbHit = existingById.get(empIdRaw) || existingByEmail.get(officialEmail || personalEmail) || null;

      if (mode === 'new') {
        if (dbHit) {
          issues.push({
            field: dbHit.employeeId === empIdRaw ? 'Employee ID' : 'Official Email',
            type: 'Duplicate', sev: 'Error',
            value: dbHit.employeeId === empIdRaw ? empIdRaw : officialEmail,
            error: `Already exists in HRMS — ${dbHit.firstName} ${dbHit.lastName} (${dbHit.employeeId})`,
            expected: 'A unique Employee ID / email', fix: 'Remove the row or change the ID / email',
          });
          duplicate = true;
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
        for (const [key, map] of Object.entries(FIELD_TO_DB)) {
          if (!map.col) continue;
          const f = byKey.get(key);
          if (!f) continue;
          const rawVal = String(rec[key] ?? '').trim();
          const mapped = key === 'employeeId' ? false : true; // never "change" the identifier itself
          if (!mapped) continue;
          let newVal = rawVal;
          if (map.reference && DB_VALUE_OF[map.reference]) {
            // reference fields compare against the readable DB value
            if (!newVal) continue;
            const refMap = { department: MASTER_OF.departments, designation: MASTER_OF.designations, branch: MASTER_OF.branches, leavePolicy: refs.leavePolicies, attendancePolicy: refs.attendancePolicies }[map.reference];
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
          if (normFull(oldStr) !== normFull(newVal)) {
            changes.push({ key, label: f.label, section: f.section || '', old: oldStr, nu: newVal === '' ? '(cleared)' : newVal, sensitive: SENSITIVE_KEYS.has(key) });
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

      results.push({
        row,
        employeeId: empIdRaw || (dbHit ? dbHit.employeeId : '') || '',
        name: nameStr,
        status,
        issues,
        changes,
        include: status === 'valid' || status === 'warning',
      });
    }

    return NextResponse.json({ mode, results, sum, existingCount: existing.length }, { headers: corsHeaders() });
  } catch (error: unknown) {
    console.error('[Import Validate] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
