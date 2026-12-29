/* eslint-disable @typescript-eslint/no-explicit-any -- tenant Prisma handles and raw-SQL rows are consumed as any (mirrors the lifecycle route helpers) */
/**
 * Employee rejoining / reinstatement — shared implementation.
 *
 * HRMS_BUG_570 / 584 / 585 / 586 / 587 (builds on HRMS_BUG_315).
 *
 * Used by POST /api/employees/rejoin (HR submits a former employee — applied
 * immediately for the admin audience the API already gates) and by the legacy
 * PATCH /api/employees/rejoin/[id] approval path, so both follow ONE rule set.
 *
 * Two modes, decided by the "Reinstatement grace period (days)" configured in
 * Employee Configuration > Onboarding & Separation:
 *   • reinstate — the former employee comes back WITHIN the grace period: the
 *     SAME Employee ID and every record stay as they were (no rejoin). Only the
 *     new joining date / job details are applied and onboarding restarts.
 *   • rejoin — AFTER the grace period: a NEW Employee ID is issued from the
 *     configured Employee Code series; the old ID is archived (never reused)
 *     and linked to the record (Employee.previousEmployeeCode + the Rejoin
 *     row + the audit log) for history.
 *
 * Both modes end with the record back on onboarding-not-started (lifecycle
 * pending_joining, HR approval reset, profile sections reset) so the joiner
 * fills the portal again; the invitation itself is sent through the shared
 * invite API (POST /api/employees/invite) exactly like New Joiners → Send Invite.
 */

import { getEmpModuleRules, probationForType } from '@/lib/employee-module-rules';

export type RejoinMode = 'reinstate' | 'rejoin';

/** Default grace period when the tenant never saved Onboarding & Separation. */
export const DEFAULT_REINSTATEGEMENT_GRACE_DAYS = 30;

/** Whole days between two dates (negative when `to` precedes `from`). */
export function dayDiff(from: Date, to: Date): number {
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
  const b = new Date(to.getFullYear(), to.getMonth(), to.getDate()).getTime();
  return Math.round((b - a) / 86400000);
}

/**
 * Pure policy decision: within the grace period → reinstate (same ID and all
 * data); after it → rejoin with a new ID. graceDays <= 0 disables reinstatement
 * (every return is a rejoin); no exit date → rejoin (nothing to measure against).
 */
export function resolveRejoinMode(args: { exitDate: Date | string | null; rejoinDate: Date | string; graceDays: number | null | undefined }): { mode: RejoinMode; daysSinceExit: number | null } {
  const rejoin = args.rejoinDate instanceof Date ? args.rejoinDate : new Date(args.rejoinDate);
  const grace = Math.max(0, Number(args.graceDays) || 0);
  if (!args.exitDate) return { mode: 'rejoin', daysSinceExit: null };
  const exit = args.exitDate instanceof Date ? args.exitDate : new Date(args.exitDate);
  if (isNaN(exit.getTime()) || isNaN(rejoin.getTime())) return { mode: 'rejoin', daysSinceExit: null };
  const days = dayDiff(exit, rejoin);
  return { mode: grace > 0 && days >= 0 && days <= grace ? 'reinstate' : 'rejoin', daysSinceExit: days };
}

/** Configured grace period (days) — Onboarding & Separation, default 30. */
export async function loadReinstatementGraceDays(db: any, tenantId: string | null | undefined): Promise<number> {
  try {
    const rules = await getEmpModuleRules(db as Parameters<typeof getEmpModuleRules>[0], tenantId || null);
    const raw = (rules?.onboardingSeparation as { reinstatementGraceDays?: unknown } | undefined)?.reinstatementGraceDays;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_REINSTATEGEMENT_GRACE_DAYS;
  } catch {
    return DEFAULT_REINSTATEGEMENT_GRACE_DAYS;
  }
}

