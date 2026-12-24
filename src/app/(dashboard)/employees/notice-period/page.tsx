'use client';

/**
 * Notice Period Tracker (/employees/notice-period) — BUG_532 / BUG_533 rebuild.
 *
 * Data comes from GET /api/employees/resignation (raw-SQL `Resignation` table).
 *
 * BUG_533 (data correctness):
 *  - resignation date falls back to the row's stored createdAt when the
 *    resignationDate cell is NULL (handled server-side in the GET);
 *  - the last working date is AUTHORITATIVE only once the resignation is
 *    APPROVED — pending requests show the PROJECTED last working day
 *    (resignation date + notice days) clearly tagged 'pending approval';
 *  - notice days come from Employee Configuration > Probation & Notice, per
 *    employee type + probation status (the GET computes configNoticeDays with
 *    the same computeNoticeDays() used when the request was filed);
 *  - progress = elapsed / notice days clamped — and NEVER 100% while the
 *    request is still pending (capped at 99%);
 *  - days remaining = last working day − today, floored at 0;
 *  - the 'Under Notice Period' tile counts approved separations whose last
 *    working day is today or later.
 *
 * BUG_532 (UI): rebuilt on the shared employee-module design language —
 * stats4 Stat tiles, PageHeader, Tabs filters, a Card with a clean .tbl
 * table, .bar progress bars and Badge status chips from '@/components/emp-ui'.
 * The BUG_485 clearance checklist and the BUG_486 notice buyout / early
 * release actions moved into a per-row modal so the table stays clean.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Badge,
  Btn,
  Card,
  EmpCell,
  Icon,
  Input,
  Modal,
  PageHeader,
  SearchBox,
  Stat,
  Tabs,
  getAuthHeaders,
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
  progressPct: number | null;
  resigDate: Date | null;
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

  const noticeDays = Math.max(
    0,
    Math.round(Number(r.configNoticeDays) || Number(r.noticePeriodDays) || 0),
  );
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
  if ((approved || pending) && noticeDays > 0 && resigDate) {
    const elapsed = Math.max(0, Math.floor((todayStart - startOfDayMs(resigDate)) / DAY_MS));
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
    lwd, lwdProjected, noticeDays, daysRemaining, progressPct, resigDate,
  };
}

/** BUG_533 summary rule: 'Under Notice Period' = approved separations with
 * LWD >= today. */
