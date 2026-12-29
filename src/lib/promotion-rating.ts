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

/* ─── HRMS_BUG_299 — Ratings panel with several parameters ─────────────────
   The promotion is rated on a list of parameters (default: Behaviour, Attitude,
   Communication, Teamwork, Initiative, Quality of work — the list is editable:
   HR may add or drop parameters), each scored 1–5. The overall rating is the
   average of the parameter scores (rounded to the shared whole-point scale)
   unless HR overrides it explicitly. The result is stored in the promotion's
   details JSON as
     details.ratings = { parameters: [{ name: 'Behaviour', score: 4 }, …],
                         average: 4.2, overall: 4 }
   (+ `overridden: true` when HR set the overall rating) and details.rating /
   details.ratingLabel keep carrying the overall point so every existing reader
   (letter, My Approvals, pipeline) keeps working. */

export const DEFAULT_RATING_PARAMETERS = ['Behaviour', 'Attitude', 'Communication', 'Teamwork', 'Initiative', 'Quality of work'];

export type RatingParameter = { name: string; score: number | null };

export type RatingsResult = {
  /** The rated parameters in list order (score null = not rated). */
  parameters: RatingParameter[];
  /** Mean of the rated parameter scores (one decimal) — null when nothing is rated. */
  average: number | null;
  /** Whole-point overall rating: the HR override, else the rounded average. */
  overall: number | null;
  overridden: boolean;
};

export const RATING_PARAMETER_LIMIT = 20;
export const RATING_PARAMETER_NAME_MAX = 60;

/** Normalise a parameter name (trim, collapse spaces, cap length). */
export function cleanRatingParameterName(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, RATING_PARAMETER_NAME_MAX);
}

/** Strict score check for API/page input: an integer 1–5 (number or numeric string) else null. */
export function parseRatingScore(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const s = typeof v === 'string' ? v.trim() : v;
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isInteger(n)) return null;
  return n >= 1 && n <= RATING_MAX ? n : null;
}

/** Parameter list from a stored details.ratings (array of {name, score} or a legacy {name: score} map). */
export function ratingParametersFrom(raw: unknown): RatingParameter[] {
  const src = (raw && typeof raw === 'object' ? raw : {}) as { parameters?: unknown };
  const p = src.parameters;
  if (Array.isArray(p)) {
    return p.map((item) => {
      const o = (item && typeof item === 'object' ? item : {}) as { name?: unknown; score?: unknown };
      return { name: cleanRatingParameterName(o.name), score: parseRating(o.score) };
    }).filter((x) => x.name);
  }
  if (p && typeof p === 'object') {
    return Object.entries(p as Record<string, unknown>).map(([name, score]) => ({ name: cleanRatingParameterName(name), score: parseRating(score) })).filter((x) => x.name);
  }
  return [];
}

/** Read a stored details.ratings object (tolerant: strings, missing keys, legacy map). */
export function normalizeRatings(raw: unknown): RatingsResult {
  const src = (raw && typeof raw === 'object' ? raw : {}) as { parameters?: unknown; overall?: unknown; average?: unknown; overridden?: unknown };
  const stored = ratingParametersFrom(src);
  const parameters: RatingParameter[] = stored.length ? stored : DEFAULT_RATING_PARAMETERS.map((name) => ({ name, score: null }));
  return {
    parameters,
    average: src.average !== null && src.average !== undefined && src.average !== '' && Number.isFinite(Number(src.average)) ? Number(Number(src.average).toFixed(1)) : ratingsAverage(parameters),
    overall: parseRatingScore(src.overall),
    overridden: src.overridden === true,
  };
}

/** Mean (one decimal) of the rated parameter scores; null when none is rated. */
export function ratingsAverage(parameters: RatingParameter[]): number | null {
  const values = (parameters || []).map((p) => parseRatingScore(p?.score)).filter((v): v is number => v !== null);
  if (!values.length) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(1));
}

/** Whole-point rating for a decimal average (4.7 → 5, 4.2 → 4) — null without an average. */
export function overallFromAverage(average: number | null): number | null {
  return average === null ? null : parseRatingScore(Math.round(average));
}

/**
 * Build the ratings result from untrusted input (page payload / API body):
 *   ratings = { parameters: [{ name, score }] | { name: score }, overall?: 1–5 }
 * `parameters` is the editable list — its names/order are kept as sent (added
 * parameters included, dropped defaults stay dropped). Scores must be whole
 * numbers 1–5 or empty; `overall` is the optional HR override. The first
 * problem found is returned as `error`.
 */
