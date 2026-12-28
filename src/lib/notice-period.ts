/**
 * Notice Period Tracker — shared pure helpers.
 *
 * Business rules (verified against the resignation API):
 *  - Employee.status flips to 'resigned' at APPROVAL time, not at the last
 *    working date (see src/app/api/employees/resignation/[id]/route.ts).
 *    So "under notice period" = Resignation rows with status 'approved'
 *    whose lastWorkingDate is still today or in the future.
 *  - Resignation.status values used in the code:
 *      'pending' | 'pending_approval' | 'approved' | 'rejected' | 'cancelled'
 *
 * Used by the Notice Period Tracker page, the Employee Dashboard KPI and the
 * Employee Detail "Notice Period" card so all three stay consistent.
 */

import { probationForType } from './employee-module-rules'
import type { ProbationNoticeSection } from './employee-module-defaults'

export interface ResignationRecordLike {
  employeeId?: string | null;
  employeeName?: string | null;
  employeeCode?: string | null;
  department?: string | null;
  designation?: string | null;
  resignationDate?: string | Date | null;
  lastWorkingDate?: string | Date | null;
  noticePeriodDays?: number | null;
  isNoticePeriodWaived?: boolean | null;
  status?: string | null;
}

export type NoticeChipLabel =
  | 'Under Notice'
  | 'Relieving Today'
  | 'Past LWD'
  | 'Notice Waived'
  | 'Pending Approval'
  | 'Rejected';

export interface NoticeStatusInfo {
  chip: NoticeChipLabel;
  /** Tailwind classes for the status chip */
  className: string;
  /** Sort bucket — lower sorts first (under-notice rows first, rejected last) */
  rank: number;
  /** Whole days left until LWD (0 on/after LWD, clamped >= 0) */
  daysRemaining: number;
  /** Days of notice already served, clamped to [0, noticePeriodDays] */
  daysServed: number;
  /** 0-100 progress through the notice period */
  progressPct: number;
  approved: boolean;
  pending: boolean;
  rejected: boolean;
  waived: boolean;
}

const DAY_MS = 86400000;

/** Local-midnight timestamp so day math ignores time-of-day skew. */
function startOfDayMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whole calendar days from today until LWD, clamped at 0 (past LWD => 0). */
export function daysUntil(lwd: string | Date | null | undefined, now: Date = new Date()): number {
  if (!lwd) return 0;
  const d = new Date(lwd);
  if (isNaN(d.getTime())) return 0;
  return Math.max(0, Math.ceil((startOfDayMs(d) - startOfDayMs(now)) / DAY_MS));
}

export function getNoticeStatusInfo(rec: ResignationRecordLike, now: Date = new Date()): NoticeStatusInfo {
  const status = String(rec.status || 'pending').toLowerCase();
  const pending = status === 'pending' || status === 'pending_approval';
  const approved = status === 'approved';
  const rejected = status === 'rejected';
  const waived = Boolean(rec.isNoticePeriodWaived);

  const daysRemaining = daysUntil(rec.lastWorkingDate, now);
  const noticeDays = Math.max(0, Number(rec.noticePeriodDays) || 0);
  const daysServed = Math.min(noticeDays, Math.max(0, noticeDays - daysRemaining));
  const progressPct = noticeDays > 0 ? Math.min(100, Math.round((daysServed / noticeDays) * 100)) : 0;

  let chip: NoticeChipLabel;
  let className: string;
  let rank: number;

  if (rejected) {
    // Rejected requests render muted — informational only.
    chip = 'Rejected';
    className = 'thb-badge bg-slate-100 text-slate-500';
    rank = 4;
  } else if (pending) {
    chip = 'Pending Approval';
    className = 'thb-badge thb-badge-warning';
    rank = 2;
  } else if (approved && waived) {
    // Waived notice: no active notice being served — the waiver takes
    // precedence over the under-notice states so it is always visible.
    chip = 'Notice Waived';
    className = 'thb-badge thb-badge-purple';
    rank = 1;
  } else if (approved && daysRemaining === 0 && rec.lastWorkingDate &&
    startOfDayMs(new Date(rec.lastWorkingDate)) === startOfDayMs(now)) {
    chip = 'Relieving Today';
    className = 'thb-badge thb-badge-info';
    rank = 0;
  } else if (approved && daysRemaining === 0) {
    // Approved but the last working date has passed — awaiting relieving
    // formalities (full & final settlement, asset return, etc.).
    chip = 'Past LWD';
    className = 'thb-badge thb-badge-error';
    rank = 3;
  } else {
    chip = 'Under Notice';
    className = 'thb-badge thb-badge-success';
    rank = 0;
  }

  return { chip, className, rank, daysRemaining, daysServed, progressPct, approved, pending, rejected, waived };
}

