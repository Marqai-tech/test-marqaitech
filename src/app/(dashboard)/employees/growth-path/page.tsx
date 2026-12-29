'use client';

/**
 * Growth Path History (/employees/growth-path) — NEW page built on the
 * 3Boxes reference design ("Growth Path History" screen).
 *
 * Every step of an employee's journey inside the company — roles, levels,
 * moves, pay and recognition:
 *  - employee picker strip (.gp-pick) with live search;
 *  - hero card (.gp-hero) — identity, path (first title → now), journey chips
 *    and the 4 KPIs (with company / promotions / avg. time to step up / CTC
 *    growth) next to the SVG "Career ascent" chart (level over time, with an
 *    exit gap and a pulsing Today marker);
 *  - Journey timeline card with type filter chips (All / Promotion / Transfer
 *    / Recognition) and per-event CTC deltas;
 *  - right stack — Time at each level ladder, Promotion readiness ring
 *    (24-months-in-level policy) and the Recognition card.
 *
 * Data comes from GET /api/employees/growth-path — an honest aggregation of
 * Employee (join), Promotion, Transfer, Resignation, Termination, Rejoin and
 * Recognition rows. Levels are derived from the distinct designation
 * sequence (first designation = bottom level, every new designation steps
 * one level up), so the chart mirrors real career data — when no promotion
 * data exists the page still renders the real journey with honest empty
 * states.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  apiUrl,
  Avatar,
  Btn,
  Card,
  getAuthHeaders,
  Icon,
  PageHeader,
  Ring,
  SearchBox,
  toast,
} from '@/components/emp-ui';
import { useAuthStore } from '@/store/authStore';
import '../emp-styles.css';

const ALLOWED_ROLES = ['super_admin', 'tenant_admin', 'ceo', 'admin', 'hr_admin', 'manager'];

// ─── Types ────────────────────────────────────────────────────────────────

interface GrowthEvent {
  date: string;
  type: 'join' | 'promo' | 'transfer' | 'award' | 'exit' | 'rejoin' | 'grade_change' | 'designation_change' | 'confirmation';
  title: string;
  detail: string;
  designation: string | null;
  ctc: number | null;
  ctcDelta: number | null;
  by: string;
  /** HRMS_BUG_589 — structured timeline fields: from → to, reason, approver, request. */
  fromLabel?: string | null;
  toLabel?: string | null;
  reason?: string | null;
  approvedBy?: string | null;
  requestNo?: string | null;
  /** Business row behind the event (promotion → opens the issued letter). */
  sourceTable?: string | null;
  sourceId?: string | null;
}

interface EmpSummary {
  id: string;
  code: string;
  name: string;
  department: string;
  designation: string;
  dateOfJoining: string | null;
  salary: number | null;
  status: string;
}

/** Employees whose latest APPROVED promotion is most recent — powers the
 * default "5 recently promoted" picker view. */
interface RecentPromoted extends EmpSummary {
  lastPromotionDate: string | null;
}

interface RecognitionRow {
  date: string;
  type: string;
  title: string;
  message: string;
  category: string;
  points: number;
}

interface DetailData {
  employee: EmpSummary & { branch: string; salaryCurrency: string; employeeStatus: string };
  events: GrowthEvent[];
  recognitions: RecognitionRow[];
}

/** label · icon · colour — mirrors the reference EV_META palette (HRMS_BUG_589 adds
 *  grade / designation changes and probation confirmation). */
const EV_META: Record<string, [string, string, string]> = {
  join: ['Joined', 'userPlus', '#16a34a'],
  promo: ['Promotion', 'trend', '#7c3aed'],
  grade_change: ['Grade change', 'trend', '#0f766e'],
  designation_change: ['Designation change', 'edit', '#475569'],
  confirmation: ['Confirmation', 'userCheck', '#15803d'],
  transfer: ['Transfer', 'transfer', '#2563eb'],
  award: ['Recognition', 'sparkle', '#db2777'],
  exit: ['Exit', 'logout', '#64748b'],
  rejoin: ['Rejoined', 'rejoin', '#16a34a'],
};

// ─── Date & money helpers ─────────────────────────────────────────────────

/** Year as a fractional number (2021-08 → 2021.583) for the chart x-axis. */
function ym(iso: string): number {
  const d = new Date(iso);
  return d.getFullYear() + d.getMonth() / 12;
}

function ymLabel(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
}

/** Human duration between two fractional-year points: "3y 4m". */
function dur(a: number, b: number): string {
  const mo = Math.round((b - a) * 12);
  const y = Math.floor(mo / 12);
  const m = mo % 12;
  return `${y ? `${y}y ` : ''}${m}m`;
}

/** Annual salary → the reference's ₹L display (₹12.65 L). */
function lakhs(v: number): string {
  if (v >= 100000) return `₹${(v / 100000).toFixed(v % 100000 === 0 ? 0 : 1)} L`;
  return `₹${Math.round(v).toLocaleString('en-IN')}`;
}

