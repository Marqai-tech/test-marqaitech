/* eslint-disable @typescript-eslint/no-explicit-any -- legacy loosely-typed route: tenant Prisma handle, raw SQL rows and lifecycle JSON payloads are consumed as any (kept surgical; no runtime change) */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { assertEssActivated } from '@/lib/ess-gate';
import { verifyToken, getTokenFromHeaders } from '@/lib/auth';
import { createNotification } from '@/lib/notifications';
import { loadEmployeeSetting } from '@/lib/employee-config';
import { getEmpModuleRules, empDenyReason } from '@/lib/employee-module-rules';
import type { ProbationNoticeSection } from '@/lib/employee-module-defaults';
import {
  computeNoticeDays,
  addUtcDays,
  buildExitChecklistFromConfig,
  checklistHasOwners,
  clearanceStatusOf,
  normalizeExitAutoActions,
  parseJsonbArray,
  parseJsonObject,
  parseExitAutoRunLog,
  parseExitChecklist,
  EXIT_AUTO_ACTIONS_KEY,
  EXIT_AUTO_ACTIONS_DEFAULT,
  RESIGNATION_SYNC_STATEMENTS,
  type ConfigChecklistStep,
  type ExitAutoActions,
} from '@/lib/notice-period';
import { loadActiveWorkflowTiers } from '@/lib/approvalScopes';
import { resolveTierApprovers, type WorkflowTier } from '@/lib/approverResolve';
/* BUG_310 — readable running request numbers per tenant (RES-001 …); NUMBERING ONLY */
import { nextRequestNumber } from '@/lib/request-numbering';

/**
 * BUG_310 — lazily give legacy resignation rows a readable RES-nnn: every row
 * with a NULL requestNo draws the next number, oldest first, so the running
 * numbers follow submission order. The column is additive (runtime DDL).
 */
async function backfillResignationRequestNos(db: { $executeRawUnsafe: (sql: string, ...p: unknown[]) => Promise<unknown>; $queryRawUnsafe: (sql: string, ...p: unknown[]) => Promise<unknown> }, tenantId: string): Promise<void> {
  try {
    await db.$executeRawUnsafe(`ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`);
    const missing = (await db.$queryRawUnsafe(`SELECT "id" FROM "Resignation" WHERE "requestNo" IS NULL ORDER BY "createdAt" ASC LIMIT 200`) as Array<{ id: string }>) || [];
    for (const row of missing) {
      const requestNo = await nextRequestNumber(db, tenantId || null, 'resignation');
      await db.$executeRawUnsafe(`UPDATE "Resignation" SET "requestNo"=$1 WHERE "id"=$2 AND "requestNo" IS NULL`, requestNo, String(row.id));
    }
  } catch { /* numbering stays unassigned — the UI falls back to the record id */ }
}

/** Structural DB shape expected by getEmpModuleRules (no `any` casts). */
type EmpRulesDb = Parameters<typeof getEmpModuleRules>[0];

/** Roles allowed to list resignation requests for the whole tenant. */
const LIST_PRIVILEGED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'manager'];
/** Roles allowed to file a resignation on behalf of another employee. */
const RESIGNATION_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

/** Resignation statuses the tracker and the pages render (BUG_540). */
const KNOWN_RESIGNATION_STATUSES = ['pending', 'pending_approval', 'approved', 'notice_period', 'rejected', 'cancelled', 'withdrawn', 'completed'];

/** Per-tenant exit automation policy (BUG_541 / BUG_544). */
async function loadExitAutoActions(db: Record<string, unknown>, request: Request): Promise<ExitAutoActions> {
  const stored = await loadEmployeeSetting<Partial<ExitAutoActions>>(db, request, EXIT_AUTO_ACTIONS_KEY, { ...EXIT_AUTO_ACTIONS_DEFAULT });
  return normalizeExitAutoActions(stored);
}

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

/**
 * GET /api/employees/resignation
 *
 * Returns resignation request records. Stored in the `Resignation` table
 * (auto-created via inline schema-sync on first call).
 *
 * Query params:
 *   ?employeeId=<id>     filter by employee (privileged roles only)
 *   ?status=<status>
 *   ?page=<n>
 *   ?limit=<n>
 *   ?scope=mine          only the caller's own requests (+ workflowTiers)
 *   ?preview=1&resignationDate=YYYY-MM-DD
 *                        BUG_486 — server-side notice computation preview:
 *                        returns { noticeDays, lastWorkingDay, buyoutAllowed,
 *                        earlyReleaseAllowed } for the caller (admins may
 *                        target another employee via &employeeId=).
 *
 * Unprivileged roles always get their own rows only (no tenant-wide leak).
 */
