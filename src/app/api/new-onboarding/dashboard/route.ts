/**
 * /api/new-onboarding/dashboard — NEW ONBOARDING module.
 *
 * GET → dashboard payload. Runs the pipeline sync first, then computes
 * every card live — nothing is stored/static:
 *
 *   • stat cards               → onboarding records + mirrored tasks
 *   • Onboarding Pipeline      → live preboarding → onboarding funnel
 *     (preboarding candidates per stage + joined employees now onboarding)
 *   • Department-wise chart    → onboarding records grouped by department
 *   • progress donut + trend   → completion buckets + weekly completed-task
 *     activity (normalized to the busiest week)
 *   • overdue card             → overdue tasks + category breakdown
 *   • Assets / Policy / Training rings → per-category completion
 *   • Upcoming Follow-ups      → pending tasks due soon + Day-1/5/30
 *     check-ins derived from joining dates
 */
import { NextRequest, NextResponse } from 'next/server';
import { syncNewOnboardingFromPreboarding, preboardingPipelineStage } from '@/lib/new-onboarding-sync';
import { resolveNewOnboardingScope, scopedEmployeeIds } from '@/lib/new-onboarding-api';
import type { Prisma } from '@/generated/prisma/client';

export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

const PIPELINE_STAGES = [
  { stage: 'offer_accepted', label: 'Offer Accepted', tone: 'emerald' },
  { stage: 'initiated', label: 'Initiated', tone: 'blue' },
  { stage: 'details_pending', label: 'Details Pending', tone: 'orange' },
  { stage: 'verification', label: 'Verification', tone: 'purple' },
  { stage: 'ready_to_join', label: 'Ready to Join', tone: 'green' },
  { stage: 'joined', label: 'Joined', tone: 'darkgreen' },
];

