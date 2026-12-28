/**
 * RBAC access enforcement helpers — BUG_551 (QA report v10)
 *
 * ══════════════════════════════════════════════════════════════════════
 *  REUSABLE DENY-BY-DEFAULT PERMISSION CHECK FOR API ROUTES
 * ══════════════════════════════════════════════════════════════════════
 *
 *   const { user } = await resolveAuthenticatedUser(request);
 *   if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 });
 *   const db = await getDb(request);                      // canonical tenant router
 *   const deny = await requirePermissionOrBlock(db, user, 'employees:create', { request, corsHeaders: corsHeaders() });
 *   if (deny) return deny;                                // 403 + structured DENY log line
 *   // … protected logic …
 *
 * Permission strings are `<moduleKey>:<action>` (module keys + actions come
 * from /api/rbac/permissions, e.g. employees:view, employees:create,
 * employees:edit, employees:delete, employees:approve, employees:export).
 * `anyOf: ['employees:edit', 'employees:create']` lets a route accept
 * several grants for one action.
 *
 * Resolution order (mirrors GET /api/rbac/my-permissions):
 *   1. super_admin → always allowed
 *   2. UserRoleAssignment rows of the user → every granted RolePermission
 *   3. legacy fallback: the Role whose key === User.role (tenant or global)
 *   4. nothing granted → DENIED (403) and logged — the default.
 *
 * `fallbackRoles` keeps existing tenant administrators working on tenants
 * that never decided anything for a module yet: when NO role of the user has
 * any RolePermission row for that module (nothing decided yet) and the
 * user's legacy role is in fallbackRoles, the check passes. As soon as an
 * admin saves a matrix for that module, the matrix is authoritative.
 *
 * Data scope (BUG_549): Own / Team / Department / Branch / All stored on
 * the role as a RoleModuleAccessSettings row with moduleKey '_default'
 * (recordScope own_records | reporting_team | department | branch | all_records).
 */

import { PrismaClient } from '@/generated/prisma/client';

export interface RbacUser {
  id: string;
  role: string;
  tenantId: string | null;
  [key: string]: unknown;
}

export interface AccessContext {
  userId: string;
  role: string;
  tenantId: string | null;
  isSuperAdmin: boolean;
  /** Granted '<moduleKey>:<action>' keys */
  granted: Set<string>;
  /** Role ids that contributed grants (assignments and/or legacy role) */
  roleIds: string[];
  /** True when the legacy User.role fallback supplied the grants */
  viaLegacyRole: boolean;
  /** Modules for which ANY of the user's roles has an explicit matrix row */
  decidedModules: Set<string>;
}

export const DATA_SCOPES = ['own', 'team', 'department', 'branch', 'all'] as const;
export type DataScope = (typeof DATA_SCOPES)[number];
export const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  own: 'Own records',
  team: 'Own + team',
  department: 'Department',
  branch: 'Branch',
  all: 'Whole company',
};
/** RoleModuleAccessSettings.recordScope values ↔ data scope */
const SCOPE_TO_RECORD: Record<DataScope, string> = {
  own: 'own_records', team: 'reporting_team', department: 'department', branch: 'branch', all: 'all_records',
};
const RECORD_TO_SCOPE: Record<string, DataScope> = {
  own_records: 'own', reporting_team: 'team', department: 'department', branch: 'branch', all_records: 'all',
  /** legacy values written by the Role & Permission Settings screen */
  assigned: 'team', all: 'all',
};
/** RoleModuleAccessSettings.moduleKey used for the role-level default data scope */
export const ROLE_SCOPE_MODULE_KEY = '_default';
export const RBAC_MODULE_KEY = 'rbac';
export const RBAC_ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export'] as const;

export function permissionKey(moduleKey: string, action: string): string {
  return `${moduleKey}:${action}`;
}

export function toDataScope(recordScope: string | null | undefined): DataScope | null {
  if (!recordScope) return null;
  return RECORD_TO_SCOPE[String(recordScope).trim()] || null;
}

export function fromDataScope(scope: DataScope): string {
  return SCOPE_TO_RECORD[scope];
}

