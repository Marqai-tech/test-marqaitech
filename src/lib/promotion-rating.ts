/**
 * Performance rating for the Promotion module — pure, client-safe helpers.
 *
 * The Promotion page rates the employee for THIS promotion on the same 1–5
 * scale the Performance appraisals and the Probation review use
 * (PerformanceReview.rating / overallRating / comments.performanceRating),
 * so the "current rating" can be pre-filled from the latest appraisal and the
 * proposed rating can travel with the promotion (details JSON, approval chain,
 * letter, My Approvals).
 *
 * Everything here is dependency-free: the client page, the promotion API and
 * the My Approvals API import it alike.
 */

/** Label per rating point — 5 = Outstanding … 1 = Needs Improvement. */
export const RATING_LABELS: Record<number, string> = {
  5: 'Outstanding',
  4: 'Excellent',
  3: 'Good',
  2: 'Average',
  1: 'Needs Improvement',
};

export const RATING_MAX = 5;

/** Validate an untrusted rating value: a whole number 1–5 (floats such as an
 *  appraisal average 4.3 are rounded to the nearest point; '' / null / 0 /
 *  out-of-range / non-numeric → null). */
export function parseRating(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const s = typeof v === 'string' ? v.trim() : v;
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= 1 && r <= RATING_MAX ? r : null;
}

/** Canonical label of a 1–5 rating ('' for no rating). */
export function ratingLabel(v: unknown): string {
  const r = parseRating(v);
  return r === null ? '' : RATING_LABELS[r];
}

/** '★★★★☆' — filled stars for the rating, hollow for the rest. */
export function ratingStars(v: unknown): string {
  const r = parseRating(v);
  if (r === null) return '';
  return '★'.repeat(r) + '☆'.repeat(RATING_MAX - r);
}

/** 'Excellent (4/5)' — label + points, used by My Approvals and the pipeline. */
export function ratingSummary(v: unknown): string {
  const r = parseRating(v);
  if (r === null) return '';
  return `${RATING_LABELS[r]} (${r}/${RATING_MAX})`;
}

/** '★★★★☆ Excellent' — the letter line ("Performance rating: ★★★★☆ Excellent"). */
export function ratingStarsLabel(v: unknown): string {
  const r = parseRating(v);
  if (r === null) return '';
  return `${ratingStars(r)} ${RATING_LABELS[r]}`;
}

/** ASCII fallback of the stars for the jsPDF plain-text copy (the built-in
 *  Helvetica font cannot encode ★ / ☆). */
export function ratingStarsAscii(v: unknown): string {
  const r = parseRating(v);
  if (r === null) return '';
  return '*'.repeat(r) + '-'.repeat(RATING_MAX - r);
}

export type LatestRating = {
  /** Rounded 1–5 point (the appraisal average itself is kept in `raw`). */
  value: number;
  label: string;
  /** The appraisal's own figure (e.g. 4.3) when it was not a whole point. */
  raw: number;
  source: string;
  cycle: string | null;
  period: string | null;
  status: string | null;
  reviewDate: string | null;
};

/** Pick the latest usable rating out of PerformanceReview rows (probation
 *  reviews keep the final figure inside the comments JSON — same precedence as
 *  the Probation API: comments.performanceRating → overallRating → rating).
 *  Rows are expected newest-first; the first row with a rating wins. */
export function latestRatingFromReviews(
  rows: Array<Record<string, unknown>>,
  fmtDate: (v: unknown) => string | null = () => null,
): LatestRating | null {
  for (const row of rows || []) {
    let value = 0;
    if (typeof row.comments === 'string' && row.comments.trim().startsWith('{')) {
      try {
        const j = JSON.parse(row.comments) as { performanceRating?: unknown };
        value = Number(j.performanceRating);
      } catch { /* plain-text comment */ }
    }
    if (!(value > 0)) value = Number(row.overallRating);
    if (!(value > 0)) value = Number(row.rating);
    if (!(value > 0)) continue;
    // Only the shared 1–5 scale is understood; anything else is 'not recorded'.
    const point = parseRating(value);
    if (point === null) continue;
    const cycle = row.reviewCycle ? String(row.reviewCycle) : null;
    return {
      value: point,
      label: RATING_LABELS[point],
      raw: Number(value.toFixed(1)),
      source: cycle === 'Probation' ? 'Probation review' : 'Performance appraisal',
      cycle,
      period: row.reviewPeriod ? String(row.reviewPeriod) : null,
      status: row.status ? String(row.status) : null,
      reviewDate: fmtDate(row.reviewDate || row.createdAt),
    };
  }
  return null;
}
