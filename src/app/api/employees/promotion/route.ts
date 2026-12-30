/**
 * Promotion API (/api/employees/promotion)
 *
 * The standalone Promotion module — propose a promotion for an employee,
 * route it through approve/reject and (on approval) apply the side effects
 * to the employee record, mirroring what the "Promotion with transfer"
 * flow does inside the Transfer API.
 *
 * GET              — stats + pipeline (list mode)
 * GET ?employeeId= — one employee's current record (Current → Proposed block)
 *                    + that employee's promotion history
 * POST             — create a Promotion row (status 'pending' or 'draft')
 * PATCH ?id=       — approve | reject (approve applies the record changes)
 *
 * Storage notes:
 *  - The Promotion prisma model keeps fromDesignation/toDesignation/
 *    fromDepartment/toDepartment/effectiveDate/salaryChange(₹)/reason/status/
 *    approvedBy/approvedAt. Everything richer (promotion type, level, branch,
 *    manager, hike %, probation, arrears, justification, responsibilities)
 *    lives in a lazily-added "details" JSONB column — same inline-DDL pattern
 *    the Transfer and Resignation routes use.
 *  - salaryChange stores the ABSOLUTE ₹ increment (revised − current), keeping
 *    the growth-path API convention (delta >= 1000 → CTC ₹).
 *  - On approve: designation / department / branch / manager / salary are
 *    written back to the Employee row (resolved by name within the tenant).
 */

import { NextResponse } from 'next/server';
import { getDb } from '@/lib/tenant-db';
import { getAuthInfo } from '@/lib/companyScope';
import { writeAuditLog } from '@/lib/employee-lifecycle';
// BUG_310 — readable running request numbers (PRM-001) on every promotion row.
import { nextRequestNumber } from '@/lib/request-numbering';
// HRMS_BUG_572/588 — designation level ↔ grade mapping + server-side move rule.
import { designationGradeName } from '@/lib/transfer-move-rules';
import { validateDesignationMove } from '@/lib/move-validation';
import { APPROVER_TYPE_LABELS } from '@/lib/approverResolve';
// HRMS_BUG_575/589 — shared side effects (employee record, CTC, growth history) +
// the engine-decision sync; details parsing lives with them so every writer agrees.
import {
  approvePromotion,
  markPromotionRejected,
  loadPromotionRow,
  syncPromotionFromEngine,
  type PromotionDetails as Details,
  parsePromotionDetails as parseDetails,
  parsePromotionComponents as parseComponents,
} from '@/lib/promotion-effects';
// BUG_318 — CTC persistence through the shared compensation service
// (upsertCompensation itself is called from promotion-effects.ts).
import {
  defaultComponentsFromCtc,
  normalizeComponents,
  type CompensationComponent,
} from '@/lib/employee-compensation';
// BUG_320 — the Promotion request runs through the configured approval chain.
import {
  startApprovalRequest, decideApprovalStep, getRequestByRef, getActiveWorkflow,
  type ApprovalRequestInfo,
} from '@/lib/approvalEngine';
// BUG_319 — letter generation + email (same pipeline as the transfer letter).
import { sendEmail } from '@/lib/email';
import { buildBrandedEmailForTenant } from '@/lib/tenant-branding';
import { ensureLetterSchema } from '@/lib/hr-letters';
import { renderTemplate, wrapWithLetterhead, type LetterheadLike } from '@/lib/hr-letters-catalog';
import { createNotification } from '@/lib/notifications';
// feat(promotion rating) — 1–5 performance rating shared with the appraisals:
// the current rating is read from PerformanceReview, the proposed one travels
// with the promotion (details JSON → approval chain → letter → My Approvals).
import { parseRating, ratingLabel, ratingStars, ratingStarsAscii, latestRatingFromReviews, readRatingsInput, normalizeRatings, ratingsForStorage, ratingParameterLines, ratingOverallLine, type RatingsResult } from '@/lib/promotion-rating';

const READ_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin', 'manager'];
const WRITE_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const corsHeaders = () => ({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
});

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders() });
}

