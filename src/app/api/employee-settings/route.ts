import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// Default employee module settings (mirrors the zip 10 reference defaults)
const DEFAULT_SETTINGS = {
  general: {
    defaultProbationPeriod: '6 months',
    defaultNoticePeriodDays: 30,
    noticeInProbationDays: 15,
    retirementAge: 58,
    dateFormat: 'DD MMM YYYY',
    nameDisplay: 'First Last',
    autoGenerateEmail: true,
    probationReminders: true,
    allowBackDatedJoining: false,
    mandatoryDocumentCheck: true,
  },
  employeeId: {
    series: [
      { name: 'Default', prefix: 'MQ-', startingNumber: '0001', suffix: '', appliesTo: 'All employees', lastIssued: 'MQ-0048', allowManualOverride: false },
      { name: 'Contractors', prefix: 'MQC-', startingNumber: '001', suffix: '', appliesTo: 'Contract', lastIssued: 'MQC-012', allowManualOverride: false },
      { name: 'Interns', prefix: 'MQI-', startingNumber: '001', suffix: '', appliesTo: 'Intern', lastIssued: 'MQI-007', allowManualOverride: false },
    ],
  },
  selfService: [
    { section: 'Personal Information', view: true, edit: true, requiresApproval: false, proofRequired: false },
    { section: 'Contact & Address', view: true, edit: true, requiresApproval: true, proofRequired: true },
    { section: 'Emergency Contact', view: true, edit: true, requiresApproval: false, proofRequired: false },
    { section: 'Bank Details', view: true, edit: true, requiresApproval: true, proofRequired: true },
    { section: 'Education', view: true, edit: true, requiresApproval: true, proofRequired: true },
    { section: 'Job Details', view: true, edit: false, requiresApproval: false, proofRequired: false },
    { section: 'Compensation', view: true, edit: false, requiresApproval: false, proofRequired: false },
    { section: 'Documents', view: true, edit: true, requiresApproval: true, proofRequired: false },
  ],
  notifications: [
    { event: 'New joiner announcement', description: 'Email all employees on joining day', enabled: true },
    { event: 'Birthday wishes', description: 'Post on wall and email', enabled: true },
    { event: 'Work anniversary', description: 'Notify employee and manager', enabled: false },
    { event: 'Update request submitted', description: 'Notify HR approvers', enabled: true },
    { event: 'Resignation submitted', description: 'Notify manager, HR', enabled: true },
    { event: 'Document expiry', description: 'Passport / visa — 30 days before', enabled: true },
    { event: 'Probation due', description: '15 days before end date', enabled: true },
  ],
  privacy: [
    { field: 'Date of Birth', visibleTo: 'Managers & HR', maskInExports: false },
    { field: 'Personal Mobile', visibleTo: 'Managers & HR', maskInExports: false },
    { field: 'Salary / CTC', visibleTo: 'HR only', maskInExports: true },
    { field: 'Bank Account', visibleTo: 'Self & HR', maskInExports: true },
    { field: 'PAN / Aadhaar', visibleTo: 'Self & HR', maskInExports: true },
    { field: 'Home Address', visibleTo: 'HR only', maskInExports: true },
  ],
  // Employee Configuration masters that don't have dedicated Prisma models:
  // Grades, Employment Types, Custom Fields, Exit Reasons.
  // Stored here so /employees/configuration can manage them without a
  // separate table per master.
  configurationMasters: {
    grades: [
      { name: 'L1', code: 'Executive', extra: '₹ 40L+', count: 1 },
      { name: 'L2', code: 'Manager', extra: '₹ 18–40L', count: 3 },
      { name: 'L3', code: 'Senior', extra: '₹ 9–18L', count: 3 },
      { name: 'L4', code: 'Associate', extra: '₹ 4–9L', count: 3 },
    ],
    employmentTypes: [
      { name: 'Full-time', code: 'FT', extra: 'Yes', count: 8 },
      { name: 'Part-time', code: 'PT', extra: 'Yes', count: 1 },
      { name: 'Contract', code: 'CT', extra: 'No', count: 1 },
      { name: 'Intern', code: 'IN', extra: 'No', count: 1 },
    ],
    customFields: [
      { name: 'T-shirt Size', code: 'Dropdown', extra: 'Personal', count: 0 },
      { name: 'Laptop Preference', code: 'Dropdown', extra: 'Job', count: 0 },
      { name: 'Vaccination Status', code: 'Yes/No', extra: 'Personal', count: 0 },
    ],
    exitReasons: [
      { name: 'Better opportunity', code: 'Voluntary', extra: '—', count: 4 },
      { name: 'Relocation', code: 'Voluntary', extra: '—', count: 1 },
      { name: 'Performance', code: 'Involuntary', extra: '—', count: 1 },
    ],
  },
};