export function readRatingsInput(input: unknown, required: boolean): { result: RatingsResult; error: string | null } {
  const src = (input && typeof input === 'object' ? input : {}) as { parameters?: unknown; overall?: unknown };
  const empty: RatingsResult = { parameters: [], average: null, overall: null, overridden: false };
  const fail = (parameters: RatingParameter[], error: string) => ({ result: { ...empty, parameters }, error });
  // 1. the parameter list as sent — [{ name, score }] (editable list, order kept) or a { name: score } map
  let list: Array<{ name: string; score: unknown }> = [];
  if (src.parameters === undefined || src.parameters === null || (Array.isArray(src.parameters) && !src.parameters.length)) {
    list = DEFAULT_RATING_PARAMETERS.map((name) => ({ name, score: null }));
  } else if (Array.isArray(src.parameters)) {
    if (src.parameters.length > RATING_PARAMETER_LIMIT) return fail([], `At most ${RATING_PARAMETER_LIMIT} rating parameters are allowed`);
    list = src.parameters.map((item) => {
      const o = (item && typeof item === 'object' ? item : {}) as { name?: unknown; score?: unknown };
      return { name: cleanRatingParameterName(o.name), score: o.score };
    });
  } else if (typeof src.parameters === 'object') {
    list = Object.entries(src.parameters as Record<string, unknown>).map(([name, score]) => ({ name: cleanRatingParameterName(name), score }));
  } else {
    return fail([], 'Ratings must be a list of parameters with 1–5 scores');
  }
  // 2. validate names + scores (whole number 1–5 or empty)
  const parameters: RatingParameter[] = [];
  for (const item of list) {
    if (!item.name) return fail([], 'Every rating parameter needs a name');
    if (parameters.some((p) => p.name.toLowerCase() === item.name.toLowerCase())) return fail([], `Rating parameter "${item.name}" is listed twice`);
    const emptyScore = item.score === undefined || item.score === null || item.score === '';
    const score = emptyScore ? null : parseRatingScore(item.score);
    if (!emptyScore && score === null) return fail([], `Rating for "${item.name}" must be a whole number from 1 to 5`);
    parameters.push({ name: item.name, score });
  }
  if (required && parameters.some((p) => p.score === null)) {
    const missing = parameters.filter((p) => p.score === null).map((p) => p.name);
    return fail(parameters, `Rate every parameter before submitting (missing: ${missing.join(', ')})`);
  }
  // 3. overall = HR override (optional whole number 1–5) else the rounded average
  const overrideGiven = src.overall !== undefined && src.overall !== null && src.overall !== '';
  const override = overrideGiven ? parseRatingScore(src.overall) : null;
  if (overrideGiven && override === null) return fail(parameters, 'Overall rating must be a whole number from 1 to 5');
  const average = ratingsAverage(parameters);
  return { result: { parameters, average, overall: override ?? overallFromAverage(average), overridden: override !== null }, error: null };
}

/** Payload shape persisted in details.ratings (parameters as [{ name, score }]). */
export function ratingsForStorage(r: RatingsResult | null): RatingsResult | null {
  if (!r) return null;
  return { parameters: r.parameters.map((p) => ({ name: p.name, score: p.score })), average: r.average, overall: r.overall, overridden: r.overridden };
}

/** One display line per parameter: 'Behaviour: ★★★★☆ Excellent (4/5)'. */
export function ratingParameterLines(r: RatingsResult | null): string[] {
  if (!r) return [];
  return r.parameters.map((p) => `${p.name}: ${p.score === null ? 'Not rated' : `${ratingStars(p.score)} ${RATING_LABELS[p.score]} (${p.score}/${RATING_MAX})`}`);
}

/** 'Overall: ★★★★☆ Excellent (4/5) · average 4.2 · set by HR'. */
export function ratingOverallLine(r: RatingsResult | null): string {
  if (!r || r.overall === null) return '';
  const parts = [`Overall: ${ratingStars(r.overall)} ${RATING_LABELS[r.overall]} (${r.overall}/${RATING_MAX})`];
  if (r.average !== null) parts.push(`average ${r.average}`);
  if (r.overridden) parts.push('set by HR');
  return parts.join(' · ');
}
