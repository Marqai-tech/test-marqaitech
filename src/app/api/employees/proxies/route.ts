/* eslint-disable @typescript-eslint/no-explicit-any -- ApprovalProxy is a runtime-ensured raw-SQL table without Prisma types (engine pattern) */
/**
 * GET / POST / DELETE /api/employees/proxies — approval proxy delegations
 * (BUG_524). Backs the "ApprovalProxy" rows the approval engine reads via
 * activeProxiesFor(): while a delegation is active (and within its date
 * window, and matching the request type when scoped) the proxy user can act
 * on the principal's pending approval levels and the decision is logged
 * "via proxy".
 *
 * GET               — list the tenant's delegations with resolved user names,
 *                     plus the tenant user list the picker needs
 * POST              — upsert:
 *                       { id?, principalUserId, proxyUserId, fromDate?, toDate?,
 *                         requestTypes: string[], active }
 *                     id → partial update (active toggle / edit); otherwise create.
 *                     Validates principal ≠ proxy and that both are tenant users.
 * DELETE ?id=       — remove a delegation
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';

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

/* Same DDL as the engine's ensureTables — keeps the table present even before
   the first engine call so the management page works on a fresh tenant. */
async function ensureProxyTable(db: any): Promise<void> {
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "ApprovalProxy" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL,
      "principalUserId" TEXT NOT NULL,
      "proxyUserId" TEXT NOT NULL,
      "fromDate" TIMESTAMPTZ(6),
      "toDate" TIMESTAMPTZ(6),
      "requestTypes" JSONB,
      "active" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
}

function jsonbArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p.map(String) : [];
    } catch { return []; }
  }
  return [];
}

function parseDate(v: unknown): Date | null {
  if (!v) return null;
  const d = new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}

async function resolveUsers(db: any, ids: Set<string>): Promise<Map<string, { name: string; email: string; role: string }>> {
  const byId = new Map<string, { name: string; email: string; role: string }>();
  if (!ids.size) return byId;
  try {
    const users = await db.user.findMany({
      where: { id: { in: [...ids].slice(0, 400) } },
      select: { id: true, name: true, email: true, role: true },
    });
    for (const u of users) byId.set(u.id, { name: u.name || u.email || u.id, email: u.email || '', role: u.role || '' });
  } catch { /* names stay unresolved */ }
  return byId;
}

