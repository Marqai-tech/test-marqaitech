/**
 * GET /api/rbac/permissions — BUG_549 / BUG_551
 *
 * Returns the full permission catalogue: every Module with its Permission
 * rows (view / create / edit / delete / approve / export …). This is what the
 * Company > Masters > Roles permission matrix renders (rows = modules,
 * columns = actions) and what API routes check with
 * `requirePermissionOrBlock(db, user, '<moduleKey>:<action>')`.
 *
 * The 'rbac' module (Roles & Access) and its actions are created on first
 * read (idempotent) so the matrix always offers the row that governs role
 * management itself. Response:
 *   { modules: [{ id, key, name, category, icon, sortOrder,
 *                 permissions: [{ id, action, description }] }],
 *     actions: ['view','create','edit','delete','approve','export'] }
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { resolveAuthenticatedUser } from '@/lib/auth-resolve';
import { RBAC_ACTIONS, RBAC_MODULE_KEY } from '../_lib/require-permission';

export const dynamic = 'force-dynamic';

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

/** Create the Roles & Access module + its actions when missing (best effort). Not a route export. */
async function ensureRbacModule(db: any): Promise<void> {
  try {
    const rbacModule = await db.module.upsert({
      where: { key: RBAC_MODULE_KEY },
      create: { key: RBAC_MODULE_KEY, name: 'Roles & Access', description: 'Role master, permission matrix and data scope', category: 'Admin', icon: 'ShieldCheck', sortOrder: 36 },
      update: {},
    });
    for (const action of [...RBAC_ACTIONS, 'manage'] as string[]) {
      try {
        await db.permission.upsert({
          where: { moduleId_action: { moduleId: rbacModule.id, action } },
          create: { moduleId: rbacModule.id, action, description: action === 'manage' ? 'Create / edit / delete roles and their permission matrix' : `${action} roles and access` },
          update: {},
        });
      } catch { /* concurrent seed */ }
    }
  } catch { /* table missing — seed route handles it */ }
}

export async function GET(request: Request) {
  try {
    const { user } = await resolveAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404, headers: corsHeaders() });
    }
    const db = await getDb(request);
    await ensureRbacModule(db);

    const modules = await db.module.findMany({
      include: { permissions: { orderBy: { action: 'asc' } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });

    return NextResponse.json(
      {
        modules: modules.map((m: any) => ({
          id: m.id,
          key: m.key,
          name: m.name,
          category: m.category,
          icon: m.icon,
          sortOrder: m.sortOrder,
          permissions: m.permissions.map((p: any) => ({ id: p.id, action: p.action, description: p.description })),
        })),
        actions: RBAC_ACTIONS,
      },
      {
        headers: {
          ...corsHeaders(),
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        },
      },
    );
  } catch (error) {
    console.error('Get permissions error:', error);
    const errMsg = error instanceof Error ? error.message : 'Unknown error';
    if (errMsg.includes('does not exist') || errMsg.includes('relation')) {
      return NextResponse.json({ modules: [], actions: RBAC_ACTIONS, needsSeed: true }, { headers: corsHeaders() });
    }
    return NextResponse.json({ error: 'Failed to fetch permissions' }, { status: 500, headers: corsHeaders() });
  }
}
