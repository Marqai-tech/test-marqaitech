'use client';

/**
 * ATTENDANCE DASHBOARD — Attendance module (tenant admin view)
 *
 * Recreates the uploaded prototype (Attendance Dashboard · admin role):
 *   - gradient hero with breadcrumbs + date + two action chips
 *   - view pills (Admin View | Admin Calendar | Attendance Records | My Attendance)
 *   - punch console (ring clock, shift stats, punch buttons)
 *   - team attendance today (donut + status rows)
 *   - pending approvals / upcoming holidays / quick actions cards
 *
 * LIVES at /attendance/dashboard — sidebar nav item points here. Data comes
 * from the existing APIs: /api/attendance (today's rows), /api/attendance/
 * requests (pending), /api/holidays (upcoming). The old /attendance page is
 * untouched (it stays as the self-service view reached via "My Attendance").
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiGrid, FiCalendar, FiClock, FiHome, FiShield, FiGift, FiRefreshCw,
  FiChevronRight, FiCheck, FiUser, FiInbox, FiWatch, FiLogIn,
} from 'react-icons/fi';
import Link from 'next/link';
import toast from 'react-hot-toast';
import Counter from '@/components/ui/counter';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { getToken } from '@/lib/token-storage';

/* ── helpers ─────────────────────────────────────────────────────────── */

type AttendanceRow = {
  id: string;
  employeeId: string;
  date: string;
  checkIn?: string | null;
  checkOut?: string | null;
  status: string;
  workHours?: number | null;
  employee?: { id: string; firstName: string; lastName: string; employeeId: string; avatar?: string | null } | null;
};

type ReqRow = {
  id: string;
  requestType: string;
  status: string;
  createdAt: string;
  employee?: { id?: string; firstName?: string; lastName?: string; employeeId?: string } | null;
};

type Holiday = { id?: string; name: string; date: string; type?: string };

