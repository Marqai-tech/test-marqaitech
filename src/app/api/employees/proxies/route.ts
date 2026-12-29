/* eslint-disable @typescript-eslint/no-explicit-any -- ApprovalProxy is a runtime-ensured raw-SQL table without Prisma types (engine pattern) */
/**
 * GET / POST / DELETE /api/employees/proxies — approval proxy delegations
 * (BUG_524, HRMS_BUG_267-278). Backs the "ApprovalProxy" rows the approval
 * engine reads via activeProxiesFor() AND — through @/lib/proxy-delegations —
 * the leave workflow (LeaveProxyDelegation mirror): while a delegation is
 * active the proxy acts on the principal's pending approvals "on behalf of"
 * them and every decision is logged as made via proxy.
 *
 * GET                         — the tenant's delegations with resolved names,
 *                               employee codes, scope, permissions and status,
 *                               plus the tenant user list the picker needs and
 *                               the Awaiting-action data (requests stuck with
 *                               an approver past the SLA).
 *     ?summary=1              — light payload { counts:{ active, overdue } } for tab badges
 * POST { …fields }            — create a delegation:
 *     { principalUserId, proxyUserId, fromDate?, toDate?, requestTypes?,
 *       activationCondition?, slaHours?, maxLeaveDays?, leaveTypeIds?,
 *       permissions?, reason?, active }
 * POST { id, …fields }        — partial update (enable/disable toggle, edit)
 * POST { action:'route', leaveRequestId, proxyUserId }
 *                             — HRMS_BUG_270: route a stuck request to a proxy
 * DELETE ?id=                 — remove a delegation (data hygiene; the UI retires
 *                               delegations through the Enabled toggle so history
 *                               is kept — HRMS_BUG_276)
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import {
  ACTIVATION_OPTIONS, PERMISSION_KEYS, PERMISSION_LABELS, activationLabel,
  backfillProxyMirrors, ensureProxyStores, jsonArr, listOverdueLeaveRequests,
  mirrorApprovalProxyToLeave, normalizeActivationCondition, normalizePermissions, routeLeaveToProxy,
  type OverdueLeaveRequest,
} from '@/lib/proxy-delegations';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

const ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

function parseDate(v: unknown): Date | null {
  if (!v) return null;
  const d = new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}

function isoOrNull(v: unknown): string | null {
  if (!v) return null;
  const d = new Date(v as Date);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function dateOnly(v: unknown): string | null {
  if (!v) return null;
  const d = new Date(v as Date);
  if (isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

type Person = { name: string; email: string; role: string; employeeId: string; employeeCode: string; userId: string | null };

type ProxyRow = {
  id: string; principalUserId: string; principalName: string | null; principalEmail: string | null; principalEmployeeId: string | null; principalEmployeeCode: string;
  proxyUserId: string; proxyName: string | null; proxyEmail: string | null; proxyEmployeeId: string | null; proxyEmployeeCode: string;
  fromDate: string | null; toDate: string | null; requestTypes: string[]; activationCondition: string; activationLabel: string; slaHours: number;
  maxLeaveDays: number; leaveTypeIds: string[]; permissions: Record<string, boolean>; reason: string; active: boolean; status: string;
  createdAt: string | null; updatedAt: string | null;
};
type UserOption = { id: string; name: string; email: string; role: string; employeeId: string; employeeCode: string };

async function resolveUsers(db: any, ids: Set<string>): Promise<Map<string, Person>> {
  const byId = new Map<string, Person>();
  if (!ids.size) return byId;
  try {
    const users = await db.user.findMany({
      where: { id: { in: [...ids].slice(0, 400) } },
      select: { id: true, name: true, email: true, role: true },
    });
    for (const u of users) byId.set(u.id, { name: u.name || u.email || u.id, email: u.email || '', role: u.role || '', employeeId: '', employeeCode: '', userId: u.id });
    // Employee codes + ids for the avatars / list (HRMS_BUG_273)
    try {
      const emps = await db.$queryRawUnsafe(
        `SELECT id, "userId", "employeeId" FROM "Employee" WHERE "userId" = ANY($1::text[])`, [...ids],
      ) as Array<{ id: string; userId: string | null; employeeId: string | null }>;
      for (const e of emps) {
        const p = byId.get(String(e.userId));
        if (p) { p.employeeId = e.id; p.employeeCode = e.employeeId || ''; }
      }
    } catch { /* codes stay empty */ }
  } catch { /* names stay unresolved */ }
  return byId;
}