function iso(v: unknown): string | null {
  if (!v) return null;
  const d = new Date(String(v));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/* ─── feat(promotion rating) — rating fields of a write payload ───
   `rating` must be a whole number 1–5 (the page sends the clicked star);
   `ratingLabel` is normalised to the canonical label of that point and
   `ratingRemarks` is optional free text. Both are persisted in the details
   JSON next to the justification, exactly like the other promotion extras. */
type RatingInput = { rating: number | null; label: string; remarks: string; error: string | null; ratings?: RatingsResult };
function readRatingInput(body: Record<string, unknown>, required: boolean): RatingInput {
  // HRMS_BUG_299 — multi-parameter ratings (Behaviour, Attitude, …): the overall
  // rating is the average unless HR overrides it (`ratings.overall`); when the
  // payload carries `ratings` the whole-point result becomes the promotion's
  // `rating`, so every existing reader keeps working. Without `ratings` the
  // single-rating contract below is unchanged.
  if (body.ratings !== undefined && body.ratings !== null) {
    const read = readRatingsInput(body.ratings, required);
    if (read.error) return { rating: null, label: '', remarks: str(body.ratingRemarks).trim().slice(0, 2000), error: read.error, ratings: read.result };
    return {
      rating: read.result.overall,
      label: read.result.overall !== null ? ratingLabel(read.result.overall) : '',
      remarks: str(body.ratingRemarks).trim().slice(0, 2000),
      error: null,
      ratings: read.result,
    };
  }
  const raw = body.rating;
  const provided = raw !== undefined && raw !== null && String(raw).trim() !== '';
  const rating = parseRating(raw);
  if (provided && rating === null) {
    return { rating: null, label: '', remarks: '', error: 'Performance rating must be a whole number from 1 to 5' };
  }
  if (required && rating === null) {
    return { rating: null, label: '', remarks: '', error: 'A performance rating (1–5) is required before the promotion is submitted' };
  }
  return {
    rating,
    label: rating !== null ? ratingLabel(rating) : '',
    remarks: str(body.ratingRemarks).trim().slice(0, 2000),
    error: null,
  };
}

/** Merge the rating fields into a row's details JSON (keeps every other key)
 *  and persist it on the Promotion row. Returns the merged details. */
async function persistPromotionRating(
  db: { $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown> },
  promo: Record<string, unknown>,
  input: RatingInput,
): Promise<Details> {
  const details = parseDetails(promo.details);
  if (input.rating !== null) {
    details.rating = input.rating;
    details.ratingLabel = input.label;
  }
  details.ratingRemarks = input.remarks || undefined;
  // HRMS_BUG_299 — parameter ratings persisted next to the overall rating.
  if (input.ratings) {
    // shape: { parameters: [{ name, score }], average, overall, overridden? }
    details.ratings = ratingsForStorage(input.ratings);
  }
  const json = JSON.stringify(details);
  await db.$executeRawUnsafe(
    `UPDATE "Promotion" SET "details" = $1::jsonb, "updatedAt" = NOW() WHERE "id" = $2`,
    json, str(promo.id),
  );
  promo.details = json;
  return details;
}

/** The latest appraisal rating of an employee (PerformanceReview — the
 *  Performance appraisals and the Probation reviews share the 1–5 scale).
 *  Completed reviews win over drafts; null when nothing is recorded or the
 *  table does not exist on a legacy tenant. */
async function loadLatestRating(db: { $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown> }, employeeId: string): Promise<ReturnType<typeof latestRatingFromReviews>> {
  try {
    const rows = await db.$queryRawUnsafe(
      `SELECT "reviewCycle", "reviewPeriod", "rating", "overallRating", "status", "reviewDate", "comments", "createdAt"
         FROM "PerformanceReview"
        WHERE "employeeId" = $1
        ORDER BY CASE WHEN "status" IN ('completed','reviewed','approved','acknowledged') THEN 0 ELSE 1 END,
                 COALESCE("reviewDate", "createdAt") DESC
        LIMIT 10`,
      employeeId,
    ) as Array<Record<string, unknown>>;
    return latestRatingFromReviews(rows || [], (v) => iso(v)?.slice(0, 10) || null);
  } catch {
    return null;
  }
}

/**
 * BUG_310/318/319 — runtime columns on the Promotion row (additive DDL, same
 * pattern as the Transfer route):
 *   requestNo           — readable PRM-001 running number
 *   currentCtc          — CTC at proposal time (NUMERIC)
 *   proposedCtc         — revised CTC (NUMERIC)
 *   proposedComponents  — the salary-structure table (JSONB) for the letter
 *   letterStatus        — none | generated | sent | delivered | failed
 *   letterSentAt        — when the letter was emailed to the employee
 *   letterDeliveredAt   — HRMS_BUG_574 — when the employee opened the letter
 *   letterId            — Letter row produced on send (documents copy)
 *   letterError         — last delivery error (retry UI)
 */
const PROMOTION_DDL = [
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "details" JSONB`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "requestNo" TEXT`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "currentCtc" NUMERIC`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "proposedCtc" NUMERIC`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "proposedComponents" JSONB`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "letterStatus" TEXT`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "letterSentAt" TIMESTAMP(3)`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "letterId" TEXT`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "letterError" TEXT`,
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "letterDeliveredAt" TIMESTAMP(3)`,
  // QA cycle D — promotion-effects.ts and the level-up branch of PATCH mirror the
  // engine's progress here (same column the Transfer route carries). Without the
  // DDL every such UPDATE failed with "column does not exist" and was swallowed,
  // so the row never reflected the current approval level of a multi-tier chain.
  `ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "currentApprovalLevel" INTEGER NOT NULL DEFAULT 0`,
];

async function ensurePromotionSchema(db: { $executeRawUnsafe: (sql: string) => Promise<unknown> }): Promise<void> {
  for (const sql of PROMOTION_DDL) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
}

const EMP_SELECT = `
  e."id", e."employeeId" AS "code", e."firstName", e."lastName",
  e."dateOfJoining", e."salary", e."salaryCurrency", e."status", e."employeeStatus",
  e."grade", e."createdAt", e."departmentId", e."designationId",
  d."name" AS "department", des."title" AS "designation", des."level" AS "designationLevel",
  b."name" AS "branch",
  m."firstName" AS "mgrFirst", m."lastName" AS "mgrLast"`;

const EMP_JOINS = `
  LEFT JOIN "Department" d ON d."id" = e."departmentId"
  LEFT JOIN "Designation" des ON des."id" = e."designationId"
  LEFT JOIN "Branch" b ON b."id" = e."branchId"
  LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"`;

/** Grade label for a designation level Int — the Designations master ladder
 *  (1 = Junior, 2 = Mid, 3 = Senior, 4+ = Manager → E1/E2/E3/M1), the same
 *  mapping Company → Grades uses (HRMS_BUG_572/588; the old helper read
 *  'level 1 = top', the opposite of the master). */
function levelLabel(level: unknown): string {
  return designationGradeName(Number.isFinite(Number(level)) ? Number(level) : null);
}

async function actorName(db: Awaited<ReturnType<typeof getDb>>, userId: string): Promise<string> {
  try {
    const u = await db.user.findUnique({ where: { id: userId }, select: { name: true } });
    return u?.name || 'Management';
  } catch {
    return 'Management';
  }
}

export async function GET(request: Request) {
  const db = await getDb(request);
  try {
    const auth = await getAuthInfo(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    // HR roles read everything; the employee-facing letter view (?letterOf=)
    // below is the one mode open to every signed-in user for their OWN row.
    const canReadAll = READ_ROLES.includes(auth.role);

    // Runtime columns (details / requestNo / CTC / letter state) — lazily added.
    try {
      await ensurePromotionSchema(db);
    } catch { /* exists */ }

    const { searchParams } = new URL(request.url);
    const employeeId = (searchParams.get('employeeId') || '').trim();

    /* ─── HRMS_BUG_574 — ?letterOf=<promotionId>: the employee-facing letter ───
       Opened from the 'Promotion letter' notification / email link. Any signed-in
       user may read it, but only for their OWN promotion row (HR roles read all).
       When the employee opens a sent letter the row moves to 'delivered' with a
       date (letterStatus / letterDeliveredAt). */
    const letterOf = (searchParams.get('letterOf') || '').trim();
    if (letterOf) {
      if (!canReadAll) {
        const own = await db.$queryRawUnsafe(
          `SELECT 1 FROM "Promotion" p JOIN "Employee" e ON e."id" = p."employeeId"
            WHERE p."id" = $1 AND e."userId" = $2 LIMIT 1`,
          letterOf, String(auth.userId || ''),
        ).catch(() => []) as unknown[];
        if (!own?.length) return NextResponse.json({ error: 'Promotion letter not found' }, { status: 404, headers: corsHeaders() });
      }
      const rows = await db.$queryRawUnsafe(
        `SELECT "id", "employeeId", "letterId", "letterStatus", "letterSentAt", "letterDeliveredAt", "toDesignation", "fromDesignation"
           FROM "Promotion" WHERE "id" = $1 LIMIT 1`, letterOf,
      ) as Array<Record<string, unknown>>;
      const p = rows?.[0];
      if (!p?.letterId) return NextResponse.json({ error: 'No promotion letter has been issued for this request yet' }, { status: 404, headers: corsHeaders() });
      const lRows = await db.$queryRawUnsafe(
        `SELECT "id", "title", "content", "status" FROM "Letter" WHERE "id" = $1 LIMIT 1`, String(p.letterId),
      ) as Array<Record<string, unknown>>;
      const l = lRows?.[0];
      if (!l) return NextResponse.json({ error: 'Letter not found' }, { status: 404, headers: corsHeaders() });

      let status = str(p.letterStatus) || 'generated';
      let deliveredAt = p.letterDeliveredAt ? iso(p.letterDeliveredAt) : null;
      if (!canReadAll && status === 'sent') {
        const now = new Date();
        await db.$executeRawUnsafe(
          `UPDATE "Promotion" SET "letterStatus" = 'delivered', "letterDeliveredAt" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
          now, letterOf,
        ).catch(() => undefined);
        status = 'delivered';
        deliveredAt = now.toISOString();
      }
      return NextResponse.json({
        letter: {
          id: str(l.id), promotionId: letterOf, title: str(l.title), content: str(l.content),
          letterStatus: status, sentAt: iso(p.letterSentAt), deliveredAt,
          fromDesignation: str(p.fromDesignation), toDesignation: str(p.toDesignation),
        },
      }, { headers: corsHeaders() });
    }

    if (!canReadAll) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403, headers: corsHeaders() });
    }

    // ─── Detail mode — employee current record + history ───
    if (employeeId) {
      const empRows = await db.$queryRawUnsafe(
        `SELECT ${EMP_SELECT} FROM "Employee" e ${EMP_JOINS} WHERE e."id" = $1 LIMIT 1`,
        employeeId,
      ) as Array<Record<string, unknown>>;
      const emp = empRows?.[0];
      if (!emp) {
        return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });
      }

      type PromoRow = {
        id: string;
        fromDesignation: string;
        toDesignation: string;
        fromDepartment: string | null;
        toDepartment: string | null;
        effectiveDate: Date | null;
        salaryChange: number | null;
        reason: string | null;
        status: string;
        approvedBy: string | null;
        approvedAt: Date | null;
        details?: unknown;
        requestNo?: string | null;
        proposedCtc?: unknown;
        currentCtc?: unknown;
        letterStatus?: string | null;
        letterSentAt?: Date | null;
        letterDeliveredAt?: Date | null;
      };
      let history: PromoRow[] = [];
      try {
        // BUG_310 — raw SQL so the runtime columns (requestNo, proposedCtc,
        // letter state) reach the history modal even though they are not part
        // of the Prisma Promotion model.
        history = (await db.$queryRawUnsafe(
          `SELECT p."id", p."fromDesignation", p."toDesignation", p."fromDepartment", p."toDepartment",
                  p."effectiveDate", p."salaryChange", p."reason", p."status", p."approvedBy", p."approvedAt",
                  p."details", p."requestNo", p."proposedCtc", p."currentCtc", p."letterStatus", p."letterSentAt", p."letterDeliveredAt"
           FROM "Promotion" p WHERE p."employeeId" = $1
           ORDER BY p."effectiveDate" DESC NULLS LAST LIMIT 25`,
          employeeId,
        ).catch(() => [])) as unknown as PromoRow[];
      } catch { /* Promotion table unavailable in this tenant DB */ }

      const currentSalary = num(emp.salary) || 0;
      const managerName = [str(emp.mgrFirst), str(emp.mgrLast)].filter(Boolean).join(' ') || null;

      // BUG_318 — the REAL current CTC from the compensation service (active
      // EmployeeCompensation row); the legacy salary column is the fallback.
      let compCtc: number | null = null;
      let compCurrency = str(emp.salaryCurrency) || 'INR';
      try {
        const compRows = await db.$queryRawUnsafe(
          `SELECT "ctc", "currency" FROM "EmployeeCompensation"
            WHERE "employeeId" = $1 AND "effectiveTo" IS NULL
            ORDER BY "effectiveFrom" DESC LIMIT 1`, employeeId,
        ) as Array<{ ctc: unknown; currency: string | null }>;
        const c = Number(compRows?.[0]?.ctc);
        if (Number.isFinite(c) && c > 0) { compCtc = c; compCurrency = compRows?.[0]?.currency || compCurrency; }
      } catch { /* table may not exist yet — legacy salary stays the fallback */ }

      // feat(promotion rating) — the latest appraisal rating (PerformanceReview)
      // pre-fills the proposed rating on the page; null = 'Not recorded'.
      const latestRating = await loadLatestRating(db, employeeId);

      return NextResponse.json({
        employee: {
          id: str(emp.id),
          code: str(emp.code),
          name: [str(emp.firstName), str(emp.lastName)].filter(Boolean).join(' '),
          designation: str(emp.designation) || null,
          level: emp.grade ? str(emp.grade) : levelLabel(emp.designationLevel),
          // BUG_317 — the numeric grade level from the Designation master so
          // the page can list HIGHER designations only.
          designationLevel: Number.isFinite(Number(emp.designationLevel)) ? Number(emp.designationLevel) : null,
          department: str(emp.department) || null,
          // HRMS_BUG_588 — master department id: the next rung is preferred from here.
          departmentId: emp.departmentId ? str(emp.departmentId) : null,
          branch: str(emp.branch) || null,
          managerName,
          salary: compCtc ?? currentSalary, // BUG_318 — real CTC, never ₹0
          ctcProvided: (compCtc ?? currentSalary) > 0,
          salaryCurrency: compCurrency,
          dateOfJoining: iso(emp.dateOfJoining) || iso(emp.createdAt),
          status: str(emp.employeeStatus) || str(emp.status) || 'active',
        },
        latestRating, // feat(promotion rating) — current rating from the latest appraisal
        history: history.map((p) => {
          const det = parseDetails(p.details);
          return {
            id: p.id,
            requestNo: p.requestNo || null, // BUG_310
            fromDesignation: p.fromDesignation,
            toDesignation: p.toDesignation,
            fromDepartment: p.fromDepartment || '',
            toDepartment: p.toDepartment || '',
            effectiveDate: iso(p.effectiveDate),
            salaryChange: num(p.salaryChange),
            reason: p.reason || '',
            status: p.status,
            approvedBy: p.approvedBy || '',
            approvedAt: iso(p.approvedAt),
            promotionType: det.promotionType || null,
            hikePercent: det.hikePercent ?? null,
            proposedCtc: p.proposedCtc != null ? Number(p.proposedCtc) : (det.revisedCtc ?? null), // BUG_318
            currentCtc: p.currentCtc != null ? Number(p.currentCtc) : (det.currentCtc ?? null),
            proposedComponents: det.proposedComponents || null,
            rating: parseRating(det.rating), // feat(promotion rating)
            ratingLabel: ratingLabel(det.rating) || (det.ratingLabel ?? null),
            ratingRemarks: det.ratingRemarks || null,
            letterStatus: p.letterStatus || null, // BUG_319
            letterSentAt: iso(p.letterSentAt),
            letterDeliveredAt: iso(p.letterDeliveredAt), // HRMS_BUG_574
          };
        }),
      }, { headers: corsHeaders() });
    }

    // ─── List mode — stats + pipeline ───
    const yearStart = new Date(new Date().getFullYear(), 0, 1);
    type PromoLike = {
      id: string;
      fromDesignation: string;
      toDesignation: string;
      salaryChange: number | null;
      status: string;
      effectiveDate: Date | null;
      approvedAt: Date | null;
      details?: unknown;
    };
    let approved: PromoLike[] = [];
    let pending = 0;
    let pipeline: Array<Record<string, unknown>> = [];
    try {
      approved = await db.promotion.findMany({ where: { status: 'approved' }, orderBy: { approvedAt: 'desc' }, take: 200 }).catch(() => [] as PromoLike[]);
      pending = await db.promotion.count({ where: { status: 'pending' } }).catch(() => 0);
      const rawPipeline = await db.$queryRawUnsafe(
        `SELECT p."id", p."fromDesignation", p."toDesignation", p."salaryChange", p."status", p."effectiveDate", p."details",
                p."requestNo", p."proposedCtc", p."currentCtc", p."letterStatus", p."letterSentAt", p."letterDeliveredAt",
                e."firstName", e."lastName", e."employeeId" AS "code"
         FROM "Promotion" p
         LEFT JOIN "Employee" e ON e."id" = p."employeeId"
         ORDER BY p."createdAt" DESC
         LIMIT 8`,
      ) as Array<Record<string, unknown>>;
      pipeline = rawPipeline;
    } catch { /* Promotion table unavailable in this tenant DB */ }

    // BUG_310 — lazy backfill of readable PRM-xxx numbers for legacy rows.
    try {
      const missing = pipeline.filter((p) => !p.requestNo).slice(0, 8);
      for (const p of missing) {
        const no = await nextRequestNumber(db, auth.tenantId, 'promotion');
        await db.$executeRawUnsafe(
          `UPDATE "Promotion" SET "requestNo" = $1, "updatedAt" = NOW() WHERE "id" = $2 AND "requestNo" IS NULL`,
          no, str(p.id),
        ).catch(() => undefined);
        p.requestNo = p.requestNo || no;
      }
    } catch { /* numbering is cosmetic — never block the list */ }

    // BUG_316 — active employees only for the Select Employee picker
    // (NOT EXISTS against pending/approved Termination + Resignation rows).
    let eligibleEmployees: Array<Record<string, unknown>> = [];
    try {
      const eligRows = await db.$queryRawUnsafe(
        `SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."dateOfJoining", e."salary", e."employeeStatus",
                d."name" AS "department", des."title" AS "designation", des."level" AS "designationLevel", b."name" AS "branch"
         FROM "Employee" e
         LEFT JOIN "Department" d ON d."id" = e."departmentId"
         LEFT JOIN "Designation" des ON des."id" = e."designationId"
         LEFT JOIN "Branch" b ON b."id" = e."branchId"
         WHERE e."status" = 'active'
           AND (e."dateOfJoining" IS NULL OR e."dateOfJoining" <= NOW())
           AND (e."employeeStatus" IS NULL OR e."employeeStatus" NOT IN ('terminated','resigned','exited','relieved'))
           AND NOT EXISTS (SELECT 1 FROM "Termination" t WHERE t."employeeId" = e."id" AND t."status" IN ('pending','approved','processing'))
           AND NOT EXISTS (SELECT 1 FROM "Resignation" r WHERE r."employeeId" = e."id" AND r."status" IN ('pending','pending_approval','notice_period','approved'))
         ORDER BY e."firstName" ASC, e."lastName" ASC
         LIMIT 500`,
      ) as Array<Record<string, unknown>>;
      eligibleEmployees = (eligRows || []).map((e) => ({
        id: e.id,
        code: e.code || '',
        name: `${String(e.firstName || '').trim()} ${String(e.lastName || '').trim()}`.trim(),
        designation: e.designation || '',
        designationLevel: Number.isFinite(Number(e.designationLevel)) ? Number(e.designationLevel) : null,
        department: e.department || '',
        branch: e.branch || '',
        salary: e.salary != null ? Number(e.salary) : null,
        dateOfJoining: e.dateOfJoining,
        employeeStatus: e.employeeStatus || '',
      }));
    } catch { eligibleEmployees = []; }

    const thisCycle = approved.filter((p) => {
      const d = iso(p.approvedAt) || iso(p.effectiveDate);
      return d ? new Date(d) >= yearStart : false;
    }).length;

    const hikes = approved
      .map((p) => num(parseDetails(p.details).hikePercent))
      .filter((h): h is number => h !== null && h > 0 && h <= 100);
    const avgHike = hikes.length ? Number((hikes.reduce((a, b) => a + b, 0) / hikes.length).toFixed(1)) : null;

    const ackCutoff = Date.now() - 45 * 86400000;
    const lettersToAck = approved.filter((p) => {
      const d = iso(p.approvedAt);
      return d ? new Date(d).getTime() >= ackCutoff : false;
    }).length;

    /* ─── HRMS_BUG_575 — the CONFIGURED Promotion workflow for the Approval flow
       panel (same contract as the Transfer API) + the live engine chain per
       pending row. A pending row whose chain already completed from My
       Approvals is synced here too (self-heal should the decision hook have
       failed) so the pipeline never shows a finished promotion as pending. */
    const tenantIdNow = String(auth.tenantId || '');
    let approvalFlow: { configured: boolean; tiers: Array<{ label: string; approverType: string }>; options: unknown } = { configured: false, tiers: [], options: null };
    try {
      const wf = await getActiveWorkflow(db, tenantIdNow, 'promotion');
      if (wf) {
        approvalFlow = {
          configured: true,
          tiers: wf.tiers.map((t) => ({ label: t.approverName || APPROVER_TYPE_LABELS[t.approverType] || t.approverType, approverType: t.approverType })),
          options: wf.options,
        };
      }
    } catch { /* stays unconfigured — HR decides in-page */ }
    const rowApprovals: Record<string, PromotionApprovalView | null> = {};
    for (const p of pipeline) {
      const pid = str(p.id);
      if (str(p.status) !== 'pending') continue;
      const req = await getRequestByRef(db, 'promotion', pid).catch(() => null);
      if (!req) continue;
      if (req.status === 'approved' || req.status === 'rejected') {
        await syncPromotionFromEngine(db, tenantIdNow, req, null).catch(() => null);
        const fresh = (await db.$queryRawUnsafe(`SELECT "status" FROM "Promotion" WHERE "id" = $1 LIMIT 1`, pid).catch(() => [])) as Array<{ status?: unknown }>;
        if (fresh?.[0]?.status) p.status = str(fresh[0].status);
        continue;
      }
      rowApprovals[pid] = promotionApprovalView(req);
    }

    return NextResponse.json({
      stats: {
        promotionsThisCycle: thisCycle,
        pendingApproval: pending,
        avgHike: avgHike !== null ? `${avgHike}%` : '—',
        lettersToAcknowledge: lettersToAck,
      },
      eligibleEmployees, // BUG_316
      approvalFlow, // HRMS_BUG_575 — configured levels for the Approval flow panel
      pipeline: pipeline.map((p) => {
        const det = parseDetails(p.details);
        return {
          id: str(p.id),
          requestNo: str(p.requestNo) || null, // BUG_310 — PRM-001
          employeeName: [str(p.firstName), str(p.lastName)].filter(Boolean).join(' ') || 'Unknown',
          code: str(p.code),
          fromDesignation: str(p.fromDesignation),
          toDesignation: str(p.toDesignation),
          hikePercent: det.hikePercent ?? null,
          revisedCtc: p.proposedCtc != null ? Number(p.proposedCtc) : (det.revisedCtc ?? null), // BUG_318
          rating: parseRating(det.rating), // feat(promotion rating)
          ratingLabel: ratingLabel(det.rating) || (det.ratingLabel ?? null),
          status: str(p.status),
          effectiveDate: iso(p.effectiveDate),
          letterStatus: str(p.letterStatus) || null, // BUG_319
          letterSentAt: iso(p.letterSentAt),
          letterDeliveredAt: iso(p.letterDeliveredAt), // HRMS_BUG_574 — opened by the employee
          approval: rowApprovals[str(p.id)] || null, // HRMS_BUG_575 — live chain
        };
      }),
    }, { headers: corsHeaders() });
  } catch (err) {
    console.error('[promotion GET] failed:', err);
    return NextResponse.json({ error: 'Failed to load promotion data' }, { status: 500, headers: corsHeaders() });
  }
}

export async function POST(request: Request) {
  const db = await getDb(request);
  try {
    const auth = await getAuthInfo(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!WRITE_ROLES.includes(auth.role)) {
      return NextResponse.json({ error: 'Only HR / Admin roles can create promotions' }, { status: 403, headers: corsHeaders() });
    }

    try {
      await ensurePromotionSchema(db);
    } catch { /* exists */ }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    /* ─── BUG_319 — Send promotion letter to the employee ───
       Renders the letter (same letterhead pipeline as the transfer letter),
       stores a Letter row + PDF document (v1) in the employee's Documents,
       emails it via sendEmail, creates the 'Promotion letter' in-app
       notification and records letterStatus / letterSentAt on the row. */
    if (str(body.action).toLowerCase() === 'send_letter') {
      const id = str(body.id).trim();
      if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400, headers: corsHeaders() });
      const rows = await db.$queryRawUnsafe(`SELECT * FROM "Promotion" WHERE "id" = $1 LIMIT 1`, id) as Array<Record<string, unknown>>;
      const promo = rows?.[0];
      if (!promo) return NextResponse.json({ error: 'Promotion not found' }, { status: 404, headers: corsHeaders() });
      // feat(promotion rating) — the page may pass the rating it shows when the
      // letter is (re)generated; keep the row in sync so the letter, the
      // approval record and the pipeline always carry the same rating.
      const ratingIn = readRatingInput(body, false);
      if (ratingIn.error) return NextResponse.json({ error: ratingIn.error, fieldErrors: { rating: ratingIn.error } }, { status: 400, headers: corsHeaders() });
      if (ratingIn.rating !== null || body.ratingRemarks !== undefined) {
        await persistPromotionRating(db, promo, ratingIn).catch(() => undefined);
      }
      const result = await sendPromotionLetter(db, String(auth.tenantId || ''), promo, auth.userId, {
        signatory: str(body.signatory) || '',
        justification: str(body.justification),
        responsibilities: str(body.responsibilities),
        letterHtml: typeof body.letterHtml === 'string' ? body.letterHtml : '',
      });
      // HRMS_BUG_574 — 'sent' once the letter reached the employee through at
      // least one channel (email or the in-app notification with the letter
      // link); 'failed' only when neither worked. The error text keeps the
      // failing channel so the UI can offer a retry.
      const delivered = result.emailSent || result.inAppSent;
      const status = delivered ? 'sent' : 'failed';
      const sentAt = delivered ? new Date() : null;
      await db.$executeRawUnsafe(
        `UPDATE "Promotion" SET "letterStatus" = $1, "letterSentAt" = $2, "letterId" = $3, "letterError" = $4, "letterDeliveredAt" = NULL, "updatedAt" = NOW() WHERE "id" = $5`,
        status, sentAt, result.letterId, result.error || null, id,
      );
      // The Letter row follows the delivery (generated → sent).
      if (result.letterId) {
        await db.$executeRawUnsafe(`UPDATE "Letter" SET "status" = 'sent', "updatedAt" = NOW() WHERE "id" = $1`, result.letterId).catch(() => undefined);
      }
      try {
        await writeAuditLog(db, {
          userId: auth.userId, action: 'PROMOTION_LETTER_SENT', module: 'employees',
          details: JSON.stringify({ promotionId: id, letterId: result.letterId, documentId: result.documentId, emailSent: result.emailSent, inAppSent: result.inAppSent, error: result.error || null }),
          targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: status, approvalStatus: str(promo.status) || 'pending',
        });
      } catch { /* audit best-effort */ }
      return NextResponse.json({
        success: true,
        letterStatus: status,
        letterSentAt: delivered ? sentAt!.toISOString() : null,
        emailSent: result.emailSent,
        inAppSent: result.inAppSent,
        error: result.error || null,
        letterId: result.letterId,
        documentId: result.documentId,
      }, { headers: corsHeaders() });
    }

    const employeeId = str(body.employeeId).trim();
    const toDesignation = str(body.toDesignation).trim();
    const effectiveDate = str(body.effectiveDate).trim();
    const draft = body.draft === true;

    if (!employeeId || !toDesignation) {
      return NextResponse.json({ error: 'employeeId and toDesignation are required' }, { status: 400, headers: corsHeaders() });
    }
    if (!draft) {
      if (!effectiveDate) {
        return NextResponse.json({ error: 'An effective date is required to submit the promotion' }, { status: 400, headers: corsHeaders() });
      }
      const eff = new Date(effectiveDate);
      if (isNaN(eff.getTime())) {
        return NextResponse.json({ error: 'Invalid effective date' }, { status: 400, headers: corsHeaders() });
      }
    }
    // feat(promotion rating) — a submitted promotion carries a 1–5 performance
    // rating (drafts may omit it); the label is always the canonical one.
    const ratingIn = readRatingInput(body, !draft);
    if (ratingIn.error) {
      return NextResponse.json({ error: ratingIn.error, fieldErrors: { rating: ratingIn.error } }, { status: 400, headers: corsHeaders() });
    }

    const empRows = await db.$queryRawUnsafe(
      `SELECT ${EMP_SELECT} FROM "Employee" e ${EMP_JOINS} WHERE e."id" = $1 LIMIT 1`,
      employeeId,
    ) as Array<Record<string, unknown>>;
    const emp = empRows?.[0];
    if (!emp) {
      return NextResponse.json({ error: 'Employee not found' }, { status: 404, headers: corsHeaders() });
    }
    if (['resigned', 'terminated', 'exited', 'relieved'].includes(str(emp.employeeStatus || emp.status || '').toLowerCase())) {
      return NextResponse.json({ error: 'This employee has left the company — promotions are blocked' }, { status: 400, headers: corsHeaders() });
    }
    // BUG_316 — a pending/approved termination or resignation blocks promotions.
    try {
      const sepRows = await db.$queryRawUnsafe(
        `SELECT
           (SELECT 1 FROM "Termination" t WHERE t."employeeId" = $1 AND t."status" IN ('pending','approved','processing') LIMIT 1) AS has_term,
           (SELECT 1 FROM "Resignation" r WHERE r."employeeId" = $1 AND r."status" IN ('pending','pending_approval','notice_period','approved') LIMIT 1) AS has_resig`,
        employeeId,
      ) as Array<{ has_term?: unknown; has_resig?: unknown }>;
      if (sepRows?.[0]?.has_term || sepRows?.[0]?.has_resig) {
        return NextResponse.json({ error: 'A termination or resignation is already in progress for this employee — promotions are blocked' }, { status: 400, headers: corsHeaders() });
      }
    } catch { /* separation tables may not exist on a legacy tenant */ }

    /* ─── HRMS_BUG_572 / HRMS_BUG_588 — proposed designation rule ───
       The proposed designation must come from the Designations master and sit on
       a HIGHER grade level than the employee's current one (Junior Tester →
       Senior Tester); same-level is accepted only for "Grade only (same role)"
       and "Acting / interim role", a lower level never. The proposed grade is
       then set automatically from the master level (designation/grade mapping)
       unless the type is grade-only (then HR's explicit grade is honoured). */
    const promotionType = str(body.promotionType) || 'Vertical (role + level)';
    const gradeOnly = /grade only|acting|interim/i.test(promotionType);
    const move = await validateDesignationMove(db, {
      mode: 'promotion',
      currentDesignationId: str(emp.designationId) || null,
      currentTitle: str(emp.designation) || null,
      employeeDepartmentId: str(emp.departmentId) || null,
      // Accept the Designations master id OR the title (the picker sends titles;
      // API clients may send the id) — the resolver tries id first, then title.
      proposedId: toDesignation,
      proposedTitle: toDesignation,
      promotionType,
    });
    if (!move.ok) {
      return NextResponse.json(
        { error: move.error, fieldErrors: move.fieldErrors },
        { status: 400, headers: corsHeaders() },
      );
    }
    const proposedDesignation = move.proposed || null;
    const toLevel = gradeOnly && str(body.toLevel)
      ? str(body.toLevel)
      : (proposedDesignation ? designationGradeName(proposedDesignation.level) : str(body.toLevel));
    const fromLevel = emp.grade ? str(emp.grade) : levelLabel(emp.designationLevel);

    // BUG_318 — the REAL current CTC from the compensation service; the legacy
    // salary column is only the fallback (0 = never provided).
    let currentCtc = 0;
    try {
      const compRows = await db.$queryRawUnsafe(
        `SELECT "ctc" FROM "EmployeeCompensation" WHERE "employeeId" = $1 AND "effectiveTo" IS NULL ORDER BY "effectiveFrom" DESC LIMIT 1`,
        employeeId,
      ) as Array<{ ctc: unknown }>;
      const c = Number(compRows?.[0]?.ctc);
      if (Number.isFinite(c) && c > 0) currentCtc = c;
    } catch { /* table may not exist yet */ }
    if (currentCtc <= 0) currentCtc = currentCtc || (num(emp.salary) || 0);

    const hikePercent = num(body.hikePercent);
    const revisedCtc = num(body.revisedCtc);
    // BUG_318 — a promotion WITH salary revision cannot be submitted when no
    // current CTC exists (the "Current CTC ₹0 / Revised ₹0" bug). HR must set
    // the CTC on the employee profile first.
    if (!draft && (revisedCtc !== null || (hikePercent !== null && hikePercent > 0)) && currentCtc <= 0) {
      return NextResponse.json({
        error: 'Enter the current CTC first — set it on the employee profile (Compensation)',
        fieldErrors: { currentCtc: 'Enter the current CTC first — set it on the employee profile (Compensation)' },
      }, { status: 400, headers: corsHeaders() });
    }
    const derivedRevised = revisedCtc ?? (hikePercent !== null && currentCtc > 0 ? Number((currentCtc * (1 + hikePercent / 100)).toFixed(2)) : null);
    const salaryChange = derivedRevised !== null && currentCtc > 0
      ? Number((derivedRevised - currentCtc).toFixed(2))
      : null;

    // BUG_318 — proposed component table (Basic / HRA / Special allowance /
    // Employer PF / Variable …). The client sends the EDITED table; when it
    // does not, the default split for the revised CTC is stored so the letter
    // and the approval always show the real numbers.
    const proposedComponents: CompensationComponent[] | null = (() => {
      const n = normalizeComponents(body.components);
      if (n && n.length) return n;
      if (derivedRevised && derivedRevised > 0) return defaultComponentsFromCtc(derivedRevised);
      return null;
    })();

    const fromManagerName = [str(emp.mgrFirst), str(emp.mgrLast)].filter(Boolean).join(' ') || null;
    const details: Details = {
      promotionType,
      toLevel,
      fromLevel,
      toDesignationId: proposedDesignation?.id || undefined,
      toDesignationLevel: proposedDesignation?.level ?? undefined,
      fromDesignationLevel: Number.isFinite(Number(emp.designationLevel)) ? Number(emp.designationLevel) : undefined,
      toBranch: str(body.toBranch) || '',
      fromBranch: str(emp.branch) || '',
      toManagerName: str(body.toManagerName) || '',
      fromManagerName: fromManagerName ?? undefined,
      hikePercent: hikePercent ?? undefined,
      currentCtc: currentCtc || undefined,
      revisedCtc: derivedRevised ?? undefined,
      probation: str(body.probation) || 'None',
      arrears: str(body.arrears) || 'Not applicable',
      justification: str(body.justification),
      responsibilities: str(body.responsibilities),
      rating: ratingIn.rating ?? undefined, // feat(promotion rating) — 1–5 integer
      ratingLabel: ratingIn.label || undefined,
      ratingRemarks: ratingIn.remarks || undefined,
      proposedComponents,
    };

    // BUG_310 — readable running number (PRM-001, PRM-002…) drawn at creation.
    let requestNo = '';
    try { requestNo = await nextRequestNumber(db, auth.tenantId, 'promotion'); } catch { requestNo = ''; }

    const approver = await actorName(db, auth.userId);

    const created = await db.promotion.create({
      data: {
        employeeId,
        fromDesignation: str(emp.designation) || '—',
        toDesignation,
        fromDepartment: str(emp.department) || '—',
        toDepartment: str(body.toDepartment) || str(emp.department) || null,
        effectiveDate: draft ? new Date() : new Date(effectiveDate),
        salaryChange: draft ? null : salaryChange,
        reason: str(body.reason) || null,
        status: draft ? 'draft' : 'pending',
      },
    });

    // BUG_310/318 — persist the runtime columns (requestNo, CTC pair and the
    // proposed component table) directly on the row so the letter and the
    // approval render them even on legacy clients.
    await db.$executeRawUnsafe(
      `UPDATE "Promotion" SET
         "details" = $1::jsonb,
         "requestNo" = $2,
         "currentCtc" = $3,
         "proposedCtc" = $4,
         "proposedComponents" = $5::jsonb,
         "updatedAt" = NOW()
       WHERE "id" = $6`,
      JSON.stringify(details), requestNo || null,
      currentCtc > 0 ? currentCtc : null,
      derivedRevised ?? null,
      proposedComponents ? JSON.stringify(proposedComponents) : null,
      created.id,
    );

    // Audit trail
    try {
      await writeAuditLog(db, {
        userId: auth.userId,
        action: draft ? 'PROMOTION_DRAFT_CREATED' : 'PROMOTION_SUBMITTED',
        module: 'employees',
        details: JSON.stringify({
          promotionId: created.id,
          requestNo,
          employeeId,
          fromDesignation: str(emp.designation),
          toDesignation,
          hikePercent,
          currentCtc: currentCtc || null,
          revisedCtc: derivedRevised ?? null,
          promotionType: details.promotionType,
          rating: details.rating ?? null, // feat(promotion rating)
          ratingLabel: details.ratingLabel || null,
          ratings: details.ratings ?? null, // HRMS_BUG_299
        }),
        targetEmployeeId: employeeId,
        fieldName: 'promotion',
        newValue: toDesignation,
        approvalStatus: draft ? 'draft' : 'pending',
      });
    } catch { /* audit best-effort */ }

    /* ─── BUG_320 — route through the configured Promotion approval chain ───
       When HR configured (and activated) a Promotion workflow in Approval
       Workflow Settings the request starts on the shared approval engine —
       exactly like transfers — and My Approvals / the tier gates decide it.
       Without a configured workflow the promotion stays HR-decided in-page
       (the promotion pipeline's approve/reject), preserving the old flow. */
    let engineRequest: ApprovalRequestInfo | null = null;
    if (!draft) {
      try {
        const wf = await getActiveWorkflow(db, String(auth.tenantId || ''), 'promotion');
        if (wf) {
          engineRequest = await startApprovalRequest(db, {
            tenantId: String(auth.tenantId || ''),
            requestType: 'promotion',
            refTable: 'promotion',
            refId: created.id,
            requesterUserId: auth.userId,
            requesterEmployeeId: employeeId,
            employeeIdForManagerTiers: employeeId,
            meta: {
              promotionType: details.promotionType,
              toLevel: details.toLevel,
              currentCtc: currentCtc || null,
              revisedCtc: derivedRevised ?? null,
              hikePercent: hikePercent ?? null,
              justification: details.justification,
              rating: details.rating ?? null, // feat(promotion rating) — shown to the approvers
              ratingLabel: details.ratingLabel || null,
              ratingRemarks: details.ratingRemarks || null,
              ratings: details.ratings ?? null, // HRMS_BUG_299 — parameter ratings
              requestNo,
              note: `Promotion ${requestNo || ''} for ${[str(emp.firstName), str(emp.lastName)].filter(Boolean).join(' ')} — ${str(emp.designation) || '—'} → ${toDesignation}`.trim(),
            },
            label: 'Employee Promotion',
          });
        }
      } catch (e) {
        console.error('[promotion POST] startApprovalRequest failed:', e);
        engineRequest = null;
      }
      if (engineRequest && engineRequest.status === 'approved') {
        // Every configured level was skipped — apply the promotion now
        // (approvePromotion marks the row AND applies the side effects once;
        // the engine decision hook is not involved on this auto-complete path).
        const applied = await approvePromotion(db, {
          id: created.id,
          employeeId,
          toDesignation,
          fromDesignation: str(emp.designation) || '—',
          effectiveDate: draft ? new Date() : new Date(effectiveDate),
          requestNo,
          reason: str(body.reason) || null,
          proposedCtc: derivedRevised ?? null,
          proposedComponents: proposedComponents ? JSON.stringify(proposedComponents) : null,
          details: JSON.stringify(details),
          status: 'pending',
        }, { approverName: approver, actorId: auth.userId, requestNo: engineRequest.requestNo });
        return NextResponse.json({
          success: true,
          promotion: { id: created.id, status: 'approved', requestNo, proposedBy: approver },
          approval: promotionApprovalView(engineRequest),
          applied,
          message: `Promotion approved — every configured approval level was skipped (${engineRequest.requestNo}).`,
        }, { headers: corsHeaders() });
      }
    }

    return NextResponse.json({
      success: true,
      promotion: {
        id: created.id,
        requestNo, // BUG_310 — PRM-001
        status: draft ? 'draft' : 'pending',
        proposedBy: approver,
      },
      // BUG_320 — the live engine chain (levels + status) when a Promotion
      // workflow is configured; null keeps the in-page decide flow.
      approval: promotionApprovalView(engineRequest),
    }, { headers: corsHeaders() });
  } catch (err) {
    console.error('[promotion POST] failed:', err);
    return NextResponse.json({ error: 'Failed to create the promotion' }, { status: 500, headers: corsHeaders() });
  }
}

export async function PATCH(request: Request) {
  const db = await getDb(request);
  try {
    const auth = await getAuthInfo(request);
    if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
    if (!WRITE_ROLES.includes(auth.role)) {
      return NextResponse.json({ error: 'Only HR / Admin roles can decide promotions' }, { status: 403, headers: corsHeaders() });
    }

    try {
      await db.$executeRawUnsafe(`ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "details" JSONB`);
    } catch { /* exists */ }

    const { searchParams } = new URL(request.url);
    const id = (searchParams.get('id') || '').trim();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = str(body.action).toLowerCase();
    const comments = str(body.comments).trim();
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400, headers: corsHeaders() });
    if (!['approve', 'reject'].includes(action)) {
      return NextResponse.json({ error: 'Action must be approve or reject' }, { status: 400, headers: corsHeaders() });
    }
    if (action === 'reject' && !comments) {
      return NextResponse.json({ error: 'A rejection reason is required' }, { status: 400, headers: corsHeaders() });
    }

    const rows = await db.$queryRawUnsafe(
      `SELECT p.*, e."firstName", e."lastName", e."salary" AS "empSalary"
       FROM "Promotion" p LEFT JOIN "Employee" e ON e."id" = p."employeeId"
       WHERE p."id" = $1 LIMIT 1`, id,
    ) as Array<Record<string, unknown>>;
    const promo = rows?.[0];
    if (!promo) return NextResponse.json({ error: 'Promotion not found' }, { status: 404, headers: corsHeaders() });
    const status = str(promo.status).toLowerCase();
    if (status === 'approved' || status === 'rejected') {
      return NextResponse.json({ error: `This promotion is already ${status}` }, { status: 400, headers: corsHeaders() });
    }
    // feat(promotion rating) — HR / the approver may set or correct the rating
    // on an open row: merged into the details JSON BEFORE the decision so the
    // approval record, the letter and the growth entry carry the final rating.
    if (body.rating !== undefined || body.ratingRemarks !== undefined || body.ratings !== undefined) { // HRMS_BUG_299 — parameter ratings may be corrected too
      const ratingIn = readRatingInput(body, false);
      if (ratingIn.error) {
        return NextResponse.json({ error: ratingIn.error, fieldErrors: { rating: ratingIn.error } }, { status: 400, headers: corsHeaders() });
      }
      await persistPromotionRating(db, promo, ratingIn);
    }

    const approver = await actorName(db, auth.userId);
    const tenantId = String(auth.tenantId || '');

    /* ─── BUG_320 — the configured Promotion chain decides via the engine ───
       When the request runs on the approval engine (started at POST because a
       Promotion workflow is Active), only the CURRENT tier's approver (or the
       override audience) may act — decideApprovalStep enforces membership,
       proxy routing and the skipIfRequester / delegation options. */
    const OVERRIDE_ROLES = ['super_admin', 'tenant_admin', 'ceo'];
    const engineReq = await getRequestByRef(db, 'promotion', id).catch(() => null);

    // No engine request on this row (no Promotion workflow configured when it
    // was submitted) — HR decides in-page: reject marks the row, approve applies
    // the side effects below.
    if (action === 'reject' && !(engineReq && engineReq.status === 'in_progress')) {
      await markPromotionRejected(db, id, approver, comments);
      try {
        await writeAuditLog(db, {
          userId: auth.userId, action: 'PROMOTION_REJECTED', module: 'employees',
          details: JSON.stringify({ promotionId: id, comments }),
          targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: 'rejected', approvalStatus: 'rejected',
        });
      } catch { /* best-effort */ }
      return NextResponse.json({ success: true, action: 'reject', status: 'rejected' }, { headers: corsHeaders() });
    }

    if (engineReq && engineReq.status === 'in_progress') {
      const decision = action === 'approve' ? 'approved' as const : 'rejected' as const;
      const res = await decideApprovalStep(db, tenantId, {
        requestNo: engineReq.requestNo,
        approverUserId: String(auth.userId || ''),
        decision,
        comments: comments || null,
        override: OVERRIDE_ROLES.includes(String(auth.role || '')),
      });
      if (!res.ok || !res.request) {
        return NextResponse.json({ error: res.error || 'You are not the approver for the current level of this promotion' }, { status: 403, headers: corsHeaders() });
      }
      const req2 = res.request;
      if (req2.status === 'in_progress') {
        // Moved to the next configured level — mirror the progress on the row.
        await db.$executeRawUnsafe(
          `UPDATE "Promotion" SET "currentApprovalLevel" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
          req2.currentLevel, id,
        ).catch(() => undefined);
        return NextResponse.json({
          success: true,
          action,
          status: 'pending',
          requestNo: req2.requestNo,
          approval: promotionApprovalView(req2),
          message: `Promotion ${engineReq.requestNo} moved to approval level ${req2.currentLevel}/${req2.totalLevels} — awaiting ${req2.steps.find(s => s.levelNo === req2.currentLevel)?.approverLabel || 'the next approver'}.`,
        }, { headers: corsHeaders() });
      }
      // HRMS_BUG_575 — the engine decision hook already synced the Promotion
      // row (rejected → marked; approved → employee record + CTC + growth
      // history applied). Reload and report; never apply a second time.
      const after = await loadPromotionRow(db, id);
      const finalStatus = str(after?.status).toLowerCase() || req2.status;
      try {
        await writeAuditLog(db, {
          userId: auth.userId, action: finalStatus === 'rejected' ? 'PROMOTION_REJECTED' : 'PROMOTION_APPROVED', module: 'employees',
          details: JSON.stringify({ promotionId: id, requestNo: req2.requestNo, comments, via: 'approval-engine' }),
          targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: finalStatus, approvalStatus: finalStatus,
        });
      } catch { /* best-effort */ }
      if (finalStatus === 'rejected') {
        return NextResponse.json({ success: true, action: 'reject', status: 'rejected', requestNo: req2.requestNo }, { headers: corsHeaders() });
      }
      return NextResponse.json({
        success: true, action: 'approve', status: 'approved', requestNo: req2.requestNo,
        approval: promotionApprovalView(req2),
        applied: ['Employee record, CTC and growth history updated by the completed approval chain'],
        message: `Promotion ${req2.requestNo} approved — all ${req2.totalLevels} level(s) complete; the employee record, CTC and growth history were updated.`,
      }, { headers: corsHeaders() });
    }

    // ─── Approve (no engine request) — apply the record changes once, write the
    // growth-history entry and keep the audit trail (mirrors Promotion-with-transfer).
    const applied = await approvePromotion(db, promo, { approverName: approver, actorId: auth.userId, requestNo: str(promo.requestNo) || '' });

    try {
      await writeAuditLog(db, {
        userId: auth.userId, action: 'PROMOTION_APPROVED', module: 'employees',
        details: JSON.stringify({ promotionId: id, requestNo: str(promo.requestNo) || null, applied }),
        targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: str(promo.toDesignation), approvalStatus: 'approved',
      });
    } catch { /* best-effort */ }

    return NextResponse.json({ success: true, action: 'approve', status: 'approved', requestNo: str(promo.requestNo) || null, applied }, { headers: corsHeaders() });
  } catch (err) {
    console.error('[promotion PATCH] failed:', err);
    return NextResponse.json({ error: 'Failed to update the promotion' }, { status: 500, headers: corsHeaders() });
  }
}

/* ─── BUG_320 — approval-chain view for the UI (same shape as the transfer API) ─── */
interface PromotionStepView {
  levelNo: number;
  approverLabel: string;
  status: string;
  comments: string | null;
  decidedAt: string | null;
  viaProxy: boolean;
}
interface PromotionApprovalView {
  requestNo: string;
  status: string;
  currentLevel: number;
  totalLevels: number;
  steps: PromotionStepView[];
}
function promotionApprovalView(req: ApprovalRequestInfo | null): PromotionApprovalView | null {
  if (!req) return null;
  return {
    requestNo: req.requestNo,
    status: req.status,
    currentLevel: req.currentLevel,
    totalLevels: req.totalLevels,
    steps: req.steps.map((s) => ({
      levelNo: s.levelNo, approverLabel: s.approverLabel, status: s.status,
      comments: s.comments, decidedAt: s.decidedAt, viaProxy: s.viaProxy,
    })),
  };
}

/* ─── BUG_319 — promotion letter: generate + deliver ────────────────────── */

/** Plain-text version of the letter for the PDF (same pattern as the transfer). */
function promotionLetterPlainText(m: Record<string, unknown>): string {
  const comps = Array.isArray(m.components) ? (m.components as Array<{ component: string; annual: number }>) : [];
  const lines = [
    'PROMOTION LETTER',
    `Date: ${m.date || ''}`,
    '',
    `Dear ${m.employeeName || 'Employee'},`,
    '',
    `In recognition of your contribution, the management has approved your promotion from ${m.fromDesignation || '—'} (${m.fromLevel || ''}) to ${m.toDesignation || '—'} (${m.toLevel || ''}), effective ${m.effectiveDate || '—'}.`,
    '',
    `You will report to ${m.toManagerName || '—'}${m.toBranch ? ` and your place of work will be ${m.toBranch}` : ''}.`,
  ];
  // feat(promotion rating) — ASCII stars: the built-in Helvetica of the PDF
  // cannot encode ★ / ☆ (the HTML letter shows the real stars).
  if (m.ratingText) {
    lines.push('', `Performance rating: ${m.ratingText}`);
    if (m.ratingRemarks) lines.push(`Rating remarks: ${m.ratingRemarks}`);
  }
  if (comps.length) {
    lines.push('', 'Revised salary structure (annual):');
    for (const c of comps) lines.push(`  ${c.component}: ₹${Math.round(Number(c.annual) || 0).toLocaleString('en-IN')}`);
    lines.push(`  Total CTC: ₹${Math.round(Number(m.revisedCtc) || 0).toLocaleString('en-IN')}`);
  }
  lines.push('', 'All other terms and conditions of your employment remain unchanged.', '', 'Sincerely,', `${m.signatoryName || 'Human Resources'}${m.signatoryTitle ? `, ${m.signatoryTitle}` : ''}`, `Company: ${m.companyName || ''}`);
  return lines.join('\n');
}

/** Render the promotion letter with the shared letter engine and persist a
 *  Letter row + PDF document (v1) — the SAME pipeline the transfer letter uses
 *  (renderTemplate + wrapWithLetterhead → Letter → jsPDF → Document +
 *  EmployeeDocumentVersion). */
async function generatePromotionLetterDoc(
  db: Record<string, any>,
  promo: Record<string, unknown>,
  details: Details,
  opts: { signatory?: string; justification?: string; responsibilities?: string; actorId?: string | null },
): Promise<{ id: string | null; html: string; title: string; documentId: string | null; merged: Record<string, unknown> }> {
  await ensureLetterSchema(db);
  const empId = str(promo.employeeId);
  const empRows = await db.$queryRawUnsafe(
    `SELECT e."id", e."employeeId" AS "code", e."firstName", e."lastName", e."companyId", e."email",
            d."name" AS "department", des."title" AS "designation", des."level" AS "designationLevel",
            b."name" AS "branch", m."firstName" AS "mgrFirst", m."lastName" AS "mgrLast", e."grade"
     FROM "Employee" e
     LEFT JOIN "Department" d ON d."id" = e."departmentId"
     LEFT JOIN "Designation" des ON des."id" = e."designationId"
     LEFT JOIN "Branch" b ON b."id" = e."branchId"
     LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"
     WHERE e."id" = $1 LIMIT 1`, empId,
  ) as Array<Record<string, unknown>>;
  const emp = empRows?.[0] || {};
  const employeeName = [str(emp.firstName), str(emp.lastName)].filter(Boolean).join(' ') || 'Employee';

  let lh: Record<string, unknown> | null = null;
  let companyName = '';
  if (emp.companyId) {
    try {
      const lhRows = await db.$queryRawUnsafe(
        `SELECT * FROM "CompanyLetterhead" WHERE "companyId" = $1 AND "isActive" = true ORDER BY "updatedAt" DESC LIMIT 1`,
        emp.companyId,
      ) as Array<Record<string, unknown>>;
      lh = lhRows?.[0] || null;
      const cRows = await db.$queryRawUnsafe(`SELECT "name" FROM "Company" WHERE "id" = $1 LIMIT 1`, emp.companyId) as Array<{ name: string }>;
      companyName = cRows?.[0]?.name || '';
    } catch { /* letterhead is optional */ }
  }

  // Real numbers from the promotion row (runtime columns win over details).
  const revisedCtc = num(promo.proposedCtc) ?? details.revisedCtc ?? null;
  const components = (() => {
    const n = parseComponents(promo.proposedComponents);
    if (n && n.length) return n;
    const d = parseComponents(details.proposedComponents);
    if (d && d.length) return d;
    return revisedCtc ? defaultComponentsFromCtc(revisedCtc) : [];
  })();
  const currentCtc = num(promo.currentCtc) ?? details.currentCtc ?? null;

  const compTable = components.length
    ? `<table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;width:100%;font-size:12px">
        <thead><tr><th align="left">Component</th><th align="right">Annual (₹)</th><th align="right">Monthly (₹)</th></tr></thead>
        <tbody>${components.map((c) => `<tr><td>${c.component}</td><td align="right">₹${Math.round(Number(c.annual) || 0).toLocaleString('en-IN')}</td><td align="right">₹${Math.round(Number(c.monthly) || (Number(c.annual) || 0) / 12).toLocaleString('en-IN')}</td></tr>`).join('')}
        <tr><td><strong>Total CTC</strong></td><td align="right"><strong>₹${Math.round(Number(revisedCtc) || 0).toLocaleString('en-IN')}</strong></td><td align="right"><strong>₹${Math.round((Number(revisedCtc) || 0) / 12).toLocaleString('en-IN')}</strong></td></tr></tbody></table>`
    : '';

  const effectiveDate = promo.effectiveDate ? new Date(promo.effectiveDate as string | Date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  const merged: Record<string, unknown> = {
    employeeName,
    employeeCode: str(emp.code) || '',
    fromDesignation: str(emp.designation) || str(promo.fromDesignation) || '—',
    toDesignation: str(promo.toDesignation) || '—',
    fromLevel: details.fromLevel || str(emp.grade) || '',
    toLevel: details.toLevel || '',
    effectiveDate,
    toBranch: details.toBranch || str(emp.branch) || '',
    toManagerName: details.toManagerName || [str(emp.mgrFirst), str(emp.mgrLast)].filter(Boolean).join(' ') || 'the reporting manager',
    currentCtc: currentCtc || 0,
    revisedCtc: revisedCtc || 0,
    hikePercent: details.hikePercent ?? null,
    components,
    justification: opts.justification || details.justification || '',
    responsibilities: opts.responsibilities || details.responsibilities || '',
    // feat(promotion rating) — "Performance rating: ★★★★☆ Excellent" + remarks.
    ratingStars: ratingStars(details.rating),
    ratingLabel: ratingLabel(details.rating),
    ratingValue: parseRating(details.rating),
    ratingText: details.rating ? `${ratingStarsAscii(details.rating)} ${ratingLabel(details.rating)} (${details.rating}/5)` : '',
    ratingRemarks: details.ratingRemarks || '',
    // HRMS_BUG_299 — parameter ratings (Behaviour, Attitude, …) + overall line
    ratingParameterLines: ratingParameterLines(normalizeRatings(details.ratings)),
    ratingOverallLine: ratingOverallLine(normalizeRatings(details.ratings)),
    signatoryName: opts.signatory || lh?.signatureName || 'Human Resources',
    signatoryTitle: lh?.signatureTitle || '',
    companyName: lh?.companyName || companyName || 'the Company',
    date: new Date().toISOString().slice(0, 10),
    requestNo: str(promo.requestNo) || '',
  };

  const body = [
    `<p>Private &amp; Confidential</p>`,
    `<p><strong>Dear {{employeeName}},</strong></p>`,
    `<p>In recognition of your contribution to the {{companyName}} team, the management has approved your promotion from <strong>{{fromDesignation}}</strong>{{fromLevel}} to <strong>{{toDesignation}}</strong>{{toLevel}}, effective <strong>{{effectiveDate}}</strong>.</p>`,
    `{{justification}}`,
    `{{ratingPara}}`,
    `<p>In your new role you will report to <strong>{{toManagerName}}</strong>{{toBranchLine}}.</p>`,
    `{{salaryPara}}{{compTable}}`,
    `<p>All other terms and conditions of your employment remain unchanged. We look forward to your continued success in this new chapter.</p>`,
    `<p>Warm regards,</p><p><strong>{{signatoryName}}</strong><br/>{{signatoryTitle}}</p>`,
  ].join('');
  const salaryPara = revisedCtc
    ? `<p>Your annual Cost to Company has been revised from ₹${Math.round(Number(currentCtc) || 0).toLocaleString('en-IN')} to <strong>₹${Math.round(Number(revisedCtc)).toLocaleString('en-IN')}</strong>${details.hikePercent ? ` (an increase of ${details.hikePercent}%)` : ''}. The revised structure is given below.</p>`
    : '';
  const toLevelTxt = details.toLevel ? ` (${details.toLevel})` : '';
  const fromLevelTxt = details.fromLevel ? ` (${details.fromLevel})` : '';
  const toBranchLine = details.toBranch && details.toBranch !== str(emp.branch)
    ? ` and your place of work will change to <strong>${details.toBranch}</strong>`
    : '';
  // feat(promotion rating) — the rating line ("Performance rating: ★★★★☆
  // Excellent (4/5)") plus the optional remarks; remarks are HR free text and
  // are HTML-escaped (newlines → <br/>).
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\r?\n/g, '<br/>');
  const rating = parseRating(details.rating);
  // HRMS_BUG_299 — the parameter table travels with the rating paragraph.
  const ratingsRes = normalizeRatings(details.ratings);
  const ratingRows = ratingParameterLines(ratingsRes);
  const ratingsTable = ratingRows.length
    ? `<table style="border-collapse:collapse;margin:6px 0 8px 0;font-size:13px">${ratingRows.map((line) => { const i = line.indexOf(':'); return `<tr><td style="padding:2px 12px 2px 0">${esc(line.slice(0, i))}</td><td style="padding:2px 0">${esc(line.slice(i + 1).trim())}</td></tr>`; }).join('')}${ratingsRes.overall !== null ? `<tr><td style="padding:2px 12px 2px 0"><strong>Overall</strong></td><td style="padding:2px 0"><strong>${esc(ratingOverallLine(ratingsRes).replace(/^Overall: /, ''))}</strong></td></tr>` : ''}</table>`
    : '';
  const ratingPara = rating
    ? [
        `<p><strong>Performance rating:</strong> ${ratingStars(rating)} ${ratingLabel(rating)} (${rating}/5)</p>`,
        ratingsTable,
        details.ratingRemarks ? `<p><strong>Rating remarks:</strong> ${esc(details.ratingRemarks)}</p>` : '',
      ].join('')
    : '';
  // renderTemplate() HTML-escapes EVERY value, so HTML fragments (salary
  // paragraph, component table, justification, rating line) must not travel
  // through it as values — they were rendering as literal "<p>…" text. They are
  // swapped in through sentinel tokens after the plain merge fields rendered.
  const fragments: Record<string, string> = {
    salaryPara,
    compTable,
    toBranchLine,
    justification: merged.justification ? `<p>${esc(String(merged.justification))}</p>` : '',
    ratingPara,
  };
  let tpl = body;
  for (const key of Object.keys(fragments)) tpl = tpl.split(`{{${key}}}`).join(`\u0000${key}\u0000`);
  const rendered = renderTemplate(tpl, { ...merged, fromLevel: fromLevelTxt, toLevel: toLevelTxt })
    .replace(/\u0000([a-zA-Z0-9_]+)\u0000/g, (_m, key: string) => fragments[key] ?? '');
  const content = wrapWithLetterhead(rendered, lh as LetterheadLike, String(merged.companyName || ''));
  const title = `Promotion Letter — ${employeeName}`;

  const id = `ltr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await db.$executeRawUnsafe(
    `INSERT INTO "Letter" ("id","companyId","templateId","type","title","content","employeeId","recipientName","recipientEmail","sourceModule","sourceId","dataSnapshot","status","generatedById")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,'generated',$13)`,
    id, emp.companyId || null, null, 'promotion_letter', title, content, empId,
    employeeName, emp.email || null, 'employees', str(promo.id), JSON.stringify(merged), opts.actorId || null,
  );
  await db.$executeRawUnsafe(
    `UPDATE "Promotion" SET "letterId" = $1, "updatedAt" = NOW() WHERE "id" = $2`,
    id, str(promo.id),
  );

  // PDF copy stored in the employee's Documents (v1) — best-effort.
  let documentId: string | null = null;
  try {
    const { jsPDF } = await import('jspdf');
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(11);
    pdf.text(pdf.splitTextToSize(promotionLetterPlainText({ ...merged, components }), 490), 52, 70);
    const fileUrl = String(pdf.output('datauristring')).replace(/;filename=[^;]+/i, '');
    const fileName = `Promotion Letter - ${effectiveDate}.pdf`;
    const doc = await db.document.create({
      data: {
        employeeId: empId,
        name: fileName,
        type: 'other',
        category: 'lifecycle',
        fileUrl,
        status: 'active',
        description: `Promotion letter ${merged.requestNo ? `(${merged.requestNo}) ` : ''}— ${merged.fromDesignation} → ${merged.toDesignation}, effective ${effectiveDate}.`,
        uploadedById: (opts.actorId && opts.actorId !== 'system' ? opts.actorId : null),
      },
    });
    documentId = doc?.id || null;
    if (documentId) {
      try {
        await db.employeeDocumentVersion.create({
          data: {
            documentId, employeeId: empId, versionNumber: 1,
            fileName, fileUrl, mimeType: 'application/pdf',
            fileSize: Math.floor((fileUrl.split(',')[1]?.length || 0) * 3 / 4),
            uploadedById: (opts.actorId && opts.actorId !== 'system' ? opts.actorId : null), uploadedByName: 'HRMS — Promotion letter', status: 'active',
            remarks: 'Generated automatically when the promotion letter was sent to the employee',
          },
        });
      } catch (verErr) {
        console.warn('[promotion letter] document version row skipped:', verErr instanceof Error ? verErr.message : verErr);
      }
    }
  } catch (pdfErr) {
    console.warn('[promotion letter] PDF copy failed (non-fatal):', pdfErr instanceof Error ? pdfErr.message : pdfErr);
  }

  return { id, html: content, title, documentId, merged };
}

/** HRMS_BUG_574 — the rendered letter (a full letterhead HTML document) as an
 *  email-safe fragment: body inner HTML plus the letter styles, with the print
 *  page rules removed and the A4 page box made fluid for mail clients. */
function letterHtmlForEmail(html: string): string {
  const src = String(html || '');
  if (!src) return '';
  const styleM = src.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  const bodyM = src.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const inner = bodyM ? bodyM[1] : src;
  const style = (styleM?.[1] || '')
    .replace(/@page\s*\{[^}]*\}/g, '')
    .replace(/\.letter-page\s*\{[^}]*\}/, '.letter-page { max-width: 760px; margin: 0 auto; padding: 18px 16px; box-sizing: border-box; font-family: Poppins, "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1e293b; background: #fff; }')
    .replace(/html,\s*body\s*\{[^}]*\}/g, '');
  return `${style.trim() ? `<style>${style}</style>` : ''}${inner}`;
}

/** BUG_319 / HRMS_BUG_574 — generate the letter, email it to the employee (the
 *  letter itself rides inside the branded mail), create the 'Promotion letter'
 *  in-app notification (linking the employee-facing letter view, which marks
 *  the row 'delivered' when opened) and return the delivery state. */
async function sendPromotionLetter(
  db: Record<string, any>,
  tenantId: string,
  promo: Record<string, unknown>,
  actorId: string | null,
  opts: { signatory?: string; justification?: string; responsibilities?: string; letterHtml?: string },
): Promise<{ emailSent: boolean; inAppSent: boolean; error: string | null; letterId: string | null; documentId: string | null; title: string }> {
  const details = parseDetails(promo.details);
  try {
    const letter = await generatePromotionLetterDoc(db, promo, details, { ...opts, actorId });
    const empId = str(promo.employeeId);
    const empRows = await db.$queryRawUnsafe(
      `SELECT e."email", e."userId", e."firstName", e."lastName" FROM "Employee" e WHERE e."id" = $1 LIMIT 1`, empId,
    ) as Array<{ email: string | null; userId: string | null; firstName: string | null; lastName: string | null }>;
    const emp = empRows?.[0] || null;
    const employeeName = emp ? `${str(emp.firstName)} ${str(emp.lastName)}`.trim() || 'Employee' : 'Employee';
    const effectiveDate = promo.effectiveDate ? new Date(promo.effectiveDate as string | Date).toISOString().slice(0, 10) : '';
    const moveText = `${str(promo.fromDesignation) || '—'} → ${str(promo.toDesignation) || '—'}${effectiveDate ? `, effective ${effectiveDate}` : ''}`;

    // In-app notification — title 'Promotion letter'; the link opens the
    // employee-facing letter view (?letter=<promotion id>), which records the
    // delivery (HRMS_BUG_574).
    let inAppOk = false;
    if (emp?.userId) {
      try {
        const n = await createNotification({
          tenantId,
          userId: emp.userId,
          title: 'Promotion letter',
          message: `Your promotion letter${promo.requestNo ? ` (${str(promo.requestNo)})` : ''} — ${moveText}. Open it here; a copy is saved in your Documents.`,
          type: 'info',
          category: 'workflow',
          link: `/employees/promotion?letter=${encodeURIComponent(str(promo.id))}`,
        });
        inAppOk = !!n?.id;
      } catch (nErr) {
        console.warn('[promotion letter] in-app notification failed:', nErr instanceof Error ? nErr.message : nErr);
      }
    }

    // Email — the letter itself (letterhead HTML, made mail-safe) inside the
    // tenant-branded wrapper; a PDF copy is already in the employee's Documents.
    let emailSent = false;
    let error: string | null = null;
    if (emp?.email) {
      try {
        const letterBody = letterHtmlForEmail(letter.html);
        const html = await buildBrandedEmailForTenant(tenantId, {
          title: 'Promotion letter',
          bodyHtml: [
            `<p style="margin:0 0 14px">Dear ${employeeName}, congratulations on your promotion — ${moveText}. Your promotion letter follows below; a signed copy is saved in your Documents.</p>`,
            letterBody || `<p>Dear ${employeeName}, congratulations on your promotion — ${moveText}.</p>`,
            `<p style="margin:14px 0 0;font-size:12px;color:#64748b">Ref. ${str(promo.requestNo) || '—'} · This letter was generated and issued by the HR team.</p>`,
          ].join(''),
        });
        const res = await sendEmail({
          to: emp.email,
          subject: `Promotion letter${promo.requestNo ? ` — ${str(promo.requestNo)}` : ''} — ${str(promo.toDesignation) || ''}`.trim(),
          html,
        });
        emailSent = !!res.success;
        if (!emailSent) error = res.error || 'Email provider reported failure';
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
    } else {
      error = 'No email address on record';
    }

    // One channel is enough for 'sent'; keep the other channel's failure for the UI.
    if (!emailSent && inAppOk) error = error ? `Email not sent — ${error}. The letter was delivered through the in-app notification.` : null;
    else if (!emailSent && !inAppOk) error = error || 'Letter stored, but the email and the in-app notification could not be delivered';
    return { emailSent, inAppSent: inAppOk, error, letterId: letter.id, documentId: letter.documentId, title: letter.title };
  } catch (e) {
    console.error('[promotion letter] generation failed:', e);
    return { emailSent: false, inAppSent: false, error: e instanceof Error ? e.message : 'Letter generation failed', letterId: null, documentId: null, title: 'Promotion Letter' };
  }
}