export async function GET(req: NextRequest) {
  const db = await getDb(req);
  try {
    const auth = await getAuthInfo(req);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!ADMIN_ROLES.includes(auth.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: corsHeaders() });
    if (!auth.tenantId) return NextResponse.json({ error: 'Tenant context missing' }, { status: 400, headers: corsHeaders() });

    await ensureProxyTable(db);
    const rows = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT * FROM "ApprovalProxy" WHERE "tenantId" = $1 ORDER BY "createdAt" DESC LIMIT 300`,
      auth.tenantId,
    );

    const ids = new Set<string>();
    for (const r of rows) {
      if (r.principalUserId) ids.add(String(r.principalUserId));
      if (r.proxyUserId) ids.add(String(r.proxyUserId));
    }
    const usersById = await resolveUsers(db, ids);

    const proxies = rows.map((r) => {
      const principal = usersById.get(String(r.principalUserId));
      const proxy = usersById.get(String(r.proxyUserId));
      return {
        id: String(r.id),
        principalUserId: String(r.principalUserId || ''),
        principalName: principal?.name || null,
        principalEmail: principal?.email || null,
        proxyUserId: String(r.proxyUserId || ''),
        proxyName: proxy?.name || null,
        proxyEmail: proxy?.email || null,
        fromDate: r.fromDate ? new Date(r.fromDate as Date).toISOString() : null,
        toDate: r.toDate ? new Date(r.toDate as Date).toISOString() : null,
        requestTypes: jsonbArray(r.requestTypes),
        active: Boolean(r.active),
        createdAt: r.createdAt ? new Date(r.createdAt as Date).toISOString() : null,
      };
    });

    // Picker source — the tenant's user accounts (approval audiences are users).
    let users: Array<{ id: string; name: string; email: string; role: string }> = [];
    try {
      users = await db.user.findMany({
        where: { tenantId: auth.tenantId, status: 'active' },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { name: 'asc' },
        take: 300,
      });
    } catch { /* picker stays empty */ }

    return NextResponse.json({ proxies, users }, { headers: corsHeaders() });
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

    await ensureProxyTable(db);
    const body = await req.json().catch(() => ({} as Record<string, unknown>));

    // Partial update (active toggle / edit) — everything but id is optional.
    const id = body.id ? String(body.id) : '';
    if (id) {
      const data: Record<string, unknown> = {};
      if (body.principalUserId !== undefined) data.principalUserId = String(body.principalUserId);
      if (body.proxyUserId !== undefined) data.proxyUserId = String(body.proxyUserId);
      if (body.fromDate !== undefined) data.fromDate = parseDate(body.fromDate);
      if (body.toDate !== undefined) data.toDate = parseDate(body.toDate);
      if (body.requestTypes !== undefined) {
        const types = Array.isArray(body.requestTypes) ? body.requestTypes.map(String).filter(Boolean) : [];
        data.requestTypes = JSON.stringify(types);
      }
      if (body.active !== undefined) data.active = Boolean(body.active);
      if (data.principalUserId && data.proxyUserId && data.principalUserId === data.proxyUserId) {
        return NextResponse.json({ error: 'Principal and proxy must be different users' }, { status: 400, headers: corsHeaders() });
      }
      if (!Object.keys(data).length) {
        return NextResponse.json({ error: 'Nothing to update' }, { status: 400, headers: corsHeaders() });
      }
      // Params: $1 = id, $2 = tenantId, $3.. = the data values.
      const updated = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `UPDATE "ApprovalProxy" SET ${Object.keys(data).map((k, i) => `"${k}" = $${i + 3}`).join(', ')}
          WHERE "id" = $1 AND "tenantId" = $2 RETURNING *`,
        id, auth.tenantId, ...Object.values(data),
      );
      if (!updated.length) return NextResponse.json({ error: 'Proxy delegation not found' }, { status: 404, headers: corsHeaders() });
      try {
        await db.auditLog.create({
          data: { userId: auth.userId, action: 'PROXY_UPDATED', module: 'employees', details: `Approval proxy delegation ${id} updated (${Object.keys(data).join(', ')})` },
        });
      } catch { /* audit is non-critical */ }
      return NextResponse.json({ ok: true, proxy: updated[0], message: 'Proxy delegation updated' }, { headers: corsHeaders() });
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
      where: { id: { in: [principalUserId, proxyUserId] }, tenantId: auth.tenantId },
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
    const active = body.active === undefined ? true : Boolean(body.active);
    const fromDate = parseDate(body.fromDate);
    const toDate = parseDate(body.toDate);
    if (fromDate && toDate && toDate < fromDate) {
      return NextResponse.json({ error: 'The "to" date must be on or after the "from" date' }, { status: 400, headers: corsHeaders() });
    }

    const newId = `apx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    await db.$executeRawUnsafe(
      `INSERT INTO "ApprovalProxy" ("id","tenantId","principalUserId","proxyUserId","fromDate","toDate","requestTypes","active","createdAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())`,
      newId, auth.tenantId, principalUserId, proxyUserId, fromDate, toDate, JSON.stringify(types), active,
    );

    try {
      await db.auditLog.create({
        data: {
          userId: auth.userId,
          action: 'PROXY_ASSIGNED',
          module: 'employees',
          details: `Approval proxy: ${nameOf(principalUserId)} -> ${nameOf(proxyUserId)}${types.length ? `, types: ${types.join(', ')}` : ', all request types'}, active: ${active}`,
        },
      });
    } catch { /* audit is non-critical */ }

    return NextResponse.json({ ok: true, id: newId, message: 'Proxy delegation saved' }, { status: 201, headers: corsHeaders() });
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

    await ensureProxyTable(db);
    const deleted = await db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `DELETE FROM "ApprovalProxy" WHERE "id" = $1 AND "tenantId" = $2 RETURNING *`, id, auth.tenantId,
    );
    if (!deleted.length) return NextResponse.json({ error: 'Proxy delegation not found' }, { status: 404, headers: corsHeaders() });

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
