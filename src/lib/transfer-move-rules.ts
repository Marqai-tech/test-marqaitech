/**
 * Pure, client-safe designation/eligibility helpers for the Transfer and
 * Promotion pickers (split out of `transfer-policies.ts` — that module pulls
 * the leave workflow + email stack, which must never reach the browser
 * bundle; the Vercel build failed with "Can't resolve 'fs' / 'child_process'"
 * because the transfer page imported it from a client component).
 *
 * Everything here is dependency-free: both client pages and the server APIs
 * import it, and `transfer-policies.ts` re-exports these symbols so existing
 * server-side import paths keep working unchanged.
 */

/* ─── Designation level ↔ grade mapping (HRMS_BUG_572 / HRMS_BUG_588) ──────
 * The Designations master defines level as "1 = Junior · 2 = Mid · 3 = Senior
 * · 4+ = Manager" (Company → Designations form hint), and Company → Grades
 * derives the grade from that level through gradeCode/gradeName
 * (useCompanyData.ts). A HIGHER level number is therefore a HIGHER rung.
 * The same two pure helpers live here so the server routes and the client
 * pages share one mapping without importing the React hook module. */
export function designationGradeCode(level: number | null | undefined): string {
  const l = Number(level);
  if (!Number.isFinite(l)) return 'E1';
  if (l <= 1) return 'E1';
  if (l === 2) return 'E2';
  if (l === 3) return 'E3';
  if (l >= 4) return 'M1';
  return `L${l}`;
}

export function designationGradeName(level: number | null | undefined): string {
  const l = Number(level);
  if (!Number.isFinite(l)) return 'E1 - Junior';
  if (l <= 1) return 'E1 - Junior';
  if (l === 2) return 'E2 - Mid Level';
  if (l === 3) return 'E3 - Senior';
  if (l >= 4) return 'M1 - Manager';
  return `Level ${l}`;
}

/**
 * Comparable seniority rank of a master level — HIGHER means more senior.
 * The master's level Int already orders that way (1 = Junior … 4+ = Manager).
 * null/invalid → null (caller falls back to the keyword heuristic).
 */
