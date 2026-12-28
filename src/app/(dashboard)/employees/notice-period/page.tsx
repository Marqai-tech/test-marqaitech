'use client';

/**
 * Notice Period Tracker (/employees/notice-period) — master–detail "Notice
 * timeline" layout (3Boxes reference design, BUG_532).
 *
 * Data comes from GET /api/employees/resignation?tracker=1 (raw-SQL
 * `Resignation` table) — correctness rules kept and extended:
 *  - BUG_540: the tracker feed only lists resignation applications that belong
 *    to a real employee (INNER JOIN server-side + a client-side guard), with
 *    the employee's OWN live details (name, code, designation, department);
 *  - BUG_533: the last working date is AUTHORITATIVE once approved — pending
 *    requests show the PROJECTED last working day (resignation date + notice
 *    days) tagged 'pending approval'; progress never hits 100% while pending;
 *  - BUG_543: notice days come from Employee Configuration > Probation & Notice
 *    per employee type + probation status (+ management) unless HR adjusted
 *    the notice (buyout / extension / early release), in which case the stored
 *    value is authoritative; LWD = resignation date + notice days;
 *  - BUG_544: pending requests are NOT counted as notice started — no served
 *    days, no progress, no days-left — and are listed separately under
 *    'Awaiting approval'; the notice start (approval / resignation date) is
 *    the tenant policy saved with the Auto-actions;
 *  - BUG_539: one clear colour per state — emerald while serving, amber when
 *    the LWD is within 20 days, red within 7 days / relieving today, slate when
 *    completed, muted slate while pending;
 *  - BUG_541: the four Auto-actions persist per tenant (Setting
 *    employee/exit_auto_actions) with an optional per-exit override; the sweep
 *    that executes them runs from here for HR/admin and from the daily cron;
 *  - BUG_542: the Exit clearance steps come from Employee Configuration >
 *    Onboarding & Separation with owners + due dates; the owner (or HR/admin /
 *    reporting manager) marks a step done and the clearance status follows.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Avatar,
  Badge,
  Btn,
  Card,
  Check,
  Field,
  getAuthHeaders,
  Grid,
  Icon,
  Input,
  Modal,
  PageHeader,
  Radio,
  Ring,
  SearchBox,
  Stat,
  Tabs,
  Textarea,
  toast,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import {
  effectiveExitAutoActions,
  EXIT_AUTO_ACTIONS_DEFAULT,
  type ExitAutoActions,
  type ExitAutoRunLog,
} from '@/lib/notice-period';
import '../emp-styles.css';

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'manager'];
const HR_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const DAY_MS = 86400000;

/** Statuses that mean the resignation is approved and notice is being served. */
const APPROVED_STATUSES = ['approved', 'notice_period', 'completed'];
const PENDING_STATUSES = ['pending', 'pending_approval'];

// ─── BUG_539 — one colour per state (readable on a light background) ──────
const COLORS = {
  /** Notice active, LWD more than 20 days away. */
  active: '#059669',
  /** LWD within 20 days. */
  dueSoon: '#d97706',
  /** LWD within 7 days / relieving today / overdue. */
  dueNow: '#dc2626',
  /** Completed / released / cancelled / rejected — information only. */
  done: '#64748b',
  /** Pending approval — muted; no progress drawn. */
  muted: '#94a3b8',
  /** Early release granted. */
  early: '#0d9488',
  /** Notice waived. */
  waived: '#7c3aed',
} as const;

/** Fallback shown when a row has no stored checklist yet (server seeds the
 * same list on PATCH, so toggling these still persists correctly). */
const DEFAULT_CHECKLIST_ITEMS: ExitStep[] = [
  { item: 'Assets return', done: false },
  { item: 'Access / ID card', done: false },
  { item: 'Knowledge handover', done: false },
  { item: 'Finance clearance', done: false },
  { item: 'HR clearance', done: false },
];

// ─── Types ────────────────────────────────────────────────────────────────

/** BUG_542 — a clearance step (config-built steps carry owner + due date). */
interface ExitStep {
  item: string;
  done: boolean;
  owner?: string | null;
  when?: string | null;
  dueDate?: string | null;
  completedAt?: string | null;
  completedBy?: string | null;
}

interface TrackerConfig {
  buyoutAllowed: boolean;
  earlyReleaseAllowed: boolean;
  /** BUG_544 — 'approval' | 'resignation_date' */
  noticeStarts: 'approval' | 'resignation_date';
}

interface ResignationRow {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  designation: string;
  resignationDate: string | null;
  lastWorkingDate: string | null;
  /** Notice days stored on the resignation row (authoritative once approved). */
  noticePeriodDays: number;
  /** Notice days from the Probation & Notice config (BUG_533 projection source). */
  configNoticeDays: number;
  /** True when the notice was manually adjusted (buyout / extension / early release). */
  noticeAdjusted: boolean;
  /** resignationDate(+createdAt fallback) + configNoticeDays, computed server-side. */
  projectedLastWorkingDate: string | null;
  /** True when the stored lastWorkingDate is authoritative (approved + valid). */
  lwdAuthoritative: boolean;
  /** BUG_544 — final approval timestamp (notice start under the 'approval' policy). */
  approvedAt: string | null;
  isNoticePeriodWaived: boolean;
  status: string;
  exitChecklist: ExitStep[];
  /** BUG_542 — pending | in_progress | completed */
  clearanceStatus: string;
  buyoutDays: number | null;
  earlyRelease: boolean;
  /** BUG_541 — per-exit override of the tenant auto-actions + run log */
  autoActionsOverride: Record<string, unknown> | null;
  autoRun: ExitAutoRunLog | null;
  createdAt: string;
}

type NpStatusKey =
  | 'serving'
  | 'pending'
  | 'early_release'
  | 'waived'
  | 'released'
  | 'rejected'
  | 'cancelled';

interface NpRow {
  row: ResignationRow;
  key: NpStatusKey;
  label: string;
  /** Badge tone (shadcn-emp badge classes). */
  tone: 'gray' | 'green' | 'amber' | 'red' | 'purple';
  /** Track / number colour (BUG_539). */
  color: string;
  /** Sort bucket — serving notice first, rejected/cancelled last. */
  rank: number;
  approved: boolean;
  pending: boolean;
  /** Displayed last working day (authoritative or projected). */
  lwd: Date | null;
  /** True when the displayed LWD is a projection, not an approved fact. */
  lwdProjected: boolean;
  noticeDays: number;
  daysRemaining: number | null;
  /** Days of notice already served (approved rows only — BUG_544). */
  servedDays: number | null;
  progressPct: number | null;
  resigDate: Date | null;
  /** BUG_544 — the date the notice period runs from (policy dependent). */
  startDate: Date | null;
}

type AdjKind = 'Extend' | 'Shorten' | 'Waive remaining';

interface AdjState {
  kind: AdjKind;
  days: string;
  reason: string;
  /** Who should sign the adjustment off — recorded with the request's approval history. */
  approver: string;
}

