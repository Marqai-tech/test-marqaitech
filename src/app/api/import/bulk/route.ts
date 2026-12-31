import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb, getPlatformDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders, hashPassword } from '@/lib/auth';
import { storeDisplayPassword } from '@/lib/display-password';
import { getEmpModuleRules, bulkImportGuard, bulkOpConfig, probationForType, nextEmployeeCode, generatePolicyPassword, type CodeGenResult } from '@/lib/employee-module-rules';
import { generateEmployeeId } from '@/lib/employee-id-format';
import { dispatchEmployeeInvitation } from '@/lib/invitation-sender';
import {
  FIELD_TO_DB, parseImportDate, baseFields, fmtImportDate,
  normalizeEmployeeIdCell, employeeTypeToDb, employeeTypeToLabel,
  autoCodesEnabled, AUTO_CODES_OFF_ERROR, AUTO_CODES_OFF_FIX,
  type ImportField,
} from '@/lib/import-schema';
import { recordBatch, nextBatchId, readBatches } from '../batch/route';
import { safeAuditLog } from '@/lib/audit-safe';
// BUG_629 — format + test-domain rejection for the emails a row carries
// (mirror of the Validate step's FORMAT.email rule at commit time).
import { validateEmail } from '@/lib/validators';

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

// ═════════════════════════════════════════════════════════════════════════════
// NEW — Employees JSON flow (Add New / Update Existing from the redesigned UI)
//
// The redesigned Bulk Import page parses the file client-side, maps columns to
// HRMS field keys, validates via POST /api/import/validate and submits the
// SELECTED records here as JSON:
//
//   { mode: 'new'|'update', companyId, fileName,
//     records: [{ employeeId, firstName, … }],   // keys = field registry keys
//     selected: [rowNumber, …],                  // rows HR ticked in Validate
//     sendInvitations?: boolean }                // BUG_402 — the Import-step
//                                                 // choice ("…and send
//                                                 // invitations" / "…only")
//
// New mode mirrors Add Employee exactly:
//   • Employee ID auto-generated from the Employee ID series (Settings →
//     Employee Code) when the cell is blank OR says "Auto" (BUG_395/396) —
//     never duplicated, shown concretely in `imported` and the credentials
//   • Notice Period + probation/confirmation stamped from Employee
//     Configuration → Probation & Notice for the employment type
//   • employeeStatus (probation / confirmed) derived the same way
//   • Official email optional — the personal email is the login fallback
//     (BUG_397 / BUG_499 parity)
//   • User account + company mapping + role assignment (Employee Role column,
//     BUG_390); the invitation email follows the HR's "send invitations"
//     choice — else Settings → Bulk Operations → Auto invite (BUG_399/402) —
//     through the shared invitation template with a token onboarding link +
//     EmployeeInvitation row + invitation_sent transition
//   • Bulk Operations guard (enabled / maxRows / fileTypes) applied here too
//
// Update mode (BUG_507/509): employees are matched by Employee ID (the real
// code on record), an existing record IS the row to update, and only the
// fields the HR changed are written and audit-logged with the batch id.
// Sensitive fields are recorded in the batch for the approval flow.
// ═════════════════════════════════════════════════════════════════════════════

type JsonDb = Awaited<ReturnType<typeof getDb>>;

interface JsonIssue {
  row: number; employeeId?: string; name?: string; field?: string; value?: string;
  error: string; expected?: string; fix?: string; type?: string; sev?: string;
}

const normFull = (s: unknown) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
const blankStr = (v: unknown) => v == null || String(v).trim() === '';