// ─── Journey derivation ───────────────────────────────────────────────────

interface Journey {
  LEVELS: string[];
  /** level label per event index (exit/rejoin gap handling included) */
  evLevel: string[];
  /** duration (years) spent at each level label */
  lvTime: Record<string, number>;
  maxLv: number;
  promos: number;
  avgGapMonths: number | null;
  ctcX: number | null;
  ctcAt: Array<number | null>;
  sinceUpYears: number;
  ready: number;
  currentLevel: string;
  firstDesignation: string;
  nowDesignation: string;
  exitDate: string | null;
}

function buildJourney(events: GrowthEvent[], now: Date): Journey {
  const NOW = now.getFullYear() + now.getMonth() / 12;
  const first = events[0];

  // Distinct designation sequence drives the level ladder (bottom → top).
  const desigs: string[] = [];
  for (const e of events) {
    if (e.designation && !desigs.includes(e.designation)) desigs.push(e.designation);
  }
  const LEVELS = desigs.length
    ? desigs.map((_, i) => `L${desigs.length - i}`)
    : ['L1'];
  const levelOf = (desig: string | null): string | null => {
    if (!desig) return null;
    const i = desigs.indexOf(desig);
    return i === -1 ? null : `L${desigs.length - i}`;
  };

  // Walk the events, carrying the current level; each event with a new
  // designation steps up (or down, on a rejoin to a lower title).
  const evLevel: string[] = [];
  let cur = LEVELS[LEVELS.length - 1];
  const levelChanges: Array<{ idx: number; date: string; from: string; to: string }> = [];
  events.forEach((e, i) => {
    if (e.type === 'exit') {
      evLevel.push(cur);
      return;
    }
    const lv = levelOf(e.designation);
    if (lv && lv !== cur) {
      levelChanges.push({ idx: i, date: e.date, from: cur, to: lv });
      cur = lv;
    }
    evLevel.push(cur);
  });

  // Time at each level — from the level change until the next event (or now);
  // time after an exit stops accruing until a rejoin restarts it.
  const lvTime: Record<string, number> = {};
  let exited = false;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const nx = events[i + 1];
    const end = nx ? ym(nx.date) : NOW;
    if (e.type === 'exit') { exited = true; continue; }
    if (e.type === 'rejoin') exited = false;
    if (exited) continue;
    const span = Math.max(0, end - ym(e.date));
    lvTime[evLevel[i]] = (lvTime[evLevel[i]] || 0) + span;
  }
  const maxLv = Math.max(1, ...Object.values(lvTime));

  // Promotions & step-up cadence
  const promos = events.filter((e) => e.type === 'promo');
  const ups = events.filter((e) => ['promo', 'rejoin'].includes(e.type) || levelChanges.some((c) => c.idx === events.indexOf(e)));
  const gaps = ups.map((e, i) => ym(e.date) - ym(i ? ups[i - 1].date : first.date));
  const avgGapMonths = gaps.length
    ? Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 12)
    : null;

  // CTC — join salary plus absolute promo deltas (₹ values, not percentages)
  const ctc0: number | null = first?.ctc ?? null;
  const ctcAt: Array<number | null> = [];
  let running = ctc0;
  events.forEach((e) => {
    if (e.ctc != null && running == null) running = e.ctc;
    if (e.ctcDelta != null && running != null) running = running + e.ctcDelta;
    ctcAt.push(running);
  });
  const ctcX = ctc0 && running && running > 0 ? Number((running / ctc0).toFixed(1)) : null;

  // Promotion readiness — months since the last step-up vs the 24-month policy
  const lastUp = levelChanges.length ? levelChanges[levelChanges.length - 1].date : first?.date;
  const sinceUpYears = lastUp ? Math.max(0, NOW - ym(lastUp)) : 0;
  const ready = Math.min(100, Math.round((sinceUpYears * 12 / 24) * 100));

  const exitEvents = events.filter((e) => e.type === 'exit');
  const exitDate = exitEvents.length ? exitEvents[exitEvents.length - 1].date : null;

  return {
    LEVELS,
    evLevel,
    lvTime,
    maxLv,
    promos: promos.length,
    avgGapMonths,
    ctcX,
    ctcAt,
    sinceUpYears,
    ready,
    currentLevel: cur,
    firstDesignation: desigs[0] || '',
    nowDesignation: desigs[desigs.length - 1] || '',
    exitDate,
  };
}

// ─── Career ascent chart (SVG) ────────────────────────────────────────────

