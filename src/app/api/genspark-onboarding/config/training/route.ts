/**
 * /api/genspark-onboarding/config/training — Configuration Settings tab:
 * Training & Induction Settings — the layered training model:
 *   1. Training Library (create items with material/video)
 *   2. Department standard trainings (departments fetched LIVE from the
 *      company module — based on department assign trainings)
 *   3. Roles inside each department, each role gets its own
 *      role-specific trainings
 * GET  ?departmentId=&roleId= → auto-fetches the trainings for the
 *        selected department + role (standard + role-specific).
 * POST → create_training / assign_dept_training / add_role /
 *        assign_role_training / remove actions.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const { searchParams } = new URL(request.url);
    const selDeptId = searchParams.get('departmentId');
    const selRoleId = searchParams.get('roleId');

    const library = await db.gOTrainingItem.findMany({ orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    const depts = await db.department.findMany({ orderBy: { name: 'asc' } });
    const deptTrainings = await db.gODeptTraining.findMany({ include: { trainingItem: true } });
    const roles = await db.gODeptRole.findMany({ orderBy: { roleName: 'asc' } });
    const roleTrainings = await db.gODeptRoleTraining.findMany({ include: { trainingItem: true } });

    // departments with their standard trainings + roles (each role with
    // its own training items) — the full configuration tree
    const tree = depts.map(d => {
      const std = deptTrainings.filter(t => t.departmentId === d.id).map(t => ({
        id: t.trainingItem.id, name: t.trainingItem.name, category: t.trainingItem.category,
        duration: t.trainingItem.duration,
      }));
      const deptRoles = roles.filter(r => r.departmentId === d.id).map(r => ({
        id: r.id, name: r.roleName,
        trainings: roleTrainings.filter(t => t.roleId === r.id).map(t => ({
          id: t.trainingItem.id, name: t.trainingItem.name, category: t.trainingItem.category,
          duration: t.trainingItem.duration,
        })),
      }));
      return { id: d.id, name: d.name, standardTrainings: std, roles: deptRoles };
    });

    // selection lookup — when a template/department + role is selected
    // anywhere, these trainings are fetched automatically
    let selection: {
      department: string | null;
      role: string | null;
      standardTrainings: Array<{ id: string; name: string; category: string; duration: string; kind: string }>;
      roleTrainings: Array<{ id: string; name: string; category: string; duration: string; kind: string }>;
      total: number;
    } | null = null;
    if (selDeptId) {
      const dept = depts.find(d => d.id === selDeptId);
      const std = deptTrainings.filter(t => t.departmentId === selDeptId).map(t => ({
        id: t.trainingItem.id, name: t.trainingItem.name, category: t.trainingItem.category,
        duration: t.trainingItem.duration, kind: 'Standard',
      }));
      let roleTrain: Array<{ id: string; name: string; category: string; duration: string; kind: string }> = [];
      let roleName: string | null = null;
      if (selRoleId) {
        const role = roles.find(r => r.id === selRoleId);
        if (role && role.departmentId === selDeptId) {
          roleName = role.roleName;
          roleTrain = roleTrainings.filter(t => t.roleId === selRoleId).map(t => ({
            id: t.trainingItem.id, name: t.trainingItem.name, category: t.trainingItem.category,
            duration: t.trainingItem.duration, kind: 'Role-specific',
          }));
        }
      }
      selection = {
        department: dept?.name ?? null, role: roleName,
        standardTrainings: std, roleTrainings: roleTrain,
        total: std.length + roleTrain.length,
      };
    }

    return Response.json({
      kpis: {
        trainingItems: library.filter(l => l.status === 'Active').length,
        learningMaterials: library.filter(l => l.material).length,
        selfLearningVideos: library.filter(l => l.videoUrl).length,
        departments: depts.length,
        roles: roles.length,
      },
      library: library.map(l => ({
        id: l.id, name: l.name, category: l.category, duration: l.duration,
        material: l.material, videoUrl: l.videoUrl, status: l.status,
      })),
      tree,
      selection,
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-config-training GET]', err);
    return goErr('Failed to load training settings', 500);
  }
}

interface Body {
  action: 'create_training' | 'assign_dept_training' | 'remove_dept_training' |
          'add_role' | 'remove_role' | 'assign_role_training' | 'remove_role_training';
  name?: string; category?: string; duration?: string; material?: string; videoUrl?: string;
  trainingItemId?: string;
  departmentId?: string;
  roleId?: string; roleName?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'create_training') {
      if (!body.name?.trim()) return goErr('Training name is required');
      const item = await db.gOTrainingItem.create({
        data: {
          name: body.name.trim(), category: body.category || 'Induction',
          duration: body.duration || '', material: body.material || null,
          videoUrl: body.videoUrl || null, status: 'Active',
        },
      });
      return Response.json({ ok: true, id: item.id, name: item.name }, { headers: GO_CORS });
    }

    if (body.action === 'assign_dept_training') {
      if (!body.departmentId || !body.trainingItemId) return goErr('departmentId and trainingItemId are required');
      const dept = await db.department.findUnique({ where: { id: body.departmentId } });
      if (!dept) return goErr('Department not found', 404);
      await db.gODeptTraining.upsert({
        where: { departmentId_trainingItemId: { departmentId: body.departmentId, trainingItemId: body.trainingItemId } },
        create: { departmentId: body.departmentId, departmentName: dept.name, trainingItemId: body.trainingItemId },
        update: {},
      });
      return Response.json({ ok: true, department: dept.name }, { headers: GO_CORS });
    }

    if (body.action === 'remove_dept_training') {
      if (!body.departmentId || !body.trainingItemId) return goErr('departmentId and trainingItemId are required');
      await db.gODeptTraining.deleteMany({
        where: { departmentId: body.departmentId, trainingItemId: body.trainingItemId },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    if (body.action === 'add_role') {
      if (!body.departmentId || !body.roleName?.trim()) return goErr('departmentId and roleName are required');
      const dept = await db.department.findUnique({ where: { id: body.departmentId } });
      if (!dept) return goErr('Department not found', 404);
      const role = await db.gODeptRole.upsert({
        where: { departmentId_roleName: { departmentId: body.departmentId, roleName: body.roleName.trim() } },
        create: { departmentId: body.departmentId, roleName: body.roleName.trim() },
        update: {},
      });
      return Response.json({ ok: true, id: role.id, role: role.roleName, department: dept.name }, { headers: GO_CORS });
    }

    if (body.action === 'remove_role') {
      if (!body.roleId) return goErr('roleId is required');
      await db.gODeptRoleTraining.deleteMany({ where: { roleId: body.roleId } });
      await db.gODeptRole.delete({ where: { id: body.roleId } });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    if (body.action === 'assign_role_training') {
      if (!body.roleId || !body.trainingItemId) return goErr('roleId and trainingItemId are required');
      const role = await db.gODeptRole.findUnique({ where: { id: body.roleId } });
      if (!role) return goErr('Role not found', 404);
      await db.gODeptRoleTraining.upsert({
        where: { roleId_trainingItemId: { roleId: body.roleId, trainingItemId: body.trainingItemId } },
        create: { roleId: body.roleId, trainingItemId: body.trainingItemId },
        update: {},
      });
      return Response.json({ ok: true, role: role.roleName }, { headers: GO_CORS });
    }

    if (body.action === 'remove_role_training') {
      if (!body.roleId || !body.trainingItemId) return goErr('roleId and trainingItemId are required');
      await db.gODeptRoleTraining.deleteMany({
        where: { roleId: body.roleId, trainingItemId: body.trainingItemId },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-config-training POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
