/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle, raw SQL rows and review JSON payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
import { resolveProbationTiers } from '@/lib/probation-workflow';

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

// ─── Inline schema-sync for PerformanceReview table ───
// CREATE IF NOT EXISTS covers fresh DBs. The ALTER ... ADD COLUMN IF NOT
// EXISTS statements upgrade LEGACY tables that were created by older schema
// versions (missing the rating-breakdown / nullable-text columns → P2022) —
// all statements are additive and idempotent, safe on every tenant DB.
const PERF_REVIEW_SYNC_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "PerformanceReview" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "reviewCycle" TEXT NOT NULL, "reviewPeriod" TEXT, "reviewerId" TEXT, "rating" DOUBLE PRECISION NOT NULL DEFAULT 0, "goalsRating" DOUBLE PRECISION NOT NULL DEFAULT 0, "skillsRating" DOUBLE PRECISION NOT NULL DEFAULT 0, "behaviorRating" DOUBLE PRECISION NOT NULL DEFAULT 0, "overallRating" DOUBLE PRECISION NOT NULL DEFAULT 0, "comments" TEXT, "strengths" TEXT, "improvements" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "reviewDate" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "PerformanceReview_pkey" PRIMARY KEY ("id"))`,
  `CREATE INDEX IF NOT EXISTS "PerformanceReview_employeeId_idx" ON "PerformanceReview"("employeeId")`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "reviewPeriod" TEXT`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "reviewerId" TEXT`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "rating" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "goalsRating" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "skillsRating" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "behaviorRating" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "overallRating" DOUBLE PRECISION NOT NULL DEFAULT 0`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "comments" TEXT`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "strengths" TEXT`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "improvements" TEXT`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'pending'`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "reviewDate" TIMESTAMP(3)`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW()`,
  `ALTER TABLE "PerformanceReview" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW()`,
  // Legacy schemas required these obsolete fields and caused Prisma P2011.
  // They are no longer part of the current review model, so make only these
  // known legacy columns nullable instead of altering an arbitrary DB column.
  `DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='PerformanceReview' AND column_name='cycleId') THEN ALTER TABLE "PerformanceReview" ALTER COLUMN "cycleId" DROP NOT NULL; END IF; END $$`,
  `DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='PerformanceReview' AND column_name='revieweeId') THEN ALTER TABLE "PerformanceReview" ALTER COLUMN "revieweeId" DROP NOT NULL; END IF; END $$`,
  // The current Prisma model allows reviewerId to be null. Older databases
  // made it mandatory, which caused P2011 when the submitting HR user did not
  // have a linked Employee profile. Keep the legacy column, but align its
  // nullability with the current model.
  `DO $$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='PerformanceReview' AND column_name='reviewerId') THEN ALTER TABLE "PerformanceReview" ALTER COLUMN "reviewerId" DROP NOT NULL; END IF; END $$`,
];

async function syncPerformanceReviewTable(db: { $executeRawUnsafe: (sql: string) => Promise<unknown> }): Promise<void> {
  try {
    for (const sql of PERF_REVIEW_SYNC_STATEMENTS) {
      try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
    }
  } catch { /* non-fatal — never block the request on sync */ }
}