export async function GET(request: NextRequest) {
  const scope = await resolveNewOnboardingScope(request);
  if ('error' in scope) {
    return NextResponse.json({ error: scope.message }, { status: scope.status, headers: CORS });
  }
  const { db, companyId } = scope;

  try {
    await syncNewOnboardingFromPreboarding(db);

    const empIds = await scopedEmployeeIds(db, companyId);
    const scopeWhere: Prisma.NewOnboardingEmployeeWhereInput = empIds
      ? { employeeRecordId: empIds.length ? { in: empIds } : { in: ['__none__'] } }
      : {};

    const recs = await db.newOnboardingEmployee.findMany({
      where: scopeWhere,
      orderBy: { onboardingId: 'asc' },
    });
    const recIds = recs.map(r => r.id);
    const tasks = recIds.length
      ? await db.newOnboardingTask.findMany({
          where: { employeeId: { in: recIds } },
          select: { employeeId: true, title: true, category: true, status: true, dueDate: true, completedAt: true },
        })
      : [];
    const now = new Date();

    // ── stat cards ──
    const pendingTasks = tasks.filter(t => t.status !== 'completed');
    const stats = {
      totalOnboarding: recs.length,
      tasksPending: pendingTasks.length,
      tasksOverdue: pendingTasks.filter(t => t.dueDate < now).length,
      documentsPending: pendingTasks.filter(t => t.category === 'document').length,
      itSetupPending: pendingTasks.filter(t => t.category === 'it_setup').length,
      trainingPending: pendingTasks.filter(t => t.category === 'training').length,
      policyPending: pendingTasks.filter(t => t.category === 'policy').length,
      onboardingCompleted: recs.filter(r => r.completion === 100).length,
    };

    // ── pipeline: live preboarding → onboarding funnel ──
    // scope preboarding candidates through their linked employee records
    const pcs = await db.preboardingCandidate.findMany({
      where: { status: { notIn: ['cancelled', 'did_not_join'] } },
      select: { id: true, status: true, preboardingStage: true, employeeId: true },
    });
    const pcEmpIds = pcs.map(p => p.employeeId).filter((x): x is string => Boolean(x));
    const pcEmps = pcEmpIds.length
      ? await db.employee.findMany({ where: { id: { in: pcEmpIds } }, select: { id: true, companyId: true } })
      : [];
    const pcCompanyByEmp = new Map(pcEmps.map(e => [e.id, e.companyId]));
    const joinedPcIds = new Set(recs.map(r => r.preboardingCandidateId));
    const stageCounts = new Map<string, number>(PIPELINE_STAGES.map(s => [s.stage, 0]));
    for (const pc of pcs) {
      if (joinedPcIds.has(pc.id)) continue; // counted as Joined below
      if (companyId && (!pc.employeeId || pcCompanyByEmp.get(pc.employeeId) !== companyId)) continue;
      const stage = preboardingPipelineStage(pc);
      if (stageCounts.has(stage)) stageCounts.set(stage, (stageCounts.get(stage) || 0) + 1);
    }
    stageCounts.set('joined', recs.length);
    const pipeline = PIPELINE_STAGES.map(s => ({ ...s, count: stageCounts.get(s.stage) || 0 }));

    // ── department-wise chart ──
    const deptMap = new Map<string, number>();
    for (const r of recs) deptMap.set(r.department, (deptMap.get(r.department) || 0) + 1);
    const departments = [...deptMap.entries()]
      .map(([department, count]) => ({ department, count }))
      .sort((a, b) => b.count - a.count);

    // ── progress donut ──
    const completedN = recs.filter(r => r.completion === 100).length;
    const inProgressN = recs.filter(r => r.completion > 0 && r.completion < 100).length;
    const notStartedN = recs.filter(r => r.completion === 0).length;
    const totalN = recs.length || 1;
    const overallPercent = recs.length
      ? Math.round(recs.reduce((a, r) => a + r.completion, 0) / totalN)
      : 0;
    const progress = {
      overallPercent,
      segments: [
        { key: 'completed', label: 'Completed', value: Math.round((completedN / totalN) * 100), tone: 'green' },
        { key: 'in_progress', label: 'In Progress', value: Math.round((inProgressN / totalN) * 100), tone: 'orange' },
        { key: 'pending', label: 'Not Started', value: Math.round((notStartedN / totalN) * 100), tone: 'red' },
      ],
    };

    // ── weekly trend: tasks completed per week (last 4 weeks, normalized
    //    so the busiest week reads 100) ──
    const weekStarts: Date[] = [];
    for (let w = 3; w >= 0; w -= 1) {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - d.getDay() - w * 7); // start of week (Sunday)
      weekStarts.push(d);
    }
    const weekCounts = weekStarts.map((start, i) => {
      const end = i < weekStarts.length - 1 ? weekStarts[i + 1] : now;
      return tasks.filter(t => t.completedAt && t.completedAt >= start && t.completedAt < end).length;
    });
    const maxWeek = Math.max(...weekCounts, 1);
    const trend = weekCounts.map((c, i) => ({
      week: i + 1,
      label: `Week ${i + 1}`,
      value: Math.round((c / maxWeek) * 100),
    }));

    // ── overdue breakdown (the design's 3 categories + an "Other" row
    //    whenever overdue tasks fall outside them, so the total reconciles) ──
    const overdueRows = pendingTasks.filter(t => t.dueDate < now);
    const designCats = ['document', 'training', 'policy'];
    const otherOverdue = overdueRows.filter(t => !designCats.includes(t.category)).length;
    const overdue = {
      total: overdueRows.length,
      categories: [
        { key: 'document', label: 'Document Submission', value: overdueRows.filter(t => t.category === 'document').length },
        { key: 'training', label: 'Training Completion', value: overdueRows.filter(t => t.category === 'training').length },
        { key: 'policy', label: 'Policy Acknowledgement', value: overdueRows.filter(t => t.category === 'policy').length },
        ...(otherOverdue > 0 ? [{ key: 'other', label: 'Other Onboarding Tasks', value: otherOverdue }] : []),
      ],
    };

    // ── assets / policy / training category completion ──
    const catPct = (cat: string) => {
      const rows = tasks.filter(t => t.category === cat);
      return rows.length ? Math.round((rows.filter(t => t.status === 'completed').length / rows.length) * 100) : 0;
    };
    const assets = { allocated: catPct('assets'), pending: 100 - catPct('assets') };
    const policy = { acknowledged: catPct('policy'), pending: 100 - catPct('policy') };
    const trainingStatus = { completed: catPct('training'), pending: 100 - catPct('training') };

    // ── upcoming follow-ups: pending tasks due within 7 days + day-1/5/30
    //    check-ins derived from each joiner's date of joining ──
    const followups: Array<{ id: string; label: string; date: string; tone: string }> = [];
    const horizon = new Date(now.getTime() + 14 * 86400000);
    for (const t of pendingTasks) {
      if (t.dueDate >= now && t.dueDate <= horizon) {
        const rec = recs.find(r => r.id === t.employeeId);
        if (rec) followups.push({ id: `task-${t.employeeId}-${t.dueDate.getTime()}`, label: `${rec.name} — ${t.title}`, date: t.dueDate.toISOString(), tone: 'orange' });
      }
    }
    for (const r of recs) {
      if (r.completion === 100) continue;
      for (const [day, name] of [[1, 'Day-1'], [5, 'Day-5'], [30, 'Day-30']] as const) {
        const when = new Date(r.joiningDate.getTime() + day * 86400000);
        if (when >= now && when <= horizon) {
          followups.push({ id: `checkin-${r.id}-${day}`, label: `${r.name} ${name} check-in`, date: when.toISOString(), tone: 'amber' });
        }
      }
    }
    followups.sort((a, b) => a.date.localeCompare(b.date));
    const followupsTop = followups.slice(0, 5);

    return NextResponse.json(
      {
        stats,
        pipeline,
        departments,
        progress,
        trend,
        overdue,
        assets,
        policy,
        trainingStatus,
        followups: followupsTop,
      },
      { headers: CORS },
    );
  } catch (error) {
    console.error('[new-onboarding/dashboard] error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to load dashboard' },
      { status: 500, headers: CORS },
    );
  }
}