/** True when the row is approved AND the last working date is today or later. */
export function isApprovedWithFutureLwd(rec: ResignationRecordLike, now: Date = new Date()): boolean {
  if (String(rec.status || '').toLowerCase() !== 'approved') return false;
  if (!rec.lastWorkingDate) return false;
  const d = new Date(rec.lastWorkingDate);
  if (isNaN(d.getTime())) return false;
  return startOfDayMs(d) >= startOfDayMs(now);
}

/**
 * "Under Notice" summary count: approved AND LWD >= today AND notice NOT
 * waived (waived employees are not serving notice, so they are counted by
 * the separate "Notice Waived" tile instead of being double-counted).
 */
export function isUnderNotice(rec: ResignationRecordLike, now: Date = new Date()): boolean {
  return isApprovedWithFutureLwd(rec, now) && !rec.isNoticePeriodWaived;
}

/** Approved employees relieving within the next 7 days (including today). */
export function isRelievingThisWeek(rec: ResignationRecordLike, now: Date = new Date()): boolean {
  return isUnderNotice(rec, now) && daysUntil(rec.lastWorkingDate, now) <= 7;
}

// ─── BUG_486 — config-driven notice-period computation ─────────────────

/** Whole days from today until LWD, signed (negative = LWD already passed). */
export function signedDaysUntil(lwd: string | Date | null | undefined, now: Date = new Date()): number {
  if (!lwd) return 0;
  const d = new Date(lwd);
  if (isNaN(d.getTime())) return 0;
  return Math.ceil((startOfDayMs(d) - startOfDayMs(now)) / DAY_MS);
}

export interface ComputeNoticeDaysArgs {
  /** Employee.employeeType — e.g. 'full_time' | 'part_time' | 'contract' | 'intern' */
  employmentType?: string | null;
  /** Employee.employeeStatus — 'probation' while serving the probation window */
  employeeStatus?: string | null;
  /** Employee.isManagement — management-designated staff use managersNotice */
  isManagement?: boolean | null;
  /**
   * Explicit signal that the employee is still inside their probation window
   * (e.g. computed from joining date + configured probation months). The
   * stored employeeStatus === 'probation' implies this as well.
   */
  probationInProbation?: boolean;
  /**
   * Explicit per-employee override (Employee.noticePeriodDays). When non-null
   * and positive it wins over the type-configured row.
   */
  noticePeriodDays?: number | null;
  /**
   * Merged probation_notice config (rules.probationNotice from
   * getEmpModuleRules()). When omitted the legacy 30-day fallback applies.
   */
  config?: ProbationNoticeSection | null;
  /**
   * BUG_543 — date of joining + the type's configured probation months let the
   * helper detect the probation window even when the stored employeeStatus was
   * never flipped to 'probation'.
   */
  dateOfJoining?: string | Date | null;
  probationMonths?: number | null;
}

/**
 * BUG_543 — is the employee still inside the configured probation window?
 *   • employeeStatus === 'probation'            → yes
 *   • status is a confirmed-type value          → no
 *   • anything else (contract / intern / blank) → by dates, when a window exists
 */
export function isInProbationWindow(args: {
  employeeStatus?: string | null;
  dateOfJoining?: string | Date | null;
  probationMonths?: number | null;
  asOf?: Date;
}): boolean {
  const status = String(args.employeeStatus || '').trim().toLowerCase();
  if (status === 'probation') return true;
  if (['confirmed', 'confirmed_employee', 'regularized', 'regularised', 'permanent'].includes(status)) return false;
  const months = Math.max(0, Math.round(Number(args.probationMonths) || 0));
  const doj = args.dateOfJoining ? new Date(args.dateOfJoining) : null;
  if (!doj || isNaN(doj.getTime()) || months <= 0) return false;
  const asOf = args.asOf || new Date();
  const end = new Date(doj.getTime());
  end.setMonth(end.getMonth() + months);
  return end.getTime() > asOf.getTime();
}

