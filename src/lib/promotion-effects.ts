/**
 * Promotion side effects — the single writer for "a promotion was approved"
 * (shared by the promotion API's in-page decision, the approval-engine hook
 * and the lazy sync on the promotion list load).
 *
 * HRMS_BUG_575 — when the configured Promotion approval chain completes from
 * My Approvals, the Promotion row must follow: status → approved / rejected,
 * the employee record + CTC updated, and the growth history entry written.
 * Previously only the in-page "approve" button applied anything, so a chain
 * approved entirely from My Approvals left the promotion 'pending' forever.
 *
 * HRMS_BUG_589 — every applied promotion writes an EmployeeGrowthEvent entry
 * (date, from → to, reason, approved by).
 */
import { defaultComponentsFromCtc, normalizeComponents, type CompensationComponent, upsertCompensation } from '@/lib/employee-compensation';
import { recordGrowthEvent } from '@/lib/growth-history';

/** Minimal raw-SQL db shape the effects need (Prisma client or any tenant handle). */
export type PromotionDb = {
  $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
  $executeRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown>;
  user?: { findUnique: (args: Record<string, unknown>) => Promise<unknown> };
};

export type PromotionDetails = {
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
  /** Performance rating for this promotion — whole number 1–5 (see promotion-rating.ts). */
  rating?: number;
  /** Canonical label of `rating` (Outstanding … Needs Improvement). */
  ratingLabel?: string;
  /** Optional HR remarks on the rating (shown in the letter and My Approvals). */
  ratingRemarks?: string;
  /** HRMS_BUG_299 — parameter ratings { parameters: [{ name, score }], average, overall, overridden? } (see promotion-rating.ts). */
  ratings?: { parameters?: unknown; average?: number | null; overall?: number | null; overridden?: boolean } | null;
  comments?: string;
  rejectedBy?: string;
  proposedComponents?: CompensationComponent[] | null;
  toDesignationId?: string;
  toDesignationLevel?: number;
  fromDesignationLevel?: number;
};

export function parsePromotionDetails(raw: unknown): PromotionDetails {
  if (!raw) return {};
  if (typeof raw === 'object') return raw as PromotionDetails;
  try {
    return JSON.parse(String(raw)) as PromotionDetails;
  } catch {
    return {};
  }
}

