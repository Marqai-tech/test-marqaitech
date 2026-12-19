'use client';

/**
 * MY CALENDAR — Attendance module (employee self-service view)
 *
 * Recreates the prototype's "My Calendar" employee screen:
 *   - gradient hero (Calendar breadcrumb + date + Regularize + Dashboard chips)
 *   - month grid: SUN..SAT columns, per-day cells with status + punch times +
 *     meeting count; week-offs/holidays shaded; today highlighted
 *   - month summary strip (Present / Late / WFH / On leave / Missed / Absent /
 *     Working days / Avg productive / Holidays·week-offs)
 *   - legend + holidays-this-month list + "Regularize" CTA
 *
 * LIVES at /attendance/my-calendar. Data: /api/attendance (own rows for the
 * visible month), /api/holidays, /api/attendance/my-summary.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  FiChevronLeft, FiChevronRight, FiRefreshCw, FiClock,
} from 'react-icons/fi';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { getToken } from '@/lib/token-storage';
import StrokeText from '@/components/StrokeText';


type AttRow = { id: string; date: string; checkIn?: string | null; checkOut?: string | null; status: string; workHours?: number | null };
type Holiday = { id?: string; name: string; date: string; type?: string };

const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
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

function fmtHM(t?: string | null): string {
  if (!t) return null;
  const d = new Date(t);
  if (isNaN(d.getTime())) return null;
  // Punch times are stored as the employee's business wall-clock
  // (Asia/Kolkata). Formatting with the browser's local timezone shifts
  // the stored time by the viewer's offset (a 09:58 IST punch showed as
  // 04:28 AM on a UTC machine). Render the Asia/Kolkata wall-clock via
  // Intl so every browser shows the time the employee actually punched.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true,
  }).formatToParts(d);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  return `${get('hour')}:${get('minute')} ${get('dayPeriod')}`;
}

/* per-status cell design — unique identity per status:
 * color + icon + left accent bar + pattern so each day type is readable at a
 * glance (color-blind safe: icon + pattern differ, not just hue). */
type CellStyle = { label: string; bg: string; text: string; border: string; icon: string; pattern?: string };
const STATUS_CELL: Record<string, CellStyle> = {
  present: {
    label: 'Present', bg: '#f0fdf4', text: '#15803d', border: '#bbf7d0', icon: '✓',
    pattern: 'repeating-linear-gradient(45deg,rgba(34,197,94,.07) 0 5px,transparent 5px 10px)',
  },
  late: {
    label: 'Late login', bg: '#fffbeb', text: '#b45309', border: '#fde68a', icon: '◔',
    pattern: 'repeating-linear-gradient(-45deg,rgba(245,158,11,.09) 0 4px,transparent 4px 8px)',
  },
  wfh: {
    label: 'WFH', bg: '#f0f9ff', text: '#0369a1', border: '#bae6fd', icon: '⌂',
    pattern: 'repeating-linear-gradient(90deg,rgba(14,165,233,.07) 0 6px,transparent 6px 12px)',
  },
  on_leave: {
    label: 'On leave', bg: '#f5f3ff', text: '#6d28d9', border: '#ddd6fe', icon: '✈',
    pattern: 'repeating-linear-gradient(135deg,rgba(139,92,246,.08) 0 5px,transparent 5px 10px)',
  },
  half_day: {
    label: 'Half day', bg: '#fff1f2', text: '#be123c', border: '#fecdd3', icon: '◐',
    pattern: 'linear-gradient(90deg,rgba(244,63,94,.10) 0 50%,transparent 50% 100%)',
  },
  absent: {
    label: 'Absent', bg: '#fef2f2', text: '#b91c1c', border: '#fecaca', icon: '✕',
    pattern: 'repeating-linear-gradient(0deg,rgba(239,68,68,.06) 0 3px,transparent 3px 9px)',
  },
  weekend: {
    label: 'Week off', bg: '#fff7f7', text: '#be123c', border: '#fecdd3', icon: 'week',
    pattern: 'repeating-linear-gradient(45deg,rgba(244,63,94,.05) 0 6px,transparent 6px 12px)',
  },
};