/**
 * BUG_486 — pick the notice period for an employee from the tenant's
 * Probation & Notice configuration instead of the hardcoded 30 days:
 *
 *   1. explicit per-employee override (Employee.noticePeriodDays) wins;
 *   2. management-designated employees use the row's managersNotice;
 *   3. employees in probation use the row's noticeInProbation (stored status
 *      OR the joining-date + probation-months window — BUG_543);
 *   4. everyone else uses the row's noticeAfter.
 *
 * The config is loaded by the API routes via getEmpModuleRules() and passed
 * in — this helper stays pure so client pages can use it too.
 */
export function computeNoticeDays(args: ComputeNoticeDaysArgs): number {
  const override = Number(args.noticePeriodDays);
  if (args.noticePeriodDays !== null && args.noticePeriodDays !== undefined && override > 0) {
    return Math.round(override);
  }
  const emptySection = { noticeRows: [] } as unknown as ProbationNoticeSection;
  const row = probationForType(args.config || emptySection, args.employmentType);
  if (!row) return 30; // legacy fallback — no configured rows at all
  const noticeAfter = Math.max(0, Math.round(Number(row.noticeAfter) || 0));
  if (args.isManagement) {
    const managersNotice = Math.max(0, Math.round(Number(row.managersNotice) || 0));
    return managersNotice > 0 ? managersNotice : noticeAfter;
  }
  const inProbation =
    String(args.employeeStatus || '').toLowerCase() === 'probation' || args.probationInProbation === true
    || isInProbationWindow({
      employeeStatus: args.employeeStatus,
      dateOfJoining: args.dateOfJoining,
      probationMonths: args.probationMonths ?? row.probationMonths,
    });
  if (inProbation) {
    const noticeInProbation = Math.max(0, Math.round(Number(row.noticeInProbation) || 0));
    return noticeInProbation > 0 ? noticeInProbation : noticeAfter;
  }
  return noticeAfter > 0 ? noticeAfter : 30;
}

// ─── BUG_485 — Clearance & Handover checklist ───────────────────────────

export interface ExitChecklistItem {
  item: string;
  done: boolean;
}

/**
 * BUG_542 — a clearance step as stored in the Resignation / Termination
 * exitChecklist JSONB. Steps built from Employee Configuration >
 * Onboarding & Separation carry the configured owner label, the 'when' rule
 * and the computed due date; legacy default items have none of these.
 */
export interface ExitChecklistStep extends ExitChecklistItem {
  /** Owner label from the configuration ('IT Admin', 'Manager → HR', 'Finance, Admin' …) */
  owner?: string | null;
  /** Raw 'when' rule from the configuration ('Day 0', 'LWD -2', 'LWD +30' …) */
  when?: string | null;
  /** ISO date the step is due — computed from the separation's dates */
  dueDate?: string | null;
  /** ISO timestamp the step was marked done */
  completedAt?: string | null;
  completedBy?: string | null;
}

/** Default clearance & handover items seeded on every separation record. */
export const DEFAULT_EXIT_CHECKLIST: string[] = [
  'Assets return',
  'Access / ID card',
  'Knowledge handover',
  'Finance clearance',
  'HR clearance',
];

/** Fresh (all unchecked) checklist array for storing in the JSONB column. */
export function defaultExitChecklist(): ExitChecklistStep[] {
  return DEFAULT_EXIT_CHECKLIST.map((item) => ({ item, done: false }));
}

/**
 * BUG_542 — the legacy default items map onto the configuration's separation
 * steps so a checklist seeded before the config link keeps its done flags
 * when the steps are rebuilt from Onboarding & Separation.
 */
const LEGACY_STEP_TO_CONFIG: Record<string, string> = {
  'assets return': 'Asset return',
  'access id card': 'Asset return',
  'knowledge handover': 'Knowledge transfer',
  'finance clearance': 'Department clearances',
  'hr clearance': 'Exit interview',
};

