'use client';

/**
 * Notice Period Tracker (/employees/notice-period) — UI rebuilt to match the
 * 3Boxes reference design (master–detail "Notice timeline" layout).
 *
 * Data comes from GET /api/employees/resignation (raw-SQL `Resignation` table)
 * — all BUG_532/BUG_533 correctness rules are kept:
 *  - resignation date falls back to the row's stored createdAt when the
 *    resignationDate cell is NULL (handled server-side in the GET);
 *  - the last working date is AUTHORITATIVE only once the resignation is
 *    APPROVED — pending requests show the PROJECTED last working day
 *    (resignation date + notice days) clearly tagged 'pending approval';
 *  - notice days come from Employee Configuration > Probation & Notice, per
 *    employee type + probation status — UNLESS the notice period was manually
 *    adjusted (buyout applied / extension granted), in which case the stored
 *    noticePeriodDays is authoritative (minus bought-out days);
 *  - progress = elapsed / notice days clamped — and NEVER 100% while the
 *    request is still pending (capped at 99%);
 *  - days remaining = last working day − today, floored at 0.
 *
 * Reference layout:
 *  - 4 Stat tiles (Serving notice / LWD in next 15 days / Buyout requests /
 *    Ready for F&F);
 *  - left "Notice timeline" card — selectable .nt-row rows (avatar, progress
 *    track with start/served/LWD labels, big days-left number, status badge
 *    and clearance count) with status Tabs + search;
 *  - right column — selected person's Exit clearance panel (days-left Ring,
 *    notice details, live-togglable clearance checklist stored via PATCH) and
 *    an Auto-actions card;
 *  - "Adjust notice" modal — Extend / Shorten (buyout) / Waive remaining
 *    (early release) wired to the resignation PATCH actions
 *    (`extend` / `buyout` / `early_release`).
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
import '../emp-styles.css';

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'manager'];
const HR_ADMIN_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'company_hr_admin'];

const DAY_MS = 86400000;

/** Fallback shown when a row has no stored checklist yet (server seeds the
 * same list on PATCH, so toggling these still persists correctly). */
const DEFAULT_CHECKLIST_ITEMS: ChecklistItem[] = [
  { item: 'Assets return', done: false },
  { item: 'Access / ID card', done: false },
  { item: 'Knowledge handover', done: false },
  { item: 'Finance clearance', done: false },
  { item: 'HR clearance', done: false },
];

// ─── Types ────────────────────────────────────────────────────────────────

interface ChecklistItem {
  item: string;
  done: boolean;
}

interface TrackerConfig {
  buyoutAllowed: boolean;
  earlyReleaseAllowed: boolean;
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
  /** Notice days stored on the resignation row (authoritative at approval time). */
  noticePeriodDays: number;
  /** Notice days from the Probation & Notice config (BUG_533 projection source). */
  configNoticeDays: number;
  /** True when the notice was manually adjusted (buyout applied / extended). */
  noticeAdjusted: boolean;
  /** resignationDate(+createdAt fallback) + configNoticeDays, computed server-side. */
  projectedLastWorkingDate: string | null;
  /** True when the stored lastWorkingDate is authoritative (approved + valid). */
  lwdAuthoritative: boolean;
  isNoticePeriodWaived: boolean;
  status: string;
  exitChecklist: ChecklistItem[];
  buyoutDays: number | null;
  earlyRelease: boolean;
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
  tone: 'gray' | 'green' | 'amber' | 'red' | 'blue' | 'purple';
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
  /** Days of notice already served (elapsed, clamped). */
  servedDays: number | null;
  progressPct: number | null;
  resigDate: Date | null;
}

type AdjKind = 'Extend' | 'Shorten' | 'Waive remaining';

interface AdjState {
  kind: AdjKind;
  days: string;
  reason: string;
  /** Who should sign the adjustment off — recorded with the request's approval history. */
  approver: string;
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

function sanitizeChecklist(raw: unknown): ChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((it): it is Record<string, unknown> =>
      Boolean(it) && typeof it === 'object' && typeof (it as Record<string, unknown>).item === 'string')
    .map((it) => ({ item: String(it.item), done: it.done === true }));
}