/** JSONB cells can arrive as strings (raw driver variance) — parse + normalise. */
export function parsePromotionComponents(raw: unknown): CompensationComponent[] | null {
  if (typeof raw === 'string') {
    try { return normalizeComponents(JSON.parse(raw)); } catch { return null; }
  }
  return normalizeComponents(raw);
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function actorDisplayName(db: PromotionDb, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  try {
    const u = (await db.user?.findUnique({ where: { id: userId }, select: { name: true, email: true } })) as { name?: string | null; email?: string | null } | null;
    return u?.name || u?.email || null;
  } catch {
    return null;
  }
}

/** The Promotion row as a plain record (runtime columns included). */
export async function loadPromotionRow(db: PromotionDb, id: string): Promise<Record<string, unknown> | null> {
  const rows = (await db.$queryRawUnsafe(`SELECT * FROM "Promotion" WHERE "id" = $1 LIMIT 1`, id).catch(() => [])) as Array<Record<string, unknown>>;
  return rows?.[0] || null;
}

/* ─── Side effects (single canonical writer) ───
 * 1. designation / branch / manager / grade are written back to the Employee
 *    row (the master row chosen at proposal time wins; else by title with the
 *    employee's department preferred);
 * 2. the revised CTC is saved through the shared compensation service
 *    (upsertCompensation — source 'promotion', effectiveFrom = the promotion
 *    effective date, note 'Promotion PRM-nnn'). Future-dated promotions stay
 *    inactive until the date (the lib closes the previous row when it starts).
 * Returns readable "applied" lines for the UI + audit. */
export async function applyPromotionEffects(
  db: PromotionDb,
  promo: Record<string, unknown>,
  requestNo: string,
  actorId: string | null,
  approvedByName?: string | null,
): Promise<string[]> {
  const now = new Date();
  const empId = str(promo.employeeId);
  const applied: string[] = [];
  const details = parsePromotionDetails(promo.details);

  // Designation — the master row chosen at proposal time (HRMS_BUG_588) wins;
  // else by title with the employee's own department preferred (several
  // departments may share a title), first created as the last resort.
  const toDesig = str(promo.toDesignation);
  if (toDesig && toDesig !== '—') {
    const desRows = details.toDesignationId
      ? (await db.$queryRawUnsafe(`SELECT "id" FROM "Designation" WHERE "id" = $1 LIMIT 1`, details.toDesignationId).catch(() => []) as Array<{ id: string }>)
      : (await db.$queryRawUnsafe(
        `SELECT d."id" FROM "Designation" d
           LEFT JOIN "Employee" e ON e."id" = $2
          WHERE LOWER(TRIM(d."title")) = LOWER(TRIM($1))
          ORDER BY CASE WHEN d."departmentId" = e."departmentId" THEN 0 ELSE 1 END, d."createdAt" ASC
          LIMIT 1`,
        toDesig, empId,
      ).catch(() => []) as Array<{ id: string }>);
    if (desRows?.[0]?.id) {
      await db.$executeRawUnsafe(`UPDATE "Employee" SET "designationId"=$1, "updatedAt"=$2 WHERE "id"=$3`, desRows[0].id, now, empId);
      applied.push(`designation → ${toDesig}`);
    }
  }

  // Department / branch / manager from details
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
    // The REAL compensation row (EmployeeCompensation) + the legacy
    // Employee.salary sync handled inside the lib.
    const components = (() => {
      const n = parsePromotionComponents(promo.proposedComponents);
      if (n && n.length) return n;
      const d = details.proposedComponents;
      if (d && d.length) return d;
      return defaultComponentsFromCtc(revised);
    })();
    try {
      const eff = promo.effectiveDate ? new Date(promo.effectiveDate as string | Date) : new Date();
      await upsertCompensation(db as unknown as PromotionDb & Parameters<typeof upsertCompensation>[0], {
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
      applied.push(`grade → ${details.toLevel}`);
    } catch { /* grade column unavailable */ }
  }

  // HRMS_BUG_589 — the growth-history entry for this promotion (date,
  // from → to, reason, approved by). Idempotent per promotion row.
  const sameDesignation = toDesig && str(promo.fromDesignation) && toDesig.trim().toLowerCase() === str(promo.fromDesignation).trim().toLowerCase();
  const fromLabel = `${str(promo.fromDesignation) || '—'}${details.fromLevel ? ` (${details.fromLevel})` : ''}`;
  const toLabel = `${toDesig || str(promo.toDesignation) || '—'}${details.toLevel ? ` (${details.toLevel})` : ''}`;
  const approver = approvedByName || str(promo.approvedBy) || null;
  await recordGrowthEvent(db, {
    employeeId: empId,
    eventType: sameDesignation && details.toLevel && details.toLevel !== details.fromLevel ? 'grade_change' : 'promotion',
    eventDate: (promo.effectiveDate as string | Date | null) || now,
    fromLabel,
    toLabel,
    reason: str(promo.reason) || details.justification || null,
    approvedBy: approver,
    sourceTable: 'promotion',
    sourceId: str(promo.id) || str(promo.requestNo),
    requestNo: str(promo.requestNo) || requestNo || null,
    createdBy: actorId,
  });

  return applied;
}

/** Mark the Promotion row rejected (legacy path and engine rejection share this). */
export async function markPromotionRejected(
  db: PromotionDb, id: string, approverName: string, comments?: string | null,
): Promise<void> {
  const now = new Date();
  const row = await loadPromotionRow(db, id);
  if (!row) return;
  const details = parsePromotionDetails(row.details);
  details.comments = comments || details.comments || '';
  details.rejectedBy = approverName || details.rejectedBy;
  await db.$executeRawUnsafe(
    `UPDATE "Promotion" SET "status"='rejected', "approvedBy"=$1, "approvedAt"=$2, "details"=$3::jsonb, "updatedAt"=$2 WHERE "id"=$4`,
    approverName || 'Management', now, JSON.stringify(details), id,
  );
}

/** Mark the Promotion row approved and apply every side effect (record, CTC, history). */
export async function approvePromotion(
  db: PromotionDb,
  promo: Record<string, unknown>,
  opts: { approverName: string; actorId: string | null; requestNo?: string },
): Promise<string[]> {
  const now = new Date();
  const id = str(promo.id);
  await db.$executeRawUnsafe(
    `UPDATE "Promotion" SET "status"='approved', "approvedBy"=$1, "approvedAt"=$2, "updatedAt"=$2 WHERE "id"=$3`,
    opts.approverName || 'Management', now, id,
  );
  return applyPromotionEffects(db, { ...promo, id, status: 'approved', approvedBy: opts.approverName }, opts.requestNo || str(promo.requestNo) || '', opts.actorId, opts.approverName);
}

/**
 * HRMS_BUG_575 — bring a Promotion row in line with its approval-engine request.
 * Called when a decision made from My Approvals completes the chain (engine
 * hook) and lazily from the promotion list load (self-heal). Never re-applies:
 * an already approved / rejected row is left untouched.
 */
export async function syncPromotionFromEngine(
  db: PromotionDb,
  tenantId: string,
  req: { requestType: string; refTable: string; refId: string; requestNo: string; status: string; steps?: Array<{ levelNo: number; status: string; decidedBy: string | null }> },
  actorUserId: string | null,
): Promise<{ applied: boolean; status: string | null }> {
  if (String(req.requestType) !== 'promotion' || String(req.refTable).toLowerCase() !== 'promotion') return { applied: false, status: null };
  const promo = await loadPromotionRow(db, req.refId);
  if (!promo) return { applied: false, status: null };
  const status = str(promo.status).toLowerCase();
  if (status === 'approved' || status === 'rejected') return { applied: false, status };
  if (req.status === 'rejected') {
    const who = (await actorDisplayName(db, actorUserId)) || 'Approval committee';
    await markPromotionRejected(db, req.refId, who, `Rejected in the approval workflow (${req.requestNo})`);
    await db.$executeRawUnsafe(`UPDATE "Promotion" SET "currentApprovalLevel" = $1, "updatedAt" = NOW() WHERE "id" = $2`, req.steps?.length || 0, req.refId).catch(() => undefined);
    return { applied: true, status: 'rejected' };
  }
  if (req.status !== 'approved') return { applied: false, status };

  // Last decided level → the final approver's display name.
  const decided = [...(req.steps || [])].filter((s) => s.status === 'approved').sort((a, b) => b.levelNo - a.levelNo);
  const finalApproverId = decided[0]?.decidedBy || actorUserId;
  const approverName = (await actorDisplayName(db, finalApproverId)) || str(promo.approvedBy) || 'Management';
  await approvePromotion(db, { ...promo, requestNo: str(promo.requestNo) || req.requestNo }, { approverName, actorId: finalApproverId || actorUserId, requestNo: req.requestNo });
  await db.$executeRawUnsafe(`UPDATE "Promotion" SET "currentApprovalLevel" = $1, "updatedAt" = NOW() WHERE "id" = $2`, req.steps?.length || 0, req.refId).catch(() => undefined);
  try {
    const { writeAuditLog } = await import('@/lib/employee-lifecycle');
    await writeAuditLog(db, {
      userId: finalApproverId || actorUserId, action: 'PROMOTION_APPROVED', module: 'employees',
      details: JSON.stringify({ promotionId: req.refId, requestNo: req.requestNo, via: 'approval-engine', finalApproverId }),
      targetEmployeeId: str(promo.employeeId), fieldName: 'promotion', newValue: str(promo.toDesignation), approvalStatus: 'approved',
    });
  } catch { /* best-effort */ }
  return { applied: true, status: 'approved' };
}