async function runEmployeesJsonImport(req: NextRequest): Promise<NextResponse> {
  const db: JsonDb = await getDb(req);
  try {
    const token = getTokenFromHeaders(req);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });
    const tenantId = decoded.tenantId as string;
    const userId = decoded.userId as string;
    if (!tenantId) return NextResponse.json({ error: 'Tenant ID not found in token' }, { status: 401, headers: corsHeaders() });

    const body = await req.json();
    const mode: 'new' | 'update' = body.mode === 'update' ? 'update' : 'new';
    const fileName: string = String(body.fileName || 'employees.xlsx');
    const allRecords: Record<string, string>[] = Array.isArray(body.records) ? body.records : [];
    if (!allRecords.length) return NextResponse.json({ error: 'No rows to import' }, { status: 400, headers: corsHeaders() });

    // Only the rows the HR selected in the Validate step (keyed by __row).
    // No `selected` array = import everything (API-level fallback).
    const selected: number[] | null = Array.isArray(body.selected) ? body.selected : null;
    const records = selected
      ? allRecords.filter((r) => selected.includes(Number(r.__row || 0)))
      : allRecords;
    if (!records.length) {
      return NextResponse.json({ error: 'No rows selected for import' }, { status: 400, headers: corsHeaders() });
    }

    // ── Employee Module rules (BUG_399 — the SAME Employee Settings Add
    // Employee reads: employee-code series, probation & notice, bulk operations
    // limits, invitation / login-credential options) ──
    let empRules: Awaited<ReturnType<typeof getEmpModuleRules>> | null = null;
    try {
      empRules = await getEmpModuleRules(db, tenantId);
    } catch (e) {
      console.warn('[bulk-import] employee-module rules load failed (non-fatal):', e);
    }

    // ── BUG_399/402 — Bulk Operations settings apply to the JSON flow too ──
    // Enabled toggle, per-op row limit and allowed file types are enforced
    // exactly like the legacy multipart path below — against the operation the
    // HR runs: Add New → the "Import" card, Update Existing → the "Update"
    // card (each has its own enabled / max rows). "Validate all rows before
    // committing" is surfaced by the UI as a warning on partial imports
    // (BUG_398 — valid rows stay importable; the error report lists the rest).
    const bulkOps = empRules?.bulkOperations || null;
    const autoCodes = autoCodesEnabled(bulkOps);
    if (bulkOps) {
      const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
      if (mode === 'update') {
        const op = bulkOpConfig(bulkOps, 'update');
        if (!op || !op.enabled) {
          return NextResponse.json({ error: 'Bulk update is disabled in Employee Settings → Bulk Operations' }, { status: 400, headers: corsHeaders() });
        }
        if (op.maxRows > 0 && records.length > op.maxRows) {
          return NextResponse.json({ error: `Bulk update is limited to ${op.maxRows} rows per file (Bulk Operations settings) — the file has ${records.length}` }, { status: 400, headers: corsHeaders() });
        }
        const allowedTypes = String(bulkOps.fileTypes || '.xlsx, .csv').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
        if (allowedTypes.length && !allowedTypes.some((t) => (ext || '.xlsx').endsWith(t))) {
          return NextResponse.json({ error: `File type not allowed. Allowed types: ${bulkOps.fileTypes}` }, { status: 400, headers: corsHeaders() });
        }
      } else {
        const guardErr = bulkImportGuard(bulkOps, records.length, ext || '.xlsx');
        if (guardErr) return NextResponse.json({ error: guardErr }, { status: 400, headers: corsHeaders() });
      }
    }
    // ── BUG_402 — invitations follow the HR's explicit choice on the Import
    // step ("Create employee records and send invitations" / "…only"), falling
    // back to Settings → Bulk Operations → Auto invite when the page did not
    // send a choice. Add Employee parity (bug sheet issue 6): an explicit
    // "send invitations" is always honoured; the settings supply the options
    // (expiry days, sections, temp-password validity, username format,
    // auto-create accounts) that shape every invitation.
    const settingsAutoInvite = !!empRules?.bulkOperations?.autoInvite;
    const explicitInvite = typeof body.sendInvitations === 'boolean' ? body.sendInvitations : null;
    const wantInvite = explicitInvite !== null ? explicitInvite : settingsAutoInvite;
    const inviteExpiryDays = Number(empRules?.invite.expiryDays) || 7;
    const tempValidity: string | null = empRules?.loginCredentials.tempValidity || null;
    const inviteSections: string[] = Array.isArray(empRules?.invite.sections) ? empRules.invite.sections : [];
    // BUG_505 parity — Login Credentials: autoCreate=false → no User account is
    // created (the invitation goes out link-only); usernameFormat decides
    // whether the email shows the Employee Code or the login email.
    const autoCreateAccounts = empRules?.loginCredentials ? empRules.loginCredentials.autoCreate !== false : true;
    const usernameFormat = String(empRules?.loginCredentials?.usernameFormat || 'Employee Code');

    // ── Company Master + resolved target company ──
    const companyMaster: MasterCompany[] = await db.company.findMany({
      where: { companyGroup: { tenantId } },
      select: { id: true, name: true, code: true, status: true },
      orderBy: { name: 'asc' },
    });
    let companyId: string | null = null;
    if (body.companyId && companyMaster.some((c) => c.id === body.companyId)) {
      companyId = body.companyId;
    } else if (userId) {
      const user = await db.user.findUnique({ where: { id: userId }, include: { employee: { select: { companyId: true } } } });
      if (user?.employee?.companyId) companyId = user.employee.companyId;
    }
    if (!companyId) companyId = companyMaster[0]?.id ?? null;
    if (!companyId) {
      return NextResponse.json({ error: 'No company found for your tenant. Please create a company first.' }, { status: 400, headers: corsHeaders() });
    }

    // ── Reference data ──
    const [departments, designations, branches, employees, leavePolicies, attendancePolicies, roles] = await Promise.all([
      db.department.findMany({ where: { company: { companyGroup: { tenantId } }, status: 'active' }, select: { id: true, name: true, companyId: true, code: true } }),
      db.designation.findMany({
        where: { department: { company: { companyGroup: { tenantId } } }, status: 'active' },
        select: { id: true, title: true, departmentId: true },
      }),
      db.branch.findMany({ where: { company: { companyGroup: { tenantId } }, status: 'active' }, select: { id: true, name: true, companyId: true } }),
      db.employee.findMany({ select: { id: true, employeeId: true, firstName: true, lastName: true, email: true, phone: true }, take: 10000 }),
      db.leavePolicyRule.findMany({ where: { company: { companyGroup: { tenantId } } }, select: { id: true, name: true } }).catch(() => [] as { id: string; name: string }[]),
      db.attendancePolicyConfig.findMany({ where: { company: { companyGroup: { tenantId } } }, select: { id: true, name: true } }).catch(() => [] as { id: string; name: string }[]),
      // BUG_390/402 — Tenant Management roles for the "Employee Role" column
      db.role.findMany({
        where: { OR: [{ tenantId }, { tenantId: null }], status: 'active' },
        select: { id: true, key: true, name: true },
        take: 300,
      }).catch(() => [] as { id: string; key: string; name: string }[]),
    ]);
    const deptList = departments.map((d) => ({ id: d.id, name: d.name }));
    const desigList = designations.map((d) => ({ id: d.id, name: d.title }));
    const branchList = branches.map((b) => ({ id: b.id, name: b.name }));
    const leavePolicyList = leavePolicies.map((p) => ({ id: p.id, name: p.name }));
    const attendancePolicyList = attendancePolicies.map((p) => ({ id: p.id, name: p.name }));
    const empList = employees.map((e) => ({ id: e.id, name: `${e.firstName} ${e.lastName}`, employeeId: e.employeeId }));
    // BUG_456 — mobile uniqueness (digits only) for the rows being imported
    const existingPhones = new Set(employees.map((e) => String(e.phone || '').replace(/\D/g, '')).filter(Boolean));
    const seenPhonesInBatch = new Set<string>();

    const normMatch = (list: { id: string; name: string }[], raw: string): string | null => {
      const q = normFull(raw);
      if (!q) return null;
      const exact = list.find((x) => normFull(x.name) === q);
      if (exact) return exact.id;
      const contains = list.filter((x) => normFull(x.name).includes(q) || q.includes(normFull(x.name)));
      return contains.length === 1 ? contains[0].id : null;
    };
    // BUG_507 — "Name (EMP-ID)" as the export writes it (IDs may contain dot /
    // underscore / dash), a bare Employee ID, or a unique full name
    const resolveManager = (raw: string): string | null => {
      const s = String(raw).trim();
      const idm = s.match(/\(([A-Za-z0-9._-]+)\)\s*$/);
      const byId = idm
        ? empList.find((e) => e.employeeId.toLowerCase() === idm[1].toLowerCase())
        : empList.find((e) => e.employeeId.toLowerCase() === s.toLowerCase());
      if (byId) return byId.id;
      if (idm) return null;
      const hits = empList.filter((e) => normFull(e.name) === normFull(s));
      return hits.length === 1 ? hits[0].id : null;
    };
    // BUG_390/402 — "Employee Role" cell → the tenant role KEY for the new login
    // account (matched by exact key or exact name among the tenant's active
    // roles; super_admin is never granted from a file; blank / unknown = the
    // plain self-service 'employee' role — never an escalation by accident).
    const resolveRoleKey = (raw: string): string => {
      const s = String(raw || '').trim();
      if (!s) return 'employee';
      const q = normFull(s);
      const hit = roles.find((r) => normFull(r.key) === q || normFull(r.name) === q);
      if (!hit || hit.key === 'super_admin') return 'employee';
      return hit.key;
    };
    /** Column values shared by both modes (direct Employee columns only). */
    const directColumnsOf = (rec: Record<string, string>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [key, map] of Object.entries(FIELD_TO_DB)) {
        if (!map.col || map.reference || map.raw) continue;
        const raw = rec[key];
        if (raw === undefined || raw === null) continue;
        let v = String(raw).trim();
        if (v === '') continue;
        if (map.date) {
          const d = parseImportDate(v);
          if (d && d !== 'bad') out[map.col] = d;
          continue;
        }
        if (map.digitsOnly) v = v.replace(/\D/g, '');
        if (map.upper) v = v.toUpperCase();
        if (map.number) {
          const n = Number(v);
          if (!Number.isNaN(n)) out[map.col] = n;
          continue;
        }
        out[map.col] = v;
      }
      return out;
    };
    /** BUG_390/509 — raw (non-Prisma) Employee columns: grade / subDept / skill. */
    const rawColumnsOf = (rec: Record<string, string>): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const [key, map] of Object.entries(FIELD_TO_DB)) {
        if (!map.raw) continue;
        const v = String(rec[key] ?? '').trim();
        if (v) out[map.raw] = v;
      }
      return out;
    };
    /** Best-effort raw-SQL write (the columns may not exist on older DBs). */
    const writeRawColumns = async (employeeDbId: string, cols: Record<string, string>): Promise<void> => {
      const keys = Object.keys(cols);
      if (!keys.length) return;
      try {
        const sets = keys.map((k, i) => `"${k}" = $${i + 1}`);
        await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')} WHERE "id" = $${keys.length + 1}`, ...keys.map((k) => cols[k]), employeeDbId);
      } catch (rawErr) {
        console.warn('[bulk-import] raw profile columns update failed (non-fatal):', rawErr);
      }
    };
    const RAW_KEY_OF: Record<string, string> = {};
    for (const [key, m] of Object.entries(FIELD_TO_DB)) if (m.raw) RAW_KEY_OF[m.raw] = key;

    // Field registry (labels → section) for change tracking
    const flatFields = baseFields() as (ImportField & { section: string })[];
    const fieldBy = new Map(flatFields.map((f) => [f.key, f]));

    const EMP_SELECT = {
      id: true, employeeId: true, email: true, firstName: true, lastName: true,
      departmentId: true, designationId: true, branchId: true, reportingManagerId: true,
      leavePolicyId: true, attendancePolicyId: true, salary: true, noticePeriodDays: true,
      dateOfJoining: true, dateOfBirth: true, employeeStatus: true, employeeType: true,
    } as const;
    // Full record read for update-mode rows (current values for the diff)
    const UPDATE_SELECT = {
      ...EMP_SELECT, salutation: true, middleName: true, displayName: true, personalEmail: true, phone: true,
      gender: true, bloodGroup: true, maritalStatus: true, marriageAnniversary: true, nationality: true,
      religion: true, fatherName: true, motherName: true, spouseName: true, childrenCount: true,
      physicallyChallenged: true, languagesKnown: true, address: true, city: true, state: true, zipCode: true,
      country: true, shift: true, workMode: true, costCenter: true, sourceOfHire: true, workPhone: true,
      linkedinUrl: true, variablePayPercentage: true, taxRegime: true, accountHolderName: true, bankName: true,
      accountType: true, bankAccountNo: true, bankIfscCode: true, upiId: true, emergencyContactName: true,
      emergencyContactRelation: true, emergencyContactPhone: true, passportNumber: true, passportExpiry: true,
      panNumber: true, aadhaarNumber: true, department: { select: { name: true } },
      designation: { select: { title: true } }, branch: { select: { name: true } },
      reportingManager: { select: { firstName: true, lastName: true, employeeId: true } },
    } as never;

    let success = 0, created = 0, updated = 0, failed = 0, unchanged = 0, invitationsSent = 0;
    const errors: JsonIssue[] = [];
    const changes: { emp: string; name: string; section: string; field: string; old: string; nu: string; state: string }[] = [];
    // BUG_396/510 — one entry per processed row with the concrete Employee ID
    const imported: { row: number; employeeId: string; name: string; action: 'created' | 'updated' | 'unchanged' }[] = [];
    const credentials: Array<{ row: number; employeeId: string; name: string; email: string; role: string; password: string; emailSent: boolean; emailError?: string }> = [];
    const invitations: Array<{ id: string; name: string; email: string; status: string; sentAt?: string | null; reason?: string }> = [];

    // ── Batch id — resolved BEFORE the row loop (BUG_509) so every audit row
    // written during the import can reference it via requestId. The history
    // record itself is persisted after the loop below.
    const priorBatches = await readBatches(db, tenantId).catch(() => [] as Record<string, unknown>[]);
    const batchId = await nextBatchId(priorBatches);

    // ── BUG_509 — structured audit rows for the employees Edit Log. Written
    // through safeAuditLog (FK-safe: retries without the actor link when the
    // JWT user id does not exist in THIS tenant DB) and never allowed to
    // fail or block the import itself.
    const writeImportAudit = (args: {
      targetEmployeeId?: string | null;
      section?: string | null;
      fieldName?: string | null;
      oldValue?: string | null;
      newValue?: string | null;
    }) => {
      try {
        // Built as a typed variable (not a fresh object literal) so the
        // structured §15 audit fields ride along safeAuditLog's AuditData
        // contract unchanged (audit-safe.ts is not modified).
        const payload: {
          userId?: string | null; action: string; module: string; details?: string | null;
          targetEmployeeId?: string | null; section?: string | null; fieldName?: string | null;
          oldValue?: string | null; newValue?: string | null; requestId?: string | null;
        } = {
          userId: userId || null,
          action: 'bulk_import', // renders as 'Bulk Import' in the Edit Log source column
          module: 'employees',
          targetEmployeeId: args.targetEmployeeId || null,
          section: args.section || null,
          fieldName: args.fieldName || null,
          oldValue: args.oldValue ?? null,
          newValue: args.newValue ?? null,
          requestId: batchId,
        };
        // The db argument is narrowed to the structural type safeAuditLog
        // declares (PrismaClient's generic `create` signature is not
        // assignable to it under strict mode); audit-safe.ts stays untouched.
        void safeAuditLog(
          db as unknown as { auditLog: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> } },
          payload,
        ).catch(() => { /* audit is best-effort */ });
      } catch (auditErr) {
        console.warn('[bulk-import] audit row failed (non-fatal):', auditErr);
      }
    };

    // ── BUG_510 — map raw Prisma failures (unresolved FK, unique constraint)
    // to row-level messages HR can act on instead of driver dumps.
    const friendlyRowError = (err: unknown): string => {
      const e = err as { code?: string; message?: string } | null;
      const msg = e?.message || String(err || 'Unknown error');
      if (e?.code === 'P2003' || /foreign key constraint/i.test(msg)) {
        return 'Required master data is missing for this row — check that the Department, Designation and Work Location named in the file exist in the Company module';
      }
      if (e?.code === 'P2002' || /unique constraint/i.test(msg)) {
        return 'Duplicate record — an employee with the same Employee ID, email or mobile number already exists';
      }
      // Prisma "Argument `departmentId` is missing" (a row that skipped validation) → plain HR text
      if (/argument .*?(missing|required)|missing required/i.test(msg)) {
        return 'Required master data is missing for this row — Department, Designation, Branch / Work Location and Date of Joining must be filled for a new employee';
      }
      return msg;
    };

    // ── Add Employee parity ("Keep the code-series pointer in sync"): when a
    // typed / legacy code belongs to one of the tenant's series, advance that
    // series' lastIssuedNumber so Employee Settings never shows an
    // already-issued code as "next". Best-effort, never fatal.
    const syncSeriesPointer = async (code: string): Promise<void> => {
      try {
        const rows = await db.employeeCodeSeries.findMany({ where: { tenantId } }).catch(() => [] as { id: string; prefix: string | null; separator: string | null; lastIssuedNumber: number | null }[]);
        for (const s of rows || []) {
          if (!s?.prefix || !code.startsWith(s.prefix)) continue;
          const sep = s.separator || '-';
          const rest = code.slice(s.prefix.length);
          if (sep && !rest.startsWith(sep)) continue;
          const m = rest.match(/(\d+)\s*$/);
          if (!m) continue;
          const num = parseInt(m[1], 10);
          if (Number.isFinite(num) && num > (s.lastIssuedNumber ?? 0)) {
            await db.employeeCodeSeries.update({ where: { id: s.id }, data: { lastIssuedNumber: num, lastIssuedCode: code } }).catch(() => null);
          }
        }
      } catch { /* pointer sync is best-effort */ }
    };

    // ── BUG_399/402 — invitation for a freshly created login account ──
    // Full lifecycle (token + invitation_sent + shared template email); the
    // invite is counted ONLY when a provider really delivered it.
    const inviteNewAccount = async (args: {
      row: number; employeeId: string; employeeDbId: string | null; name: string;
      firstName: string; lastName: string; loginEmail: string; password?: string | null; role: string;
    }) => {
      if (!wantInvite) {
        if (args.password) credentials.push({ row: args.row, employeeId: args.employeeId, name: args.name, email: args.loginEmail, role: args.role, password: args.password, emailSent: false, emailError: explicitInvite === false ? 'Not sent — "Create employee records only" was selected for this import' : 'Not sent — Auto invite is OFF in Employee Settings → Bulk Operations' });
        return;
      }
      if (args.password) credentials.push({ row: args.row, employeeId: args.employeeId, name: args.name, email: args.loginEmail, role: args.role, password: args.password, emailSent: false });
      if (!args.employeeDbId) return;
      const username = usernameFormat === 'Employee Code' && args.employeeId ? args.employeeId : args.loginEmail;
      const sent = await dispatchEmployeeInvitation({
        db,
        tenantId,
        employeeDbId: args.employeeDbId,
        employeeId: args.employeeId,
        firstName: args.firstName,
        lastName: args.lastName,
        username,
        loginEmail: args.loginEmail,
        tempPassword: args.password || null, // autoCreate=false → link-only invitation
        origin: new URL(req.url).origin,
        expiryDays: inviteExpiryDays,
        tempValidity,
        sections: inviteSections,
        sentById: userId,
        sentByName: null,
        reason: 'Onboarding invitation sent from Bulk Import',
      });
      if (sent?.emailSent) {
        invitationsSent++;
        if (credentials.length && credentials[credentials.length - 1].employeeId === args.employeeId) credentials[credentials.length - 1].emailSent = true;
        invitations.push({ id: args.employeeId, name: args.name, email: args.loginEmail, status: 'Sent', sentAt: new Date().toISOString() });
      } else {
        const reason = sent?.emailError || 'Invitation could not be created — credentials returned to the importer';
        if (credentials.length && credentials[credentials.length - 1].employeeId === args.employeeId) credentials[credentials.length - 1].emailError = reason;
        invitations.push({ id: args.employeeId, name: args.name, email: args.loginEmail, status: 'Failed', sentAt: null, reason });
      }
    };

    // Employee accounts are created with a temporary password that follows
    // the Login & Security policy when the settings are available.
    const policyPassword = (): string => {
      try {
        if (empRules?.loginSecurity) return generatePolicyPassword(empRules.loginSecurity);
      } catch { /* fall through */ }
      return Math.random().toString(36).slice(-7) + Math.random().toString(36).slice(-3).toUpperCase() + '!1A';
    };

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const rowIndex = Number(rec.__row || i + 1);
      const nameStr = `${rec.firstName || ''} ${rec.lastName || ''}`.trim() || `Row ${rowIndex}`;
      try {
        // ── Update mode (BUG_507): the record is loaded FIRST — a reference
        // whose file value equals the record's current readable value is
        // UNCHANGED and must not be re-resolved against the active masters
        // (the record may sit on an inactive / legacy master that the export
        // still names, and the file must upload without errors). ──
        const existing = mode === 'update'
          ? await db.employee.findUnique({ where: { employeeId: normalizeEmployeeIdCell(rec.employeeId) }, select: UPDATE_SELECT }).catch(() => null)
          : null;
        const cur = existing as unknown as Record<string, unknown> | null;
        const sameText = (a: unknown, b: unknown) => normFull(String(a ?? '')) === normFull(String(b ?? ''));
        const currentManagerText = () => {
          const rm = cur?.reportingManager as { firstName?: string; lastName?: string; employeeId?: string } | null | undefined;
          return rm ? `${rm.firstName || ''} ${rm.lastName || ''} (${rm.employeeId || ''})`.trim() : '';
        };
        const unchangedRef = (key: 'department' | 'designation' | 'workLocation' | 'reportingManager'): boolean => {
          if (!cur) return false;
          if (key === 'department') return sameText((cur.department as { name?: string } | null | undefined)?.name, rec.department);
          if (key === 'designation') return sameText((cur.designation as { title?: string } | null | undefined)?.title, rec.designation);
          if (key === 'workLocation') return sameText((cur.branch as { name?: string } | null | undefined)?.name, rec.workLocation);
          return sameText(currentManagerText(), rec.reportingManager);
        };
        // ── Resolve references from the row ──
        // BUG_512 — the 'Legal Entity' column is gone from the import
        // registry: every row imports into the default company resolved
        // above (the importing admin's own company, else the tenant's
        // first). No per-row company override.
        const departmentId = rec.department ? normMatch(deptList, rec.department) : null;
        let designationId = rec.designation ? normMatch(desigList, rec.designation) : null;
        if (designationId && departmentId) {
          const d = designations.find((x) => x.id === designationId);
          if (d && d.departmentId !== departmentId) {
            // designation exists but belongs to another department — look for
            // the same title under the row's department, else leave unmapped
            const alt = designations.find((x) => x.departmentId === departmentId && normFull(x.title) === normFull(rec.designation));
            designationId = alt?.id ?? null;
          }
        }
        const branchId = rec.workLocation ? normMatch(branchList, rec.workLocation) : null;
        const managerId = rec.reportingManager ? resolveManager(rec.reportingManager) : null;
        const leavePolicyId = rec.leavePolicy ? normMatch(leavePolicyList, rec.leavePolicy) : null;
        const attendancePolicyId = rec.attendancePolicy ? normMatch(attendancePolicyList, rec.attendancePolicy) : null;
        // BUG_510/511 — an unresolved reference FAILS the row with one clear
        // message (it used to be pushed as an extra error while the row still
        // imported, which inflated the error count past the row count).
        if (rec.reportingManager && !managerId && !unchangedRef('reportingManager')) {
          throw new Error(`Reporting manager "${rec.reportingManager}" not found — use "Name (Employee ID)" from the downloaded existing-employee file`);
        }
        // BUG_510 — Employee.departmentId / designationId are NOT NULL, so an
        // unresolved reference must FAIL the row with a clear message — never
        // a raw Prisma FK error from the create/update below.
        if (rec.department && !departmentId && !unchangedRef('department')) {
          throw new Error(`Department "${rec.department}" not found in the Company module`);
        }
        if (rec.designation && !designationId && !unchangedRef('designation')) {
          throw new Error(`Designation "${rec.designation}" not found in the Company module`);
        }
        if (rec.workLocation && !branchId && !unchangedRef('workLocation')) {
          throw new Error(`Branch / Work Location "${rec.workLocation}" not found in the Company module`);
        }
        if (rec.leavePolicy && !leavePolicyId) {
          throw new Error(`Leave Policy "${rec.leavePolicy}" not found`);
        }
        if (rec.attendancePolicy && !attendancePolicyId) {
          throw new Error(`Attendance Policy "${rec.attendancePolicy}" not found`);
        }

        // BUG_397/499 parity — the company (official) email is OPTIONAL like
        // Add Employee's "Company Email ID": the Employee.email column and the
        // login fall back to the personal email when it is blank.
        const officialEmail = String(rec.officialEmail || '').trim();
        const personalEmail = String(rec.personalEmail || '').trim();
        const officialColumn = officialEmail || personalEmail;
        // BUG_400 parity — the LOGIN account is keyed by the personal email
        // first (official as fallback), exactly like New Joiners → Send Invites.
        const loginEmail = personalEmail || officialEmail;
        const dateOfJoining = parseImportDate(rec.doj);
        // BUG_507 — mandatory hard throws apply to NEW mode only. In update
        // mode the Employee ID is the match key and a blank cell means "keep
        // the current value" (mirrors the mode-aware validate step), so a
        // sparse row must not fail on fields the file does not carry.
        if (mode === 'new') {
          if (!personalEmail) throw new Error('Personal Email is mandatory');
          if (!rec.firstName || !rec.lastName) throw new Error('First Name and Last Name are mandatory');
          if (!dateOfJoining || dateOfJoining === 'bad') throw new Error('Date of Joining is mandatory and must be a valid date');
        } else {
          if (rec.firstName && !rec.lastName) throw new Error('Last Name is required when First Name is provided');
          if (dateOfJoining === 'bad') throw new Error('Date of Joining must be a valid date');
        }
        // BUG_629 — invalid / test email domains (.example, .test, …) and
        // malformed addresses are rejected at commit time as well (the
        // Validate step flags them, but "validate first" can be OFF).
        // NEW mode only: an Update-mode row re-exports the STORED (possibly
        // legacy .example) address, and blank / unchanged cells must never
        // block the update of other fields.
        if (mode === 'new') {
          if (personalEmail) {
            const peErr = validateEmail(personalEmail);
            if (!peErr.valid) throw new Error(`Personal Email: ${peErr.error}`);
          }
          if (officialEmail) {
            const oeErr = validateEmail(officialEmail);
            if (!oeErr.valid) throw new Error(`Company Email ID: ${oeErr.error}`);
          }
        }

        // ── Direct column values (verified Employee columns only) ──
        const empData: Record<string, unknown> = directColumnsOf(rec);

        // IDs resolved from names — written after the loop above so they win
        if (departmentId) empData.departmentId = departmentId;
        if (designationId) empData.designationId = designationId;
        if (branchId) empData.branchId = branchId;
        if (managerId) empData.reportingManagerId = managerId;
        if (leavePolicyId) empData.leavePolicyId = leavePolicyId;
        if (attendancePolicyId) empData.attendancePolicyId = attendancePolicyId;
        if (companyId) empData.companyId = companyId;
        empData.dateOfJoining = dateOfJoining instanceof Date ? dateOfJoining : new Date();
        if (officialColumn) empData.email = officialColumn;
        if (rec.personalEmail) empData.personalEmail = personalEmail;
        if (rec.firstName) empData.firstName = rec.firstName.trim();
        if (rec.lastName) empData.lastName = rec.lastName.trim();
        // Employment type normalised to the DB vocabulary
        const empTypeRaw = rec.employmentType || rec.employeeType || '';
        const empTypeKey = employeeTypeToDb(empTypeRaw);
        if (empTypeRaw) empData.employeeType = empTypeKey;

        // BUG_512 — 'Employment Status' is a banned import column and is no
        // longer read from the file: employeeStatus is derived server-side
        // from Employee Configuration → Probation & Notice (below).

        // ── Probation & Notice — dynamic assignment from Employee Configuration ──
        const pn = empRules?.probationNotice;
        const noticeRow = pn ? probationForType(pn, empTypeRaw) : null;
        const probExempt = /intern|trainee|contract|consultant/i.test(String(empTypeRaw));
        const dojDate = dateOfJoining instanceof Date ? dateOfJoining : new Date(String(dateOfJoining));
        if (pn?.probEnabled && noticeRow && Number(noticeRow.noticeAfter) > 0 && blankStr(rec.noticePeriod)) {
          empData.noticePeriodDays = Number(noticeRow.noticeAfter);
        }
        // Probation end (confirmation) date = DOJ + configured probation months
        // for the employment type (Employee Configuration → Probation & Notice).
        // NOT an Employee column — it drives the auto-created probation review
        // below, exactly like Add Employee.
        let probationEndLocal: Date | null = null;
        const willBeProbation = !!(
          pn && pn.probEnabled && noticeRow && Number(noticeRow.probationMonths) > 0 &&
          !probExempt
        );
        if (pn?.probEnabled && noticeRow && Number(noticeRow.probationMonths) > 0 && !probExempt) {
          const d = new Date(dojDate);
          d.setMonth(d.getMonth() + Number(noticeRow.probationMonths));
          probationEndLocal = d;
        }
        if (willBeProbation) empData.employeeStatus = 'probation';
        else empData.employeeStatus = 'confirmed';

        const roleKey = resolveRoleKey(rec.employeeRole);
        const rawCols = rawColumnsOf(rec);

        // ── Mode-specific write ──
        if (mode === 'new') {
          // BUG_456 — mobile number must be unique (digits only): inside this
          // batch and against existing employees, exactly like Add Employee.
          const mobileDigits = String(rec.mobile || '').replace(/\D/g, '');
          if (mobileDigits) {
            if (seenPhonesInBatch.has(mobileDigits)) throw new Error(`Mobile number "${String(rec.mobile || '').trim()}" is used by another row in this file`);
            if (existingPhones.has(mobileDigits)) throw new Error('Mobile number already exists');
            seenPhonesInBatch.add(mobileDigits);
          }

          // Employee ID: the provided one, else auto-generated from the
          // Settings series (config-driven, exactly like Add Employee).
          // BUG_395/396 — "Auto" / "Automatic" / "System generated" counts as
          // blank: the series assigns the next code, never the literal text.
          // BUG_399 — blank cells auto-generate only while Bulk Operations →
          // "Auto-generate employee codes for blank rows" is ON; a TYPED id is
          // kept as typed (uniqueness-checked) — Employee Code's "Allow manual
          // override" is reported as a warning by the Validate step (BUG_395),
          // never a blocker here.
          let employeeId = normalizeEmployeeIdCell(rec.employeeId);
          if (!employeeId && !autoCodes) throw new Error(`${AUTO_CODES_OFF_ERROR}. ${AUTO_CODES_OFF_FIX}`);
          // The series composer inserts the department CODE (e.g. "SD") when the
          // series has "Include Department Code" ON — the same value Add Employee passes.
          let deptCode: string | null = null;
          if (departmentId) {
            const dep = departments.find((d) => d.id === departmentId);
            deptCode = dep?.code || (dep?.name ? String(dep.name).slice(0, 3).toUpperCase() : null);
          }
          let gen: CodeGenResult | null = null;
          if (employeeId) {
            const dup = await db.employee.findUnique({ where: { employeeId } }).catch(() => null);
            if (dup) throw new Error(`Employee ID "${employeeId}" is already in use`);
            // typed / legacy code that belongs to a series → keep its pointer in sync
            await syncSeriesPointer(employeeId);
          } else {
            // BUG_395/396 + BUG_432 — generate from the configured Employee Code
            // series (same engine as Add Employee). The old path called the
            // legacy MARQ generator whose settings key is never written, so
            // imported joiners got MARQ-00X codes outside any configured series.
            try {
              gen = await nextEmployeeCode(db, tenantId, {
                employmentType: empTypeKey || null,
                departmentCode: deptCode,
              });
            } catch { /* fall through to the legacy generator */ }
            employeeId = gen?.code || await generateEmployeeId(db, {
              employmentType: empTypeKey,
              departmentName: rec.department || null,
              companyName: companyMaster.find((c) => c.id === companyId)?.name || null,
              tenantId,
            });
            if (gen?.code) console.log(`[Import] code from series "${gen.seriesName}": ${gen.code}`);
          }
          empData.employeeId = employeeId;
          empData.status = 'active';

          // Login account options (BUG_399/401/402 — Add Employee / Send Invite parity):
          // personal-email login, Employee Role column, policy temp password,
          // must-change at first login, tenant-verified tenantId.
          const account = autoCreateAccounts
            ? { loginEmail, role: roleKey, tempPassword: policyPassword(), mustChangePassword: true }
            : null;
          const res = await upsertEmployee(
            { db, tenantId, defaultCompanyId: companyId as string, companyMaster, origin: new URL(req.url).origin },
            { ...empData, employeeId },
            account,
          );
          if (res.created) created++; else updated++;
          success++;
          imported.push({ row: rowIndex, employeeId, name: nameStr, action: res.created ? 'created' : 'updated' });
          if (res.created) {
            // BUG_509 — one 'Employee Created' audit row per new hire (Edit Log),
            // linked to this batch via requestId. Best-effort, never fatal.
            writeImportAudit({
              targetEmployeeId: res.employeeDbId,
              section: 'Profile',
              fieldName: 'Employee Created',
              oldValue: '',
              newValue: employeeId,
            });
          }
          if (res.employeeDbId) await writeRawColumns(res.employeeDbId, rawCols);
          // BUG_399/402 — the welcome mail is no longer an unconditional inline
          // email: it follows the HR's "send invitations" choice (or Bulk
          // Operations → Auto invite), goes through the shared invitation
          // template with a token onboarding link, creates the EmployeeInvitation
          // row + lifecycle transition, and only counts when delivery really
          // succeeded.
          if (res.created) {
            const [first = '', ...rest] = nameStr.split(' ');
            await inviteNewAccount({
              row: rowIndex, employeeId, employeeDbId: res.employeeDbId, name: nameStr,
              firstName: rec.firstName?.trim() || first, lastName: rec.lastName?.trim() || rest.join(' '),
              loginEmail, password: res.credentials?.password || null, role: res.credentials?.role || roleKey,
            });
          }

          // ── Related-table writers (education / experience / dependents) ──
          if (res.created) {
            const empRow = await db.employee.findUnique({ where: { employeeId }, select: { id: true } });
            const empDbId = empRow?.id;
            if (empDbId) {
              const q = qualificationFor(rec);
              if (q) await db.qualification.create({ data: { ...q, employeeId: empDbId } }).catch(() => null);
              const x = experienceFor(rec);
              if (x) await db.experience.create({ data: { ...x, employeeId: empDbId } }).catch(() => null);
              const dep = dependentFor(rec);
              if (dep) await db.dependent.create({ data: { ...dep, employeeId: empDbId } }).catch(() => null);

              // ── Auto-create the probation review (Add Employee parity) ──
              // Employee Configuration → Probation & Notice drives both the
              // employeeStatus above and this review; intern/trainee/contract/
              // consultant types are exempt from probation.
              if (willBeProbation && probationEndLocal) {
                try {
                  const startD = new Date(dojDate);
                  const months = Math.round((probationEndLocal.getTime() - startD.getTime()) / (1000 * 60 * 60 * 24 * 30));
                  const probationData = JSON.stringify({
                    probationStartDate: startD.toISOString().split('T')[0],
                    probationEndDate: probationEndLocal.toISOString().split('T')[0],
                    probationPeriod: months || 6,
                    extensionPeriod: 0,
                    performanceRating: 0,
                    reviewComments: 'Auto-created from Bulk Import. Employee status: Probation.',
                    kpiStatus: 'pending',
                    decision: 'pending',
                    effectiveDate: probationEndLocal.toISOString().split('T')[0],
                    confirmationLetter: null,
                    autoCreated: true,
                    workflowStage: 'hr_review',
                    hrActionDate: null,
                    mdActionDate: null,
                    alertSent10Day: false, alertSent3Day: false, alertSent1Day: false, alertSentOverdue: false,
                  });
                  await db.performanceReview.create({
                    data: {
                      employeeId: empDbId,
                      reviewCycle: 'Probation',
                      reviewPeriod: `Probation (${months || 6} months)`,
                      reviewerId: userId || null,
                      rating: 0,
                      overallRating: 0,
                      comments: probationData,
                      strengths: null,
                      improvements: null,
                      status: 'pending',
                      reviewDate: probationEndLocal,
                    },
                  });
                } catch (probErr) {
                  console.warn('[bulk-import] probation review creation failed (non-fatal):', probErr);
                }
              }
            }
          }
        } else {
          // ── UPDATE mode (BUG_507/509) — match by Employee ID, write CHANGED
          // fields only. The Employee ID on the file is the real code from the
          // export (whatever series issued it) — never format-checked.
          const employeeId = normalizeEmployeeIdCell(rec.employeeId);
          if (!employeeId) throw new Error('Employee ID is required in update mode — it identifies the record to update');
          // (the record was loaded at the top of the row — BUG_507)
          if (!existing) throw new Error(`Employee "${employeeId}" not found in HRMS`);
          const ex = existing as unknown as Record<string, unknown>;
          const exDbId = (existing as unknown as { id: string }).id;
          // current raw columns (grade / sub department / skill)
          let exRaw: Record<string, string> = {};
          try {
            const rawRows = await db.$queryRawUnsafe<Array<{ id: string; grade: string | null; subDept: string | null; skill: string | null }>>(
              `SELECT id, "grade", "subDept", "skill" FROM "Employee" WHERE id = $1`, exDbId,
            );
            if (rawRows?.[0]) exRaw = { grade: rawRows[0].grade || '', subDept: rawRows[0].subDept || '', skill: rawRows[0].skill || '' };
          } catch { /* raw columns may not exist — diff as blank */ }

          // BUG_509 — remember where this row's change entries start so the
          // audit rows below are written ONLY for the changes this row really
          // applied (never for rows that fail later).
          const changeStart = changes.length;
          const data: Record<string, unknown> = {};
          for (const [key, map] of Object.entries(FIELD_TO_DB)) {
            if (!map.col || key === 'employeeId') continue;
            // BUG_507/509 — reference columns (departmentId / designationId /
            // branchId / reportingManagerId / policy ids) hold ids, never
            // text: they are resolved from names below. The old loop wrote the
            // raw sheet text into them when the value had not changed, so every
            // unchanged exported row failed with a foreign-key error and NO
            // employee was ever updated.
            if (map.reference) continue;
            const raw = rec[key];
            if (raw === undefined || String(raw).trim() === '') continue; // blanks keep current value
            let v = String(raw).trim();
            if (map.date) {
              const d = parseImportDate(v);
              if (d && d !== 'bad') {
                const oldD = ex[map.col] ? new Date(ex[map.col] as string | Date) : null;
                const same = oldD && d.getUTCFullYear() === oldD.getFullYear() && d.getUTCMonth() === oldD.getMonth() && d.getUTCDate() === oldD.getDate();
                if (!same) {
                  data[map.col] = d;
                  const f = fieldBy.get(key);
                  changes.push({ emp: employeeId, name: nameStr, section: f?.section || '', field: f?.label || key, old: oldD ? fmtImportDate(oldD) : '', nu: fmtImportDate(d), state: 'Applied' });
                }
              }
              continue;
            }
            if (map.digitsOnly) v = v.replace(/\D/g, '');
            if (map.upper) v = v.toUpperCase();
            if (map.number) {
              const n = Number(v);
              if (!Number.isNaN(n) && Number(ex[map.col]) !== n) {
                data[map.col] = n;
                const f = fieldBy.get(key);
                changes.push({ emp: employeeId, name: nameStr, section: f?.section || '', field: f?.label || key, old: ex[map.col] == null ? '' : String(ex[map.col]), nu: String(n), state: 'Applied' });
              }
              continue;
            }
            // BUG_507 — the export writes the dropdown label ("Full-time") while
            // the column stores the DB value ("full_time"): compare + save like for like
            const isEmpType = key === 'employeeType';
            if (isEmpType) v = employeeTypeToDb(v);
            const oldStr = ex[map.col] == null ? '' : String(ex[map.col]);
            if (normFull(oldStr) !== normFull(v)) {
              data[map.col] = v;
              const f = fieldBy.get(key);
              changes.push({ emp: employeeId, name: nameStr, section: f?.section || '', field: f?.label || key, old: isEmpType ? employeeTypeToLabel(oldStr) : oldStr, nu: isEmpType ? employeeTypeToLabel(v) : v, state: 'Applied' });
            }
          }
          // BUG_509 — raw columns (grade / sub department / skill): blank keeps the value
          for (const rawCol of Object.keys(rawCols)) {
            const v = rawCols[rawCol];
            if (normFull(exRaw[rawCol] ?? '') !== normFull(v)) {
              const f = fieldBy.get(RAW_KEY_OF[rawCol] || '');
              changes.push({ emp: employeeId, name: nameStr, section: f?.section || 'Employment Information', field: f?.label || rawCol, old: exRaw[rawCol] ?? '', nu: v, state: 'Applied' });
            } else {
              delete rawCols[rawCol];
            }
          }
          // References resolved from names (only real changes are written)
          const refChanges: [string, string, string, unknown, string][] = [
            ['departmentId', 'Department', 'Employment Information', (ex.department as { name?: string } | null)?.name, rec.department],
            ['designationId', 'Designation', 'Employment Information', (ex.designation as { title?: string } | null)?.title, rec.designation],
            ['branchId', 'Branch / Work Location', 'Employment Information', (ex.branch as { name?: string } | null)?.name, rec.workLocation],
          ];
          for (const [idKey, label, section, oldName, newName] of refChanges) {
            const newId = idKey === 'departmentId' ? departmentId : idKey === 'designationId' ? designationId : branchId;
            if (newId && ex[idKey] !== newId) {
              data[idKey] = newId;
              changes.push({ emp: employeeId, name: nameStr, section, field: label, old: String(oldName || ''), nu: String(newName || ''), state: 'Applied' });
            }
          }
          if (managerId && ex.reportingManagerId !== managerId) {
            const rm = ex.reportingManager as { firstName?: string; lastName?: string } | null;
            data.reportingManagerId = managerId;
            changes.push({ emp: employeeId, name: nameStr, section: 'Employment Information', field: 'Reporting Manager', old: `${rm?.firstName || ''} ${rm?.lastName || ''}`.trim(), nu: String(rec.reportingManager || ''), state: 'Applied' });
          }
          // policy assignments (ids resolved from names above)
          const policyChanges: [string, string, string | null, string | undefined][] = [
            ['leavePolicyId', 'Leave Policy', leavePolicyId, rec.leavePolicy],
            ['attendancePolicyId', 'Attendance Policy', attendancePolicyId, rec.attendancePolicy],
          ];
          for (const [idKey, label, newId, newName] of policyChanges) {
            if (newId && ex[idKey] !== newId) {
              data[idKey] = newId;
              changes.push({ emp: employeeId, name: nameStr, section: 'Policies & Assignments', field: label, old: '', nu: String(newName || ''), state: 'Applied' });
            }
          }
          // BUG_512 — the file no longer carries company data ('Legal Entity'
          // column removed), so an update never reassigns the employee's
          // company: the record keeps its current company.

          if (Object.keys(data).length) {
            // Fix: `data` used to sit INSIDE `where` (typo), so Prisma rejected
            // every update-mode row and no import ever changed an employee.
            await db.employee.update({ where: { id: exDbId }, data: data as Parameters<typeof db.employee.update>[0]['data'] });
          }
          if (Object.keys(rawCols).length) await writeRawColumns(exDbId, rawCols);
          if (changes.length > changeStart) {
            updated++;
            // BUG_509 — one structured audit row per applied field change
            // (section/field/old/new), linked to this batch via requestId.
            // safeAuditLog is FK-safe and best-effort — one failing audit row
            // never fails the import or the remaining audit rows.
            for (const ch of changes.slice(changeStart)) {
              writeImportAudit({
                targetEmployeeId: exDbId,
                section: ch.section || 'Import',
                fieldName: ch.field,
                oldValue: ch.old,
                newValue: ch.nu,
              });
            }
          } else {
            // BUG_507 — an exported file re-uploaded unchanged: nothing to write,
            // the row is reported as unchanged (not a failure)
            unchanged++;
          }
          success++;
          imported.push({ row: rowIndex, employeeId, name: nameStr, action: changes.length > changeStart ? 'updated' : 'unchanged' });
        }
      } catch (rowErr: unknown) {
        failed++;
        // BUG_510 — raw Prisma failures are mapped to row-level messages HR
        // can act on (unresolved department / designation / duplicates).
        errors.push({ row: rowIndex, employeeId: normalizeEmployeeIdCell(rec.employeeId), name: nameStr, field: 'Record', value: '', error: friendlyRowError(rowErr), fix: 'Correct and re-upload this row', type: 'Backend', sev: 'Error' });
      }
    }

    // ── Batch history record ──
    // BUG_510 — recorded for EVERY run (including success === 0 → 'Failed'),
    // with the mode passed through (BUG_511 — Type column). The batch id was
    // generated before the row loop so the BUG_509 audit rows could reference it.
    // Resolve the importing admin's name for the "Uploaded By" column
    let importedBy = 'HR Admin';
    try {
      const u = userId ? await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }) : null;
      if (u?.name) importedBy = u.name;
      else if (u?.email) importedBy = u.email.split('@')[0];
    } catch { /* display-only */ }
    const status = success === 0 ? 'Failed' : failed ? 'Completed with errors' : 'Completed';
    const batch = {
      id: batchId, file: fileName, mode, by: importedBy, at: new Date().toISOString(),
      total: records.length, success, failed, updated, created,
      skipped: unchanged, warnings: 0, duplicates: 0, invites: invitationsSent, status,
      errors: errors.slice(0, 500), changes: changes.slice(0, 500), invitations: invitations.slice(0, 500),
    };
    try {
      await recordBatch(db, tenantId, batch);
    } catch (histErr) {
      console.warn('[bulk-import] failed to record batch history (non-fatal):', histErr);
    }

    return NextResponse.json(
      {
        batchId,
        mode,
        success,
        created,
        updated,
        unchanged,
        failed,
        total: records.length,
        errors,
        imported,
        credentials,
        invitations,
        changes,
        companyId,
        companyName: companyMaster.find((c) => c.id === companyId)?.name || null,
        // BUG_399/402 — tells the UI whether invitations were allowed to go
        // out (the HR's Import-step choice, else Employee Settings → Bulk
        // Operations → Auto invite) and how many were really delivered
        // (never counted on a sandbox / failed send).
        autoInvite: wantInvite,
        inviteSource: explicitInvite !== null ? 'request' : 'settings',
        invitesSent: invitationsSent,
      },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[Bulk Import JSON] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}