/** Load the effective permission context for a user (assignments → legacy role). */
export async function loadAccessContext(db: PrismaClient, user: RbacUser): Promise<AccessContext> {
  const isSuperAdmin = user.role === 'super_admin';
  const granted = new Set<string>();
  const roleIds: string[] = [];
  const decidedModules = new Set<string>();
  let viaLegacyRole = false;

  const assignments = await db.userRoleAssignment.findMany({
    where: { userId: user.id },
    include: {
      role: {
        include: {
          permissions: {
            include: { permission: { include: { module: { select: { key: true } } } } },
          },
        },
      },
    },
  }).catch(() => []);

  for (const a of assignments) {
    roleIds.push(a.role.id);
    for (const rp of a.role.permissions) {
      decidedModules.add(rp.permission.module.key);
      if (rp.granted) granted.add(permissionKey(rp.permission.module.key, rp.permission.action));
    }
  }

  // Legacy fallback: User.role key → Role row of the tenant or global
  if (roleIds.length === 0 && user.role) {
    const legacy = await db.role.findFirst({
      where: { key: user.role, OR: [{ tenantId: user.tenantId }, { tenantId: null }] },
      include: {
        permissions: {
          include: { permission: { include: { module: { select: { key: true } } } } },
        },
      },
    }).catch(() => null);
    if (legacy) {
      viaLegacyRole = true;
      roleIds.push(legacy.id);
      for (const rp of legacy.permissions) {
        decidedModules.add(rp.permission.module.key);
        if (rp.granted) granted.add(permissionKey(rp.permission.module.key, rp.permission.action));
      }
    }
  }

  return { userId: user.id, role: user.role, tenantId: user.tenantId, isSuperAdmin, granted, roleIds, viaLegacyRole, decidedModules };
}

export function hasPermission(ctx: AccessContext, permission: string, anyOf: string[] = []): boolean {
  if (ctx.isSuperAdmin) return true;
  if (ctx.granted.has(permission)) return true;
  return anyOf.some((p) => ctx.granted.has(p));
}

/** Structured log line for every denied attempt (server logs / APM). */
export function logDenied(request: Request | undefined, user: RbacUser | null, permission: string, reason: string, extra: Record<string, unknown> = {}) {
  const line = {
    level: 'DENY',
    tag: '[RBAC][DENY]',
    at: new Date().toISOString(),
    permission,
    reason,
    userId: user?.id || null,
    userRole: user?.role || null,
    tenantId: user?.tenantId || null,
    method: request?.method || null,
    path: request ? new URL(request.url).pathname : null,
    ...extra,
  };
  console.warn(JSON.stringify(line));
}

export interface RequirePermissionOptions {
  request?: Request;
  corsHeaders?: Record<string, string>;
  /** Alternative grants that also satisfy the check */
  anyOf?: string[];
  /** Legacy roles allowed while NOTHING has been decided for the module yet */
  fallbackRoles?: string[];
  /** Human label used in the error message */
  action?: string;
}

/**
 * Returns a 401/403 Response when the user lacks the permission, else null.
 * Deny-by-default: no explicit grant anywhere → denied + logged.
 */
export async function requirePermissionOrBlock(
  db: PrismaClient,
  user: RbacUser | null,
  permission: string,
  opts: RequirePermissionOptions = {},
): Promise<Response | null> {
  const headers = { 'Content-Type': 'application/json', ...(opts.corsHeaders || {}) };
  if (!user) {
    return new Response(JSON.stringify({ error: 'Unauthorized', code: 'AUTH_REQUIRED' }), { status: 401, headers });
  }
  const ctx = await loadAccessContext(db, user);
  if (hasPermission(ctx, permission, opts.anyOf)) return null;

  // Compatibility: legacy admins keep their implicit right until the module
  // matrix has been decided (any row for the module on any of their roles).
  const moduleKey = permission.split(':')[0];
  if (Array.isArray(opts.fallbackRoles) && opts.fallbackRoles.includes(user.role) && !ctx.decidedModules.has(moduleKey)) {
    return null;
  }

  const label = opts.action || permission;
  logDenied(opts.request, user, permission, 'no explicit grant for the module/action', { viaLegacyRole: ctx.viaLegacyRole, roleIds: ctx.roleIds });
  return new Response(
    JSON.stringify({
      error: `Access denied: your role "${user.role}" is not allowed to ${label}.`,
      code: 'PERMISSION_DENIED',
      required: permission,
      userId: user.id,
    }),
    { status: 403, headers },
  );
}

