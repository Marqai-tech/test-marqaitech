/**
 * /api/onboarding/dashboard — BRD §8.1 Onboarding Dashboard aggregate.
 *
 * GET (HR roles; manager → own reports)
 *
 * Returns in ONE call everything the dashboard needs:
 *   cards           — 10 metric cards (Total Onboardings, In Progress, Started
 *                     This Month, Tasks Pending, Tasks Overdue, Documents
 *                     Pending, IT Setup Pending, Training Pending, Policy
 *                     Acknowledgement Pending, Onboarding Completed)
 *   pipeline        — Onboarding Pipeline: Assigned → Started → Verification
 *                     Pending → Ready to Join → Joined. Verification Pending
 *                     is driven by REAL document review + BGV state (open
 *                     hr_docs/compliance tasks + unapproved OnboardingDocuments
 *                     + uncleared BGV), not just task categories.
 *   byDepartment    — Department-wise Onboarding (bar)
 *   progress        — Employee Onboarding Progress donut {completed,inProgress,pending}
 *   pendingByDept   — Pending Tasks by Department (top 6, open tasks)
 *   overdueTasks    — Overdue Tasks (top 8, with employee + days)
 *   newJoiners      — New Joiners This Month (count + first 5)
 *   assetStatus     — Asset Allocation Status {allocated, pending, acknowledged}
 *   policyStatus    — Policy Acknowledgement Status {acknowledged, pending, rate}
 *   trainingStatus  — Training Completion Status {completed, inProgress, pending, rate}
 *   upcomingFollowUps — Day 7/15/30/60/90 follow-ups due within 14 days (top 8)
 *   statuses        — count per derived onboarding status (for list links)
 *   documentStatus  — REAL preboarding document verification counts
 *                     {pendingUpload, awaitingReview, rejected, approved, total}
 *   bgvStatus       — REAL BGV verification counts {pending, inProgress, cleared, failed}
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { ensureOnboardingSchema } from '@/lib/onboarding-schema-guard';
import { ensureBasicTrainings } from '@/lib/onboarding-basic-trainings';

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

const HR_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'hrhead'];
/** OPEN tasks filter — always table-qualified (`t.`) so it can never be
 *  ambiguous when the query joins Employee (which also has a `status` column). */
const OPEN = `t."status" NOT IN ('completed','waived','skipped')`;
/** Single-table variant (no join / no alias) for queries on OnboardingTask alone. */
const OPEN_UNQUALIFIED = `"status" NOT IN ('completed','waived','skipped')`;

