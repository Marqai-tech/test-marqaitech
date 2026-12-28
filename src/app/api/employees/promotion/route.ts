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
// BUG_318 — CTC persistence through the shared compensation service.
import {
  upsertCompensation,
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

type Details = {
  promotionType?: string;
  toLevel?: string;
  fromLevel?: string;
  toBranch?: string;
  fromBranch?: string;
  toManagerName?: string;
  fromManagerName?: string;
  hikePercent?: number;
  currentCtc?: number;
  revisedCtc?: number;
  probation?: string;
  arrears?: string;
  justification?: string;
  responsibilities?: string;
  rating?: string;
  comments?: string;
  rejectedBy?: string;
  proposedComponents?: CompensationComponent[] | null;
};

/**
 * BUG_310/318/319 — runtime columns on the Promotion row (additive DDL, same
 * pattern as the Transfer route):
 *   requestNo           — readable PRM-001 running number
 *   currentCtc          — CTC at proposal time (NUMERIC)
 *   proposedCtc         — revised CTC (NUMERIC)
 *   proposedComponents  — the salary-structure table (JSONB) for the letter
 *   letterStatus        — none | generated | sent | failed
 *   letterSentAt        — when the letter was emailed to the employee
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
];

async function ensurePromotionSchema(db: { $executeRawUnsafe: (sql: string) => Promise<unknown> }): Promise<void> {
  for (const sql of PROMOTION_DDL) {
    try { await db.$executeRawUnsafe(sql); } catch { /* exists */ }
  }
}

function parseDetails(raw: unknown): Details {
  if (!raw) return {};
  if (typeof raw === 'object') return raw as Details;
  try {
    return JSON.parse(String(raw)) as Details;
  } catch {
    return {};
  }
}

/** JSONB cells can arrive as strings (raw driver variance) — parse first. */
function parseComponents(raw: unknown): CompensationComponent[] | null {
  if (typeof raw === 'string') {
    try { return normalizeComponents(JSON.parse(raw)); } catch { return null; }
  }
  return normalizeComponents(raw);
}

const EMP_SELECT = `
  e."id", e."employeeId" AS "code", e."firstName", e."lastName",
  e."dateOfJoining", e."salary", e."salaryCurrency", e."status", e."employeeStatus",
  e."grade", e."createdAt",
  d."name" AS "department", des."title" AS "designation", des."level" AS "designationLevel",
  b."name" AS "branch",
  m."firstName" AS "mgrFirst", m."lastName" AS "mgrLast"`;

const EMP_JOINS = `
  LEFT JOIN "Department" d ON d."id" = e."departmentId"
  LEFT JOIN "Designation" des ON des."id" = e."designationId"
  LEFT JOIN "Branch" b ON b."id" = e."branchId"
  LEFT JOIN "Employee" m ON m."id" = e."reportingManagerId"`;