function toResignationRow(r: Record<string, unknown>): ResignationRow {
  const noticeDays = Number(r.noticePeriodDays);
  const configDays = Number(r.configNoticeDays);
  const buyout = Number(r.buyoutDays);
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
    noticeAdjusted: r.noticeAdjusted === true,
    projectedLastWorkingDate:
      typeof r.projectedLastWorkingDate === 'string' ? r.projectedLastWorkingDate : null,
    lwdAuthoritative: r.lwdAuthoritative === true,
    isNoticePeriodWaived: r.isNoticePeriodWaived === true,
    status: typeof r.status === 'string' ? r.status : 'pending',
    exitChecklist: sanitizeChecklist(r.exitChecklist),
    buyoutDays: Number.isFinite(buyout) && buyout > 0 ? buyout : null,
    earlyRelease: r.earlyRelease === true,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : '',
  };
}

/**
 * BUG_533 — single derivation per row:
 *  - displayed LWD = stored lastWorkingDate ONLY when approved (authoritative),
 *    otherwise the projected LWD (resignation date + config notice days);
 *  - notice days = stored noticePeriodDays (minus bought-out days) when the
 *    notice was manually adjusted (buyout / extension), otherwise the
 *    Probation & Notice config projection;
 *  - days remaining = displayed LWD − today, floored at 0;
 *  - progress = elapsed / notice days clamped; pending rows cap at 99% so a
 *    stale pending request can never show 100%;
 *  - status chips: Pending Approval / Serving Notice / Released / Early
 *    release (+ Notice Waived / Rejected / Cancelled for honesty).
 */
function deriveRow(r: ResignationRow, now: Date): NpRow {
  const status = String(r.status || 'pending').toLowerCase();
  const pending = status === 'pending' || status === 'pending_approval';
  const approved = status === 'approved';
  const rejected = status === 'rejected';
  const cancelled = status === 'cancelled';
  const waived = approved && r.isNoticePeriodWaived;
  const earlyRelease = approved && r.earlyRelease;

  const storedDays = Math.max(0, Math.round(Number(r.noticePeriodDays) || 0));
  const boughtOut = Math.max(0, Math.round(Number(r.buyoutDays) || 0));
  const noticeDays = r.noticeAdjusted || boughtOut > 0
    ? Math.max(0, storedDays - boughtOut)
    : Math.max(0, Math.round(Number(r.configNoticeDays) || storedDays || 0));

  const resigDate = toDate(r.resignationDate) || toDate(r.createdAt);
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
  const daysRemaining = lwd
    ? Math.max(0, Math.ceil((startOfDayMs(lwd) - todayStart) / DAY_MS))
    : null;

  let progressPct: number | null = null;
  let servedDays: number | null = null;
  if ((approved || pending) && noticeDays > 0 && resigDate) {
    const elapsed = Math.max(0, Math.floor((todayStart - startOfDayMs(resigDate)) / DAY_MS));
    servedDays = Math.min(elapsed, noticeDays);
    const pct = Math.round((elapsed / noticeDays) * 100);
    // Pending requests are not authoritative — progress must NEVER hit 100%.
    progressPct = pending ? Math.min(99, Math.max(0, pct)) : Math.min(100, Math.max(0, pct));
  }

  let key: NpStatusKey;
  let label: string;
  let tone: NpRow['tone'];
  let rank: number;
  if (rejected) {
    key = 'rejected'; label = 'Rejected'; tone = 'red'; rank = 5;
  } else if (cancelled) {
    key = 'cancelled'; label = 'Cancelled'; tone = 'gray'; rank = 6;
  } else if (pending) {
    key = 'pending'; label = 'Pending Approval'; tone = 'amber'; rank = 1;
  } else if (waived) {
    key = 'waived'; label = 'Notice Waived'; tone = 'purple'; rank = 3;
  } else if (earlyRelease) {
    key = 'early_release'; label = 'Early release'; tone = 'blue'; rank = 2;
  } else if (approved && (daysRemaining === null || daysRemaining > 0)) {
    // Approved and still inside the notice window (or LWD unknown) — serving.
    key = 'serving'; label = 'Serving Notice'; tone = 'green'; rank = 0;
  } else {
    // Approved and the last working day has arrived / passed — released.
    key = 'released'; label = 'Released'; tone = 'gray'; rank = 4;
  }

  return {
    row: r, key, label, tone, rank, approved, pending,
    lwd, lwdProjected, noticeDays, daysRemaining, servedDays, progressPct, resigDate,
  };
}

