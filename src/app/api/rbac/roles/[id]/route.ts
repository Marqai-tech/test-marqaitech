import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { resolveAuthenticatedUser } from '@/lib/auth-resolve';
import { checkTenantStatusOrBlock } from '@/lib/tenant-guard';
import {
  DATA_SCOPES,
  permissionKey,
  readRoleDataScope,
  requireRbacAdmin,
  roleUsageCounts,
  writeRoleDataScope,
} from '../../_lib/require-permission';
import { canManageRoleTenant, isSharedDb } from '../../_lib/tenant-scope';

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

// GET /api/rbac/roles/[id] - Get a role with its permissions
// BUG_549 — also returns the real user count (assignments + legacy role keys)
// and the role-level data scope.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { user } = await resolveAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404, headers: corsHeaders() }
      );
    }
    // BUG_545 — canonical tenant router (see roles/route.ts)
    const db = await getDb(request);
    const shared = isSharedDb(db);

    const { id } = await params;

    const role = await db.role.findUnique({
      where: { id },
      include: {
        permissions: {
          include: {
            permission: {
              include: {
                module: true,
              },
            },
          },
          orderBy: {
            permission: {
              moduleId: 'asc',
            },
          },
        },
        _count: {
          select: {
            userRoles: true,
          },
        },
      },
    });

    if (!role) {
      return NextResponse.json(
        { error: 'Role not found' },
        { status: 404, headers: corsHeaders() }
      );
    }

    // Non-super-admin users can only view roles within their tenant (shared DB)
    if (!canManageRoleTenant(user.role, role.tenantId, user.tenantId, shared) && role.tenantId) {
      return NextResponse.json(
        { error: 'Access denied' },
        { status: 403, headers: corsHeaders() }
      );
    }

    // Group permissions by module
    const permissionsByModule: Record<string, unknown> = {};
    const granted: string[] = [];
    for (const rp of role.permissions) {
      if (!rp.permission.module) continue;
      const moduleKey = rp.permission.module.key;
      if (!permissionsByModule[moduleKey]) {
        permissionsByModule[moduleKey] = {
          moduleId: rp.permission.module.id,
          moduleKey: rp.permission.module.key,
          moduleName: rp.permission.module.name,
          moduleCategory: rp.permission.module.category,
          permissions: [],
        };
      }
      (permissionsByModule[moduleKey] as { permissions: unknown[] }).permissions.push({
        id: rp.permission.id,
        action: rp.permission.action,
        description: rp.permission.description,
        granted: rp.granted,
        rolePermissionId: rp.id,
      });
      if (rp.granted) granted.push(permissionKey(moduleKey, rp.permission.action));
    }

    const usage = (await roleUsageCounts(db, [role], shared ? user.tenantId : null, user.role === 'super_admin'))[role.id];
    const userCount = usage?.used ?? role._count.userRoles;
    const dataScope = await readRoleDataScope(db, role.id);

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
          userCount,
          used: userCount,
          legacyUserCount: usage?.legacy ?? 0,
          dataScope,
          granted,
          permissionsByModule: Object.values(permissionsByModule),
          createdAt: role.createdAt,
          updatedAt: role.updatedAt,
        },
        dataScopes: DATA_SCOPES,
      },
      { headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Get role error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

async function updateRole(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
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

    // BUG_551 — permission-driven guard (deny by default, logged)
    const deny = await requireRbacAdmin(db, user, { request, corsHeaders: corsHeaders() });
    if (deny) return deny;

    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const { id } = await params;
    const body = await request.json();
    const { name, description, status, level, dataScope, companyId } = body as {
      name?: string; description?: string; status?: string; level?: number;
      dataScope?: string; companyId?: string | null;
    };

    const existingRole = await db.role.findUnique({
      where: { id },
    });

    if (!existingRole) {
      return NextResponse.json(
        { error: 'Role not found' },
        { status: 404, headers: corsHeaders() }
      );
    }

    // Tenant boundary (BUG_545 — the database is the boundary on a dedicated tenant DB)
    if (!canManageRoleTenant(user.role, existingRole.tenantId, user.tenantId, shared)) {
      return NextResponse.json(
        { error: 'Cannot update roles outside your tenant' },
        { status: 403, headers: corsHeaders() }
      );
    }

    // Build update data
    const updateData: Record<string, unknown> = {};
    if (name !== undefined) updateData.name = String(name).trim() || existingRole.name;
    if (description !== undefined) updateData.description = description;
    if (level !== undefined) {
      const parsed = Number(level);
      if (Number.isFinite(parsed)) updateData.level = parsed;
    }
    if (status !== undefined) {
      // System roles cannot be deactivated
      if (existingRole.isSystem && status !== 'active') {
        return NextResponse.json(
          { error: 'System roles cannot be deactivated' },
          { status: 400, headers: corsHeaders() }
        );
      }
      updateData.status = status;
    }
    // Company-specific roles may be re-scoped by super admins only
    if (companyId !== undefined && user.role === 'super_admin') {
      updateData.companyId = companyId || null;
    }

    const updatedRole = Object.keys(updateData).length > 0
      ? await db.role.update({ where: { id }, data: updateData })
      : existingRole;

    // BUG_549 — data scope (Own / Team / Department / Branch / All)
    let savedScope = await readRoleDataScope(db, id);
    if (dataScope !== undefined) {
      if (typeof dataScope === 'string' && dataScope) {
        if (!(DATA_SCOPES as readonly string[]).includes(dataScope)) {
          return NextResponse.json(
            { error: `Invalid dataScope. Must be one of: ${DATA_SCOPES.join(', ')}` },
            { status: 400, headers: corsHeaders() }
          );
        }
        await writeRoleDataScope(db, id, dataScope as (typeof DATA_SCOPES)[number], user.id);
        savedScope = dataScope as (typeof DATA_SCOPES)[number];
      }
    }

    const userCount = await db.userRoleAssignment.count({ where: { roleId: id } }).catch(() => 0);

    return NextResponse.json(
      {
        role: {
          id: updatedRole.id,
          name: updatedRole.name,
          key: updatedRole.key,
          description: updatedRole.description,
          isSystem: updatedRole.isSystem,
          level: updatedRole.level,
          tenantId: updatedRole.tenantId,
          companyId: updatedRole.companyId,
          status: updatedRole.status,
          createdBy: updatedRole.createdBy,
          userCount,
          dataScope: savedScope,
          createdAt: updatedRole.createdAt,
          updatedAt: updatedRole.updatedAt,
        },
      },
      { headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Update role error:', error);
    return NextResponse.json(
      { error: 'Failed to update role', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

// PUT /api/rbac/roles/[id] - Update a role (name, description, level, status, dataScope)
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return updateRole(request, { params });
}

// PATCH /api/rbac/roles/[id] - Partial update (level, status …)
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return updateRole(request, { params });
}

// DELETE /api/rbac/roles/[id] - Delete a role
// BUG_549 — a role that is in use (assignments OR users carrying the role key)
// cannot be deleted (409) — remove the assignments first.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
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

    const deny = await requireRbacAdmin(db, user, { request, corsHeaders: corsHeaders() });
    if (deny) return deny;

    const tenantBlock = await checkTenantStatusOrBlock(request, corsHeaders);
    if (tenantBlock) return tenantBlock;

    const { id } = await params;

    const existingRole = await db.role.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            userRoles: true,
          },
        },
      },
    });

    if (!existingRole) {
      return NextResponse.json(
        { error: 'Role not found' },
        { status: 404, headers: corsHeaders() }
      );
    }

    // System roles cannot be deleted
    if (existingRole.isSystem) {
      return NextResponse.json(
        { error: 'System roles cannot be deleted' },
        { status: 400, headers: corsHeaders() }
      );
    }

    if (!canManageRoleTenant(user.role, existingRole.tenantId, user.tenantId, shared)) {
      return NextResponse.json(
        { error: 'Cannot delete roles outside your tenant' },
        { status: 403, headers: corsHeaders() }
      );
    }

    // Check if role is assigned to users (explicit assignments + legacy role keys)
    const usage = (await roleUsageCounts(db, [existingRole], shared ? user.tenantId : null, user.role === 'super_admin'))[existingRole.id];
    const used = usage?.used ?? existingRole._count.userRoles;
    if (used > 0) {
      return NextResponse.json(
        { error: `Cannot delete role: it is currently assigned to ${used} user(s). Remove assignments first.`, code: 'ROLE_IN_USE', used },
        { status: 409, headers: corsHeaders() }
      );
    }

    // Delete role permissions first, then the role
    await db.rolePermission.deleteMany({
      where: { roleId: id },
    });
    await db.roleModulePagePermission.deleteMany({ where: { roleId: id } }).catch(() => null);
    await db.roleModuleAccessSettings.deleteMany({ where: { roleId: id } }).catch(() => null);

    await db.role.delete({
      where: { id },
    });

    return NextResponse.json(
      { success: true, message: 'Role deleted successfully' },
      { headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Delete role error:', error);
    return NextResponse.json(
      { error: 'Failed to delete role', details: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}
