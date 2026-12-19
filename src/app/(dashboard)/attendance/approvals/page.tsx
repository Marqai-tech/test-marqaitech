'use client';

/**
 * APPROVALS INBOX — Attendance module (tenant admin view)
 *
 * Recreates the prototype's "Approvals Inbox" admin screen:
 *   - gradient hero (Approvals breadcrumb + date)
 *   - 4 KPI cards (Pending / Approved / Rejected / Total, accent-bar style)
 *   - status pills (Pending | Approved | Rejected | All) + type count tabs
 *     (Regularization, WFH, Permission, Gate pass, Comp-off, Holiday work)
 *   - request rows: avatar icon (per-type color) | employee + request meta |
 *     detail line | status badge | Reject / Approve buttons
 *   - "Select all pending" bulk line with approve-all
 *
 * LIVES at /attendance/approvals. Data: /api/attendance/requests?scope=all,
 * actions: PATCH /api/attendance/requests/[id] { action: 'approve'|'reject' }.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiGrid, FiRefreshCw, FiHome, FiClock, FiShield, FiGift, FiCalendar,
  FiChevronRight, FiCheck, FiX, FiInbox, FiCheckCircle, FiXCircle,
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
  employee?: { id?: string; firstName?: string; lastName?: string; employeeId?: string; email?: string } | null;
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

function initials(first?: string, last?: string): string {
  return `${(first || '?')[0]}${(last || '')[0]}`.toUpperCase();
}

const TYPES: Array<{ key: string; label: string; tab: string; icon: React.ReactNode; bg: string; color: string }> = [
  { key: 'REGULARIZATION', label: 'Regularization', tab: 'Regularization', icon: <FiRefreshCw className="w-4 h-4" />, bg: '#eef2ff', color: '#4f46e5' },
  { key: 'WFH', label: 'WFH', tab: 'WFH', icon: <FiHome className="w-4 h-4" />, bg: '#e0f2fe', color: '#0284c7' },
  { key: 'HOURLY_PERMISSION', label: 'Hourly permission', tab: 'Permission', icon: <FiClock className="w-4 h-4" />, bg: '#fef3c7', color: '#d97706' },
  { key: 'GATE_PASS', label: 'Gate pass', tab: 'Gate pass', icon: <FiShield className="w-4 h-4" />, bg: '#fce7f3', color: '#db2777' },
  { key: 'HOLIDAY_WORK', label: 'Comp-off claim', tab: 'Comp-off', icon: <FiGift className="w-4 h-4" />, bg: '#ccfbf1', color: '#0d9488' },
];

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'bg-amber-50 text-amber-700 border border-amber-100' },
  approved: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700 border border-emerald-100' },
  rejected: { label: 'Rejected', cls: 'bg-red-50 text-red-600 border border-red-100' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-50 text-slate-500 border border-slate-200' },
  completed: { label: 'Completed', cls: 'bg-sky-50 text-sky-700 border border-sky-100' },
};

function typeMeta(key: string) {
  return TYPES.find(t => t.key === key) || TYPES[0];
}

function relTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function detailFor(r: ReqRow): string {
  const s = isoDate(r.startDate);
  const e = r.endDate ? isoDate(r.endDate) : null;
  switch (r.requestType) {
    case 'REGULARIZATION':
      return `${s} · General shift${e && e !== s ? ` · ${s} → ${e}` : ''}`;
    case 'WFH':
      return `${e && e !== s ? `Full day · ${s} → ${e}` : s}${r.subtype === 'half_day' ? ' · Half day' : ' · Full day'}`;
    case 'HOURLY_PERMISSION':
      return `${s} · hourly window`;
    case 'GATE_PASS':
      return `${r.subtype === 'official' ? 'Official' : 'Personal'} out · ${s}`;
    case 'HOLIDAY_WORK':
      return `Worked ${s} · comp-off claim`;
    default:
      return s;
  }
}

export default function ApprovalsInboxPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);

  const [rows, setRows] = useState<ReqRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  // filters
  const statusFilter = (searchParams.get('status') || 'pending') as string; // pending | approved | rejected | all
  const typeFilter = searchParams.get('type') || 'all';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const res = await fetch(`/api/attendance/requests?scope=all${sq ? `&${sq}` : ''}`, { headers: authHeaders() });
      const data = res.ok ? await res.json() : { requests: [] };
      setRows(data.requests || []);
    } catch {
      toast.error('Could not load requests');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery]);

  useEffect(() => { load() }, [load]);

  const setFilter = (patch: Record<string, string>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(patch).forEach(([k, v]) => {
      if (v === 'all' || v === 'pending') params.set(k, v);
      else params.set(k, v);
      if (v === 'all' && k === 'type') params.set(k, 'all');
    });
    router.replace(`/attendance/approvals?${params.toString()}`, { scroll: false });
  };

  /* ── KPIs ── */
  const kpi = useMemo(() => ({
    pending: rows.filter(r => r.status === 'pending').length,
    approved: rows.filter(r => r.status === 'approved').length,
    rejected: rows.filter(r => r.status === 'rejected').length,
    total: rows.length,
  }), [rows]);

  const typeCounts = useMemo(() => {
    const c: Record<string, number> = {};
    rows.forEach(r => { if (r.status === 'pending') c[r.requestType] = (c[r.requestType] || 0) + 1; });
    return c;
  }, [rows]);

  const visible = useMemo(() => {
    let out = rows;
    if (statusFilter !== 'all') out = out.filter(r => r.status === statusFilter);
    if (typeFilter !== 'all') out = out.filter(r => r.requestType === typeFilter);
    return out;
  }, [rows, statusFilter, typeFilter]);

  /* ── actions ── */
  const act = async (id: string, action: 'approve' | 'reject') => {
    setBusy(id);
    try {
      const res = await fetch(`/api/attendance/requests/${id}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({ action, comments: action === 'approve' ? 'Approved from Attendance Approvals Inbox' : 'Rejected from Attendance Approvals Inbox' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Action failed');
      toast.success(`Request ${action === 'approve' ? 'approved' : 'rejected'}`);
      setRows(rs => rs.map(r => r.id === id ? { ...r, status: action === 'approve' ? 'approved' : 'rejected' } : r));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  const approveAllPending = async () => {
    const pending = visible.filter(r => r.status === 'pending');
    if (!pending.length) { toast.error('No pending requests to approve'); return; }
    let ok = 0, fail = 0;
    for (const r of pending) {
      try {
        const res = await fetch(`/api/attendance/requests/${r.id}`, {
          method: 'PATCH', headers: authHeaders(),
          body: JSON.stringify({ action: 'approve', comments: 'Bulk-approved from Approvals Inbox' }),
        });
        res.ok ? ok++ : fail++;
      } catch { fail++; }
    }
    toast.success(`Approved ${ok} request${ok === 1 ? '' : 's'}${fail ? ` · ${fail} failed` : ''}`);
    load();
  };

  const today = isoDate(new Date());
  const fmtDay = (d: string) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;

  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white flex items-center gap-4 flex-wrap"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex-1 min-w-[220px] relative z-10">
          <h2 className="stroke-heading-wrap"><StrokeText text={`Approvals Inbox`} strokeColor="#A78BFA" strokeWidth={1.4} drawDuration={1.6} fillDelay={0.2} stagger={0.05} trigger="mount" fillMode="wipe" wipeFrom="left" fontSize={20} fontWeight={800} letterSpacing={-0.5} hoverRedraw className="!w-auto" /></h2>
          <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
            <Link href="/attendance/dashboard" className="text-white hover:underline">Attendance</Link>
            <FiChevronRight className="w-3 h-3" />
            <span>Approvals</span>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap justify-end relative z-10">
          <span className="inline-flex items-center bg-white text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">{fmtDay(today)}</span>
        </div>
      </div>

      {/* ═══ VIEW PILLS ═══ */}
      <div className="inline-flex gap-1 bg-white border border-thb-border rounded-xl p-1 shadow-sm">
        <Link href="/attendance/dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          <FiGrid className="w-3.5 h-3.5" /> Admin View
        </Link>
        <Link href="/attendance/my-dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary">Admin Calendar View</Link>
        <Link href="/attendance/records" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          <FiGrid className="w-3.5 h-3.5" /> Attendance Records
        </Link>
        <Link href="/attendance/my-dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary">My Attendance</Link>
      </div>

      {/* ═══ KPI CARDS ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          { label: 'Pending', value: kpi.pending, acc: '#d97706', icon: <FiInbox className="w-4 h-4" />, status: 'pending' },
          { label: 'Approved', value: kpi.approved, acc: '#16a34a', icon: <FiCheckCircle className="w-4 h-4" />, status: 'approved' },
          { label: 'Rejected', value: kpi.rejected, acc: '#dc2626', icon: <FiXCircle className="w-4 h-4" />, status: 'rejected' },
          { label: 'Total', value: kpi.total, acc: '#4f46e5', icon: <FiCalendar className="w-4 h-4" />, status: 'all' },
        ].map(k => (
          <button key={k.label} onClick={() => setFilter({ status: k.status })} className="thb-card p-4 text-left relative overflow-hidden cursor-pointer">
            <span className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ background: k.acc }} />
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-thb-text-secondary font-medium">{k.label}</span>
              <span style={{ color: k.acc }}>{k.icon}</span>
            </div>
            <div className="text-[28px] font-extrabold tracking-tight text-thb-text-primary my-1 leading-none">{k.value}</div>
            <div className="text-[11.5px] text-thb-text-muted">Every employee request in one place</div>
          </button>
        ))}
      </div>

      {/* ═══ REQUESTS CARD ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-4 py-3.5 border-b border-thb-border">
          <h2 className="text-sm font-bold text-thb-text-primary m-0">Approvals Inbox requests</h2>
          <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
            {loading ? 'Loading…' : `${visible.length} shown · only Tenant Admin can approve or reject`}
          </p>
        </div>

        {/* status pills + type tabs (per prototype rq-tabs) */}
        <div className="px-4 pt-3 pb-2 flex gap-1.5 flex-wrap">
          {(['pending', 'approved', 'rejected', 'all'] as const).map(s => (
            <button key={s} onClick={() => setFilter({ status: s })}
              className={`px-3 py-1.5 rounded-[9px] text-[12px] font-semibold capitalize border transition-colors
                ${statusFilter === s ? 'bg-indigo-500 border-indigo-500 text-white' : 'border-thb-border bg-white text-thb-text-muted hover:border-indigo-200'}`}>
              {s}
              <span className={`ml-1.5 text-[10px] font-extrabold ${statusFilter === s ? 'text-indigo-100' : 'text-red-500'}`}>
                {s === 'pending' ? kpi.pending : s === 'approved' ? kpi.approved : s === 'rejected' ? kpi.rejected : kpi.total}
              </span>
            </button>
          ))}
        </div>
        <div className="px-4 pb-3 flex gap-1.5 flex-wrap items-center">
          <button onClick={() => setFilter({ type: 'all' })}
            className={`px-3 py-1 rounded-full text-[11px] font-bold border ${typeFilter === 'all' ? 'bg-slate-800 border-slate-800 text-white' : 'border-thb-border bg-white text-thb-text-secondary hover:border-slate-300'}`}>
            All {kpi.pending}
          </button>
          {TYPES.map(t => (
            <button key={t.key} onClick={() => setFilter({ type: t.key })}
              className={`px-3 py-1 rounded-full text-[11px] font-bold border transition-colors
                ${typeFilter === t.key ? 'text-white' : 'bg-white text-thb-text-secondary hover:border-slate-300'}`}
              style={typeFilter === t.key ? { background: t.color, borderColor: t.color } : undefined}>
              {t.tab} <span className="opacity-80">{typeCounts[t.key] || 0}</span>
            </button>
          ))}
        </div>

        {/* bulk line */}
        <div className="flex items-center gap-3 px-4 py-2 bg-slate-50 border-t border-slate-100 text-[12px] text-thb-text-muted">
          <button onClick={approveAllPending} disabled={loading || kpi.pending === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-[11.5px] font-bold hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed">
            <FiCheckCircle className="w-3.5 h-3.5" /> Approve all pending
          </button>
          <span>{visible.filter(r => r.status === 'pending').length} pending in view</span>
        </div>

        {/* rows (grid per prototype .rq) */}
        <div>
          {visible.map(r => {
            const tm = typeMeta(r.requestType);
            const sb = STATUS_BADGE[r.status] || STATUS_BADGE.pending;
            const name = r.employee ? `${r.employee.firstName || ''} ${r.employee.lastName || ''}`.trim() || r.employee.employeeId || 'Employee' : 'Employee';
            const isBusy = busy === r.id;
            return (
              <div key={r.id} className="grid gap-3.5 items-center px-4 py-3 border-t border-slate-100 hover:bg-indigo-50/30 transition-colors"
                style={{ gridTemplateColumns: 'minmax(38px,auto) minmax(0,1.4fr) minmax(0,1.6fr) 110px 150px' }}>
                <span className="w-9 h-9 rounded-[10px] grid place-items-center shrink-0" style={{ background: tm.bg, color: tm.color }} title={tm.label}>
                  {tm.icon}
                </span>
                <div className="min-w-0">
                  <b className="block text-[13px] text-thb-text-primary truncate">{name}</b>
                  <span className="block text-[11px] text-thb-text-muted truncate">
                    {tm.label} · {r.requestType === 'REGULARIZATION' ? `REG-${r.id.slice(-4)}` : r.requestType === 'WFH' ? `WFH-${r.id.slice(-4)}` : r.requestType === 'HOURLY_PERMISSION' ? `PER-${r.id.slice(-4)}` : r.requestType === 'GATE_PASS' ? `GP-${r.id.slice(-4)}` : `CO-${r.id.slice(-4)}`} · {relTime(r.createdAt)}
                  </span>
                </div>
                <div className="text-[12px] text-thb-text-secondary leading-relaxed min-w-0">
                  <div>{detailFor(r)}</div>
                  {r.reason && <em className="not-italic text-thb-text-muted block text-[11px] truncate" title={r.reason}>&ldquo;{r.reason}&rdquo;</em>}
                </div>
                <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-1 rounded-full w-fit ${sb.cls}`}>
                  <i className="w-1.5 h-1.5 rounded-full bg-current" /> {sb.label}
                </span>
                <div className="flex gap-1.5 justify-end">
                  {r.status === 'pending' ? (
                    <>
                      <button onClick={() => act(r.id, 'reject')} disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-red-600 text-[12px] font-bold hover:bg-red-50 disabled:opacity-50">
                        <FiX className="w-3.5 h-3.5" /> Reject
                      </button>
                      <button onClick={() => act(r.id, 'approve')} disabled={isBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-[12px] font-bold hover:bg-emerald-700 disabled:opacity-50">
                        {isBusy ? '…' : <FiCheck className="w-3.5 h-3.5" />} Approve
                      </button>
                    </>
                  ) : (
                    <span className="text-[11px] text-thb-text-muted italic pr-2">{r.status}</span>
                  )}
                </div>
              </div>
            );
          })}
          {!loading && visible.length === 0 && (
            <div className="text-center py-10 text-sm text-thb-text-muted">
              <FiCheckCircle className="inline w-5 h-5 mr-1.5 text-emerald-500" />
              Nothing here — no requests match the current filters.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