/** L-label for a designation level Int (1 = top like the reference ladder). */
function levelLabel(level: unknown): string {
  const n = Number(level);
  return Number.isFinite(n) && n >= 1 && n <= 9 ? `L${n}` : 'L3';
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
    if (!READ_ROLES.includes(auth.role)) {
      return NextResponse.json({ error: 'Forbidden — insufficient role' }, { status: 403, headers: corsHeaders() });
    }

    // Runtime columns (details / requestNo / CTC / letter state) — lazily added.
    try {
      await ensurePromotionSchema(db);
    } catch { /* exists */ }

    const { searchParams } = new URL(request.url);
    const employeeId = (searchParams.get('employeeId') || '').trim();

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
      };
      let history: PromoRow[] = [];
      try {
        // BUG_310 — raw SQL so the runtime columns (requestNo, proposedCtc,
        // letter state) reach the history modal even though they are not part
        // of the Prisma Promotion model.
        history = (await db.$queryRawUnsafe(
          `SELECT p."id", p."fromDesignation", p."toDesignation", p."fromDepartment", p."toDepartment",
                  p."effectiveDate", p."salaryChange", p."reason", p."status", p."approvedBy", p."approvedAt",
                  p."details", p."requestNo", p."proposedCtc", p."currentCtc", p."letterStatus", p."letterSentAt"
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
          branch: str(emp.branch) || null,
          managerName,
          salary: compCtc ?? currentSalary, // BUG_318 — real CTC, never ₹0
          ctcProvided: (compCtc ?? currentSalary) > 0,
          salaryCurrency: compCurrency,
          dateOfJoining: iso(emp.dateOfJoining) || iso(emp.createdAt),
          status: str(emp.employeeStatus) || str(emp.status) || 'active',
        },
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
            letterStatus: p.letterStatus || null, // BUG_319
            letterSentAt: iso(p.letterSentAt),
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
                p."requestNo", p."proposedCtc", p."currentCtc", p."letterStatus", p."letterSentAt",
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

    return NextResponse.json({
      stats: {
        promotionsThisCycle: thisCycle,
        pendingApproval: pending,
        avgHike: avgHike !== null ? `${avgHike}%` : '—',
        lettersToAcknowledge: lettersToAck,
      },
      eligibleEmployees, // BUG_316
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
          status: str(p.status),
          effectiveDate: iso(p.effectiveDate),
          letterStatus: str(p.letterStatus) || null, // BUG_319
          letterSentAt: iso(p.letterSentAt),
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
      const result = await sendPromotionLetter(db, String(auth.tenantId || ''), promo, auth.userId, {
        signatory: str(body.signatory) || '',
        justification: str(body.justification),
        responsibilities: str(body.responsibilities),
        letterHtml: typeof body.letterHtml === 'string' ? body.letterHtml : '',
      });
      const status = result.emailSent ? 'sent' : 'failed';
      await db.$executeRawUnsafe(
        `UPDATE "Promotion" SET "letterStatus" = $1, "letterSentAt" = $2, "letterId" = $3, "letterError" = $4, "updatedAt" = NOW() WHERE "id" = $5`,
        status, result.emailSent ? new Date() : null, result.letterId, result.error || null, id,
      );
      try {
        await writeAuditLog(db, {
          userId: auth.userId, action: 'PROMOTION_LETTER_SENT', module: 'employees',
          details: JSON.stringify({ promotionId: id, letterId: result.letterId, documentId: result.documentId, emailSent: result.emailSent, error: result.error || null }),
          targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: status, approvalStatus: str(promo.status) || 'pending',
        });
      } catch { /* audit best-effort */ }
      return NextResponse.json({
        success: true,
        letterStatus: status,
        letterSentAt: result.emailSent ? new Date().toISOString() : null,
        emailSent: result.emailSent,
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
      promotionType: str(body.promotionType) || 'Vertical (role + level)',
      toLevel: str(body.toLevel) || '',
      fromLevel: emp.grade ? str(emp.grade) : levelLabel(emp.designationLevel),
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
      rating: str(body.rating) || '',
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
        // Every configured level was skipped — apply the promotion now.
        const promoRow: Record<string, unknown> = {
          id: created.id,
          employeeId,
          toDesignation,
          fromDesignation: str(emp.designation) || '—',
          effectiveDate: draft ? new Date() : new Date(effectiveDate),
          requestNo,
          proposedCtc: derivedRevised ?? null,
          proposedComponents: proposedComponents ? JSON.stringify(proposedComponents) : null,
          details: JSON.stringify(details),
        };
        const applied = await applyPromotionEffects(db, promoRow, engineRequest.requestNo, auth.userId);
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

    const approver = await actorName(db, auth.userId);
    const now = new Date();
    const tenantId = String(auth.tenantId || '');

    /* ─── BUG_320 — the configured Promotion chain decides via the engine ───
       When the request runs on the approval engine (started at POST because a
       Promotion workflow is Active), only the CURRENT tier's approver (or the
       override audience) may act — decideApprovalStep enforces membership,
       proxy routing and the skipIfRequester / delegation options. */
    const OVERRIDE_ROLES = ['super_admin', 'tenant_admin', 'ceo'];
    const engineReq = await getRequestByRef(db, 'promotion', id).catch(() => null);

    // No engine request on this row (no Promotion workflow configured when it
    // was submitted) — a rejection takes the legacy direct path; an approval
    // falls through to the side effects below.
    if (action === 'reject' && !(engineReq && engineReq.status === 'in_progress')) {
      const details = parseDetails(promo.details);
      details.comments = comments;
      details.rejectedBy = approver;
      await db.$executeRawUnsafe(
        `UPDATE "Promotion" SET "status"='rejected', "approvedBy"=$1, "approvedAt"=$2, "details"=$3::jsonb, "updatedAt"=$2 WHERE "id"=$4`,
        approverNameSafe(approver), now, JSON.stringify(details), id,
      );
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
      if (req2.status === 'rejected') {
        const details = parseDetails(promo.details);
        details.comments = comments;
        details.rejectedBy = approver;
        await db.$executeRawUnsafe(
          `UPDATE "Promotion" SET "status"='rejected', "approvedBy"=$1, "approvedAt"=$2, "details"=$3::jsonb, "updatedAt"=$2 WHERE "id"=$4`,
          approverNameSafe(approver), now, JSON.stringify(details), id,
        );
        try {
          await writeAuditLog(db, {
            userId: auth.userId, action: 'PROMOTION_REJECTED', module: 'employees',
            details: JSON.stringify({ promotionId: id, requestNo: req2.requestNo, comments }),
            targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: 'rejected', approvalStatus: 'rejected',
          });
        } catch { /* best-effort */ }
        return NextResponse.json({ success: true, action: 'reject', status: 'rejected', requestNo: req2.requestNo }, { headers: corsHeaders() });
      }
      // req2.status === 'approved' — fall through: the chain completed, apply.
    }

    // ─── Approve — apply the record changes (mirrors Promotion-with-transfer) ───
    await db.$executeRawUnsafe(
      `UPDATE "Promotion" SET "status"='approved', "approvedBy"=$1, "approvedAt"=$2, "updatedAt"=$2 WHERE "id"=$3`,
      approverNameSafe(approver), now, id,
    );

    // BUG_318/320 — shared side effects: employee record updates + the CTC
    // revision saved through the compensation service (source 'promotion').
    const applied = await applyPromotionEffects(db, promo, str(promo.requestNo) || '', auth.userId);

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

/** Small helper so raw SQL params always receive a string. */
function approverNameSafe(name: string): string {
  return name || 'Management';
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

/* ─── BUG_318/BUG_320 — promotion side effects (single canonical writer) ───
 * 1. designation / branch / manager / grade are written back to the Employee
 *    row (resolved by title / name within the tenant);
 * 2. the revised CTC is saved through the shared compensation service
 *    (upsertCompensation — source 'promotion', effectiveFrom = the promotion
 *    effective date, note 'Promotion PRM-nnn'). Future-dated promotions stay
 *    inactive until the date (the lib closes the previous row when it starts).
 * Returns readable "applied" lines for the UI + audit. */
async function applyPromotionEffects(
  db: Record<string, any>,
  promo: Record<string, unknown>,
  requestNo: string,
  actorId: string | null,
): Promise<string[]> {
  const now = new Date();
  const empId = str(promo.employeeId);
  const applied: string[] = [];

  // Designation — resolve by title (first match wins)
  const toDesig = str(promo.toDesignation);
  if (toDesig && toDesig !== '—') {
    const desRows = await db.$queryRawUnsafe(
      `SELECT "id" FROM "Designation" WHERE "title" = $1 ORDER BY "createdAt" ASC LIMIT 1`, toDesig,
    ) as Array<{ id: string }>;
    if (desRows?.[0]?.id) {
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "designationId"=$1, "updatedAt"=$2 WHERE "id"=$3`, desRows[0].id, now, empId);
      applied.push(`designation → ${toDesig}`);
    }
  }

  // Department / branch / manager from details
  const details = parseDetails(promo.details);
  if (details.toBranch) {
    const brRows = await db.$queryRawUnsafe(
      `SELECT "id" FROM "Branch" WHERE "name" = $1 ORDER BY "createdAt" ASC LIMIT 1`, details.toBranch,
    ) as Array<{ id: string }>;
    if (brRows?.[0]?.id) {
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "branchId"=$1, "updatedAt"=$2 WHERE "id"=$3`, brRows[0].id, now, empId);
      applied.push(`branch → ${details.toBranch}`);
    }
  }
  if (details.toManagerName) {
    const mgrRows = await db.$queryRawUnsafe(
      `SELECT "id" FROM "Employee" WHERE ("firstName" || ' ' || "lastName") = $1 ORDER BY "createdAt" ASC LIMIT 1`, details.toManagerName,
    ) as Array<{ id: string }>;
    if (mgrRows?.[0]?.id) {
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "reportingManagerId"=$1, "updatedAt"=$2 WHERE "id"=$3`, mgrRows[0].id, now, empId);
      applied.push(`manager → ${details.toManagerName}`);
    }
  }

  // CTC — proposedCtc (runtime column) → details.revisedCtc → current + hike%.
  const currentSalary = num(promo.currentCtc) || num(promo.empSalary) || details.currentCtc || 0;
  const revised = num(promo.proposedCtc) ?? details.revisedCtc
    ?? (details.hikePercent && currentSalary > 0 ? Number((currentSalary * (1 + details.hikePercent / 100)).toFixed(2)) : null);
  if (revised !== null && revised > 0) {
    // BUG_318 — the REAL compensation row (EmployeeCompensation) + the legacy
    // Employee.salary sync handled inside the lib.
    const components = (() => {
      const n = parseComponents(promo.proposedComponents);
      if (n && n.length) return n;
      const d = parseComponents(details.proposedComponents);
      if (d && d.length) return d;
      return defaultComponentsFromCtc(revised);
    })();
    try {
      const eff = promo.effectiveDate ? new Date(promo.effectiveDate as string | Date) : new Date();
      await upsertCompensation(db as unknown as Parameters<typeof upsertCompensation>[0], {
        employeeId: empId,
        ctc: revised,
        components,
        effectiveFrom: isNaN(eff.getTime()) ? new Date() : eff,
        source: 'promotion',
        note: `Promotion ${requestNo || str(promo.requestNo) || ''}`.trim(),
        createdById: actorId,
      });
      applied.push(`CTC → ₹${Math.round(revised).toLocaleString('en-IN')}`);
    } catch (compErr) {
      // The compensation service failed — keep the legacy column in sync so
      // the screens still show the revised CTC.
      console.warn('[promotion] upsertCompensation failed, legacy salary sync only:', compErr instanceof Error ? compErr.message : compErr);
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "salary"=$1, "updatedAt"=$2 WHERE "id"=$3`, revised, now, empId).catch(() => undefined);
      applied.push(`salary → ₹${Math.round(revised).toLocaleString('en-IN')} (legacy column)`);
    }
  }

  // Grade raw column (same lazily-added column the Transfer API writes)
  if (details.toLevel) {
    try {
      await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "grade" TEXT`);
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "grade"=$1, "updatedAt"=$2 WHERE "id"=$3`, details.toLevel, now, empId);
      applied.push(`level → ${details.toLevel}`);
    } catch { /* grade column unavailable */ }
  }

  return applied;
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
  const rendered = renderTemplate(body, {
    ...merged,
    fromLevel: fromLevelTxt,
    toLevel: toLevelTxt,
    salaryPara,
    compTable,
    toBranchLine,
    justification: merged.justification ? `<p>${String(merged.justification)}</p>` : '',
  });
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

/** BUG_319 — generate the letter, email it to the employee, create the
 *  'Promotion letter' in-app notification and return the delivery state. */
async function sendPromotionLetter(
  db: Record<string, any>,
  tenantId: string,
  promo: Record<string, unknown>,
  actorId: string | null,
  opts: { signatory?: string; justification?: string; responsibilities?: string; letterHtml?: string },
): Promise<{ emailSent: boolean; error: string | null; letterId: string | null; documentId: string | null; title: string }> {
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

    // In-app notification — title 'Promotion letter', links to the module.
    let inAppOk = false;
    if (emp?.userId) {
      try {
        const n = await createNotification({
          tenantId,
          userId: emp.userId,
          title: 'Promotion letter',
          message: `Your promotion letter${promo.requestNo ? ` (${str(promo.requestNo)})` : ''} — ${str(promo.fromDesignation) || '—'} → ${str(promo.toDesignation) || '—'}${effectiveDate ? `, effective ${effectiveDate}` : ''} — is available in your documents.`,
          type: 'info',
          category: 'workflow',
          link: '/employees/promotion',
        });
        inAppOk = !!n?.id;
      } catch (nErr) {
        console.warn('[promotion letter] in-app notification failed:', nErr instanceof Error ? nErr.message : nErr);
      }
    }

    // Email — same helper shape as the transfer notifications (sendEmail with
    // the tenant-branded wrapper). The letter itself is in Documents; the mail
    // carries the key facts + the announcement text.
    let emailSent = false;
    let error: string | null = null;
    if (emp?.email) {
      try {
        const html = await buildBrandedEmailForTenant(tenantId, {
          title: 'Promotion letter',
          bodyText: `Dear ${employeeName}, congratulations on your promotion from ${str(promo.fromDesignation) || '—'} to ${str(promo.toDesignation) || '—'}${effectiveDate ? `, effective ${effectiveDate}` : ''}. Your promotion letter is available in Employees > My documents.`,
        });
        const res = await sendEmail({
          to: emp.email,
          subject: `Promotion letter${promo.requestNo ? ` — ${str(promo.requestNo)}` : ''}`,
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

    if (!emailSent && !inAppOk) error = error || 'Letter stored, but the email and the in-app notification could not be delivered';
    return { emailSent, error, letterId: letter.id, documentId: letter.documentId, title: letter.title };
  } catch (e) {
    console.error('[promotion letter] generation failed:', e);
    return { emailSent: false, error: e instanceof Error ? e.message : 'Letter generation failed', letterId: null, documentId: null, title: 'Promotion Letter' };
  }
}