/** Employment-type master label ('Full-time') → Employee.employeeType enum. */
export function employmentTypeEnum(label: string | null | undefined): string | null {
  const raw = String(label || '').trim();
  if (!raw) return null;
  const byLabel: Record<string, string> = {
    'full-time': 'full_time', permanent: 'permanent', contract: 'contract', contractor: 'contract',
    casual: 'casual', apprentice: 'apprentice', intern: 'intern', trainee: 'trainee',
    'part-time': 'part_time', consultant: 'consultant', temporary: 'temporary',
  };
  return byLabel[raw.toLowerCase()] || raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

/* ─── Column guards (additive, idempotent — same pattern as the lifecycle routes) ─── */

export interface RejoinColumns { employeePrevCol: boolean }
let rejoinColsReady: Promise<RejoinColumns> | null = null;
const REJOIN_COLS_FALLBACK: RejoinColumns = { employeePrevCol: false };

/**
 * HRMS_BUG_587 — archive + link columns for the old ID and the grace decision.
 * Returns whether Employee.previousEmployeeCode exists (the Employee UPDATE only
 * references the column when it does, so a tenant without DDL rights still rejoins).
 */
export async function ensureRejoinColumns(db: any): Promise<RejoinColumns> {
  if (rejoinColsReady) return rejoinColsReady;
  rejoinColsReady = (async () => {
    const rejoinDdl = [
      `ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "previousEmployeeCode" TEXT`,
      `ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "previousDateOfJoining" TIMESTAMP(3)`,
      `ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "mode" TEXT`,
      `ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "graceDays" INTEGER`,
      `ALTER TABLE "Rejoin" ADD COLUMN IF NOT EXISTS "daysSinceExit" INTEGER`,
    ];
    for (const s of rejoinDdl) {
      try { await db.$executeRawUnsafe(s); } catch { /* column exists or no DDL rights — the UPDATEs below skip missing columns */ }
    }
    // The archived old ID travels with the Employee row so every profile /
    // history view can show "previous ID X" next to the new one.
    let employeePrevCol = true;
    try { await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "previousEmployeeCode" TEXT`); } catch { employeePrevCol = false; }
    return { employeePrevCol };
  })().catch(() => REJOIN_COLS_FALLBACK);
  return rejoinColsReady;
}

async function tableExists(db: any, name: string): Promise<boolean> {
  try {
    const r = (await db.$queryRawUnsafe(`SELECT to_regclass($1) AS reg`, `"${name}"`)) as any[];
    return Boolean(r?.[0]?.reg);
  } catch { return false; }
}

/** Last working day of the employee's latest Termination / Resignation (or null). */
export async function latestExitDate(db: any, employeeId: string): Promise<Date | null> {
  const candidates: string[] = [];
  if (await tableExists(db, 'Termination')) {
    const t = (await db.$queryRawUnsafe(
      `SELECT COALESCE("lastWorkingDate","terminationDate") AS d FROM "Termination" WHERE "employeeId"=$1 ORDER BY "createdAt" DESC LIMIT 1`, employeeId,
    ).catch(() => [])) as any[];
    if (t?.[0]?.d) candidates.push(String(t[0].d));
  }
  if (await tableExists(db, 'Resignation')) {
    const r = (await db.$queryRawUnsafe(
      `SELECT COALESCE("lastWorkingDate","resignationDate") AS d FROM "Resignation" WHERE "employeeId"=$1 ORDER BY "createdAt" DESC LIMIT 1`, employeeId,
    ).catch(() => [])) as any[];
    if (r?.[0]?.d) candidates.push(String(r[0].d));
  }
  const dates = candidates.map((c) => new Date(c)).filter((d) => !isNaN(d.getTime()));
  if (!dates.length) return null;
  return new Date(Math.max(...dates.map((d) => d.getTime())));
}

/** Editable restored fields (HRMS_BUG_586 — the auto-filled sections are editable). */
export interface RejoinPersonalOverrides {
  /** "Name as per Aadhaar" — the first token is the first name, the rest the last name. */
  name?: string | null;
  dateOfBirth?: string | null;
  phone?: string | null;
  personalEmail?: string | null;
  address?: string | null;
  panNumber?: string | null;
  aadhaarNumber?: string | null;
  uan?: string | null;
  bankName?: string | null;
  bankAccountNo?: string | null;
  bankIfscCode?: string | null;
}

/**
 * Validate the edited restored fields. Returns { values, error } — `values`
 * carries only the fields HR changed (trimmed, sanitised); blank keeps the archived value.
 */
export function validateRejoinPersonal(input: RejoinPersonalOverrides | null | undefined): { values: Record<string, string | null>; error: string | null } {
  const out: Record<string, string | null> = {};
  if (!input || typeof input !== 'object') return { values: out, error: null };
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v).trim() || null);
  const name = str(input.name);
  if (name) { if (name.length < 2) return { values: out, error: 'Name as per Aadhaar needs at least 2 characters' }; out.name = name.slice(0, 160); }
  const dob = str(input.dateOfBirth);
  if (dob) { if (isNaN(new Date(dob).getTime())) return { values: out, error: 'Date of Birth is not a valid date' }; out.dateOfBirth = dob; }
  const phone = str(input.phone);
  if (phone) { if (!/^\+?[\d\s\-()]{6,16}$/.test(phone)) return { values: out, error: 'Phone number has invalid characters' }; out.phone = phone; }
  const email = str(input.personalEmail);
  if (email) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { values: out, error: 'Personal email is not a valid address' }; out.personalEmail = email.toLowerCase(); }
  const address = str(input.address);
  if (address) out.address = address.slice(0, 1000);
  const pan = str(input.panNumber);
  if (pan) { if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan.toUpperCase())) return { values: out, error: 'PAN must be in the format ABCDE1234F' }; out.panNumber = pan.toUpperCase(); }
  const aadhaar = str(input.aadhaarNumber)?.replace(/\s+/g, '');
  if (aadhaar) { if (!/^\d{12}$/.test(aadhaar)) return { values: out, error: 'Aadhaar number must be 12 digits' }; out.aadhaarNumber = aadhaar; }
  const uan = str(input.uan);
  if (uan) { if (!/^\d{12}$/.test(uan)) return { values: out, error: 'UAN must be 12 digits' }; out.uan = uan; }
  const bank = str(input.bankName);
  if (bank) out.bankName = bank.slice(0, 120);
  const acct = str(input.bankAccountNo)?.replace(/[\s-]/g, '');
  if (acct) { if (!/^\d{6,20}$/.test(acct)) return { values: out, error: 'Bank account number must be 6 to 20 digits' }; out.bankAccountNo = acct; }
  const ifsc = str(input.bankIfscCode);
  if (ifsc) { if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc.toUpperCase())) return { values: out, error: 'IFSC code must be in the format HDFC0001234' }; out.bankIfscCode = ifsc.toUpperCase(); }
  return { values: out, error: null };
}

export interface ApplyRejoinParams {
  db: any;
  tenantId: string | null | undefined;
  actorId: string;
  /** Rejoin row to complete (null when no request row exists). */
  rejoinRowId?: string | null;
  employeeId: string;
  rejoinDate: string | Date;
  departmentId: string;
  designationId: string;
  branchId?: string | null;
  grade?: string | null;
  employmentType?: string | null;
  /** Reporting manager — Employee.id or "First Last" name (resolved like before). */
  reportingManager?: string | null;
  serviceContinuity?: boolean;
  leaveBalanceCarryForward?: boolean;
  rejoinReason?: string | null;
  personal?: RejoinPersonalOverrides | null;
  /** Manual new ID (only honoured when the series allows manual override — the caller validates). */
  newEmployeeCode?: string | null;
  finalStatus?: string;
  reactivateAccount?: boolean;
  now?: Date;
}

export interface ApplyRejoinResult {
  mode: RejoinMode;
  oldCode: string;
  newCode: string;
  employeeId: string;
  rejoinDate: Date;
  graceDays: number;
  daysSinceExit: number | null;
  exitDate: Date | null;
}

/**
 * Apply a rejoin / reinstatement. Throws an Error with HR-readable text on any
 * rule violation (the caller maps it to 400/409) — the Employee row is never
 * left half-updated: every UPDATE runs only after the new ID and the edited
 * fields validated.
 */
export async function applyRejoin(p: ApplyRejoinParams): Promise<ApplyRejoinResult> {
  const db = p.db;
  const now = p.now || new Date();
  const rejoinDate = p.rejoinDate instanceof Date ? p.rejoinDate : new Date(p.rejoinDate);
  if (isNaN(rejoinDate.getTime())) throw new Error('Rejoining date is not a valid date');

  const rows = (await db.$queryRawUnsafe(`SELECT * FROM "Employee" WHERE "id"=$1 LIMIT 1`, p.employeeId)) as any[];
  const emp = rows[0];
  if (!emp) throw new Error('Former employee record not found');
  if (String(emp.status).toLowerCase() === 'active' && String(emp.lifecycleStatus || '').toLowerCase() !== 'exited') {
    throw new Error('Employee is already active.');
  }

  const { employeePrevCol } = await ensureRejoinColumns(db);
  const { ensureEmployeeProfileColumns } = await import('@/lib/employee-profile-columns');
  await ensureEmployeeProfileColumns(db as unknown as Parameters<typeof ensureEmployeeProfileColumns>[0]).catch(() => undefined);

  /* ── Policy: grace period decides reinstate (same ID) vs rejoin (new ID) ── */
  const graceDays = await loadReinstatementGraceDays(db, p.tenantId);
  const exitDate = await latestExitDate(db, p.employeeId);
  const { mode, daysSinceExit } = resolveRejoinMode({ exitDate, rejoinDate, graceDays });
  const oldCode = String(emp.employeeId || '');

  /* ── Employee ID rule (HRMS_BUG_587) ── */
  // The new ID always comes from the configured series (reserved earlier on the
  // Rejoin row when one exists — never a free-typed value, so the series stays authoritative).
  let newCode = oldCode;
  if (mode === 'rejoin') {
    let reserved = p.newEmployeeCode ? String(p.newEmployeeCode).trim() : '';
    if (!reserved) {
      const d = (await db.$queryRawUnsafe(`SELECT "name" FROM "Department" WHERE "id"=$1 LIMIT 1`, p.departmentId).catch(() => [])) as any[];
      const { generateEmployeeId } = await import('@/lib/employee-id-format');
      reserved = await generateEmployeeId(db, { tenantId: p.tenantId || null, departmentName: d?.[0]?.name || null, employmentType: p.employmentType || null });
    }
    const dup = (await db.$queryRawUnsafe(`SELECT "id" FROM "Employee" WHERE "employeeId"=$1 AND "id" <> $2 LIMIT 1`, reserved, p.employeeId)) as any[];
    if (dup?.length) throw new Error(`Employee ID ${reserved} is already in use`);
    // The archived old ID is never re-issued: if the series ever hands it out again it collides above.
    newCode = reserved;
  }

  /* ── Edited restored fields (HRMS_BUG_586) ── */
  const { values: personal, error: personalError } = validateRejoinPersonal(p.personal);
  if (personalError) throw new Error(personalError);

  /* ── Reporting manager: Employee.id or name ── */
  let managerId: string | null = null;
  const rm = String(p.reportingManager || '').trim();
  if (rm) {
    const byId = (await db.$queryRawUnsafe(`SELECT "id" FROM "Employee" WHERE "id"=$1 LIMIT 1`, rm).catch(() => [])) as any[];
    if (byId[0]?.id) managerId = String(byId[0].id);
    else {
      const byName = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Employee" WHERE CONCAT("firstName",' ',"lastName")=$1 AND "status"='active' ORDER BY "createdAt" ASC LIMIT 1`, rm,
      ).catch(() => [])) as any[];
      managerId = byName[0]?.id ? String(byName[0].id) : null;
    }
  }

  /* ── Probation after the return: fresh probation when the employment type has one ── */
  let nextEmployeeStatus: string | null = null;
  const curEmpStatus = String(emp.employeeStatus || '').toLowerCase();
  if (['terminated', 'resigned', 'separated', 'exited'].includes(curEmpStatus)) {
    let months = 0;
    try {
      const rules = await getEmpModuleRules(db as Parameters<typeof getEmpModuleRules>[0], p.tenantId || null);
      const typeEnum = p.employmentType ? employmentTypeEnum(p.employmentType) : emp.employeeType;
      // employmentTypeLabel() inside probationForType accepts both the enum and the master label.
      months = rules.probationNotice?.probEnabled === false ? 0 : Number(probationForType(rules.probationNotice, String(typeEnum || ''))?.probationMonths) || 0;
    } catch { months = 0; }
    nextEmployeeStatus = months > 0 ? 'probation' : 'confirmed';
  }

  /* ── Employee UPDATE (one statement — restore + new job details + onboarding reset) ── */
  const sets: string[] = [
    `"employeeId"=$1`, `"dateOfJoining"=$3`,
    `"departmentId"=$4`, `"designationId"=$5`,
    `"status"=$6`, `"lifecycleStatus"='pending_joining', "hrApproved"=false, "onboardingCompletedAt"=NULL, "activatedAt"=NULL`,
    `"sourceOfHire"='Rejoin'`, `"updatedAt"=NOW()`,
  ];
  // $2 = the archived old ID (only when the link column exists on this tenant).
  if (employeePrevCol) sets.splice(1, 0, `"previousEmployeeCode"=$2`);
  const values: unknown[] = [newCode, mode === 'rejoin' ? oldCode : null, rejoinDate, p.departmentId, p.designationId, p.finalStatus || 'active'];
  const addSet = (sql: string, v: unknown) => { values.push(v); sets.push(sql.replace(/\$\$/g, `$${values.length}`)); };
  addSet(`"branchId"=$$`, p.branchId ? String(p.branchId) : null);
  if (p.grade) addSet(`"grade"=$$`, String(p.grade).slice(0, 120));
  if (p.employmentType) addSet(`"employeeType"=$$`, employmentTypeEnum(p.employmentType));
  addSet(`"reportingManagerId"=$$`, managerId);
  if (nextEmployeeStatus) addSet(`"employeeStatus"=$$`, nextEmployeeStatus);
  // Restored / edited personal, statutory and bank fields — the archived value
  // is kept where HR did not edit it (COALESCE semantics, explicit value wins).
  if (personal.name) {
    const tokens = String(personal.name).split(/\s+/);
    const first = tokens.shift() || '';
    addSet(`"firstName"=$$`, first.slice(0, 80));
    addSet(`"lastName"=$$`, tokens.join(' ').slice(0, 80) || String(emp.lastName || ''));
  }
  for (const col of ['personalEmail', 'phone', 'address', 'panNumber', 'aadhaarNumber', 'bankName', 'bankAccountNo', 'bankIfscCode'] as const) {
    if (col in personal) addSet(`"${col}"=$$`, personal[col] ?? emp[col] ?? null);
  }
  if ('dateOfBirth' in personal) {
    const dob = personal.dateOfBirth ? new Date(personal.dateOfBirth) : (emp.dateOfBirth ? new Date(emp.dateOfBirth) : null);
    addSet(`"dateOfBirth"=$$`, dob && !isNaN(dob.getTime()) ? dob : null);
  }
  values.push(p.employeeId);
  await db.$executeRawUnsafe(`UPDATE "Employee" SET ${sets.join(', ')} WHERE "id"=$${values.length}`, ...values);
  if ('uan' in personal) {
    await db.$executeRawUnsafe(`UPDATE "Employee" SET "uan"=$1 WHERE "id"=$2`, personal.uan, p.employeeId).catch(() => undefined);
  }

  /* ── Onboarding restarts: every profile section back to not-started (previous submission kept as history) ── */
  try {
    await db.$executeRawUnsafe(
      `UPDATE "EmployeeProfileSection"
          SET "previousData" = CASE WHEN "data" IS NULL OR "data" = '' THEN "previousData" ELSE "data" END,
              "data" = NULL, "status" = 'not_started', "submissionVersion" = 0,
              "draftSavedAt" = NULL, "submittedAt" = NULL, "resubmittedAt" = NULL,
              "verifiedAt" = NULL, "verifiedById" = NULL, "verifiedByName" = NULL, "remarks" = NULL
        WHERE "employeeId" = $1`,
      p.employeeId,
    );
  } catch { /* section reset is best-effort — the lifecycle reset below is the authority */ }

  /* ── Login reactivated when the setting says so ── */
  if (p.reactivateAccount !== false && emp.userId) {
    await db.$executeRawUnsafe(`UPDATE "User" SET "status"='active',"updatedAt"=NOW() WHERE "id"=$1`, emp.userId).catch(() => undefined);
  }

  /* ── Lifecycle history (exited → pending_joining is not a legal generic edge, written like the exit flows) ── */
  const reasonText = mode === 'reinstate'
    ? 'Reinstated within the reinstatement grace period — same Employee ID retained'
    : `Rejoined after the grace period — new Employee ID ${newCode} issued; previous ID ${oldCode} archived`;
  try {
    await db.employeeLifecycleHistory.create({ data: {
      employeeId: p.employeeId, status: 'pending_joining',
      fromStatus: String(emp.lifecycleStatus || 'exited'),
      reason: reasonText,
      remarks: p.rejoinReason ? String(p.rejoinReason).slice(0, 500) : null,
      actorUserId: p.actorId,
    } });
  } catch { /* history is best-effort */ }

  /* ── Rejoin request row (HRMS_BUG_587 — archive + link of the old ID) ── */
  if (p.rejoinRowId) {
    const entry = { action: 'approved', userId: p.actorId, at: now.toISOString(), effective: true, mode, oldCode, newCode, graceDays, daysSinceExit };
    // Core outcome first (always succeeds on the base table), then the archive columns.
    await db.$executeRawUnsafe(
      `UPDATE "Rejoin" SET "status"='completed', "newEmployeeCode"=$1, "approvedById"=$2, "approvedAt"=NOW(), "decisionDate"=NOW(),
              "updatedAt"=NOW(), "approvalHistory"=COALESCE("approvalHistory",'[]'::jsonb)||$3::jsonb
        WHERE "id"=$4`,
      newCode, p.actorId, JSON.stringify([entry]), p.rejoinRowId,
    ).catch(() => undefined);
    await db.$executeRawUnsafe(
      `UPDATE "Rejoin" SET "previousEmployeeCode"=$1, "previousDateOfJoining"=$2, "mode"=$3, "graceDays"=$4, "daysSinceExit"=$5 WHERE "id"=$6`,
      oldCode, emp.dateOfJoining ? new Date(emp.dateOfJoining) : null, mode, graceDays, daysSinceExit, p.rejoinRowId,
    ).catch(() => undefined);
  }

  /* ── Audit: the old → new link is searchable for history ── */
  try {
    await db.auditLog.create({ data: {
      userId: p.actorId, action: 'REJOIN_EMPLOYEE_LINKED', module: 'employees',
      details: mode === 'reinstate'
        ? `Reinstated within grace: employee ${oldCode} keeps the same ID (record ${p.employeeId}); rejoining ${rejoinDate.toISOString().slice(0, 10)}; onboarding reset to pending_joining`
        : `Rejoin applied: employee ${oldCode} re-issued as ${newCode} (record ${p.employeeId}); previous ID archived and linked; personal/statutory/bank/education/document records restored; onboarding reset to pending_joining`,
    } });
  } catch { /* audit non-critical */ }
  try {
    const { writeAuditLog } = await import('@/lib/employee-lifecycle');
    await writeAuditLog(db, { userId: p.actorId, action: 'rejoin_employee_reissued', module: 'employees',
      details: JSON.stringify({ rejoinId: p.rejoinRowId || null, employeeId: p.employeeId, mode, oldCode, newCode, rejoinDate, onboardingStatus: 'pending_joining' }),
      targetEmployeeId: p.employeeId, oldValue: oldCode, newValue: newCode, approvalStatus: 'completed' });
  } catch { /* audit non-critical */ }

  return { mode, oldCode, newCode, employeeId: p.employeeId, rejoinDate, graceDays, daysSinceExit, exitDate };
}