export function designationLevelRank(level: number | null | undefined): number | null {
  const n = Number(level);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/* ─── BUG_317 / HRMS_BUG_572 — designation move filter (Transfer = lateral,
 * Promotion = up), shared by /employees/transfer and /employees/promotion:
 *   • lateral   — the SAME grade level only (a Junior Tester cannot move to
 *                 Senior Tester, which is a higher rung)
 *   • promotion — strictly HIGHER designations only (Junior Tester → Senior
 *                 Tester), judged on the master level (HRMS_BUG_572: the old
 *                 rule read "level 1 = top", the opposite of the master, so
 *                 the Promotion list was always empty).
 * When the master rows carry no level, a seniority-keyword score is used as
 * the fallback heuristic (trainee/intern/junior → assistant/executive →
 * senior/lead → principal/manager → head/director/chief/vp/president).
 * `preferDepartmentId` only orders the result (the employee's own department
 * first); it never hides a valid candidate. */
export interface MoveDesignation {
  title: string;
  level?: number | null;
  minSalary?: number | null;
  maxSalary?: number | null;
  departmentId?: string | null;
  departmentName?: string | null;
}

export type MoveKind = 'lateral' | 'promotion';

/** Rough seniority score (higher = more senior) for masters without levels. */
export function designationSeniorityScore(title: string): number {
  const t = String(title || '').toLowerCase();
  if (!t) return 0;
  if (/\b(intern|trainee|apprentice|entry)\b/.test(t)) return 0;
  if (/\b(junior|jr\.?|assistant|asst\.?|associate)\b/.test(t)) return 1;
  if (/\b(executive|officer|analyst|engineer|tester|developer|specialist)\b/.test(t)) return 2;
  if (/\b(senior|sr\.?|lead|principal)\b/.test(t)) return 3;
  if (/\b(supervisor|manager|consultant|architect)\b/.test(t)) return 4;
  if (/\b(head|director|vp|vice president|avp|general manager|gm)\b/.test(t)) return 5;
  if (/\b(chief|president|cxo|ceo|coo|cio|cto|cfo|md|managing director)\b/.test(t)) return 6;
  return 2;
}

/**
 * Filter the designation master for a transfer (lateral) or promotion (up) move.
 * `current` carries the employee's CURRENT designation title and numeric grade
 * level (from the Designation master — prefer the level whenever available).
 */
export function filterDesignationsForMove<T extends MoveDesignation>(
  all: T[],
  current: { title?: string | null; level?: number | null },
  mode: MoveKind,
  opts: { departmentId?: string | null; departmentName?: string | null } = {},
): T[] {
  const curTitle = String(current?.title || '').trim();
  const curRank = designationLevelRank(current?.level);
  const notSame = (d: T) => !curTitle || String(d.title).trim().toLowerCase() !== curTitle.toLowerCase();

  let list: T[];
  if (curRank !== null) {
    if (mode === 'lateral') {
      list = all.filter((d) => notSame(d) && designationLevelRank(d.level) === curRank);
    } else {
      // promotion — a HIGHER level number is a HIGHER rung (1 = Junior, 4+ = Manager)
      list = all.filter((d) => notSame(d) && (designationLevelRank(d.level) ?? -1) > curRank);
      list.sort((a, b) => (designationLevelRank(a.level) ?? 0) - (designationLevelRank(b.level) ?? 0));
    }
  } else {
    // No level on the current master row — seniority-keyword fallback.
    const curScore = designationSeniorityScore(curTitle);
    if (mode === 'lateral') {
      const sameBand = all.filter((d) => notSame(d) && designationSeniorityScore(d.title) === curScore);
      list = sameBand.length ? sameBand : all.filter((d) => notSame(d) && designationSeniorityScore(d.title) <= curScore);
    } else {
      const higher = all.filter((d) => notSame(d) && designationSeniorityScore(d.title) > curScore);
      list = higher.length ? higher : (curTitle ? [] : all.filter((d) => designationSeniorityScore(d.title) > 0));
      list.sort((a, b) => designationSeniorityScore(a.title) - designationSeniorityScore(b.title));
    }
  }

  // HRMS_BUG_588 — designations linked to the employee's own department come
  // first (the next rung is normally configured there); every other valid
  // candidate follows, so a cross-department ladder still works.
  const deptId = opts.departmentId ? String(opts.departmentId) : '';
  const deptName = (opts.departmentName || '').trim().toLowerCase();
  if (deptId || deptName) {
    const inDept = (d: T) => Boolean(
      (deptId && d.departmentId && String(d.departmentId) === deptId)
      || (deptName && d.departmentName && String(d.departmentName).trim().toLowerCase() === deptName),
    );
    list = [...list.filter(inDept), ...list.filter((d) => !inDept(d))];
  }
  return list;
}

/* ─── BUG_316 — active-employee gate for the Transfer / Promotion pickers ──
 * Client-side mirror of the server NOT EXISTS rule (see eligibleEmployees in
 * the transfer / promotion APIs): only active, joined, not-separated
 * employees may be moved or promoted. */
const SEPARATED_STATUSES = ['inactive', 'terminated', 'resigned', 'exited', 'relieved'];

export function isMoveEligibleEmployee(e: Record<string, unknown> | null | undefined): boolean {
  if (!e || typeof e !== 'object') return false;
  const status = String(e.status ?? '').toLowerCase();
  const empStatus = String(e.employeeStatus ?? '').toLowerCase();
  if (SEPARATED_STATUSES.includes(status) || SEPARATED_STATUSES.includes(empStatus)) return false;
  if (status && !['active', 'on_leave', 'working', 'probation'].includes(status)) return false;
  const doj = e.dateOfJoining ? new Date(String(e.dateOfJoining)) : null;
  if (doj && !isNaN(doj.getTime()) && doj.getTime() > Date.now()) return false;
  return true;
}

/**
 * BUG_520 — "Attendance cut-off": the date from which attendance is counted
 * under the new branch / attendance policy.
 *   'Effective date'        → the transfer date itself
 *   'End of payroll month'  → the 1st of the month after the effective date
 */
export function attendanceCutOffDate(cutOff: string | null | undefined, effectiveDate: string | null | undefined): { date: string; label: string } {
  const eff = new Date(String(effectiveDate || '').slice(0, 10) + 'T00:00:00');
  const base = isNaN(eff.getTime()) ? new Date() : eff;
  if (/payroll month/i.test(String(cutOff || ''))) {
    const d = new Date(base.getFullYear(), base.getMonth() + 1, 1);
    return { date: d.toISOString().slice(0, 10), label: 'End of payroll month' };
  }
  return { date: `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`, label: 'Effective date' };
}
