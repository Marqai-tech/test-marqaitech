/**
 * /api/genspark-onboarding/config/training — Configuration Settings tab:
 * Training & Induction Settings — the approved scope model:
 *   · Training Library: create items with scope General (all employees) /
 *     Department / Department + Designation, uploaded material + video (or
 *     links). Departments & designations come LIVE from the employee module
 *     masters (Department / Designation).
 * GET  ?departmentId=&designationId= → auto-fetches the trainings that apply
 *        to that selection (general + department + department+designation).
 * POST → create_training (scope + uploads) / set_status / delete_training.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';
import {
  loadMasters, resolveScopedTrainings, validateScopeSelection,
  parseFileBlob, GO_MAX_MATERIAL, GO_MAX_VIDEO,
} from '@/lib/go-scope';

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
    const selDesigId = searchParams.get('designationId');

    const { departments, designations } = await loadMasters(db);
    const library = await db.gOTrainingItem.findMany({ orderBy: [{ name: 'asc' }] });

    // selection lookup — when a department + designation is selected
    // (Start Onboarding, Training & Induction), these trainings are fetched
    // automatically: general + department + department+designation.
    let selection: {
      department: string | null;
      designation: string | null;
      trainings: Awaited<ReturnType<typeof resolveScopedTrainings>>;
      total: number;
    } | null = null;
    if (selDeptId) {
      const dept = departments.find(d => d.id === selDeptId);
      const desig = designations.find(x => x.id === selDesigId && x.departmentId === selDeptId);
      const trainings = await resolveScopedTrainings(db, selDeptId, desig?.id ?? null);
      selection = {
        department: dept?.name ?? null,
        designation: desig?.title ?? null,
        trainings,
        total: trainings.length,
      };
    }

    return Response.json({
      kpis: {
        trainingItems: library.filter(l => l.status === 'Active').length,
        generalItems: library.filter(l => l.scope === 'general' && l.status === 'Active').length,
        departmentScoped: library.filter(l => l.scope === 'department' && l.status === 'Active').length,
        designationScoped: library.filter(l => l.scope === 'designation' && l.status === 'Active').length,
        learningMaterials: library.filter(l => l.materialFile || l.material).length,
        selfLearningVideos: library.filter(l => l.videoFile || l.videoUrl).length,
        departments: departments.length,
        designations: designations.length,
      },
      library: library.map(l => ({
        id: l.id, name: l.name, duration: l.duration, status: l.status,
        scope: l.scope,
        scopeLabel: l.scope === 'general' ? 'General'
          : l.scope === 'department' ? (l.departmentName ? `Dept — ${l.departmentName}` : 'Department')
          : [l.departmentName, l.designationName].filter(Boolean).join(' · ') || 'Dept + designation',
        department: l.departmentName,
        designation: l.designationName,
        material: (l.materialFile as { name?: string } | null)?.name ?? l.material,
        materialFile: l.materialFile ?? null,
        videoUrl: l.videoUrl,
        videoFile: l.videoFile ?? null,
      })),
      departments,
      designations,
      selection,
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-config-training GET]', err);
    return goErr('Failed to load training settings', 500);
  }
}

interface Body {
  action: 'create_training' | 'set_status' | 'delete_training';
  name?: string; duration?: string;
  scope?: string; departmentId?: string; designationId?: string;
  material?: string; videoUrl?: string;
  materialFile?: unknown; videoFile?: unknown;
  trainingItemId?: string; status?: string;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'create_training') {
      if (!body.name?.trim()) return goErr('Training name is required');
      const scopeKind = body.scope || 'general';
      const check = await validateScopeSelection(db, scopeKind, body.departmentId, body.designationId);
      if (check.error) return goErr(check.error);

      const materialFile = parseFileBlob(body.materialFile, GO_MAX_MATERIAL, 'Learning material');
      if (materialFile && 'error' in materialFile) return goErr(materialFile.error);
      const videoFile = parseFileBlob(body.videoFile, GO_MAX_VIDEO, 'Video');
      if (videoFile && 'error' in videoFile) return goErr(videoFile.error);

      const item = await db.gOTrainingItem.create({
        data: {
          name: body.name.trim(),
          duration: body.duration || '',
          scope: scopeKind,
          departmentId: check.department?.id ?? null,
          departmentName: check.department?.name ?? null,
          designationId: check.designation?.id ?? null,
          designationName: check.designation?.title ?? null,
          material: (materialFile && !('error' in materialFile) && materialFile !== null)
            ? (materialFile as { name: string }).name
            : (body.material || null),
          materialFile: (materialFile && !('error' in materialFile) ? materialFile : null) as object | null,
          videoUrl: body.videoUrl || null,
          videoFile: (videoFile && !('error' in videoFile) ? videoFile : null) as object | null,
          status: 'Active',
        },
      });
      return Response.json({ ok: true, id: item.id, name: item.name }, { headers: GO_CORS });
    }

    if (body.action === 'set_status') {
      if (!body.trainingItemId || !body.status) return goErr('trainingItemId and status are required');
      await db.gOTrainingItem.update({
        where: { id: body.trainingItemId },
        data: { status: body.status },
      });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    if (body.action === 'delete_training') {
      if (!body.trainingItemId) return goErr('trainingItemId is required');
      // cascade-clean template links first (FK-safe)
      await db.gOTemplateTraining.deleteMany({ where: { trainingItemId: body.trainingItemId } });
      await db.gODeptTraining.deleteMany({ where: { trainingItemId: body.trainingItemId } });
      await db.gODeptRoleTraining.deleteMany({ where: { trainingItemId: body.trainingItemId } });
      await db.gOTrainingItem.delete({ where: { id: body.trainingItemId } });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-config-training POST]', err);
    return goErr('Failed to perform action', 500);
  }
}
