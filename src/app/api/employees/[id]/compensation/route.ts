/**
 * Employee Compensation (CTC) API — HRMS_BUG_318.
 *
 *   GET  /api/employees/{id}/compensation
 *        → { active: {ctc, currency, components, effectiveFrom, source} | null,
 *            history: [...], employeeSalary: number|null }
 *        Authorised: HR/admin roles for anyone; an employee only for their own record.
 *
 *   PUT  /api/employees/{id}/compensation
 *        body: { ctc: number, currency?: 'INR', components?: [{component, annual}],
 *                effectiveFrom?: 'YYYY-MM-DD', source?: add_employee|transfer|promotion|manual,
 *                note?: string }
 *        HR/admin only. Closes the previous active row, keeps Employee.salary in
 *        sync and writes an audit entry (old value → new value).
 */
import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedUser } from '@/lib/auth-resolve';
import {
  ensureEmployeeCompensationSchema,
  getActiveCompensation,
  getCompensationHistory,
  upsertCompensation,
  normalizeComponents,
  defaultComponentsFromCtc,
  type CompensationRow,
} from '@/lib/employee-compensation';
import { writeAuditLog } from '@/lib/employee-lifecycle';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const HR_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hr_executive', 'hr_manager'];

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

async function resolveEmployee(db: unknown, idOrCode: string): Promise<{ id: string; userId: string | null } | null> {
  const rows = await (db as { $queryRawUnsafe: (sql: string, ...p: unknown[]) => Promise<Array<Record<string, unknown>>> }).$queryRawUnsafe(
    `SELECT "id", "userId" FROM "Employee"
      WHERE "id" = $1 OR LOWER("employeeId") = LOWER($2) LIMIT 1`,
    idOrCode, idOrCode,
  ).catch(() => [] as Array<Record<string, unknown>>);
  const row = rows?.[0];
  return row ? { id: String(row.id), userId: row.userId ? String(row.userId) : null } : null;
}

function serialize(row: CompensationRow | null) {
  if (!row) return null;
  return {
    id: row.id,
    ctc: row.ctc,
    currency: row.currency,
    components: row.components || [],
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    source: row.source,
    note: row.note,
  };
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, db } = await resolveAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
  try {
    const { id } = await params;
    const emp = await resolveEmployee(db, decodeURIComponent(id));
    if (!emp) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders });

    const isHr = HR_ROLES.includes(String(user.role || '').toLowerCase());
    const isOwn = Boolean(user.id && emp.userId && String(user.id) === emp.userId);
    if (!isHr && !isOwn) {
      return NextResponse.json({ error: 'You do not have permission to view compensation details' }, { status: 403, headers: corsHeaders });
    }

    await ensureEmployeeCompensationSchema(db as unknown as Parameters<typeof ensureEmployeeCompensationSchema>[0]);
    const [active, history] = await Promise.all([
      getActiveCompensation(db as unknown as Parameters<typeof getActiveCompensation>[0], emp.id),
      isHr ? getCompensationHistory(db as unknown as Parameters<typeof getCompensationHistory>[0], emp.id) : Promise.resolve([] as CompensationRow[]),
    ]);

    // Legacy column as a fallback so the UI never invents ₹0.
    const salRows = await (db as unknown as { $queryRawUnsafe: (sql: string, ...p: unknown[]) => Promise<Array<Record<string, unknown>>> }).$queryRawUnsafe(
      `SELECT "salary", "salaryCurrency" FROM "Employee" WHERE "id" = $1 LIMIT 1`, emp.id,
    ).catch(() => [] as Array<Record<string, unknown>>);
    const employeeSalary = salRows?.[0]?.salary != null ? Number(salRows[0].salary) : null;

    return NextResponse.json({
      active: serialize(active),
      employeeSalary,
      // The effective CTC to display: the active history row wins, else the legacy column.
      effective: active
        ? serialize(active)
        : (employeeSalary
          ? { ctc: employeeSalary, currency: String(salRows?.[0]?.salaryCurrency || 'INR'), components: [], effectiveFrom: null, effectiveTo: null, source: 'legacy', note: null }
          : null),
      history: history.map(serialize),
      canEdit: isHr,
    }, { headers: corsHeaders });
  } catch (error) {
    console.error('[EmployeeCompensation GET] error:', error);
    return NextResponse.json({ error: 'Failed to load compensation' }, { status: 500, headers: corsHeaders });
  }
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, db } = await resolveAuthenticatedUser(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders });
  const role = String(user.role || '').toLowerCase();
  if (!HR_ROLES.includes(role)) {
    return NextResponse.json({ error: 'Only HR / admin roles can set compensation' }, { status: 403, headers: corsHeaders });
  }
  try {
    const { id } = await params;
    const emp = await resolveEmployee(db, decodeURIComponent(id));
    if (!emp) return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders });

    const body = await request.json().catch(() => ({}));
    const ctc = Number(body?.ctc);
    if (!Number.isFinite(ctc) || ctc <= 0) {
      return NextResponse.json({ error: 'CTC must be a positive number' }, { status: 400, headers: corsHeaders });
    }
    const components = normalizeComponents(body?.components) ?? defaultComponentsFromCtc(ctc);
    const componentTotal = components.reduce((s, c) => s + Number(c.annual || 0), 0);
    if (Math.abs(componentTotal - ctc) > Math.max(1, ctc * 0.01)) {
      return NextResponse.json({
        error: `Salary components add up to ${componentTotal.toLocaleString('en-IN')}, not the CTC ${ctc.toLocaleString('en-IN')} — adjust the components or the total`,
      }, { status: 400, headers: corsHeaders });
    }

    const previous = await getActiveCompensation(db as unknown as Parameters<typeof getActiveCompensation>[0], emp.id);
    const row = await upsertCompensation(db as unknown as Parameters<typeof upsertCompensation>[0], {
      employeeId: emp.id,
      ctc,
      currency: body?.currency || 'INR',
      components,
      effectiveFrom: body?.effectiveFrom || null,
      source: ['add_employee', 'transfer', 'promotion', 'manual', 'bulk_import'].includes(String(body?.source)) ? String(body.source) : 'manual',
      note: body?.note ? String(body.note).slice(0, 500) : null,
      createdById: user.id,
    });

    try {
      await writeAuditLog(db as unknown as Parameters<typeof writeAuditLog>[0], {
        userId: user.id,
        action: 'COMPENSATION_UPDATED',
        module: 'employees',
        details: `Annual CTC set to ${row.currency} ${row.ctc.toLocaleString('en-IN')} (effective ${String(row.effectiveFrom).slice(0, 10)})`,
        targetEmployeeId: emp.id,
        section: 'job',
        fieldName: 'ctc',
        oldValue: previous ? String(previous.ctc) : null,
        newValue: String(row.ctc),
        reason: body?.note ? String(body.note).slice(0, 500) : null,
      });
    } catch { /* audit is best-effort */ }

    return NextResponse.json({ success: true, compensation: serialize(row), previous: serialize(previous) }, { headers: corsHeaders });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to save compensation';
    console.error('[EmployeeCompensation PUT] error:', error);
    return NextResponse.json({ error: message }, { status: 400, headers: corsHeaders });
  }
}