export default function MyCalendarPage() {
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [monthIdx, setMonthIdx] = useState(now.getMonth()); // 0-based
  const [rows, setRows] = useState<AttRow[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);

  const monthKey = `${year}-${String(monthIdx + 1).padStart(2, '0')}`;
  const today = isoDate(now);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
      const start = `${monthKey}-01`;
      const end = `${monthKey}-${String(daysInMonth).padStart(2, '0')}`;
      const [attRes, holRes] = await Promise.all([
        fetch(`/api/attendance?limit=100&startDate=${start}&endDate=${end}${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
        fetch(`/api/holidays?limit=100${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
      ]);
      const att = attRes.ok ? await attRes.json() : { attendance: [] };
      const hol = holRes.ok ? await holRes.json() : { data: [] };
      setRows((att.attendance || []).map((r: AttRow) => ({ ...r, date: isoDate(r.date) })));
      setHolidays((hol.data || []).map((h: Holiday) => ({ ...h, date: isoDate(h.date) })));
    } catch {
      toast.error('Could not load your calendar');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery, year, monthIdx, monthKey]);

  useEffect(() => { load() }, [load]);

  const prevMonth = () => {
    if (monthIdx === 0) { setYear(y => y - 1); setMonthIdx(11); } else setMonthIdx(m => m - 1);
  };
  const nextMonth = () => {
    if (monthIdx === 11) { setYear(y => y + 1); setMonthIdx(0); } else setMonthIdx(m => m + 1);
  };
  const goToday = () => { setYear(now.getFullYear()); setMonthIdx(now.getMonth()); };

  /* build month grid (SUN-first per prototype) */
  const grid = useMemo(() => {
    const first = new Date(year, monthIdx, 1);
    const startDow = first.getDay(); // 0=Sun
    const daysInMonth = new Date(year, monthIdx + 1, 0).getDate();
    const cells: (null | { date: string; day: number; dow: number })[] = [];
    for (let i = 0; i < startDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${monthKey}-${String(d).padStart(2, '0')}`;
      cells.push({ date, day: d, dow: new Date(year, monthIdx, d).getDay() });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [year, monthIdx, monthKey]);

  const rowByDate = useMemo(() => {
    const m = new Map<string, AttRow>();
    rows.forEach(r => { if (!m.has(r.date)) m.set(r.date, r); });
    return m;
  }, [rows]);

  const holByDate = useMemo(() => {
    const m = new Map<string, Holiday>();
    holidays.filter(h => h.date.startsWith(monthKey)).forEach(h => m.set(h.date, h));
    return m;
  }, [holidays, monthKey]);

  /* month summary numbers */
  const summary = useMemo(() => {
    const byS: Record<string, number> = {};
    rows.forEach(r => { byS[r.status] = (byS[r.status] || 0) + 1; });
    const working = rows.filter(r => !['weekend', 'holiday'].includes(r.status)).length;
    const prodTotal = rows.reduce((s, r) => s + (r.workHours || 0), 0);
    const avgMin = working ? (prodTotal / working) * 60 : 0;
    return {
      present: byS.present || 0,
      late: byS.late || 0,
      wfh: byS.wfh || 0,
      onLeave: byS.on_leave || 0,
      missed: rows.filter(r => !r.checkIn && !['weekend', 'holiday', 'on_leave'].includes(r.status)).length,
      absent: byS.absent || 0,
      working,
      avg: avgMin,
      holidays: holByDate.size,
      weekOffs: rows.filter(r => r.status === 'weekend').length,
    };
  }, [rows, holByDate]);

  const holThisMonth = useMemo(
    () => holidays.filter(h => h.date.startsWith(monthKey)).sort((a, b) => a.date.localeCompare(b.date)),
    [holidays, monthKey]
  );

  const hm = (min: number) => `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;

  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white flex items-center gap-4 flex-wrap"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex-1 min-w-[220px] relative z-10">
          <h2 className="stroke-heading-wrap"><StrokeText text={`My Calendar`} strokeColor="#A78BFA" strokeWidth={1.4} drawDuration={1.6} fillDelay={0.2} stagger={0.05} trigger="mount" fillMode="wipe" wipeFrom="left" fontSize={20} fontWeight={800} letterSpacing={-0.5} hoverRedraw className="!w-auto" /></h2>
          <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
            <span>Attendance</span>
            <FiChevronRight className="w-3 h-3" />
            <span>Calendar</span>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap justify-end relative z-10">
          <Link href="/attendance/my-requests"
            className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
            <FiRefreshCw className="w-3.5 h-3.5" /> My requests
          </Link>
          <Link href="/attendance/regularize"
            className="inline-flex items-center gap-1.5 bg-white text-[#4338ca] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold hover:bg-indigo-50 transition-colors">
            <FiClock className="w-3.5 h-3.5" /> Regularize
          </Link>
          <span className="inline-flex items-center bg-white text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">
            {today.slice(8)} {MONTHS[+today.slice(5, 7) - 1]} {today.slice(0, 4)}
          </span>
        </div>
      </div>

      {/* ═══ MONTH HEADER ═══ */}
      <div className="thb-card px-4 py-3 flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button onClick={prevMonth} className="w-8 h-8 grid place-items-center rounded-lg border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200"><FiChevronLeft className="w-4 h-4" /></button>
          <button onClick={nextMonth} className="w-8 h-8 grid place-items-center rounded-lg border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200"><FiChevronRight className="w-4 h-4" /></button>
        </div>
        <div>
          <h3 className="text-sm font-bold text-thb-text-primary m-0">{MONTHS_FULL[monthIdx]} {year}</h3>
          <p className="text-[11px] text-thb-text-muted m-0">General Shift · Sat &amp; Sun week off</p>
        </div>
        <button onClick={goToday}
          className="ml-2 px-3 py-1.5 rounded-lg bg-indigo-500 text-white text-[12px] font-bold hover:bg-indigo-600 transition-colors">Today</button>
        <div className="flex-1" />
        {loading && <span className="text-xs text-thb-text-muted">Loading…</span>}
      </div>

      {/* ═══ MONTH GRID ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="grid grid-cols-7 border-b border-thb-border">
          {MDAYS.map((d, i) => (
            <div key={d} className={`px-2 py-2 text-center text-[10px] font-extrabold uppercase tracking-wider ${i === 0 || i === 6 ? 'text-rose-500' : 'text-thb-text-muted'}`}>{d}</div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {grid.map((cell, i) => {
            if (!cell) return <div key={`e${i}`} className="min-h-[74px] border-t border-l border-slate-100 bg-slate-50/50 [&:nth-child(7n)]:border-r" />;
            const { date, day, dow } = cell;
            const row = rowByDate.get(date);
            const hol = holByDate.get(date);
            const weekend = dow === 0 || dow === 6;
            const isToday = date === today;
            const st = row?.status;
            const sc = st ? STATUS_CELL[st] : null;
            const cin = fmtHM(row?.checkIn);
            const cout = fmtHM(row?.checkOut);
            /* creative cell: status pattern wash + left accent bar in the
             * status color + icon chip so every day type is unique at a glance */
            const cellStyle: CSSProperties = {
              ...(sc?.pattern ? { backgroundImage: sc.pattern } : {}),
              ...(sc ? { boxShadow: `inset 3px 0 0 0 ${sc.text}` } : {}),
            };
            return (
              <div key={date} style={cellStyle}
                className={`min-h-[74px] border-t border-l border-slate-100 p-1.5 flex flex-col gap-1 relative [&:nth-child(7n)]:border-r
                  ${weekend && !hol && !sc ? 'bg-rose-50/40' : ''} ${hol ? 'bg-pink-50/50' : ''} ${isToday ? 'shadow-[inset_0_0_0_2px_#4f46e5]' : ''}`}>
                <div className="flex items-center justify-between">
                  <b className={`text-[12px] ${weekend && !hol && !sc ? 'text-rose-400' : 'text-thb-text-primary'}`}>{day}</b>
                  {isToday && <span className="text-[8px] font-extrabold uppercase bg-indigo-500 text-white px-1 py-0.5 rounded">Today</span>}
                </div>
                {hol ? (
                  <span className="text-[9.5px] font-bold text-pink-600 truncate flex items-center gap-1" title={hol.name}>
                    <span aria-hidden>🎄</span><span className="truncate">{hol.name}</span>
                  </span>
                ) : weekend && !sc ? (
                  <span className="text-[9.5px] font-extrabold uppercase tracking-wide text-rose-400/80">WEEK OFF</span>
                ) : sc ? (
                  <>
                    <span className="inline-flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-wide" style={{ color: sc.text }}>
                      <i aria-hidden className="grid place-items-center w-3 h-3 rounded-[4px] text-[8px] font-black"
                        style={{ background: sc.bg, color: sc.text, border: `1px solid ${sc.border}` }}>{sc.icon}</i>
                      {sc.label}
                    </span>
                    {(cin || cout) && (
                      <span className="font-mono text-[8.5px] text-thb-text-muted leading-tight">{cin || '—'} → {cout || '…'}</span>
                    )}
                  </>
                ) : row ? (
                  <span className="text-[9px] font-extrabold uppercase tracking-wide text-thb-text-muted">—</span>
                ) : (
                  <span className="text-[9.5px] text-thb-text-muted">—</span>
                )}
              </div>
            );
          })}
        </div>
        {/* legend */}
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-4 py-3 border-t border-thb-border text-[10.5px] text-thb-text-secondary">
          {Object.entries(STATUS_CELL).filter(([k]) => k !== 'weekend').map(([k, s]) => (
            <span key={s.label} className="inline-flex items-center gap-1.5">
              <i className="w-2.5 h-2.5 rounded-[4px] grid place-items-center text-[8px] font-black"
                style={{ background: s.bg, color: s.text, border: `1px solid ${s.border}` }}>{s.icon}</i>
              {s.label}
            </span>
          ))}
          <span className="inline-flex items-center gap-1.5"><i aria-hidden className="w-2.5 h-2.5 rounded-[4px] bg-pink-50 border border-pink-100 grid place-items-center text-[8px]">🎄</i> Holiday</span>
          <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-[4px] bg-rose-50/60 border border-rose-100" /> Week off</span>
        </div>
      </div>

      {/* ═══ SUMMARY STRIP ═══ */}
      <div className="thb-card px-4 py-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          { l: 'Present', v: summary.present },
          { l: 'Late login', v: summary.late },
          { l: 'WFH', v: summary.wfh },
          { l: 'On leave', v: summary.onLeave },
          { l: 'Missed punch', v: summary.missed },
          { l: 'Absent', v: summary.absent },
          { l: 'Working days', v: summary.working },
          { l: 'Avg. productive / day', v: hm(summary.avg) },
          { l: 'Holidays · week offs', v: `${summary.holidays} · ${summary.weekOffs}` },
        ].map(s => (
          <div key={s.l} className="bg-slate-50 border border-slate-100 rounded-[10px] px-3 py-2">
            <span className="text-[10.5px] text-thb-text-muted font-semibold">{s.l}</span>
            <b className="block text-[16px] font-extrabold text-thb-text-primary mt-0.5">{s.v}</b>
          </div>
        ))}
      </div>

      {/* ═══ HOLIDAYS THIS MONTH ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Holidays this month</h3>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Falling inside {MONTHS_FULL[monthIdx]} {year}</p>
          </div>
          <Link href="/attendance/my-dashboard" className="text-xs font-semibold text-emerald-700 hover:underline">Full holiday list →</Link>
        </div>
        <div>
          {holThisMonth.length ? holThisMonth.map(h => (
            <div key={h.id || h.name + h.date} className="flex items-center gap-3 px-5 py-3 border-t border-slate-100 first:border-0">
              <div className="w-[42px] h-[46px] rounded-[10px] bg-pink-50 border border-pink-100 text-pink-600 flex flex-col items-center justify-center shrink-0">
                <b className="text-base leading-none font-extrabold">{+h.date.slice(8)}</b>
                <span className="text-[9.5px] font-extrabold uppercase tracking-wider">{MONTHS[+h.date.slice(5, 7) - 1]}</span>
              </div>
              <div className="flex-1 min-w-0">
                <b className="block text-[13px] text-thb-text-primary truncate">{h.name}</b>
                <span className="text-[11px] text-thb-text-muted">{MDAYS[new Date(h.date).getDay()]} · {h.type || 'holiday'}</span>
              </div>
            </div>
          )) : (
            <div className="text-center py-8 text-sm text-thb-text-muted">No holidays in {MONTHS_FULL[monthIdx]}.</div>
          )}
        </div>
      </div>
    </div>
  );
}
