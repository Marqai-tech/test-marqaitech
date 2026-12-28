/**
 * Exit Auto-actions — Notice Period Tracker (BUG_541) + notice-start policy (BUG_544)
 *
 *   GET  /api/separation/auto-actions[?resignationId=<id>]
 *        → { defaults, override, effective, run, canEdit }
 *          defaults  — the tenant-level selections (Setting employee/exit_auto_actions)
 *          override  — the per-exit override stored on the resignation row (or null)
 *          effective — override merged over the defaults for that exit
 *          run       — the run log (which actions already executed for that exit)
 *
 *   PUT  /api/separation/auto-actions
 *        { remindOwners?, remindBeforeDays?, itRevocation?, startFnf?,
 *          raiseBackfill?, noticeStarts?, resignationId?, clearOverride? }
 *        without resignationId → saves the tenant defaults (HR/admin only)
 *        with resignationId    → saves a per-exit override on the resignation
 *                                row; { clearOverride: true } removes it so the
 *                                exit inherits the tenant defaults again.
 *
 * The actions themselves are executed by /api/separation/auto-actions/run
 * (triggered from the tracker and by the daily cron — see that route).
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import {
  effectiveExitAutoActions,
  normalizeExitAutoActions,
  parseExitAutoRunLog,
  parseJsonObject,
  EXIT_AUTO_ACTIONS_KEY,
  EXIT_AUTO_ACTIONS_DEFAULT,
  RESIGNATION_SYNC_STATEMENTS,
} from '@/lib/notice-period';
import type { ExitAutoActions } from '@/lib/notice-period';

const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' };

/** Roles allowed to change the auto-actions / notice-start policy. */
const SETTINGS_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

export async function OPTIONS() {
  return NextResponse.json({}, { headers });
}

/** Tenant defaults straight from the Setting row (no seeding on read). */
async function readTenantDefaults(db: any, tenantId: string | null): Promise<ExitAutoActions> {
  if (!tenantId) return { ...EXIT_AUTO_ACTIONS_DEFAULT };
  try {
    const row = await db.setting.findFirst({ where: { category: 'employee', key: EXIT_AUTO_ACTIONS_KEY, tenantId } });
    if (!row) return { ...EXIT_AUTO_ACTIONS_DEFAULT };
    return normalizeExitAutoActions(JSON.parse(row.value));
  } catch {
    return { ...EXIT_AUTO_ACTIONS_DEFAULT };
  }
}

export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers });
    const tenantId = (decoded.tenantId as string) || null;
    const role = String(decoded.role || '');
    const canEdit = SETTINGS_ROLES.includes(role);

    const defaults = await readTenantDefaults(db, tenantId);
    const resignationId = new URL(request.url).searchParams.get('resignationId') || '';
    if (!resignationId) {
      return NextResponse.json({ defaults, override: null, effective: defaults, run: null, canEdit }, { headers });
    }
    const rows = (await db.$queryRawUnsafe(
      `SELECT "id","autoActions","autoRun" FROM "Resignation" WHERE "id"=$1 LIMIT 1`,
      resignationId,
    ).catch(() => []) as Array<{ id: string; autoActions: unknown; autoRun: unknown }>);
    const row = rows[0];
    if (!row) return NextResponse.json({ error: 'Resignation request not found.' }, { status: 404, headers });
    const override = parseJsonObject(row.autoActions);
    return NextResponse.json({
      defaults,
      override,
      effective: effectiveExitAutoActions(defaults, override),
      run: parseExitAutoRunLog(row.autoRun),
      canEdit,
    }, { headers });
  } catch (error) {
    console.error('[ExitAutoActions] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers });
  }
}

export async function PUT(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers });
    const tenantId = (decoded.tenantId as string) || null;
    if (!SETTINGS_ROLES.includes(String(decoded.role || ''))) {
      return NextResponse.json({ error: 'Only HR/Admin can change the exit auto-actions.' }, { status: 403, headers });
    }
    const body = await request.json();
    const resignationId = typeof body.resignationId === 'string' ? body.resignationId : '';
    const daysRaw = body.remindBeforeDays === undefined ? null : Math.round(Number(body.remindBeforeDays));
    if (daysRaw !== null && (!Number.isFinite(daysRaw) || daysRaw < 0 || daysRaw > 30)) {
      return NextResponse.json({ error: 'Remind-before days must be between 0 and 30.' }, { status: 400, headers });
    }
    const patch: Partial<ExitAutoActions> = {};
    for (const key of ['remindOwners', 'itRevocation', 'startFnf', 'raiseBackfill'] as const) {
      if (typeof body[key] === 'boolean') patch[key] = body[key];
    }
    if (daysRaw !== null) patch.remindBeforeDays = daysRaw;
    if (body.noticeStarts === 'approval' || body.noticeStarts === 'resignation_date') patch.noticeStarts = body.noticeStarts;

    // ── per-exit override ──
    if (resignationId) {
      for (const sql of RESIGNATION_SYNC_STATEMENTS) {
        try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
      }
      const rows = (await db.$queryRawUnsafe(`SELECT "id","autoActions" FROM "Resignation" WHERE "id"=$1 LIMIT 1`, resignationId)) as Array<{ id: string; autoActions: unknown }>;
      if (!rows[0]) return NextResponse.json({ error: 'Resignation request not found.' }, { status: 404, headers });
      if (body.clearOverride === true) {
        await db.$executeRawUnsafe(`UPDATE "Resignation" SET "autoActions"=NULL,"updatedAt"=NOW() WHERE "id"=$1`, resignationId);
        return NextResponse.json({ success: true, override: null }, { headers });
      }
      const current = parseJsonObject(rows[0].autoActions) || {};
      const next = { ...current, ...patch };
      await db.$executeRawUnsafe(`UPDATE "Resignation" SET "autoActions"=$1::jsonb,"updatedAt"=NOW() WHERE "id"=$2`, JSON.stringify(next), resignationId);
      try {
        await db.auditLog.create({ data: { userId: decoded.userId as string, action: 'UPDATE_EXIT_AUTO_ACTIONS_OVERRIDE', module: 'employees', details: `Per-exit auto-actions for resignation ${resignationId}: ${JSON.stringify(next)}` } });
      } catch { /* non-critical */ }
      return NextResponse.json({ success: true, override: next }, { headers });
    }

    // ── tenant defaults ──
    if (!tenantId) return NextResponse.json({ error: 'Tenant ID required' }, { status: 400, headers });
    const current = await readTenantDefaults(db, tenantId);
    const next: ExitAutoActions = normalizeExitAutoActions({ ...current, ...patch });
    const existing = await db.setting.findFirst({ where: { category: 'employee', key: EXIT_AUTO_ACTIONS_KEY, tenantId } });
    const valueStr = JSON.stringify(next);
    if (existing) {
      await db.setting.update({ where: { id: existing.id }, data: { value: valueStr, dataType: 'json' } });
    } else {
      await db.setting.create({ data: { key: EXIT_AUTO_ACTIONS_KEY, value: valueStr, category: 'employee', dataType: 'json', description: 'Exit auto-actions (Notice Period Tracker) + notice-start policy', tenantId } });
    }
    try {
      await db.auditLog.create({ data: { userId: decoded.userId as string, action: 'UPDATE_EXIT_AUTO_ACTIONS', module: 'employees', details: `Exit auto-actions saved for tenant: ${valueStr}` } });
    } catch { /* non-critical */ }
    return NextResponse.json({ success: true, defaults: next }, { headers });
  } catch (error) {
    console.error('[ExitAutoActions] PUT failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers });
  }
}
