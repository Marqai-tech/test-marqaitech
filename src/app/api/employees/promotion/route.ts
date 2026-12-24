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
};

function parseDetails(raw: unknown): Details {
  if (!raw) return {};
  if (typeof raw === 'object') return raw as Details;
  try {
    return JSON.parse(String(raw)) as Details;
  } catch {
    return {};
  }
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

    // The details column is lazily added (additive-only sync may have missed it).
    try {
      await db.$executeRawUnsafe(`ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "details" JSONB`);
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
      };
      let history: PromoRow[] = [];
      try {
        history = await db.promotion.findMany({
          where: { employeeId },
          orderBy: { effectiveDate: 'desc' },
          take: 25,
        }).catch(() => [] as PromoRow[]);
      } catch { /* Promotion table unavailable in this tenant DB */ }

      const currentSalary = num(emp.salary) || 0;
      const managerName = [str(emp.mgrFirst), str(emp.mgrLast)].filter(Boolean).join(' ') || null;

      return NextResponse.json({
        employee: {
          id: str(emp.id),
          code: str(emp.code),
          name: [str(emp.firstName), str(emp.lastName)].filter(Boolean).join(' '),
          designation: str(emp.designation) || null,
          level: emp.grade ? str(emp.grade) : levelLabel(emp.designationLevel),
          department: str(emp.department) || null,
          branch: str(emp.branch) || null,
          managerName,
          salary: currentSalary,
          salaryCurrency: str(emp.salaryCurrency) || 'INR',
          dateOfJoining: iso(emp.dateOfJoining) || iso(emp.createdAt),
          status: str(emp.employeeStatus) || str(emp.status) || 'active',
        },
        history: history.map((p) => {
          const det = parseDetails(p.details);
          return {
            id: p.id,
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
                e."firstName", e."lastName", e."employeeId" AS "code"
         FROM "Promotion" p
         LEFT JOIN "Employee" e ON e."id" = p."employeeId"
         ORDER BY p."createdAt" DESC
         LIMIT 8`,
      ) as Array<Record<string, unknown>>;
      pipeline = rawPipeline;
    } catch { /* Promotion table unavailable in this tenant DB */ }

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
      pipeline: pipeline.map((p) => {
        const det = parseDetails(p.details);
        return {
          id: str(p.id),
          employeeName: [str(p.firstName), str(p.lastName)].filter(Boolean).join(' ') || 'Unknown',
          code: str(p.code),
          fromDesignation: str(p.fromDesignation),
          toDesignation: str(p.toDesignation),
          hikePercent: det.hikePercent ?? null,
          status: str(p.status),
          effectiveDate: iso(p.effectiveDate),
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
      await db.$executeRawUnsafe(`ALTER TABLE "Promotion" ADD COLUMN IF NOT EXISTS "details" JSONB`);
    } catch { /* exists */ }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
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
    if (['resigned', 'terminated', 'exited'].includes(str(emp.employeeStatus || emp.status || '').toLowerCase())) {
      return NextResponse.json({ error: 'This employee has left the company — promotions are blocked' }, { status: 400, headers: corsHeaders() });
    }

    const currentSalary = num(emp.salary) || 0;
    const hikePercent = num(body.hikePercent);
    const revisedCtc = num(body.revisedCtc);
    const salaryChange = revisedCtc !== null && currentSalary > 0
      ? Number((revisedCtc - currentSalary).toFixed(2))
      : (hikePercent !== null && currentSalary > 0 ? Number(((currentSalary * hikePercent) / 100).toFixed(2)) : null);

    const fromManagerName = [str(emp.mgrFirst), str(emp.mgrLast)].filter(Boolean).join(' ') || null;
    const details: Details = {
      promotionType: str(body.promotionType) || 'Vertical (role + level)',
      toLevel: str(body.toLevel) || '',
      fromLevel: emp.grade ? str(emp.grade) : levelLabel(emp.designationLevel),
      toBranch: str(body.toBranch) || '',
      fromBranch: str(emp.branch) || '',
      toManagerName: str(body.toManagerName) || '',
      fromManagerName,
      hikePercent: hikePercent ?? undefined,
      currentCtc: currentSalary || undefined,
      revisedCtc: revisedCtc ?? undefined,
      probation: str(body.probation) || 'None',
      arrears: str(body.arrears) || 'Not applicable',
      justification: str(body.justification),
      responsibilities: str(body.responsibilities),
      rating: str(body.rating) || '',
    };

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

    await db.$executeRawUnsafe(
      `UPDATE "Promotion" SET "details" = $1::jsonb WHERE "id" = $2`,
      JSON.stringify(details),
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
          employeeId,
          fromDesignation: str(emp.designation),
          toDesignation,
          hikePercent,
          promotionType: details.promotionType,
        }),
        targetEmployeeId: employeeId,
        fieldName: 'promotion',
        newValue: toDesignation,
        approvalStatus: draft ? 'draft' : 'pending',
      });
    } catch { /* audit best-effort */ }

    return NextResponse.json({
      success: true,
      promotion: {
        id: created.id,
        status: draft ? 'draft' : 'pending',
        proposedBy: approver,
      },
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

    if (action === 'reject') {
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

    // ─── Approve — apply the record changes (mirrors Promotion-with-transfer) ───
    await db.$executeRawUnsafe(
      `UPDATE "Promotion" SET "status"='approved', "approvedBy"=$1, "approvedAt"=$2, "updatedAt"=$2 WHERE "id"=$3`,
      approverNameSafe(approver), now, id,
    );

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

    // Salary — revised CTC (details.revisedCtc) or current + hike%
    const currentSalary = num(promo.empSalary) || 0;
    const revised = details.revisedCtc ?? (details.hikePercent && currentSalary > 0
      ? Number((currentSalary * (1 + details.hikePercent / 100)).toFixed(2))
      : null);
    if (revised !== null && revised > 0) {
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "salary"=$1, "updatedAt"=$2 WHERE "id"=$3`, revised, now, empId);
      applied.push(`salary → ₹${Math.round(revised).toLocaleString('en-IN')}`);
    }

    // Grade raw column (same lazily-added column the Transfer API writes)
    if (details.toLevel) {
      try {
        await db.$executeRawUnsafe(`ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "grade" TEXT`);
        await db.$executeRawUnsafe(`UPDATE "Employee" SET "grade"=$1, "updatedAt"=$2 WHERE "id"=$3`, details.toLevel, now, empId);
        applied.push(`level → ${details.toLevel}`);
      } catch { /* grade column unavailable */ }
    }

    try {
      await writeAuditLog(db, {
        userId: auth.userId, action: 'PROMOTION_APPROVED', module: 'employees',
        details: JSON.stringify({ promotionId: id, applied }),
        targetEmployeeId: empId, fieldName: 'promotion', newValue: str(promo.toDesignation), approvalStatus: 'approved',
      });
    } catch { /* best-effort */ }

    return NextResponse.json({ success: true, action: 'approve', status: 'approved', applied }, { headers: corsHeaders() });
  } catch (err) {
    console.error('[promotion PATCH] failed:', err);
    return NextResponse.json({ error: 'Failed to update the promotion' }, { status: 500, headers: corsHeaders() });
  }
}

/** Small helper so raw SQL params always receive a string. */
function approverNameSafe(name: string): string {
  return name || 'Management';
}