/**
 * GET /api/employees/probation
 *
 * Returns probation review records. We store probation reviews as
 * PerformanceReview entries with reviewCycle='Probation'. This avoids
 * creating a separate Probation table while keeping the data model clean.
 *
 * Query params:
 *   ?employeeId=<id>  — filter by employee
 *   ?status=<status>  — filter by status (pending, in_progress, completed)
 *   ?page=<n>         — pagination (default 1)
 *   ?limit=<n>        — page size (default 20)
 *   ?alerts=1         — run the reminder / overdue / escalation alerts after
 *                       the response (BUG_489; same rules as the cron endpoint)
 *
 * BUG_488 — only employees who have JOINED (dateOfJoining <= today) are
 * listed, whatever their lifecycle/onboarding state. Employees whose status
 * is still "probation" but who have NO review row yet (archived / imported /
 * never auto-created) are synthesised from the Employee record so they appear
 * in "All on Probation" and can be evaluated — nobody on probation is
 * invisible to the tracker.
 *
 * BUG_494 — the response carries the Probation & Notice configuration that
 * drives the page (reminder window, extension limits, confirmation chain,
 * date mode, review form, auto letter, escalation) plus per-row chain/stage
 * information so the UI can show "Awaiting <tier> (n of m)" and gate the
 * Confirm / Extend actions for the CURRENT tier's approvers.
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // Employee Module rules - access matrix: "Probation" → View
    try { const pr = await getEmpModuleRules(db as any, String((decoded as any).tenantId ?? '') || null); const d = empDenyReason(pr, String(decoded.role ?? ''), 'Probation', 'View'); if (d) return NextResponse.json({ error: d }, { status: 403, headers: corsHeaders() }); } catch {}

    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const employeeId = searchParams.get('employeeId');
    const status = searchParams.get('status');
    const tenantId = String((decoded as any).tenantId ?? '') || null;

    // ─── Inline schema-sync for PerformanceReview table ───
    // Ensures the table + ALL model columns exist (fixes P2022 on tenant DBs
    // that haven't been synced, and upgrades legacy table shapes).
    await syncPerformanceReviewTable(db);

    // ─── BUG_494 — configuration that drives the tracker ───
    const { loadProbationNoticeSettings, describeProbationChain, countProbationExtensions } = await import('@/lib/probation-workflow');
    const { loadWorkflowConfig } = await import('@/lib/approverResolve');
    const pnSettings = await loadProbationNoticeSettings(db as any, tenantId);
    const wfConfig = await loadWorkflowConfig(db as Record<string, any>, request, 'probation_confirmation').catch(() => null);
    // HRMS_BUG_592 — the route shown on the page IS the CONFIGURED Probation
    // Confirmation workflow (Approval Workflow Settings). A chain saved as
    // Draft reads "Not configured" (the PATCH gate refuses it too); a tenant that
    // never configured the type sees the engine's first-run chain it will get.
    // The retired "Confirmation Done By" preset never overrides a workflow (HRMS_BUG_590).
    let tiers = resolveProbationTiers(pnSettings?.confirmBy, wfConfig?.tiers || null);
    if (!wfConfig?.tiers?.length) {
      const savedAny = tenantId
        ? await db.employeeWorkflowConfig.findFirst({ where: { tenantId, workflowType: 'probation_confirmation' }, select: { id: true } }).catch(() => null)
        : null;
      const { WORKFLOW_SEEDS } = await import('@/lib/approverResolve');
      tiers = savedAny ? [] : resolveProbationTiers(null, null, { seed: WORKFLOW_SEEDS.probation_confirmation });
    }
    const chainLabel = tiers.length ? describeProbationChain(tiers) : 'Not configured';

    // ─── Use raw SQL for maximum compatibility across tenant DBs ───
    // Previously this used db.performanceReview.findMany() which can fail
    // silently on tenant DBs where the Prisma client hasn't been regenerated
    // with the latest schema. Raw SQL is more reliable.
    let reviews: any[] = [];
    let total = 0;
    try {
      // Build raw SQL query
      const conditions: string[] = [`pr."reviewCycle" = 'Probation'`];
      const params: unknown[] = [];
      if (employeeId) {
        params.push(employeeId);
        conditions.push(`pr."employeeId" = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conditions.push(`pr."status" = $${params.length}`);
      }
      // BUG_488 — only employees who have JOINED (joining date on or before
      // today) are listed. The joining date is the business rule; the
      // onboarding lifecycle state is NOT used here because every Add Employee
      // record starts at 'pending_joining' and stays there until HR completes
      // the onboarding chain — that must not hide joined employees from the
      // tracker.
      conditions.push(`(e."id" IS NOT NULL AND e."dateOfJoining" IS NOT NULL AND e."dateOfJoining" <= NOW())`);
      const whereClause = `WHERE ${conditions.join(' AND ')}`;

      // Count total (same join as the fetch — the joined-only condition
      // references the Employee alias)
      try {
        const countRows = await db.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS count FROM "PerformanceReview" pr LEFT JOIN "Employee" e ON e."id" = pr."employeeId" ${whereClause}`,
          ...params,
        ) as any[];
        total = countRows?.[0]?.count || 0;
      } catch (countErr) {
        console.error('[Probation GET] count failed:', countErr);
        total = 0;
      }

      // Fetch rows with employee join
      const offset = (page - 1) * limit;
      const queryParams = [...params, limit, offset];
      reviews = await db.$queryRawUnsafe(
        `SELECT pr.*,
           e."firstName" AS "empFirstName",
           e."lastName"  AS "empLastName",
           e."employeeId" AS "empCode",
           e."dateOfJoining" AS "empDateOfJoining",
           e."avatar" AS "empAvatar",
           e."employeeStatus" AS "empStatus",
           e."status" AS "empRecordStatus",
           e."employeeType" AS "empType",
           e."reportingManagerId" AS "empReportingManagerId",
           mgr."userId" AS "mgrUserId",
           d."name" AS "deptName",
           des."title" AS "desgTitle"
         FROM "PerformanceReview" pr
         LEFT JOIN "Employee" e ON e."id" = pr."employeeId"
         LEFT JOIN "Employee" mgr ON mgr."id" = e."reportingManagerId"
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" des ON des."id" = e."designationId"
         ${whereClause}
         ORDER BY pr."createdAt" DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        ...queryParams,
      ) as any[];
    } catch (queryErr) {
      const errObj = queryErr as { code?: string; message?: string };
      console.error('[Probation GET] query failed:', errObj);
      // If the table doesn't exist or query fails, return empty list instead of erroring
      return NextResponse.json({
        probations: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        config: configPayload(pnSettings, chainLabel, tiers.length),
        _debug: { error: errObj.message, code: errObj.code },
      }, { headers: corsHeaders() });
    }

    // Map PerformanceReview records to the probation shape expected by the UI
    const probations = reviews.map(r => {
      const review = (r as any);
      // Parse comments as JSON if it looks like JSON (we store the full form as JSON)
      let probationData: any = {};
      try {
        if (review.comments && review.comments.startsWith('{')) {
          probationData = JSON.parse(review.comments);
        }
      } catch { /* not JSON — treat as plain comment */ }

      // Build employee name from the joined employee columns
      const empFirstName = review.empFirstName || review.employee?.firstName || '';
      const empLastName = review.empLastName || review.employee?.lastName || '';
      const employeeName = `${empFirstName} ${empLastName}`.trim() || 'Unknown';
      const employeeCode = review.empCode || review.employee?.employeeId || '—';
      const departmentName = review.deptName || review.employee?.department?.name || '—';
      const designationTitle = review.desgTitle || review.employee?.designation?.title || '—';

      // Calculate probation end date from start date + period + extension.
      // BUG_488/#8 — the start falls back to Employee.dateOfJoining so the UI
      // shows the DOJ-based probation start instead of the row createdAt.
      let endDate: string | null = null;
      const joiningIso = review.empDateOfJoining ? new Date(review.empDateOfJoining).toISOString() : null;
      const startDateStr = probationData.probationStartDate || joiningIso || null;
      if (startDateStr && probationData.probationPeriod) {
        try {
          const start = new Date(startDateStr);
          const end = new Date(start);
          end.setMonth(end.getMonth() + Number(probationData.probationPeriod) + Number(probationData.extensionPeriod || 0));
          endDate = end.toISOString();
        } catch { /* invalid date */ }
      }

      // ─── BUG_490/494 — current approval tier of this review ───
      const st = String(review.status || 'pending').toLowerCase();
      const active = ['pending', 'in_progress'].includes(st);
      const stage = String(probationData.workflowStage || 'hr_review');
      const stageDone = stage === 'completed';
      // BUG_490 — a review finalized as an EXTENSION (status in_progress, stage
      // completed) is re-openable: it acts at TIER 1 of the chain again, so the
      // UI gates Confirm/Extend on the first tier's approvers, not on the tier
      // that finalized the earlier cycle.
      const reopened = active && stageDone && String(probationData.decision || '').toLowerCase() === 'extend';
      const tierIndex = Math.min(Math.max(1, Number(probationData.tierIndex) || (stage === 'hr_review' ? 1 : stage.startsWith('tier_') ? Number(stage.slice(5)) || 1 : 1)), Math.max(1, tiers.length));
      const currentTier = tiers[tierIndex - 1] || null;
      const stageLabel = !active
        ? 'Completed'
        : reopened
          ? `Extended — open for re-evaluation${tiers.length ? ` (${tiers[0]?.approverName || 'approver'} evaluates first)` : ''}`
          : tiers.length > 1
            ? `Awaiting ${currentTier?.approverName || currentTier?.approverType || 'approver'} (tier ${tierIndex} of ${tiers.length})`
            : `Awaiting ${currentTier?.approverName || 'approver'}`;
      // Resolved audience of the tier that acts NEXT (for the client's canAct
      // gate): the current tier of an open review, or tier 1 of a fresh
      // re-evaluation when the previous review is finalized but the employee is
      // still on probation. The server PATCH gate stays authoritative.
      const actTierIdx = active && !reopened ? tierIndex : 1;
      const actTier = tiers[actTierIdx - 1] || null;
      const currentTierUserIds: string[] = [];
      if (actTier) {
        if (actTier.approverType === 'reporting_manager') { if (review.mgrUserId) currentTierUserIds.push(String(review.mgrUserId)); }
        else if (actTier.approverType === 'specific_user' && actTier.approverUserId) currentTierUserIds.push(String(actTier.approverUserId));
        // role-based tiers (hr_admin / tenant_admin / ceo / finance / specific_employee)
        // are judged client-side by role; the server PATCH gate stays authoritative.
      }

      return {
        id: review.id,
        employeeId: review.employeeId,
        employee: review.employee || (empFirstName ? {
          id: review.employeeId,
          firstName: empFirstName,
          lastName: empLastName,
          employeeId: employeeCode,
          avatar: review.empAvatar,
          department: { name: departmentName },
          designation: { title: designationTitle },
        } : null),
        // UI-expected fields (ProbationRecord interface)
        employeeName,
        employeeCode,
        startDate: startDateStr,
        endDate,
        probationPeriod: Number(probationData.probationPeriod) || 0,
        // BUG_488 — per-row employee fields so the UI can show/act on them
        employeeStatus: review.empStatus || null,
        // HRMS_BUG_581 — the Employee.status (terminated / resigned / inactive) so the tracker keeps separated staff out of the active lists and shows them under History with outcome 'Terminated'
        employeeRecordStatus: review.empRecordStatus || null,
        employeeType: review.empType || null,
        dateOfJoining: joiningIso,
        ratings: Array.isArray(probationData.ratings) ? probationData.ratings : [],
        strengths: review.strengths || probationData.strengths || null,
        improvements: review.improvements || probationData.improvements || null,
        // Probation-specific fields (stored in comments JSON)
        probationStartDate: probationData.probationStartDate || null,
        extensionPeriod: probationData.extensionPeriod || 0,
        // BUG_494 — extensions used so far vs. the configured maximum
        extensionCount: countProbationExtensions(probationData),
        maxExtensions: Math.max(0, parseInt(String(pnSettings?.maxExtensions ?? '1'), 10) || 0),
        performanceRating: probationData.performanceRating || review.overallRating || 0,
        reviewComments: probationData.reviewComments || '',
        kpiStatus: probationData.kpiStatus || 'pending',
        decision: probationData.decision || 'pending',
        effectiveDate: probationData.effectiveDate || null,
        confirmationLetter: probationData.confirmationLetter || null,
        payrollEligible: probationData.payrollEligible === true,
        payrollEligibilityDate: probationData.payrollEligibilityDate || null,
        statusHistory: Array.isArray(probationData.statusHistory) ? probationData.statusHistory : [],
        notificationHistory: Array.isArray(probationData.notificationHistory) ? probationData.notificationHistory : [],
        // Workflow fields
        workflowStage: stage,
        tierIndex,
        tierTotal: tiers.length,
        tierDecisions: Array.isArray(probationData.tierDecisions) ? probationData.tierDecisions : [],
        stageLabel,
        currentTierUserIds,
        currentTierType: actTier?.approverType || null,
        currentTierLabel: actTier?.approverName || actTier?.approverType || null,
        escalatedAt: probationData.escalatedAt || null,
        escalationLabel: probationData.escalatedTo || null,
        escalatedTo: probationData.escalatedTo || null,
        // HRMS_BUG_582 — Terminate recommendation → Termination request (TERM-nnn) raised from this review
        terminationRequestNo: probationData.terminationRequestNo || null,
        terminationPending: probationData.terminationPending === true && probationData.terminationApplied !== true,
        terminationApplied: probationData.terminationApplied === true,
        lastAlertType: probationData.lastAlertType || null,
        hrDecision: probationData.hrDecision || null,
        hrComments: probationData.hrComments || '',
        hrActionDate: probationData.hrActionDate || null,
        mdAction: probationData.mdAction || null,
        mdComments: probationData.mdComments || '',
        mdActionDate: probationData.mdActionDate || null,
        autoCreated: probationData.autoCreated || false,
        // Extra fields for richer display
        department: departmentName,
        designation: designationTitle,
        // Standard review fields
        status: review.status,
        reviewDate: review.reviewDate,
        createdAt: review.createdAt,
        updatedAt: review.updatedAt,
      };
    });

    // ─── BUG_488 — employees on probation WITHOUT a review row (archived, imported
    // through a path that does not auto-create, or created before the
    // auto-create existed) are synthesised from the Employee record so they are
    // listed in "All on Probation" and can be evaluated from the tracker. ───
    let synthesised: any[] = [];
    if (page === 1 && !status) {
      try {
        const cfgMonths = Number(pnSettings?.months) || 6;
        const rows = await db.$queryRawUnsafe(
          `SELECT e."id", e."employeeId", e."firstName", e."lastName", e."avatar", e."dateOfJoining",
                  e."employeeStatus", e."employeeType", e."reportingManagerId", mgr."userId" AS "mgrUserId",
                  d."name" AS "deptName", des."title" AS "desgTitle"
           FROM "Employee" e
           LEFT JOIN "Employee" mgr ON mgr."id" = e."reportingManagerId"
           LEFT JOIN "Department" d ON d."id" = e."departmentId"
           LEFT JOIN "Designation" des ON des."id" = e."designationId"
           WHERE e."employeeStatus" = 'probation'
             AND e."dateOfJoining" IS NOT NULL AND e."dateOfJoining" <= NOW()
             AND e."status" NOT IN ('terminated', 'resigned', 'inactive', 'relieved')
             AND COALESCE(e."lifecycleStatus", '') <> 'exited'
             AND NOT EXISTS (SELECT 1 FROM "PerformanceReview" pr WHERE pr."employeeId" = e."id" AND pr."reviewCycle" = 'Probation')
             ${employeeId ? `AND e."id" = $1` : ''}
           ORDER BY e."dateOfJoining" ASC LIMIT 100`,
          ...(employeeId ? [employeeId] : []),
        ) as any[];
        synthesised = rows.map(e => {
          const joiningIso = e.dateOfJoining ? new Date(e.dateOfJoining).toISOString() : null;
          const end = joiningIso ? new Date(joiningIso) : null;
          if (end) end.setMonth(end.getMonth() + cfgMonths);
          const employee = {
            id: e.id, firstName: e.firstName || '', lastName: e.lastName || '', employeeId: e.employeeId || '',
            avatar: e.avatar || null, department: { name: e.deptName || '—' }, designation: { title: e.desgTitle || '—' },
          };
          const currentTierUserIds = tiers[0]?.approverType === 'reporting_manager' && e.mgrUserId ? [String(e.mgrUserId)] : [];
          return {
            id: null,
            synthetic: true,
            employeeId: e.id,
            employee,
            employeeName: `${e.firstName || ''} ${e.lastName || ''}`.trim() || 'Unknown',
            employeeCode: e.employeeId || '—',
            startDate: joiningIso,
            endDate: end ? end.toISOString() : null,
            probationPeriod: cfgMonths,
            employeeStatus: e.employeeStatus || 'probation',
            employeeType: e.employeeType || null,
            dateOfJoining: joiningIso,
            ratings: [], strengths: null, improvements: null,
            probationStartDate: joiningIso, extensionPeriod: 0, extensionCount: 0,
            maxExtensions: Math.max(0, parseInt(String(pnSettings?.maxExtensions ?? '1'), 10) || 0),
            performanceRating: 0, reviewComments: '', kpiStatus: 'pending', decision: 'pending',
            effectiveDate: null, confirmationLetter: null, payrollEligible: false, payrollEligibilityDate: null,
            statusHistory: [], notificationHistory: [], tierDecisions: [],
            workflowStage: 'not_started', tierIndex: 1, tierTotal: tiers.length,
            stageLabel: tiers.length ? `Not started — ${tiers[0]?.approverName || 'approver'} evaluates first` : 'Not started',
            currentTierUserIds,
            currentTierType: tiers[0]?.approverType || null,
            currentTierLabel: tiers[0]?.approverName || null,
            escalatedAt: null, escalatedTo: null, lastAlertType: null,
            autoCreated: false, department: e.deptName || '—', designation: e.desgTitle || '—',
            status: 'not_started', reviewDate: null, createdAt: e.dateOfJoining || null, updatedAt: null,
          };
        });
      } catch (synthErr) {
        console.warn('[Probation GET] probation-without-review synthesis skipped:', synthErr instanceof Error ? synthErr.message : synthErr);
      }
    }

    const response = NextResponse.json(
      {
        probations: [...probations, ...synthesised],
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        config: configPayload(pnSettings, chainLabel, tiers.length),
      },
      { headers: corsHeaders() }
    );

    // ─── BUG_489/494 — reminder / overdue / escalation alerts run after the
    // response (the cron endpoint may not be scheduled for this tenant). ───
    if (searchParams.get('alerts') === '1' && tenantId) {
      try {
        // `after` is exported from next/server (Next ≥ 15.1); the import is
        // dynamic so older runtimes fall back to the bounded inline run below.
        const { after } = await import('next/server');
        if (typeof after !== 'function') throw new Error('after() unavailable');
        after(async () => {
          const { runProbationAlerts } = await import('@/lib/probation-notify');
          await runProbationAlerts(db as any, tenantId, { request });
        });
      } catch {
        // `after` unavailable (older runtime) — run inline but bounded.
        const { runProbationAlerts } = await import('@/lib/probation-notify');
        await Promise.race([
          runProbationAlerts(db as any, tenantId, { request, limit: 25 }),
          new Promise(resolve => setTimeout(resolve, 4000)),
        ]);
      }
    }
    return response;
  } catch (error) {
    console.error('Get probations error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/** BUG_494 — the configuration block the probation page applies. */
function configPayload(pn: any, chainLabel: string, tierCount: number) {
  return {
    months: Number(pn?.months) || 6,
    reviewReminder: Math.max(1, Number(pn?.reviewReminder) || 15),
    extDuration: String(pn?.extDuration || '3 months'),
    maxExtensions: String(pn?.maxExtensions ?? '1'),
    confirmBy: String(pn?.confirmBy || ''),
    confirmationMode: String(pn?.confirmationMode || 'auto'),
    reviewFormRequired: pn?.reviewFormRequired !== false,
    autoLetter: pn?.autoLetter !== false,
    noAction: String(pn?.noAction || 'Escalate to HR head'),
    probEnabled: pn?.probEnabled !== false,
    approvalChain: chainLabel || 'Not configured',
    tierCount,
  };
}

/**
 * POST /api/employees/probation
 *
 * Creates a probation review record. We store this as a PerformanceReview
 * with reviewCycle='Probation'. The full probation form data (probationStartDate,
 * probationPeriod, extensionPeriod, performanceRating, reviewComments, kpiStatus,
 * decision, effectiveDate, confirmationLetter) is serialized as JSON in the
 * `comments` field so it can be retrieved later.
 */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // Employee Module rules - access matrix: "Probation" → Edit
    try { const pr = await getEmpModuleRules(db as any, String((decoded as any).tenantId ?? '') || null); const d = empDenyReason(pr, String(decoded.role ?? ''), 'Probation', 'Edit'); if (d) return NextResponse.json({ error: d }, { status: 403, headers: corsHeaders() }); } catch {}

    const body = await request.json();
    const {
      employeeId,
      probationStartDate,
      probationPeriod,
      extensionPeriod,
      performanceRating,
      reviewComments,
      kpiStatus,
      decision,
      effectiveDate,
      confirmationLetter,
      ratings,
      strengths,
      improvements,
    } = body;

    if (!employeeId) {
      return NextResponse.json(
        { error: 'Employee ID is required' },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ─── Task 65 BUG FIX: prevent duplicate probation reviews ───
    // Check if an active (non-archived) probation review already exists for
    // this employee. If so, reject with a clear validation message.
    const existingReview = await db.performanceReview.findFirst({
      where: {
        employeeId,
        reviewCycle: 'Probation',
        status: { in: ['pending', 'approved', 'active', 'in_progress'] }, // NOT rejected/archived/completed
      },
      select: { id: true, status: true, createdAt: true },
    }).catch(() => null);
    if (existingReview) {
      // BUG_490 — the existing review is handed back so the caller can open it
      // (the tracker then PATCHes it through the workflow instead of creating
      // a duplicate); HR/Admin can archive a stuck one via DELETE.
      return NextResponse.json(
        {
          error: `An active probation review already exists for this employee (status: ${existingReview.status}, created: ${new Date(existingReview.createdAt).toLocaleDateString()}). Open the existing review to act on it — or archive it first if it is stuck.`,
          existingReviewId: existingReview.id,
          existingStatus: existingReview.status,
        },
        { status: 409, headers: corsHeaders() }
      );
    }

    // ─── Task 65 BUG FIX: block normal review for confirmed employees ───
    // If the employee's status is 'confirmed' (probation completed), they
    // should not be eligible for another normal probation review.
    const employee = await db.employee.findUnique({
      where: { id: employeeId },
      select: { id: true, employeeId: true, employeeStatus: true, status: true, firstName: true, lastName: true, dateOfJoining: true, userId: true, email: true, department: { select: { name: true } } },
    }).catch(() => null);
    if (!employee) {
      // QA P2011 hardening: a bogus employeeId used to fall through to the
      // create and explode as a DB-level error. Fail fast with a clear message.
      return NextResponse.json(
        { error: 'Employee not found for this probation review. Please select a valid employee and try again.' },
        { status: 400, headers: corsHeaders() }
      );
    }
    const { validateEffectiveDate, appendProbationHistory, sanitizeProbationRatings, averageProbationRating, PROBATION_RATING_CRITERIA, loadProbationNoticeSettings } = await import('@/lib/probation-workflow');
    const effectiveDateError = validateEffectiveDate(effectiveDate, employee.dateOfJoining);
    if (effectiveDateError) {
      return NextResponse.json({ error: effectiveDateError }, { status: 400, headers: corsHeaders() });
    }

    // ─── BUG_491 — evaluation form ratings ───
    // Sanitize the submitted {criterion, score} ratings. When the Probation &
    // Notice settings mark the review form mandatory, every criterion must be
    // rated before the review can be submitted.
    const ratingList = sanitizeProbationRatings(ratings);
    // BUG_494 — the same merged Probation & Notice settings the [id] PATCH route
    // enforces (defaults included), so a review can never be created without
    // the mandatory ratings and then fail its own tier-1 auto-advance.
    const pnCfg = await loadProbationNoticeSettings(db, String((decoded as any).tenantId ?? '') || null);
    if (pnCfg?.reviewFormRequired !== false) {
      const missingCriteria = PROBATION_RATING_CRITERIA.filter((c) => !ratingList.some((r) => r.criterion === c));
      if (missingCriteria.length) {
        return NextResponse.json(
          { error: `Probation review form is mandatory (Probation & Notice settings). Please rate all criteria before submitting. Missing: ${missingCriteria.join(', ')}.` },
          { status: 400, headers: corsHeaders() }
        );
      }
    }
    const avgRating = averageProbationRating(ratingList);
    const finalPerformanceRating = Number(performanceRating) || avgRating;

    // ─── BUG_494 — Probation & Notice settings drive the defaults ───
    // When HR submits without a start date / period (first-time submit from
    // the tracker), derive them from the employee's joining date and the
    // configured probation months instead of rejecting the request.
    const joinDate = employee.dateOfJoining ? new Date(employee.dateOfJoining) : null;
    const resolvedStart = probationStartDate || (joinDate && !isNaN(joinDate.getTime()) ? joinDate.toISOString() : null);
    const resolvedPeriod = Number(probationPeriod) || Number(pnCfg?.months) || 6;
    if (!resolvedStart) {
      return NextResponse.json(
        { error: 'Probation start date could not be derived — the employee has no joining date on record. Please provide a probation start date.' },
        { status: 400, headers: corsHeaders() }
      );
    }
    const empStatus = employee.employeeStatus || employee.status;
    if (empStatus === 'confirmed' && decision !== 'extend' && decision !== 'terminate') {
      return NextResponse.json(
        { error: `${employee.firstName} ${employee.lastName} has already completed probation (status: confirmed). A normal probation review cannot be submitted for confirmed employees. Use "Extend" or "Terminate" if you need to take action.` },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ─── Task 65: sanitize free-text fields (reviewComments, etc.) ───
    const { sanitizeMultiLineText } = await import('@/lib/sanitize');
    const cleanReviewComments = sanitizeMultiLineText(reviewComments, 5000);
    // BUG_491 — strengths / improvements are persisted on the review columns
    // (no longer dropped), alongside the ratings inside the comments JSON.
    const strengthsText = sanitizeMultiLineText(strengths, 5000);
    const improvementsText = sanitizeMultiLineText(improvements, 5000);

    // ─── Inline schema-sync for PerformanceReview table ───
    await syncPerformanceReviewTable(db);

    // Serialize the full probation form data as JSON in the comments field
    // so we can retrieve all probation-specific fields later
    const probationPayload: Record<string, unknown> = {
      probationStartDate: resolvedStart,
      probationPeriod: resolvedPeriod,
      extensionPeriod: extensionPeriod || 0,
      performanceRating: finalPerformanceRating,
      ratings: ratingList,
      strengths: strengthsText,
      improvements: improvementsText,
      reviewComments: cleanReviewComments || '',
      kpiStatus: kpiStatus || 'pending',
      decision: decision || 'pending',
      effectiveDate: effectiveDate || null,
      confirmationLetter: confirmationLetter || null,
      workflowStage: 'hr_review',
      tierIndex: 1,
    };
    appendProbationHistory(probationPayload, {
      action: 'submitted', actorId: String(decoded.userId), actorRole: String(decoded.role || 'employee'),
      comments: cleanReviewComments, fromStatus: 'draft', toStatus: 'pending',
    });
    const probationData = JSON.stringify(probationPayload);

    // Map decision → submitted status
    // When an employee/manager submits a probation review, it goes to HR/Admin
    // for approval. The status is always 'pending' on submission.
    // HR/Admin can then approve (confirm), extend, or reject via the [id] route.
    const status = 'pending'; // Always pending on submission — goes to HR for review

    // Preserve the submitting HR user's Employee id when one exists. The
    // current model makes reviewerId optional, so a valid HR/User account can
    // submit even when it has not been linked to an Employee profile yet.
    const reviewerEmployee = await db.employee.findFirst({
      where: { userId: String(decoded.userId) },
      select: { id: true },
    }).catch(() => null);

    // Null-safe create data: every NOT NULL column gets an explicit, typed
    // value so Prisma never sends NULL where the DB forbids it (QA P2011 fix).
    const createData = {
      employeeId,
      reviewCycle: 'Probation',
      reviewPeriod: `Probation (${resolvedPeriod} months)`,
      reviewerId: reviewerEmployee?.id || null,
      rating: finalPerformanceRating,
      overallRating: finalPerformanceRating,
      comments: probationData,
      strengths: strengthsText || null,
      improvements: improvementsText || null,
      status, // 'pending' — submitted for HR review
      reviewDate: effectiveDate ? new Date(effectiveDate) : new Date(),
    };

    let review;
    try {
      review = await db.performanceReview.create({
        data: createData,
        include: {
          employee: {
            select: { firstName: true, lastName: true, employeeId: true },
          },
        },
      });
    } catch (createErrRaw) {
      const createErr = createErrRaw as { code?: string; message?: string; meta?: { field_name?: string; fields?: string[] } };
      console.error('[Probation POST] create failed:', createErr);
      // Retry only after the explicit, allow-listed schema sync above. Never
      // drop NOT NULL from an arbitrary column based on an exception string.
      let healed = false;
      try {
        if (createErr.code === 'P2011') {
          await syncPerformanceReviewTable(db);
          healed = true;
        } else if (createErr.code === 'P2021' || createErr.code === 'P2022' || createErr.code === 'P2023') {
          await syncPerformanceReviewTable(db);
          healed = true;
        }
      } catch (healErr) {
        console.error('[Probation POST] self-heal failed:', healErr);
      }
      if (!healed) {
        if (createErr.code === 'P2003') {
          return NextResponse.json({ error: 'The selected employee or reviewer account is not valid for this tenant. Please refresh the employee list and try again.' }, { status: 400, headers: corsHeaders() });
        }
        return NextResponse.json({ error: 'The probation review could not be saved because required review data is missing. Please verify the employee, dates, and review period.' }, { status: 400, headers: corsHeaders() });
      }
      try {
        review = await db.performanceReview.create({
          data: createData,
          include: {
            employee: {
              select: { firstName: true, lastName: true, employeeId: true },
            },
          },
        });
      } catch (retryError) {
        console.error('[Probation POST] create retry failed:', retryError);
        return NextResponse.json({ error: 'The probation review could not be saved. Please verify all required employee, date, period, rating, and comment fields.' }, { status: 400, headers: corsHeaders() });
      }
    }

    // Log to audit
    try {
      await db.auditLog.create({
        data: {
          userId: decoded.userId as string,
          action: 'CREATE_PROBATION_REVIEW',
          module: 'employees',
          details: `Created probation review for ${(review as any).employee?.firstName} ${(review as any).employee?.lastName} - Decision: ${decision}`,
        },
      });
    } catch { /* non-critical */ }

    /* local notification delivery retained alongside the shared dispatcher */
    // Probation Review Submitted → notify Employee + HR
    // (For extend/terminate/confirm, the [id] route handles the follow-up
    // notifications to MD/Employee. Here we just notify that the review
    // was submitted.)
    try {
      const { createNotification, sendNotificationEmail } = await import('@/lib/notifications');
      const { resolveRoleRecipients } = await import('@/lib/notification-center');
      const { ensureWorkflowConfig, resolveTierApprovers } = await import('@/lib/approverResolve');
      const { buildBrandedEmailForTenant } = await import('@/lib/tenant-branding');
      const empName = `${(review as any).employee?.firstName || ''} ${(review as any).employee?.lastName || ''}`.trim();
      const tenantId = (decoded as any).tenantId as string;
      const appOrigin = new URL(request.url).origin;
      const submittingUser = await db.user.findUnique({ where: { id: String(decoded.userId) }, select: { name: true, email: true } }).catch(() => null);
      const probationEnd = new Date(resolvedStart);
      probationEnd.setMonth(probationEnd.getMonth() + Number(resolvedPeriod || 0));
      const deliveryHistory: Array<Record<string, unknown>> = [];

      // Notify the employee
      if (employee && employee.id) {
        let empNotif: { id: string } | null = null;
        if (employee.userId) {
          empNotif = await createNotification({
            tenantId,
            userId: employee.userId,
            title: 'Probation Review Submitted',
            message: `Your probation review has been submitted. Decision: ${decision || 'pending'}. HR will review and process it shortly.`,
            type: 'info',
            category: 'performance',
            link: '/employees/probation',
          }).catch(() => null);
        }
        let employeeEmailSent = false;
        if (employee.email && empNotif?.id) {
          try {
            const html = await buildBrandedEmailForTenant(tenantId, {
              title: 'Probation Review Submitted',
              bodyText: 'Your probation review has been submitted and is pending HR review.',
            });
            employeeEmailSent = await sendNotificationEmail(db, tenantId, empNotif, employee.email!, 'Probation Review Submitted', html);
          } catch { employeeEmailSent = false; }
        }
        deliveryHistory.push({ event: 'probation_submitted_employee', recipientUserId: employee.userId, recipientEmail: employee.email, inAppStatus: employee.userId ? 'sent' : 'skipped', emailStatus: employeeEmailSent ? 'sent' : employee.email ? 'failed' : 'skipped', at: new Date().toISOString() });
      }

      // Notify the configured first-tier HR approver(s). Fall back to active
      // HR administrators only when the tenant has no resolvable assignment.
      const workflow = await ensureWorkflowConfig(db as Record<string, any>, request, 'probation_confirmation').catch(() => null);
      const assigned = workflow?.tiers?.[0]
        ? await resolveTierApprovers(db as Record<string, any>, workflow.tiers[0], employeeId).catch(() => null)
        : null;
      const submitterIsHr = ['admin', 'company_hr_admin', 'hr_admin', 'tenant_admin', 'ceo', 'super_admin'].includes(String(decoded.role || '').toLowerCase());
      const hrRecipients = submitterIsHr
        ? [String(decoded.userId)]
        : assigned?.userIds?.length
          ? assigned.userIds
          : await resolveRoleRecipients(db, ['admin', 'company_hr_admin', 'hr_admin', 'tenant_admin', 'ceo']);
      for (const userId of hrRecipients) {
        const hrNotif = await createNotification({
          tenantId,
          userId,
          title: 'Action Required – Probation Review Pending',
          message: `Probation review for ${empName} (${employee.employeeId}) is waiting for HR action. Probation ends ${probationEnd.toLocaleDateString('en-IN')}. Status: Pending HR Review.`,
          type: 'info',
          category: 'performance',
          link: '/employees/probation',
        }).catch(() => null);
        const hrUser = await db.user.findUnique({ where: { id: userId }, select: { email: true } }).catch(() => null);
        let hrEmailSent = false;
        if (hrUser?.email && hrNotif?.id) {
          try {
            const innerHtml = `<p>Hi,</p><p>A probation review has been submitted${userId === String(decoded.userId) ? ' successfully' : ' and requires your review'}.</p><p><strong>Employee:</strong> ${empName}<br/><strong>Employee ID:</strong> ${employee.employeeId}<br/><strong>Department:</strong> ${employee.department?.name || '—'}<br/><strong>Probation End Date:</strong> ${probationEnd.toLocaleDateString('en-IN')}<br/><strong>Submitted By:</strong> ${submittingUser?.name || 'HR'}<br/><strong>Submitted On:</strong> ${new Date().toLocaleString('en-IN')}<br/><strong>Status:</strong> Pending HR Review</p><p><a href="${appOrigin}/employees/probation">View Probation Review</a></p>`;
            const html = await buildBrandedEmailForTenant(tenantId, {
              title: userId === String(decoded.userId) ? `Probation Review Submitted — ${empName}` : 'Action Required – Probation Review Pending',
              bodyHtml: innerHtml,
            });
            hrEmailSent = await sendNotificationEmail(db, tenantId, hrNotif, hrUser.email, userId === String(decoded.userId) ? `Probation Review Submitted — ${empName}` : `Action Required – Probation Review Pending`, html);
          } catch { hrEmailSent = false; }
        }
        deliveryHistory.push({ event: 'probation_submitted_hr', recipientUserId: userId, recipientEmail: hrUser?.email || null, inAppStatus: 'sent', emailStatus: hrEmailSent ? 'sent' : hrUser?.email ? 'failed' : 'skipped', at: new Date().toISOString() });
      }
      probationPayload.notificationHistory = deliveryHistory;
      await db.performanceReview.update({ where: { id: (review as any).id }, data: { comments: JSON.stringify(probationPayload) } }).catch(() => null);
    } catch { /* non-critical */ }
    // ─── Task 93 spec: employee status changes ONLY when the authorized
    // workflow action succeeds (final tier decision), never at submission.
    // The recommended decision ('terminate' etc.) is stored in the review
    // JSON and applied by the PATCH approval chain. A submission-time
    // audit entry documents the recommendation. ───
    if (decision === 'terminate' && employee) {
      try {
        await db.auditLog.create({
          data: {
            userId: decoded.userId as string,
            action: 'PROBATION_TERMINATE_RECOMMENDED',
            module: 'employees',
            details: `Probation review for ${employee.firstName} ${employee.lastName} recommends termination. Employee status will change only after the approval chain authorizes it.`,
          },
        });
      } catch { /* non-critical */ }
    }

    // ─── Task 93: Probation Review — Notification & Email Workflow ───
    // (1) Assigned HR (workflow tier 1 approvers, OTHER than the submitting
    //     HR user) get "Action Required – Probation Review Pending"
    //     (in-app + email via the Notification Center).
    // (2) The employee gets a "review submitted and under review" heads-up
    //     (unless employee-facing submission updates are disabled).
    // (3) The submitting HR user gets an in-app submission confirmation.
    // All dispatches are duplicate-guarded and recorded in
    // NotificationDelivery (audit trail).
    try {
      const { dispatchProbationEvent, resolveProbationTierRecipients, fmtDateTime } = await import('@/lib/probation-notify');
      const { loadWorkflowConfig } = await import('@/lib/approverResolve');
      const tenantId = (decoded as any).tenantId as string;
      const submitterId = (decoded as { userId?: string | null }).userId || null;
      const empName = `${employee.firstName || ''} ${employee.lastName || ''}`.trim();
      const empCode = (review as any).employee?.employeeId || '—';
      const submittedOn = fmtDateTime(new Date());

      const wfCfg = await loadWorkflowConfig(db as Record<string, any>, request, 'probation_confirmation').catch(() => null);

      // (1) Assigned HR reviewers — tier 1 of the configured chain
      const hrRecipients = await resolveProbationTierRecipients(
        db as Record<string, any>, wfCfg?.tiers, 1, employeeId,
      );
      await dispatchProbationEvent({
        db: db as Record<string, any>,
        tenantId,
        eventKey: 'probation.review_submitted',
        reviewId: (review as any).id,
        employee: {
          id: employeeId,
          firstName: employee.firstName,
          lastName: employee.lastName,
          employeeId: empCode,
        },
        recipients: hrRecipients,
        excludeUserIds: [submitterId], // spec: only if the recipient is a DIFFERENT HR user
        vars: {
          Probation_End_Date: resolvedStart ? fmtDateTime(resolvedStart).split(',')[0] : '—',
          Submitted_By: (decoded as any).name || 'HR',
          Submitted_On: submittedOn,
          Review_Status: 'Pending HR Review',
        },
        origin: request.headers.get('origin') || undefined,
      });

      // (2) Employee heads-up (unless disabled in the workflow configuration)
      const empUser = await db.employee.findUnique({
        where: { id: employeeId },
        select: { userId: true },
      }).catch(() => null);
      if (empUser?.userId) {
        await dispatchProbationEvent({
          db: db as Record<string, any>,
          tenantId,
          eventKey: 'probation.submitted_employee',
          reviewId: (review as any).id,
          employee: {
            id: employeeId,
            userId: empUser.userId,
            firstName: employee.firstName,
            lastName: employee.lastName,
            employeeId: empCode,
          },
          vars: {
            Submitted_By: (decoded as any).name || 'HR',
            Submitted_On: submittedOn,
            Review_Status: 'under review',
          },
          origin: request.headers.get('origin') || undefined,
        });
      }

      // (3) Submission confirmation to the submitting HR user (in-app)
      if (submitterId) {
        await dispatchProbationEvent({
          db: db as Record<string, any>,
          tenantId,
          eventKey: 'probation.submission_ack',
          reviewId: (review as any).id,
          employee: {
            id: employeeId,
            firstName: employee.firstName,
            lastName: employee.lastName,
            employeeId: empCode,
          },
          recipients: [{ userId: submitterId }],
          vars: {
            Submitted_On: submittedOn,
          },
          origin: request.headers.get('origin') || undefined,
        });
      }
      void empName;
    } catch (notifyErr) {
      console.warn('[Probation POST] notification dispatch failed (non-critical):', notifyErr);
    }

    // ─── BUG_490/494 — the new review is a PENDING review at tier 1 of the
    // configured confirmation chain ("Confirmation approval by": Manager + HR
    // etc.). When the submitting user is allowed to act at that tier (the
    // reporting manager, an HR-tier approver, or an override admin), the same
    // evaluation is recorded as the tier-1 decision right away through the
    // PATCH workflow — so a single "Submit Decision" advances the chain (and
    // a one-tier chain completes the confirmation) instead of parking the
    // review until a second click on "Resolve". A submitter who is not a
    // tier-1 approver (e.g. HR when the Reporting Manager evaluates first) gets
    // the normal "waiting for <tier>" outcome. ───
    let advanced: { message: string | null; probation: Record<string, unknown> | null } | null = null;
    let waitLabel = '';
    try {
      // HRMS_BUG_592 — the persisted approval-config tiers are the chain (or
      // the engine's seeded first-run chain); "Confirmation Done By" is retired (HRMS_BUG_590).
      const { ensureWorkflowConfig, WORKFLOW_SEEDS } = await import('@/lib/approverResolve');
      const wf = await ensureWorkflowConfig(db as Record<string, any>, request, 'probation_confirmation').catch(() => null);
      const chain = resolveProbationTiers(null, wf?.tiers || null, { seed: WORKFLOW_SEEDS.probation_confirmation });
      const chainNow = chain.length ? chain : null;
      const tierAction = decision === 'confirm' ? 'approve' : decision === 'extend' ? 'extend' : decision === 'terminate' ? 'reject' : null;
      const roleNow = String(decoded.role || '').toLowerCase();
      let canActTier1 = chainNow && tierAction ? ['super_admin', 'tenant_admin', 'ceo'].includes(roleNow) : false;
      if (chainNow && !canActTier1) {
        const t1 = chainNow[0];
        if (t1?.approverType === 'hr_admin' && ['admin', 'company_hr_admin', 'hr_admin', 'manager'].includes(roleNow)) canActTier1 = true;
        else {
          const resolved1 = await resolveTierApprovers(db as Record<string, any>, t1 as WorkflowTier, employeeId).catch(() => null);
          if (resolved1?.userIds?.includes(String(decoded.userId))) canActTier1 = true;
        }
      }
      if (chainNow && tierAction && canActTier1) {
        const patchBody = {
          action: tierAction,
          comments: cleanReviewComments || undefined,
          effectiveDate: effectiveDate || undefined,
          ratings: ratingList.length ? ratingList : undefined,
          strengths: strengthsText || undefined,
          improvements: improvementsText || undefined,
          ...(tierAction === 'extend' ? { extensionPeriod: Number(extensionPeriod) || undefined } : {}),
        };
        const { PATCH } = await import('./[id]/route');
        const patchReq = new Request(request.url, { method: 'PATCH', headers: request.headers, body: JSON.stringify(patchBody) });
        const patchRes = await PATCH(patchReq, { params: Promise.resolve({ id: (review as any).id }) });
        if (!patchRes) throw new Error('probation [id] PATCH returned no response');
        const patchData: any = await patchRes.json().catch(() => ({}));
        if (patchRes.ok) {
          advanced = { message: patchData?.message || null, probation: patchData?.probation || null };
        } else {
          waitLabel = String(patchData?.error || '').match(/waiting for approval from:\s*(.+?)\./i)?.[1] || '';
        }
      } else if (chainNow) {
        waitLabel = chainNow[0]?.approverName || 'the first approver';
      }
    } catch (advErr) {
      console.warn('[Probation POST] tier-1 auto-advance skipped:', advErr instanceof Error ? advErr.message : advErr);
    }
    const finalStatus = String((advanced?.probation as any)?.status || (review as any).status);
    const finalMessage = advanced
      ? String(advanced.message || 'Decision recorded through the approval chain.')
      : waitLabel
        ? `Probation review submitted — waiting for ${waitLabel}. They act on it from My Approvals or this tracker.`
        : 'Probation review submitted successfully. It has been sent to HR/Admin for approval.';
    return NextResponse.json(
      {
        success: true,
        message: finalMessage,
        probation: {
          id: (review as any).id,
          employeeId,
          probationStartDate: resolvedStart,
          probationPeriod: resolvedPeriod,
          extensionPeriod: extensionPeriod || 0,
          performanceRating: finalPerformanceRating,
          ratings: ratingList,
          strengths: strengthsText || null,
          improvements: improvementsText || null,
          reviewComments: reviewComments || '',
          kpiStatus: kpiStatus || 'pending',
          decision: decision || 'pending',
          effectiveDate,
          confirmationLetter,
          status: finalStatus,
          workflowStage: (advanced as any)?.probation?.workflowStage || 'hr_review',
          tierIndex: (advanced as any)?.probation?.tierIndex || 1,
          waitingFor: waitLabel || null,
          createdAt: (review as any).createdAt,
        },
      },
      { status: 201, headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Create probation error:', error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : 'Internal server error',
        details: error instanceof Error ? error.message : 'Unknown',
      },
      { status: 500, headers: corsHeaders() }
    );
  }
}