// Related-table row builders (education / experience / dependents)
function qualificationFor(rec: Record<string, string>): { degree: string; institution: string; year: number; percentage?: number } | null {
  const degree = String(rec.qualification || '').trim();
  const institution = String(rec.institute || '').trim();
  const year = Number(rec.yearOfPassing || 0);
  if (!degree && !institution) return null;
  const pct = Number(rec.score || 0);
  return {
    degree: degree || '—',
    institution: institution || '—',
    year: Number.isFinite(year) && year > 1900 ? year : new Date().getFullYear(),
    ...(Number.isFinite(pct) && pct > 0 ? { percentage: pct } : {}),
  };
}
function experienceFor(rec: Record<string, string>): { company: string; designation: string; startDate: Date; endDate: Date | null } | null {
  const company = String(rec.prevCompany || '').trim();
  const designation = String(rec.prevDesignation || '').trim();
  if (!company && !designation) return null;
  const from = parseImportDate(rec.prevFrom);
  const to = parseImportDate(rec.prevTo);
  return {
    company: company || '—',
    designation: designation || '—',
    startDate: from && from !== 'bad' ? from : new Date(),
    endDate: to && to !== 'bad' ? to : null,
  };
}
function dependentFor(rec: Record<string, string>): { name: string; relation: string; dateOfBirth: Date | null } | null {
  const name = String(rec.dep1Name || '').trim();
  if (!name) return null;
  const dob = parseImportDate(rec.dep1Dob);
  return {
    name,
    relation: String(rec.dep1Relation || 'Other').trim(),
    dateOfBirth: dob && dob !== 'bad' ? dob : null,
  };
}


