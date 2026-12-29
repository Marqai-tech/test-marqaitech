import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { ensureSchemaSynced } from '@/lib/schema-sync';
import { isManagerLevelEmployee } from '@/lib/manager-level';

// §4.1 / §4.2 — GET the employee settings (mandatory fields config + Employee ID format)
export async function GET(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    // BUG_465 — `?managers=1` returns the Reporting Manager candidate list
    // for the Add Employee form (no page limit, inactive staff excluded).
    // HRMS_BUG_290 — manager-level employees only; ?includeEmployeeId=<id> keeps
    // that employee's current (legacy) manager selectable.
    const q = new URL(request.url).searchParams;
    if (q.get('managers') === '1') {
      return NextResponse.json(
        await reportingManagerOptions(db, q.get('includeEmployeeId')),
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const settings = await db.setting.findMany({
      where: {
        OR: [
          { key: { startsWith: 'employee_' } },
        ],
      },
    });

    const config: Record<string, unknown> = {};
    for (const s of settings) {
      try {
        config[s.key] = JSON.parse(s.value);
      } catch {
        config[s.key] = s.value;
      }
    }

    return NextResponse.json({ settings: config });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[settings-config GET] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

// ─── BUG_465 — Reporting Manager candidates for the Add Employee form ───
// GET /api/employees/settings-config?managers=1
//   → { managers: [{ id, employeeId, label, name, department, designation }], fallback? }
//
// The generic /api/employees list is page-limited (100 rows) and the old client
// hook derived "managers" from those first rows only, so the Reporting Manager
// dropdown could come up empty — it then offered the placeholder text as a
// selectable option, which counted as "filled". This read-only list returns
// manager-level employees with a stable "Name · EMP-001" label, the exact
// format POST /api/employees resolves.
//
// HRMS_BUG_290 — the list used to return EVERY active employee (all 47 of them),
// so a joiner could be parked under any peer. "Manager-level" is the same
// definition the Management List uses: designated as management (isManagement),
// a management-level login role, a manager-level designation title (Manager /
// Head / Lead …) or an employee who already has direct reports. The numeric
// designation level is not used (tenants number levels differently). Two safeguards:
//   • ?includeEmployeeId=<id> keeps that employee's CURRENT reporting manager
//     selectable even when the legacy pick is not manager-level, so editing
//     never silently drops a saved manager;
//   • when the tenant has no manager-level employee at all (first hire, no
//     flags set yet) the list falls back to all active employees (`fallback:
//     true`) so HR can still create the first manager instead of being stuck.

type ManagerRow = {
  id: string; employeeId: string; firstName: string; lastName: string; status: string; lifecycleStatus: string | null;
  isManagement: boolean | null; reportingManagerId: string | null;
  department: { name: string | null } | null;
  designation: { title: string | null; level: number | null } | null;
  user: { role: string | null } | null;
};

async function reportingManagerOptions(
  db: Awaited<ReturnType<typeof getDb>>,
  includeEmployeeId?: string | null,
) {
  const INACTIVE = ['inactive', 'terminated', 'resigned', 'exited'];
  const baseWhere = { status: { notIn: INACTIVE } };
  const baseSelect = {
    id: true, employeeId: true, firstName: true, lastName: true, status: true, lifecycleStatus: true,
    reportingManagerId: true,
    department: { select: { name: true } },
    designation: { select: { title: true, level: true } },
    user: { select: { role: true } },
  };
  const orderBy = [{ firstName: 'asc' }, { lastName: 'asc' }] as const;
  // isManagement is a runtime-added column on older tenant DBs — fall back to the
  // schema-only select when it is missing.
  const rows: ManagerRow[] = await db.employee.findMany({ where: baseWhere, select: { ...baseSelect, isManagement: true }, orderBy, take: 2000 })
    .catch(() => db.employee.findMany({ where: baseWhere, select: baseSelect, orderBy, take: 2000 })
      .then((r: Omit<ManagerRow, 'isManagement'>[]) => r.map(x => ({ ...x, isManagement: false })))
      .catch(() => [] as ManagerRow[]));

  const current = rows.filter(e => String(e.lifecycleStatus || '') !== 'exited');
  // Direct reports: anyone already acting as a reporting manager is manager-level.
  const reportCounts = new Map<string, number>();
  for (const e of current) {
    if (e.reportingManagerId) reportCounts.set(e.reportingManagerId, (reportCounts.get(e.reportingManagerId) || 0) + 1);
  }
  const toOption = (e: (typeof current)[number]) => {
    const name = `${(e.firstName || '').trim()} ${(e.lastName || '').trim()}`.trim();
    return {
      id: e.id,
      employeeId: e.employeeId,
      name: name || e.employeeId,
      label: `${name || e.employeeId} · ${e.employeeId}`,
      department: e.department?.name || '',
      designation: e.designation?.title || '',
    };
  };

  let picked = current.filter(e => isManagerLevelEmployee({ ...e, directReports: reportCounts.get(e.id) || 0 }));
  let fallback = false;
  if (picked.length === 0) {
    picked = current;
    fallback = true;
  }
  // Keep the edited employee's existing (legacy, non manager-level) manager selectable.
  if (includeEmployeeId) {
    const target = current.find(e => e.id === includeEmployeeId);
    const legacyMgrId = target?.reportingManagerId || '';
    if (legacyMgrId && !picked.some(e => e.id === legacyMgrId)) {
      const legacy = current.find(e => e.id === legacyMgrId);
      if (legacy) picked = [...picked, legacy];
    }
  }
  return { managers: picked.map(toOption), fallback };
}

// §4.1 / §4.2 — POST: persist employee settings (mandatory fields + Employee ID format)
export async function POST(request: Request) {
  try {
    const auth = await getAuthInfo(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!['admin', 'hr_admin', 'hr_head', 'tenant_admin', 'super_admin'].includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403 });
    }

    const body = await request.json();
    const { key, value, category } = body as { key: string; value: unknown; category?: string };

    if (!key) {
      return NextResponse.json({ error: 'Missing key' }, { status: 400 });
    }
    if (!auth.tenantId) {
      return NextResponse.json({ error: 'Tenant ID required' }, { status: 400 });
    }

    const db = await getDb(request);
    await ensureSchemaSynced();

    const valueStr = typeof value === 'string' ? value : JSON.stringify(value);
    const cat = category || 'employee';

    // Upsert the setting (find by key + tenantId)
    const existing = await db.setting.findFirst({ where: { key, tenantId: auth.tenantId } });
    if (existing) {
      await db.setting.update({ where: { id: existing.id }, data: { value: valueStr, category: cat } });
    } else {
      await db.setting.create({
        data: {
          key,
          value: valueStr,
          category: cat,
          dataType: typeof value === 'object' ? 'json' : typeof value,
          tenantId: auth.tenantId,
        },
      });
    }

    return NextResponse.json({ ok: true, message: `Setting "${key}" saved` });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[settings-config POST] error:', msg);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
