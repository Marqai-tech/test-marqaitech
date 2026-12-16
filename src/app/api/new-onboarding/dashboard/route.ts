/**
 * /api/new-onboarding/dashboard — NEW ONBOARDING module (standalone).
 * Continuation after Preboarding: employees who finish preboarding start
 * onboarding here. Completely separate from the legacy Onboarding /
 * Onboarding 2 modules — reads ONLY NewOnboarding* tables.
 *
 * GET → dashboard payload: stat cards, pipeline stages, department-wise
 *       chart, overall progress donut + weekly trend, overdue breakdown,
 *       asset/policy/training status, upcoming follow-ups, notifications.
 */
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

export async function GET() {
  try {
    const [statRows, pipeline, depts, donut, trend, followups, listCount] = await Promise.all([
      db.newOnboardingStat.findMany({ where: { scope: 'dashboard' } }),
      db.newOnboardingPipelineStage.findMany({}),
      db.newOnboardingDeptStat.findMany({ orderBy: { count: 'desc' } }),
      db.newOnboardingStatusStat.findMany({}),
      db.newOnboardingTrendPoint.findMany({ orderBy: { week: 'asc' } }),
      db.newOnboardingFollowup.findMany({ orderBy: { date: 'asc' } }),
      db.newOnboardingEmployee.count(),
    ]);

    const stat = (key: string, fallback = 0) =>
      statRows.find(s => s.key === key)?.value ?? fallback;

    const stageOrder = ['offer_accepted', 'initiated', 'details_pending', 'verification', 'ready_to_join', 'joined'];
    const pipelineSorted = stageOrder
      .map(stage => pipeline.find(p => p.stage === stage))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));

    const donutOrder = ['completed', 'in_progress', 'pending'];
    const donutSorted = donutOrder
      .map(k => donut.find(d => d.key === k))
      .filter((d): d is NonNullable<typeof d> => Boolean(d));

    const total = donutSorted.reduce((a, d) => a + d.value, 0) || 1;
    const overallProgress = Math.round((donutSorted.find(d => d.key === 'completed')?.value ?? 0) * 100 / total);

    return NextResponse.json({
      stats: {
        totalOnboarding: stat('total_onboarding'),
        tasksPending: stat('tasks_pending'),
        tasksOverdue: stat('tasks_overdue'),
        documentsPending: stat('documents_pending'),
        itSetupPending: stat('it_setup_pending'),
        trainingPending: stat('training_pending'),
        policyPending: stat('policy_pending'),
        onboardingCompleted: stat('onboarding_completed'),
        notificationsCount: stat('notifications_count'),
      },
      pipeline: pipelineSorted.map(p => ({ stage: p.stage, label: p.label, count: p.count, tone: p.tone })),
      departments: depts.map(d => ({ department: d.department, count: d.count })),
      progress: {
        overallPercent: overallProgress,
        segments: donutSorted.map(d => ({ key: d.key, label: d.label, value: d.value, tone: d.tone })),
      },
      trend: trend.map(t => ({ week: t.week, label: t.label, value: t.value })),
      overdue: {
        total: stat('tasks_overdue'),
        categories: [
          { key: 'document', label: 'Document Submission', value: stat('overdue_document_submission') },
          { key: 'training', label: 'Training Completion', value: stat('overdue_training_completion') },
          { key: 'policy', label: 'Policy Acknowledgement', value: stat('overdue_policy_acknowledgement') },
        ],
      },
      assets: { allocated: stat('assets_allocated'), pending: stat('assets_pending') },
      policy: { acknowledged: stat('policy_acknowledged'), pending: stat('policy_acknowledged_pending') },
      trainingStatus: { completed: stat('training_completed'), pending: stat('training_pending_pct') },
      followups: followups.map(f => ({
        id: f.id,
        label: f.label,
        date: f.date.toISOString(),
        tone: f.tone,
      })),
      liveListCount: listCount,
    }, { headers: CORS });
  } catch (error) {
    console.error('[new-onboarding/dashboard] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load dashboard' },
      { status: 500, headers: CORS },
    );
  }
}