// ─────────────────────────────────────────────────────────────────────────────
// POST /api/import/bulk   —  FINAL import (called after /api/import/preview)
//
// Company resolution contract (mirrors the review step so what you reviewed is
// exactly what gets imported):
//
//   1. The UI sends `companyId` — the company the reviewer picked in the
//      company selector (defaulted to the logged-in admin's own company; the
//      selector lists ALL companies when the admin belongs to several via
//      EmployeeCompanyMapping — see GET /api/import/companies).
//   2. For every row, the "companyName" column (departments / branches /
//      employees) is MATCHED against the Company Master (Company table of the
//      tenant): exact name → exact code → unique contains. A row whose
//      companyName does not match any Company Master record is SKIPPED with a
//      clear error — nothing is silently reassigned to another company.
//   3. Rows without a companyName column import into the selected company.
//
// Re-runs are idempotent: employees are upserted by employeeId (existing
// records are UPDATED, not duplicated), and departments / designations /
// branches are upserted by name within their company.
//
// NOTE: all row processors receive the tenant `db` client explicitly — they
// used to reference a module-level `db` that never existed (ReferenceError at
// runtime for every row), which is fixed by the ctx threading below.
// ─────────────────────────────────────────────────────────────────────────────

// ── Module column definitions ──────────────────────────────────────────────