/** Convenience guard for every role / permission management mutation. */
export async function requireRbacAdmin(
  db: PrismaClient,
  user: RbacUser | null,
  opts: Omit<RequirePermissionOptions, 'fallbackRoles' | 'anyOf'> = {},
) {
  return requirePermissionOrBlock(db, user, permissionKey(RBAC_MODULE_KEY, 'manage'), {
    ...opts,
    anyOf: [permissionKey(RBAC_MODULE_KEY, 'manage'), permissionKey(RBAC_MODULE_KEY, 'edit'), permissionKey(RBAC_MODULE_KEY, 'create')],
    fallbackRoles: ['super_admin', 'tenant_admin', 'ceo', 'admin'],
    action: 'manage roles and permissions',
  });
}

// ─── Role-level data scope (BUG_549) ──────────────────────────────────
export async function readRoleDataScope(db: PrismaClient, roleId: string): Promise<DataScope | null> {
  try {
    const row = await db.roleModuleAccessSettings.findUnique({
      where: { roleId_moduleKey: { roleId, moduleKey: ROLE_SCOPE_MODULE_KEY } },
      select: { recordScope: true },
    });
    return toDataScope(row?.recordScope);
  } catch {
    return null;
  }
}

export async function writeRoleDataScope(db: PrismaClient, roleId: string, scope: DataScope, actorId?: string | null): Promise<void> {
  const recordScope = fromDataScope(scope);
  await db.roleModuleAccessSettings.upsert({
    where: { roleId_moduleKey: { roleId, moduleKey: ROLE_SCOPE_MODULE_KEY } },
    create: { roleId, moduleKey: ROLE_SCOPE_MODULE_KEY, moduleEnabled: true, recordScope },
    update: { recordScope },
  });
  try {
    await db.rolePermissionAuditLog.create({
      data: {
        roleId,
        moduleKey: ROLE_SCOPE_MODULE_KEY,
        actorId: actorId || null,
        summary: `Data scope set to ${scope}`,
        snapshot: JSON.stringify({ dataScope: scope }),
      },
    });
  } catch { /* audit table optional */ }
}

/** Map { moduleKey: ['view','edit'] } → [{ permissionId, granted }] */
export async function moduleActionsToPermissions(
  db: PrismaClient,
  moduleActions: Record<string, string[]>,
): Promise<Array<{ permissionId: string; granted: boolean }>> {
  const moduleKeys = Object.keys(moduleActions || {});
  if (moduleKeys.length === 0) return [];
  const permissions = await db.permission.findMany({
    where: { module: { key: { in: moduleKeys } } },
    select: { id: true, action: true, module: { select: { key: true } } },
  });
  const out: Array<{ permissionId: string; granted: boolean }> = [];
  for (const p of permissions) {
    const actions = moduleActions[p.module.key] || [];
    const granted = actions.includes(p.action) || actions.includes('*');
    out.push({ permissionId: p.id, granted });
  }
  return out;
}

/**
 * 'Used' count of a role = explicit UserRoleAssignment rows + users still
 * carrying the legacy User.role key (Add Employee stores the selected role
 * key on the user account). Returns a map role.id → { assigned, legacy, used }.
 */
export async function roleUsageCounts(
  db: PrismaClient,
  roles: Array<{ id: string; key: string; _count?: { userRoles?: number } }>,
  tenantId: string | null | undefined,
  isSuperAdmin: boolean,
): Promise<Record<string, { assigned: number; legacy: number; used: number }>> {
  const legacyByRole = new Map<string, number>();
  try {
    const groups = await db.user.groupBy({
      by: ['role'],
      _count: { _all: true },
      ...(tenantId && !isSuperAdmin ? { where: { tenantId } } : {}),
    });
    for (const g of groups) legacyByRole.set(String(g.role || ''), g._count?._all || 0);
  } catch { /* user table unavailable */ }
  const out: Record<string, { assigned: number; legacy: number; used: number }> = {};
  for (const r of roles) {
    const assigned = r._count?.userRoles || 0;
    const legacy = legacyByRole.get(r.key) || 0;
    out[r.id] = { assigned, legacy, used: assigned + legacy };
  }
  return out;
}
