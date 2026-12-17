import { NextRequest, NextResponse } from 'next/server';
import * as xlsx from 'xlsx';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders, hashPassword } from '@/lib/auth';
import { getEmpModuleRules, bulkImportGuard } from '@/lib/employee-module-rules';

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

async function upsertEmployee(
  ctx: ImportCtx,
  data: Record<string, unknown>,
): Promise<{ created: boolean; credentials?: Omit<ImportCredentials, 'row'> }> {
  const db = ctx.db;
  const employeeId = data.employeeId as string;
  const existing = await db.employee.findUnique({ where: { employeeId } });

  const cleanedData = { ...data };
  delete cleanedData.role;
  const empRole = (data.role as string) || 'employee';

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
  let credentials: Omit<ImportCredentials, 'row'> | undefined;
  try {
    const empEmail = data.email as string;
    const existingUser = await db.user.findUnique({ where: { email: empEmail } });

    // ── Role resolution (FIX: the old code wrote the raw sheet text into
    // User.role and matched a Role by NAME across the whole DB, so a "Role"
    // cell like "Admin" handed the new login full admin permissions).
    // Now: normalize ("HR Admin" → hr_admin) and match by exact ROLE KEY only,
    // scoped to this tenant — anything else stays a plain self-service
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
    if (existingUser) {
      // Existing login account: NEVER escalate its role from a sheet cell —
      // role changes belong to the Roles & Permissions UI.
      userIdForEmployee = existingUser.id;
    } else {
      // New login account: starts with profileCompleted=false so the FIRST
      // login lands on the "Complete your profile" screen instead of the
      // full HRMS. After completion, access follows the role-based rules
      // stored in EmployeeModuleSetting (Employees → Settings).
      const randomPassword =
        Math.random().toString(36).slice(-7) +
        Math.random().toString(36).slice(-3).toUpperCase() +
        '!1A';
      const hashedPwd = await hashPassword(randomPassword);
      const newUser = await db.user.create({
        data: {
          email: empEmail,
          name: `${data.firstName as string} ${data.lastName as string}`,
          role: resolvedRoleKey,
          tenantId: ctx.tenantId,
          password: hashedPwd,
          status: 'active',
          profileCompleted: false,
        },
      });
      userIdForEmployee = newUser.id;

      // Welcome email with the login credentials (mirrors POST /api/employees:
      // Resend/SMTP first, tenant SMTP fallback; failure never blocks the
      // import — the credentials are returned to the importing admin either way).
      const firstName = String(data.firstName || '');
      const loginUrl = `${ctx.origin}/login`;
      const emailHtml = `
<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
  <div style="background:linear-gradient(135deg,#059669,#0d9488);padding:24px 28px;">
    <h1 style="color:#fff;font-size:20px;margin:0;">Welcome aboard, ${firstName}!</h1>
    <p style="color:#d1fae5;font-size:13px;margin:6px 0 0;">Your employee account is ready — log in and complete your profile to get started.</p>
  </div>
  <div style="padding:24px 28px;color:#334155;">
    <p style="font-size:14px;line-height:1.6;margin:0 0 16px;">Your employee record has been created. Use the credentials below to log in to the Employee Self-Service portal. On your first login you will be asked to complete your profile — afterwards your access follows your role and the company settings.</p>
    <table style="width:100%;border-collapse:collapse;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
      <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;">Login email</td><td style="padding:10px 14px;font-size:13px;font-weight:700;color:#0f172a;">${empEmail}</td></tr>
      <tr><td style="padding:10px 14px;font-size:13px;color:#64748b;">Temporary password</td><td style="padding:10px 14px;font-size:13px;font-weight:700;color:#0f172a;font-family:monospace;">${randomPassword}</td></tr>
    </table>
    <p style="margin:18px 0 0;"><a href="${loginUrl}" style="display:inline-block;background:#059669;color:#fff;text-decoration:none;font-size:14px;font-weight:700;padding:11px 22px;border-radius:8px;">Log in to HRMS</a></p>
    <p style="font-size:12px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:10px 14px;margin:18px 0 0;"><strong>Important:</strong> Please change your password after your first login for security.</p>
  </div>
</div>`;

      let emailSent = false;
      let emailError: string | undefined;
      try {
        const { sendEmail } = await import('@/lib/email');
        const res = await sendEmail({
          to: empEmail,
          subject: 'Welcome to 3Boxes HRMS — Your Login Credentials',
          html: emailHtml,
        });
        emailSent = res.success;
        if (!res.success) emailError = res.error;
      } catch (primaryErr) {
        console.warn('[Bulk Import] sendEmail threw, trying sendTenantEmail:', primaryErr);
      }
      if (!emailSent) {
        try {
          const { sendTenantEmail } = await import('@/lib/notification-channels');
          const res = await sendTenantEmail(db, ctx.tenantId, {
            to: empEmail,
            subject: 'Welcome to 3Boxes HRMS — Your Login Credentials',
            html: emailHtml,
          });
          if (res?.success) {
            emailSent = true;
            emailError = undefined;
          } else {
            emailError = res?.error || emailError || 'Email delivery failed';
          }
        } catch (altErr) {
          console.error('[Bulk Import] tenant email fallback failed:', altErr);
          emailError = emailError || (altErr instanceof Error ? altErr.message : 'Email delivery failed');
        }
      }

      credentials = {
        employeeId,
        name: `${data.firstName as string} ${data.lastName as string}`,
        email: empEmail,
        role: resolvedRoleKey,
        password: randomPassword,
        emailSent,
        ...(emailError ? { emailError } : {}),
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

  return { created, credentials };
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
    try {
      const rules = await getEmpModuleRules(db as any, tenantId);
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
              credentials.push({ row: rowIndex, ...res.credentials });
              if (!res.credentials.emailSent) {
                errors.push({
                  row: rowIndex,
                  message: `Welcome email could NOT be delivered to ${res.credentials.email} (${res.credentials.emailError || 'provider error'}) — the generated credentials still work; hand them over manually.`,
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