export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });

    const role = String(decoded.role ?? '');
    const tenantId = String((decoded as { tenantId?: string }).tenantId ?? '');
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot use this self-service module (403 NOT_ACTIVATED).
    const essGate = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], String(decoded.userId || ''), String(decoded.role || ''));
    if (!essGate.ok) return NextResponse.json(essGate.body, { status: essGate.status, headers: corsHeaders() });


    // ─── Employee Module rules — Probation & Notice config (BUG_486) ───
    // BUG_542 — the Onboarding & Separation steps are needed as well: they
    // build the clearance checklist (owners + due dates) for every separation.
    let pnSection: ProbationNoticeSection | null = null;
    let separationSteps: ConfigChecklistStep[] | null = null;
    // HRMS_BUG_281 — rejected-request display window (Employee Configuration →
    // Onboarding & Separation → "Rejected request visible for (hours)", default 48)
    let rejectedDisplayHours = 48;
    try {
      const rules = await getEmpModuleRules(db as unknown as EmpRulesDb, tenantId || null);
      pnSection = rules.probationNotice;
      separationSteps = rules.onboardingSeparation?.separation ?? null;
      const hours = Number(rules.onboardingSeparation?.rejectedRequestVisibleHours);
      if (Number.isFinite(hours) && hours >= 0) rejectedDisplayHours = Math.min(hours, 8760);
    } catch (rulesErr) {
      console.warn('[Resignation GET] employee-module rules load failed (non-fatal):', rulesErr);
    }
    const buyoutAllowed = pnSection ? pnSection.buyout !== false : true;
    const earlyReleaseAllowed = pnSection ? pnSection.earlyRelease !== false : true;
    // BUG_544 — notice-period start policy (per tenant, see Auto-actions card)
    const exitAuto = await loadExitAutoActions(db as unknown as Record<string, unknown>, request).catch(() => ({ ...EXIT_AUTO_ACTIONS_DEFAULT }));

    const { searchParams } = new URL(request.url);
    // BUG_540 — the Notice Period Tracker asks for tracker=1: only complete
    // resignation applications with a linked employee and a known status.
    const trackerOnly = searchParams.get('tracker') === '1';

    // ─── ?preview=1 — server-side notice computation for the caller ───
    if (searchParams.get('preview') === '1') {
      const resignationDate = searchParams.get('resignationDate') || '';
      const parsedDate = new Date(resignationDate);
      if (!resignationDate || isNaN(parsedDate.getTime())) {
        return NextResponse.json(
          { error: 'A valid resignationDate (YYYY-MM-DD) is required for preview.' },
          { status: 400, headers: corsHeaders() }
        );
      }
      let targetEmployeeId = searchParams.get('employeeId') || '';
      if (!RESIGNATION_ADMIN_ROLES.includes(role) || !targetEmployeeId) {
        const ownRows = await db.$queryRawUnsafe(
          `SELECT "id" FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
          decoded.userId,
        ) as Array<{ id: string }>;
        targetEmployeeId = ownRows?.[0]?.id || '';
      }
      if (!targetEmployeeId) {
        return NextResponse.json(
          { error: 'No employee record is linked to your account.' },
          { status: 404, headers: corsHeaders() }
        );
      }
      const emp = await db.employee.findUnique({
        where: { id: targetEmployeeId },
        select: { employeeType: true, employeeStatus: true, isManagement: true, noticePeriodDays: true, dateOfJoining: true },
      }).catch(() => null);
      // BUG_543 — same computation as POST (type + probation window + management)
      const noticeDays = computeNoticeDays({
        employmentType: emp?.employeeType,
        employeeStatus: emp?.employeeStatus,
        isManagement: emp?.isManagement,
        noticePeriodDays: emp?.noticePeriodDays,
        dateOfJoining: emp?.dateOfJoining,
        config: pnSection,
      });
      const lastWorkingDay = addUtcDays(parsedDate, noticeDays);
      return NextResponse.json(
        {
          preview: {
            noticeDays,
            lastWorkingDay: lastWorkingDay.toISOString(),
            buyoutAllowed,
            earlyReleaseAllowed,
          },
        },
        { headers: corsHeaders() }
      );
    }

    // ─── Inline schema-sync for Resignation table ───
    try {
      const syncStatements = [
        `CREATE TABLE IF NOT EXISTS "Resignation" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "employeeName" TEXT, "employeeCode" TEXT, "department" TEXT, "designation" TEXT, "resignationDate" TIMESTAMP(3), "lastWorkingDate" TIMESTAMP(3), "reasonCategory" TEXT, "detailedReason" TEXT, "noticePeriodDays" INTEGER, "isNoticePeriodWaived" BOOLEAN NOT NULL DEFAULT false, "waiverReason" TEXT, "handoverPlan" TEXT, "pendingTasks" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "submittedById" TEXT, "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "Resignation_pkey" PRIMARY KEY ("id"))`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "surveyAnswers" JSONB`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "personalEmail" TEXT`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "personalPhone" TEXT`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "attachmentName" TEXT`,
        /* BUG_310 — readable display number (RES-nnn); the cuid-style id stays the DB key */
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
        // BUG_486 / BUG_513 / BUG_541 / BUG_542 — additive columns (shared list)
        ...RESIGNATION_SYNC_STATEMENTS,
        `CREATE INDEX IF NOT EXISTS "Resignation_employeeId_idx" ON "Resignation"("employeeId")`,
        `CREATE INDEX IF NOT EXISTS "Resignation_status_idx" ON "Resignation"("status")`,
      ];
      for (const sql of syncStatements) {
        try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
      }
    } catch { /* non-fatal */ }

    // BUG_310 — legacy rows get their RES-nnn on first list/tracker read (oldest first)
    await backfillResignationRequestNos(db, tenantId);

    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const scopeMine = searchParams.get('scope') === 'mine';

    // ─── Scope enforcement (BUG_486 / requirement 5): non-privileged roles
    // always see only their own requests; ?scope=mine pins the caller. ───
    let employeeId = searchParams.get('employeeId');
    if (scopeMine || !LIST_PRIVILEGED_ROLES.includes(role)) {
      const ownRows = await db.$queryRawUnsafe(
        `SELECT "id" FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
        decoded.userId,
      ) as Array<{ id: string }>;
      const ownId = ownRows?.[0]?.id || '';
      if (!ownId) {
        const emptyBody: Record<string, unknown> = {
          resignations: [],
          pagination: { page, limit, total: 0, totalPages: 0 },
          config: { buyoutAllowed, earlyReleaseAllowed, withdrawalUntil: pnSection?.withdrawalUntil || 'HR approval', noticeStarts: exitAuto.noticeStarts },
          exitAutoActions: exitAuto,
        };
        if (scopeMine) emptyBody.workflowTiers = [];
        return NextResponse.json(emptyBody, { headers: corsHeaders() });
      }
      employeeId = ownId;
    }

    const status = searchParams.get('status');

    const conditions: string[] = [];
    const params: unknown[] = [];
    if (employeeId) {
      params.push(employeeId);
      conditions.push(`r."employeeId" = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conditions.push(`r."status" = $${params.length}`);
    }
    // BUG_540 — tracker rows must belong to a real employee and carry a
    // status the tracker renders; orphaned / malformed rows are excluded
    // here AND by the INNER JOIN below (no more 'Unknown' rows).
    if (trackerOnly) {
      conditions.push(`r."employeeId" IS NOT NULL AND r."employeeId" <> ''`);
      conditions.push(`r."status" IN (${KNOWN_RESIGNATION_STATUSES.map((s) => `'${s}'`).join(',')})`);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    let total = 0;
    try {
      const countRows = await db.$queryRawUnsafe(
        trackerOnly
          ? `SELECT COUNT(*)::int AS count FROM "Resignation" r JOIN "Employee" e ON e."id" = r."employeeId" ${whereClause}`
          : `SELECT COUNT(*)::int AS count FROM "Resignation" r ${whereClause}`,
        ...params,
      ) as Array<{ count: number }>;
      total = countRows?.[0]?.count || 0;
    } catch (err) {
      console.error('[Resignation GET] count failed:', err);
    }

    let rows: Array<Record<string, unknown>> = [];
    try {
      const offset = (page - 1) * limit;
      const queryParams = [...params, limit, offset];
      rows = await db.$queryRawUnsafe(
        `SELECT r.*,
           e."firstName" AS "empFirstName",
           e."lastName"  AS "empLastName",
           e."employeeId" AS "empCode",
           d."name" AS "deptName",
           des."title" AS "desgTitle"
         FROM "Resignation" r
         ${trackerOnly ? 'JOIN' : 'LEFT JOIN'} "Employee" e ON e."id" = r."employeeId"
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" des ON des."id" = e."designationId"
         ${whereClause}
         ORDER BY r."createdAt" DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        ...queryParams,
      ) as Array<Record<string, unknown>>;
    } catch (err) {
      console.error('[Resignation GET] query failed:', err);
      return NextResponse.json({
        resignations: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
      }, { headers: corsHeaders() });
    }

    interface RawRow {
      id: string;
      employeeId: string;
      employeeName: string | null;
      employeeCode: string | null;
      department: string | null;
      designation: string | null;
      empFirstName: string | null;
      empLastName: string | null;
      empCode: string | null;
      deptName: string | null;
      desgTitle: string | null;
      resignationDate: string | null;
      lastWorkingDate: string | null;
      reasonCategory: string | null;
      detailedReason: string | null;
      noticePeriodDays: number | null;
      isNoticePeriodWaived: boolean | null;
      waiverReason: string | null;
      handoverPlan: string | null;
      pendingTasks: string | null;
      status: string;
      rejectionReason: string | null;
      decisionDate: string | null;
      surveyAnswers: unknown;
      approvalHistory: unknown;
      exitChecklist: unknown;
      buyoutDays: number | null;
      earlyRelease: boolean | null;
      withdrawalReason: string | null;
      approvedAt: string | null;
      clearanceStatus: string | null;
      autoActions: unknown;
      autoRun: unknown;
      approvalTiers: unknown;
      personalEmail: string | null;
      personalPhone: string | null;
      attachmentName: string | null;
      requestNo: string | null;
      createdAt: string;
      updatedAt: string;
    }

    // ─── BUG_533 — Employee Configuration context for the notice projection ───
    // The Notice Period Tracker must show the notice days that come from the
    // tenant's Probation & Notice configuration (per employee type + probation
    // status), not whatever a legacy row happened to store. One batched lookup
    // keeps this O(1) queries regardless of page size.
    type NoticeEmp = {
      id: string;
      employeeType: string | null;
      employeeStatus: string | null;
      isManagement: boolean | null;
      noticePeriodDays: number | null;
      dateOfJoining: string | null;
    };
    const noticeEmployeeIds = Array.from(
      new Set((rows as unknown as RawRow[]).map((r) => String(r.employeeId || '')).filter(Boolean)),
    );
    const noticeEmployees: NoticeEmp[] = noticeEmployeeIds.length > 0
      ? await db.employee.findMany({
          where: { id: { in: noticeEmployeeIds } },
          select: {
            id: true,
            employeeType: true,
            employeeStatus: true,
            isManagement: true,
            noticePeriodDays: true,
            dateOfJoining: true,
          },
        }).catch(() => [])
      : [];
    const empById = new Map<string, NoticeEmp>(noticeEmployees.map((e) => [e.id, e]));

    const resignations = (rows as unknown as RawRow[]).map((r) => {
      // BUG_533 — resignation date fallback: legacy rows can store a NULL
      // resignationDate (the tracker then shows '—'). createdAt is the real
      // stored request date on the row, so it fills the gap.
      const resignationDateOut = r.resignationDate || r.createdAt || null;

      // BUG_533 — projected notice period from the Probation & Notice config
      // (same computation as POST: per-employee override > managersNotice >
      // noticeInProbation > noticeAfter), used by the tracker to display the
      // projected LWD for requests that are NOT approved yet.
      // BUG_543 — the probation window is also detected from the joining date
      // + configured probation months, not only from the stored status.
      const noticeEmp = empById.get(r.employeeId);
      const configNoticeDays = computeNoticeDays({
        employmentType: noticeEmp?.employeeType ?? null,
        employeeStatus: noticeEmp?.employeeStatus ?? null,
        isManagement: noticeEmp?.isManagement ?? null,
        noticePeriodDays: noticeEmp?.noticePeriodDays ?? null,
        dateOfJoining: noticeEmp?.dateOfJoining ?? null,
        config: pnSection,
      });
      const projectedLastWorkingDate = resignationDateOut
        ? addUtcDays(resignationDateOut, configNoticeDays).toISOString()
        : null;
      // The stored last working date is AUTHORITATIVE only once the
      // resignation is approved; pending rows must show the projection.
      const storedLwdValid = Boolean(
        r.lastWorkingDate && !isNaN(new Date(r.lastWorkingDate).getTime()),
      );

      // Notice Period Tracker — when the notice period was manually adjusted
      // (buyout applied or extension granted) the STORED noticePeriodDays is
      // authoritative over the Probation & Notice config projection.
      const approvalHistoryOut = parseJsonbArray(r.approvalHistory);
      const noticeAdjusted =
        Boolean(r.buyoutDays) || approvalHistoryOut.some((h) => h?.action === 'extend');

      // BUG_542 — effective clearance checklist: the live Employee
      // Configuration > Onboarding & Separation steps (owners + due dates)
      // wrapped over the stored steps. Legacy rows that still carry the five
      // owner-less defaults get the config projection here (done flags kept
      // through the legacy-name aliases); the stored JSONB is upgraded on the
      // first checklist PATCH.
      const storedChecklist = parseExitChecklist(r.exitChecklist);
      const lwdForSteps = r.status === 'approved' && storedLwdValid
        ? r.lastWorkingDate
        : (projectedLastWorkingDate || r.lastWorkingDate);
      let exitChecklistOut = storedChecklist;
      if (!checklistHasOwners(storedChecklist)) {
        const rebuilt = buildExitChecklistFromConfig(
          separationSteps,
          { resignationDate: resignationDateOut, lastWorkingDate: lwdForSteps, approvalDate: r.approvedAt },
          storedChecklist,
        );
        if (checklistHasOwners(rebuilt)) exitChecklistOut = rebuilt;
      }
      const clearanceStatus = clearanceStatusOf(exitChecklistOut);

      // BUG_540 — the employee's OWN current details (live Employee row)
      // win over the snapshot stored on the request at submission time.
      const liveName = `${r.empFirstName || ''} ${r.empLastName || ''}`.trim();

      // HRMS_BUG_281 — a rejected request stays a status card on top of "My
      // Resignation" only until decisionDate + configured hours; after that it
      // is history (the page moves it to the Past requests section).
      let rejectedVisibleUntil: string | null = null;
      let rejectedExpired = false;
      if (r.status === 'rejected') {
        const decidedAt = new Date(r.decisionDate || r.updatedAt || r.createdAt);
        if (!isNaN(decidedAt.getTime())) {
          rejectedVisibleUntil = new Date(decidedAt.getTime() + rejectedDisplayHours * 60 * 60 * 1000).toISOString();
          rejectedExpired = Date.now() >= Date.parse(rejectedVisibleUntil);
        }
      }

      return {
        id: r.id,
        employeeId: r.employeeId,
        employeeName: liveName || r.employeeName || 'Unknown',
        employeeCode: r.empCode || r.employeeCode || '—',
        department: r.deptName || r.department || '—',
        designation: r.desgTitle || r.designation || '—',
        resignationDate: resignationDateOut,
        lastWorkingDate: r.lastWorkingDate,
        // BUG_533 — projection fields consumed by the Notice Period Tracker
        configNoticeDays,
        noticeAdjusted,
        projectedLastWorkingDate: projectedLastWorkingDate,
        lwdAuthoritative: r.status === 'approved' && storedLwdValid,
        // BUG_544 — approval timestamp + start policy for the progress math
        approvedAt: r.approvedAt || null,
        reasonCategory: r.reasonCategory || '',
        detailedReason: r.detailedReason || '',
        noticePeriodDays: r.noticePeriodDays || 0,
        isNoticePeriodWaived: r.isNoticePeriodWaived || false,
        waiverReason: r.waiverReason || '',
        handoverPlan: r.handoverPlan || '',
        pendingTasks: r.pendingTasks || '',
        status: r.status,
        rejectionReason: r.rejectionReason || null,
        decisionDate: r.decisionDate || null,
        // HRMS_BUG_281 — display window for a rejected request (ESS page)
        rejectedVisibleUntil,
        rejectedExpired,
        surveyAnswers: (() => { try { return r.surveyAnswers ? JSON.parse(String(r.surveyAnswers)) : null; } catch { return parseJsonbArray(r.surveyAnswers) || null; } })(),
        approvalHistory: approvalHistoryOut,
        // BUG_542 — config-driven steps with owners + due dates
        exitChecklist: exitChecklistOut,
        clearanceStatus,
        buyoutDays: r.buyoutDays ?? null,
        earlyRelease: Boolean(r.earlyRelease),
        withdrawalReason: r.withdrawalReason || null,
        approvalTiers: parseJsonbArray(r.approvalTiers),
        // BUG_541 — per-exit override of the tenant auto-actions (+ run log)
        autoActionsOverride: parseJsonObject(r.autoActions),
        autoRun: parseExitAutoRunLog(r.autoRun),
        personalEmail: r.personalEmail || null,
        personalPhone: r.personalPhone || null,
        attachmentName: r.attachmentName || null,
        // BUG_310 — readable RES-nnn reference (the cuid id stays the DB key)
        requestNo: r.requestNo || null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    });

    // HRMS_BUG_282 — legacy history entries (written before actorName existed):
    // resolve the actor ids once so the ESS timeline can name WHO decided.
    try {
      const missing = new Set<string>();
      for (const r of resignations) {
        for (const h of r.approvalHistory as Array<Record<string, unknown>>) {
          const id = h?.actorId ? String(h.actorId) : '';
          if (id && !h.actorName) missing.add(id);
        }
      }
      if (missing.size) {
        const users = await db.user.findMany({ where: { id: { in: [...missing].slice(0, 200) } }, select: { id: true, name: true, email: true } });
        const names = new Map<string, string | null>();
        for (const u of users as Array<{ id: string; name: string | null; email: string | null }>) names.set(u.id, u.name || u.email);
        for (const r of resignations) {
          for (const h of r.approvalHistory as Array<Record<string, unknown>>) {
            const id = h?.actorId ? String(h.actorId) : '';
            if (id && !h.actorName && names.get(id)) h.actorName = names.get(id);
          }
        }
      }
    } catch { /* names stay unresolved — the timeline then shows date + remarks only */ }

    const body: Record<string, unknown> = {
      resignations,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      // BUG_544 — noticeStarts policy travels with the config
      config: {
        buyoutAllowed,
        earlyReleaseAllowed,
        withdrawalUntil: pnSection?.withdrawalUntil || 'HR approval',
        noticeStarts: exitAuto.noticeStarts,
        // HRMS_BUG_281 — rejected-request display window (hours)
        rejectedDisplayHours,
      },
      exitAutoActions: exitAuto,
    };

    // BUG_484 — the ESS status timeline needs the configured tier names.
    // BUG_513 — row snapshot first (the chain the request actually started
    // with), then the live config, then a minimal fallback.
    if (scopeMine) {
      let workflowTiers: string[] = [];
      const snapshot = resignations
        .map((r) => (Array.isArray(r.approvalTiers) && r.approvalTiers.length ? (r.approvalTiers as Array<{ approverName?: string; approverType?: string }>) : null))
        .find((t) => Array.isArray(t) && t.length > 0);
      if (snapshot) {
        workflowTiers = snapshot.map((t) => t?.approverName || t?.approverType || 'Approver');
      }
      if (!workflowTiers.length) {
        try {
          const cfg = await db.employeeWorkflowConfig.findFirst({
            where: { tenantId, workflowType: 'resignation', isActive: true },
          });
          if (cfg?.config) {
            const parsed = JSON.parse(cfg.config) as { tiers?: Array<{ approverName?: string; approverType: string }> };
            workflowTiers = (parsed.tiers || []).map((t) => t.approverName || t.approverType);
          }
        } catch { /* fall through to the minimal fallback */ }
      }
      if (!workflowTiers.length) workflowTiers = ['Approver'];
      body.workflowTiers = workflowTiers;
    }

    return NextResponse.json(body, { headers: corsHeaders() });
  } catch (error) {
    console.error('Get resignations error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: corsHeaders() }
    );
  }
}

/**
 * POST /api/employees/resignation
 *
 * Creates a resignation request. Status starts as 'pending'.
 * On submission:
 *   1. Insert row into Resignation table
 *   2. Send notification to HR/Admin + Reporting Manager
 *   3. Notify the employee (if submitted by HR on behalf of employee)
 *   4. Create audit log
 *
 * The employee's status is NOT changed to 'resigned' until the request
 * is approved by HR/Admin. When approved, the [id]/route.ts handler
 * will update Employee.status = 'resigned'.
 */
export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const token = getTokenFromHeaders(request);
    if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    const decoded = await verifyToken(token);
    if (!decoded) return NextResponse.json({ error: 'Invalid token' }, { status: 401, headers: corsHeaders() });
    // HRMS_BUG_563 — the caller's role decides self-service scope vs. HR filing
    // for another employee (same RESIGNATION_ADMIN_ROLES list the GET uses).
    const role = String(decoded.role ?? '');

    const body = await request.json();
    const lifecycle = await loadEmployeeSetting(db as Record<string, any>, request, 'employee_resignation_config', {
      enabled: true, defaultNoticePeriodDays: 60, approvalRoles: ['tenant_admin', 'ceo', 'admin'], notifyReportingManager: true,
    });
    if (!lifecycle.enabled) return NextResponse.json({ error: 'Resignation requests are disabled in Employee Settings' }, { status: 409, headers: corsHeaders() });
    // BUG_303 — ESS access gate: an employee whose profile is not activated
    // yet cannot apply for resignation (HR creating exits passes — admins have
    // no unactivated employee record).
    const essGatePost = await assertEssActivated(db as unknown as Parameters<typeof assertEssActivated>[0], String(decoded.userId || ''), String(decoded.role || ''));
    if (!essGatePost.ok) return NextResponse.json(essGatePost.body, { status: essGatePost.status, headers: corsHeaders() });
    // HRMS_BUG_563 — self-service scope: an employee (any non-privileged role)
    // files for THEIR OWN record by default — the body employeeId is replaced
    // with the caller's own id whenever it is absent or already equals it, so a
    // plain employee can never land a request on someone else. A non-privileged
    // role that names ANOTHER employee (e.g. a manager) keeps the previous
    // behaviour: the module "Create" matrix cell below decides.
    const isSelfServiceCaller = !RESIGNATION_ADMIN_ROLES.includes(role);
    let ownEmployeeId: string | null = null;
    try {
      const ownRows = await db.$queryRawUnsafe(
        `SELECT id FROM "Employee" WHERE "userId" = $1 LIMIT 1`,
        decoded.userId,
      ) as Array<{ id: string }>;
      ownEmployeeId = ownRows?.[0]?.id || null;
    } catch { /* ignore lookup errors */ }
    let { employeeId, lastWorkingDate } = body;
    const namesOwnRecord = Boolean(ownEmployeeId && employeeId && String(ownEmployeeId) === String(employeeId));
    if (isSelfServiceCaller && (!employeeId || namesOwnRecord)) {
      if (!ownEmployeeId) {
        return NextResponse.json(
          { error: 'No employee record is linked to your account. Please contact HR before submitting a resignation.' },
          { status: 403, headers: corsHeaders() }
        );
      }
      employeeId = ownEmployeeId;
    }
    const {
      employeeName,
      employeeCode,
      department,
      designation,
      resignationDate,
      reasonCategory,
      detailedReason,
      isNoticePeriodWaived,
      waiverReason,
      handoverPlan,
      pendingTasks,
    } = body;

    // If employeeId is missing, try to look it up from the JWT userId
    if (!employeeId) {
      employeeId = ownEmployeeId || '';
    }

    if (!employeeId) {
      return NextResponse.json(
        { error: 'Employee ID is required. Please ensure your user account is linked to an employee record.' },
        { status: 400, headers: corsHeaders() }
      );
    }

    // ─── HRMS_BUG_283 — Resignation Date cannot be in the past ───
    // The date drives the notice period (LWD = resignationDate + notice days),
    // so a past date would back-date the whole exit. Server-side rule (the
    // picker also sets min=today): when a date is supplied it must be valid and
    // >= today (UTC calendar date, the module's date convention). This ADDS a
    // validation — every existing rule below still applies.
    if (resignationDate !== undefined && resignationDate !== null && String(resignationDate).trim() !== '') {
      const rdText = String(resignationDate).trim();
      const rdParsed = new Date(rdText);
      const rdDay = /^\d{4}-\d{2}-\d{2}/.test(rdText) ? rdText.slice(0, 10) : (isNaN(rdParsed.getTime()) ? '' : rdParsed.toISOString().slice(0, 10));
      if (!rdDay) {
        return NextResponse.json(
          { error: 'A valid Resignation Date (YYYY-MM-DD) is required.' },
          { status: 400, headers: corsHeaders() }
        );
      }
      const todayUtc = new Date().toISOString().slice(0, 10);
      if (rdDay < todayUtc) {
        return NextResponse.json(
          { error: `Resignation Date cannot be in the past (${rdDay}). Pick today or a later date.` },
          { status: 400, headers: corsHeaders() }
        );
      }
    }

    // ─── BUG_513 — honest workflow gate (no auto-seed): the resignation
    // approval chain comes from Employees > Approval Config. When it is not
    // configured (or saved as Draft) the request cannot start. The configured
    // tiers are snapshotted onto the row below. employee_resignation_config
    // keeps governing notice period / rules — only the chain is workflow-driven.
    const wfTenantId = String((decoded as { tenantId?: string }).tenantId ?? '');
    const wfTiers = wfTenantId
      ? await loadActiveWorkflowTiers(db as unknown as Record<string, unknown>, wfTenantId, 'resignation').catch(() => null)
      : null;
    if (!wfTiers || !wfTiers.length) {
      return NextResponse.json(
        { error: 'Resignation workflow is not configured - set it up in Approval Workflow Settings' },
        { status: 409, headers: corsHeaders() }
      );
    }
    const tierList: WorkflowTier[] = wfTiers;

    // ─── Employee Module rules (Probation & Notice settings — DB-backed) ───
    // Access matrix: "Resignation / Exit" → Create; notice period defaults
    // come from the type-specific rows configured on Probation & Notice.
    // BUG_486: the notice days now honor the FULL config — managersNotice for
    // management-designated staff, noticeInProbation for employees in
    // probation, noticeAfter otherwise — instead of noticeAfter only.
    let resRules: Awaited<ReturnType<typeof getEmpModuleRules>> | null = null;
    try {
      const resTenantId = String((decoded as { tenantId?: string }).tenantId ?? '');
      if (resTenantId) {
        resRules = await getEmpModuleRules(db as unknown as EmpRulesDb, resTenantId);
        // BUG_484 / HRMS_BUG_563 — applying for one's OWN resignation is
        // self-service ("My Resignation"); it must not depend on the HR "Create
        // Resignation" matrix cell, which governs creating exits for other
        // employees. The own record was resolved above (ownEmployeeId) and is
        // forced onto the body for self-service callers naming no other
        // employee, so the comparison is independent of what the client sent.
        const isOwnRecord = Boolean(ownEmployeeId && employeeId && String(ownEmployeeId) === String(employeeId));
        const resDeny = isOwnRecord ? null : empDenyReason(resRules, String(decoded.role ?? ''), 'Resignation / Exit', 'Create');
        if (resDeny) return NextResponse.json({ error: resDeny }, { status: 403, headers: corsHeaders() });
      }
    } catch (resRulesErr) {
      console.warn('[Resignation POST] employee-module rules check failed (non-fatal):', resRulesErr);
    }

    // Employee context for the config-driven notice computation
    const resEmp = await db.employee.findUnique({
      where: { id: employeeId },
      select: {
        employeeType: true, employeeStatus: true, isManagement: true, noticePeriodDays: true, dateOfJoining: true,
        employeeId: true, firstName: true, lastName: true, status: true, lifecycleStatus: true,
        department: { select: { name: true } }, designation: { select: { title: true } },
      },
    }).catch(() => null);
    // HRMS_BUG_563 — the resignation must target an existing, not-yet-separated
    // employee record: an unknown id or an already terminated / resigned /
    // relieved employee (or an exited lifecycle) can never start a new request.
    if (!resEmp) {
      return NextResponse.json({ error: 'Employee not found.' }, { status: 404, headers: corsHeaders() });
    }
    const resEmpSeparated = ['terminated', 'resigned', 'inactive', 'relieved'].includes(String(resEmp.status || '').toLowerCase())
      || String(resEmp.lifecycleStatus || '').toLowerCase() === 'exited';
    if (resEmpSeparated) {
      return NextResponse.json(
        { error: 'This employee record is already separated — a resignation request cannot be started.' },
        { status: 409, headers: corsHeaders() }
      );
    }
    // BUG_540 — the client (self-service "My Resignation") does not send the
    // employee's name / code / department / designation; snapshot them from the
    // employee record so the row is never anonymous in the tracker.
    const snapName = employeeName || `${resEmp?.firstName || ''} ${resEmp?.lastName || ''}`.trim() || null;
    const snapCode = employeeCode || resEmp?.employeeId || null;
    const snapDept = department || resEmp?.department?.name || null;
    const snapDesig = designation || resEmp?.designation?.title || null;
    // Config is authoritative; an explicit per-employee override
    // (Employee.noticePeriodDays) wins only when actually set on the record.
    // A noticePeriodDays value sent from the client is ignored.
    // BUG_543 — the probation window is detected from the stored status OR the
    // joining date + configured probation months, so noticeInProbation applies
    // even when the status cell was never flipped to 'probation'.
    const computedNoticeDays = computeNoticeDays({
      employmentType: resEmp?.employeeType,
      employeeStatus: resEmp?.employeeStatus,
      isManagement: resEmp?.isManagement,
      noticePeriodDays: resEmp?.noticePeriodDays,
      dateOfJoining: resEmp?.dateOfJoining,
      config: resRules?.probationNotice ?? null,
    });
    const buyoutAllowed = resRules?.probationNotice ? resRules.probationNotice.buyout !== false : true;
    const earlyReleaseAllowed = resRules?.probationNotice ? resRules.probationNotice.earlyRelease !== false : true;

    // BUG_486: when no LWD was supplied, derive it from the computed notice
    // period (LWD = resignationDate + noticeDays) instead of storing null.
    if (!lastWorkingDate && resignationDate) {
      lastWorkingDate = addUtcDays(String(resignationDate), computedNoticeDays).toISOString();
    }
    // BUG_543 — the client LWD must match the policy: when a date was sent
    // that is earlier than resignation + notice days (without an approved
    // buyout / early release) the computed one is authoritative.
    if (lastWorkingDate && resignationDate) {
      const policyLwd = addUtcDays(String(resignationDate), computedNoticeDays).toISOString();
      if (new Date(lastWorkingDate).getTime() < new Date(policyLwd).getTime()) lastWorkingDate = policyLwd;
    }

    // ─── Task 65: Server-side Last Working Date validation ───
    // Last Working Date must NOT be earlier than Resignation Date
    if (lastWorkingDate && resignationDate) {
      const lwd = new Date(lastWorkingDate);
      const rd = new Date(resignationDate);
      if (lwd < rd) {
        return NextResponse.json(
          { error: `Last Working Date (${lastWorkingDate}) cannot be earlier than the Resignation Date (${resignationDate}).` },
          { status: 400, headers: corsHeaders() }
        );
      }
    }

    // ─── Task 65: Sanitize free-text fields to prevent script injection ───
    const { sanitizeMultiLineText } = await import('@/lib/sanitize');
    const cleanDetailedReason = sanitizeMultiLineText(detailedReason, 5000);
    const cleanWaiverReason = sanitizeMultiLineText(waiverReason, 2000);
    const cleanHandoverPlan = sanitizeMultiLineText(handoverPlan, 5000);
    const cleanPendingTasks = sanitizeMultiLineText(pendingTasks, 5000);

    // HRMS_BUG_593 — the resignation reason is mandatory and must come from the
    // Voluntary list of the exit-reason master: 'Unknown' and involuntary
    // grounds (e.g. 'Performance') are rejected server-side, legacy spellings
    // are mapped onto the master's exact name. Master read is tenant-scoped.
    let finalReasonCategory = String(reasonCategory || '').trim();
    try {
      const { validateExitReason, matchExitReason } = await import('@/lib/exit-reasons');
      const masterItems = await db.employeeMasterItem.findMany({ where: { type: 'exit_reason', status: 'active' }, select: { name: true, code: true, extra: true, status: true }, take: 200 }).catch(() => []) as Array<{ name: string; code: string | null; extra: string | null; status: string | null }>;
      const denyReason = validateExitReason('resignation', finalReasonCategory, masterItems);
      if (denyReason) return NextResponse.json({ error: denyReason }, { status: 400, headers: corsHeaders() });
      finalReasonCategory = matchExitReason(masterItems, finalReasonCategory) || finalReasonCategory;
    } catch (reasonErr) {
      console.warn('[Resignation POST] exit-reason validation skipped (non-fatal):', reasonErr);
      if (!finalReasonCategory || ['unknown', 'n/a', 'none'].includes(finalReasonCategory.toLowerCase())) {
        return NextResponse.json({ error: 'Please select a reason category.' }, { status: 400, headers: corsHeaders() });
      }
    }

    // ─── Inline schema-sync for Resignation table ───
    try {
      const syncStatements = [
        `CREATE TABLE IF NOT EXISTS "Resignation" ("id" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "employeeName" TEXT, "employeeCode" TEXT, "department" TEXT, "designation" TEXT, "resignationDate" TIMESTAMP(3), "lastWorkingDate" TIMESTAMP(3), "reasonCategory" TEXT, "detailedReason" TEXT, "noticePeriodDays" INTEGER, "isNoticePeriodWaived" BOOLEAN NOT NULL DEFAULT false, "waiverReason" TEXT, "handoverPlan" TEXT, "pendingTasks" TEXT, "status" TEXT NOT NULL DEFAULT 'pending', "submittedById" TEXT, "approvedById" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT NOW(), CONSTRAINT "Resignation_pkey" PRIMARY KEY ("id"))`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "decisionDate" TIMESTAMP(3)`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "approvalHistory" JSONB`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "notificationHistory" JSONB`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "surveyAnswers" JSONB`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "personalEmail" TEXT`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "personalPhone" TEXT`,
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "attachmentName" TEXT`,
        /* BUG_310 — readable display number (RES-nnn); the cuid-style id stays the DB key */
        `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
        // BUG_486 / BUG_513 / BUG_541 / BUG_542 — additive columns (shared list)
        ...RESIGNATION_SYNC_STATEMENTS,
        `CREATE INDEX IF NOT EXISTS "Resignation_employeeId_idx" ON "Resignation"("employeeId")`,
        `CREATE INDEX IF NOT EXISTS "Resignation_status_idx" ON "Resignation"("status")`,
      ];
      for (const sql of syncStatements) {
        try { await db.$executeRawUnsafe(sql); } catch { /* already exists */ }
      }
    } catch { /* non-fatal */ }

    const resignationId = `res-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    /* BUG_310 — readable running number for the new resignation (RES-nnn) */
    const resignationRequestNo = await nextRequestNumber(db, String((decoded as { tenantId?: string }).tenantId ?? '') || null, 'resignation');
    const submittedById = decoded.userId as string;
    // Function-scope bindings — the notification blocks below reference these
    // from sibling scopes (previously they were block-scoped inside the first
    // notification try-block, which threw at runtime and silently skipped the
    // multi-channel dispatch + the employee confirmation notification).
    const tenantId = String((decoded as { tenantId?: string }).tenantId ?? '');
    const empName = snapName || 'an employee';
    // BUG_542 — the clearance checklist is seeded from Employee Configuration >
    // Onboarding & Separation (enabled separation steps with owners and due
    // dates computed off the resignation date / projected LWD). The five
    // legacy defaults are the fallback when nothing is configured.
    const seededChecklist = buildExitChecklistFromConfig(
      resRules?.onboardingSeparation?.separation ?? null,
      { resignationDate: resignationDate || null, lastWorkingDate: lastWorkingDate || null },
      null,
    );

    // Insert the resignation record
    const activeRows = await db.$queryRawUnsafe(
      `SELECT "id" FROM "Resignation" WHERE "employeeId"=$1 AND "status" IN ('pending','pending_approval','notice_period') LIMIT 1`, employeeId,
    ) as any[];
    if (activeRows?.length) return NextResponse.json({ error: 'An active resignation request already exists for this employee.' }, { status: 409, headers: corsHeaders() });

    try {
      await db.$executeRawUnsafe(
        `INSERT INTO "Resignation"
           ("id", "requestNo", "employeeId", "employeeName", "employeeCode", "department", "designation",
            "resignationDate", "lastWorkingDate", "reasonCategory", "detailedReason",
            "noticePeriodDays", "isNoticePeriodWaived", "waiverReason",
            "handoverPlan", "pendingTasks", "status", "submittedById", "createdAt", "updatedAt",
            "surveyAnswers", "personalEmail", "personalPhone", "attachmentName", "exitChecklist", "approvalTiers", "clearanceStatus")
         VALUES
           ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'pending', $17, NOW(), NOW(), $18::jsonb, $19, $20, $21, $22::jsonb, $23::jsonb, 'pending')`,
        resignationId,
        resignationRequestNo,
        employeeId,
        snapName,
        snapCode,
        snapDept,
        snapDesig,
        resignationDate ? new Date(resignationDate) : null,
        lastWorkingDate ? new Date(lastWorkingDate) : null,
        finalReasonCategory || null,
        cleanDetailedReason || null,
        Number(computedNoticeDays) || lifecycle.defaultNoticePeriodDays,
        Boolean(isNoticePeriodWaived),
        cleanWaiverReason || null,
        cleanHandoverPlan || null,
        cleanPendingTasks || null,
        submittedById,
        body.surveyAnswers ? JSON.stringify(body.surveyAnswers) : null,
        body.personalEmail || null,
        body.personalPhone || null,
        body.attachmentName || null,
        // BUG_485 / BUG_542: seed the Clearance & Handover checklist from the
        // configured separation steps (owners + due dates)
        JSON.stringify(seededChecklist),
        // BUG_513: persist the configured approval chain so decisions and the
        // ESS timeline use the tiers this request actually started with
        JSON.stringify(tierList),
      );
    } catch (insertErr) {
      console.error('[Resignation POST] insert failed:', insertErr);
      return NextResponse.json(
        { error: 'Failed to create resignation record', details: String(insertErr) },
        { status: 500, headers: corsHeaders() }
      );
    }

    // Send notifications to HR/Admin users + Reporting Manager + Employee
    try {
      if (tenantId) {
        // 1. Notify the resolved tier-1 approvers (BUG_513 — the configured
        // workflow chain, not the hardcoded role list; the approvalRoles from
        // employee_resignation_config remain the fallback only when the tier
        // resolution is empty).
        let adminUsers: Array<{ id: string }> = [];
        try {
          const t1 = await resolveTierApprovers(db as unknown as Record<string, unknown>, tierList[0], employeeId);
          if (t1.userIds.length) {
            adminUsers = await db.user.findMany({
              where: { id: { in: t1.userIds }, status: 'active' },
              select: { id: true },
            }).catch(() => []);
          }
        } catch { /* fall through to the role fallback */ }
        if (!adminUsers.length) {
          adminUsers = await db.user.findMany({
            where: {
              tenantId,
              role: { in: lifecycle.approvalRoles },
              status: 'active',
            },
            select: { id: true },
          }).catch(() => []);
        }

        for (const admin of adminUsers) {
          await createNotification({
            tenantId,
            userId: admin.id,
            title: `New Resignation Request ${resignationRequestNo} Submitted`,
            message: `Resignation request ${resignationRequestNo} has been submitted by ${empName}. Last working date: ${lastWorkingDate || 'TBD'}. Please review and process.`,
            type: 'warning',
            category: 'employee_lifecycle',
            link: '/employees/resignation',
          }).catch(() => {});
        }

        // 2. Notify the employee's reporting manager (if linked)
        // HRMS_BUG_563 — the manager link is Employee.reportingManagerId → the
        // MANAGER's Employee row → its userId. The old join matched a User id
        // against the Employee id, so the manager was never notified.
        if (lifecycle.notifyReportingManager) try {
          const mgrRows = await db.$queryRawUnsafe(
            `SELECT e."reportingManagerId", mgr."userId" AS "managerUserId"
             FROM "Employee" e
             LEFT JOIN "Employee" mgr ON mgr."id" = e."reportingManagerId"
             WHERE e."id" = $1 AND e."reportingManagerId" IS NOT NULL
             LIMIT 1`,
            employeeId,
          ) as Array<{ reportingManagerId: string | null; managerUserId: string | null }>;
          if (mgrRows?.[0]?.managerUserId) {
            await createNotification({
              tenantId,
              userId: mgrRows[0].managerUserId,
              title: `Resignation ${resignationRequestNo} submitted by direct report`,
              message: `${empName} has submitted a resignation request (${resignationRequestNo}). Please review and provide feedback to HR.`,
              type: 'warning',
              category: 'employee_lifecycle',
              link: '/employees/resignation',
            }).catch(() => {});
          }
        } catch { /* non-critical */ }
      }

      // ─── Notification Center (Task 36): multi-channel resignation alerts ───
      try {
        const { dispatchNotification, resolveRoleRecipients } = await import('@/lib/notification-center');
        const recipients: Array<{ userId: string }> = [];
        try {
          // HRMS_BUG_563 — manager Employee row → userId (see the join note above)
          const mgrRows2 = await db.$queryRawUnsafe(
            `SELECT mgr."userId" AS "managerUserId" FROM "Employee" e LEFT JOIN "Employee" mgr ON mgr."id" = e."reportingManagerId" WHERE e."id" = $1 AND e."reportingManagerId" IS NOT NULL AND mgr."userId" IS NOT NULL LIMIT 1`,
            employeeId,
          ) as Array<{ managerUserId: string | null }>;
          if (mgrRows2?.[0]?.managerUserId) recipients.push({ userId: mgrRows2[0].managerUserId });
        } catch { /* best-effort */ }
        const hrIds = await resolveRoleRecipients(db, ['hr_admin', 'admin', 'company_hr_admin', 'tenant_admin', 'ceo'], 10);
        for (const id of hrIds) if (!recipients.some((r) => r.userId === id)) recipients.push({ userId: id });
        if (recipients.length) {
          await dispatchNotification({
            tenantId,
            module: 'exit',
            eventKey: 'exit.resignation.submitted',
            recipients,
            vars: {
              Employee_Name: empName,
              Resignation_Date: resignationDate ? new Date(resignationDate).toLocaleDateString('en-IN') : new Date().toLocaleDateString('en-IN'),
              Proposed_LWD: lastWorkingDate ? new Date(lastWorkingDate).toLocaleDateString('en-IN') : 'TBD',
              Reason: finalReasonCategory || '—',
              Request_No: resignationRequestNo,
            },
            entity: { type: 'resignation', id: resignationId, link: '/employees/resignation' },
            origin: request.headers.get('origin') || undefined,
          });
        }
      } catch { /* non-critical */ }
    } catch (e) {
      console.error('[Resignation POST] notification failed:', e);
    }

    // Audit log
    // HRMS_BUG_280 — structured row (status: — → Pending, linked request id) so
    // the Edit Log shows the field change and the RES-nnn reference instead of
    // "Not provided → Not provided"; the human summary stays in details.
    try {
      await db.auditLog.create({
        data: {
          userId: submittedById,
          action: 'CREATE_RESIGNATION_REQUEST',
          module: 'employees',
          details: `Created resignation request for employee ${snapName || employeeId}. Last working date: ${lastWorkingDate || 'TBD'}`,
          targetEmployeeId: employeeId,
          section: 'Resignation',
          fieldName: 'status',
          oldValue: null,
          newValue: 'pending',
          requestId: resignationId,
          approvalStatus: 'pending',
        },
      });
    } catch { /* non-critical */ }

    // BUG_086 FIX: Send confirmation notification to the employee who submitted
    // the resignation, so they know the request was received and is pending.
    try {
      if (tenantId && submittedById) {
        await createNotification({
          tenantId,
          userId: submittedById,
          title: 'Resignation Request Submitted',
          message: `Your resignation request ${resignationRequestNo} has been submitted successfully. Status: Pending. Last working date: ${lastWorkingDate || 'TBD'}. HR/Admin and your reporting manager have been notified. You will receive an update when a decision is made.`,
          type: 'info',
          category: 'employee_lifecycle',
          link: '/employees/resignation',
        }).catch(() => {});
      }
    } catch { /* non-critical */ }

    return NextResponse.json(
      {
        success: true,
        message: 'Resignation submitted successfully. HR/Admin and your reporting manager have been notified.',
        resignation: {
          id: resignationId,
          // BUG_310 / HRMS_BUG_565 — readable RES-nnn for the client confirmation
          requestNo: resignationRequestNo,
          employeeId,
          employeeName: snapName || '',
          employeeCode: snapCode || '',
          resignationDate,
          lastWorkingDate: lastWorkingDate || null,
          // BUG_486 — server-computed notice period + policy flags in the response
          noticeDays: Number(computedNoticeDays) || lifecycle.defaultNoticePeriodDays,
          buyoutAllowed,
          earlyReleaseAllowed,
          reasonCategory: finalReasonCategory,
          detailedReason,
          status: 'pending',
          createdAt: new Date().toISOString(),
        },
      },
      { status: 201, headers: corsHeaders() }
    );
  } catch (error) {
    console.error('Create resignation error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : 'Unknown' },
      { status: 500, headers: corsHeaders() }
    );
  }
}