function isUnderNotice(d: NpRow, todayStart: number): boolean {
  return d.approved && d.lwd !== null && startOfDayMs(d.lwd) >= todayStart;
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
  // BUG_485/486 — per-row modal state (clearance checklist, buyout, early release)
  const [modalId, setModalId] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [buyoutInput, setBuyoutInput] = useState('');
  // BUG_532 — filters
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

  /* ── BUG_486: HR/admin — notice buyout ── */
  const applyBuyout = async (row: ResignationRow) => {
    const days = Math.round(Number(buyoutInput));
    if (!Number.isFinite(days) || days <= 0) {
      toast('Enter a positive number of days to buy out', 'red');
      return;
    }
    setBusyKey(`${row.id}:buyout`);
    try {
      const res = await fetch(`/api/employees/resignation/${row.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'buyout', buyoutDays: days }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) {
        toast(String(data?.error || 'Action failed'), 'red');
      } else {
        toast(`Buyout applied — last working date moved to ${fmtDate(data.lastWorkingDate as string)}`);
        setBuyoutInput('');
        await fetchRecords();
      }
    } catch {
      toast('Action failed', 'red');
    }
    setBusyKey('');
  };

  /* ── BUG_486: HR/admin — early release ── */
  const applyEarlyRelease = async (row: ResignationRow) => {
    if (!window.confirm(`Release ${row.employeeName} early? The last working date becomes today.`)) return;
    setBusyKey(`${row.id}:release`);
    try {
      const res = await fetch(`/api/employees/resignation/${row.id}`, {
        method: 'PATCH',
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: 'early_release' }),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data?.error) {
        toast(String(data?.error || 'Action failed'), 'red');
      } else {
        toast(`Early release granted — last working date is ${fmtDate(data.lastWorkingDate as string)}`);
        await fetchRecords();
      }
    } catch {
      toast('Action failed', 'red');
    }
    setBusyKey('');
  };

  /* ── BUG_533 — per-row derivation (single source of truth for the table) ── */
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

  /* ── BUG_533 summary tiles ── */
  const summary = useMemo(() => {
    const now = new Date();
    const todayStart = startOfDayMs(now);
    let underNotice = 0;
    let pendingApprovals = 0;
    let releasedThisMonth = 0;
    let noticeSum = 0;
    let noticeCount = 0;
    for (const d of derived) {
      if (isUnderNotice(d, todayStart)) underNotice++;
      if (d.pending) pendingApprovals++;
      if (
        d.approved &&
        d.lwd &&
        startOfDayMs(d.lwd) <= todayStart &&
        d.lwd.getFullYear() === now.getFullYear() &&
        d.lwd.getMonth() === now.getMonth()
      ) {
        releasedThisMonth++;
      }
      if (d.noticeDays > 0) {
        noticeSum += d.noticeDays;
        noticeCount++;
      }
    }
    return {
      underNotice,
      pendingApprovals,
      releasedThisMonth,
      avgNoticeDays: noticeCount > 0 ? Math.round(noticeSum / noticeCount) : null,
    };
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

  const modalRow = useMemo(() => records.find((r) => r.id === modalId) || null, [records, modalId]);
  const modalRowActionsAllowed = Boolean(
    modalRow && ['pending', 'pending_approval', 'approved'].includes(modalRow.status.toLowerCase()),
  );

  const closeModal = () => {
    setModalId('');
    setBuyoutInput('');
  };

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

  return (
    <div className="content-in">
      <PageHeader
        icon="hourglass"
        title="Notice Period Tracker"
        sub="Pending requests show the projected last working day — it becomes authoritative once the resignation is approved"
        actions={<Btn icon="refresh" onClick={() => { void fetchRecords(); }}>Refresh</Btn>}
      />

      {/* ── BUG_532: stats4 tiles ── */}
      <div className="stats4">
        <Stat
          label="Under Notice Period"
          value={summary.underNotice}
          tone="blue"
          sub="Approved separations with last working day today or later"
        />
        <Stat
          label="Pending Approvals"
          value={summary.pendingApprovals}
          tone="amber"
          sub="Resignation requests awaiting a decision"
        />
        <Stat
          label="Released This Month"
          value={summary.releasedThisMonth}
          tone="purple"
          sub="Approved exits already past their last working day"
        />
        <Stat
          label="Avg Notice Days"
          value={summary.avgNoticeDays === null ? '—' : summary.avgNoticeDays}
          sub="From the Probation & Notice configuration"
        />
      </div>

      {/* ── BUG_532: status filters (kept working) ── */}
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

      {/* ── BUG_532: clean table card ── */}
      <Card
        pad={false}
        title="Resignation Applications"
        sub={`${visible.length} of ${derived.length} record${derived.length === 1 ? '' : 's'}`}
        actions={
          <SearchBox
            value={query}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
            placeholder="Search name, ID, department…"
            w={240}
          />
        }
      >
        {loading ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            Loading resignation applications…
          </div>
        ) : loadError ? (
          <div className="p4 center muted" style={{ padding: '32px', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>{loadError}</div>
            <div style={{ marginTop: 10 }}>
              <Btn small onClick={() => { void fetchRecords(); }}>Try again</Btn>
            </div>
          </div>
        ) : visible.length === 0 ? (
          <div className="p4 center muted" style={{ padding: '40px', textAlign: 'center' }}>
            <Icon name="hourglass" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No resignation applications in this view.</div>
            <div className="muted xs">
              Employees who apply for resignation will appear here with their live notice period status
            </div>
          </div>
        ) : (
          <div className="tbl-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department</th>
                  <th>Resignation Date</th>
                  <th>Notice</th>
                  <th>Last Working Day</th>
                  <th>Days Remaining</th>
                  <th style={{ minWidth: 130 }}>Progress</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((d) => {
                  const mutedRow = d.key === 'rejected' || d.key === 'cancelled';
                  const doneCount = d.row.exitChecklist.filter((c) => c.done).length;
                  return (
                    <tr key={d.row.id} style={mutedRow ? { opacity: 0.6 } : undefined}>
                      <td>
                        <EmpCell
                          e={{
                            name: d.row.employeeName,
                            employeeCode: d.row.employeeCode,
                            desig: d.row.designation,
                          }}
                        />
                      </td>
                      <td className="muted">{d.row.department}</td>
                      <td className="sm">{fmtDate(d.resigDate)}</td>
                      <td className="sm">
                        <span className="strong">{d.noticeDays}</span> <span className="muted xs">days</span>
                        {d.row.buyoutDays ? (
                          <span className="badge b-amber" title="Notice buyout applied" style={{ marginLeft: 6 }}>
                            -{d.row.buyoutDays}d buyout
                          </span>
                        ) : null}
                      </td>
                      <td className="sm">
                        <div className="np-lwd">
                          <span>{fmtDate(d.lwd)}</span>
                          {d.pending && d.lwdProjected ? <Badge tone="amber">pending approval</Badge> : null}
                          {d.approved && d.lwdProjected ? <Badge tone="gray">projected</Badge> : null}
                        </div>
                      </td>
                      <td className="sm">
                        {d.daysRemaining === null ? (
                          <span className="muted">—</span>
                        ) : (
                          <span
                            className="strong"
                            style={
                              d.approved && d.daysRemaining === 0
                                ? { color: '#b91c1c' }
                                : d.pending && d.daysRemaining === 0
                                  ? { color: '#b45309' }
                                  : undefined
                            }
                          >
                            {d.daysRemaining} <span className="muted xs">{d.daysRemaining === 1 ? 'day' : 'days'}</span>
                          </span>
                        )}
                      </td>
                      <td>
                        {d.progressPct === null ? (
                          <span className="muted xs">—</span>
                        ) : (
                          <div className="np-prog">
                            <span className="bar">
                              <i
                                style={{
                                  width: `${d.progressPct}%`,
                                  background: d.pending ? '#d97706' : undefined,
                                }}
                              />
                            </span>
                            <span className="muted xs">{d.progressPct}%</span>
                          </div>
                        )}
                      </td>
                      <td><Badge tone={d.tone}>{d.label}</Badge></td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row g6" style={{ justifyContent: 'flex-end' }}>
                          {!mutedRow && (
                            <Btn
                              small
                              icon="list"
                              disabled={busyKey.startsWith(`${d.row.id}:`)}
                              onClick={() => { setModalId(d.row.id); setBuyoutInput(''); }}
                              title="Clearance & handover checklist"
                            >
                              Checklist {doneCount}/{d.row.exitChecklist.length || DEFAULT_CHECKLIST_ITEMS.length}
                            </Btn>
                          )}
                          {d.row.employeeId ? (
                            <Btn small icon="eye" onClick={() => router.push(`/employees/${d.row.employeeId}`)}>
                              View
                            </Btn>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ── BUG_485/486: clearance & handover + buyout + early release modal ── */}
      <Modal
        open={Boolean(modalRow)}
        onClose={closeModal}
        title="Clearance & Handover"
        sub={modalRow ? `${modalRow.employeeName} · ${modalRow.employeeCode}` : ''}
        w={520}
        footer={
          <div className="row g8">
            <Btn small onClick={closeModal}>Close</Btn>
          </div>
        }
      >
        {modalRow ? (() => {
          const md = deriveRow(modalRow, new Date());
          const checklist = modalRow.exitChecklist.length ? modalRow.exitChecklist : DEFAULT_CHECKLIST_ITEMS;
          return (
            <>
              <div className="row g6 wrap" style={{ marginBottom: 14 }}>
                <Badge tone={md.tone}>{md.label}</Badge>
                <span className="muted xs">
                  Notice {md.noticeDays} days · Last working day {fmtDate(md.lwd)}
                  {md.pending && md.lwdProjected ? ' (projected — pending approval)' : ''}
                </span>
              </div>

              <b style={{ fontSize: 12.5 }}>Clearance checklist</b>
              <div className="stack g8" style={{ margin: '8px 0 4px' }}>
                {checklist.map((c) => {
                  const busy = busyKey === `${modalRow.id}:${c.item}`;
                  const toggle = () => { void toggleChecklistItem(modalRow, c.item, !c.done); };
                  return (
                    <span
                      key={c.item}
                      role="checkbox"
                      aria-checked={c.done}
                      tabIndex={0}
                      className="chk"
                      onClick={toggle}
                      onKeyDown={(e: React.KeyboardEvent) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
                      }}
                      style={busy ? { opacity: 0.5 } : undefined}
                    >
                      <span className={`cbx ${c.done ? 'on' : ''}`}>
                        {c.done && <Icon name="check" size={11} stroke={3} />}
                      </span>
                      <span style={c.done ? { textDecoration: 'line-through', color: 'var(--mu)' } : undefined}>
                        {c.item}
                      </span>
                    </span>
                  );
                })}
                {modalRow.exitChecklist.length === 0 && (
                  <div className="muted xs">
                    No checklist stored yet — the default items above are seeded when toggled.
                  </div>
                )}
              </div>

              {isHRAdmin && config.buyoutAllowed && modalRowActionsAllowed && (
                <div style={{ borderTop: '1px solid var(--bd2)', paddingTop: 12, marginTop: 14 }}>
                  <b style={{ fontSize: 12.5 }}>Notice buyout</b>
                  <div className="row g8" style={{ marginTop: 8 }}>
                    <Input
                      type="number"
                      min={1}
                      style={{ width: 110 }}
                      value={buyoutInput}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBuyoutInput(e.target.value)}
                      placeholder="Days"
                    />
                    <Btn
                      small
                      disabled={busyKey === `${modalRow.id}:buyout`}
                      onClick={() => { void applyBuyout(modalRow); }}
                    >
                      {busyKey === `${modalRow.id}:buyout` ? 'Applying…' : 'Apply buyout'}
                    </Btn>
                    <span className="muted xs">Shortens the last working date by the bought-out days</span>
                  </div>
                </div>
              )}

              {isHRAdmin && config.earlyReleaseAllowed && modalRowActionsAllowed && !modalRow.earlyRelease && (
                <div style={{ borderTop: '1px solid var(--bd2)', paddingTop: 12, marginTop: 14 }}>
                  <b style={{ fontSize: 12.5 }}>Early release</b>
                  <div className="row g8" style={{ marginTop: 8 }}>
                    <Btn
                      small
                      variant="primary"
                      icon="logout"
                      disabled={busyKey === `${modalRow.id}:release`}
                      onClick={() => { void applyEarlyRelease(modalRow); }}
                    >
                      Release early (last working day = today)
                    </Btn>
                  </div>
                </div>
              )}

              {modalRow.earlyRelease && (
                <div style={{ marginTop: 14 }}>
                  <Badge tone="blue">Early release granted</Badge>
                </div>
              )}
            </>
          );
        })() : null}
      </Modal>

      <style>{`
        @media (max-width: 760px) {
          .stats4 { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
        }
        .np-prog { display: flex; align-items: center; gap: 8px; min-width: 120px; }
        .np-prog .bar { flex: 1; min-width: 64px; }
        .np-lwd { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
        @media (max-width: 760px) {
          .np-prog { min-width: 90px; }
        }
      `}</style>
    </div>
  );
}
