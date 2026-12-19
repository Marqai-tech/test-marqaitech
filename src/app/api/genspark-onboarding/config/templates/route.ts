/**
 * /api/genspark-onboarding/config/templates — Configuration Settings tab:
 * Template Configuration (3-step wizard: name → policies → trainings,
 * from onboarding-configuration-suite.html).
 * GET  → saved templates (with selected policies + trainings counts),
 *        available policies (synced from Leave/Attendance + custom),
 *        training library items, department list.
 * POST → save_template (create/update), publish, delete.
 */
import { NextRequest } from 'next/server';
import { resolveGOScope, GO_CORS, goErr } from '@/lib/genspark-onboarding-api';
import { loadMasters, validateScopeSelection, scopeLabel } from '@/lib/go-scope';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: GO_CORS });
}

export async function GET(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const templates = await db.gOTemplate.findMany({
      orderBy: { createdAt: 'asc' },
      include: {
        GOTemplatePolicy: true,
        GOTemplateTraining: { include: { trainingItem: true } },
      },
    });
    const policies = await db.gOPolicyItem.findMany({
      where: { status: 'Active' },
      orderBy: [{ sourceModule: 'asc' }, { name: 'asc' }],
    });
    const trainings = await db.gOTrainingItem.findMany({ where: { status: 'Active' }, orderBy: { name: 'asc' } });
    const masters = await loadMasters(db);
    const depts = masters.departments;
    const companies = await db.company.findMany({ select: { id: true, name: true } });

    return Response.json({
      templates: templates.map(t => ({
        id: t.id, name: t.name, status: t.status, durationDays: t.durationDays,
        priority: t.priority, company: t.company, department: t.department,
        designation: t.designation, employmentType: t.employmentType,
        scope: t.scope,
        scopeLabel: scopeLabel(t.scope, t.department !== 'Any' ? t.department : null, t.designation || null),
        taskCount: t.taskCount, activeCount: t.activeCount,
        policies: t.GOTemplatePolicy.map(p => ({ name: p.policyName, sourceModule: p.sourceModule })),
        trainings: t.GOTemplateTraining.map(x => ({
          id: x.GOTrainingItem?.id, name: x.GOTrainingItem?.name, category: x.GOTrainingItem?.category,
          duration: x.GOTrainingItem?.duration,
        })),
        savedAt: t.updatedAt.toISOString(),
      })),
      availablePolicies: policies.map(p => ({
        id: p.id, name: p.name, version: p.version, sourceModule: p.sourceModule,
        scope: p.scope, scopeLabel: scopeLabel(p.scope, p.departmentName, p.designationName),
      })),
      availableTrainings: trainings.map(t => ({
        id: t.id, name: t.name, category: t.category, duration: t.duration,
        material: (t.materialFile as { name?: string } | null)?.name ?? t.material,
        materialFile: t.materialFile ?? null, videoUrl: t.videoUrl, videoFile: t.videoFile ?? null,
        scope: t.scope, scopeLabel: scopeLabel(t.scope, t.departmentName, t.designationName),
      })),
      departments: depts,
      designations: masters.designations,
      companies: companies.map(c => c.name),
      employmentTypes: ['Full-time', 'Contract', 'Intern', 'Part-time'],
      kpis: {
        savedTemplates: templates.length,
        policiesAvailable: policies.length,
        trainingsAvailable: trainings.length,
      },
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-config-templates GET]', err);
    return goErr('Failed to load template configuration', 500);
  }
}

interface Body {
  action: 'save_template' | 'publish' | 'delete';
  id?: string;
  name?: string;
  scope?: string;
  durationDays?: number;
  priority?: number;
  company?: string;
  department?: string;
  departmentId?: string;
  designation?: string;
  designationId?: string;
  employmentType?: string;
  policyIds?: string[];
  trainingIds?: string[];
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;
  try {
    const body = (await request.json()) as Body;

    if (body.action === 'save_template') {
      if (!body.name?.trim()) return goErr('Template name is required');
      // scope model — mirrors trainings/policies: general templates apply
      // to ANY department/designation; department(+designation) templates
      // only match that combination in Start Onboarding.
      const scopeKind = body.scope || 'general';
      const check = await validateScopeSelection(db, scopeKind, body.departmentId, body.designationId);
      if (check.error) return goErr(check.error);
      const data = {
        name: body.name.trim(),
        scope: scopeKind,
        durationDays: body.durationDays ?? 90,
        priority: body.priority ?? 10,
        company: body.company ?? '',
        department: check.department?.name ?? 'Any',
        departmentId: check.department?.id ?? null,
        designation: check.designation?.title ?? '',
        designationId: check.designation?.id ?? null,
        employmentType: body.employmentType ?? 'Full-time',
        taskCount: (body.policyIds?.length ?? 0) + (body.trainingIds?.length ?? 0) + 8,
      };
      const tpl = body.id
        ? await db.gOTemplate.update({ where: { id: body.id }, data })
        : await db.gOTemplate.create({ data: { ...data, status: 'Draft' } });

      // rebuild selections
      await db.gOTemplatePolicy.deleteMany({ where: { templateId: tpl.id } });
      await db.gOTemplateTraining.deleteMany({ where: { templateId: tpl.id } });
      for (const pid of body.policyIds ?? []) {
        const p = await db.gOPolicyItem.findUnique({ where: { id: pid } });
        if (p) {
          await db.gOTemplatePolicy.create({
            data: { templateId: tpl.id, policyName: p.name, sourceModule: p.sourceModule },
          });
        }
      }
      for (const tid of body.trainingIds ?? []) {
        await db.gOTemplateTraining.create({ data: { templateId: tpl.id, trainingItemId: tid } });
      }
      return Response.json({
        ok: true, id: tpl.id, name: tpl.name,
        policies: body.policyIds?.length ?? 0, trainings: body.trainingIds?.length ?? 0,
      }, { headers: GO_CORS });
    }

    if (body.action === 'publish') {
      if (!body.id) return goErr('id is required');
      await db.gOTemplate.update({ where: { id: body.id }, data: { status: 'Published' } });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    if (body.action === 'delete') {
      if (!body.id) return goErr('id is required');
      await db.gOTemplatePolicy.deleteMany({ where: { templateId: body.id } });
      await db.gOTemplateTraining.deleteMany({ where: { templateId: body.id } });
      await db.gOTemplate.delete({ where: { id: body.id } });
      return Response.json({ ok: true }, { headers: GO_CORS });
    }

    return goErr('Unknown action');
  } catch (err) {
    console.error('[go-config-templates POST]', err);
    return goErr('Failed to save template', 500);
  }
}