interface ColumnDef {
  key: string;
  required: boolean;
  type?: 'string' | 'number' | 'date' | 'boolean';
}

const MODULE_COLUMNS: Record<string, ColumnDef[]> = {
  employees: [
    { key: 'employeeId', required: true },
    { key: 'firstName', required: true },
    { key: 'lastName', required: true },
    { key: 'email', required: true },
    { key: 'phone', required: false },
    { key: 'dateOfJoining', required: false, type: 'date' },
    { key: 'dateOfBirth', required: false, type: 'date' },
    { key: 'gender', required: false },
    { key: 'maritalStatus', required: false },
    { key: 'nationality', required: false },
    { key: 'address', required: false },
    { key: 'city', required: false },
    { key: 'state', required: false },
    { key: 'zipCode', required: false },
    { key: 'country', required: false },
    { key: 'bloodGroup', required: false },
    { key: 'bankName', required: false },
    { key: 'bankAccountNo', required: false },
    { key: 'bankIfscCode', required: false },
    { key: 'panNumber', required: false },
    { key: 'aadhaarNumber', required: false },
    { key: 'salary', required: false, type: 'number' },
    { key: 'salaryCurrency', required: false },
    { key: 'departmentName', required: false },
    { key: 'designationTitle', required: false },
    { key: 'companyName', required: false },
    { key: 'role', required: false },
    { key: 'isManagement', required: false, type: 'boolean' },
  ],
  departments: [
    { key: 'name', required: true },
    { key: 'code', required: true },
    { key: 'companyId', required: false },
    { key: 'companyName', required: false },
  ],
  designations: [
    { key: 'title', required: true },
    { key: 'departmentName', required: false },
    { key: 'grade', required: false },
    { key: 'level', required: false, type: 'number' },
    { key: 'minSalary', required: false, type: 'number' },
    { key: 'maxSalary', required: false, type: 'number' },
  ],
  branches: [
    { key: 'name', required: true },
    { key: 'code', required: true },
    { key: 'companyName', required: false },
    { key: 'city', required: false },
    { key: 'state', required: false },
    { key: 'country', required: false },
    { key: 'isHeadOffice', required: false, type: 'boolean' },
  ],
  'leave-types': [
    { key: 'name', required: true },
    { key: 'code', required: true },
    { key: 'defaultDays', required: false, type: 'number' },
    { key: 'isPaid', required: false, type: 'boolean' },
    { key: 'carryForward', required: false, type: 'boolean' },
    { key: 'maxCarryForwardDays', required: false, type: 'number' },
  ],
  'salary-structures': [
    { key: 'name', required: true },
    { key: 'description', required: false },
    { key: 'isActive', required: false, type: 'boolean' },
  ],
};