/** BUG_533 summary rule: 'Under Notice Period' = approved separations with
 * LWD >= today. */
function isUnderNotice(d: NpRow, todayStart: number): boolean {
  return d.approved && d.lwd !== null && startOfDayMs(d.lwd) >= todayStart;
}

/** Track colour by urgency (mirrors the reference: red ≤ 7, amber ≤ 20,
 * green otherwise; pending requests stay amber). */
function trackColor(d: NpRow): string {
  if (d.pending) return '#d97706';
  if (d.key === 'rejected' || d.key === 'cancelled' || d.key === 'released') return '#9ca3af';
  if (d.daysRemaining !== null && d.daysRemaining <= 7) return '#dc2626';
  if (d.daysRemaining !== null && d.daysRemaining <= 20) return '#d97706';
  return '#22c55e';
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function NoticePeriodTrackerPage() {
  const router = useRouter();
  const userRole = useAuthStore((s) => s.user?.role) || '';
  const allowed = ALLOWED_ROLES.includes(userRole);
  const isHRAdmin = HR_ADMIN_ROLES.includes(userRole);

  const [records, setRecords] = useState<ResignationRow[]>([]);
  const [config, setConfig] = useState<TrackerConfig>({ buyoutAllowed: false, earlyReleaseAllowed: false });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState('');
  // Master–detail selection + Adjust notice modal
  const [selId, setSelId] = useState('');
  const [adj, setAdj] = useState<AdjState | null>(null);
  // Filters
  const [tab, setTab] = useState('All');
  const [query, setQuery] = useState('');

  const fetchRecords = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/employees/resignation?limit=500', {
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
      setRecords(raw.map(toResignationRow));
      if (data.config && typeof data.config === 'object') {
        const cfg = data.config as Record<string, unknown>;
        setConfig({
          buyoutAllowed: cfg.buyoutAllowed === true,
          earlyReleaseAllowed: cfg.earlyReleaseAllowed === true,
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
      if (allowed) void fetchRecords();
      else setLoading(false);
    });
  }, [allowed, fetchRecords]);

  /* ── BUG_485: toggle one clearance checklist item (persist JSONB) ── */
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
        setRecords((prev) => prev.map((r) => (r.id === row.id ? { ...r, exitChecklist: updated } : r)));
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
          'Extend': `Notice extended — last working date moved to ${fmtDate(data.lastWorkingDate as string)}`,
          'Shorten': `Notice shortened — last working date moved to ${fmtDate(data.lastWorkingDate as string)}`,
          'Waive remaining': `Remaining notice waived — last working date is ${fmtDate(data.lastWorkingDate as string)}`,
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

  /* ── BUG_533 — per-row derivation (single source of truth for the list) ── */
  const derived = useMemo(() => {
    const now = new Date();
    return records
      .map((r) => deriveRow(r, now))
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        const da = a.daysRemaining === null ? Number.MAX_SAFE_INTEGER : a.daysRemaining;
        const dbv = b.daysRemaining === null ? Number.MAX_SAFE_INTEGER : b.daysRemaining;
        if (da !== dbv) return da - dbv;
        return (a.row.employeeName || '').localeCompare(b.row.employeeName || '');
      });
  }, [records]);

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
        const cl = d.row.exitChecklist.length ? d.row.exitChecklist : [];
        if (cl.length > 0 && cl.every((c) => c.done)) readyFF++;
      }
      if (d.row.buyoutDays && d.row.buyoutDays > 0) buyouts++;
    }
    return { serving, lwd15, buyouts, readyFF };
  }, [derived]);

  /* ── BUG_532 filter tabs with live counts ── */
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
      if (d.key === 'released' || d.key === 'early_release' || d.key === 'waived') counts['Released']++;
    }
    return counts;
  }, [derived]);

  const visible = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDayMs(now);
    const q = query.trim().toLowerCase();
    return derived.filter((d) => {
      let matchTab = true;
      if (tab === 'Under Notice') matchTab = isUnderNotice(d, todayStart);
      else if (tab === 'Pending Approval') matchTab = d.pending;
      else if (tab === 'Serving Notice') matchTab = d.key === 'serving';
      else if (tab === 'Released') {
        matchTab = d.key === 'released' || d.key === 'early_release' || d.key === 'waived';
      }
      if (!matchTab) return false;
      if (!q) return true;
      return [d.row.employeeName, d.row.employeeCode, d.row.department, d.row.designation]
        .some((v) => v.toLowerCase().includes(q));
    });
  }, [derived, tab, query]);

  /* ── Master–detail selection — plain render-time fallback to the first row
     (derive-during-render keeps the React Compiler happy — no manual memo) ── */
  const sel = visible.find((d) => d.row.id === selId) || visible[0] || null;

  /* ── CSV export of the visible rows ── */
  const exportCsv = () => {
    const head = ['Employee', 'Code', 'Department', 'Designation', 'Resignation date', 'Notice days', 'Last working day', 'Days remaining', 'Progress %', 'Status', 'Clearance'];
    const lines = visible.map((d) => [
      d.row.employeeName,
      d.row.employeeCode,
      d.row.department,
      d.row.designation,
      fmtDate(d.resigDate),
      String(d.noticeDays),
      fmtDate(d.lwd),
      d.daysRemaining === null ? '—' : String(d.daysRemaining),
      d.progressPct === null ? '—' : `${d.progressPct}%`,
      d.label,
      d.row.exitChecklist.length ? `${d.row.exitChecklist.filter((c) => c.done).length}/${d.row.exitChecklist.length}` : '—',
    ]);
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [head, ...lines].map((r) => r.map(esc).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `notice-period-tracker-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${visible.length} record${visible.length === 1 ? '' : 's'}`);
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
  const selAdjustable = Boolean(
    sel && isHRAdmin && ['pending', 'pending_approval', 'approved'].includes(sel.row.status.toLowerCase()) && adjKinds.length > 0,
  );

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
              tone="red"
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
              tone="green"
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

              {visible.length === 0 ? (
                <div style={{ padding: '40px 18px', textAlign: 'center' }}>
                  <Icon name="hourglass" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
                  <div>No resignation applications in this view.</div>
                  <div className="muted xs">
                    Employees who apply for resignation will appear here with their live notice status
                  </div>
                </div>
              ) : (
                <div style={{ maxHeight: 560, overflowY: 'auto' }}>
                  {visible.map((d) => {
                    const col = trackColor(d);
                    const doneCount = d.row.exitChecklist.filter((c) => c.done).length;
                    const clrTotal = d.row.exitChecklist.length || DEFAULT_CHECKLIST_ITEMS.length;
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
                          <div>
                            <div className="strong">{d.row.employeeName}</div>
                            <div className="muted xs">{d.row.employeeCode} · {d.label}</div>
                          </div>
                        </div>
                        <div className="nt-cell-track">
                          <div className="nt-track">
                            <i style={{ width: `${d.progressPct ?? 0}%`, background: col }} />
                          </div>
                          <div className="nt-lbl">
                            <span>{fmtDate(d.resigDate)}</span>
                            <span>{d.servedDays ?? 0}/{d.noticeDays || 0} days served</span>
                            <span>LWD {fmtDate(d.lwd)}</span>
                          </div>
                        </div>
                        <div style={{ textAlign: 'center' }}>
                          <b style={{ fontSize: 20, color: col }}>
                            {d.daysRemaining === null ? '—' : Math.max(0, d.daysRemaining)}
                          </b>
                          <div className="muted xs">days left</div>
                        </div>
                        <div className="nt-cell-status" style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                          <Badge tone={d.tone}>{d.label}</Badge>
                          <span className="muted xs">Clearance {doneCount}/{clrTotal}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* ── Right — selected person's clearance ── */}
            <div className="stack">
              {sel ? (
                <Card
                  title={`${sel.row.employeeName} · Exit clearance`}
                  sub="Click a step's status to toggle it — progress saves live"
                  actions={
                    <>
                      {sel.row.employeeId ? (
                        <Btn small icon="eye" onClick={() => router.push(`/employees/${sel.row.employeeId}`)}>Profile</Btn>
                      ) : null}
                      {selAdjustable ? (
                        <Btn small icon="calendar" onClick={openAdj}>Adjust notice</Btn>
                      ) : null}
                    </>
                  }
                >
                  <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginBottom: 12 }}>
                    <Ring
                      value={sel.daysRemaining ?? 0}
                      max={sel.noticeDays || 1}
                      size={86}
                      label={sel.daysRemaining === null ? '—' : Math.max(0, sel.daysRemaining)}
                      sub="days left"
                      color={sel.daysRemaining !== null && sel.daysRemaining <= 7 ? '#dc2626' : '#d97706'}
                    />
                    <dl className="mini" style={{ margin: 0, flex: 1 }}>
                      <dt>Notice</dt>
                      <dd>
                        {sel.noticeDays} days
                        {sel.row.buyoutDays ? <span className="muted xs"> · {sel.row.buyoutDays}d bought out</span> : null}
                      </dd>
                      <dt>Started</dt>
                      <dd>{fmtDate(sel.resigDate)}</dd>
                      <dt>LWD</dt>
                      <dd>
                        {fmtDate(sel.lwd)}
                        {sel.pending && sel.lwdProjected ? <Badge tone="amber">pending approval</Badge> : null}
                      </dd>
                    </dl>
                  </div>

                  <div className="row g6 wrap" style={{ marginBottom: 10 }}>
                    <Badge tone={sel.tone}>{sel.label}</Badge>
                    {sel.row.earlyRelease ? <Badge tone="blue">Early release granted</Badge> : null}
                    <span className="muted xs">{sel.row.designation} · {sel.row.department}</span>
                  </div>

                  {/* ── Exit clearance editor — reference clr-editor look ── */}
                  <div className="clr">
                    <div className="clr-top">
                      <div>
                        <b>{clrDoneCount}<span>/{checklist.length}</span></b>
                        <small>steps cleared{sel.lwd ? ` · LWD ${fmtDate(sel.lwd)}` : ''}</small>
                      </div>
                      <Badge tone={checklist.length > 0 && clrDoneCount === checklist.length ? 'green' : 'amber'}>
                        {checklist.length > 0 && clrDoneCount === checklist.length ? 'Ready for F&F' : `${checklist.length - clrDoneCount} steps left`}
                      </Badge>
                    </div>
                    <div className="clr-bar">
                      {checklist.map((c) => <i key={c.item} className={c.done ? 'c-green' : ''} />)}
                    </div>
                    <div className="clr-list">
                      {checklist.map((c, i) => {
                        const busy = busyKey === `${sel.row.id}:${c.item}`;
                        const toggle = () => { void toggleChecklistItem(sel.row, c.item, !c.done); };
                        return (
                          <div key={c.item} className={`clr-step ${c.done ? 'is-done' : ''}`} style={busy ? { opacity: 0.5 } : undefined}>
                            <span className="clr-n">
                              {c.done ? <Icon name="check" size={11} stroke={3} /> : i + 1}
                            </span>
                            <div className="clr-main">
                              <b>{c.item}</b>
                            </div>
                            <div className="clr-act">
                              <button
                                type="button"
                                className={`badge b-${c.done ? 'green' : 'gray'} clr-st`}
                                onClick={toggle}
                                disabled={busy}
                                title="Click to change status"
                                aria-pressed={c.done}
                              >
                                {c.done ? 'Done' : 'Pending'}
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

              <Card title="Auto-actions" sub="Defaults applied to every exit in this tenant">
                <div className="stack g8">
                  <Check label="Remind step owners 2 days before due" />
                  <Check label="Trigger IT access revocation on LWD" />
                  <Check label="Start F&F once all clearance steps are done" />
                  <Check label="Raise a backfill request in Recruitment" />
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
        .clr-main b { font-size: 12.5px; display: flex; gap: 6px; align-items: center; }
        .clr-act { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
        .clr-st { cursor: pointer; font: inherit; font-size: 10.5px; }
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
