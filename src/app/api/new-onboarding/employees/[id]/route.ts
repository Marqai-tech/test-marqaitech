/**
 * /api/new-onboarding/employees/[id] — NEW ONBOARDING module.
 *
 * GET → full onboarding profile for one record: employee fields, task list
 *       and timeline events — powers the "View Profile" and "View Timeline"
 *       actions on the Employee Onboarding list.
 */
import { NextRequest, NextResponse } from 'next/server';
import { resolveNewOnboardingScope } from '@/lib/new-onboarding-api';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db } = scope;

  try {
    const { id } = await params;
    const employee = await db.newOnboardingEmployee.findFirst({
      where: { OR: [{ id }, { onboardingId: id }] },
      include: {
        tasks: { orderBy: [{ status: 'asc' }, { dueDate: 'asc' }] },
        timeline: { orderBy: { createdAt: 'desc' }, take: 50 },
      },
    });
    if (!employee) {
      return NextResponse.json({ error: 'Onboarding record not found' }, { status: 404, headers: CORS });
    }

    return NextResponse.json(
      {
        employee: {
          id: employee.id,
          onboardingId: employee.onboardingId,
          employeeCode: employee.employeeCode,
          name: employee.name,
          email: employee.email,
          company: employee.company,
          department: employee.department,
          designation: employee.designation,
          jobTitle: employee.jobTitle,
          joiningDate: employee.joiningDate.toISOString(),
          reportingManager: employee.reportingManager,
          buddyMentor: employee.buddyMentor,
          mentorName: employee.mentorName,
          completion: employee.completion,
          pendingTasks: employee.pendingTasks,
          overdueTasks: employee.overdueTasks,
          status: employee.status,
          offerStatus: employee.offerStatus,
          documentStatus: employee.documentStatus,
          verificationStatus: employee.verificationStatus,
          pipelineStage: employee.pipelineStage,
          assetsAllocated: employee.assetsAllocated,
          policyAcknowledged: employee.policyAcknowledged,
          trainingCompleted: employee.trainingCompleted,
          lastReminderAt: employee.lastReminderAt?.toISOString() || null,
        },
        tasks: employee.tasks.map(t => ({
          id: t.id,
          title: t.title,
          category: t.category,
          status: t.status,
          dueDate: t.dueDate.toISOString(),
          completedAt: t.completedAt?.toISOString() || null,
          overdue: t.status !== 'completed' && t.dueDate.getTime() < Date.now(),
        })),
        timeline: employee.timeline.map(ev => ({
          id: ev.id,
          action: ev.action,
          detail: ev.detail,
          actor: ev.actor,
          createdAt: ev.createdAt.toISOString(),
        })),
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/employees/[id]] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load employee' },
      { status: 500, headers: CORS },
    );
  }
}
