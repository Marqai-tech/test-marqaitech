import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { resolveAuthenticatedUser } from '@/lib/auth-resolve';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';
import {
  DATA_SCOPES,
  ROLE_SCOPE_MODULE_KEY,
  moduleActionsToPermissions,
  readRoleDataScope,
  requireRbacAdmin,
  roleUsageCounts,
  toDataScope,
  writeRoleDataScope,
} from '../_lib/require-permission';
import { isSharedDb, keyFromName } from '../_lib/tenant-scope';

// Ensure this route is always dynamically rendered (never cached)
export const dynamic = 'force-dynamic';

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

// GET /api/rbac/roles - List roles
// BUG_549 — every role carries `used` (real number of users: UserRoleAssignment
// rows + users whose legacy User.role key matches) and `dataScope`.
export async function GET(request: Request) {
  const t0 = Date.now();
  try {
    const { user } = await resolveAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404, headers: corsHeaders() }
      );
    }
    const db = await getDb(request);
    const shared = isSharedDb(db);
    const isSuper = user.role === 'super_admin';

    const { searchParams } = new URL(request.url);
    const rawTenantId = searchParams.get('tenantId');
    const rawCompanyId = searchParams.get('companyId');
    const search = searchParams.get('search');
    const includePermissions = searchParams.get('includePermissions') === '1';
    const activeOnly = searchParams.get('activeOnly') === '1';

    // Treat empty string same as null (no filter)
    const tenantId = rawTenantId && rawTenantId.trim() !== '' ? rawTenantId : null;
    const companyId = rawCompanyId && rawCompanyId.trim() !== '' ? rawCompanyId : null;

    // Build where clause based on user role using AND to combine conditions properly
    const andConditions: Record<string, unknown>[] = [];

    // Tenant filter — only needed on the shared platform DB (a dedicated
    // tenant DB already isolates the rows; filtering by the JWT tenantId there
    // hid the tenant's own roles from QA / legacy accounts whose JWT points
    // at another tenant — BUG_545).
    if (shared) {
      if (isSuper) {
        if (tenantId) {
          andConditions.push({ OR: [{ tenantId }, { tenantId: null }] });
        }
      } else {
        andConditions.push({ OR: [{ tenantId: user.tenantId }, { tenantId: null }] });
      }
    }

    // Company filter (combined with AND, not overwriting tenant filter)
    if (companyId) {
      andConditions.push({ OR: [{ companyId }, { companyId: null }] });
    }

    // Search filter
    if (search) {
      andConditions.push({
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { key: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      });
    }

    if (activeOnly) andConditions.push({ status: 'active' });

    const where: Record<string, unknown> = andConditions.length > 0
      ? { AND: andConditions }
      : {};

    const tQ = Date.now();
    const roles = await db.role.findMany({
      where,
      include: {
        ...(includePermissions
          ? {
              permissions: {
                include: {
                  permission: {
                    include: {
                      module: true,
                    },
                  },
                },
              },
            }
          : {}),
        tenant: {
          select: { id: true, name: true, slug: true },
        },
        company: {
          select: { id: true, name: true, code: true },
        },
        // BUG_549 — role-level data scope (RoleModuleAccessSettings '_default')
        accessSettings: { where: { moduleKey: ROLE_SCOPE_MODULE_KEY }, take: 1, select: { recordScope: true } },
        _count: {
          select: {
            userRoles: true,
            permissions: true,
          },
        },
      },
      orderBy: [{ level: 'asc' }, { name: 'asc' }],
    });
    const queryMs = Date.now() - tQ;

    // LIVE FIX (role dropdown duplicates): the same role can exist BOTH as a
    // global row (tenantId null) and as a tenant-specific copy — and repeated
    // seed/repair runs can leave same-key rows. Every role dropdown in the UI
    // (Add Employee, Tenant Management RBAC, user assignment) reads this one
    // endpoint, so de-duplicate HERE: one role per lowercase key (tenant
    // copies win over global ones), then one per lowercase display name.
    const seenKey = new Map<string, number>();
    roles.forEach((r, idx) => {
      const k = String(r.key || '').trim().toLowerCase();
      if (!k) return;
      const prev = seenKey.get(k);
      if (prev === undefined) { seenKey.set(k, idx); return; }
      // Prefer the tenant-specific row (tenantId set) over the global copy.
      const prevRole = roles[prev];
      if (r.tenantId && !prevRole.tenantId) seenKey.set(k, idx);
    });
    const byKeyDeduped = roles.filter((r, idx) => {
      const k = String(r.key || '').trim().toLowerCase();
      if (!k) return true;
      return seenKey.get(k) === idx;
    });
    const seenName = new Set<string>();
    const crossScopeDeduped = byKeyDeduped.filter((r) => {
      const n = String(r.name || r.key || '').trim().toLowerCase();
      if (!n) return true;
      if (seenName.has(n)) return false;
      seenName.add(n);
      return true;
    });

    // BUG_549 — "Used" = real number of users (assignments + legacy role keys)
    const usage = await roleUsageCounts(db, crossScopeDeduped, shared ? user.tenantId : null, isSuper);

    const formattedRoles = crossScopeDeduped.map((role) => ({
      id: role.id,
      name: role.name,
      key: role.key,
      description: role.description,
      isSystem: role.isSystem,
      level: role.level,
      tenantId: role.tenantId,
      companyId: role.companyId,
      status: role.status,
      createdBy: role.createdBy,
      permissions: includePermissions && 'permissions' in role
        ? (role.permissions as unknown as Array<{
            id: string;
            granted: boolean;
            permission: { id: string; action: string; module: { id: string; key: string; name: string; category: string } | null } | null;
          }>)
            .filter((rp) => rp.permission && rp.permission.module)
            .map((rp) => ({
              id: rp.id,
              granted: rp.granted,
              permission: {
                id: rp.permission!.id,
                action: rp.permission!.action,
                module: {
                  id: rp.permission!.module!.id,
                  key: rp.permission!.module!.key,
                  name: rp.permission!.module!.name,
                  category: rp.permission!.module!.category,
                },
              },
            }))
        : [],
      tenant: role.tenant || null,
      company: role.company || null,
      _count: { userRoles: role._count.userRoles, permissions: role._count.permissions },
      userCount: (usage[role.id]?.used ?? role._count.userRoles),
      used: (usage[role.id]?.used ?? role._count.userRoles),
      legacyUserCount: usage[role.id]?.legacy ?? 0,
      permissionCount: role._count.permissions,
      dataScope: toDataScope((role.accessSettings as Array<{ recordScope: string | null }> | undefined)?.[0]?.recordScope) || null,
      createdAt: role.createdAt,
      updatedAt: role.updatedAt,
    }));

    // 2026-12 DEDUP (display guarantee) — legacy databases still carry multiple
    // registry rows per role key (5+ copies from the pre-idempotency seed bug,
    // fixed in the seed route). Until the cleanup converges, every dropdown fed
    // by this endpoint showed the same role once per copy. Dedupe by key within
    // the same tenant/company scope: keep the row with the most assignments
    // (most meaningful), tie-break on the oldest row (what the seed resolves to).
    type FormattedRole = (typeof formattedRoles)[number];
    const byScope = new Map<string, FormattedRole>();
    for (const role of formattedRoles) {
      const scope = `${role.tenantId || ''}|${role.companyId || ''}|${role.key}`;
      const prev = byScope.get(scope);
      if (!prev) {
        byScope.set(scope, role);
        continue;
      }
      const better =
        role._count.userRoles > prev._count.userRoles ||
        (role._count.userRoles === prev._count.userRoles && role.createdAt < prev.createdAt);
      if (better) byScope.set(scope, role);
    }
    const dedupedRoles = [...byScope.values()];

    return NextResponse.json(
      { roles: dedupedRoles, total: dedupedRoles.length, dataScopes: DATA_SCOPES },
      {
        headers: {
          ...corsHeaders(),
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Server-Timing': `query;dur=${queryMs},total;dur=${Date.now() - t0}`,
        },
      }
    );
  } catch (error) {
    console.error('Get roles error:', error);
    const errMsg = error instanceof Error ? error.message : 'Unknown error';
    // If RBAC tables don't exist yet, return empty array instead of error
    if (errMsg.includes('does not exist') || errMsg.includes('relation')) {
      return NextResponse.json(
        { roles: [], total: 0, needsSeed: true },
        { headers: corsHeaders() }
      );
    }
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/**
 * POST /api/rbac/roles - Create a role (BUG_549 / BUG_550)
 * Body: { name, key?, description?, tenantId?, companyId?, level?, status?,
 *         dataScope?: 'own'|'team'|'department'|'branch'|'all',
 *         permissions?: [{ permissionId, granted }],
 *         moduleActions?: { [moduleKey]: ['view','edit', …] } }
 * The key is derived from the name when omitted; the role is saved for the
 * caller's tenant (Super Admin: the selected ?tenantId= / body.tenantId) so it
 * appears in the Company masters list and in the Add Employee role dropdown
 * immediately (both read GET /api/rbac/roles).
 */
export async function POST(request: Request) {
  try {
    const { user } = await resolveAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404, headers: corsHeaders() }
      );
    }
    const db = await getDb(request);

    // BUG_551 — deny by default unless the role matrix allows role management
    const deny = await requireRbacAdmin(db, user, { request, corsHeaders: corsHeaders() });
    if (deny) return deny;

    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const body = await request.json();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const key = typeof body.key === 'string' && body.key.trim() ? body.key.trim() : keyFromName(name);

    if (!name || !key) {
      return NextResponse.json(
        { error: 'Name and key are required' },
        { status: 400, headers: corsHeaders() }
      );
    }

    // Validate key format (alphanumeric and underscores only)
    if (!/^[a-z][a-z0-9_]*$/.test(key)) {
      return NextResponse.json(
        { error: 'Role key must start with a lowercase letter and contain only lowercase letters, numbers, and underscores' },
        { status: 400, headers: corsHeaders() }
      );
    }

    const queryTenantId = new URL(request.url).searchParams.get('tenantId');

    // Determine the tenantId for the new role
    const bodyTenantId = typeof body.tenantId === 'string' && body.tenantId.trim() !== '' ? body.tenantId : null;
    let roleTenantId: string | null = bodyTenantId || (queryTenantId || null);

    if (user.role === 'super_admin') {
      // Super admin creates for the selected tenant (query/body) or globally
    } else {
      // Tenant admin can only create roles for their own tenant
      roleTenantId = user.tenantId;

      // Verify they're not trying to create for a different tenant
      if (bodyTenantId && bodyTenantId !== user.tenantId) {
        return NextResponse.json(
          { error: 'Cannot create roles for a different tenant' },
          { status: 403, headers: corsHeaders() }
        );
      }
    }

    const companyId = typeof body.companyId === 'string' && body.companyId ? body.companyId : null;

    // Check if role key already exists for this tenant/company combination
    const existingRole = await db.role.findFirst({
      where: {
        key,
        tenantId: roleTenantId,
        companyId,
      },
    });

    if (existingRole) {
      return NextResponse.json(
        { error: 'A role with this key already exists for this tenant/company' },
        { status: 409, headers: corsHeaders() }
      );
    }

    const parsedLevel = body.level != null && body.level !== '' ? Number(body.level) : 5;
    const role = await db.role.create({
      data: {
        name,
        key,
        description: body.description || null,
        tenantId: roleTenantId,
        companyId,
        level: Number.isFinite(parsedLevel) ? parsedLevel : 5,
        isSystem: false,
        status: body.status || 'active',
        createdBy: user.id,
      },
      include: {
        _count: {
          select: {
            userRoles: true,
            permissions: true,
          },
        },
      },
    });

    // BUG_549 — data scope + permission matrix saved with the role
    const scopeIn: unknown = body.dataScope;
    const dataScope = (typeof scopeIn === 'string' && (DATA_SCOPES as readonly string[]).includes(scopeIn) ? (scopeIn as (typeof DATA_SCOPES)[number]) : null);
    if (dataScope) await writeRoleDataScope(db, role.id, dataScope, user.id);

    let permissionRows: Array<{ permissionId: string; granted: boolean }> = [];
    if (Array.isArray(body.permissions)) {
      permissionRows = body.permissions
        .filter((p: { permissionId?: unknown; granted?: unknown }) => p && typeof p.permissionId === 'string')
        .map((p: { permissionId: string; granted?: boolean }) => ({ permissionId: p.permissionId, granted: p.granted !== false }));
    } else if (body.moduleActions && typeof body.moduleActions === 'object') {
      permissionRows = await moduleActionsToPermissions(db, body.moduleActions as Record<string, string[]>);
    }
    if (permissionRows.length > 0) {
      const ids = permissionRows.map((p) => p.permissionId);
      const valid = await db.permission.findMany({ where: { id: { in: ids } }, select: { id: true } });
      const validIds = new Set(valid.map((p) => p.id));
      const rows = permissionRows.filter((p) => validIds.has(p.permissionId));
      if (rows.length) {
        await db.rolePermission.createMany({ data: rows.map((p) => ({ roleId: role.id, permissionId: p.permissionId, granted: p.granted })), skipDuplicates: true });
      }
    }

    return NextResponse.json(
      {
        role: {
          id: role.id,
          name: role.name,
          key: role.key,
          description: role.description,
          isSystem: role.isSystem,
          level: role.level,
          tenantId: role.tenantId,
          companyId: role.companyId,
          status: role.status,
          createdBy: role.createdBy,
          userCount: 0,
          used: 0,
          permissionCount: permissionRows.length,
          dataScope: dataScope || (await readRoleDataScope(db, role.id)),
          createdAt: role.createdAt,
          updatedAt: role.updatedAt,
        },
      },
      { status: 201, headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Create role error:', error);
    return NextResponse.json(
      { error: 'Failed to create role', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}
