/**
 * Server-side designation move validation (HRMS_BUG_572 / HRMS_BUG_588).
 *
 * The Transfer and Promotion pickers already filter the Designations master on
 * the client (transfer-move-rules.ts), but a crafted request could still send
 * any designation id / title. This module re-applies the SAME business rule on
 * the server so the API refuses the move the UI would never offer:
 *
 *   • lateral (Transfer)   — the proposed designation must share the current
 *                            grade level (a Junior Tester cannot be transferred
 *                            into Senior Tester).
 *   • promotion             — the proposed designation must be on a HIGHER
 *                            grade level (Junior Tester → Senior Tester), judged
 *                            on the Designations master ("1 = Junior · 2 = Mid
 *                            · 3 = Senior · 4+ = Manager"). Same-level is allowed
 *                            only for the "Grade only (same role)" and
 *                            "Acting / interim role" promotion types; a lower
 *                            level is always refused.
 *   • both                  — the proposed designation must exist (active) in
 *                            the master, so the approval side effects can resolve
 *                            it; the employee's own department is preferred
 *                            when several rows share a title.
 */

import { designationLevelRank, designationSeniorityScore } from '@/lib/transfer-move-rules';

type RawDb = { $queryRawUnsafe: (sql: string, ...params: unknown[]) => Promise<unknown> };

export interface MasterDesignation {
  id: string;
  title: string;
  level: number | null;
  departmentId: string | null;
  departmentName: string | null;
}

export type MoveValidationMode = 'lateral' | 'promotion';

export interface DesignationMoveInput {
  mode: MoveValidationMode;
  /** Employee row context — the CURRENT assignment, read from the DB record. */
  currentDesignationId?: string | null;
  currentTitle?: string | null;
  employeeDepartmentId?: string | null;
  /** The proposed designation — the Transfer page sends the master id, the
   *  Promotion page sends the title. */
  proposedId?: string | null;
  proposedTitle?: string | null;
  /** Promotion type — same-level moves are allowed only for the grade-only /
   *  acting types. */
  promotionType?: string | null;
}

export interface DesignationMoveResult {
  ok: boolean;
  error?: string;
  fieldErrors?: Record<string, string>;
  current?: MasterDesignation | null;
  proposed?: MasterDesignation | null;
}