/**
 * GET /api/employee-settings
 * Returns the tenant's employee module settings. Falls back to defaults
 * if no row exists yet (and seeds one).
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    // Try Prisma first (EmployeeSetting model may or may not exist)
    let row: any = null;
    try {
      row = await (db as any).employeeSetting?.findFirst({ where: { key: 'employee_module_settings' } });
    } catch { /* model missing — fall back to raw SQL */ }

    if (!row) {
      // Try raw SQL (table may exist via inline schema sync)
      try {
        const rows = await db.$queryRawUnsafe(
          `SELECT "id", "value" FROM "EmployeeSetting" WHERE "key" = 'employee_module_settings' LIMIT 1`,
        ) as any[];
        row = rows?.[0] || null;
      } catch { /* table doesn't exist either */ }
    }

    if (row) {
      let value = row.value;
      if (typeof value === 'string') { try { value = JSON.parse(value); } catch { /* keep */ } }
      return NextResponse.json({ settings: value ?? DEFAULT_SETTINGS }, { headers: corsHeaders() });
    }

    // No stored settings — return defaults (do NOT seed yet; seed on first PUT)
    return NextResponse.json({ settings: DEFAULT_SETTINGS, defaults: true }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeSettings GET] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}

/**
 * PUT /api/employee-settings
 * Body: { settings: { general, employeeId, selfService, notifications, privacy } }
 * Upserts the settings row (creates the table on first save if needed).
 */
export async function PUT(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Request body must be valid JSON: { settings: {...} }' }, { status: 400, headers: corsHeaders() });
    }
    const settings = body.settings;
    if (!settings || typeof settings !== 'object') {
      return NextResponse.json({ error: 'settings object is required' }, { status: 400, headers: corsHeaders() });
    }

    // Ensure the table exists
    try {
      await db.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "EmployeeSetting" (
          "id" TEXT NOT NULL,
          "key" TEXT NOT NULL,
          "value" JSONB NOT NULL,
          "updatedById" TEXT,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(),
          CONSTRAINT "EmployeeSetting_pkey" PRIMARY KEY ("id")
        )`);
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeSetting_key_key" ON "EmployeeSetting"("key")`);
    } catch (e) {
      console.warn('[EmployeeSettings PUT] table create failed (may already exist):', e instanceof Error ? e.message : e);
    }

    const valueJson = JSON.stringify(settings);

    // Upsert: update if the key exists, else insert
    const existing = await db.$queryRawUnsafe(
      `SELECT "id" FROM "EmployeeSetting" WHERE "key" = 'employee_module_settings' LIMIT 1`,
    ) as any[];

    if (existing && existing.length > 0) {
      await db.$executeRawUnsafe(
        `UPDATE "EmployeeSetting" SET "value" = $1::jsonb, "updatedById" = $2, "updatedAt" = NOW() WHERE "key" = 'employee_module_settings'`,
        valueJson, decoded.userId,
      );
    } else {
      await db.$executeRawUnsafe(
        `INSERT INTO "EmployeeSetting" ("id", "key", "value", "updatedById", "createdAt", "updatedAt")
         VALUES ($1, 'employee_module_settings', $2::jsonb, $3, NOW(), NOW())`,
        `es-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, valueJson, decoded.userId,
      );
    }

    // Audit log (best-effort)
    try {
      await db.auditLog.create({
        data: {
          userId: decoded.userId as string,
          action: 'EMPLOYEE_SETTINGS_UPDATED',
          module: 'employees',
          details: 'Employee module settings updated',
        },
      });
    } catch { /* non-critical */ }

    return NextResponse.json({ message: 'Settings saved successfully' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[EmployeeSettings PUT] Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
