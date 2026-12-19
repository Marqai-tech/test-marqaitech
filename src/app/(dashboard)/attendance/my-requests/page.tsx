'use client';

/**
 * MY REQUESTS — Attendance module (employee self-service view)
 *
 * Recreates the prototype's "My Requests" employee screen:
 *   - gradient hero (My requests breadcrumb + date + Dashboard/My calendar chips)
 *   - 4 KPI cards (Pending / Approved / Rejected / Cancelled)
 *   - filter pills (All / Pending / Approved / Rejected)
 *   - request history rows: per-type icon (type color), code + relative time,
 *     detail line, reason, status badge
 *   - "New request" hero chip + per-row card linking to the existing apply
 *     pages (Regularization / WFH / Permission / Gate Pass / Comp-Off)
 *
 * LIVES at /attendance/my-requests. Data: /api/attendance/requests?scope=mine.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiRefreshCw, FiHome, FiClock, FiShield, FiGift, FiCalendar, FiChevronRight,
  FiPlus, FiInbox, FiCheckCircle, FiXCircle, FiMinusCircle,
} from 'react-icons/fi';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { getToken } from '@/lib/token-storage';
import StrokeText from '@/components/StrokeText';


type ReqRow = {
  id: string;
  requestType: string;
  subtype?: string | null;
  status: string;
  startDate: string;
  endDate?: string | null;
  reason?: string;
  createdAt: string;
  employee?: { firstName?: string; lastName?: string; employeeId?: string } | null;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function isoDate(d: string | Date): string {
  if (!d) return '';
  if (typeof d === 'string') return d.length >= 10 ? d.slice(0, 10) : d;
  return new Date(d).toISOString().slice(0, 10);
}

function relTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

const TYPES: { key: string; label: string; icon: React.ReactNode; bg: string; color: string }[] = [
  { key: 'REGULARIZATION', label: 'Regularization', icon: <FiRefreshCw className="w-4 h-4" />, bg: '#eef2ff', color: '#4f46e5' },
  { key: 'WFH', label: 'WFH', icon: <FiHome className="w-4 h-4" />, bg: '#e0f2fe', color: '#0284c7' },
  { key: 'HOURLY_PERMISSION', label: 'Hourly permission', icon: <FiClock className="w-4 h-4" />, bg: '#fef3c7', color: '#d97706' },
  { key: 'GATE_PASS', label: 'Gate pass', icon: <FiShield className="w-4 h-4" />, bg: '#fce7f3', color: '#db2777' },
  { key: 'HOLIDAY_WORK', label: 'Comp-off claim', icon: <FiGift className="w-4 h-4" />, bg: '#ccfbf1', color: '#0d9488' },
];

function typeMeta(key: string) {
  return TYPES.find(t => t.key === key) || TYPES[0];
}

function codeOf(r: ReqRow): string {
  const s = r.id.slice(-4);
  switch (r.requestType) {
    case 'WFH': return `WFH-${s}`;
    case 'HOURLY_PERMISSION': return `PER-${s}`;
    case 'GATE_PASS': return `GP-${s}`;
    case 'HOLIDAY_WORK': return `CO-${s}`;
    default: return `REG-${s}`;
  }
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'bg-amber-50 text-amber-700 border border-amber-100' },
  approved: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700 border border-emerald-100' },
  rejected: { label: 'Rejected', cls: 'bg-red-50 text-red-600 border border-red-100' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-50 text-slate-500 border border-slate-200' },
  completed: { label: 'Completed', cls: 'bg-sky-50 text-sky-700 border border-sky-100' },
};

function detailFor(r: ReqRow): string {
  const s = isoDate(r.startDate);
  const e = r.endDate ? isoDate(r.endDate) : null;
  switch (r.requestType) {
    case 'REGULARIZATION':
      return `${s} · General shift · ${r.subtype || 'punch correction'}`;
    case 'WFH':
      return `${e && e !== s ? `${s} → ${e}` : s} · ${r.subtype === 'half_day' ? 'Half day' : 'Full day'}`;
    case 'HOURLY_PERMISSION':
      return `${s} · hourly window (1–4h)`;
    case 'GATE_PASS':
      return `${r.subtype === 'official' ? 'Official' : 'Personal'} out · ${s}`;
    case 'HOLIDAY_WORK':
      return `Worked ${s} · comp-off claim`;
    default:
      return s;
  }
}

const APPLY_LINKS: Record<string, string> = {
  REGULARIZATION: '/attendance/regularize',
  WFH: '/attendance/wfh',
  HOURLY_PERMISSION: '/attendance/permission',
  GATE_PASS: '/attendance/gatepass',
  HOLIDAY_WORK: '/attendance/comp-off',
};

export default function MyRequestsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);

  const [rows, setRows] = useState<ReqRow[]>([]);
  const [loading, setLoading] = useState(true);

  const statusFilter = searchParams.get('status') || 'all';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const res = await fetch(`/api/attendance/requests?scope=mine${sq ? `&${sq}` : ''}`, { headers: authHeaders() });
      const data = res.ok ? await res.json() : { requests: [] };
      setRows(data.requests || []);
    } catch {
      toast.error('Could not load your requests');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery]);

  useEffect(() => { load() }, [load]);

  const setFilter = (s: string) => {
    router.replace(s === 'all' ? '/attendance/my-requests' : `/attendance/my-requests?status=${s}`, { scroll: false });
  };

  const kpi = useMemo(() => ({
    pending: rows.filter(r => r.status === 'pending').length,
    approved: rows.filter(r => r.status === 'approved').length,
    rejected: rows.filter(r => r.status === 'rejected').length,
    cancelled: rows.filter(r => ['cancelled', 'completed'].includes(r.status)).length,
  }), [rows]);

  const visible = useMemo(() => {
    if (statusFilter === 'all') return rows;
    return rows.filter(r => r.status === statusFilter);
  }, [rows, statusFilter]);

  const today = isoDate(new Date());
  const fmtDay = (d: string) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;

  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white flex items-center gap-4 flex-wrap"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex-1 min-w-[220px] relative z-10">
          <h2 className="stroke-heading-wrap"><StrokeText text={`My Requests`} strokeColor="#A78BFA" strokeWidth={1.4} drawDuration={1.6} fillDelay={0.2} stagger={0.05} trigger="mount" fillMode="wipe" wipeFrom="left" fontSize={20} fontWeight={800} letterSpacing={-0.5} hoverRedraw className="!w-auto" /></h2>
          <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
            <span>Attendance</span>
            <FiChevronRight className="w-3 h-3" />
            <span>My requests</span>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap justify-end relative z-10">
          <Link href="/attendance/my-dashboard"
            className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
            Dashboard
          </Link>
          <Link href="/attendance/my-calendar"
            className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
            <FiCalendar className="w-3.5 h-3.5" /> My calendar
          </Link>
          <span className="inline-flex items-center bg-white text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">{fmtDay(today)}</span>
        </div>
      </div>

      {/* ═══ KPI CARDS ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          { label: 'Pending', value: kpi.pending, acc: '#d97706', icon: <FiInbox className="w-4 h-4" />, status: 'pending' },
          { label: 'Approved', value: kpi.approved, acc: '#16a34a', icon: <FiCheckCircle className="w-4 h-4" />, status: 'approved' },
          { label: 'Rejected', value: kpi.rejected, acc: '#dc2626', icon: <FiXCircle className="w-4 h-4" />, status: 'rejected' },
          { label: 'Cancelled', value: kpi.cancelled, acc: '#64748b', icon: <FiMinusCircle className="w-4 h-4" />, status: 'all' },
        ].map(k => (
          <button key={k.label} onClick={() => setFilter(k.status)} className="thb-card p-4 text-left relative overflow-hidden cursor-pointer">
            <span className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ background: k.acc }} />
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-thb-text-secondary font-medium">{k.label}</span>
              <span style={{ color: k.acc }}>{k.icon}</span>
            </div>
            <div className="text-[28px] font-extrabold tracking-tight text-thb-text-primary my-1 leading-none">{k.value}</div>
            <div className="text-[11.5px] text-thb-text-muted">Your requests</div>
          </button>
        ))}
      </div>

      {/* ═══ REQUEST HISTORY ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-4 py-3.5 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-sm font-bold text-thb-text-primary m-0">Request history</h2>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
              {loading ? 'Loading…' : `Decisions show up here instantly · ${visible.length} shown`}
            </p>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {(['all', 'pending', 'approved', 'rejected'] as const).map(s => (
              <button key={s} onClick={() => setFilter(s)}
                className={`px-3 py-1.5 rounded-[9px] text-[12px] font-semibold capitalize border transition-colors
                  ${statusFilter === s ? 'bg-indigo-500 border-indigo-500 text-white' : 'border-thb-border bg-white text-thb-text-muted hover:border-indigo-200'}`}>
                {s}
              </button>
            ))}
            <Link href="/attendance/regularize"
              className="px-3 py-1.5 rounded-[9px] text-[12px] font-bold bg-emerald-600 text-white inline-flex items-center gap-1.5 hover:bg-emerald-700 transition-colors">
              <FiPlus className="w-3.5 h-3.5" /> New request
            </Link>
          </div>
        </div>

        <div>
          {visible.map(r => {
            const tm = typeMeta(r.requestType);
            const sb = STATUS_BADGE[r.status] || STATUS_BADGE.pending;
            return (
              <div key={r.id} className="grid gap-3.5 items-center px-4 py-3 border-t border-slate-100 hover:bg-indigo-50/30 transition-colors"
                style={{ gridTemplateColumns: 'minmax(38px,auto) minmax(0,1.3fr) minmax(0,1.7fr) 110px 90px' }}>
                <span className="w-9 h-9 rounded-[10px] grid place-items-center shrink-0" style={{ background: tm.bg, color: tm.color }} title={tm.label}>
                  {tm.icon}
                </span>
                <div className="min-w-0">
                  <b className="block text-[13px] text-thb-text-primary">{tm.label}</b>
                  <span className="block text-[11px] text-thb-text-muted">{codeOf(r)} · {relTime(r.createdAt)}</span>
                </div>
                <div className="text-[12px] text-thb-text-secondary leading-relaxed min-w-0">
                  <div>{detailFor(r)}</div>
                  {r.reason && <em className="not-italic text-thb-text-muted block text-[11px] truncate" title={r.reason}>&ldquo;{r.reason}&rdquo;</em>}
                </div>
                <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-1 rounded-full w-fit ${sb.cls}`}>
                  <i className="w-1.5 h-1.5 rounded-full bg-current" /> {sb.label}
                </span>
                <Link href={APPLY_LINKS[r.requestType] || '/attendance/regularize'} title="Apply again"
                  className="justify-self-end w-8 h-8 grid place-items-center rounded-lg border border-thb-border bg-white text-thb-text-muted hover:text-indigo-600 hover:border-indigo-200 transition-colors">
                  <FiPlus className="w-3.5 h-3.5" />
                </Link>
              </div>
            );
          })}
          {!loading && visible.length === 0 && (
            <div className="text-center py-10 text-sm text-thb-text-muted">
              <FiInbox className="inline w-5 h-5 mr-1.5 mb-1 text-thb-text-muted/60" />
              Nothing here — no requests match the current filter.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