async function resolveByTitle(db: RawDb, title: string, preferDepartmentId: string | null): Promise<MasterDesignation | null> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT d."id", d."title", d."level", d."departmentId", dp."name" AS "departmentName"
       FROM "Designation" d
       LEFT JOIN "Department" dp ON dp."id" = d."departmentId"
      WHERE LOWER(TRIM(d."title")) = LOWER(TRIM($1)) AND (d."status" IS NULL OR d."status" = 'active')
      ORDER BY CASE WHEN d."departmentId" = $2 THEN 0 ELSE 1 END, d."createdAt" ASC
      LIMIT 1`,
    String(title || '').trim(), preferDepartmentId || '',
  ).catch(() => [])) as Array<Record<string, unknown>>;
  const r = rows?.[0];
  return r ? { id: String(r.id), title: String(r.title), level: r.level == null ? null : Number(r.level), departmentId: r.departmentId ? String(r.departmentId) : null, departmentName: r.departmentName ? String(r.departmentName) : null } : null;
}

async function resolveById(db: RawDb, id: string): Promise<MasterDesignation | null> {
  const rows = (await db.$queryRawUnsafe(
    `SELECT d."id", d."title", d."level", d."departmentId", dp."name" AS "departmentName"
       FROM "Designation" d
       LEFT JOIN "Department" dp ON dp."id" = d."departmentId"
      WHERE d."id" = $1 LIMIT 1`,
    String(id || '').trim(),
  ).catch(() => [])) as Array<Record<string, unknown>>;
  const r = rows?.[0];
  return r ? { id: String(r.id), title: String(r.title), level: r.level == null ? null : Number(r.level), departmentId: r.departmentId ? String(r.departmentId) : null, departmentName: r.departmentName ? String(r.departmentName) : null } : null;
}

/** Resolve a master designation by id first, then by title (department preferred). */
export async function resolveMasterDesignation(
  db: RawDb,
  ref: { id?: string | null; title?: string | null },
  preferDepartmentId: string | null = null,
): Promise<MasterDesignation | null> {
  if (ref.id) {
    const byId = await resolveById(db, ref.id);
    if (byId) return byId;
  }
  if (ref.title && String(ref.title).trim()) return resolveByTitle(db, ref.title, preferDepartmentId);
  return null;
}

/** Grade label for messages — "E3 - Senior (level 3)". */
function gradeText(d: MasterDesignation): string {
  return d.level !== null ? `${d.title} (level ${d.level})` : d.title;
}

/**
 * Validate a designation move. Returns ok=false with a user-facing error and a
 * per-field message for the forms (`designation`).
 */
export async function validateDesignationMove(db: RawDb, input: DesignationMoveInput): Promise<DesignationMoveResult> {
  const current = await resolveMasterDesignation(db, { id: input.currentDesignationId, title: input.currentTitle }, input.employeeDepartmentId);
  const proposed = await resolveMasterDesignation(db, { id: input.proposedId, title: input.proposedTitle }, input.employeeDepartmentId);

  if (!proposed) {
    const what = input.proposedId ? 'The selected designation no longer exists' : `"${String(input.proposedTitle || '').trim()}" is not in the Designations master`;
    const hint = input.mode === 'lateral'
      ? 'Select a designation from Company → Designations that shares the employee\'s current grade level.'
      : 'Select a higher designation from Company → Designations (add the next level there if it is missing).';
    const error = `${what}. ${hint}`;
    return { ok: false, error, fieldErrors: { designation: error }, current };
  }

  const curRank = current ? designationLevelRank(current.level) : null;
  const propRank = designationLevelRank(proposed.level);

  if (curRank !== null && propRank !== null) {
    const sameTitle = current && String(current.title).trim().toLowerCase() === String(proposed.title).trim().toLowerCase();
    if (input.mode === 'lateral') {
      if (!sameTitle && propRank !== curRank) {
        const error = `A transfer keeps the same grade level — ${gradeText(current!)} cannot move to ${gradeText(proposed)}. Use Promotion for a higher designation.`;
        return { ok: false, error, fieldErrors: { designation: error }, current, proposed };
      }
      return { ok: true, current, proposed };
    }
    // promotion
    if (propRank < curRank) {
      const error = `A promotion cannot move ${gradeText(current!)} down to ${gradeText(proposed)} — pick a designation on the same or a higher grade level.`;
      return { ok: false, error, fieldErrors: { designation: error }, current, proposed };
    }
    if (propRank === curRank && !sameTitle) {
      const type = String(input.promotionType || '').toLowerCase();
      const sameLevelAllowed = /grade only|acting|interim/.test(type);
      if (!sameLevelAllowed) {
        const error = `${gradeText(proposed)} is on the same grade level as ${gradeText(current!)} — pick a higher designation, or change the promotion type to "Grade only (same role)" or "Acting / interim role".`;
        return { ok: false, error, fieldErrors: { designation: error }, current, proposed };
      }
    }
    return { ok: true, current, proposed };
  }

  // No level information on the master rows — only refuse a clearly LOWER
  // promotion (seniority-keyword heuristic); never block a lateral move on it.
  if (input.mode === 'promotion' && current && input.proposedTitle
    && designationSeniorityScore(proposed.title) < designationSeniorityScore(current.title)) {
    const error = `${gradeText(proposed)} is a junior designation — a promotion cannot move ${gradeText(current)} down to it.`;
    return { ok: false, error, fieldErrors: { designation: error }, current, proposed };
  }
  return { ok: true, current, proposed };
}
