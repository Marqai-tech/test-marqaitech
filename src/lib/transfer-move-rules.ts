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

/* ─── BUG_317 — designation move filter (Transfer = lateral, Promotion = up) ──
 * Shared by /employees/transfer and /employees/promotion:
 *   • lateral   — same grade LEVEL only (a Junior Tester can no longer move to
 *                 Senior Tester, which is a higher rung)
 *   • promotion — strictly HIGHER designations only. In the Designation master
 *                 a LOWER level number is a HIGHER rung (level 1 = top), which
 *                 matches the ladder the growth-path / promotion screens use.
 * When the master rows carry no level, a seniority-keyword score is used as the
 * fallback heuristic (trainee/intern/junior → assistant/executive → senior/lead
 * → principal/manager → head/director/chief/vp/president).
 */
export interface MoveDesignation {
  title: string;
  level?: number | null;
  minSalary?: number | null;
  maxSalary?: number | null;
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
): T[] {
  const curTitle = String(current?.title || '').trim();
  const curLevel = Number(current?.level);
  const hasLevel = Number.isFinite(curLevel) && curLevel > 0;
  const notSame = (d: T) => !curTitle || String(d.title).trim().toLowerCase() !== curTitle.toLowerCase();

  if (hasLevel) {
    if (mode === 'lateral') return all.filter((d) => notSame(d) && Number(d.level) === curLevel);
    // promotion — a lower level number is a higher rung (level 1 = top)
    return all.filter((d) => notSame(d) && Number.isFinite(Number(d.level)) && Number(d.level) > 0 && Number(d.level) < curLevel);
  }

  // No levels on the master — seniority-keyword fallback.
  const curScore = designationSeniorityScore(curTitle);
  if (mode === 'lateral') {
    // Same seniority band; never offer a known-higher title (HRMS_BUG_317).
    const sameBand = all.filter((d) => notSame(d) && designationSeniorityScore(d.title) === curScore);
    if (sameBand.length) return sameBand;
    // Nothing shares the band — at least strip every clearly-higher title.
    return all.filter((d) => notSame(d) && designationSeniorityScore(d.title) <= curScore);
  }
  const higher = all.filter((d) => notSame(d) && designationSeniorityScore(d.title) > curScore);
  if (higher.length) return higher;
  // Unknown current title (score 0): anything except trainee/junior grades.
  return curTitle ? [] : all.filter((d) => designationSeniorityScore(d.title) > 0);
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