/** BUG_541 — Auto-actions card state (tenant defaults + per-exit override). */
interface AutoActionsState {
  defaults: ExitAutoActions;
  override: Record<string, unknown> | null;
  effective: ExitAutoActions;
  run: ExitAutoRunLog | null;
  canEdit: boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────

/** Local-midnight timestamp so day math ignores time-of-day skew. */
function startOfDayMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function toDate(v: unknown): Date | null {
  if (!v) return null;
  const d = new Date(String(v));
  return isNaN(d.getTime()) ? null : d;
}

function fmtDate(v: string | Date | null | undefined): string {
  const d = v instanceof Date ? v : toDate(v);
  if (!d) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Formats a UTC ISO date by its calendar date-part (no timezone skew). */
function fmtIsoDay(v: string | null | undefined): string {
  if (!v) return '—';
  const s = String(v).slice(0, 10);
  const [y, m, d] = s.split('-').map(Number);
  if (!y || !m || !d) return '—';
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function sanitizeChecklist(raw: unknown): ExitStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((it): it is Record<string, unknown> =>
      Boolean(it) && typeof it === 'object' && typeof (it as Record<string, unknown>).item === 'string')
    .map((it) => {
      const step: ExitStep = { item: String(it.item), done: it.done === true };
      for (const key of ['owner', 'when', 'dueDate', 'completedAt', 'completedBy'] as const) {
        const v = it[key];
        if (typeof v === 'string' && v) step[key] = v;
      }
      return step;
    });
}

/** BUG_540 — a tracker row must belong to a real, identifiable employee. */
function isTrackableEmployeeRow(r: ResignationRow): boolean {
  return Boolean(r.employeeId) && Boolean(r.employeeName) && r.employeeName !== 'Unknown';
}

function toResignationRow(r: Record<string, unknown>): ResignationRow {
  const noticeDays = Number(r.noticePeriodDays);
  const configDays = Number(r.configNoticeDays);
  const buyout = Number(r.buyoutDays);
  const approvedAt = typeof r.approvedAt === 'string' ? r.approvedAt : null;
  return {
    id: typeof r.id === 'string' ? r.id : '',
    employeeId: typeof r.employeeId === 'string' ? r.employeeId : '',
    employeeName: typeof r.employeeName === 'string' && r.employeeName ? r.employeeName : 'Unknown',
    employeeCode: typeof r.employeeCode === 'string' && r.employeeCode ? r.employeeCode : '—',
    department: typeof r.department === 'string' && r.department ? r.department : '—',
    designation: typeof r.designation === 'string' && r.designation ? r.designation : '—',
    resignationDate: typeof r.resignationDate === 'string' ? r.resignationDate : null,
    lastWorkingDate: typeof r.lastWorkingDate === 'string' ? r.lastWorkingDate : null,
    noticePeriodDays: Number.isFinite(noticeDays) ? noticeDays : 0,
    configNoticeDays: Number.isFinite(configDays) ? configDays : 0,
    noticeAdjusted: r.noticeAdjusted === true || (Number.isFinite(buyout) && buyout > 0) || r.earlyRelease === true,
    projectedLastWorkingDate:
      typeof r.projectedLastWorkingDate === 'string' ? r.projectedLastWorkingDate : null,
    lwdAuthoritative: r.lwdAuthoritative === true,
    approvedAt,
    isNoticePeriodWaived: r.isNoticePeriodWaived === true,
    status: typeof r.status === 'string' ? r.status : 'pending',
    exitChecklist: sanitizeChecklist(r.exitChecklist),
    clearanceStatus: typeof r.clearanceStatus === 'string' ? r.clearanceStatus : 'pending',
    buyoutDays: Number.isFinite(buyout) && buyout > 0 ? buyout : null,
    earlyRelease: r.earlyRelease === true,
    autoActionsOverride:
      r.autoActionsOverride && typeof r.autoActionsOverride === 'object'
        ? (r.autoActionsOverride as Record<string, unknown>)
        : null,
    autoRun: r.autoRun && typeof r.autoRun === 'object' ? (r.autoRun as ExitAutoRunLog) : null,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
  };
}

/**
 * BUG_533 / BUG_543 / BUG_544 — single derivation per row:
 *  - displayed LWD = stored lastWorkingDate ONLY when approved (authoritative),
 *    otherwise the projected LWD (resignation date + config notice days);
 *  - notice days = stored noticePeriodDays (minus bought-out days) once approved
 *    or adjusted, otherwise the Probation & Notice config projection;
 *  - days remaining = displayed LWD − today, floored at 0 (approved rows only);
 *  - progress = elapsed since the notice start / notice days clamped — computed
 *    for approved rows only; pending requests show no progress (BUG_544);
 *  - status chips: Pending approval / Serving Notice / Early release / Notice
 *    waived / Released / Rejected / Cancelled.
 */
function deriveRow(r: ResignationRow, now: Date, noticeStarts: 'approval' | 'resignation_date'): NpRow {
  const status = String(r.status || 'pending').toLowerCase();
  const pending = PENDING_STATUSES.includes(status);
  const approved = APPROVED_STATUSES.includes(status);
  const rejected = status === 'rejected';
  const cancelled = status === 'cancelled' || status === 'withdrawn';
  const waived = approved && r.isNoticePeriodWaived;
  const earlyRelease = approved && r.earlyRelease;

  const storedDays = Math.max(0, Math.round(Number(r.noticePeriodDays) || 0));
  const boughtOut = Math.max(0, Math.round(Number(r.buyoutDays) || 0));
  // BUG_543 — approved / adjusted rows: the stored (approval-time) notice days
  // minus bought-out days are authoritative; pending rows show the config
  // projection (same computation the approval will persist).
  const configDays = Math.max(0, Math.round(Number(r.configNoticeDays) || 0));
  const noticeDays = approved || r.noticeAdjusted || boughtOut > 0
    ? Math.max(0, (storedDays || configDays) - boughtOut)
    : Math.max(0, configDays || storedDays);

  const resigDate = toDate(r.resignationDate) || toDate(r.createdAt);
  const approvedDate = toDate(r.approvedAt);
  const storedLwd = toDate(r.lastWorkingDate);
  const projectedLwd = toDate(r.projectedLastWorkingDate);

  let lwd: Date | null = null;
  let lwdProjected = false;
  if (approved) {
    if (storedLwd) {
      lwd = storedLwd;
    } else if (projectedLwd) {
      lwd = projectedLwd;
      lwdProjected = true;
    }
  } else if (pending) {
    if (projectedLwd) {
      lwd = projectedLwd;
      lwdProjected = true;
    }
  } else {
    // Rejected / cancelled — informational only; no notice is being served.
    lwd = storedLwd || projectedLwd;
    lwdProjected = !storedLwd && Boolean(projectedLwd);
  }

  const todayStart = startOfDayMs(now);
  // BUG_544 — pending requests have NOT started their notice: no days left.
  const daysRemaining = approved && lwd
    ? Math.max(0, Math.ceil((startOfDayMs(lwd) - todayStart) / DAY_MS))
    : null;

  // BUG_544 — the notice period starts per policy: on approval or on the
  // resignation date; approved rows only.
  const startDate = approved
    ? (noticeStarts === 'approval' && approvedDate ? approvedDate : resigDate) || resigDate
    : null;

  let progressPct: number | null = null;
  let servedDays: number | null = null;
  if (approved && !waived && noticeDays > 0 && startDate && lwd) {
    const total = Math.max(1, Math.ceil((startOfDayMs(lwd) - startOfDayMs(startDate)) / DAY_MS));
    const elapsed = Math.max(0, Math.floor((todayStart - startOfDayMs(startDate)) / DAY_MS));
    servedDays = Math.min(elapsed, total);
    progressPct = Math.min(100, Math.max(0, Math.round((elapsed / total) * 100)));
  }

  let key: NpStatusKey;
  let label: string;
  let tone: NpRow['tone'];
  let color: string;
  let rank: number;
  if (rejected) {
    key = 'rejected'; label = 'Rejected'; tone = 'red'; color = COLORS.done; rank = 6;
  } else if (cancelled) {
    key = 'cancelled'; label = 'Cancelled'; tone = 'gray'; color = COLORS.done; rank = 7;
  } else if (pending) {
    key = 'pending'; label = 'Pending approval'; tone = 'gray'; color = COLORS.muted; rank = 1;
  } else if (waived) {
    key = 'waived'; label = 'Notice waived'; tone = 'purple'; color = COLORS.waived; rank = 4;
  } else if (earlyRelease && daysRemaining !== null && daysRemaining > 0) {
    key = 'early_release'; label = 'Early release'; tone = 'green'; color = COLORS.early; rank = 2;
  } else if (approved && daysRemaining !== null && daysRemaining > 7) {
    key = 'serving'; label = 'Serving notice'; tone = 'green'; color = COLORS.active; rank = 0;
  } else if (approved && daysRemaining !== null && daysRemaining > 0) {
    // Within the last week — still serving, shown as urgent.
    key = 'serving'; label = daysRemaining <= 1 ? 'Relieving soon' : 'Due soon'; tone = 'amber'; color = COLORS.dueSoon; rank = 0;
  } else {
    // Approved and the last working day has arrived / passed — released.
    key = 'released'; label = 'Released'; tone = 'gray'; color = COLORS.done; rank = 3;
  }

  return {
    row: r, key, label, tone, color, rank, approved, pending,
    lwd, lwdProjected, noticeDays, daysRemaining, servedDays, progressPct, resigDate, startDate,
  };
}

/** BUG_533 summary rule: 'Under Notice Period' = approved separations with
 *  LWD >= today (pending requests are never counted — BUG_544). */
function isUnderNotice(d: NpRow, todayStart: number): boolean {
  return d.approved && !d.pending && d.lwd !== null && startOfDayMs(d.lwd) >= todayStart;
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function NoticePeriodTrackerPage() {
  const router = useRouter();
  const userRole = useAuthStore((s) => s.user?.role) || '';
  const allowed = ALLOWED_ROLES.includes(userRole);
  const isHRAdmin = HR_ADMIN_ROLES.includes(userRole);

  const [records, setRecords] = useState<ResignationRow[]>([]);
  const [config, setConfig] = useState<TrackerConfig>({
    buyoutAllowed: false,
    earlyReleaseAllowed: false,
    noticeStarts: EXIT_AUTO_ACTIONS_DEFAULT.noticeStarts,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState('');
  // Master–detail selection + Adjust notice modal
  const [selId, setSelId] = useState('');
  const [adj, setAdj] = useState<AdjState | null>(null);
  // Filters
  const [tab, setTab] = useState('All');
  const [query, setQuery] = useState('');
  // BUG_541 — Auto-actions (tenant defaults, per-exit override, run log)
  const [auto, setAuto] = useState<AutoActionsState | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);

  /* ── BUG_541 — Auto-actions: tenant defaults (+ the selected exit's override) ── */
  const loadAutoActions = useCallback(async (resignationId: string) => {
    try {
      const q = resignationId ? `?resignationId=${encodeURIComponent(resignationId)}` : '';
      const res = await fetch(`/api/separation/auto-actions${q}`, { headers: getAuthHeaders(), cache: 'no-store' });
      const data = (await res.json()) as Partial<AutoActionsState> & { error?: string };
      if (!res.ok || data.error) return;
      setAuto({
        defaults: { ...EXIT_AUTO_ACTIONS_DEFAULT, ...(data.defaults || {}) },
        override: data.override ?? null,
        effective: effectiveExitAutoActions({ ...EXIT_AUTO_ACTIONS_DEFAULT, ...(data.defaults || {}) }, data.override ?? null),
        run: data.run ?? null,
        canEdit: data.canEdit === true,
      });
    } catch { /* card keeps the last state */ }
  }, []);

  /* ── BUG_541 — run the enabled actions for this tenant (HR/admin only) ── */
  const runAutoActions = useCallback(async (): Promise<Record<string, number> | null> => {
    try {
      const res = await fetch('/api/separation/auto-actions/run', { method: 'POST', headers: getAuthHeaders() });
      const data = (await res.json()) as Record<string, number> & { error?: string };
      if (!res.ok || data.error) return null;
      return data;
    } catch { return null; }
  }, []);

  const fetchRecords = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      // BUG_540 — tracker=1 keeps only complete resignation applications
      const res = await fetch('/api/employees/resignation?limit=500&tracker=1', {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof data?.error === 'string' ? data.error : 'Failed to load resignation records',
        );
      }
      const raw = Array.isArray(data.resignations)
        ? (data.resignations as Array<Record<string, unknown>>)
        : [];
      // BUG_540 — defense in depth: drop any row without an identifiable employee
      setRecords(raw.map(toResignationRow).filter(isTrackableEmployeeRow));
      if (data.config && typeof data.config === 'object') {
        const cfg = data.config as Record<string, unknown>;
        setConfig({
          buyoutAllowed: cfg.buyoutAllowed === true,
          earlyReleaseAllowed: cfg.earlyReleaseAllowed === true,
          noticeStarts: cfg.noticeStarts === 'approval' ? 'approval' : 'resignation_date',
        });
      }
    } catch (err) {
      console.error('[NoticePeriodTracker] fetch failed:', err);
      setLoadError(err instanceof Error ? err.message : 'Failed to load resignation records');
      toast('Failed to load resignation records', 'red');
    } finally {
      setLoading(false);
    }
  }, []);

  // queueMicrotask keeps the fetch out of the synchronous effect body
  // (same pattern as the rest of the employee module pages).
  useEffect(() => {
    queueMicrotask(() => {
      if (!allowed) { setLoading(false); return; }
      void (async () => {
        // BUG_541 — HR/admin: execute the enabled auto-actions once per visit
        // (the daily cron covers the days nobody opens the tracker), then load.
        if (isHRAdmin) await runAutoActions();
        await fetchRecords();
      })();
    });
  }, [allowed, isHRAdmin, fetchRecords, runAutoActions]);

  useEffect(() => {
    void loadAutoActions('');
  }, [loadAutoActions]);

  /* ── BUG_541 — toggle one auto-action (tenant default or per-exit override) ── */
  const toggleAutoAction = async (key: 'remindOwners' | 'itRevocation' | 'startFnf' | 'raiseBackfill') => {
    if (!auto || autoBusy) return;
    if (!auto.canEdit) {
      toast('Only HR/Admin can change the auto-actions', 'red');
      return;
    }
    const selResig = sel?.row.id || '';
    const usingOverride = Boolean(selResig && auto.override);
    const next = !auto.effective[key];
    setAutoBusy(true);
    try {
      const res = await fetch('/api/separation/auto-actions', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(usingOverride ? { [key]: next, resignationId: selResig } : { [key]: next }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data.error) {
        toast(String(data.error || 'Could not save the auto-action'), 'red');
      } else {
        toast(usingOverride ? 'Saved for this exit' : 'Auto-action saved for the tenant');
        await loadAutoActions(selResig);
      }
    } catch {
      toast('Could not save the auto-action', 'red');
    }
    setAutoBusy(false);
  };

  /* ── BUG_541 — switch between the tenant defaults and a per-exit override ── */
  const setExitOverrideMode = async (on: boolean) => {
    const selResig = sel?.row.id || '';
    if (!auto || autoBusy || !selResig) return;
    if (!auto.canEdit) {
      toast('Only HR/Admin can change the auto-actions', 'red');
      return;
    }
    setAutoBusy(true);
    try {
      const res = await fetch('/api/separation/auto-actions', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(on ? { ...auto.effective, resignationId: selResig } : { clearOverride: true, resignationId: selResig }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data.error) toast(String(data.error || 'Could not save the override'), 'red');
      else toast(on ? 'Auto-actions now overridden for this exit' : 'This exit follows the tenant defaults again');
      await loadAutoActions(selResig);
    } catch {
      toast('Could not save the override', 'red');
    }
    setAutoBusy(false);
  };

  /* ── BUG_544 — notice-start policy (tenant default, or per-exit when overridden) ── */
  const setNoticeStarts = async (value: 'approval' | 'resignation_date') => {
    if (!auto || autoBusy || !auto.canEdit) {
      toast('Only HR/Admin can change the notice policy', 'red');
      return;
    }
    const selResig = sel?.row.id || '';
    const usingOverride = Boolean(selResig && auto.override);
    setAutoBusy(true);
    try {
      const res = await fetch('/api/separation/auto-actions', {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify({ noticeStarts: value, ...(usingOverride ? { resignationId: selResig } : {}) }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data.error) toast(String(data.error || 'Could not save the policy'), 'red');
      else {
        toast(`Notice period starts on ${value === 'approval' ? 'approval' : 'the resignation date'}`);
        setConfig((c) => ({ ...c, noticeStarts: value }));
        await loadAutoActions(selResig);
      }
    } catch {
      toast('Could not save the policy', 'red');
    }
    setAutoBusy(false);
  };

  /* ── BUG_542 — mark one clearance step done (persist JSONB + clearance status) ── */
  const toggleChecklistItem = async (row: ResignationRow, item: string, done: boolean) => {
    setBusyKey(`${row.id}:${item}`);
    try {
      const res = await fetch(`/api/employees/resignation/${row.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'checklist', item, done }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) {
        toast(String(data?.error || 'Action failed'), 'red');
      } else if (Array.isArray(data.exitChecklist)) {
        const updated = sanitizeChecklist(data.exitChecklist);
        setRecords((prev) => prev.map((r) => (
          r.id === row.id
            ? { ...r, exitChecklist: updated, clearanceStatus: String(data.clearanceStatus || r.clearanceStatus) }
            : r
        )));
        // BUG_541 — clearance complete: let the enabled F&F auto-action fire now
        if (data.clearanceStatus === 'completed' && isHRAdmin) {
          void runAutoActions().then(() => { void loadAutoActions(row.id); });
        }
      }
    } catch {
      toast('Action failed', 'red');
    }
    setBusyKey('');
  };

  /* ── BUG_542 — rebuild the checklist from Onboarding & Separation (HR/admin) ── */
  const syncChecklist = async (row: ResignationRow) => {
    setBusyKey(`${row.id}:sync`);
    try {
      const res = await fetch(`/api/employees/resignation/${row.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'sync_checklist' }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) {
        toast(String(data?.error || 'Action failed'), 'red');
      } else if (Array.isArray(data.exitChecklist)) {
        const updated = sanitizeChecklist(data.exitChecklist);
        setRecords((prev) => prev.map((r) => (
          r.id === row.id
            ? { ...r, exitChecklist: updated, clearanceStatus: String(data.clearanceStatus || r.clearanceStatus) }
            : r
        )));
        toast(`Checklist rebuilt from Onboarding & Separation (${updated.length} steps)`);
      }
    } catch {
      toast('Action failed', 'red');
    }
    setBusyKey('');
  };

  /* ── Adjust notice — Extend / Shorten (buyout) / Waive remaining (release) ── */
  const applyAdjustment = async () => {
    if (!adj || !sel) return;
    if (!adj.reason.trim()) {
      toast('Reason for the adjustment is required', 'red');
      return;
    }
    const row = sel.row;
    // The approver travels with the reason so it lands in the request's approval history.
    const comments = `[Approver: ${adj.approver}] ${adj.reason}`;
    let body: Record<string, unknown> = {};
    if (adj.kind === 'Extend' || adj.kind === 'Shorten') {
      const days = Math.round(Number(adj.days));
      if (!Number.isFinite(days) || days <= 0) {
        toast('Enter a positive number of days', 'red');
        return;
      }
      if (adj.kind === 'Shorten') {
        if (!config.buyoutAllowed) {
          toast('Notice buyout is disabled in the Notice Policy', 'red');
          return;
        }
        body = { action: 'buyout', buyoutDays: days, comments };
      } else {
        body = { action: 'extend', extendDays: days, comments };
      }
    } else {
      if (!config.earlyReleaseAllowed) {
        toast('Early release is disabled in the Notice Policy', 'red');
        return;
      }
      body = { action: 'early_release', comments };
    }

    setBusyKey(`${row.id}:adj`);
    try {
      const res = await fetch(`/api/employees/resignation/${row.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) {
        toast(String(data?.error || 'Action failed'), 'red');
      } else {
        const kindMsg: Record<AdjKind, string> = {
          'Extend': `Notice extended — last working day moved to ${fmtDate(data.lastWorkingDate as string)}`,
          'Shorten': `Notice shortened — last working day moved to ${fmtDate(data.lastWorkingDate as string)}`,
          'Waive remaining': `Remaining notice waived — last working day is ${fmtDate(data.lastWorkingDate as string)}`,
        };
        toast(kindMsg[adj.kind]);
        setAdj(null);
        await fetchRecords();
      }
    } catch {
      toast('Action failed', 'red');
    }
    setBusyKey('');
  };

  /* ── BUG_533 — per-row derivation (single source of truth for the list).
     BUG_544 — the notice-start policy is the tenant default unless the exit
     carries a per-exit override (BUG_541). ── */
  const derived = useMemo(() => {
    const now = new Date();
    return records
      .map((r) => {
        const override = r.autoActionsOverride?.noticeStarts;
        const policy = override === 'approval' || override === 'resignation_date' ? override : config.noticeStarts;
        return deriveRow(r, now, policy);
      })
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        const da = a.daysRemaining === null ? Number.MAX_SAFE_INTEGER : a.daysRemaining;
        const dbv = b.daysRemaining === null ? Number.MAX_SAFE_INTEGER : b.daysRemaining;
        if (da !== dbv) return da - dbv;
        return (a.row.employeeName || '').localeCompare(b.row.employeeName || '');
      });
  }, [records, config.noticeStarts]);

  /* ── Reference Stat tiles ── */
  const summary = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDayMs(now);
    let serving = 0;
    let lwd15 = 0;
    let buyouts = 0;
    let readyFF = 0;
    for (const d of derived) {
      const under = isUnderNotice(d, todayStart);
      if (under) {
        serving++;
        if (d.daysRemaining !== null && d.daysRemaining <= 15) lwd15++;
        if (d.row.clearanceStatus === 'completed' || (d.row.exitChecklist.length > 0 && d.row.exitChecklist.every((c) => c.done))) readyFF++;
      }
      if (d.row.buyoutDays && d.row.buyoutDays > 0) buyouts++;
    }
    return { serving, lwd15, buyouts, readyFF };
  }, [derived]);

  /* ── BUG_532 / BUG_544 — filter tabs with live counts (pending separate) ── */
  const tabCounts = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDayMs(now);
    const counts: Record<string, number> = {
      All: derived.length,
      'Under Notice': 0,
      'Pending Approval': 0,
      'Serving Notice': 0,
      Released: 0,
    };
    for (const d of derived) {
      if (isUnderNotice(d, todayStart)) counts['Under Notice']++;
      if (d.pending) counts['Pending Approval']++;
      if (d.key === 'serving') counts['Serving Notice']++;
      if (d.key === 'released' || d.key === 'early_release' || d.key === 'waived') counts.Released++;
    }
    return counts;
  }, [derived]);

  const matchesTab = (d: NpRow, tabKey: string, todayStart: number): boolean => {
    if (tabKey === 'Under Notice') return isUnderNotice(d, todayStart);
    if (tabKey === 'Pending Approval') return d.pending;
    if (tabKey === 'Serving Notice') return d.key === 'serving';
    if (tabKey === 'Released') return d.key === 'released' || d.key === 'early_release' || d.key === 'waived';
    return true;
  };

  const filtered = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDayMs(now);
    const q = query.trim().toLowerCase();
    return derived.filter((d) => {
      if (!matchesTab(d, tab, todayStart)) return false;
      if (!q) return true;
      return [d.row.employeeName, d.row.employeeCode, d.row.department, d.row.designation]
        .some((v) => v.toLowerCase().includes(q));
    });
  }, [derived, tab, query]);

  /* ── BUG_544 — pending requests are listed apart from the live notice rows ── */
  const liveRows = useMemo(() => filtered.filter((d) => !d.pending), [filtered]);
  const pendingRows = useMemo(() => filtered.filter((d) => d.pending), [filtered]);

  /* ── Master–detail selection — plain render-time fallback to the first row
     (derive-during-render keeps the React Compiler happy — no manual memo) ── */
  const sel = filtered.find((d) => d.row.id === selId) || filtered[0] || null;

  // BUG_541 — reload the override / run log whenever the selected exit changes
  useEffect(() => {
    void loadAutoActions(sel?.row.id || '');
  }, [sel?.row.id, loadAutoActions]);

  /* ── CSV export of the visible rows ── */
  const exportCsv = () => {
    const head = ['Employee', 'Code', 'Designation', 'Department', 'Resignation date', 'Notice days', 'Last working day', 'Days remaining', 'Progress %', 'Status', 'Clearance', 'Clearance status'];
    const lines = filtered.map((d) => [
      d.row.employeeName,
      d.row.employeeCode,
      d.row.designation,
      d.row.department,
      fmtDate(d.resigDate),
      String(d.noticeDays),
      fmtDate(d.lwd),
      d.daysRemaining === null ? '—' : String(d.daysRemaining),
      d.progressPct === null ? '—' : `${d.progressPct}%`,
      d.label,
      d.row.exitChecklist.length ? `${d.row.exitChecklist.filter((c) => c.done).length}/${d.row.exitChecklist.length}` : '—',
      d.row.clearanceStatus || '—',
    ]);
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [head, ...lines].map((r) => r.map(esc).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `notice-period-tracker-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${filtered.length} record${filtered.length === 1 ? '' : 's'}`);
  };

  const openAdj = () => {
    if (!sel) return;
    const canShorten = isHRAdmin && config.buyoutAllowed;
    const canWaive = isHRAdmin && config.earlyReleaseAllowed && !sel.row.earlyRelease;
    const kinds: AdjKind[] = ['Extend', ...(canShorten ? ['Shorten' as AdjKind] : []), ...(canWaive ? ['Waive remaining' as AdjKind] : [])];
    setAdj({ kind: kinds[0], days: '7', reason: '', approver: 'HR Head' });
  };

  const adjKinds: AdjKind[] = useMemo(() => {
    const canShorten = isHRAdmin && config.buyoutAllowed;
    const canWaive = isHRAdmin && config.earlyReleaseAllowed && !(sel?.row.earlyRelease);
    return ['Extend', ...(canShorten ? ['Shorten' as AdjKind] : []), ...(canWaive ? ['Waive remaining' as AdjKind] : [])];
  }, [isHRAdmin, config, sel]);

  if (!allowed) {
    return (
      <div className="content-in">
        <PageHeader icon="hourglass" title="Notice Period Tracker"
          sub="Live notice-period state for every resignation application" />
        <Card title="Notice Period Tracker">
          <div style={{ padding: '28px 0', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div className="strong">You do not have permission to view the Notice Period Tracker</div>
            <div className="muted xs" style={{ marginTop: 4 }}>
              This page is available to HR, admin and manager roles only
            </div>
          </div>
        </Card>
      </div>
    );
  }

  const checklist = sel
    ? (sel.row.exitChecklist.length ? sel.row.exitChecklist : DEFAULT_CHECKLIST_ITEMS)
    : [];
  const clrDoneCount = checklist.filter((c) => c.done).length;
  const checklistFromConfig = checklist.some((c) => c.owner);
  const selAdjustable = Boolean(
    sel && isHRAdmin && [...PENDING_STATUSES, ...APPROVED_STATUSES].includes(sel.row.status.toLowerCase()) && adjKinds.length > 0,
  );

  /** BUG_539 — ring colour follows the days-left urgency of the selected exit. */
  const ringColor = (d: NpRow | null): string => {
    if (!d || d.pending) return COLORS.muted;
    if (d.key === 'early_release') return COLORS.early;
    if (d.daysRemaining === null || d.daysRemaining <= 7) return COLORS.dueNow;
    if (d.daysRemaining <= 20) return COLORS.dueSoon;
    return COLORS.active;
  };

  /** BUG_539 / BUG_532 — one notice-timeline row (name, code · designation, progress track, days left, status + clearance). */
  const renderRow = (d: NpRow) => {
    const doneCount = d.row.exitChecklist.filter((c) => c.done).length;
    const clrTotal = d.row.exitChecklist.length || DEFAULT_CHECKLIST_ITEMS.length;
    const showTrack = d.progressPct !== null;
    return (
      <div
        key={d.row.id}
        className={`nt-row click ${sel?.row.id === d.row.id ? 'nt-sel' : ''}`}
        onClick={() => setSelId(d.row.id)}
        role="button"
        tabIndex={0}
        aria-pressed={sel?.row.id === d.row.id}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelId(d.row.id); }
        }}
      >
        <div className="row g10">
          <Avatar name={d.row.employeeName} />
          <div style={{ minWidth: 0 }}>
            <div className="strong">{d.row.employeeName}</div>
            {/* BUG_540 — the employee's own code + designation */}
            <div className="muted xs">{d.row.employeeCode} · {d.row.designation}</div>
          </div>
        </div>
        <div className="nt-cell-track">
          <div className={`nt-track ${d.pending ? 'nt-track-idle' : ''}`}>
            {/* BUG_544 — pending requests draw no progress; BUG_539 — colour per state */}
            <i style={{ width: `${showTrack ? d.progressPct : 0}%`, background: d.color }} />
          </div>
          <div className="nt-lbl">
            <span>{fmtDate(d.resigDate)}</span>
            <span>
              {d.pending
                ? 'Awaiting approval — notice not started'
                : `${d.servedDays ?? 0}/${d.noticeDays || 0} days served`}
            </span>
            <span>
              {d.lwdProjected ? 'Projected LWD ' : 'LWD '}{fmtDate(d.lwd)}
            </span>
          </div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <b style={{ fontSize: 20, color: d.color }}>
            {d.pending ? '—' : (d.daysRemaining === null ? '—' : Math.max(0, d.daysRemaining))}
          </b>
          <div className="muted xs">{d.pending ? 'awaiting approval' : 'days left'}</div>
        </div>
        <div className="nt-cell-status" style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
          <Badge tone={d.tone}>{d.label}</Badge>
          <span className="muted xs">Clearance {doneCount}/{clrTotal}</span>
        </div>
      </div>
    );
  };

  const remindDays = auto?.effective.remindBeforeDays ?? EXIT_AUTO_ACTIONS_DEFAULT.remindBeforeDays;
  const autoItems: Array<{ key: 'remindOwners' | 'itRevocation' | 'startFnf' | 'raiseBackfill'; label: string; hint: string; done: (run: ExitAutoRunLog | null) => string | null }> = [
    { key: 'remindOwners', label: `Remind step owners ${remindDays} day${remindDays === 1 ? '' : 's'} before due`, hint: 'Notification to the configured owner (and HR) when a clearance step is due', done: (run) => (run?.remindedSteps && Object.keys(run.remindedSteps).length ? `${Object.keys(run.remindedSteps).length} reminder(s) sent` : null) },
    { key: 'itRevocation', label: 'Trigger IT access revocation on LWD', hint: 'IT/HR notified and the login disabled on the last working day', done: (run) => (run?.itRevokedAt ? `Revoked ${fmtDate(run.itRevokedAt)}` : null) },
    { key: 'startFnf', label: 'Start F&F once all clearance steps are done', hint: 'Pending Full & Final settlement created when clearance completes', done: (run) => (run?.fnfStartedAt ? `F&F started ${fmtDate(run.fnfStartedAt)}` : null) },
    { key: 'raiseBackfill', label: 'Raise a backfill request in Recruitment', hint: 'Replacement requisition for the same position once the exit is approved', done: (run) => (run?.backfillRequisitionId ? 'Backfill raised' : null) },
  ];

  return (
    <div className="content-in">
      <PageHeader
        icon="hourglass"
        title="Notice Period Tracker"
        sub="Live view of everyone serving notice. Adjust notice periods and manage each person's exit clearance."
        actions={
          <>
            <Btn icon="download" onClick={exportCsv}>Export</Btn>
            <Btn icon="settings" onClick={() => router.push('/employees/configuration')}>Notice Policy</Btn>
          </>
        }
      />

      {loading ? (
        <Card title="Notice timeline">
          <div style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            <span className="muted">Loading resignation applications…</span>
          </div>
        </Card>
      ) : loadError ? (
        <Card title="Notice timeline">
          <div style={{ padding: '32px', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>{loadError}</div>
            <div style={{ marginTop: 10 }}>
              <Btn small onClick={() => { void fetchRecords(); }}>Try again</Btn>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {/* ── Reference Stat tiles ── */}
          <div className="stats4">
            <Stat
              label="Serving notice"
              value={summary.serving}
              tone="green"
              sub="Approved separations inside their notice window"
            />
            <Stat
              label="LWD in next 15 days"
              value={summary.lwd15}
              tone="amber"
              sub="Plan handover & F&F settlement"
            />
            <Stat
              label="Buyout requests"
              value={summary.buyouts}
              tone="purple"
              sub={config.buyoutAllowed ? 'Notice days bought out' : 'Buyouts disabled in Notice Policy'}
            />
            <Stat
              label="Ready for F&F"
              value={summary.readyFF}
              tone="red"
              sub="Every clearance step is done"
            />
          </div>

          <div className="cols-2-1">
            {/* ── Left — Notice timeline (selectable rows) ── */}
            <Card
              pad={false}
              title="Notice timeline"
              sub="Select a person to manage their clearance"
              actions={
                <SearchBox
                  value={query}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
                  placeholder="Search name, ID, department…"
                  w={220}
                />
              }
            >
              <div style={{ padding: '10px 18px 0' }}>
                <Tabs
                  tabs={[
                    ['All', tabCounts.All],
                    ['Under Notice', tabCounts['Under Notice']],
                    ['Pending Approval', tabCounts['Pending Approval']],
                    ['Serving Notice', tabCounts['Serving Notice']],
                    ['Released', tabCounts.Released],
                  ]}
                  value={tab}
                  onChange={(k: string) => setTab(k)}
                />
              </div>

              {filtered.length === 0 ? (
                <div style={{ padding: '40px 18px', textAlign: 'center' }}>
                  <Icon name="hourglass" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
                  <div>No resignation applications in this view.</div>
                  <div className="muted xs">
                    Employees who apply for resignation will appear here with their live notice status
                  </div>
                </div>
              ) : (
                <div style={{ maxHeight: 560, overflowY: 'auto' }}>
                  {liveRows.map(renderRow)}
                  {/* BUG_544 — pending requests shown separately: notice not started */}
                  {pendingRows.length > 0 && (
                    <>
                      <div className="nt-divider">
                        <span>Awaiting approval</span>
                        <small>Notice period starts once approved — no days served yet</small>
                      </div>
                      {pendingRows.map(renderRow)}
                    </>
                  )}
                </div>
              )}
            </Card>

            {/* ── Right — selected person's clearance + auto-actions ── */}
            <div className="stack">
              {sel ? (
                <Card
                  title={`${sel.row.employeeName} · Exit clearance`}
                  sub="Click a step's status to mark it done — owners, HR and the reporting manager can update it"
                  actions={
                    <>
                      {sel.row.employeeId ? (
                        <Btn small icon="eye" onClick={() => router.push(`/employees/${sel.row.employeeId}`)}>Profile</Btn>
                      ) : null}
                      {isHRAdmin ? (
                        <Btn small icon="refresh" disabled={busyKey === `${sel.row.id}:sync`} onClick={() => { void syncChecklist(sel.row); }}>
                          {busyKey === `${sel.row.id}:sync` ? 'Rebuilding…' : 'From configuration'}
                        </Btn>
                      ) : null}
                      {selAdjustable ? (
                        <Btn small icon="calendar" onClick={openAdj}>Adjust notice</Btn>
                      ) : null}
                    </>
                  }
                >
                  <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginBottom: 12 }}>
                    <Ring
                      value={sel.pending ? 0 : (sel.daysRemaining ?? 0)}
                      max={sel.noticeDays || 1}
                      size={86}
                      label={sel.pending ? '—' : (sel.daysRemaining === null ? '—' : Math.max(0, sel.daysRemaining))}
                      sub={sel.pending ? 'awaiting approval' : 'days left'}
                      color={ringColor(sel)}
                    />
                    <dl className="mini" style={{ margin: 0, flex: 1 }}>
                      <dt>Notice</dt>
                      <dd>
                        {sel.noticeDays} days
                        {sel.row.buyoutDays ? <span className="muted xs"> · {sel.row.buyoutDays}d bought out</span> : null}
                      </dd>
                      <dt>Started</dt>
                      <dd>
                        {sel.pending ? fmtDate(sel.resigDate) : fmtDate(sel.startDate)}
                        {!sel.pending && config.noticeStarts === 'approval' ? <span className="muted xs"> (on approval)</span> : null}
                      </dd>
                      <dt>LWD</dt>
                      <dd>
                        {fmtDate(sel.lwd)}
                        {sel.pending && sel.lwdProjected ? <Badge tone="amber">pending approval</Badge> : null}
                      </dd>
                    </dl>
                  </div>

                  <div className="row g6 wrap" style={{ marginBottom: 10 }}>
                    <Badge tone={sel.tone}>{sel.label}</Badge>
                    {sel.row.earlyRelease ? <Badge tone="green">Early release granted</Badge> : null}
                    <span className="muted xs">{sel.row.designation} · {sel.row.department}</span>
                  </div>

                  {/* ── Exit clearance editor — reference clr-editor look ── */}
                  <div className="clr">
                    <div className="clr-top">
                      <div>
                        <b>{clrDoneCount}<span>/{checklist.length}</span></b>
                        <small>steps cleared{sel.lwd ? ` · LWD ${fmtDate(sel.lwd)}` : ''}{checklistFromConfig ? ' · from Onboarding & Separation' : ''}</small>
                      </div>
                      {/* BUG_542 — clearance status follows the steps */}
                      <Badge tone={checklist.length > 0 && clrDoneCount === checklist.length ? 'green' : sel.row.clearanceStatus === 'in_progress' ? 'amber' : 'gray'}>
                        {checklist.length > 0 && clrDoneCount === checklist.length
                          ? 'Clearance complete · ready for F&F'
                          : sel.row.clearanceStatus === 'in_progress'
                            ? `In progress · ${checklist.length - clrDoneCount} steps left`
                            : 'Clearance pending'}
                      </Badge>
                    </div>
                    <div className="clr-bar">
                      {checklist.map((c) => <i key={c.item} className={c.done ? 'c-green' : ''} />)}
                    </div>
                    <div className="clr-list">
                      {checklist.map((c, i) => {
                        const busy = busyKey === `${sel.row.id}:${c.item}`;
                        const toggle = () => { void toggleChecklistItem(sel.row, c.item, !c.done); };
                        const overdue = !c.done && c.dueDate && new Date(c.dueDate).getTime() < Date.now() - DAY_MS;
                        return (
                          <div key={c.item} className={`clr-step ${c.done ? 'is-done' : ''}`} style={busy ? { opacity: 0.5 } : undefined}>
                            <span className="clr-n">
                              {c.done ? <Icon name="check" size={11} stroke={3} /> : i + 1}
                            </span>
                            <div className="clr-main">
                              <b>
                                {c.item}
                                {/* BUG_542 — configured owner + due date */}
                                {c.owner ? <span className="clr-owner">{c.owner}</span> : null}
                              </b>
                              <span className={`xs ${overdue ? 'clr-overdue' : 'muted'}`}>
                                {c.dueDate ? `Due ${fmtIsoDay(c.dueDate)}` : 'No due date set'}
                                {c.done && c.completedAt ? ` · done ${fmtDate(c.completedAt)}` : overdue ? ' · overdue' : ''}
                              </span>
                            </div>
                            <div className="clr-act">
                              <button
                                type="button"
                                className={`badge b-${c.done ? 'green' : overdue ? 'red' : 'gray'} clr-st`}
                                onClick={toggle}
                                disabled={busy}
                                title={c.done ? 'Click to reopen the step' : 'Click to mark the step done'}
                                aria-pressed={c.done}
                              >
                                {c.done ? 'Done' : overdue ? 'Overdue' : 'Pending'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {sel.row.exitChecklist.length === 0 && (
                      <div className="muted xs" style={{ marginTop: 8 }}>
                        No checklist stored yet — the default items above are seeded when toggled.
                      </div>
                    )}
                  </div>
                </Card>
              ) : (
                <Card title="Exit clearance">
                  <div className="muted" style={{ padding: '16px 0', textAlign: 'center' }}>
                    Select a person from the notice timeline to manage their clearance
                  </div>
                </Card>
              )}

              {/* ── BUG_541 — Auto-actions: persisted per tenant, override per exit ── */}
              <Card
                title="Auto-actions"
                sub={auto?.override ? 'Overridden for this exit' : 'Defaults applied to every exit in this tenant'}
                actions={
                  auto && sel && auto.canEdit ? (
                    <Check
                      label="Override for this exit"
                      on={Boolean(auto.override)}
                      onChange={(on: boolean) => { void setExitOverrideMode(on); }}
                    />
                  ) : null
                }
              >
                <div className="stack g8">
                  {autoItems.map((it) => (
                    <div key={it.key} className="aa-row">
                      <Check
                        key={it.key}
                        label={it.label}
                        on={auto ? auto.effective[it.key] : EXIT_AUTO_ACTIONS_DEFAULT[it.key]}
                        onChange={() => { void toggleAutoAction(it.key); }}
                      />
                      <span className="aa-hint muted xs">
                        {it.hint}
                        {auto?.run && it.done(auto.run) ? ` · ${it.done(auto.run)}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
                {/* BUG_544 — notice-start policy */}
                <div className="row g8" style={{ marginTop: 12, alignItems: 'center' }}>
                  <span className="lbl" style={{ margin: 0 }}>Notice period starts</span>
                  <div className="sel" style={{ flex: 1 }}>
                    <select
                      className="inp"
                      value={auto?.effective.noticeStarts || config.noticeStarts}
                      disabled={!auto?.canEdit || autoBusy}
                      onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                        void setNoticeStarts(e.target.value === 'approval' ? 'approval' : 'resignation_date');
                      }}
                    >
                      <option value="resignation_date">On the resignation date</option>
                      <option value="approval">On approval</option>
                    </select>
                    <Icon name="down" size={14} />
                  </div>
                </div>
                <div className="muted xs" style={{ marginTop: 6 }}>
                  {auto && !auto.canEdit
                    ? 'Only HR/Admin can change the auto-actions.'
                    : 'Ticked actions run when HR opens the tracker and in the daily cron; an override saved on an exit wins over the tenant defaults.'}
                </div>
              </Card>
            </div>
          </div>
        </>
      )}

      {/* ── Adjust notice modal — Extend / Shorten / Waive remaining ── */}
      <Modal
        open={Boolean(adj)}
        onClose={() => setAdj(null)}
        title="Adjust notice period"
        sub={sel ? `${sel.row.employeeName} · current LWD ${fmtDate(sel.lwd)}` : ''}
        w={520}
        footer={
          <div className="row g8">
            <Btn onClick={() => setAdj(null)}>Cancel</Btn>
            <Btn
              variant="primary"
              icon="check"
              disabled={busyKey.endsWith(':adj')}
              onClick={() => { void applyAdjustment(); }}
            >
              {busyKey.endsWith(':adj') ? 'Applying…' : 'Apply adjustment'}
            </Btn>
          </div>
        }
      >
        {adj ? (
          <div className="stack" style={{ gap: 14 }}>
            <Field label="Adjustment" req>
              <Radio
                options={adjKinds}
                value={adj.kind}
                onChange={(k: string) => setAdj({ ...adj, kind: k as AdjKind })}
              />
            </Field>

            <Grid cols={2}>
              {(adj.kind === 'Extend' || adj.kind === 'Shorten') && (
                <Field label={adj.kind === 'Extend' ? 'Days to extend' : 'Days to shorten'} req>
                  <Input
                    type="number"
                    min={1}
                    value={adj.days}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAdj({ ...adj, days: e.target.value })}
                    placeholder="e.g. 15"
                  />
                </Field>
              )}
              <Field label="Approver">
                <div className="sel">
                  <select
                    className="inp"
                    value={adj.approver}
                    onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setAdj({ ...adj, approver: e.target.value })}
                  >
                    {['HR Head', 'Reporting Manager', 'Department Head'].map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                  </select>
                  <Icon name="down" size={14} />
                </div>
              </Field>
            </Grid>
            {adj.kind === 'Waive remaining' && (
              <div className="info-b a">
                <Icon name="info" size={15} />
                Waiving releases the employee immediately — the last working date becomes today.
              </div>
            )}

            <Field label="Reason" req>
              <Textarea
                rows={3}
                value={adj.reason}
                placeholder="e.g. Pending project handover, mutual agreement…"
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setAdj({ ...adj, reason: e.target.value })}
              />
            </Field>

            <div className="info-b a">
              <Icon name="info" size={15} />
              Adjustments apply immediately and are recorded in the request&apos;s approval history.
            </div>
          </div>
        ) : null}
      </Modal>

      <style>{`
        .nt-row { cursor: pointer; transition: background .15s; }
        .nt-sel { background: #f2f9f5; box-shadow: inset 3px 0 0 #16a34a; }
        /* BUG-EMP-005 — the three nt-lbl labels (start / served / LWD) collided
           into one string at narrow widths; wrap them instead. */
        .nt-lbl { flex-wrap: wrap; gap: 2px 10px; }
        .nt-lbl span { white-space: nowrap; }
        /* BUG_539 — muted, hatched track for rows whose notice has not started */
        .nt-track-idle { background: repeating-linear-gradient(135deg, #eef2f0 0 6px, #e3e8e6 6px 12px); }
        /* BUG_544 — divider between the live notice rows and the pending requests */
        .nt-divider { display: flex; flex-direction: column; gap: 2px; padding: 10px 18px 8px; background: #f8faf9; border-top: 1px solid var(--bd); border-bottom: 1px solid var(--bd2); }
        .nt-divider span { font-size: 10.5px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--mu); }
        .nt-divider small { font-size: 11px; color: var(--mu2); }
        /* ── Exit clearance editor (ported from the 3Boxes reference) ── */
        .clr-top { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 8px; }
        .clr-top b { font-size: 22px; font-weight: 700; }
        .clr-top b span { font-size: 13px; color: var(--mu2); }
        .clr-top small { display: block; font-size: 11px; color: var(--mu); }
        .clr-bar { display: flex; gap: 3px; margin-bottom: 12px; }
        .clr-bar i { flex: 1; height: 5px; border-radius: 3px; background: #e6ebe9; transition: background .3s; }
        .clr-bar i.c-green { background: var(--g2); }
        .clr-list { display: flex; flex-direction: column; gap: 6px; }
        .clr-step { display: grid; grid-template-columns: 22px 1fr auto; gap: 8px; align-items: start; padding: 9px 10px; border: 1px solid var(--bd); border-radius: 9px; background: #fff; transition: border-color .12s, opacity .12s; }
        .clr-step:hover { border-color: #cbd5d1; }
        .clr-step.is-done .clr-main b { color: var(--mu); text-decoration: line-through; text-decoration-color: #cbd5d1; }
        .clr-n { width: 22px; height: 22px; border-radius: 50%; background: #f0f3f2; color: var(--mu); font-size: 10.5px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
        .clr-step.is-done .clr-n { background: var(--g); color: #fff; }
        .clr-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .clr-main b { font-size: 12.5px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
        /* BUG_542 — owner chip on each configured step */
        .clr-owner { font-size: 10px; font-weight: 600; color: #15803d; background: var(--gbg); border: 1px solid var(--gbd); border-radius: 20px; padding: 1px 7px; }
        .clr-overdue { color: var(--red); }
        .clr-act { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
        .clr-st { cursor: pointer; font: inherit; font-size: 10.5px; }
        /* BUG_541 — auto-action rows */
        .aa-row { display: flex; flex-direction: column; gap: 2px; }
        .aa-hint { padding-left: 24px; line-height: 1.4; }
        @media (max-width: 860px) {
          .nt-row { grid-template-columns: 1fr 92px; row-gap: 10px; }
          .nt-cell-track { grid-column: 1 / -1; grid-row: 2; }
          .nt-cell-status { grid-column: 1 / -1; grid-row: 3; flex-direction: row !important; align-items: center !important; justify-content: space-between; }
        }
        @media (max-width: 760px) {
          .stats4 { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
      `}</style>
    </div>
  );
}