export async function GET(request: NextRequest) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'No token provided' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token).catch(() => null);
    if (!decoded) return NextResponse.json({ error: 'Invalid or expired token' }, { status: 401, headers: corsHeaders() });

    const role = String((decoded as any).role || '');
    const isHr = HR_ROLES.includes(role);
    const isManager = role === 'manager';
    if (!isHr && !isManager) {
      return NextResponse.json({ error: 'Forbidden — HR/Admin/Manager access only' }, { status: 403, headers: corsHeaders() });
    }

    // Make sure the module's new tables exist in this tenant DB (idempotent).
    await ensureOnboardingSchema(db);

    // Manager scope: restrict to direct reports.
    let managerEmployeeId: string | null = null;
    if (!isHr) {
      const me = (await db.$queryRawUnsafe(
        `SELECT "id" FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
        (decoded as any).userId,
      ).catch(() => [])) as any[];
      if (!me.length) {
        return NextResponse.json({ cards: {}, pipeline: {}, empty: true }, { headers: corsHeaders() });
      }
      managerEmployeeId = String(me[0].id);
    }
    const scopeWhere = managerEmployeeId ? `AND e."reportingManagerId" = $1` : '';
    const scopeParams = managerEmployeeId ? [managerEmployeeId] : [];

    // ── Employee-level base rows (onboarding population) ──
    const rows = (await db.$queryRawUnsafe(
      `SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."dateOfJoining",
              e."onboardingStatus", d."name" AS "departmentName",
              pbc."id" AS "pbcId", pbc."joinedFinalizedAt", pbc."backgroundCheckStatus",
              oc."status" AS "closureStatus", oc."progressPercent" AS "closureProgress",
              (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id") AS "tasksTotal",
              (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id" AND t."status" = 'completed') AS "tasksCompleted",
              (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id" AND ${OPEN}) AS "tasksOpen",
              (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id" AND t."dueDate" < NOW() AND ${OPEN}) AS "tasksOverdue",
              (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id" AND t."status" NOT IN ('pending','completed','waived','skipped')) AS "tasksStarted",
              (SELECT COUNT(*)::int FROM "OnboardingTask" t WHERE t."employeeId" = e."id" AND t."category" IN ('hr_docs','compliance') AND ${OPEN}) AS "verificationOpen"
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "PreboardingCandidate" pbc ON pbc."id" = e."preboardingCandidateId"
         LEFT JOIN "OnboardingClosure" oc ON oc."employeeId" = e."id"
        WHERE e."status" = 'active' ${scopeWhere}
        LIMIT 1000`,
      ...scopeParams,
    ).catch(() => [])) as any[];

    /* ── REAL document verification per employee (preboarding upload → HR review) ──
     * OnboardingDocument lives in a runtime-created table; query it separately so
     * a missing table degrades to zero instead of breaking the whole dashboard. */
    const docsOpenByEmp = new Map<string, number>();
    await db.$queryRawUnsafe(
      `SELECT e."id" AS "employeeId", COUNT(od."id")::int AS "docsOpen"
         FROM "Employee" e
         JOIN "PreboardingCandidate" pbc ON pbc."id" = e."preboardingCandidateId"
         LEFT JOIN "OnboardingDocument" od ON od."preboardingCandidateId" = pbc."id"
              AND od."status" IN ('pending','submitted','rejected')
        WHERE e."status" = 'active' ${scopeWhere}
        GROUP BY e."id"`,
      ...scopeParams,
    ).then((r: any[]) => { for (const row of r) docsOpenByEmp.set(String(row.employeeId), Number(row.docsOpen || 0)); })
     .catch((e: unknown) => { console.error('[onboarding/dashboard] docsOpen failed:', e); return []; });

    const onboarded = rows.filter((r) => Number(r.tasksTotal || 0) > 0 || r.pbcId);

    const derived = (r: any) => {
      if (String(r.closureStatus || '') === 'closed') return 'completed';
      if (r.pbcId && !r.joinedFinalizedAt) return 'provisional';
      const explicit = String(r.onboardingStatus || '').trim();
      if (explicit && explicit !== 'not_started') return explicit;
      return Number(r.tasksTotal || 0) > 0 ? 'in_progress' : 'not_started';
    };

    const withDerived = onboarded.map((r) => ({
      ...r,
      derived: derived(r),
      /* REAL verification state: open hr_docs/compliance tasks + unapproved
       * preboarding documents + uncleared BGV (the actual preboarding
       * upload → HR review → BGV flow, not just task categories). */
      docsOpen: docsOpenByEmp.get(String(r.id)) || 0,
      bgvOpen: ['pending', 'in_progress', 'failed'].includes(String(r.backgroundCheckStatus || '')) ? 1 : 0,
    }));
    const statuses: Record<string, number> = {};
    for (const r of withDerived) statuses[r.derived] = (statuses[r.derived] || 0) + 1;

    // ── Cards ──
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const cards = {
      totalOnboardings: onboarded.length,
      inProgress: withDerived.filter((r) => r.derived === 'in_progress' || r.derived === 'provisional').length,
      startedThisMonth: withDerived.filter((r) => r.dateOfJoining && new Date(r.dateOfJoining) >= monthStart).length,
      tasksPending: withDerived.reduce((s, r) => s + Number(r.tasksOpen || 0), 0),
      tasksOverdue: withDerived.filter((r) => Number(r.tasksOverdue || 0) > 0).length,
      documentsPending: withDerived.reduce((s, r) => s + Number(r.docsOpen || 0), 0), // REAL preboarding docs awaiting upload/review/re-upload
      itSetupPending: 0, // filled below
      trainingPending: 0, // filled below
      policyPending: 0, // filled below
      onboardingCompleted: withDerived.filter((r) => r.derived === 'completed').length,
    };

    // ── Pipeline (BRD figure 9): Assigned → Started → Verification → Ready to Join → Joined ──
    // Verification Pending now reflects the REAL flow: open hr_docs/compliance
    // tasks OR preboarding documents not yet approved OR BGV not cleared.
    const pipeline = {
      assigned: onboarded.length,
      started: withDerived.filter((r) => Number(r.tasksStarted || 0) > 0 || Number(r.tasksCompleted || 0) > 0).length,
      verificationPending: withDerived.filter((r) => Number(r.verificationOpen || 0) + Number(r.docsOpen || 0) + Number(r.bgvOpen || 0) > 0).length,
      readyToJoin: withDerived.filter((r) => Number(r.tasksTotal || 0) > 0 && Number(r.tasksOpen || 0) === 0 && r.derived !== 'completed').length,
      joined: withDerived.filter((r) => r.joinedFinalizedAt || r.derived === 'completed').length,
    };

    // ── Task-level aggregates ──
    const [catRows, deptTaskRows, overdueRows, followUpRows] = await Promise.all([
      (db.$queryRawUnsafe(
        `SELECT "category", COUNT(*)::int AS cnt FROM "OnboardingTask" WHERE ${OPEN_UNQUALIFIED} GROUP BY "category"`,
      ).catch((e: unknown) => { console.error('[onboarding/dashboard] catRows failed:', e); return []; })) as Promise<any[]>,
      managerEmployeeId
        ? Promise.resolve([])
        : (db.$queryRawUnsafe(
            `SELECT COALESCE(d."name", 'Unassigned') AS "department", COUNT(*)::int AS cnt
               FROM "OnboardingTask" t LEFT JOIN "Employee" e ON e."id" = t."employeeId"
               LEFT JOIN "Department" d ON d."id" = e."departmentId"
              WHERE ${OPEN} GROUP BY 1 ORDER BY cnt DESC LIMIT 6`,
          ).catch((e: unknown) => { console.error('[onboarding/dashboard] pendingByDept failed:', e); return []; })) as Promise<any[]>,
      (db.$queryRawUnsafe(
        `SELECT t."id", t."task", t."category", t."dueDate",
                (e."firstName" || ' ' || e."lastName") AS "employeeName", e."id" AS "employeeId",
                GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - t."dueDate")) / 86400.0))::int AS "daysOverdue"
           FROM "OnboardingTask" t LEFT JOIN "Employee" e ON e."id" = t."employeeId"
          WHERE t."dueDate" < NOW() AND ${OPEN}
          ORDER BY t."dueDate" ASC LIMIT 8`,
      ).catch((e: unknown) => { console.error('[onboarding/dashboard] overdueTasks failed:', e); return []; })) as Promise<any[]>,
      (db.$queryRawUnsafe(
        `SELECT t."id", t."task", t."dueDate", e."id" AS "employeeId",
                (e."firstName" || ' ' || e."lastName") AS "employeeName"
           FROM "OnboardingTask" t LEFT JOIN "Employee" e ON e."id" = t."employeeId"
          WHERE t."category" IN ('follow_up','checkin') AND t."dueDate" >= NOW() AND t."dueDate" <= NOW() + INTERVAL '14 days'
            AND ${OPEN}
          ORDER BY t."dueDate" ASC LIMIT 8`,
      ).catch((e: unknown) => { console.error('[onboarding/dashboard] followUps failed:', e); return []; })) as Promise<any[]>,
    ]);

    const catMap = new Map((catRows as any[]).map((r) => [String(r.category), Number(r.cnt || 0)]));
    cards.itSetupPending = catMap.get('it_setup') || 0;
    cards.trainingPending = catMap.get('training') || 0;
    cards.policyPending = catMap.get('compliance') || 0;

    // ── Department-wise onboarding (employees) ──
    const deptMap: Record<string, { department: string; total: number; completed: number }> = {};
    for (const r of withDerived) {
      const d = String(r.departmentName || 'Unassigned');
      if (!deptMap[d]) deptMap[d] = { department: d, total: 0, completed: 0 };
      deptMap[d].total += 1;
      if (r.derived === 'completed') deptMap[d].completed += 1;
    }

    // ── Asset status (AssetAssignment + Asset) ──
    let assetStatus = { allocated: 0, pending: 0, acknowledged: 0 };
    try {
      const aRows = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT COUNT(*)::int FROM "AssetAssignment" aa JOIN "Employee" e ON e."id" = aa."employeeId"
              WHERE aa."status" = 'assigned' ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "allocated",
           (SELECT COUNT(*)::int FROM "OnboardingTask" t JOIN "Employee" e ON e."id" = t."employeeId"
              WHERE t."category" = 'it_setup' AND ${OPEN} ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "pending",
           (SELECT COUNT(*)::int FROM "AssetAssignment" aa JOIN "Employee" e ON e."id" = aa."employeeId"
              WHERE aa."status" = 'assigned' AND aa."acknowledgedAt" IS NOT NULL ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "acknowledged"`,
        ...scopeParams,
      ).catch((e: unknown) => { console.error('[onboarding/dashboard] assetStatus failed:', e); return []; })) as any[];
      if (aRows[0]) {
        assetStatus = {
          allocated: Number(aRows[0].allocated || 0),
          pending: Number(aRows[0].pending || 0),
          acknowledged: Number(aRows[0].acknowledged || 0),
        };
      }
    } catch (e) { console.error('[onboarding/dashboard] assetStatus block failed:', e); }

    // ── Policy status (compliance tasks + PolicyAcknowledgment records) ──
    let policyStatus = { acknowledged: 0, pending: 0, rate: 0 };
    try {
      const ackRows = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT COUNT(*)::int FROM "PolicyAcknowledgment" pa JOIN "Employee" e ON e."id" = pa."employeeId"
              WHERE pa."action" = 'accepted' ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "acknowledged",
           (SELECT COUNT(*)::int FROM "OnboardingTask" t JOIN "Employee" e ON e."id" = t."employeeId"
              WHERE t."category" = 'compliance' AND ${OPEN} ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "pending"`,
        ...scopeParams,
      ).catch((e: unknown) => { console.error('[onboarding/dashboard] policyStatus failed:', e); return []; })) as any[];
      if (ackRows[0]) {
        const ack = Number(ackRows[0].acknowledged || 0);
        const pend = Number(ackRows[0].pending || 0);
        const total = ack + pend;
        policyStatus = { acknowledged: ack, pending: pend, rate: total ? Math.round((ack / total) * 100) : 0 };
      }
    } catch (e) { console.error('[onboarding/dashboard] policyStatus block failed:', e); }

    // ── Training status (TrainingEnrollment + training tasks) ──
    let trainingStatus = { completed: 0, inProgress: 0, pending: 0, rate: 0 };
    try {
      await ensureBasicTrainings(db, (decoded as any).tenantId);
      const tRows = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT COUNT(*)::int FROM "TrainingEnrollment" te JOIN "Employee" e ON e."id" = te."employeeId"
              WHERE te."status" = 'completed' ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "completed",
           (SELECT COUNT(*)::int FROM "TrainingEnrollment" te JOIN "Employee" e ON e."id" = te."employeeId"
              WHERE te."status" = 'enrolled' ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "inProgress",
           (SELECT COUNT(*)::int FROM "OnboardingTask" t JOIN "Employee" e ON e."id" = t."employeeId"
              WHERE t."category" = 'training' AND ${OPEN} ${managerEmployeeId ? 'AND e."reportingManagerId" = $1' : ''}) AS "pending"`,
        ...scopeParams,
      ).catch((e: unknown) => { console.error('[onboarding/dashboard] trainingStatus failed:', e); return []; })) as any[];
      if (tRows[0]) {
        const completed = Number(tRows[0].completed || 0);
        const inProg = Number(tRows[0].inProgress || 0);
        const pend = Number(tRows[0].pending || 0);
        const total = completed + inProg + pend;
        trainingStatus = { completed, inProgress: inProg, pending: pend, rate: total ? Math.round((completed / total) * 100) : 0 };
      }
    } catch (e) { console.error('[onboarding/dashboard] trainingStatus block failed:', e); }

    // ── REAL document verification + BGV aggregates (preboarding flow) ──
    // HR sees the tenant-wide verification funnel: candidate uploads → HR review
    // → BGV. Wrapped so a missing table degrades to zeros, never a 500.
    let documentStatus: { pendingUpload: number; awaitingReview: number; rejected: number; approved: number; total: number } | null = null;
    let bgvStatus: { pending: number; inProgress: number; cleared: number; failed: number } | null = null;
    if (isHr) {
      const docRows = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT COUNT(*)::int FROM "OnboardingDocument" WHERE "status" = 'pending') AS "pendingUpload",
           (SELECT COUNT(*)::int FROM "OnboardingDocument" WHERE "status" = 'submitted') AS "awaitingReview",
           (SELECT COUNT(*)::int FROM "OnboardingDocument" WHERE "status" = 'rejected') AS "rejected",
           (SELECT COUNT(*)::int FROM "OnboardingDocument" WHERE "status" = 'approved') AS "approved"`,
      ).catch(() => [])) as any[];
      if (docRows[0]) {
        const pendingUpload = Number(docRows[0].pendingUpload || 0);
        const awaitingReview = Number(docRows[0].awaitingReview || 0);
        const rejected = Number(docRows[0].rejected || 0);
        const approved = Number(docRows[0].approved || 0);
        documentStatus = { pendingUpload, awaitingReview, rejected, approved, total: pendingUpload + awaitingReview + rejected + approved };
      } else {
        documentStatus = { pendingUpload: 0, awaitingReview: 0, rejected: 0, approved: 0, total: 0 };
      }
      const bgvRows = (await db.$queryRawUnsafe(
        `SELECT
           (SELECT COUNT(*)::int FROM "PreboardingCandidate" WHERE "backgroundCheckStatus" = 'pending') AS "pending",
           (SELECT COUNT(*)::int FROM "PreboardingCandidate" WHERE "backgroundCheckStatus" = 'in_progress') AS "inProgress",
           (SELECT COUNT(*)::int FROM "PreboardingCandidate" WHERE "backgroundCheckStatus" IN ('cleared','approved','passed')) AS "cleared",
           (SELECT COUNT(*)::int FROM "PreboardingCandidate" WHERE "backgroundCheckStatus" = 'failed') AS "failed"`,
      ).catch(() => [])) as any[];
      if (bgvRows[0]) {
        bgvStatus = {
          pending: Number(bgvRows[0].pending || 0),
          inProgress: Number(bgvRows[0].inProgress || 0),
          cleared: Number(bgvRows[0].cleared || 0),
          failed: Number(bgvRows[0].failed || 0),
        };
      } else {
        bgvStatus = { pending: 0, inProgress: 0, cleared: 0, failed: 0 };
      }
    }

    // ── New joiners this month ──
    const newJoiners = withDerived
      .filter((r) => r.dateOfJoining && new Date(r.dateOfJoining) >= monthStart)
      .slice(0, 5)
      .map((r) => ({
        id: String(r.id),
        name: [r.firstName, r.lastName].filter(Boolean).join(' ').trim(),
        code: r.code,
        department: r.departmentName || 'Unassigned',
        dateOfJoining: r.dateOfJoining,
        progress: Number(r.tasksTotal || 0) ? Math.round((Number(r.tasksCompleted || 0) / Number(r.tasksTotal)) * 100) : 0,
      }));

    return NextResponse.json({
      cards,
      pipeline,
      statuses,
      progress: {
        completed: cards.onboardingCompleted,
        inProgress: cards.inProgress,
        pending: Math.max(0, cards.totalOnboardings - cards.onboardingCompleted - cards.inProgress),
      },
      byDepartment: Object.values(deptMap).sort((a, b) => b.total - a.total).slice(0, 8),
      pendingByDept: (deptTaskRows as any[]).map((r) => ({ department: r.department, count: Number(r.cnt || 0) })),
      overdueTasks: (overdueRows as any[]).map((r) => ({
        id: String(r.id),
        task: r.task,
        category: r.category,
        employeeName: r.employeeName || 'Unknown',
        employeeId: r.employeeId ? String(r.employeeId) : null,
        dueDate: r.dueDate,
        daysOverdue: Number(r.daysOverdue || 0),
      })),
      upcomingFollowUps: (followUpRows as any[]).map((r) => ({
        id: String(r.id),
        task: r.task,
        employeeName: r.employeeName || 'Unknown',
        employeeId: r.employeeId ? String(r.employeeId) : null,
        dueDate: r.dueDate,
      })),
      newJoiners,
      newJoinersCount: withDerived.filter((r) => r.dateOfJoining && new Date(r.dateOfJoining) >= monthStart).length,
      assetStatus,
      policyStatus,
      trainingStatus,
      documentStatus,
      bgvStatus,
    }, { headers: corsHeaders() });
  } catch (error) {
    console.error('[onboarding/dashboard] GET failed:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders() });
  }
}