function computeStatus(from: string | null, to: string | null, active: boolean): 'active' | 'scheduled' | 'expired' | 'disabled' {
  if (!active) return 'disabled';
  const today = new Date();
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (from) { const f = new Date(from + 'T00:00:00'); if (!isNaN(f.getTime()) && f.getTime() > t0) return 'scheduled'; }
  if (to) { const t = new Date(to + 'T00:00:00'); if (!isNaN(t.getTime()) && t.getTime() < t0) return 'expired'; }
  return 'active';
}

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!ADMIN_ROLES.includes(auth.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });
    const tenantId = auth.tenantId;

    await ensureProxyStores(db);
    // HRMS_BUG_267 — rows written by either API before the stores were bridged
    // get their counterpart now so the list (and both engines) see everything.
    await backfillProxyMirrors(db, tenantId).catch(() => {});

    // Light payload for tab badges (HRMS_BUG_277)
    if (new URL(req.url).searchParams.get('summary') === '1') {
      const rows: Array<Record<string, unknown>> = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT "fromDate", "toDate", "active" FROM "ApprovalProxy" WHERE "tenantId" = $1`, tenantId,
      ).catch(() => [] as Array<Record<string, unknown>>);
      const active = rows.filter((r) => computeStatus(dateOnly(r.fromDate), dateOnly(r.toDate), Boolean(r.active)) === 'active').length;
      const overdue = (await listOverdueLeaveRequests(db, tenantId).catch(() => [] as OverdueLeaveRequest[])).filter((o) => o.overdue).length;
      return NextResponse.json({ counts: { active, overdue } }, { headers: corsHeaders() });
    }

    const rows: Array<Record<string, unknown>> = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM "ApprovalProxy" WHERE "tenantId" = $1 ORDER BY "createdAt" DESC LIMIT 300`,
      tenantId,
    );

    const ids = new Set<string>();
    for (const r of rows) {
      if (r.principalUserId) ids.add(String(r.principalUserId));
      if (r.proxyUserId) ids.add(String(r.proxyUserId));
    }
    const usersById = await resolveUsers(db, ids);

    const proxies: ProxyRow[] = rows.map((r: Record<string, unknown>): ProxyRow => {
      const principal = usersById.get(String(r.principalUserId));
      const proxy = usersById.get(String(r.proxyUserId));
      const from = dateOnly(r.fromDate);
      const to = dateOnly(r.toDate);
      const active = Boolean(r.active);
      const types = jsonArr(r.requestTypes);
      return {
        id: String(r.id),
        principalUserId: String(r.principalUserId || ''),
        principalName: principal?.name || null,
        principalEmail: principal?.email || null,
        principalEmployeeId: principal?.employeeId || null,
        principalEmployeeCode: principal?.employeeCode || '',
        proxyUserId: String(r.proxyUserId || ''),
        proxyName: proxy?.name || null,
        proxyEmail: proxy?.email || null,
        proxyEmployeeId: proxy?.employeeId || null,
        proxyEmployeeCode: proxy?.employeeCode || '',
        fromDate: isoOrNull(r.fromDate),
        toDate: isoOrNull(r.toDate),
        requestTypes: types,
        // HRMS_BUG_271/272/275 — persisted scope fields
        activationCondition: normalizeActivationCondition(r.activationCondition),
        activationLabel: activationLabel(r.activationCondition, Number(r.slaHours) || 24),
        slaHours: Number(r.slaHours) || 24,
        maxLeaveDays: Number(r.maxLeaveDays) || 0,
        leaveTypeIds: jsonArr(r.leaveTypeIds),
        permissions: normalizePermissions(r.permissions),
        reason: r.reason ? String(r.reason) : '',
        active,
        status: computeStatus(from, to, active),
        createdAt: isoOrNull(r.createdAt),
        updatedAt: isoOrNull(r.updatedAt),
      };
    });

    // Picker source — the tenant's user accounts (approval audiences are users).
    let users: UserOption[] = [];
    try {
      const list: Array<{ id: string; name: string | null; email: string | null; role: string | null }> = await db.user.findMany({
        where: { tenantId, status: 'active' },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { name: 'asc' },
        take: 300,
      });
      const byId = await resolveUsers(db, new Set(list.map((u: { id: string }) => u.id)));
      users = list.map((u: { id: string; name: string | null; email: string | null; role: string | null }): UserOption => {
        const p = byId.get(u.id);
        return { id: u.id, name: u.name || u.email || u.id, email: u.email || '', role: u.role || '', employeeId: p?.employeeId || '', employeeCode: p?.employeeCode || '' };
      });
    } catch { /* picker stays empty */ }

    // Leave types for the scope picker / chips (HRMS_BUG_272)
    let leaveTypes: Array<{ id: string; name: string; code: string }> = [];
    try {
      leaveTypes = await db.$queryRawUnsafe(
        `SELECT id, name, code FROM "LeaveType" WHERE status = 'active' ORDER BY name ASC LIMIT 100`,
      ) as Array<{ id: string; name: string; code: string }>;
    } catch { /* leave types unavailable */ }

    // Awaiting action — requests stuck with an approver past the SLA (HRMS_BUG_269)
    const awaiting = await listOverdueLeaveRequests(db, tenantId, 24).catch(() => [] as OverdueLeaveRequest[]);

    return NextResponse.json({
      proxies, users, leaveTypes,
      activationOptions: ACTIVATION_OPTIONS,
      permissionKeys: PERMISSION_KEYS,
      permissionLabels: PERMISSION_LABELS,
      awaiting,
      counts: {
        active: proxies.filter((p) => p.status === 'active').length,
        scheduled: proxies.filter((p) => p.status === 'scheduled').length,
        overdue: awaiting.filter((a) => a.overdue).length,
      },
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('proxies GET error:', error);
    return NextResponse.json({ error: 'Failed to load proxy delegations' }, { status: 500, headers: corsHeaders() });
  }
}