const VALID_MODULES = Object.keys(MODULE_COLUMNS);

// ── Helpers ────────────────────────────────────────────────────────────────

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

function parseBoolean(val: unknown): boolean | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const s = String(val).toLowerCase().trim();
  if (['true', '1', 'yes', 'y'].includes(s)) return true;
  if (['false', '0', 'no', 'n'].includes(s)) return false;
  return undefined;
}

function parseDate(val: unknown): Date | undefined {
  if (!val) return undefined;
  if (val instanceof Date) return val;
  const s = String(val).trim();
  if (!s) return undefined;
  // Try YYYY-MM-DD
  const match = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (!isNaN(d.getTime())) return d;
  }
  // Fallback to native parse
  const d = new Date(s);
  if (!isNaN(d.getTime())) return d;
  return undefined;
}

function parseNumber(val: unknown): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return isNaN(n) ? undefined : n;
}

function getCellValue(row: Record<string, unknown>, key: string): unknown {
  // Try exact key first, then case-insensitive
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

// ── Shared import context (db + tenant scope + Company Master) ─────────────

interface MasterCompany {
  id: string;
  name: string;
  code: string | null;
  status: string;
}

interface ImportCtx {
  db: Awaited<ReturnType<typeof getDb>>;
  tenantId: string;
  defaultCompanyId: string;
  companyMaster: MasterCompany[];
  /** Request origin — used to build the login link in welcome emails. */
  origin: string;
}

interface ImportCredentials {
  row: number;
  employeeId: string;
  name: string;
  email: string;
  role: string;
  password: string;
  emailSent: boolean;
  emailError?: string;
}

// Company Master matching — same algorithm as the review step
// (POST /api/import/preview) so the review result and the import agree.
function matchCompanyMaster(ctx: ImportCtx, raw: string): MasterCompany | null {
  const q = norm(raw);
  if (!q) return null;
  const exact = ctx.companyMaster.find((c) => norm(c.name) === q);
  if (exact) return exact;
  const byCode = ctx.companyMaster.find((c) => c.code && norm(c.code) === q);
  if (byCode) return byCode;
  const contains = ctx.companyMaster.filter((c) => norm(c.name).includes(q) || q.includes(norm(c.name)));
  if (contains.length === 1) return contains[0];
  return null;
}

// ── Lookups (db passed explicitly — do NOT close over a module-level client) ──

async function findDepartmentByName(ctx: ImportCtx, name: string, companyId: string): Promise<string | null> {
  const dept = await ctx.db.department.findFirst({
    where: {
      companyId,
      OR: [
        { name: { equals: name, mode: 'insensitive' } },
        { code: { equals: name, mode: 'insensitive' } },
      ],
    },
  });
  return dept?.id ?? null;
}

async function findDesignationByTitle(ctx: ImportCtx, title: string, departmentId?: string): Promise<string | null> {
  const where: Record<string, unknown> = {
    title: { equals: title, mode: 'insensitive' },
  };
  if (departmentId) where.departmentId = departmentId;
  const desig = await ctx.db.designation.findFirst({ where });
  return desig?.id ?? null;
}

// ── Row processors ─────────────────────────────────────────────────────────

async function processEmployeeRow(
  ctx: ImportCtx,
  row: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; error?: string; companyId?: string }> {
  const employeeId = getStringVal(row, 'employeeId');
  const firstName = getStringVal(row, 'firstName');
  const lastName = getStringVal(row, 'lastName');
  const email = getStringVal(row, 'email');

  if (!employeeId || !firstName || !lastName || !email) {
    return { error: `Missing required fields: employeeId="${employeeId}", firstName="${firstName}", lastName="${lastName}", email="${email}"` };
  }

  // ── Company resolution: companyName column → Company Master ──
  let companyId = ctx.defaultCompanyId;
  const companyNameRaw = getStringVal(row, 'companyName');
  if (companyNameRaw) {
    const matched = matchCompanyMaster(ctx, companyNameRaw);
    if (!matched) {
      return { error: `Company "${companyNameRaw}" not found in Company Master` };
    }
    companyId = matched.id;
  }

  // Look up department
  let departmentId: string | undefined;
  const deptName = getStringVal(row, 'departmentName');
  if (deptName) {
    departmentId = (await findDepartmentByName(ctx, deptName, companyId)) ?? undefined;
  }
  if (!departmentId) {
    // Try to find any department in the company
    const firstDept = await ctx.db.department.findFirst({ where: { companyId } });
    departmentId = firstDept?.id;
  }
  if (!departmentId) {
    return { error: `No department found for company. Specify a valid departmentName.` };
  }

  // Look up designation
  let designationId: string | undefined;
  const desigTitle = getStringVal(row, 'designationTitle');
  if (desigTitle) {
    designationId = (await findDesignationByTitle(ctx, desigTitle, departmentId)) ?? undefined;
  }
  if (!designationId) {
    // Try to find any designation in the department
    const firstDesig = await ctx.db.designation.findFirst({ where: { departmentId } });
    designationId = firstDesig?.id;
  }
  if (!designationId) {
    return { error: `No designation found for department. Specify a valid designationTitle.` };
  }

  const dateOfJoining = parseDate(getCellValue(row, 'dateOfJoining')) ?? new Date();
  const dateOfBirth = parseDate(getCellValue(row, 'dateOfBirth'));
  const salary = parseNumber(getCellValue(row, 'salary'));
  // Task 76: "Is Management" column (true/false/yes/no/1/0) — designates the
  // employee as management so they appear in the Management List page.
  const isManagement = parseBoolean(getCellValue(row, 'isManagement')) ?? false;

  const data: Record<string, unknown> = {
    employeeId,
    firstName,
    lastName,
    email,
    phone: getStringVal(row, 'phone') ?? null,
    departmentId,
    designationId,
    branchId: null,
    companyId,
    dateOfJoining,
    dateOfBirth: dateOfBirth ?? null,
    gender: getStringVal(row, 'gender') ?? null,
    maritalStatus: getStringVal(row, 'maritalStatus') ?? null,
    nationality: getStringVal(row, 'nationality') ?? null,
    address: getStringVal(row, 'address') ?? null,
    city: getStringVal(row, 'city') ?? null,
    state: getStringVal(row, 'state') ?? null,
    zipCode: getStringVal(row, 'zipCode') ?? null,
    country: getStringVal(row, 'country') ?? null,
    bloodGroup: getStringVal(row, 'bloodGroup') ?? null,
    bankName: getStringVal(row, 'bankName') ?? null,
    bankAccountNo: getStringVal(row, 'bankAccountNo') ?? null,
    bankIfscCode: getStringVal(row, 'bankIfscCode') ?? null,
    panNumber: getStringVal(row, 'panNumber') ?? null,
    aadhaarNumber: getStringVal(row, 'aadhaarNumber') ?? null,
    salary: salary ?? null,
    salaryCurrency: getStringVal(row, 'salaryCurrency') ?? 'INR',
    role: getStringVal(row, 'role') || 'employee',
    isManagement,
    status: 'active',
  };

  return { data, companyId };
}

async function processDepartmentRow(
  ctx: ImportCtx,
  row: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; error?: string; companyId?: string }> {
  const name = getStringVal(row, 'name');
  const code = getStringVal(row, 'code');

  if (!name || !code) {
    return { error: `Missing required fields: name="${name}", code="${code}"` };
  }

  // Use provided companyId or match companyName against Company Master
  let resolvedCompanyId = ctx.defaultCompanyId;
  const companyName = getStringVal(row, 'companyName');
  const directCompanyId = getStringVal(row, 'companyId');
  if (directCompanyId) {
    // Only accept a direct companyId that exists in THIS tenant's master list
    const known = ctx.companyMaster.find((c) => c.id === directCompanyId);
    if (!known) {
      return { error: `companyId "${directCompanyId}" does not belong to your tenant's Company Master` };
    }
    resolvedCompanyId = directCompanyId;
  } else if (companyName) {
    const found = matchCompanyMaster(ctx, companyName);
    if (!found) {
      return { error: `Company not found: "${companyName}"` };
    }
    resolvedCompanyId = found.id;
  }

  const data: Record<string, unknown> = {
    name,
    code,
    companyId: resolvedCompanyId,
    status: 'active',
  };

  return { data, companyId: resolvedCompanyId };
}

async function processDesignationRow(
  ctx: ImportCtx,
  row: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; error?: string }> {
  const title = getStringVal(row, 'title');

  if (!title) {
    return { error: `Missing required field: title` };
  }

  // Look up department
  let departmentId: string | undefined;
  const deptName = getStringVal(row, 'departmentName');
  if (deptName) {
    departmentId = (await findDepartmentByName(ctx, deptName, ctx.defaultCompanyId)) ?? undefined;
  }
  if (!departmentId) {
    const firstDept = await ctx.db.department.findFirst({ where: { companyId: ctx.defaultCompanyId } });
    departmentId = firstDept?.id;
  }
  if (!departmentId) {
    return { error: `No department found. Specify a valid departmentName.` };
  }

  const level = parseNumber(getCellValue(row, 'level'));
  const minSalary = parseNumber(getCellValue(row, 'minSalary'));
  const maxSalary = parseNumber(getCellValue(row, 'maxSalary'));

  const data: Record<string, unknown> = {
    title,
    departmentId,
    level: level ?? 1,
    minSalary: minSalary ?? null,
    maxSalary: maxSalary ?? null,
    status: 'active',
  };

  return { data };
}

async function processBranchRow(
  ctx: ImportCtx,
  row: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; error?: string; companyId?: string }> {
  const name = getStringVal(row, 'name');
  const code = getStringVal(row, 'code');

  if (!name || !code) {
    return { error: `Missing required fields: name="${name}", code="${code}"` };
  }

  // Resolve companyId via Company Master
  let resolvedCompanyId = ctx.defaultCompanyId;
  const companyName = getStringVal(row, 'companyName');
  if (companyName) {
    const found = matchCompanyMaster(ctx, companyName);
    if (!found) {
      return { error: `Company not found: "${companyName}"` };
    }
    resolvedCompanyId = found.id;
  }

  const isHeadOffice = parseBoolean(getCellValue(row, 'isHeadOffice'));

  const data: Record<string, unknown> = {
    name,
    code,
    companyId: resolvedCompanyId,
    city: getStringVal(row, 'city') ?? null,
    state: getStringVal(row, 'state') ?? null,
    country: getStringVal(row, 'country') ?? null,
    status: 'active',
  };

  // Note: Branch model doesn't have isHeadOffice field in current schema;
  // the value is parsed but not stored.
  void isHeadOffice;

  return { data, companyId: resolvedCompanyId };
}

async function processLeaveTypeRow(
  row: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; error?: string }> {
  const name = getStringVal(row, 'name');
  const code = getStringVal(row, 'code');

  if (!name || !code) {
    return { error: `Missing required fields: name="${name}", code="${code}"` };
  }

  const defaultDays = parseNumber(getCellValue(row, 'defaultDays'));
  const isPaid = parseBoolean(getCellValue(row, 'isPaid'));
  const carryForward = parseBoolean(getCellValue(row, 'carryForward'));
  const maxCarryForwardDays = parseNumber(getCellValue(row, 'maxCarryForwardDays'));

  const data: Record<string, unknown> = {
    name,
    code,
    defaultDays: defaultDays ?? 0,
    isPaid: isPaid ?? true,
    carryForward: carryForward ?? false,
    maxCarryForward: maxCarryForwardDays ?? 0,
    status: 'active',
  };

  return { data };
}

async function processSalaryStructureRow(
  ctx: ImportCtx,
  row: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; error?: string }> {
  const name = getStringVal(row, 'name');

  if (!name) {
    return { error: `Missing required field: name` };
  }

  const isActive = parseBoolean(getCellValue(row, 'isActive'));

  const data: Record<string, unknown> = {
    name,
    companyId: ctx.defaultCompanyId,
    description: getStringVal(row, 'description') ?? null,
    status: isActive === false ? 'inactive' : 'active',
  };

  return { data };
}

// ── Idempotent writers ─────────────────────────────────────────────────────
// Upsert helpers keep re-imports safe: an existing record (matched by the
// same natural keys the review step uses) is UPDATED instead of duplicated.

/**
 * Login-account options for the redesigned JSON flow (BUG_399/401/402 —
 * Add Employee / New Joiners → Send Invites parity):
 *   • loginEmail       — the account is keyed by the personal email first
 *                        (official as fallback), like /api/employees/invite
 *   • role             — tenant role KEY resolved from the "Employee Role"
 *                        column (plain 'employee' when blank / unknown)
 *   • tempPassword     — generated by the caller (Login & Security policy)
 *   • mustChangePassword — the password is temporary → forced change at the
 *                        first login (BUG_352), like the invite routes
 * When `account` is omitted (legacy multipart flow) the account is created
 * under the row's official email with a random password, as before.
 */
interface AccountOptions {
  loginEmail: string;
  role: string;
  tempPassword: string;
  mustChangePassword: boolean;
}

async function upsertEmployee(
  ctx: ImportCtx,
  data: Record<string, unknown>,
  account?: AccountOptions | null,
): Promise<{ created: boolean; employeeDbId: string | null; credentials?: Omit<ImportCredentials, 'row'> }> {
  const db = ctx.db;
  const employeeId = data.employeeId as string;
  const existing = await db.employee.findUnique({ where: { employeeId } });

  const cleanedData = { ...data };
  delete cleanedData.role;
  // JSON flow: account === null means "do not create a login" (BUG_505
  // autoCreate=false); `undefined` is the legacy flow.
  const skipAccount = account === null;
  const acct: AccountOptions | undefined = account || undefined;
  const empRole = acct?.role || (data.role as string) || 'employee';

  let emp;
  let created: boolean;
  if (existing) {
    emp = await db.employee.update({
      where: { id: existing.id },
      data: cleanedData as Parameters<typeof db.employee.update>[0]['data'],
    });
    created = false;
  } else {
    emp = await db.employee.create({ data: cleanedData as Parameters<typeof db.employee.create>[0]['data'] });
    created = true;
  }

  // ── Link / update the User login account (non-critical on failure) ──
  // BUG_399/402 — this function only CREATES the account and returns the fresh
  // credentials; the invitation email itself is sent by the callers (JSON and
  // multipart paths) through the shared invitation lifecycle, following the
  // HR's "send invitations" choice / Bulk Operations → Auto invite.
  let credentials: Omit<ImportCredentials, 'row'> | undefined;
  if (skipAccount) {
    return { created, employeeDbId: (emp as { id?: string } | undefined)?.id || null, credentials };
  }
  try {
    const empEmail = (acct?.loginEmail || data.email || '') as string;

    // ── Role resolution (FIX: the old code wrote the raw sheet text into
    // User.role and matched a Role by NAME across the whole DB, so a "Role"
    // cell like "Admin" handed the new login full admin permissions).
    // Now: the JSON flow passes an already-resolved tenant role KEY (exact key
    // or exact name match among the tenant's active roles, super_admin never
    // granted); the legacy flow normalizes ("HR Admin" → hr_admin) and matches
    // by exact ROLE KEY only — anything else stays a plain self-service
    // 'employee', which the Employees → Settings access rules then govern.
    const wantedKey = empRole.trim().toLowerCase().replace(/\s+/g, '_');
    const roleRecord = await db.role.findFirst({
      where: {
        key: wantedKey,
        OR: [{ tenantId: ctx.tenantId }, { tenantId: null }],
      },
    });
    const resolvedRoleKey = roleRecord?.key || 'employee';

    let userIdForEmployee: string;
    const existingUser = empEmail ? await db.user.findUnique({ where: { email: empEmail } }) : null;
    if (existingUser) {
      // Existing login account: NEVER escalate its role from a sheet cell —
      // role changes belong to the Roles & Permissions UI. No new password is
      // issued for an existing account either (bulk import must not lock out
      // a working login) — so no invitation is produced for it.
      userIdForEmployee = existingUser.id;
    } else {
      // New login account: starts with profileCompleted=false so the FIRST
      // login lands on the "Complete your profile" screen instead of the
      // full HRMS. After completion, access follows the role-based rules
      // stored in EmployeeModuleSetting (Employees → Settings). BUG_352 —
      // a temporary password must be changed at the first login.
      const randomPassword = acct?.tempPassword
        || Math.random().toString(36).slice(-7) + Math.random().toString(36).slice(-3).toUpperCase() + '!1A';
      const hashedPwd = await hashPassword(randomPassword);
      // The User.tenantId FK references the Tenant table in THIS database —
      // verify the JWT tenant exists here before writing it (Add Employee
      // does the same), else the account create fails and no login is made.
      let userTenantId: string | null = ctx.tenantId || null;
      if (userTenantId) {
        const tenantRow = await db.tenant.findUnique({ where: { id: userTenantId }, select: { id: true } }).catch(() => null);
        if (!tenantRow) userTenantId = null;
      }
      const newUser = await db.user.create({
        data: {
          email: empEmail,
          name: `${data.firstName as string} ${data.lastName as string}`,
          role: resolvedRoleKey,
          tenantId: userTenantId,
          password: hashedPwd,
          status: 'active',
          profileCompleted: false,
          ...(acct?.mustChangePassword ? { mustChangePassword: true } : {}),
        },
      });
      userIdForEmployee = newUser.id;

      // Directory "view password" — mirror the plaintext password so the
      // Directory shows the exact credential this imported account logs in
      // with (the credentials block below already hands it to the importer).
      await storeDisplayPassword(db, getPlatformDb(), newUser.id, randomPassword, empEmail).catch(() => null);

      // The credentials are returned to the importing admin even when the
      // invitation email fails — they can always be handed over manually.
      credentials = {
        employeeId,
        name: `${data.firstName as string} ${data.lastName as string}`,
        email: empEmail,
        role: resolvedRoleKey,
        password: randomPassword,
        emailSent: false,
        emailError: 'Not sent yet',
      };
    }
    await db.employee.update({ where: { id: emp.id }, data: { userId: userIdForEmployee } });

    // Ensure an EmployeeCompanyMapping exists for the resolved company
    const empCompanyId = (cleanedData.companyId as string) || null;
    if (empCompanyId) {
      const mapping = await db.employeeCompanyMapping.findFirst({
        where: { employeeId: emp.id, companyId: empCompanyId },
      });
      if (!mapping) {
        await db.employeeCompanyMapping.create({
          data: {
            employeeId: emp.id,
            companyId: empCompanyId,
            employeeCode: cleanedData.employeeId as string,
            departmentId: (cleanedData.departmentId as string) || null,
            designationId: (cleanedData.designationId as string) || null,
            isPrimary: true,
            status: 'active',
            dateOfJoining: (cleanedData.dateOfJoining as Date) || new Date(),
          },
        });
      }
    }

    // Create UserRoleAssignment from the SAME tenant-scoped, key-matched role
    // resolved above (the old code matched by name across ALL tenants here).
    // NEW accounts only: for an existing login the sheet's role cell must not
    // add an extra role assignment either — that would escalate permissions
    // additively. Role changes belong to the Roles & Permissions UI.
    if (roleRecord && !existingUser) {
      const existingAssignment = await db.userRoleAssignment.findFirst({
        where: { userId: userIdForEmployee, roleId: roleRecord.id, companyId: (cleanedData.companyId as string) || null },
      });
      if (!existingAssignment) {
        await db.userRoleAssignment.create({
          data: { userId: userIdForEmployee, roleId: roleRecord.id, companyId: (cleanedData.companyId as string) || null },
        });
      }
    }
  } catch (userErr) {
    console.error('[Bulk Import] Failed to sync User account (non-critical):', userErr);
  }

  return { created, employeeDbId: (emp as { id?: string } | undefined)?.id || null, credentials };
}

async function upsertDepartment(ctx: ImportCtx, data: Record<string, unknown>): Promise<{ created: boolean }> {
  const companyId = data.companyId as string;
  const existing = await ctx.db.department.findFirst({
    where: {
      companyId,
      name: { equals: data.name as string, mode: 'insensitive' },
    },
  });
  if (existing) {
    await ctx.db.department.update({ where: { id: existing.id }, data });
    return { created: false };
  }
  await ctx.db.department.create({ data: data as Parameters<typeof ctx.db.department.create>[0]['data'] });
  return { created: true };
}

async function upsertDesignation(ctx: ImportCtx, data: Record<string, unknown>): Promise<{ created: boolean }> {
  const departmentId = data.departmentId as string;
  const existing = await ctx.db.designation.findFirst({
    where: {
      departmentId,
      title: { equals: data.title as string, mode: 'insensitive' },
    },
  });
  if (existing) {
    await ctx.db.designation.update({ where: { id: existing.id }, data });
    return { created: false };
  }
  await ctx.db.designation.create({ data: data as Parameters<typeof ctx.db.designation.create>[0]['data'] });
  return { created: true };
}

async function upsertBranch(ctx: ImportCtx, data: Record<string, unknown>): Promise<{ created: boolean }> {
  const companyId = data.companyId as string;
  const existing = await ctx.db.branch.findFirst({
    where: {
      companyId,
      name: { equals: data.name as string, mode: 'insensitive' },
    },
  });
  if (existing) {
    await ctx.db.branch.update({ where: { id: existing.id }, data });
    return { created: false };
  }
  await ctx.db.branch.create({ data: data as Parameters<typeof ctx.db.branch.create>[0]['data'] });
  return { created: true };
}

// ── Main POST handler ──────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  // ── NEW: Employees JSON flow (redesigned Bulk Import page) ──
  // application/json payloads carry pre-mapped field-key records from the
  // Upload → Map → Validate steps; legacy modules keep the formData flow.
  const contentType = req.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return runEmployeesJsonImport(req);
  }

  const db = await getDb(req);
  try {
    // ── Auth ──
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

    // ── Parse form data ──
    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const importModule = formData.get('module') as string | null;
    const requestedCompanyId = (formData.get('companyId') as string | null) || null;

    if (!file) {
      return NextResponse.json({ error: 'No file uploaded' }, { status: 400, headers: corsHeaders() });
    }

    if (!importModule || !VALID_MODULES.includes(importModule)) {
      return NextResponse.json(
        { error: `Invalid module. Must be one of: ${VALID_MODULES.join(', ')}` },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ── Validate file extension ──
    const fileName = file.name.toLowerCase();
    if (!fileName.endsWith('.xlsx') && !fileName.endsWith('.xls')) {
      return NextResponse.json(
        { error: 'Invalid file type. Only .xlsx and .xls files are supported.' },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ── Parse Excel ──
    const buffer = Buffer.from(await file.arrayBuffer());
    const workbook = xlsx.read(buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) {
      return NextResponse.json({ error: 'Excel file has no sheets' }, { status: 400, headers: corsHeaders() });
    }
    const worksheet = workbook.Sheets[sheetName];
    const rows: Record<string, unknown>[] = xlsx.utils.sheet_to_json(worksheet, { defval: '' });

    if (rows.length === 0) {
      return NextResponse.json({ error: 'Excel file is empty' }, { status: 400, headers: corsHeaders() });
    }

    // ─── Employee Module rules (Bulk Operations settings — DB-backed) ───
    // The Bulk Import toggle, per-op row limit, file types and duplicate
    // handling configured on Settings → Bulk Operations are enforced here.
    // BUG_399/402 — the same rules also decide whether the legacy flow may
    // auto-send invitations (Bulk Operations → Auto invite).
    let legacyEmpRules: Awaited<ReturnType<typeof getEmpModuleRules>> | null = null;
    try {
      const rules = await getEmpModuleRules(db, tenantId);
      legacyEmpRules = rules;
      const guardErr = bulkImportGuard(rules.bulkOperations, rows.length, fileName.slice(fileName.lastIndexOf('.')));
      if (guardErr) {
        return NextResponse.json({ error: guardErr }, { status: 400, headers: corsHeaders() });
      }
      // duplicateHandling: "Reject entire file" pre-scans for existing records
      // and aborts before touching the DB rows; "Skip duplicate rows" (default)
      // keeps the idempotent per-row upsert behaviour below.
      if (/reject/i.test(rules.bulkOperations.duplicateHandling || '') && importModule === 'employees') {
        const matchOn = /email/i.test(rules.bulkOperations.matchOn || '') ? 'email' : 'employeeId';
        const identifiers = rows
          .map(r => String((r as Record<string, unknown>)[matchOn] ?? '').trim())
          .filter(Boolean);
        if (identifiers.length) {
          const dupFilter = matchOn === 'email' ? { email: { in: identifiers } } : { employeeId: { in: identifiers } };
          const existing = await db.employee.findMany({
            where: dupFilter,
            select: { [matchOn === 'email' ? 'email' : 'employeeId']: true },
            take: identifiers.length + 1,
          });
          if (existing.length) {
            return NextResponse.json(
              { error: `Duplicate handling is "${rules.bulkOperations.duplicateHandling}": ${existing.length} row(s) already exist by ${matchOn}. Import aborted.` },
              { status: 409, headers: corsHeaders() }
            );
          }
        }
      }
    } catch (rulesErr) {
      console.warn('[bulk-import] employee-module rules check failed (non-fatal):', rulesErr);
    }

    // ── Company Master for the tenant ──
    const companyMaster: MasterCompany[] = await db.company.findMany({
      where: { companyGroup: { tenantId } },
      select: { id: true, name: true, code: true, status: true },
      orderBy: { name: 'asc' },
    });

    // ── Resolve the target company ──
    // 1) the company the reviewer picked in the UI (validated against the
    //    Company Master) → 2) the logged-in admin's own employee company →
    //    3) the first company of the tenant.
    let companyId: string | null = null;
    if (requestedCompanyId) {
      const known = companyMaster.find((c) => c.id === requestedCompanyId);
      if (!known) {
        return NextResponse.json(
          { error: 'The selected company does not belong to your tenant (Company Master mismatch).' },
          { status: 400, headers: corsHeaders() }
        );
      }
      companyId = known.id;
    }
    if (!companyId && userId) {
      const user = await db.user.findUnique({
        where: { id: userId },
        include: { employee: { select: { companyId: true } } },
      });
      if (user?.employee?.companyId) {
        companyId = user.employee.companyId;
      }
    }
    if (!companyId) {
      companyId = companyMaster[0]?.id ?? null;
    }

    if (!companyId && importModule !== 'leave-types') {
      return NextResponse.json(
        { error: 'No company found for your tenant. Please create a company first.' },
        { status: 400, headers: corsHeaders() }
      );
    }

    const ctx: ImportCtx = { db, tenantId, defaultCompanyId: companyId as string, companyMaster, origin: new URL(req.url).origin };

    // ── Process rows ──
    const columnDefs = MODULE_COLUMNS[importModule];
    let success = 0;
    let createdCount = 0;
    let updatedCount = 0;
    let failed = 0;
    const errors: Array<{ row: number; message: string }> = [];
    const credentials: ImportCredentials[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowIndex = i + 2; // 1-based, +1 for header row

      try {
        // Validate required columns
        let missingRequired = false;
        for (const col of columnDefs) {
          if (col.required) {
            const val = getCellValue(row, col.key);
            if (val === undefined || val === null || val === '') {
              errors.push({ row: rowIndex, message: `Missing required field: ${col.key}` });
              missingRequired = true;
              break;
            }
          }
        }
        if (missingRequired) {
          failed++;
          continue;
        }

        // Process based on module
        let result: { data?: Record<string, unknown>; error?: string; companyId?: string };

        switch (importModule) {
          case 'employees':
            result = await processEmployeeRow(ctx, row);
            break;
          case 'departments':
            result = await processDepartmentRow(ctx, row);
            break;
          case 'designations':
            result = await processDesignationRow(ctx, row);
            break;
          case 'branches':
            result = await processBranchRow(ctx, row);
            break;
          case 'leave-types':
            result = await processLeaveTypeRow(row);
            break;
          case 'salary-structures':
            result = await processSalaryStructureRow(ctx, row);
            break;
          default:
            result = { error: `Unknown module: ${importModule}` };
        }

        if (result.error) {
          errors.push({ row: rowIndex, message: result.error });
          failed++;
          continue;
        }

        if (!result.data) {
          errors.push({ row: rowIndex, message: 'No data produced from row' });
          failed++;
          continue;
        }

        // Write record (idempotent upsert)
        switch (importModule) {
          case 'employees': {
            const res = await upsertEmployee(ctx, result.data);
            createdCount += res.created ? 1 : 0;
            updatedCount += res.created ? 0 : 1;
            if (res.credentials) {
              const cred = { row: rowIndex, ...res.credentials };
              credentials.push(cred);
              // BUG_399/402 — the welcome mail follows Bulk Operations → Auto
              // invite and the shared invitation lifecycle (token link + honest
              // deliveryStatus). When OFF, no email goes out and the admin
              // hands over the credentials returned here.
              const legacyAutoInvite = !!legacyEmpRules?.bulkOperations?.autoInvite;
              if (legacyAutoInvite && res.created && res.employeeDbId) {
                const [first = '', ...rest] = res.credentials.name.split(' ');
                const sent = await dispatchEmployeeInvitation({
                  db,
                  tenantId,
                  employeeDbId: res.employeeDbId,
                  employeeId: res.credentials.employeeId,
                  firstName: first,
                  lastName: rest.join(' '),
                  username: res.credentials.email,
                  loginEmail: res.credentials.email,
                  tempPassword: res.credentials.password,
                  origin: ctx.origin,
                  expiryDays: Number(legacyEmpRules?.invite.expiryDays) || 7,
                  tempValidity: legacyEmpRules?.loginCredentials.tempValidity || null,
                  sections: Array.isArray(legacyEmpRules?.invite.sections) ? legacyEmpRules.invite.sections : [],
                  sentById: userId,
                  reason: 'Onboarding invitation sent from Bulk Import (Excel)',
                });
                cred.emailSent = !!sent?.emailSent;
                cred.emailError = sent?.emailError || (sent ? undefined : 'Invitation could not be created');
                credentials[credentials.length - 1] = cred;
              } else {
                cred.emailError = 'Not sent — Auto invite is OFF in Employee Settings → Bulk Operations';
                credentials[credentials.length - 1] = cred;
              }
              if (!cred.emailSent && legacyAutoInvite) {
                errors.push({
                  row: rowIndex,
                  message: `Invitation email could NOT be delivered to ${res.credentials.email} (${cred.emailError || 'provider error'}) — the generated credentials still work; hand them over manually.`,
                });
              }
            }
            break;
          }
          case 'departments': {
            const res = await upsertDepartment(ctx, result.data);
            createdCount += res.created ? 1 : 0;
            updatedCount += res.created ? 0 : 1;
            break;
          }
          case 'designations': {
            const res = await upsertDesignation(ctx, result.data);
            createdCount += res.created ? 1 : 0;
            updatedCount += res.created ? 0 : 1;
            break;
          }
          case 'branches': {
            const res = await upsertBranch(ctx, result.data);
            createdCount += res.created ? 1 : 0;
            updatedCount += res.created ? 0 : 1;
            break;
          }
          case 'leave-types': {
            await db.leaveType.create({ data: result.data as Parameters<typeof db.leaveType.create>[0]['data'] });
            createdCount++;
            break;
          }
          case 'salary-structures': {
            await db.salaryStructure.create({ data: result.data as Parameters<typeof db.salaryStructure.create>[0]['data'] });
            createdCount++;
            break;
          }
        }

        success++;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        // Handle Prisma unique constraint errors gracefully
        if (message.includes('Unique constraint') || message.includes('unique')) {
          errors.push({ row: rowIndex, message: `Duplicate record: ${message}` });
        } else {
          errors.push({ row: rowIndex, message });
        }
        failed++;
      }
    }

    // ── BUG_511 — batch history for the legacy multipart flow too ──
    // The redesigned JSON flow already stores a batch on every import; this
    // path (module uploads for departments / designations / branches / leave
    // types / salary structures / the legacy employees sheet) previously wrote
    // NO history row. Mode comes from the form when provided, else 'new'.
    try {
      const legacyMode = String(formData.get('mode') || 'new') === 'update' ? 'update' : 'new';
      const prior = await readBatches(db, tenantId).catch(() => [] as Record<string, unknown>[]);
      const legacyBatchId = await nextBatchId(prior);
      let legacyBy = 'HR Admin';
      try {
        const u = userId ? await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }) : null;
        if (u?.name) legacyBy = u.name;
        else if (u?.email) legacyBy = u.email.split('@')[0];
      } catch { /* display-only */ }
      const legacyStatus = success === 0 ? 'Failed' : failed ? 'Completed with errors' : 'Completed';
      await recordBatch(db, tenantId, {
        id: legacyBatchId,
        file: file.name,
        mode: legacyMode,
        by: legacyBy,
        at: new Date().toISOString(),
        total: rows.length,
        success,
        failed,
        updated: updatedCount,
        created: createdCount,
        skipped: 0,
        warnings: 0,
        duplicates: 0,
        invites: credentials.filter((c) => c.emailSent).length,
        status: legacyStatus,
        errors: errors.slice(0, 500),
        changes: [],
        invitations: [],
      });
    } catch (histErr) {
      console.warn('[bulk-import] failed to record legacy batch history (non-fatal):', histErr);
    }

    return NextResponse.json(
      {
        success,
        failed,
        created: createdCount,
        updated: updatedCount,
        errors,
        // New login accounts created by this import (profile completion gate
        // applies to them) — the importing admin gets the credentials so they
        // can hand them over even when the welcome email did not deliver.
        credentials,
        total: rows.length,
        module: importModule,
        companyId,
        companyName: companyMaster.find((c) => c.id === companyId)?.name || null,
      },
      { headers: corsHeaders() }
    );
  } catch (error: unknown) {
    console.error('[Bulk Import] Error:', error);
    const message = error instanceof Error ? error.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500, headers: corsHeaders() });
  }
}