function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function isoDate(d: string | Date): string {
  if (!d) return '';
  if (typeof d === 'string') return d.length >= 10 ? d.slice(0, 10) : d;
  return new Date(d).toISOString().slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fmtTimeHM(t?: string | null): string {
  if (!t) return '--:--';
  const d = new Date(t);
  if (isNaN(d.getTime())) return '--:--';
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m} ${ap}`;
}

const REQUEST_TYPE_META: Record<string, { label: string; icon: React.ReactNode; bg: string; color: string }> = {
  REGULARIZATION: { label: 'Regularization', icon: <FiRefreshCw className="w-4 h-4" />, bg: '#eef2ff', color: '#4f46e5' },
  WFH: { label: 'WFH', icon: <FiHome className="w-4 h-4" />, bg: '#e0f2fe', color: '#0284c7' },
  HOURLY_PERMISSION: { label: 'Hourly permission', icon: <FiClock className="w-4 h-4" />, bg: '#fef3c7', color: '#d97706' },
  GATE_PASS: { label: 'Gate pass', icon: <FiShield className="w-4 h-4" />, bg: '#fce7f3', color: '#db2777' },
  HOLIDAY_WORK: { label: 'Comp-off claim', icon: <FiGift className="w-4 h-4" />, bg: '#ccfbf1', color: '#0d9488' },
};

const TYPE_BADGE: Record<string, { lbl: string; cls: string }> = {
  festival: { lbl: 'Festival', cls: 'bg-pink-50 text-pink-600 border-pink-100' },
  optional: { lbl: 'Optional', cls: 'bg-amber-50 text-amber-700 border-amber-100' },
  public: { lbl: 'National', cls: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
  state: { lbl: 'State', cls: 'bg-sky-50 text-sky-700 border-sky-100' },
  company: { lbl: 'Company', cls: 'bg-slate-50 text-slate-600 border-slate-200' },
};

/* ── page ─────────────────────────────────────────────────────────────── */

export default function AttendanceDashboardPage() {
  const user = useAuthStore(s => s.user);
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);

  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [requests, setRequests] = useState<ReqRow[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());

  // live clock (per prototype)
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const today = isoDate(now);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const [attRes, reqRes, holRes] = await Promise.all([
        fetch(`/api/attendance?limit=200&startDate=${today}&endDate=${today}${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
        fetch(`/api/attendance/requests?scope=all&status=pending${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
        fetch(`/api/holidays?limit=50${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
      ]);
      const att = attRes.ok ? await attRes.json() : { attendance: [] };
      const req = reqRes.ok ? await reqRes.json() : { requests: [] };
      const hol = holRes.ok ? await holRes.json() : { data: [] };
      setRows((att.attendance || []).filter((r: AttendanceRow) => isoDate(r.date) === today));
      setRequests(req.requests || []);
      setHolidays((hol.data || []).filter((h: Holiday) => isoDate(h.date) >= today).slice(0, 3));
    } catch {
      toast.error('Could not load attendance data');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery, today]);

  useEffect(() => { load() }, [load]);

  /* ── derived: team today ── */
  const team = useMemo(() => {
    const byStatus: Record<string, number> = {};
    rows.forEach(r => { byStatus[r.status] = (byStatus[r.status] || 0) + 1; });
    const present = (byStatus.present || 0);
    const late = (byStatus.late || 0);
    const total = rows.length;
    const pct = total ? Math.round(((present + late) / total) * 100) : 0;
    return {
      total,
      present,
      late,
      absent: byStatus.absent || 0,
      onLeave: byStatus.on_leave || 0,
      halfDay: byStatus.half_day || 0,
      wfh: byStatus.wfh || 0,
      pct,
    };
  }, [rows]);

  const pendingByType = useMemo(() => {
    const counts: Record<string, number> = {};
    requests.forEach(r => { counts[r.requestType] = (counts[r.requestType] || 0) + 1; });
    return counts;
  }, [requests]);

  /* donut for team attendance */
  const DONUT = [
    { label: 'Present', n: team.present, color: '#16a34a' },
    { label: 'Late login', n: team.late, color: '#f59e0b' },
    { label: 'Absent', n: team.absent, color: '#dc2626' },
    { label: 'On leave', n: team.onLeave, color: '#8b5cf6' },
    { label: 'Half day', n: team.halfDay, color: '#f43f5e' },
    { label: 'WFH', n: team.wfh, color: '#0284c7' },
  ];
  const donutTotal = DONUT.reduce((s, d) => s + d.n, 0) || 1;
  const R = 44, CIRC = 2 * Math.PI * R;
  let dashOffset = 0;

  const firstName = user?.email?.split('@')[0] || 'Tenant';

  /* ── render ── */
  return (
    <div className="space-y-4">
      {/* ═══ HERO (gradient banner, per prototype) ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex items-center gap-4 flex-wrap relative z-10">
          <div className="flex-1 min-w-[220px]">
            <h2 className="text-xl font-extrabold tracking-tight m-0">Attendance Dashboard</h2>
            <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
              <Link href="/attendance/dashboard" className="text-white hover:underline">Attendance</Link>
              <FiChevronRight className="w-3 h-3" />
              <span>Dashboard</span>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap justify-end">
            <Link href="/attendance/records"
              className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
              <FiCalendar className="w-3.5 h-3.5" /> Attendance records
            </Link>
            <Link href="/attendance/approvals"
              className="inline-flex items-center gap-1.5 bg-white text-[#4338ca] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold hover:bg-indigo-50 transition-colors">
              <FiInbox className="w-3.5 h-3.5" /> Approvals {requests.length ? `(${requests.length})` : ''}
            </Link>
            <span className="inline-flex items-center bg-white text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold border border-white">
              {`${today.slice(8, 10)} ${MONTHS[+today.slice(5, 7) - 1]} ${today.slice(0, 4)}`}
            </span>
          </div>
        </div>
      </div>

      {/* ═══ VIEW PILLS (per prototype vtabs) ═══ */}
      <div className="inline-flex gap-1 bg-white border border-thb-border rounded-xl p-1 shadow-sm">
        <span className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold bg-indigo-50 text-indigo-600 shadow-[inset_0_0_0_1px_#c7d2fe]">Admin View</span>
        <Link href="/attendance/my-dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          <FiCalendar className="w-3.5 h-3.5" /> Admin Calendar View
        </Link>
        <Link href="/attendance/records" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          <FiGrid className="w-3.5 h-3.5" /> Attendance Records
        </Link>
        <Link href="/attendance/my-dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          <FiUser className="w-3.5 h-3.5" /> My Attendance
        </Link>
      </div>

      {/* ═══ DASH-TOP: punch console + team today ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-4">
        {/* punch console */}
        <div className="thb-card relative overflow-hidden p-5">
          <div className="absolute left-0 top-0 right-0 h-[3px]" style={{ background: 'linear-gradient(90deg,#16a34a,#4f46e5,#7c3aed)' }} />
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-[10.5px] font-bold uppercase tracking-widest text-thb-text-muted">
                <FiWatch className="w-3.5 h-3.5" /> Shift starts <b className="text-thb-text-primary">09:30 AM</b>
              </div>
              <h3 className="text-[15px] font-bold text-thb-text-primary mt-2 mb-0">Good morning, {firstName}</h3>
              <p className="text-xs text-thb-text-muted mt-1 mb-0">General Shift · 09:30 AM – 06:30 PM · 15 min grace</p>
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 mt-3">
                <i className="w-1.5 h-1.5 rounded-full bg-current" /> Not punched in
              </span>
            </div>
            <div className="text-right">
              {/* Live clock — react-bits Counter UI (rolling digits, HH:MM:SS) */}
              <div className="flex items-baseline justify-end gap-0.5 font-mono">
                <Counter
                  value={now.getHours()}
                  minDigits={2}
                  fontSize={26}
                  fontWeight={600}
                  direction="auto"
                  duration={0.7}
                  bounce={0.2}
                  stagger={0.04}
                  fade={0.3}
                  gap={0}
                  decimals={0}
                  motionBlur
                  intro={false}
                  tabular
                />
                <span className="text-[26px] font-semibold leading-none opacity-60 select-none" aria-hidden>:</span>
                <Counter
                  value={now.getMinutes()}
                  minDigits={2}
                  fontSize={26}
                  fontWeight={600}
                  direction="auto"
                  duration={0.7}
                  bounce={0.2}
                  stagger={0.04}
                  fade={0.3}
                  gap={0}
                  decimals={0}
                  motionBlur
                  intro={false}
                  tabular
                />
                <span className="text-[26px] font-semibold leading-none opacity-60 select-none" aria-hidden>:</span>
                <Counter
                  value={now.getSeconds()}
                  minDigits={2}
                  fontSize={26}
                  fontWeight={600}
                  direction="auto"
                  duration={0.7}
                  bounce={0.2}
                  stagger={0.04}
                  fade={0.3}
                  gap={0}
                  decimals={0}
                  motionBlur
                  intro={false}
                  tabular
                />
              </div>
              <span className="text-[11px] text-thb-text-muted">{MDAYS[now.getDay()]}, {today.slice(8)} {MONTHS[+today.slice(5, 7) - 1]}</span>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 my-4">
            {[
              { l: 'Login time', v: '--:--' },
              { l: 'Break taken', v: '0h 00m' },
              { l: 'Remaining', v: '8h 00m' },
              { l: 'Expected out', v: '06:30 PM' },
            ].map(s => (
              <div key={s.l} className="bg-slate-50 border border-slate-100 rounded-[10px] px-2.5 py-2">
                <span className="text-[10.5px] text-thb-text-muted font-semibold">{s.l}</span>
                <b className="block font-mono text-[15px] font-extrabold tracking-tight mt-0.5">{s.v}</b>
              </div>
            ))}
          </div>
          <Link href="/attendance/selfie-punch"
            className="inline-flex items-center gap-2 text-white rounded-[11px] px-[18px] py-3 text-[13.5px] font-bold shadow-md hover:brightness-105 transition-all"
            style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 4px 12px rgba(22,163,74,.35)' }}>
            <FiLogIn className="w-4 h-4" /> Punch in
          </Link>
        </div>

        {/* team attendance today */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Team attendance today</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">{team.total} employee{team.total === 1 ? '' : 's'} with records · {MDAYS[now.getDay()]}, {today.slice(8)} {MONTHS[+today.slice(5, 7) - 1]}</p>
            </div>
            <span className="text-2xl font-extrabold text-thb-text-primary">{team.pct}%</span>
          </div>
          <div className="flex items-center gap-5 my-4">
            <svg width="110" height="110" viewBox="0 0 110 110" className="shrink-0">
              {DONUT.map(d => {
                const frac = d.n / donutTotal;
                const dash = `${frac * CIRC} ${CIRC}`;
                const el = (
                  <circle key={d.label} cx="55" cy="55" r={R} fill="none" stroke={d.color} strokeWidth="12"
                    strokeDasharray={dash} strokeDashoffset={-dashOffset} transform="rotate(-90 55 55)" />
                );
                dashOffset += frac * CIRC;
                return el;
              })}
            </svg>
            <div className="flex-1 min-w-0 space-y-1">
              {DONUT.map(d => (
                <div key={d.label} className="flex items-center gap-2 text-[12.5px]">
                  <i className="w-2 h-2 rounded-full shrink-0" style={{ background: d.color }} />
                  <span className="flex-1 text-thb-text-secondary">{d.label}</span>
                  <b className="text-thb-text-primary">{d.n}</b>
                </div>
              ))}
            </div>
          </div>
          {loading && <p className="text-xs text-thb-text-muted m-0">Loading today&apos;s records…</p>}
        </div>
      </div>

      {/* ═══ BOTTOM GRID: pending approvals | upcoming holidays | quick actions ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* pending approvals */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Pending approvals</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Employee requests · only Tenant Admin can approve</p>
            </div>
            <Link href="/attendance/approvals" className="text-xs font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1">
              Open inbox <FiChevronRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="mt-3 space-y-2">
            {requests.slice(0, 5).map(r => {
              const meta = REQUEST_TYPE_META[r.requestType] || REQUEST_TYPE_META.REGULARIZATION;
              const name = r.employee ? `${r.employee.firstName || ''} ${r.employee.lastName || ''}`.trim() || r.employee.employeeId : 'Employee';
              return (
                <div key={r.id} className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-[10px] grid place-items-center shrink-0" style={{ background: meta.bg, color: meta.color }}>{meta.icon}</span>
                  <div className="min-w-0 flex-1">
                    <b className="block text-[13px] text-thb-text-primary truncate">{name}</b>
                    <span className="block text-[11px] text-thb-text-muted">{meta.label}</span>
                  </div>
                </div>
              );
            })}
            {requests.length === 0 && (
              <p className="text-xs text-thb-text-muted m-0 py-4 text-center">
                <FiCheck className="inline w-3.5 h-3.5 mr-1 text-emerald-500" />
                No pending requests — everything is processed.
              </p>
            )}
          </div>
        </div>

        {/* upcoming holidays */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Upcoming holidays</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Shown on every calendar</p>
            </div>
            <Link href="/attendance/holidays" className="text-xs font-semibold text-emerald-700 hover:underline">Holiday master</Link>
          </div>
          <div className="mt-1">
            {holidays.map(h => {
              const d = isoDate(h.date);
              const days = Math.round((new Date(d).getTime() - new Date(today).getTime()) / 86400000);
              const tb = TYPE_BADGE[h.type || ''] || TYPE_BADGE.public;
              return (
                <div key={h.id || h.name + d} className="flex items-center gap-3 py-2.5 border-b border-slate-100 last:border-0">
                  <div className="w-[42px] h-[46px] rounded-[10px] bg-pink-50 border border-pink-100 text-pink-600 flex flex-col items-center justify-center shrink-0">
                    <b className="text-base leading-none font-extrabold">{d.slice(8)}</b>
                    <span className="text-[9.5px] font-extrabold uppercase tracking-wider">{MONTHS[+d.slice(5, 7) - 1]}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <b className="block text-[12.5px] text-thb-text-primary truncate">{h.name}</b>
                    <span className="text-[11px] text-thb-text-muted">{MDAYS[new Date(d).getDay()]}{days >= 0 ? ` · in ${days} day${days === 1 ? '' : 's'}` : ''}</span>
                  </div>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-[10px] border ${tb.cls}`}>{tb.lbl}</span>
                </div>
              );
            })}
            {holidays.length === 0 && <p className="text-xs text-thb-text-muted m-0 py-4 text-center">No upcoming holidays configured.</p>}
          </div>
        </div>

        {/* quick actions */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Quick actions</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Review employee requests by type</p>
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            {Object.entries(REQUEST_TYPE_META).map(([type, meta]) => {
              const n = pendingByType[type] || 0;
              return (
                <Link key={type} href={`/attendance/approvals?type=${type}`}
                  className="flex items-center gap-2.5 border border-thb-border bg-white rounded-[11px] px-2.5 py-2 hover:translate-x-0.5 hover:border-indigo-200 hover:bg-indigo-50/50 transition-all">
                  <span className="w-[30px] h-[30px] rounded-[9px] grid place-items-center shrink-0" style={{ background: meta.bg, color: meta.color }}>{meta.icon}</span>
                  <span className="flex-1 min-w-0">
                    <b className="block text-[12.5px] text-thb-text-primary">{meta.label}</b>
                    <span className="block text-[10.5px] text-thb-text-muted">
                      {type === 'REGULARIZATION' ? 'Missed / wrong punches' : type === 'WFH' ? 'Remote day requests' : type === 'HOURLY_PERMISSION' ? 'Short absences' : type === 'GATE_PASS' ? 'Exit & material passes' : 'Claims & comp-off leave'}
                    </span>
                  </span>
                  {n > 0 && <span className="text-[10px] font-extrabold bg-red-500 text-white rounded-[10px] px-1.5 py-0.5">{n}</span>}
                </Link>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
