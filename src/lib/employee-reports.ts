/**
 * Employee Reports — pure report builders.
 *
 * `GET /api/employees/reports` (src/app/api/employees/reports/route.ts) only
 * FETCHES rows with parameterised SQL; every number shown on the Employees →
 * Reports page is derived here from those rows, so the maths is deterministic
 * and unit-testable without a database. This file has NO server imports — it is
 * also imported by the client page (types, period presets, export helpers).
 *
 * All calendar keys are `YYYY-MM-DD` strings compared lexicographically; dates
 * coming out of Postgres (`Date` objects, UTC midnight for calendar columns)
 * are normalised through `dateKeyOf()` once, up front.
 */

export const REPORT_TYPES = [
  'headcount', 'department', 'demographics', 'turnover', 'attrition',
  'joiners_leavers', 'probation', 'login_activity',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export function isReportType(v: unknown): v is ReportType {
  return typeof v === 'string' && (REPORT_TYPES as readonly string[]).includes(v);
}

export const REPORT_META: Record<ReportType, { title: string; description: string; icon: string }> = {
  headcount: { title: 'Headcount Report', description: 'Current employee headcount by department, branch, and designation', icon: 'users' },
  department: { title: 'Department Analytics', description: 'Department-wise distribution, managers, average tenure, joiners and leavers', icon: 'chart' },
  demographics: { title: 'Demographics Report', description: 'Employee demographics including age, gender, tenure and marital status', icon: 'users' },
  turnover: { title: 'Turnover Analysis', description: 'Leavers and monthly turnover rate by reason, department and exit type', icon: 'trend' },
  attrition: { title: 'Attrition Report', description: 'Attrition rate, voluntary vs involuntary exits, early exits and retention', icon: 'userMinus' },
  joiners_leavers: { title: 'Joiners & Leavers', description: 'Monthly joiners vs leavers comparison with net gain/loss', icon: 'rejoin' },
  probation: { title: 'Probation Report', description: 'Employees on probation, end dates, days remaining and review status', icon: 'clock' },
  login_activity: { title: 'Login Activity', description: 'Employee login recency, last access times, and account security status', icon: 'shield' },
};

// ─── Calendar helpers (UTC date keys) ────────────────────────────────────────
export const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function toKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** Normalise a DB value (Date | ISO string | number) into a Date, or null. */
export function parseDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function dateKeyOf(v: unknown): string | null {
  const d = parseDate(v);
  return d ? toKey(d) : null;
}

export function isValidKey(k: unknown): k is string {
  if (typeof k !== 'string' || !KEY_RE.test(k)) return false;
  return !Number.isNaN(new Date(`${k}T00:00:00Z`).getTime());
}

export function keyToDate(k: string): Date {
  return new Date(`${k}T00:00:00Z`);
}

/** Calendar date in IST (the app's business timezone) for "today". */
export function todayIst(now: Date = new Date()): string {
  return toKey(new Date(now.getTime() + 5.5 * 3_600_000));
}

export function daysBetween(a: string, b: string): number {
  return Math.round((keyToDate(b).getTime() - keyToDate(a).getTime()) / DAY_MS);
}

export function addDaysKey(k: string, n: number): string {
  const d = keyToDate(k);
  d.setUTCDate(d.getUTCDate() + n);
  return toKey(d);
}

export function monthStartKey(k: string): string {
  return `${k.slice(0, 7)}-01`;
}

/** Last calendar day of the month containing `k`. */
export function monthEndKey(k: string): string {
  const y = Number(k.slice(0, 4));
  const m = Number(k.slice(5, 7));
  return toKey(new Date(Date.UTC(y, m, 0)));
}

/** Same day-of-month `n` months away, clamped to the target month's length. */
export function addMonthsKey(k: string, n: number): string {
  const y = Number(k.slice(0, 4));
  const m = Number(k.slice(5, 7));
  const d = Number(k.slice(8, 10));
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return toKey(target);
}

export function monthLabel(monthKey: string): string {
  const y = Number(monthKey.slice(0, 4));
  const m = Number(monthKey.slice(5, 7));
  return `${MONTHS[m - 1] || '?'} ${String(y).slice(2)}`;
}

export function fmtKey(k: string | null | undefined): string {
  if (!k || !isValidKey(k)) return '—';
  const d = Number(k.slice(8, 10));
  const m = Number(k.slice(5, 7));
  return `${d} ${MONTHS[m - 1]} ${k.slice(0, 4)}`;
}

export function fmtRange(from: string, to: string): string {
  return `${fmtKey(from)} → ${fmtKey(to)}`;
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Percentage with one decimal, 0 when the denominator is 0 (divide-by-zero guard). */
export function pct(part: number, whole: number): number {
  return whole > 0 ? round1((part / whole) * 100) : 0;
}

// ─── Period presets & month buckets ──────────────────────────────────────────
export type PeriodPreset = 'this_month' | 'last_month' | 'this_quarter' | 'this_year' | 'custom';

export interface ReportPeriod {
  from: string;
  to: string;
  label: string;
}

export const PERIOD_OPTIONS: Array<[PeriodPreset, string]> = [
  ['this_month', 'This Month'],
  ['last_month', 'Last Month'],
  ['this_quarter', 'This Quarter'],
  ['this_year', 'This Year'],
  ['custom', 'Custom range'],
];

/** Default window when the client sends no dates: the last 6 months ending today. */
export function defaultPeriod(now: Date = new Date()): ReportPeriod {
  const today = todayIst(now);
  const from = monthStartKey(addMonthsKey(today, -5));
  return { from, to: today, label: `Last 6 months · ${fmtRange(from, today)}` };
}

/**
 * Resolve the report window from query input. Invalid/missing dates fall back
 * to the default; a reversed range is swapped; the end is clamped to today
 * (nothing exists in the future).
 */
export function resolveReportPeriod(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined,
  now: Date = new Date(),
): ReportPeriod {
  const today = todayIst(now);
  let from = isValidKey(fromRaw) ? fromRaw : '';
  let to = isValidKey(toRaw) ? toRaw : '';
  if (!from || !to) return defaultPeriod(now);
  if (from > to) [from, to] = [to, from];
  if (to > today) to = today;
  if (from > to) from = to;
  return { from, to, label: `Custom · ${fmtRange(from, to)}` };
}

export function periodForPreset(
  preset: PeriodPreset,
  now: Date = new Date(),
  custom?: { from?: string | null; to?: string | null },
): ReportPeriod {
  const today = todayIst(now);
  switch (preset) {
    case 'custom': {
      const p = resolveReportPeriod(custom?.from, custom?.to, now);
      return { ...p, label: `Custom · ${fmtRange(p.from, p.to)}` };
    }
    case 'last_month': {
      const lm = addMonthsKey(today, -1);
      const from = monthStartKey(lm);
      const to = monthEndKey(lm);
      return { from, to, label: `Last month · ${fmtRange(from, to)}` };
    }
    case 'this_quarter': {
      const y = Number(today.slice(0, 4));
      const m = Number(today.slice(5, 7));
      const qStart = Math.floor((m - 1) / 3) * 3 + 1;
      const from = `${y}-${String(qStart).padStart(2, '0')}-01`;
      return { from, to: today, label: `This quarter · ${fmtRange(from, today)}` };
    }
    case 'this_year': {
      const from = `${today.slice(0, 4)}-01-01`;
      return { from, to: today, label: `This year · ${fmtRange(from, today)}` };
    }
    case 'this_month':
    default: {
      const from = monthStartKey(today);
      return { from, to: today, label: `This month · ${fmtRange(from, today)}` };
    }
  }
}

export interface MonthBucket {
  /** YYYY-MM */
  key: string;
  /** e.g. `Jul 25` */
  label: string;
  start: string;
  end: string;
}

export const MAX_PERIOD_MONTHS = 36;

/** Every calendar month touched by [from, to], in order (handles year boundaries). */
export function monthBuckets(from: string, to: string): MonthBucket[] {
  const out: MonthBucket[] = [];
  let cursor = monthStartKey(from);
  const last = monthStartKey(to);
  while (cursor <= last && out.length < MAX_PERIOD_MONTHS) {
    out.push({ key: cursor.slice(0, 7), label: monthLabel(cursor.slice(0, 7)), start: cursor, end: monthEndKey(cursor) });
    cursor = monthStartKey(addMonthsKey(cursor, 1));
  }
  return out;
}

// ─── Raw row shapes (what the route's SQL returns) ───────────────────────────
export interface EmployeeRow {
  id: string;
  employeeId: string | null;
  firstName: string | null;
  lastName: string | null;
  status: string | null;
  employeeStatus: string | null;
  lifecycleStatus: string | null;
  dateOfJoining: unknown;
  dateOfBirth: unknown;
  gender: string | null;
  maritalStatus: string | null;
  departmentId: string | null;
  branchId: string | null;
  designationId: string | null;
  reportingManagerId: string | null;
  userId: string | null;
  updatedAt: unknown;
  /** Only present when the tenant's Employee table has these columns. */
  probationEndDate?: unknown;
  probationDays?: unknown;
}

export interface ExitRecordRow {
  employeeId: string;
  status: string | null;
  date: unknown;
  lastWorkingDate: unknown;
  reasonCategory: string | null;
  terminationType?: string | null;
}

export interface ProbationReviewRow {
  employeeId: string;
  status: string | null;
  /** Probation reviews keep their form (start, period, extension, decision) as JSON here. */
  comments: string | null;
  reviewDate: unknown;
  updatedAt: unknown;
  createdAt: unknown;
}

export interface UserRow {
  id: string;
  lastLogin: unknown;
  mustChangePassword: boolean | null;
  status: string | null;
  role: string | null;
}

export interface NameRow {
  id: string;
  name: string | null;
}

export interface ReportSource {
  employees: EmployeeRow[];
  departments: NameRow[];
  branches: NameRow[];
  designations: NameRow[];
  resignations: ExitRecordRow[];
  terminations: ExitRecordRow[];
  probationReviews: ProbationReviewRow[];
  users: UserRow[];
}

// ─── Payload shapes ──────────────────────────────────────────────────────────
export type CellValue = string | number | null;

export interface ReportColumn {
  key: string;
  label: string;
  align?: 'left' | 'right' | 'center';
  format?: 'text' | 'number' | 'percent' | 'years' | 'days' | 'date' | 'status';
}

export interface BreakdownSection {
  key: string;
  title: string;
  columns: ReportColumn[];
  rows: Array<Record<string, CellValue>>;
  /** Set for single-count sections so the page can draw proportional bars. */
  barKey?: string;
}

export interface SeriesPoint {
  label: string;
  a: number;
  b: number;
  /** Optional third value (e.g. net joiners − leavers) shown under the bars. */
  net?: number;
}

export interface ReportPayload {
  type: ReportType;
  from: string;
  to: string;
  periodLabel: string;
  generatedAt: string;
  filters: { departmentId: string | null; branchId: string | null };
  summary: Record<string, number | string>;
  columns: ReportColumn[];
  rows: Array<Record<string, CellValue>>;
  series?: SeriesPoint[];
  seriesLabels?: { a: string; b: string };
  seriesKind?: 'pair' | 'single';
  breakdown?: BreakdownSection[];
  notes: string[];
}

export interface BuildOptions {
  generatedAt: string;
  filters: { departmentId: string | null; branchId: string | null };
  /** "Today" as a YYYY-MM-DD key (IST calendar date). */
  today: string;
  /** Probation & Notice setting — fallback probation length in months. */
  probationMonths: number;
}

// ─── Shared classification ───────────────────────────────────────────────────
const EXITED_RECORD_STATUSES = new Set(['terminated', 'resigned', 'relieved', 'inactive']);

export function fullName(e: { firstName?: string | null; lastName?: string | null }): string {
  return `${e.firstName || ''} ${e.lastName || ''}`.trim() || 'Unknown';
}

/**
 * Employed right now: record active / on leave, lifecycle not exited, and the
 * joining date has arrived (future-dated hires are not headcount yet — same
 * rule as the Probation tracker's "joined only" filter).
 */
export function isCurrentlyEmployed(e: EmployeeRow, today?: string): boolean {
  if (e.status !== 'active' && e.status !== 'on_leave') return false;
  if (e.lifecycleStatus === 'exited') return false;
  if (today) {
    const doj = dateKeyOf(e.dateOfJoining);
    if (doj && doj > today) return false;
  }
  return true;
}

export function isOnProbation(e: EmployeeRow): boolean {
  return (e.employeeStatus || '').toLowerCase() === 'probation';
}

function inWindow(key: string | null | undefined, from: string, to: string): boolean {
  return !!key && key >= from && key <= to;
}

function nameMap(rows: NameRow[]): Map<string, string> {
  return new Map(rows.map((r) => [r.id, r.name || 'Unnamed']));
}

export function normaliseLabel(v: string | null | undefined, fallback: string): string {
  const s = (v || '').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : fallback;
}

export interface ExitEvent {
  employeeId: string;
  date: string;
  /** 'record' = inferred from an exited Employee row without a Termination/Resignation record. */
  kind: 'resignation' | 'termination' | 'record';
  reason: string | null;
  voluntary: boolean;
}

const RESIGNATION_EXIT_STATUSES = new Set(['approved', 'notice_period', 'completed']);
const TERMINATION_EXIT_STATUSES = new Set(['approved', 'completed']);

/**
 * Leavers = resignations with lastWorkingDate (fallback resignationDate) in
 * the window AND status in approved / notice_period / completed, plus
 * terminations with lastWorkingDate / terminationDate in the window AND status
 * approved / completed. An employee with both records is counted once
 * (earliest date).
 */
export function collectExits(resignations: ExitRecordRow[], terminations: ExitRecordRow[]): ExitEvent[] {
  const byEmployee = new Map<string, ExitEvent>();
  const add = (ev: ExitEvent) => {
    const prev = byEmployee.get(ev.employeeId);
    if (!prev || ev.date < prev.date) byEmployee.set(ev.employeeId, ev);
  };
  for (const r of resignations) {
    if (!r.employeeId || !RESIGNATION_EXIT_STATUSES.has(r.status || '')) continue;
    const date = dateKeyOf(r.lastWorkingDate) || dateKeyOf(r.date);
    if (!date) continue;
    add({ employeeId: r.employeeId, date, kind: 'resignation', reason: r.reasonCategory || null, voluntary: true });
  }
  for (const t of terminations) {
    if (!t.employeeId || !TERMINATION_EXIT_STATUSES.has(t.status || '')) continue;
    const date = dateKeyOf(t.lastWorkingDate) || dateKeyOf(t.date);
    if (!date) continue;
    add({ employeeId: t.employeeId, date, kind: 'termination', reason: t.reasonCategory || null, voluntary: false });
  }
  return Array.from(byEmployee.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Exit date per employee: the Termination/Resignation record when present;
 * otherwise (imported / manually set exited records) the last update of the
 * Employee row. Those estimated exits are returned as `inferred` events (kind
 * 'record', reason unknown) so leaver counts stay consistent with the
 * headcount series, and `approximated` lets the report disclose the estimate.
 */
export function exitDatesByEmployee(
  employees: EmployeeRow[],
  exits: ExitEvent[],
): { map: Map<string, string>; approximated: number; inferred: ExitEvent[] } {
  const map = new Map<string, string>();
  for (const ev of exits) if (!map.has(ev.employeeId) || ev.date < (map.get(ev.employeeId) as string)) map.set(ev.employeeId, ev.date);
  const inferred: ExitEvent[] = [];
  for (const e of employees) {
    if (map.has(e.id)) continue;
    if (isCurrentlyEmployed(e) || !EXITED_RECORD_STATUSES.has(e.status || '')) continue;
    const doj = dateKeyOf(e.dateOfJoining);
    const upd = dateKeyOf(e.updatedAt);
    if (upd && (!doj || upd >= doj)) {
      map.set(e.id, upd);
      inferred.push({
        employeeId: e.id,
        date: upd,
        kind: 'record',
        reason: null,
        voluntary: e.status === 'resigned' || e.status === 'relieved',
      });
    }
  }
  return { map, approximated: inferred.length, inferred };
}

/** Headcount on the evening of `dateKey`: joined on/before it and not yet exited. */
export function headcountAt(employees: EmployeeRow[], exitMap: Map<string, string>, dateKey: string): number {
  let n = 0;
  for (const e of employees) {
    const doj = dateKeyOf(e.dateOfJoining);
    if (!doj || doj > dateKey) continue;
    const exit = exitMap.get(e.id);
    if (exit && exit <= dateKey) continue;
    n += 1;
  }
  return n;
}

/** Turnover rate = leavers / ((headcount at start + headcount at end) / 2) × 100. */
export function turnoverRate(leavers: number, headcountStart: number, headcountEnd: number): number {
  const avg = (headcountStart + headcountEnd) / 2;
  return avg > 0 ? round1((leavers / avg) * 100) : 0;
}

interface DimRow {
  id: string;
  label: string;
  headcount: number;
  active: number;
  share: number;
}

/** Current employees grouped by a nullable FK (department / branch / designation). */
function byDimension(
  employees: EmployeeRow[],
  pick: (e: EmployeeRow) => string | null,
  names: Map<string, string>,
  opts: { includeEmpty?: boolean; top?: number; unassignedLabel?: string; today?: string } = {},
): DimRow[] {
  const rows = new Map<string, DimRow>();
  const get = (id: string, label: string): DimRow => {
    let r = rows.get(id);
    if (!r) {
      r = { id, label, headcount: 0, active: 0, share: 0 };
      rows.set(id, r);
    }
    return r;
  };
  if (opts.includeEmpty) for (const [id, label] of names) get(id, label);
  let total = 0;
  for (const e of employees) {
    if (!isCurrentlyEmployed(e, opts.today)) continue;
    const fk = pick(e);
    const id = fk || '__unassigned';
    const label = fk ? names.get(fk) || 'Unmapped' : opts.unassignedLabel || 'Not assigned';
    const r = get(id, label);
    r.headcount += 1;
    if (e.status === 'active') r.active += 1;
    total += 1;
  }
  let list = Array.from(rows.values()).sort((a, b) => b.headcount - a.headcount || a.label.localeCompare(b.label));
  if (opts.top && list.length > opts.top) {
    const head = list.slice(0, opts.top);
    const rest = list.slice(opts.top);
    head.push({
      id: '__others',
      label: `Other (${rest.length})`,
      headcount: rest.reduce((s, r) => s + r.headcount, 0),
      active: rest.reduce((s, r) => s + r.active, 0),
      share: 0,
    });
    list = head;
  }
  for (const r of list) r.share = pct(r.headcount, total);
  return list;
}

const DIM_COLUMNS: ReportColumn[] = [
  { key: 'label', label: 'Name' },
  { key: 'headcount', label: 'Headcount', align: 'right', format: 'number' },
  { key: 'active', label: 'Active', align: 'right', format: 'number' },
  { key: 'share', label: 'Share', align: 'right', format: 'percent' },
];

function dimSection(key: string, title: string, firstCol: string, rows: DimRow[]): BreakdownSection {
  return {
    key,
    title,
    columns: DIM_COLUMNS.map((c) => (c.key === 'label' ? { ...c, label: firstCol } : c)),
    rows: rows.map((r) => ({ label: r.label, headcount: r.headcount, active: r.active, share: r.share })),
    barKey: 'headcount',
  };
}

const COUNT_COLUMNS: ReportColumn[] = [
  { key: 'label', label: 'Category' },
  { key: 'count', label: 'Employees', align: 'right', format: 'number' },
  { key: 'share', label: 'Share', align: 'right', format: 'percent' },
];

function countColumns(label: string): ReportColumn[] {
  return COUNT_COLUMNS.map((c) => (c.key === 'label' ? { ...c, label } : c));
}

/** Count items per bucket, keeping the given `order`, with shares of `total`. */
function bucketRows<T>(items: T[], bucketOf: (t: T) => string, order: readonly string[], total: number): Array<Record<string, CellValue>> {
  const counts = new Map<string, number>();
  for (const it of items) {
    const b = bucketOf(it);
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  return order
    .filter((b) => counts.has(b))
    .map((b) => ({ label: b, count: counts.get(b) || 0, share: pct(counts.get(b) || 0, total) }));
}

function tenureYears(dojKey: string | null, today: string): number | null {
  return dojKey && dojKey <= today ? daysBetween(dojKey, today) / 365.25 : null;
}

function avg(values: number[]): number {
  return values.length ? round1(values.reduce((s, v) => s + v, 0) / values.length) : 0;
}

/** Parse the probation form JSON that the Probation module stores in `comments`. */
export function parseProbationMeta(comments: string | null | undefined): Record<string, unknown> {
  if (!comments || typeof comments !== 'string') return {};
  const s = comments.trim();
  if (!s.startsWith('{')) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface ProbationEndInput {
  dateOfJoining: string | null;
  probationEndDate?: string | null;
  probationDays?: number | null;
  reviewMeta?: Record<string, unknown>;
  fallbackMonths: number;
}

export interface ProbationEnd {
  date: string | null;
  source: 'column' | 'days' | 'review' | 'config' | 'none';
}

/**
 * Probation end date resolution order:
 *   1. Employee.probationEndDate column (when the tenant table has it)
 *   2. DOJ + Employee.probationDays days (when the tenant table has it)
 *   3. the Probation review's period (probationStartDate + probationPeriod +
 *      extensionPeriod months) — the PerformanceReview record
 *   4. DOJ + the Probation & Notice setting (months)
 */
export function resolveProbationEnd(input: ProbationEndInput): ProbationEnd {
  if (isValidKey(input.probationEndDate)) return { date: input.probationEndDate, source: 'column' };
  const doj = isValidKey(input.dateOfJoining) ? input.dateOfJoining : null;
  if (!doj) return { date: null, source: 'none' };
  const days = typeof input.probationDays === 'number' && input.probationDays > 0 ? input.probationDays : null;
  if (days) return { date: addDaysKey(doj, days), source: 'days' };
  const meta = input.reviewMeta || {};
  const start = isValidKey(meta.probationStartDate) ? meta.probationStartDate : null;
  const months = Number(meta.probationPeriod);
  const ext = Number(meta.extensionPeriod) || 0;
  if (start && Number.isFinite(months) && months > 0) return { date: addMonthsKey(start, months + ext), source: 'review' };
  return { date: addMonthsKey(doj, Math.max(1, input.fallbackMonths || 6)), source: 'config' };
}

export const PROBATION_DECISION_LABELS: Record<string, string> = {
  confirm: 'Confirmed',
  confirmed: 'Confirmed',
  extend: 'Extended',
  extended: 'Extended',
  terminate: 'Terminated',
  terminated: 'Terminated',
};

export function probationReviewStatus(review: ProbationReviewRow | undefined, meta: Record<string, unknown>): string {
  if (!review) return 'Not created';
  const decision = String(meta.decision || '').toLowerCase();
  if (PROBATION_DECISION_LABELS[decision]) return PROBATION_DECISION_LABELS[decision];
  const st = (review.status || '').toLowerCase();
  if (!st) return 'Not created';
  return st.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

export const LOGIN_BUCKETS = ['Never logged in', 'Active (last 7 days)', '8–30 days ago', '31–90 days ago', 'Over 90 days ago'] as const;
export type LoginBucket = (typeof LOGIN_BUCKETS)[number];

export function loginBucket(lastLoginKey: string | null, today: string): LoginBucket {
  if (!lastLoginKey) return 'Never logged in';
  const d = daysBetween(lastLoginKey, today);
  if (d <= 7) return 'Active (last 7 days)';
  if (d <= 30) return '8–30 days ago';
  if (d <= 90) return '31–90 days ago';
  return 'Over 90 days ago';
}

// ─── Report builders ─────────────────────────────────────────────────────────
interface Ctx {
  src: ReportSource;
  period: ReportPeriod;
  today: string;
  exits: ExitEvent[];
  exitMap: Map<string, string>;
  approximatedExits: number;
}

function base(type: ReportType, ctx: Ctx, opts: BuildOptions): ReportPayload {
  return {
    type,
    from: ctx.period.from,
    to: ctx.period.to,
    periodLabel: ctx.period.label,
    generatedAt: opts.generatedAt,
    filters: opts.filters,
    summary: {},
    columns: [],
    rows: [],
    notes: ctx.approximatedExits > 0
      ? [`${ctx.approximatedExits} exited employee(s) have no Termination/Resignation record — exit date approximated from the last profile update.`]
      : [],
  };
}

function buildHeadcount(ctx: Ctx, opts: BuildOptions): ReportPayload {
  const emps = ctx.src.employees;
  const current = emps.filter((e) => isCurrentlyEmployed(e, ctx.today));
  const noticeIds = new Set<string>();
  for (const r of ctx.src.resignations) if (r.employeeId && r.status === 'notice_period') noticeIds.add(r.employeeId);
  const notice = current.filter((e) => noticeIds.has(e.id) || /notice/i.test(e.lifecycleStatus || '')).length;
  const terminated = emps.filter((e) => e.status === 'terminated').length;
  const resigned = emps.filter((e) => e.status === 'resigned' || e.status === 'relieved').length;
  // Future-dated hires (not joined yet) are neither headcount nor "inactive".
  const notYetJoined = (e: EmployeeRow) => {
    const doj = dateKeyOf(e.dateOfJoining);
    return !!doj && doj > ctx.today;
  };
  const inactive = emps.filter((e) => !isCurrentlyEmployed(e, ctx.today) && !notYetJoined(e) && e.status !== 'terminated' && e.status !== 'resigned' && e.status !== 'relieved').length;

  const deptRows = byDimension(current, (e) => e.departmentId, nameMap(ctx.src.departments), { includeEmpty: true, today: ctx.today });
  const branchRows = byDimension(current, (e) => e.branchId, nameMap(ctx.src.branches), { includeEmpty: true, unassignedLabel: 'Head office / not assigned', today: ctx.today });
  const desigRows = byDimension(current, (e) => e.designationId, nameMap(ctx.src.designations), { top: 10, today: ctx.today });

  // Headcount at each month end = cumulative joins − cumulative exits.
  const series: SeriesPoint[] = [];
  let prev = headcountAt(emps, ctx.exitMap, addDaysKey(ctx.period.from, -1));
  for (const b of monthBuckets(ctx.period.from, ctx.period.to)) {
    const hc = headcountAt(emps, ctx.exitMap, b.end > ctx.today ? ctx.today : b.end);
    series.push({ label: b.label, a: hc, b: hc - prev });
    prev = hc;
  }

  const p = base('headcount', ctx, opts);
  p.summary = {
    total: emps.length,
    headcount: current.length,
    active: current.filter((e) => e.status === 'active').length,
    onLeave: current.filter((e) => e.status === 'on_leave').length,
    probation: current.filter(isOnProbation).length,
    notice,
    inactive,
    notYetJoined: emps.filter(notYetJoined).length,
    terminated,
    resigned,
    departments: deptRows.filter((r) => r.id !== '__unassigned').length,
  };
  p.columns = DIM_COLUMNS.map((c) => (c.key === 'label' ? { ...c, label: 'Department' } : c));
  p.rows = deptRows.map((r) => ({ label: r.label, headcount: r.headcount, active: r.active, share: r.share }));
  p.series = series;
  p.seriesLabels = { a: 'Headcount at month end', b: 'Net change in month' };
  p.seriesKind = 'single';
  p.breakdown = [
    dimSection('branch', 'Headcount by branch', 'Branch', branchRows),
    dimSection('designation', 'Headcount by designation (top 10)', 'Designation', desigRows),
  ];
  return p;
}

function buildDepartment(ctx: Ctx, opts: BuildOptions): ReportPayload {
  const emps = ctx.src.employees;
  const current = emps.filter((e) => isCurrentlyEmployed(e, ctx.today));
  const names = nameMap(ctx.src.departments);
  const deptOf = (e: EmployeeRow) => e.departmentId || '__unassigned';
  const deptLabel = (id: string) => (id === '__unassigned' ? 'Not assigned' : names.get(id) || 'Unmapped');

  const managerIds = new Set<string>();
  for (const e of emps) if (e.reportingManagerId) managerIds.add(e.reportingManagerId);
  const joinedByDept = new Map<string, number>();
  for (const e of emps) if (inWindow(dateKeyOf(e.dateOfJoining), ctx.period.from, ctx.period.to)) joinedByDept.set(deptOf(e), (joinedByDept.get(deptOf(e)) || 0) + 1);
  const byId = new Map(emps.map((e) => [e.id, e]));
  const leaversByDept = new Map<string, number>();
  for (const ev of ctx.exits) {
    if (!inWindow(ev.date, ctx.period.from, ctx.period.to)) continue;
    const id = byId.get(ev.employeeId);
    const key = id ? deptOf(id) : '__unassigned';
    leaversByDept.set(key, (leaversByDept.get(key) || 0) + 1);
  }

  const grouped = new Map<string, EmployeeRow[]>();
  for (const d of ctx.src.departments) grouped.set(d.id, []);
  for (const e of current) {
    const id = deptOf(e);
    const list = grouped.get(id) || [];
    list.push(e);
    grouped.set(id, list);
  }

  const rows: Array<Record<string, CellValue>> = [];
  for (const [id, list] of grouped) {
    const active = list.filter((e) => e.status === 'active');
    rows.push({
      label: deptLabel(id),
      headcount: list.length,
      active: active.length,
      managers: list.filter((e) => managerIds.has(e.id)).length,
      avgTenure: avg(active.map((e) => tenureYears(dateKeyOf(e.dateOfJoining), ctx.today)).filter((t): t is number => t !== null)),
      joiners: joinedByDept.get(id) || 0,
      leavers: leaversByDept.get(id) || 0,
      probation: list.filter(isOnProbation).length,
    });
  }
  rows.sort((a, b) => Number(b.headcount) - Number(a.headcount) || String(a.label).localeCompare(String(b.label)));

  const p = base('department', ctx, opts);
  p.summary = {
    departments: ctx.src.departments.length,
    headcount: current.length,
    avgDepartmentSize: current.length && ctx.src.departments.length ? round1(current.length / ctx.src.departments.length) : 0,
    managers: current.filter((e) => managerIds.has(e.id)).length,
    avgTenure: avg(current.map((e) => tenureYears(dateKeyOf(e.dateOfJoining), ctx.today)).filter((t): t is number => t !== null)),
    joiners: Array.from(joinedByDept.values()).reduce((s, n) => s + n, 0),
    leavers: Array.from(leaversByDept.values()).reduce((s, n) => s + n, 0),
  };
  p.columns = [
    { key: 'label', label: 'Department' },
    { key: 'headcount', label: 'Headcount', align: 'right', format: 'number' },
    { key: 'active', label: 'Active', align: 'right', format: 'number' },
    { key: 'managers', label: 'Managers', align: 'right', format: 'number' },
    { key: 'avgTenure', label: 'Avg tenure', align: 'right', format: 'years' },
    { key: 'joiners', label: 'Joiners', align: 'right', format: 'number' },
    { key: 'leavers', label: 'Leavers', align: 'right', format: 'number' },
    { key: 'probation', label: 'On probation', align: 'right', format: 'number' },
  ];
  p.rows = rows;
  return p;
}

const AGE_BANDS: Array<[string, (a: number) => boolean]> = [
  ['Under 18', (a) => a < 18],
  ['18–24', (a) => a >= 18 && a <= 24],
  ['25–34', (a) => a >= 25 && a <= 34],
  ['35–44', (a) => a >= 35 && a <= 44],
  ['45–54', (a) => a >= 45 && a <= 54],
  ['55+', (a) => a >= 55],
];

const TENURE_BANDS: Array<[string, (y: number) => boolean]> = [
  ['Under 1 year', (y) => y < 1],
  ['1–3 years', (y) => y >= 1 && y < 3],
  ['3–5 years', (y) => y >= 3 && y < 5],
  ['5–10 years', (y) => y >= 5 && y < 10],
  ['10+ years', (y) => y >= 10],
];

function bandOf<T extends Array<[string, (v: number) => boolean]>>(bands: T, v: number): string {
  for (const [label, test] of bands) if (test(v)) return label;
  return bands[bands.length - 1][0];
}

function buildDemographics(ctx: Ctx, opts: BuildOptions): ReportPayload {
  const active = ctx.src.employees.filter((e) => isCurrentlyEmployed(e, ctx.today) && e.status === 'active');
  const genderOf = (e: EmployeeRow) => {
    const g = (e.gender || '').toLowerCase();
    if (g.startsWith('m')) return 'Male';
    if (g.startsWith('f')) return 'Female';
    if (g.startsWith('o') || g.startsWith('t')) return 'Other';
    return 'Not specified';
  };
  const genderOrder = ['Male', 'Female', 'Other', 'Not specified'];
  const gender = bucketRows(active, genderOf, genderOrder, active.length);

  const ages = active
    .map((e) => dateKeyOf(e.dateOfBirth))
    .filter((k): k is string => !!k && k < ctx.today)
    .map((k) => daysBetween(k, ctx.today) / 365.25);
  const ageRows = bucketRows(ages, (a) => bandOf(AGE_BANDS, a), AGE_BANDS.map(([l]) => l), ages.length);

  const tenures = active.map((e) => tenureYears(dateKeyOf(e.dateOfJoining), ctx.today)).filter((t): t is number => t !== null);
  const tenureRows = bucketRows(tenures, (t) => bandOf(TENURE_BANDS, t), TENURE_BANDS.map(([l]) => l), tenures.length);

  const maritalOrder = ['Single', 'Married', 'Divorced', 'Widowed', 'Separated', 'Not specified'];
  const marital = bucketRows(active, (e) => normaliseLabel(e.maritalStatus, 'Not specified'), maritalOrder, active.length);

  const p = base('demographics', ctx, opts);
  p.summary = {
    employees: active.length,
    male: active.filter((e) => genderOf(e) === 'Male').length,
    female: active.filter((e) => genderOf(e) === 'Female').length,
    under35: ages.filter((a) => a < 35).length,
    avgAge: avg(ages),
    avgTenure: avg(tenures),
  };
  p.columns = countColumns('Gender');
  p.rows = gender;
  p.breakdown = [
    { key: 'age', title: 'Age bands (active employees)', columns: countColumns('Age band'), rows: ageRows, barKey: 'count' },
    { key: 'tenure', title: 'Tenure bands (active employees)', columns: countColumns('Tenure'), rows: tenureRows, barKey: 'count' },
    { key: 'marital', title: 'Marital status (active employees)', columns: countColumns('Status'), rows: marital, barKey: 'count' },
  ];
  return p;
}

function buildExitReport(kind: 'turnover' | 'attrition', ctx: Ctx, opts: BuildOptions): ReportPayload {
  const { from, to } = ctx.period;
  const emps = ctx.src.employees;
  const byId = new Map(emps.map((e) => [e.id, e]));
  const deptNames = nameMap(ctx.src.departments);
  const periodExits = ctx.exits.filter((ev) => inWindow(ev.date, from, to));
  const hcStart = headcountAt(emps, ctx.exitMap, addDaysKey(from, -1));
  const hcEnd = headcountAt(emps, ctx.exitMap, to);
  const rate = turnoverRate(periodExits.length, hcStart, hcEnd);
  const buckets = monthBuckets(from, to);
  const exitsIn = (start: string, end: string) => periodExits.filter((ev) => ev.date >= start && ev.date <= end);

  const series: SeriesPoint[] = buckets.map((b) => {
    const inMonth = exitsIn(b.start, b.end);
    return {
      label: b.label,
      a: inMonth.filter((ev) => ev.voluntary).length,
      b: inMonth.filter((ev) => !ev.voluntary).length,
      net: inMonth.length,
    };
  });

  const reasonCounts = new Map<string, number>();
  for (const ev of periodExits) {
    const k = ev.reason || 'Not specified';
    reasonCounts.set(k, (reasonCounts.get(k) || 0) + 1);
  }
  const reasons = Array.from(reasonCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count, share: pct(count, periodExits.length) }));

  const deptCounts = new Map<string, number>();
  for (const ev of periodExits) {
    const emp = byId.get(ev.employeeId);
    const label = emp?.departmentId ? deptNames.get(emp.departmentId) || 'Unmapped' : 'Not assigned';
    deptCounts.set(label, (deptCounts.get(label) || 0) + 1);
  }
  const departments = Array.from(deptCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([label, count]) => ({ label, count, share: pct(count, periodExits.length) }));

  const typeRows = [
    { label: 'Voluntary (resignations)', count: periodExits.filter((ev) => ev.voluntary).length },
    { label: 'Involuntary (terminations)', count: periodExits.filter((ev) => !ev.voluntary).length },
  ].map((r) => ({ ...r, share: pct(r.count, periodExits.length) }));

  const tenureOfLeavers = periodExits
    .map((ev) => ({ ev, doj: dateKeyOf(byId.get(ev.employeeId)?.dateOfJoining) }))
    .filter((x): x is { ev: ExitEvent; doj: string } => !!x.doj && x.doj <= x.ev.date)
    .map((x) => daysBetween(x.doj, x.ev.date) / 365.25);

  const p = base(kind, ctx, opts);
  p.summary = {
    leavers: periodExits.length,
    voluntary: periodExits.filter((ev) => ev.voluntary).length,
    involuntary: periodExits.filter((ev) => !ev.voluntary).length,
    headcountStart: hcStart,
    headcountEnd: hcEnd,
    avgHeadcount: Math.round((hcStart + hcEnd) / 2),
    turnoverRate: rate,
    avgTenureOfLeavers: avg(tenureOfLeavers),
    earlyExits: tenureOfLeavers.filter((t) => t < 1).length,
    retentionRate: round1(100 - rate),
  };
  const exitColumns = countColumns('Exit reason').map((c) => (c.key === 'count' ? { ...c, label: 'Leavers' } : c));
  p.columns = exitColumns;
  p.rows = reasons;
  p.series = series;
  p.seriesLabels = { a: 'Voluntary exits', b: 'Involuntary exits' };
  p.seriesKind = 'pair';
  p.breakdown = [
    { key: 'department', title: 'Leavers by department', columns: countColumns('Department').map((c) => (c.key === 'count' ? { ...c, label: 'Leavers' } : c)), rows: departments, barKey: 'count' },
    { key: 'type', title: 'Exits by type', columns: countColumns('Type').map((c) => (c.key === 'count' ? { ...c, label: 'Leavers' } : c)), rows: typeRows, barKey: 'count' },
    {
      key: 'month',
      title: 'Monthly turnover',
      columns: [
        { key: 'label', label: 'Month' },
        { key: 'count', label: 'Leavers', align: 'right', format: 'number' },
        { key: 'rate', label: 'Turnover rate', align: 'right', format: 'percent' },
      ],
      rows: buckets.map((b) => {
        const inMonth = exitsIn(b.start, b.end).length;
        const start = headcountAt(emps, ctx.exitMap, addDaysKey(b.start, -1));
        const end = headcountAt(emps, ctx.exitMap, b.end > ctx.today ? ctx.today : b.end);
        return { label: b.label, count: inMonth, rate: turnoverRate(inMonth, start, end) };
      }),
    },
  ];
  return p;
}

function buildJoinersLeavers(ctx: Ctx, opts: BuildOptions): ReportPayload {
  const { from, to } = ctx.period;
  const emps = ctx.src.employees;
  // Joiners = DOJ inside the window and not exited before joining (data errors).
  const joinersIn = (start: string, end: string) =>
    emps.filter((e) => {
      const doj = dateKeyOf(e.dateOfJoining);
      if (!inWindow(doj, start, end)) return false;
      const exit = ctx.exitMap.get(e.id);
      return !(exit && doj && exit < doj);
    }).length;
  const leaversIn = (start: string, end: string) => ctx.exits.filter((ev) => inWindow(ev.date, start, end)).length;

  const series: SeriesPoint[] = monthBuckets(from, to).map((b) => {
    const a = joinersIn(b.start, b.end);
    const l = leaversIn(b.start, b.end);
    return { label: b.label, a, b: l, net: a - l };
  });
  const joiners = joinersIn(from, to);
  const leavers = leaversIn(from, to);
  const hcStart = headcountAt(emps, ctx.exitMap, addDaysKey(from, -1));
  const hcEnd = headcountAt(emps, ctx.exitMap, to);

  const p = base('joiners_leavers', ctx, opts);
  p.summary = {
    joiners,
    leavers,
    net: joiners - leavers,
    attritionRate: turnoverRate(leavers, hcStart, hcEnd),
    headcount: hcEnd,
    avgMonthlyNet: series.length ? round1((joiners - leavers) / series.length) : 0,
  };
  p.columns = [
    { key: 'label', label: 'Month' },
    { key: 'joiners', label: 'Joiners', align: 'right', format: 'number' },
    { key: 'leavers', label: 'Leavers', align: 'right', format: 'number' },
    { key: 'net', label: 'Net', align: 'right', format: 'number' },
  ];
  p.rows = series.map((s) => ({ label: s.label, joiners: s.a, leavers: s.b, net: s.net ?? 0 }));
  p.series = series;
  p.seriesLabels = { a: 'Joiners', b: 'Leavers' };
  p.seriesKind = 'pair';
  return p;
}

function buildProbation(ctx: Ctx, opts: BuildOptions): ReportPayload {
  const { from, to } = ctx.period;
  const today = ctx.today;
  const emps = ctx.src.employees;
  const byId = new Map(emps.map((e) => [e.id, e]));
  const deptNames = nameMap(ctx.src.departments);
  const desigNames = nameMap(ctx.src.designations);
  const reviewsByEmployee = new Map<string, ProbationReviewRow>();
  for (const r of ctx.src.probationReviews) if (r.employeeId && !reviewsByEmployee.has(r.employeeId)) reviewsByEmployee.set(r.employeeId, r);

  const onProbation = emps.filter((e) => isOnProbation(e) && isCurrentlyEmployed(e, today));
  let dueSoon = 0;
  let overdue = 0;
  const rows: Array<Record<string, CellValue>> = onProbation
    .map((e) => {
      const review = reviewsByEmployee.get(e.id);
      const meta = parseProbationMeta(review?.comments);
      const rawDays = typeof e.probationDays === 'number' ? e.probationDays : Number(e.probationDays);
      const end = resolveProbationEnd({
        dateOfJoining: dateKeyOf(e.dateOfJoining),
        probationEndDate: dateKeyOf(e.probationEndDate),
        probationDays: Number.isFinite(rawDays) ? rawDays : null,
        reviewMeta: meta,
        fallbackMonths: opts.probationMonths,
      });
      const remaining = end.date ? daysBetween(today, end.date) : null;
      if (remaining !== null && remaining < 0) overdue += 1;
      else if (remaining !== null && remaining <= 15) dueSoon += 1;
      return {
        label: fullName(e),
        code: e.employeeId || '—',
        department: e.departmentId ? deptNames.get(e.departmentId) || 'Unmapped' : 'Not assigned',
        designation: e.designationId ? desigNames.get(e.designationId) || 'Unmapped' : 'Not assigned',
        dateOfJoining: dateKeyOf(e.dateOfJoining),
        probationEnd: end.date,
        endSource: end.source,
        daysRemaining: remaining,
        reviewStatus: probationReviewStatus(review, meta),
      };
    })
    .sort((a, b) => {
      const da = a.daysRemaining === null ? Number.MAX_SAFE_INTEGER : Number(a.daysRemaining);
      const db = b.daysRemaining === null ? Number.MAX_SAFE_INTEGER : Number(b.daysRemaining);
      return da - db || String(a.label).localeCompare(String(b.label));
    });

  const confirmedRows: Array<Record<string, CellValue>> = [];
  let extendedInPeriod = 0;
  for (const r of ctx.src.probationReviews) {
    const meta = parseProbationMeta(r.comments);
    const decision = String(meta.decision || '').toLowerCase();
    const effective = dateKeyOf(meta.effectiveDate) || dateKeyOf(r.reviewDate) || dateKeyOf(r.updatedAt) || dateKeyOf(r.createdAt);
    if (decision.startsWith('extend') && inWindow(dateKeyOf(r.updatedAt), from, to)) extendedInPeriod += 1;
    const confirmed = PROBATION_DECISION_LABELS[decision] === 'Confirmed' || (decision === '' && (r.status || '').toLowerCase() === 'completed');
    if (!confirmed || !inWindow(effective, from, to)) continue;
    const emp = byId.get(r.employeeId);
    confirmedRows.push({ label: emp ? fullName(emp) : 'Unknown', code: emp?.employeeId || '—', decision: 'Confirmed', effectiveDate: effective });
  }
  confirmedRows.sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)));

  const p = base('probation', ctx, opts);
  p.summary = {
    onProbation: onProbation.length,
    dueIn15Days: dueSoon,
    overdue,
    confirmedInPeriod: confirmedRows.length,
    extendedInPeriod,
    noReviewRow: onProbation.filter((e) => !reviewsByEmployee.has(e.id)).length,
  };
  p.columns = [
    { key: 'label', label: 'Employee' },
    { key: 'code', label: 'Code' },
    { key: 'department', label: 'Department' },
    { key: 'designation', label: 'Designation' },
    { key: 'dateOfJoining', label: 'Joined', format: 'date' },
    { key: 'probationEnd', label: 'Probation ends', format: 'date' },
    { key: 'daysRemaining', label: 'Days remaining', align: 'right', format: 'days' },
    { key: 'reviewStatus', label: 'Review status', format: 'status' },
  ];
  p.rows = rows;
  p.breakdown = [
    {
      key: 'confirmed',
      title: 'Confirmed in period',
      columns: [
        { key: 'label', label: 'Employee' },
        { key: 'code', label: 'Code' },
        { key: 'decision', label: 'Decision' },
        { key: 'effectiveDate', label: 'Effective', format: 'date' },
      ],
      rows: confirmedRows,
    },
  ];
  return p;
}

function buildLoginActivity(ctx: Ctx, opts: BuildOptions): ReportPayload {
  const today = ctx.today;
  const emps = ctx.src.employees.filter((e) => isCurrentlyEmployed(e, ctx.today) && e.userId);
  const usersById = new Map(ctx.src.users.map((u) => [u.id, u]));
  const deptNames = nameMap(ctx.src.departments);
  const withDays = emps
    .map((e) => {
      const u = e.userId ? usersById.get(e.userId) : undefined;
      const lastKey = u ? dateKeyOf(u.lastLogin) : null;
      return {
        label: fullName(e),
        code: e.employeeId || '—',
        department: e.departmentId ? deptNames.get(e.departmentId) || 'Unmapped' : 'Not assigned',
        role: u?.role ? normaliseLabel(u.role, '—').replace(/_/g, ' ') : 'No login',
        lastLogin: lastKey,
        days: lastKey ? daysBetween(lastKey, today) : null,
        bucket: loginBucket(lastKey, today) as string,
        mustChangePassword: u?.mustChangePassword ? 'Yes' : 'No',
        accountStatus: u ? normaliseLabel(u.status, 'Unknown') : 'No account',
      };
    })
    .sort((a, b) => {
      const da = a.days === null ? Number.MAX_SAFE_INTEGER : a.days;
      const db = b.days === null ? Number.MAX_SAFE_INTEGER : b.days;
      return db - da || a.label.localeCompare(b.label);
    });
  const rows: Array<Record<string, CellValue>> = withDays.map((r) => ({
    label: r.label,
    code: r.code,
    department: r.department,
    role: r.role,
    lastLogin: r.lastLogin,
    bucket: r.bucket,
    mustChangePassword: r.mustChangePassword,
    accountStatus: r.accountStatus,
  }));
  const recencyRows = bucketRowsOf(rows);

  const count = (b: LoginBucket): number => Number(recencyRows.find((r) => r.label === b)?.count || 0);
  const p = base('login_activity', ctx, opts);
  p.summary = {
    employees: rows.length,
    neverLoggedIn: count('Never logged in'),
    active7d: count('Active (last 7 days)'),
    inactive31d: count('31–90 days ago') + count('Over 90 days ago'),
    mustChangePassword: rows.filter((r) => r.mustChangePassword === 'Yes').length,
    suspendedAccounts: rows.filter((r) => r.accountStatus !== 'Active').length,
  };
  p.columns = [
    { key: 'label', label: 'Employee' },
    { key: 'code', label: 'Code' },
    { key: 'department', label: 'Department' },
    { key: 'role', label: 'Role' },
    { key: 'lastLogin', label: 'Last login', format: 'date' },
    { key: 'bucket', label: 'Recency' },
    { key: 'mustChangePassword', label: 'Must change password', align: 'center' },
    { key: 'accountStatus', label: 'Account', format: 'status' },
  ];
  p.rows = rows;
  p.breakdown = [{ key: 'buckets', title: 'Login recency distribution', columns: COUNT_COLUMNS, rows: recencyRows, barKey: 'count' }];
  return p;
}

function bucketRowsOf(rows: Array<Record<string, CellValue>>): Array<Record<string, CellValue>> {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const b = String(r.bucket);
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  return LOGIN_BUCKETS.map((b) => ({ label: b, count: counts.get(b) || 0, share: pct(counts.get(b) || 0, rows.length) }));
}

/** Build the report payload for `type` from the fetched rows. */
export function buildReport(type: ReportType, src: ReportSource, period: ReportPeriod, opts: BuildOptions): ReportPayload {
  const recorded = collectExits(src.resignations, src.terminations);
  const { map: exitMap, approximated, inferred } = exitDatesByEmployee(src.employees, recorded);
  const exits = [...recorded, ...inferred].sort((a, b) => a.date.localeCompare(b.date));
  const ctx: Ctx = { src, period, today: opts.today, exits, exitMap, approximatedExits: approximated };
  switch (type) {
    case 'headcount': return buildHeadcount(ctx, opts);
    case 'department': return buildDepartment(ctx, opts);
    case 'demographics': return buildDemographics(ctx, opts);
    case 'turnover': return buildExitReport('turnover', ctx, opts);
    case 'attrition': return buildExitReport('attrition', ctx, opts);
    case 'joiners_leavers': return buildJoinersLeavers(ctx, opts);
    case 'probation': return buildProbation(ctx, opts);
    case 'login_activity': return buildLoginActivity(ctx, opts);
  }
}

// ─── Export helpers (CSV / SpreadsheetML) — used by the Reports page ────────
export interface ExportSheet {
  name: string;
  columns: string[];
  /** Per-column format so the spreadsheet export can apply numeric styles. */
  formats?: Array<ReportColumn['format'] | undefined>;
  rows: CellValue[][];
}

function sheetFrom(title: string, columns: ReportColumn[], rows: Array<Record<string, CellValue>>): ExportSheet {
  return {
    name: title,
    columns: columns.map((c) => c.label),
    formats: columns.map((c) => c.format),
    rows: rows.map((r) => columns.map((c) => {
      const v = r[c.key];
      if (v === undefined || v === null) return '—';
      if (c.format === 'date' && typeof v === 'string') return fmtKey(v);
      return v;
    })),
  };
}

/** Summary block + primary table + every breakdown section as sheets. */
export function exportSheets(report: ReportPayload): ExportSheet[] {
  const summary: ExportSheet = {
    name: 'Summary',
    columns: ['Metric', 'Value'],
    rows: [
      ['Report', REPORT_META[report.type].title],
      ['Period', report.periodLabel],
      ['Generated', report.generatedAt],
      ['Department filter', report.filters.departmentId || 'All'],
      ['Branch filter', report.filters.branchId || 'All'],
      ...Object.entries(report.summary).map(([k, v]) => [k, v] as CellValue[]),
    ],
  };
  return [summary, sheetFrom('Report', report.columns, report.rows), ...(report.breakdown || []).map((b) => sheetFrom(b.title, b.columns, b.rows))];
}

function csvCell(v: CellValue): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Human-readable CSV (percent columns printed with a % sign); sheets separated by a title line + blank row. */
export function toCsv(sheets: ExportSheet[]): string {
  const blocks = sheets.map((s) => {
    const pctCols = new Set<number>();
    (s.formats || []).forEach((f, i) => { if (f === 'percent') pctCols.add(i); });
    const line = (r: CellValue[], isHeader: boolean) => r.map((v, i) => (isHeader || !pctCols.has(i) ? csvCell(v) : typeof v === 'number' ? `${v}%` : csvCell(v))).join(',');
    return [`# ${s.name}`, line(s.columns, true), ...s.rows.map((r) => line(r, false))].join('\r\n');
  });
  return `\uFEFF${blocks.join('\r\n\r\n')}\r\n`;
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Excel 2003 SpreadsheetML workbook — one worksheet per sheet, real numeric cells + percent style. */
export function toSpreadsheetXml(sheets: ExportSheet[]): string {
  const pctCols = new Set<number>();
  const cell = (v: CellValue, col: number, header: boolean) => {
    if (!header && typeof v === 'number' && Number.isFinite(v)) {
      if (pctCols.has(col)) return `<Cell ss:StyleID="p"><Data ss:Type="Number">${v / 100}</Data></Cell>`;
      return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`;
    }
    return `<Cell${header ? ' ss:StyleID="h"' : ''}><Data ss:Type="String">${xmlEsc(v === null ? '' : String(v))}</Data></Cell>`;
  };
  const xmlSheet = (s: ExportSheet) => {
    pctCols.clear();
    (s.formats || []).forEach((f, i) => { if (f === 'percent') pctCols.add(i); });
    const all: CellValue[][] = [s.columns, ...s.rows];
    return `<Worksheet ss:Name="${xmlEsc(s.name.slice(0, 31))}"><Table>${all
      .map((r, ri) => `<Row>${r.map((v, i) => cell(v, i, ri === 0)).join('')}</Row>`)
      .join('')}</Table></Worksheet>`;
  };
  return `<?xml version="1.0"?>\r\n<?mso-application progid="Excel.Sheet"?>\r\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="h"><Font ss:Bold="1"/></Style><Style ss:ID="p"><NumberFormat ss:Format="0.0%"/></Style></Styles>${sheets
    .map(xmlSheet)
    .join('')}</Workbook>`;
}