function AscentChart({ events, j }: { events: GrowthEvent[]; j: Journey }) {
  const W = 760;
  const H = 250;
  const pl = 40;
  const pr = 24;
  const pt = 26;
  const pb = 30;
  const now = new Date();
  const NOW = now.getFullYear() + now.getMonth() / 12;
  const first = events[0];
  if (!first) return null;
  const t0 = Math.floor(ym(first.date));
  const t1 = Math.ceil(Math.max(NOW, ym(first.date)));
  const span = Math.max(1, t1 - t0);
  const x = (t: number) => pl + ((t - t0) / span) * (W - pl - pr);
  const LEVELS = j.LEVELS;
  // Career ASSENT: level 1 sits at the BOTTOM of the chart and every step up
  // rises towards the top (the previous mapping drew the lowest level at the
  // top, so promotions appeared to go DOWN). A single-level journey is centred.
  const y = (l: string) => {
    const idx = LEVELS.indexOf(l);
    const inner = H - pt - pb;
    if (LEVELS.length <= 1) return pt + inner / 2;
    const step = idx === -1 ? LEVELS.length - 1 : idx;
    return pt + (1 - step / (LEVELS.length - 1)) * inner;
  };

  // Build the step path, splitting segments on an exit gap.
  const segs: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  let exited = false;
  events.forEach((e, i) => {
    const t = ym(e.date);
    const lv = j.evLevel[i];
    if (e.type === 'exit') {
      cur.push([x(t), y(lv)]);
      segs.push(cur);
      cur = [];
      exited = true;
      return;
    }
    if (e.type === 'rejoin') exited = false;
    if (cur.length) {
      // horizontal step to the event date at the previous level
      cur.push([x(t), cur[cur.length - 1][1]]);
    }
    cur.push([x(t), y(lv)]);
  });
  if (cur.length && !exited) {
    cur.push([x(NOW), cur[cur.length - 1][1]]);
    segs.push(cur);
  } else if (cur.length) {
    segs.push(cur);
  }

  const years: number[] = [];
  for (let t = t0; t <= t1; t++) years.push(t);
  const big = events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => ['promo', 'join', 'rejoin', 'transfer', 'exit'].includes(e.type));

  const lastSeg = segs[segs.length - 1];
  const lastPt = lastSeg?.[lastSeg.length - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="asc-svg" role="img" aria-label="Career ascent chart — level over time">
      <defs>
        <linearGradient id="ascfill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#22c55e" stopOpacity=".28" />
          <stop offset="1" stopColor="#22c55e" stopOpacity="0" />
        </linearGradient>
      </defs>
      {LEVELS.map((l) => (
        <g key={l}>
          <line x1={pl} x2={W - pr} y1={y(l)} y2={y(l)} stroke="#ffffff14" strokeDasharray="3 5" />
          <text x={8} y={y(l) + 4} className="asc-lv">{l}</text>
        </g>
      ))}
      {years.map((t) => (
        <text key={t} x={x(t)} y={H - 8} className="asc-yr" textAnchor="middle">{t}</text>
      ))}
      {segs.map((s, i) => (
        <g key={i}>
          <path
            d={`M${s.map((p) => p.join(',')).join(' L')} L${s[s.length - 1][0]},${H - pb} L${s[0][0]},${H - pb}Z`}
            fill="url(#ascfill)"
          />
          <path className="asc-line" d={`M${s.map((p) => p.join(',')).join(' L')}`} fill="none" stroke="#4ade80" strokeWidth="2.5" strokeLinejoin="round" />
        </g>
      ))}
      {segs.length > 1 && (
        <line
          x1={segs[0][segs[0].length - 1][0]} x2={segs[1][0][0]}
          y1={segs[0][segs[0].length - 1][1]} y2={segs[1][0][1]}
          stroke="#94a39e" strokeDasharray="4 4"
        />
      )}
      {big.map(({ e, i }, k) => {
        const cx = x(ym(e.date));
        const cy = y(j.evLevel[i]);
        const c = EV_META[e.type]?.[2] || '#64748b';
        return (
          <g key={`${i}-${k}`} className="asc-node">
            <circle cx={cx} cy={cy} r="9" fill="#0f1a17" stroke={c} strokeWidth="2.5" />
            <circle cx={cx} cy={cy} r="3.5" fill={c} />
            {e.type === 'promo' && (
              <text x={cx} y={cy - 15} textAnchor="middle" className="asc-tag">
                {e.title.replace(/^Promoted to /, '')}
              </text>
            )}
          </g>
        );
      })}
      {lastPt && !j.exitDate && (
        <g>
          <circle cx={x(NOW)} cy={lastPt[1]} r="5" fill="#4ade80" className="asc-pulse" />
          <text x={x(NOW) - 8} y={lastPt[1] + 20} textAnchor="end" className="asc-yr">Today</text>
        </g>
      )}
    </svg>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────

export default function GrowthPathHistoryPage() {
  const userRole = useAuthStore((s) => s.user?.role) || '';
  const allowed = ALLOWED_ROLES.includes(userRole);
  // BUG_321 — "Start promotion" opens the Promotion module with the employee
  // preselected (the promotion page reads ?employee= and locks the picker).
  const router = useRouter();
  const startPromotion = (employeeId: string | null | undefined) => {
    if (!employeeId) { toast('Select an employee first', 'red'); return; }
    router.push(`/employees/promotion?employee=${encodeURIComponent(String(employeeId))}`);
  };

  const [emps, setEmps] = useState<EmpSummary[]>([]);
  const [recentPromoted, setRecentPromoted] = useState<RecentPromoted[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [selId, setSelId] = useState('');
  const [detail, setDetail] = useState<DetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [filt, setFilt] = useState('All');

  const fetchList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    try {
      const res = await fetch(apiUrl('/api/employees/growth-path'), {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load employees');
      }
      const list = Array.isArray(data.employees)
        ? (data.employees as EmpSummary[])
        : [];
      setEmps(list);
      setRecentPromoted(Array.isArray(data.recentlyPromoted) ? (data.recentlyPromoted as RecentPromoted[]) : []);
    } catch (err) {
      console.error('[GrowthPath] list fetch failed:', err);
      setListError(err instanceof Error ? err.message : 'Failed to load employees');
    } finally {
      setListLoading(false);
    }
  }, []);

  const fetchDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/employees/growth-path?employeeId=${encodeURIComponent(id)}`), {
        headers: getAuthHeaders(),
        cache: 'no-store',
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(typeof data?.error === 'string' ? data.error : 'Failed to load the journey');
      }
      setDetail({
        employee: data.employee as DetailData['employee'],
        events: Array.isArray(data.events) ? (data.events as GrowthEvent[]) : [],
        recognitions: Array.isArray(data.recognitions) ? (data.recognitions as RecognitionRow[]) : [],
      });
    } catch (err) {
      console.error('[GrowthPath] detail fetch failed:', err);
      setDetail(null);
      toast(err instanceof Error ? err.message : 'Failed to load the journey', 'red');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      if (allowed) void fetchList();
      else setListLoading(false);
    });
  }, [allowed, fetchList]);

  // Render-time selection fallback (no effect needed): unknown/absent selId
  // resolves to the first recently-promoted employee (matching the default
  // picker view), else the first employee, so the page never sits without a pick.
  const sel = useMemo(
    () => emps.find((e) => e.id === selId) || recentPromoted[0] || emps[0] || null,
    [emps, recentPromoted, selId],
  );

  useEffect(() => {
    const id = sel?.id;
    if (!id) return;
    queueMicrotask(() => { void fetchDetail(id); });
  }, [sel?.id, fetchDetail]);

  /* ── Derived journey (single source of truth for hero + panels) ── */
  const journey = useMemo(() => {
    const now = new Date();
    if (!detail || !detail.events.length) return null;
    return buildJourney(detail.events, now);
  }, [detail]);

  /* ── Picker — by default only the 5 most recently promoted employees;
     typing a search expands to everyone who matches. ── */
  const searching = query.trim().length > 0;
  const pickList = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return recentPromoted.length ? recentPromoted.slice(0, 5) : emps.slice(0, 5);
    }
    return emps.filter((e) =>
      [e.name, e.code, e.department, e.designation].some((v) => v.toLowerCase().includes(q)));
  }, [emps, recentPromoted, query]);

  /* ── Journey filter chips (only types that actually exist) ── */
  const filterTypes = useMemo(() => {
    const present = detail ? [...new Set(detail.events.map((e) => e.type))] : [];
    const order: Array<GrowthEvent['type']> = ['promo', 'grade_change', 'designation_change', 'confirmation', 'transfer', 'award'];
    return order.filter((t) => present.includes(t));
  }, [detail]);

  const shownEvents = useMemo(() => {
    if (!detail) return [];
    const evs = [...detail.events].reverse();
    if (filt === 'All') return evs;
    return evs.filter((e) => e.type === filt);
  }, [detail, filt]);

  /* ── Career statement — CSV export of the visible journey ── */
  const exportJourney = () => {
    if (!detail || !journey) return;
    const head = ['Date', 'Type', 'Title', 'From', 'To', 'Reason', 'Approved by', 'Request', 'Level', 'CTC', 'By'];
    const lines = detail.events.map((e, i) => [
      new Date(e.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      EV_META[e.type]?.[0] || e.type,
      e.title,
      e.fromLabel || '',
      e.toLabel || '',
      e.reason || '',
      e.approvedBy || '',
      e.requestNo || '',
      journey.evLevel[i] || '',
      (journey.ctcAt[i] ?? e.ctc) != null ? lakhs(journey.ctcAt[i] ?? (e.ctc as number)) : '',
      e.by,
    ]);
    const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [head, ...lines].map((r) => r.map(esc).join(',')).join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `growth-path-${detail.employee.code}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Career statement exported');
  };

  if (!allowed) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Growth Path History"
          sub="Every step of an employee's journey inside the company" />
        <Card title="Growth Path History">
          <div style={{ padding: '28px 0', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div className="strong">You do not have permission to view the Growth Path History</div>
            <div className="muted xs" style={{ marginTop: 4 }}>
              This page is available to HR, admin and manager roles only
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (listLoading) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Growth Path History"
          sub="Every step of an employee's journey inside the company — roles, levels, moves, pay and recognition" />
        <Card title="Growth Path History">
          <div style={{ padding: '40px', textAlign: 'center' }}>
            <span className="spin" style={{ display: 'inline-block', marginRight: 8 }} />
            <span className="muted">Loading employees…</span>
          </div>
        </Card>
      </div>
    );
  }

  if (listError) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Growth Path History"
          sub="Every step of an employee's journey inside the company — roles, levels, moves, pay and recognition" />
        <Card title="Growth Path History">
          <div style={{ padding: '32px', textAlign: 'center' }}>
            <Icon name="alert" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>{listError}</div>
            <div style={{ marginTop: 10 }}>
              <Btn small onClick={() => { void fetchList(); }}>Try again</Btn>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (!emps.length) {
    return (
      <div className="content-in">
        <PageHeader icon="trend" title="Growth Path History"
          sub="Every step of an employee's journey inside the company — roles, levels, moves, pay and recognition" />
        <Card title="Growth Path History">
          <div style={{ padding: '40px', textAlign: 'center' }}>
            <Icon name="trend" size={26} style={{ opacity: 0.4, marginBottom: 8 }} />
            <div>No employees yet.</div>
            <div className="muted xs">Growth paths appear here as soon as employees are added.</div>
          </div>
        </Card>
      </div>
    );
  }

  const emp = detail?.employee;
  const events = detail?.events || [];
  const j = journey;
  const first = events[0];
  const nowFrac = new Date().getFullYear() + new Date().getMonth() / 12;
  const withCompany = first ? dur(0, Math.max(0, (j?.exitDate ? ym(j.exitDate) : nowFrac) - ym(first.date))) : '—';
  const chips = first
    ? [
        j?.firstDesignation ? `${j.firstDesignation} → ${j.nowDesignation || emp?.designation || ''}` : '',
        emp?.department || '',
      ].filter(Boolean)
    : [];

  return (
    <div className="content-in">
      <PageHeader
        icon="trend"
        title="Growth Path History"
        sub="Every step of an employee's journey inside the company — roles, levels, moves, pay and recognition"
        actions={
          <>
            <Btn icon="download" onClick={exportJourney} disabled={!detail || !j}>Career Statement</Btn>
            {/* BUG_321 — navigates to the Promotion page with this employee preselected. */}
            <Btn variant="primary" icon="trend" onClick={() => startPromotion(sel?.id || emp?.id)}>Start Promotion</Btn>
          </>
        }
      />

      {/* ── Employee picker strip — default: 5 recently promoted ── */}
      <div style={{ marginBottom: 12, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchBox
          value={query}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
          placeholder={`Search ${emps.length} employees by name, ID, department…`}
          w={340}
        />
        {!searching && recentPromoted.length > 0 && (
          <span className="gp-hint">
            <Icon name="trend" size={12} />
            Showing {Math.min(5, recentPromoted.length)} recently promoted — search to see everyone
          </span>
        )}
      </div>
      <div className="gp-pick">
        {pickList.map((p) => (
          <button
            key={p.id}
            className={`gp-p ${sel?.id === p.id ? 'on' : ''}`}
            onClick={() => { setSelId(p.id); setFilt('All'); }}
            title={`${p.name} · ${p.designation}`}
          >
            <Avatar name={p.name} size={34} />
            <span>
              <b>{p.name}</b>
              <span>{p.designation || p.department}</span>
            </span>
          </button>
        ))}
        {pickList.length === 0 && <span className="muted xs" style={{ padding: '8px 4px' }}>No employees match “{query}”.</span>}
      </div>

      {/* ── Hero — identity + KPIs + ascent chart ── */}
      {emp && j && first ? (
        <div className="gp-hero" key={emp.id}>
          <div className="gp-id">
            <div className="row g10">
              <Avatar name={emp.name} size={48} />
              <div>
                <h2>{emp.name}</h2>
                <span>{emp.code} · {emp.department}</span>
              </div>
            </div>
            <div className="gp-path">
              <span>{j.firstDesignation || first.title}</span>
              <Icon name="right" size={13} />
              <b>{j.nowDesignation || emp.designation}</b>
            </div>
            <div className="row g6" style={{ flexWrap: 'wrap' }}>
              {emp.designation ? <span className="gp-chip">{emp.designation}</span> : null}
              {emp.branch ? <span className="gp-chip o">{emp.branch}</span> : null}
              {chips[0] && chips[0] !== emp.designation ? <span className="gp-chip o">{chips[0]}</span> : null}
            </div>
            <div className="gp-kpis">
              <div><b>{withCompany}</b><span>With company</span></div>
              <div><b>{j.promos}</b><span>Promotions</span></div>
              <div><b>{j.avgGapMonths !== null ? `${j.avgGapMonths}m` : '—'}</b><span>Avg. time to step up</span></div>
              <div><b>{j.ctcX ? `${j.ctcX}×` : '—'}</b><span>CTC growth</span></div>
            </div>
          </div>
          <div className="gp-chart">
            <div className="gp-chart-h"><b>Career ascent</b><span>Level over time</span></div>
            <AscentChart events={events} j={j} />
          </div>
        </div>
      ) : (
        <Card title={sel?.name || 'Growth Path'}>
          <div style={{ padding: '28px 0', textAlign: 'center' }}>
            {detailLoading ? (
              <><span className="spin" style={{ display: 'inline-block', marginRight: 8 }} /><span className="muted">Loading journey…</span></>
            ) : (
              <><Icon name="trend" size={26} style={{ opacity: 0.4, marginBottom: 8 }} /><div className="muted">No journey events recorded for this employee yet.</div></>
            )}
          </div>
        </Card>
      )}

      {/* ── Journey + side panels ── */}
      {emp && j && first ? (
        <div className="cols-2-1">
          <Card
            pad={false}
            title="Journey"
            sub={`${events.length} milestone${events.length === 1 ? '' : 's'} since ${ymLabel(first.date)}`}
            actions={
              <div className="row g6">
                <span className={`chip ${filt === 'All' ? 'on' : ''}`} onClick={() => setFilt('All')}>All</span>
                {filterTypes.map((t) => (
                  <span key={t} className={`chip ${filt === t ? 'on' : ''}`} onClick={() => setFilt(t)}>
                    {EV_META[t]?.[0] || t}
                  </span>
                ))}
              </div>
            }
          >
            <div className="jr-list" key={emp.id + filt}>
              {shownEvents.map((e) => {
                const idx = events.indexOf(e);
                const [lab, ic, c] = EV_META[e.type] || [e.type, 'file', '#64748b'];
                const lv = j.evLevel[idx];
                const prevLevel = idx > 0 ? j.evLevel[idx - 1] : null;
                const lvUp = prevLevel && lv && prevLevel !== lv && e.type !== 'exit';
                const ctc = j.ctcAt[idx] ?? e.ctc;
                const prevCtc = idx > 0 ? (j.ctcAt[idx - 1] ?? events[idx - 1].ctc) : null;
                const delta = prevCtc && ctc && ctc !== prevCtc ? Math.round((ctc / prevCtc - 1) * 100) : null;
                return (
                  <div
                    key={`${e.date}-${idx}`}
                    className={`jr-i ${e.type === 'promo' ? 'is-promo' : ''}`}
                    style={{ '--c': c } as React.CSSProperties}
                  >
                    <div className="jr-date">
                      <b>{ymLabel(e.date).split(' ')[0]}</b>
                      <span>{new Date(e.date).getFullYear()}</span>
                    </div>
                    <span className="jr-dot"><Icon name={ic} size={14} /></span>
                    <div className="jr-card">
                      <div className="row jb g8">
                        <span className="jr-type">{lab}</span>
                        {lvUp ? <span className="jr-lv">{prevLevel} → {lv}</span> : null}
                      </div>
                      <b>{e.title}</b>
                      {/* HRMS_BUG_589 — from → to, reason and the approver behind the event. */}
                      {e.fromLabel && e.toLabel ? (
                        <div className="jr-move"><span>{e.fromLabel}</span><Icon name="right" size={12} /><b>{e.toLabel}</b></div>
                      ) : null}
                      {e.reason ? <p><span className="muted">Reason:</span> {e.reason}</p> : null}
                      {!e.reason && e.detail ? <p>{e.detail}</p> : null}
                      <div className="jr-meta">
                        <span><Icon name="user" size={11} />{e.approvedBy ? `Approved by ${e.approvedBy}` : e.by}</span>
                        {e.requestNo ? <span>Ref. {e.requestNo}</span> : null}
                        {ctc != null && <span>CTC {lakhs(ctc)}{delta != null && delta !== 0 && <em className={delta > 0 ? 'up' : ''}>{delta > 0 ? '+' : ''}{delta}%</em>}</span>}
                        {/* HRMS_BUG_574 — a promotion's issued letter opens the real letter view. */}
                        {e.type === 'promo' && e.sourceTable === 'promotion' && e.sourceId && (
                          <a
                            className="lnk"
                            style={{ cursor: 'pointer' }}
                            onClick={() => router.push(`/employees/promotion?letter=${encodeURIComponent(String(e.sourceId))}`)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(ev: React.KeyboardEvent) => { if (ev.key === 'Enter') { ev.preventDefault(); router.push(`/employees/promotion?letter=${encodeURIComponent(String(e.sourceId))}`); } }}
                          >
                            <Icon name="file" size={11} />Letter
                          </a>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {filt === 'All' && shownEvents.length === 0 && (
                <div className="muted xs" style={{ padding: '8px 0' }}>No milestones of this type yet.</div>
              )}
            </div>
          </Card>

          <div className="stack">
            <Card title="Time at each level">
              <div className="lv-ladder">
                {/* Ladder reads top-down: highest level first, current level highlighted */}
                {[...j.LEVELS].reverse().map((l) => {
                  const t = j.lvTime[l] || 0;
                  const isNow = l === j.currentLevel;
                  return (
                    <div key={l} className={`lv-r ${t ? '' : 'none'} ${isNow ? 'now' : ''}`}>
                      <b>{l}</b>
                      <div className="lv-bar"><i style={{ width: `${(t / j.maxLv) * 100}%` }} /></div>
                      <span>{t ? dur(0, t) : '—'}</span>
                    </div>
                  );
                })}
              </div>
            </Card>

            <Card title="Promotion readiness" sub={`${dur(0, j.sinceUpYears)} since last step up`}>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                <Ring
                  value={j.ready}
                  max={100}
                  size={84}
                  label={`${j.ready}%`}
                  sub="ready"
                  color={j.ready >= 100 ? '#16a34a' : '#d97706'}
                />
                <dl className="mini" style={{ margin: 0, flex: 1 }}>
                  <dt>Current</dt>
                  <dd>{j.currentLevel} · {j.nowDesignation || emp.designation}</dd>
                  <dt>Policy min.</dt>
                  <dd>24 months in level</dd>
                  <dt>Status</dt>
                  <dd>{j.ready >= 100 ? 'Eligible for review' : 'Accruing time in level'}</dd>
                </dl>
              </div>
              <Btn
                variant="primary"
                icon="trend"
                style={{ width: '100%', justifyContent: 'center', marginTop: 14 }}
                onClick={() => startPromotion(emp.id)}
              >
                Start promotion for {emp.name.split(' ')[0]}
              </Btn>
            </Card>

            <Card title="Recognition">
              {detail?.recognitions.length ? (
                detail.recognitions.map((r) => (
                  <div key={`${r.date}-${r.title}`} className="ev">
                    <span className="ic-sq" style={{ background: '#fdf2f8', color: '#db2777' }}>
                      <Icon name="sparkle" size={14} />
                    </span>
                    <div>
                      <b>{r.title}</b>
                      <span>{ymLabel(r.date)}{r.message ? ` · ${r.message}` : ''}</span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="muted xs">No awards recorded yet.</div>
              )}
            </Card>
          </div>
        </div>
      ) : null}

      <style>{`
        /* ── Growth Path History (ported from the 3Boxes reference) ── */
        .gp-pick { display: flex; gap: 8px; overflow: auto; margin-bottom: 14px; padding-bottom: 2px; max-height: 200px; flex-wrap: wrap; }
        .gp-p { display: flex; gap: 10px; align-items: center; padding: 8px 14px 8px 8px; border: 1px solid var(--bd); border-radius: 40px; background: #fff; cursor: pointer; text-align: left; transition: .15s; }
        .gp-p:hover { border-color: #cbd5d1; }
        .gp-p.on { border-color: var(--g); background: var(--gbg); box-shadow: 0 0 0 3px #22c55e22; }
        .gp-p b { display: block; font-size: 12.5px; }
        .gp-p span { font-size: 10.5px; color: var(--mu); }
        .gp-hero { display: grid; grid-template-columns: 330px minmax(0,1fr); border-radius: 16px; overflow: hidden; background: var(--sb); color: #fff; margin-bottom: 16px; position: relative; }
        .gp-hero::before { content: ''; position: absolute; inset: 0; background: radial-gradient(600px 220px at 85% 0%, #16a34a2e, transparent 70%); pointer-events: none; }
        .gp-id { padding: 22px; border-right: 1px solid #ffffff12; display: flex; flex-direction: column; gap: 14px; position: relative; }
        .gp-id h2 { margin: 0; font-size: 19px; color: #fff; }
        .gp-id .row span { font-size: 11.5px; color: #a3b3ad; }
        .gp-path { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #a3b3ad; flex-wrap: wrap; }
        .gp-path b { color: #4ade80; font-size: 14px; }
        .gp-chip { font-size: 10.5px; font-weight: 600; padding: 3px 9px; border-radius: 12px; background: #16a34a33; color: #86efac; width: fit-content; }
        .gp-chip.o { background: #ffffff10; color: #c9d4d0; }
        .gp-kpis { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: #ffffff12; border-radius: 10px; overflow: hidden; margin-top: auto; }
        .gp-kpis div { background: #16231f; padding: 10px 12px; }
        .gp-kpis b { display: block; font-size: 19px; font-weight: 700; color: #fff; }
        .gp-kpis span { font-size: 10.5px; color: #a3b3ad; }
        .gp-chart { padding: 16px 18px 10px; position: relative; min-width: 0; }
        .gp-chart-h { display: flex; gap: 10px; align-items: baseline; }
        .gp-chart-h b { font-size: 13px; color: #fff; }
        .gp-chart-h span { font-size: 11px; color: #6c7d77; }
        .asc-svg { width: 100%; height: auto; display: block; overflow: visible; }
        .asc-lv, .asc-yr { fill: #6c7d77; font-size: 10px; font-family: 'JetBrains Mono', monospace; }
        .asc-tag { fill: #e2e8e5; font-size: 10px; font-weight: 600; }
        .asc-line { stroke-dasharray: 2000; stroke-dashoffset: 2000; animation: ascDraw 1.6s cubic-bezier(.4,.1,.2,1) forwards; }
        .asc-node { opacity: 0; animation: fadeIn .4s forwards; }
        .asc-pulse { animation: ascPulse 1.8s infinite; }
        @keyframes ascDraw { to { stroke-dashoffset: 0; } }
        @keyframes ascPulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
        .jr-list { padding: 16px 18px 18px; position: relative; max-height: 640px; overflow-y: auto; }
        .jr-i { display: grid; grid-template-columns: 52px 30px 1fr; gap: 12px; position: relative; padding-bottom: 14px; }
        .jr-i::before { content: ''; position: absolute; left: 78px; top: 30px; bottom: 0; width: 2px; background: #eef2f0; }
        .jr-i:last-child::before { display: none; }
        .jr-date { text-align: right; padding-top: 6px; }
        .jr-date b { display: block; font-size: 12.5px; }
        .jr-date span { font-size: 10.5px; color: var(--mu2); font-family: 'JetBrains Mono', monospace; }
        .jr-dot { width: 30px; height: 30px; border-radius: 50%; background: var(--c); color: #fff; display: inline-flex; align-items: center; justify-content: center; position: relative; z-index: 1; box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 18%, transparent); }
        .jr-card { border: 1px solid var(--bd); border-radius: 10px; padding: 10px 13px; background: #fff; transition: .15s; min-width: 0; }
        .jr-card:hover { border-color: #cbd5d1; box-shadow: 0 4px 14px -8px #0f1f1a33; }
        .jr-card > b { display: block; font-size: 13px; margin-top: 2px; }
        .jr-card p { margin: 3px 0 0; font-size: 11.5px; color: var(--mu); }
        .jr-type { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--c); }
        /* HRMS_BUG_589 — from → to line inside a journey card */
        .jr-move { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 2px 0 6px; font-size: 12px; color: var(--mu); }
        .jr-move span { text-decoration: line-through; text-decoration-color: #cbd5e1; }
        .jr-move b { color: var(--tx); }
        .jr-move svg { color: var(--g); flex: none; }
        .jr-lv { font-family: 'JetBrains Mono', monospace; font-size: 10.5px; font-weight: 600; background: #f5f3ff; color: #6d28d9; padding: 1px 6px; border-radius: 5px; }
        .jr-meta { display: flex; gap: 14px; align-items: center; margin-top: 8px; font-size: 11px; color: var(--mu); flex-wrap: wrap; }
        .jr-meta > span { display: inline-flex; align-items: center; gap: 4px; }
        .jr-meta em { font-style: normal; font-weight: 700; margin-left: 4px; color: var(--mu); }
        .jr-meta em.up { color: #15803d; }
        .lv-ladder { display: flex; flex-direction: column; gap: 8px; }
        .lv-r { display: grid; grid-template-columns: 28px 1fr 56px; gap: 10px; align-items: center; font-size: 12px; }
        .lv-r b { font-family: 'JetBrains Mono', monospace; font-size: 11px; color: var(--mu); }
        .lv-r > span { text-align: right; color: var(--mu); font-size: 11px; }
        .lv-bar { height: 10px; background: #f0f3f2; border-radius: 6px; overflow: hidden; }
        .lv-bar i { display: block; height: 100%; background: #86efac; border-radius: 6px; }
        .lv-r.now b { color: var(--g); }
        .lv-r.now .lv-bar i { background: var(--g); }
        .lv-r.now > span { color: var(--g); font-weight: 700; }
        .lv-r.none { opacity: .45; }
        .gp-hint { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--mu); background: var(--gbg); border: 1px solid var(--gbd); border-radius: 12px; padding: 3px 10px; }
        @media (max-width: 900px) {
          .gp-hero { grid-template-columns: 1fr; }
          .gp-id { border-right: 0; border-bottom: 1px solid #ffffff12; }
          .jr-i { grid-template-columns: 44px 26px 1fr; gap: 8px; }
          .jr-i::before { left: 60px; }
        }
      `}</style>
    </div>
  );
}