export async function POST(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!ADMIN_ROLES.includes(auth.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });
    const tenantId = auth.tenantId;

    await ensureProxyStores(db);
    const body = await req.json().catch(() => ({} as Record<string, unknown>));

    // HRMS_BUG_270 — route a stuck leave request to the chosen proxy
    if (body.action === 'route') {
      const leaveRequestId = String(body.leaveRequestId || '').trim();
      const proxyUserId = String(body.proxyUserId || '').trim();
      if (!leaveRequestId || !proxyUserId) return NextResponse.json({ error: 'leaveRequestId and proxyUserId are required' }, { status: 400, headers: corsHeaders() });
      const result = await routeLeaveToProxy(db, tenantId, leaveRequestId, proxyUserId, { actorUserId: auth.userId, reason: body.reason ? String(body.reason) : undefined });
      if (!result.ok) return NextResponse.json({ error: result.error || 'Failed to route the request' }, { status: 400, headers: corsHeaders() });
      const awaiting = await listOverdueLeaveRequests(db, tenantId, 24).catch(() => [] as OverdueLeaveRequest[]);
      return NextResponse.json({ ok: true, message: 'Request routed to the proxy — they have been notified', awaiting }, { headers: corsHeaders() });
    }

    // Partial update (active toggle / edit) — everything but id is optional.
    const id = body.id ? String(body.id) : '';
    if (id) {
      const existing = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT * FROM "ApprovalProxy" WHERE "id" = $1 AND "tenantId" = $2 LIMIT 1`, id, tenantId,
      );
      if (!existing.length) return NextResponse.json({ error: 'Proxy delegation not found' }, { status: 404, headers: corsHeaders() });
      const cur = existing[0];
      const data: Record<string, unknown> = {};
      if (body.principalUserId !== undefined) data.principalUserId = String(body.principalUserId);
      if (body.proxyUserId !== undefined) data.proxyUserId = String(body.proxyUserId);
      if (body.fromDate !== undefined) data.fromDate = parseDate(body.fromDate);
      if (body.toDate !== undefined) data.toDate = parseDate(body.toDate);
      if (body.requestTypes !== undefined) {
        const types = Array.isArray(body.requestTypes) ? body.requestTypes.map(String).filter(Boolean) : [];
        data.requestTypes = JSON.stringify(types);
      }
      if (body.leaveTypeIds !== undefined) {
        const lts = Array.isArray(body.leaveTypeIds) ? body.leaveTypeIds.map(String).filter(Boolean) : [];
        data.leaveTypeIds = JSON.stringify(lts);
      }
      if (body.activationCondition !== undefined) data.activationCondition = normalizeActivationCondition(body.activationCondition);
      if (body.slaHours !== undefined) data.slaHours = Math.max(1, Math.round(Number(body.slaHours) || 24));
      if (body.maxLeaveDays !== undefined) data.maxLeaveDays = Math.max(0, Math.round(Number(body.maxLeaveDays) || 0));
      if (body.permissions !== undefined) data.permissions = JSON.stringify(normalizePermissions({ ...normalizePermissions(cur.permissions), ...(body.permissions as Record<string, unknown>) }));
      if (body.reason !== undefined) data.reason = body.reason ? String(body.reason) : null;
      if (body.active !== undefined) data.active = Boolean(body.active);
      const effPrincipal = String(data.principalUserId ?? cur.principalUserId);
      const effProxy = String(data.proxyUserId ?? cur.proxyUserId);
      if (effPrincipal === effProxy) {
        return NextResponse.json({ error: 'Principal and proxy must be different users' }, { status: 400, headers: corsHeaders() });
      }
      const effFrom = data.fromDate !== undefined ? data.fromDate as Date | null : (cur.fromDate ? new Date(cur.fromDate as Date) : null);
      const effTo = data.toDate !== undefined ? data.toDate as Date | null : (cur.toDate ? new Date(cur.toDate as Date) : null);
      if (effFrom && effTo && effTo < effFrom) {
        return NextResponse.json({ error: 'The "to" date must be on or after the "from" date' }, { status: 400, headers: corsHeaders() });
      }
      if (data.principalUserId !== undefined || data.proxyUserId !== undefined) {
        const found = await db.user.count({ where: { id: { in: [effPrincipal, effProxy] }, tenantId } });
        if (found < 2) return NextResponse.json({ error: 'Principal and proxy must both be users of this tenant' }, { status: 400, headers: corsHeaders() });
      }
      if (!Object.keys(data).length) {
        return NextResponse.json({ error: 'Nothing to update' }, { status: 400, headers: corsHeaders() });
      }
      data.updatedAt = new Date();
      // Params: $1 = id, $2 = tenantId, $3.. = the data values.
      const updated = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `UPDATE "ApprovalProxy" SET ${Object.keys(data).map((k, i) => `"${k}" = $${i + 3}`).join(', ')}
          WHERE "id" = $1 AND "tenantId" = $2 RETURNING *`,
        id, tenantId, ...Object.values(data),
      );
      // HRMS_BUG_267 — keep the leave engine's copy in step (enable/disable, scope, dates…)
      const mirrored = await mirrorApprovalProxyToLeave(db, tenantId, id);
      try {
        await db.auditLog.create({
          data: { userId: auth.userId, action: 'PROXY_UPDATED', module: 'employees', details: `Approval proxy delegation ${id} updated (${Object.keys(data).join(', ')})` },
        });
      } catch { /* audit is non-critical */ }
      return NextResponse.json({ ok: true, proxy: updated[0], mirrored, message: 'Proxy delegation updated' }, { headers: corsHeaders() });
    }

    // Create.
    const principalUserId = String(body.principalUserId || '').trim();
    const proxyUserId = String(body.proxyUserId || '').trim();
    if (!principalUserId || !proxyUserId) {
      return NextResponse.json({ error: 'principalUserId and proxyUserId are required' }, { status: 400, headers: corsHeaders() });
    }
    if (principalUserId === proxyUserId) {
      return NextResponse.json({ error: 'Principal and proxy must be different users' }, { status: 400, headers: corsHeaders() });
    }
    const found = await db.user.findMany({
      where: { id: { in: [principalUserId, proxyUserId] }, tenantId },
      select: { id: true, name: true, email: true },
    });
    if (found.length < 2) {
      return NextResponse.json({ error: 'Principal and proxy must both be users of this tenant' }, { status: 400, headers: corsHeaders() });
    }
    const nameOf = (uid: string) => {
      const u = found.find((x: { id: string }) => x.id === uid);
      return u ? (u.name || u.email || uid) : uid;
    };

    const types = Array.isArray(body.requestTypes) ? body.requestTypes.map(String).filter(Boolean) : [];
    const leaveTypeIds = Array.isArray(body.leaveTypeIds) ? body.leaveTypeIds.map(String).filter(Boolean) : [];
    const active = body.active === undefined ? true : Boolean(body.active);
    const fromDate = parseDate(body.fromDate);
    const toDate = parseDate(body.toDate);
    if (fromDate && toDate && toDate < fromDate) {
      return NextResponse.json({ error: 'The "to" date must be on or after the "from" date' }, { status: 400, headers: corsHeaders() });
    }
    // HRMS_BUG_271 — "Activate when" persisted with its SLA hours
    const activationCondition = normalizeActivationCondition(body.activationCondition);
    const slaHours = Math.max(1, Math.round(Number(body.slaHours) || 24));
    const maxLeaveDays = Math.max(0, Math.round(Number(body.maxLeaveDays) || 0));
    const permissions = normalizePermissions(body.permissions);
    const reason = body.reason ? String(body.reason).trim().slice(0, 500) : null;

    const newId = `apx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "ApprovalProxy" ("id","tenantId","principalUserId","proxyUserId","fromDate","toDate","requestTypes","active","createdAt","updatedAt",
        "activationCondition","slaHours","maxLeaveDays","permissions","reason","leaveTypeIds")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW(),$9,$10,$11,$12::jsonb,$13,$14::jsonb)`,
      newId, tenantId, principalUserId, proxyUserId, fromDate, toDate, JSON.stringify(types), active,
      activationCondition, slaHours, maxLeaveDays, JSON.stringify(permissions), reason, JSON.stringify(leaveTypeIds),
    );
    // HRMS_BUG_267 — mirror into the leave store so the leave workflow routes to the proxy too
    const mirrored = await mirrorApprovalProxyToLeave(db, tenantId, newId);

    try {
      await db.auditLog.create({
        data: {
          userId: auth.userId,
          action: 'PROXY_ASSIGNED',
          module: 'employees',
          details: `Approval proxy: ${nameOf(principalUserId)} -> ${nameOf(proxyUserId)} (${activationLabel(activationCondition, slaHours)}${maxLeaveDays ? `, up to ${maxLeaveDays} days` : ''}${types.length ? `, types: ${types.join(', ')}` : ''}), active: ${active}`,
        },
      });
    } catch { /* audit is non-critical */ }

    return NextResponse.json({ ok: true, id: newId, mirrored, message: 'Proxy delegation saved' }, { status: 201, headers: corsHeaders() });
  } catch (error) {
    console.error('proxies POST error:', error);
    return NextResponse.json({ error: 'Failed to save the proxy delegation' }, { status: 500, headers: corsHeaders() });
  }
}

export async function DELETE(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!ADMIN_ROLES.includes(auth.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });

    const id = new URL(req.url).searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id query parameter is required' }, { status: 400, headers: corsHeaders() });

    await ensureProxyStores(db);
    const deleted = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `DELETE FROM "ApprovalProxy" WHERE "id" = $1 AND "tenantId" = $2 RETURNING *`, id, auth.tenantId,
    );
    if (!deleted.length) return NextResponse.json({ error: 'Proxy delegation not found' }, { status: 404, headers: corsHeaders() });
    // HRMS_BUG_267 — the leave-engine mirror goes with it
    await db.$executeRawUnsafe(`DELETE FROM "LeaveProxyDelegation" WHERE "approvalProxyId" = $1 AND "tenantId" = $2`, id, auth.tenantId).catch(() => {});

    try {
      await db.auditLog.create({
        data: { userId: auth.userId, action: 'PROXY_DELETED', module: 'employees', details: `Approval proxy delegation ${id} deleted` },
      });
    } catch { /* audit is non-critical */ }

    return NextResponse.json({ ok: true, message: 'Proxy delegation deleted' }, { headers: corsHeaders() });
  } catch (error) {
    console.error('proxies DELETE error:', error);
    return NextResponse.json({ error: 'Failed to delete the proxy delegation' }, { status: 500, headers: corsHeaders() });
  }
}
