/**
 * /api/genspark-onboarding/start — Screen 02 Start onboarding.
 * GET  → ready-for-onboarding candidates (Preboarding continuation:
 *        rows are synced from PreboardingCandidate + extra pipeline),
 *        plus templates + plan preview per template.
 * POST → start onboarding for a candidate: creates the GOEmployee,
 *        generates tasks from the selected template (policy acks,
 *        trainings, IT/assets/payroll/buddy/review workstreams),
 *        mirrors the preboarding link, logs activity.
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
    const candidates = await db.gOCandidate.findMany({ orderBy: { goId: 'asc' } });
    const templates = await db.gOTemplate.findMany({
      orderBy: { createdAt: 'asc' },
      include: { GOTemplatePolicy: true, GOTemplateTraining: { include: { trainingItem: true } } },
    });
    const depts = await db.department.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } });
    const maxSeq = await db.gOEmployee.findFirst({ orderBy: { goId: 'desc' }, select: { goId: true } });

    return Response.json({
      candidates: candidates.map(c => ({
        goId: c.goId, name: c.name, role: c.role, department: c.department, location: c.location,
        employmentType: c.employmentType, offerDate: c.offerDate.toISOString(),
        joinDate: c.joinDate.toISOString(), bgv: c.bgv, docs: c.docs, recruiter: c.recruiter,
        manager: c.manager, ctc: c.ctc, started: c.started,
        preboardingLinked: Boolean(c.preboardingCandidateId),
      })),
      templates: templates.map(t => ({
        id: t.id, name: t.name, status: t.status, department: t.department,
        designation: t.designation, employmentType: t.employmentType,
        durationDays: t.durationDays, taskCount: t.taskCount, activeCount: t.activeCount,
        policies: t.GOTemplatePolicy.map(p => p.policyName),
        trainings: t.GOTemplateTraining.map(x => x.trainingItem?.name).filter(Boolean),
      })),
      departments: depts,
      nextEmployeeCode: `GO-${2052 + (maxSeq ? Number(maxSeq.goId.replace('GO-', '')) - 2052 : 0) + 1}`,
      hrCoordinators: ['Olivia Grant', 'Ines Duarte', 'Kiran Rao'],
      buddies: ['Assign later', 'Kavya Iyer', 'Yusuf Demir', 'Tom Ellery'],
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-start GET]', err);
    return goErr('Failed to load start-onboarding data', 500);
  }
}

interface StartBody {
  candidateGoId: string;
  templateId: string;
  employeeId?: string;
  dateOfJoining?: string;
  company?: string;
  department?: string;
  designation?: string;
  employmentType?: string;
  reportingManager?: string;
  workLocation?: string;
  processDuration?: string;
  hrCoordinator?: string;
  buddy?: string;
  notifyWelcome?: boolean;
  notifyProvisioning?: boolean;
  requireManagerApproval?: boolean;
}

export async function POST(request: NextRequest) {
  const scope = await resolveGOScope(request);
  if ('error' in scope) return goErr(scope.message, scope.status);
  const { db } = scope;

  try {
    const body = (await request.json()) as StartBody;
    if (!body.candidateGoId || !body.templateId) return goErr('candidateGoId and templateId are required');

    const cand = await db.gOCandidate.findUnique({ where: { goId: body.candidateGoId } });
    if (!cand) return goErr('Candidate not found', 404);
    if (cand.started) return goErr('Onboarding already started for this candidate');

    const tpl = await db.gOTemplate.findUnique({
      where: { id: body.templateId },
      include: { GOTemplatePolicy: true, GOTemplateTraining: { include: { trainingItem: true } } },
    });
    if (!tpl) return goErr('Template not found', 404);

    // next employee code
    const last = await db.gOEmployee.findFirst({ orderBy: { goId: 'desc' }, select: { goId: true } });
    const nextNum = last ? Number(last.goId.replace('GO-', '')) + 1 : 2053;

    const joinDate = body.dateOfJoining ? new Date(body.dateOfJoining) : cand.joinDate;
    const deptName = body.department || cand.department;
    const dept = await db.department.findFirst({ where: { name: deptName } });
    const email = `${cand.name.toLowerCase().replace(/[^a-z]+/g, '.')}@techglobe.in`;

    const emp = await db.gOEmployee.create({
      data: {
        goId: `GO-${nextNum}`,
        preboardingCandidateId: cand.preboardingCandidateId,
        name: cand.name,
        role: body.designation || cand.role,
        department: deptName,
        departmentId: dept?.id ?? null,
        location: body.workLocation || cand.location,
        employmentType: body.employmentType || cand.employmentType,
        manager: body.reportingManager || cand.manager,
        buddy: body.buddy && body.buddy !== 'Assign later' ? body.buddy : '—',
        joinDate,
        day: 0,
        progress: 0,
        status: 'On track',
        pendingTasks: 0,
        overdueTasks: 0,
        stageIt: 'pending',
        stageAsset: 'pending',
        stagePayroll: 'pending',
        stagePolicy: 'pending',
        stageTraining: 'pending',
        stageBuddy: body.buddy && body.buddy !== 'Assign later' ? 'done' : 'pending',
        stageReview: 'pending',
        email,
        template: tpl.name,
      },
    });

    // generate the onboarding plan from the template: policy acks +
    // trainings + workstream tasks (mirrors the plan preview counts).
    const created: string[] = [];
    const addTask = async (title: string, category: string, owner: string, dueOffset: number, status = 'Not started') => {
      const seq = await db.gOTask.count();
      await db.gOTask.create({
        data: {
          goTaskId: `T-${1200 + seq + 1}`,
          employeeGoId: emp.goId,
          title, category, owner,
          dueDate: new Date(joinDate.getTime() + dueOffset * 86400000),
          status, priority: 'Medium',
        },
      });
      created.push(`${category}: ${title}`);
    };

    await addTask('Create corporate email & SSO account', 'IT', 'IT Helpdesk', 0);
    await addTask('Provision role applications & VPN', 'IT', 'IT Helpdesk', 3);
    await addTask('Ship laptop & peripherals', 'Asset', 'Facilities', 5);
    await addTask('Issue access card', 'Asset', 'Facilities', 5);
    await addTask('Collect bank & tax details', 'Payroll', 'Payroll Team', 7);
    await addTask('Set up salary structure', 'Payroll', 'Payroll Team', 10);
    for (const p of tpl.GOTemplatePolicy) {
      await addTask(`Acknowledge ${p.policyName}`, 'Policy', cand.name, 3);
      const item = await db.gOPolicyItem.findFirst({ where: { name: p.policyName } });
      if (item) {
        await db.gOPolicyAck.upsert({
          where: { employeeGoId_policyId: { employeeGoId: emp.goId, policyId: item.id } },
          create: { employeeGoId: emp.goId, policyId: item.id, status: 'pending' },
          update: {},
        });
      }
    }
    for (const tr of tpl.GOTemplateTraining) {
      await addTask(`Complete "${tr.trainingItem?.name ?? 'Training'}"`, 'Training', cand.name, 21);
    }
    if (body.buddy && body.buddy !== 'Assign later') {
      await addTask('Buddy first meeting', 'Buddy', body.buddy, 2);
    } else {
      await addTask('Assign onboarding buddy', 'Buddy', body.reportingManager || cand.manager, 3);
    }
    await addTask('Manager welcome & team intro', 'Manager', body.reportingManager || cand.manager, 1);
    await addTask('Day 30 review', 'Review', body.reportingManager || cand.manager, 30, 'Scheduled');

    await db.gOEmployee.update({
      where: { id: emp.id },
      data: { pendingTasks: created.length },
    });

    // IT provisioning row + payroll row for the new employee
    await db.gOITProvision.create({ data: { employeeGoId: emp.goId, applications: '' } });
    await db.gOPayrollSetup.create({ data: { employeeGoId: emp.goId } });

    // flip candidate + preboarding mirror
    await db.gOCandidate.update({ where: { id: cand.id }, data: { started: true } });
    if (cand.preboardingCandidateId) {
      await db.preboardingCandidate.update({
        where: { id: cand.preboardingCandidateId },
        data: { onboardingStatus: 'onboarding' },
      });
    }
    if (body.notifyProvisioning) {
      await db.gOActivityLog.create({
        data: { text: `Onboarding started for ${cand.name} — IT, Facilities & Payroll notified`, actor: 'HR', tone: 'ok' },
      });
    }

    return Response.json({
      ok: true,
      employee: { goId: emp.goId, name: emp.name, template: tpl.name },
      tasksCreated: created.length,
      taskPreview: created.slice(0, 12),
    }, { headers: GO_CORS });
  } catch (err) {
    console.error('[go-start POST]', err);
    return goErr('Failed to start onboarding', 500);
  }
}