function normaliseStepName(s: string | null | undefined): string {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** True when at least one stored step already carries the configured owner. */
export function checklistHasOwners(steps: ExitChecklistStep[] | null | undefined): boolean {
  return Boolean(steps && steps.some((s) => s && s.owner));
}

/** Parse the exit_checklist JSONB cell — tolerates strings and nulls. */
export function parseExitChecklist(raw: unknown): ExitChecklistStep[] {
  if (!raw) return [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((it): it is ExitChecklistStep => {
      const rec = it as { item?: unknown };
      return Boolean(rec) && typeof rec.item === 'string';
    })
    .map((it) => {
      const step: ExitChecklistStep = { item: it.item, done: Boolean(it.done) };
      const rec = it as unknown as Record<string, unknown>;
      for (const key of ['owner', 'when', 'dueDate', 'completedAt', 'completedBy'] as const) {
        const v = rec[key];
        if (typeof v === 'string' && v) step[key] = v;
      }
      return step;
    });
}

/** BUG_542 — clearance state derived from the checklist (persisted on the row). */
export type ClearanceStatus = 'pending' | 'in_progress' | 'completed';

export function clearanceStatusOf(steps: ExitChecklistStep[] | null | undefined): ClearanceStatus {
  const list = steps || [];
  if (list.length > 0 && list.every((s) => s.done)) return 'completed';
  if (list.some((s) => s.done)) return 'in_progress';
  return 'pending';
}

/** Configuration step shape (Onboarding & Separation > separation list). */
export interface ConfigChecklistStep {
  name: string;
  owner: string;
  when: string;
  enabled: boolean;
}

export interface ExitChecklistContext {
  /** Resignation / termination date — the 'Day 0' base. */
  resignationDate?: string | Date | null;
  /** Last working date — the 'LWD' base. */
  lastWorkingDate?: string | Date | null;
  /** Final approval date — the 'approval' base. */
  approvalDate?: string | Date | null;
}

function validDate(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * BUG_542 — due date for a configured 'when' rule:
 *   'Day N' / 'Day -N'  → resignation date ± N
 *   'LWD' / 'LWD ±N'    → last working date ± N
 *   'approval…'         → approval date
 *   'notice…' / 'resignation…' / anything else → resignation date
 * Returns null when the base date for the rule is unknown.
 */
export function dueDateForWhen(when: string | null | undefined, ctx: ExitChecklistContext): Date | null {
  const w = String(when || '').trim();
  const resig = validDate(ctx.resignationDate);
  const lwd = validDate(ctx.lastWorkingDate);
  const approval = validDate(ctx.approvalDate);
  let m = /^lwd\s*(?:([+-])\s*(\d+))?/i.exec(w);
  if (m) {
    const base = lwd || resig;
    if (!base) return null;
    const off = m[1] && m[2] ? (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10) : 0;
    return shiftUtcDays(base, off);
  }
  m = /^day\s*([+-]?\d+)/i.exec(w);
  if (m) return resig ? shiftUtcDays(resig, parseInt(m[1], 10)) : null;
  if (/approv/i.test(w)) return approval || resig;
  return resig;
}

/**
 * BUG_542 — build the clearance checklist from Employee Configuration >
 * Onboarding & Separation (enabled separation steps) with owners and due
 * dates. Done flags from `existing` survive (matched by step name, with the
 * legacy default names aliased to the configured names). When the tenant has
 * no enabled separation steps the legacy five defaults are returned.
 */
export function buildExitChecklistFromConfig(
  configSteps: ConfigChecklistStep[] | null | undefined,
  ctx: ExitChecklistContext,
  existing?: ExitChecklistStep[] | null | undefined,
): ExitChecklistStep[] {
  const enabled = (configSteps || []).filter(
    (s) => Boolean(s) && s.enabled !== false && String(s.name || '').trim(),
  );
  if (!enabled.length) return defaultExitChecklist();
  const approval = validDate(ctx.approvalDate);
  const prev = new Map<string, ExitChecklistStep>();
  for (const s of existing || []) {
    if (!s || !s.item) continue;
    prev.set(normaliseStepName(s.item), s);
    const alias = LEGACY_STEP_TO_CONFIG[normaliseStepName(s.item)];
    if (alias && !prev.has(normaliseStepName(alias))) prev.set(normaliseStepName(alias), s);
  }
  return enabled.map((s) => {
    const name = String(s.name).trim();
    const hit = prev.get(normaliseStepName(name));
    const approvedStep = /resignation approval/i.test(name) && Boolean(approval);
    const due = dueDateForWhen(s.when, ctx) || validDate(ctx.lastWorkingDate) || validDate(ctx.resignationDate);
    return {
      item: name,
      done: Boolean(hit?.done) || approvedStep,
      owner: String(s.owner || '').trim() || null,
      when: String(s.when || '').trim() || null,
      dueDate: due ? due.toISOString() : null,
      completedAt: hit?.completedAt ?? null,
      completedBy: hit?.completedBy ?? null,
    };
  });
}

// ─── BUG_542 — step owner → user resolution ───────────────────────────

export interface OwnerCandidate {
  userId: string;
  role?: string | null;
  designation?: string | null;
  department?: string | null;
  /** The exiting employee's reporting manager. */
  isReportingManager?: boolean;
  /** The exiting employee's own login. */
  isSelf?: boolean;
}

const HR_ROLE_IDS = ['hr_admin', 'company_hr_admin', 'hr_executive', 'hr_manager', 'hr', 'hr_exec'];
const ADMIN_ROLE_IDS = ['super_admin', 'tenant_admin', 'admin', 'ceo'];
const IT_ROLE_IDS = ['it_admin', 'it_manager'];
const FINANCE_ROLE_IDS = ['finance_admin', 'finance', 'payroll_admin', 'payroll'];

/**
 * BUG_542 — resolve a configured owner label ('IT Admin', 'Manager → HR',
 * 'Finance, Admin', 'Payroll' …) to the user ids that may mark the step done.
 * The label is split on `,` `/` `→` `&` and `and`; a candidate matches when
 * any token hits its role, designation, department or reporting-manager flag.
 * Free-text tokens fall back to a designation / department substring match.
 */
export function matchStepOwnerUsers(label: string | null | undefined, candidates: OwnerCandidate[]): string[] {
  const tokens = String(label || '')
    .toLowerCase()
    .split(/[,/→&]+|\band\b/)
    .map((t) => t.trim())
    .filter(Boolean);
  const ids = new Set<string>();
  if (!tokens.length) return [];
  for (const c of candidates || []) {
    if (!c || !c.userId) continue;
    const role = String(c.role || '').toLowerCase();
    const desig = String(c.designation || '').toLowerCase();
    const dept = String(c.department || '').toLowerCase();
    const hit = tokens.some((t) => {
      if (/^(manager|reporting manager|department head|head|hod)$/.test(t)) {
        return Boolean(c.isReportingManager) || /manager|head|lead|director/.test(desig);
      }
      if (/^hr$|^human resources?$/.test(t)) {
        return /(^|\b)hr\b|human resource/.test(desig) || HR_ROLE_IDS.includes(role);
      }
      if (/^it$|^(it admin|it_admin|system|network|information technology)$/.test(t)) {
        return /(^|\b)it\b|information|system|network/.test(desig) || IT_ROLE_IDS.includes(role);
      }
      if (/finance|account|payroll/.test(t)) {
        return /finance|account|payroll/.test(desig) || FINANCE_ROLE_IDS.includes(role);
      }
      if (/^admin(istration)?$/.test(t)) {
        return /admin/.test(desig) || ADMIN_ROLE_IDS.includes(role);
      }
      if (/^(joiner|employee|self|exiting employee)$/.test(t)) {
        return Boolean(c.isSelf);
      }
      return desig.includes(t) || dept.includes(t);
    });
    if (hit) ids.add(c.userId);
  }
  return [...ids];
}

// ─── BUG_541 — Exit auto-actions (per tenant, per-exit override) ─────────

/** Setting.key the tenant-level auto-actions are persisted under (category 'employee'). */
export const EXIT_AUTO_ACTIONS_KEY = 'exit_auto_actions';

export interface ExitAutoActions {
  /** Remind step owners N days before a clearance step is due. */
  remindOwners: boolean;
  remindBeforeDays: number;
  /** Trigger IT access revocation on the last working day. */
  itRevocation: boolean;
  /** Start the F&F once every clearance step is done. */
  startFnf: boolean;
  /** Raise a backfill requisition in Recruitment once the exit is approved. */
  raiseBackfill: boolean;
  /**
   * BUG_544 — when the notice period starts: 'approval' (LWD = approval date +
   * notice days) or 'resignation_date' (LWD = resignation date + notice days).
   */
  noticeStarts: 'approval' | 'resignation_date';
}

export const EXIT_AUTO_ACTIONS_DEFAULT: ExitAutoActions = {
  remindOwners: true,
  remindBeforeDays: 2,
  itRevocation: true,
  startFnf: true,
  raiseBackfill: true,
  noticeStarts: 'resignation_date',
};

/** Normalize a stored/partial auto-actions payload over the defaults. */
export function normalizeExitAutoActions(raw: unknown): ExitAutoActions {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const days = Math.round(Number(src.remindBeforeDays));
  return {
    remindOwners: typeof src.remindOwners === 'boolean' ? src.remindOwners : EXIT_AUTO_ACTIONS_DEFAULT.remindOwners,
    remindBeforeDays: Number.isFinite(days) && days >= 0 && days <= 30 ? days : EXIT_AUTO_ACTIONS_DEFAULT.remindBeforeDays,
    itRevocation: typeof src.itRevocation === 'boolean' ? src.itRevocation : EXIT_AUTO_ACTIONS_DEFAULT.itRevocation,
    startFnf: typeof src.startFnf === 'boolean' ? src.startFnf : EXIT_AUTO_ACTIONS_DEFAULT.startFnf,
    raiseBackfill: typeof src.raiseBackfill === 'boolean' ? src.raiseBackfill : EXIT_AUTO_ACTIONS_DEFAULT.raiseBackfill,
    noticeStarts: src.noticeStarts === 'approval' ? 'approval' : src.noticeStarts === 'resignation_date' ? 'resignation_date' : EXIT_AUTO_ACTIONS_DEFAULT.noticeStarts,
  };
}

/** Merge a per-exit override onto the tenant defaults (BUG_541). */
export function effectiveExitAutoActions(defaults: ExitAutoActions, override: unknown): ExitAutoActions {
  const src = (override && typeof override === 'object' ? override : {}) as Record<string, unknown>;
  const merged: ExitAutoActions = { ...normalizeExitAutoActions(defaults) };
  for (const key of ['remindOwners', 'itRevocation', 'startFnf', 'raiseBackfill'] as const) {
    const v = src[key];
    if (typeof v === 'boolean') merged[key] = v;
  }
  if (src.noticeStarts === 'approval' || src.noticeStarts === 'resignation_date') merged.noticeStarts = src.noticeStarts;
  return merged;
}

/** Run log stored on the separation row — one marker per executed action. */
export interface ExitAutoRunLog {
  /** ISO timestamps of reminders sent per checklist step name (dedupe). */
  remindedSteps?: Record<string, string>;
  itRevokedAt?: string | null;
  fnfStartedAt?: string | null;
  backfillRequisitionId?: string | null;
  backfillRaisedAt?: string | null;
}

/** Parse a JSONB object cell (string / object / null) → plain object or null. */
export function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try { parsed = raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  return Object.keys(obj).length ? obj : null;
}

export function parseExitAutoRunLog(raw: unknown): ExitAutoRunLog {
  const src = parseJsonObject(raw) || {};
  const out: ExitAutoRunLog = {};
  if (src.remindedSteps && typeof src.remindedSteps === 'object') {
    out.remindedSteps = src.remindedSteps as Record<string, string>;
  }
  for (const key of ['itRevokedAt', 'fnfStartedAt', 'backfillRequisitionId', 'backfillRaisedAt'] as const) {
    const v = src[key];
    if (typeof v === 'string' && v) out[key] = v;
  }
  return out;
}

/** Additive DDL the resignation routes share (BUG_541 / BUG_542 / BUG_513 / BUG_486). */
export const RESIGNATION_SYNC_STATEMENTS: string[] = [
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "buyoutDays" INTEGER`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "earlyRelease" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "exitChecklist" JSONB`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "withdrawalReason" TEXT`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "approvalTiers" JSONB`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "clearanceStatus" TEXT`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "autoActions" JSONB`,
  `ALTER TABLE "Resignation" ADD COLUMN IF NOT EXISTS "autoRun" JSONB`,
];

/** Parse any JSONB cell that may arrive as a string or an object. */
export function parseJsonbArray(raw: unknown): Array<Record<string, unknown>> {
  if (!raw) return [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((it): it is Record<string, unknown> => Boolean(it) && typeof it === 'object');
}

/** Shift a date by whole days (negative allowed) keeping UTC midnight. */
export function shiftUtcDays(base: Date, days: number): Date {
  const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return d;
}

/**
 * UTC-safe date math: resignationDate + noticeDays → LWD (UTC midnight).
 * Negative day counts are clamped to 0 — use shiftUtcDays for signed offsets.
 */
export function addUtcDays(isoDate: string | Date, days: number): Date {
  return shiftUtcDays(new Date(isoDate), Math.max(0, Math.round(days)));
}
