'use client';

/**
 * ATTENDANCE RECORDS — Attendance module (tenant admin view)
 *
 * Recreates the prototype's "Attendance Records" admin screen:
 *   - gradient hero (Records breadcrumb + date + Export chip)
 *   - 4 KPI cards (Employees / Late punches / Punctuality stars / Missed punches)
 *   - filter bar (department select + late-only toggle)
 *   - 7-day strip (present counts, week-offs, today live)
 *   - records table (EMPLOYEE | STATUS | CHECK IN | CHECK OUT | BREAK | LATE BY |
 *     PROD. HOURS | PUNCTUALITY) with red-highlighted late rows
 *
 * LIVES at /attendance/records. Data: /api/attendance (day rows + shiftWindows).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FiGrid, FiDownload, FiAlertTriangle, FiStar, FiClock, FiUsers,
  FiChevronRight, FiFilter, FiRefreshCw,
} from 'react-icons/fi';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { getToken } from '@/lib/token-storage';
import StrokeText from '@/components/StrokeText';


type AttendanceRow = {
  id: string;
  employeeId: string;
  date: string;
  checkIn?: string | null;
  checkOut?: string | null;
  status: string;
  workHours?: number | null;
  breakMinutes?: number | null;
  employee?: { id: string; firstName: string; lastName: string; employeeId: string } | null;
};

type DayStats = { date: string; present: number; label: string; weekend: boolean; today: boolean };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

function isoDate(d: string | Date): string {
  if (!d) return '';
  if (typeof d === 'string') return d.length >= 10 ? d.slice(0, 10) : d;
  return new Date(d).toISOString().slice(0, 10);
}

function fmtTime(t?: string | null): string {
  if (!t) return '—';
  const d = new Date(t);
  if (isNaN(d.getTime())) return '—';
  // Stored punch times are the employee's business wall-clock
  // (Asia/Kolkata) — format in that zone so the viewer's browser
  // timezone can't shift what the employee actually punched.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true,
  }).formatToParts(d);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  return `${get('hour')}:${get('minute')} ${get('dayPeriod')}`;
}

function hm(minutes?: number | null): string {
  if (minutes == null) return '—';
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

function initials(first?: string, last?: string): string {
  return `${(first || '?')[0]}${(last || '')[0]}`.toUpperCase();
}

const STATUS_META: Record<string, { label: string; cls: string; dot: string }> = {
  present: { label: 'In office', cls: 'bg-emerald-50 text-emerald-700 border border-emerald-100', dot: '#16a34a' },
  late: { label: 'In office · late', cls: 'bg-amber-50 text-amber-700 border border-amber-100', dot: '#f59e0b' },
  absent: { label: 'Absent', cls: 'bg-red-50 text-red-600 border border-red-100', dot: '#dc2626' },
  on_leave: { label: 'On leave', cls: 'bg-violet-50 text-violet-600 border border-violet-100', dot: '#8b5cf6' },
  half_day: { label: 'Half day', cls: 'bg-rose-50 text-rose-600 border border-rose-100', dot: '#f43f5e' },
  wfh: { label: 'WFH', cls: 'bg-sky-50 text-sky-700 border border-sky-100', dot: '#0284c7' },
  weekend: { label: 'Week off', cls: 'bg-slate-50 text-slate-500 border border-slate-200', dot: '#94a3b8' },
  holiday: { label: 'Holiday', cls: 'bg-pink-50 text-pink-600 border border-pink-100', dot: '#db2777' },
};

export default function AttendanceRecordsPage() {
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);
  const [day, setDay] = useState(() => isoDate(new Date()));
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [weekStats, setWeekStats] = useState<DayStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [deptFilter, setDeptFilter] = useState('all');
  const [lateOnly, setLateOnly] = useState(false);

  // load one day's rows + the previous 7-day strip
  const load = useCallback(async (forDay: string) => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const from = new Date(forDay);
      const from7 = new Date(from.getTime() - 6 * 86400000).toISOString().slice(0, 10);
      const res = await fetch(`/api/attendance?limit=200&startDate=${from7}&endDate=${forDay}${sq ? `&${sq}` : ''}`, { headers: authHeaders() });
      const data = res.ok ? await res.json() : { attendance: [] };
      const all: AttendanceRow[] = (data.attendance || []).map((r: AttendanceRow) => ({ ...r, date: isoDate(r.date) }));

      // current day rows
      const todayRows = all.filter(r => r.date === forDay);
      setRows(todayRows);

      // 7-day strip (from7..forDay)
      const strip: DayStats[] = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(new Date(forDay).getTime() - i * 86400000).toISOString().slice(0, 10);
        const dayRows = all.filter(r => r.date === d);
        const weekend = [0, 6].includes(new Date(d).getDay());
        strip.push({
          date: d,
          present: dayRows.filter(r => ['present', 'late', 'wfh', 'half_day'].includes(r.status)).length,
          label: weekend ? 'Week off' : `${todayRows.length || dayRows.length} present`,
          weekend,
          today: d === forDay,
        });
      }
      setWeekStats(strip);
    } catch {
      toast.error('Could not load records');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery]);

  useEffect(() => { load(day) }, [day, load]);

  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const sq = scopeQuery();
        const res = await fetch(`/api/employees?limit=100${sq ? `&${sq}` : ''}`, { headers: authHeaders() });
        const data = res.ok ? await res.json() : { employees: [] };
        const seen = new Map<string, string>();
        (data.employees || []).forEach((e: { department?: { id: string; name: string } | null; status?: string }) => {
          if (e.status && e.status !== 'active') return;
          if (e.department?.id) seen.set(e.department.id, e.department.name);
        });
        setDepts([...seen.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)));
      } catch { /* non-fatal */ }
    })();
  }, [scopeQuery]);

  /* ── KPIs ── */
  const kpi = useMemo(() => {
    const late = rows.filter(r => r.status === 'late').length;
    const missed = rows.filter(r => !r.checkIn && ['absent', 'on_leave'].includes(r.status) === false && r.status !== 'weekend').length;
    const punctual = rows.filter(r => r.status === 'present').length;
    return { employees: rows.length, late, missed, punctual };
  }, [rows]);

  const filtered = useMemo(() => {
    let out = rows;
    if (lateOnly) out = out.filter(r => r.status === 'late');
    return out;
  }, [rows, lateOnly, deptFilter]);

  const fmtDay = (d: string) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;

  const exportCsv = () => {
    const hd = 'employee,code,status,check_in,check_out,late_by,work_hours';
    const lines = filtered.map(r => [
      `"${(r.employee?.firstName || '')} ${(r.employee?.lastName || '')}".trim()`,
      r.employee?.employeeId || '',
      (STATUS_META[r.status] || STATUS_META.present).label,
      fmtTime(r.checkIn),
      fmtTime(r.checkOut),
      r.status === 'late' ? 'late' : '—',
      r.workHours != null ? r.workHours : '—',
    ].join(','));
    const blob = new Blob([[hd, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `attendance_${day}.csv`; a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${filtered.length} rows`);
  };

  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white flex items-center gap-4 flex-wrap"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex-1 min-w-[220px] relative z-10">
          <h2 className="stroke-heading-wrap"><StrokeText text={`Attendance Records`} strokeColor="#A78BFA" strokeWidth={1.4} drawDuration={1.6} fillDelay={0.2} stagger={0.05} trigger="mount" fillMode="wipe" wipeFrom="left" fontSize={20} fontWeight={800} letterSpacing={-0.5} hoverRedraw className="!w-auto" /></h2>
          <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
            <Link href="/attendance/dashboard" className="text-white hover:underline">Attendance</Link>
            <FiChevronRight className="w-3 h-3" />
            <span>Records</span>
          </div>
        </div>
        <div className="flex gap-2 flex-wrap justify-end relative z-10">
          <button onClick={exportCsv} className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
            <FiDownload className="w-3.5 h-3.5" /> Export
          </button>
          <span className="inline-flex items-center bg-white text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">{fmtDay(day)}</span>
        </div>
      </div>

      {/* ═══ VIEW PILLS ═══ */}
      <div className="inline-flex gap-1 bg-white border border-thb-border rounded-xl p-1 shadow-sm">
        <Link href="/attendance/dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          <FiGrid className="w-3.5 h-3.5" /> Admin View
        </Link>
        <Link href="/attendance/my-dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          Admin Calendar View
        </Link>
        <span className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold bg-indigo-50 text-indigo-600 shadow-[inset_0_0_0_1px_#c7d2fe]">Attendance Records</span>
        <Link href="/attendance/my-dashboard" className="px-3.5 py-2 rounded-[9px] text-[13px] font-semibold text-thb-text-muted hover:text-thb-text-primary inline-flex items-center gap-1.5">
          My Attendance
        </Link>
      </div>

      {/* ═══ KPI CARDS (left accent bar per prototype) ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          { label: 'Employees', value: kpi.employees, sub: `${DOWS[new Date(day).getDay()]}, ${fmtDay(day)}`, icon: <FiUsers className="w-4 h-4" />, acc: '#0d9488' },
          { label: 'Late punches', value: kpi.late, sub: 'Highlighted in red · click to filter', icon: <FiAlertTriangle className="w-4 h-4" />, acc: '#dc2626', onClick: () => setLateOnly(!lateOnly) },
          { label: 'Punctuality stars', value: kpi.punctual, sub: 'On time today', icon: <FiStar className="w-4 h-4" />, acc: '#d97706' },
          { label: 'Missed punches', value: kpi.missed, sub: 'Need regularization', icon: <FiClock className="w-4 h-4" />, acc: '#4f46e5' },
        ].map(k => (
          <button key={k.label} onClick={k.onClick} className="thb-card p-4 text-left relative overflow-hidden group cursor-pointer">
            <span className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ background: k.acc }} />
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-thb-text-secondary font-medium">{k.label}</span>
              <span style={{ color: k.acc }}>{k.icon}</span>
            </div>
            <div className="text-[28px] font-extrabold tracking-tight text-thb-text-primary my-1 leading-none">{k.value}</div>
            <div className="text-[11.5px] text-thb-text-muted">{k.sub}</div>
          </button>
        ))}
      </div>

      {/* ═══ FILTER BAR ═══ */}
      <div className="thb-card flex items-center gap-3 flex-wrap px-4 py-3">
        <FiFilter className="w-3.5 h-3.5 text-thb-text-muted shrink-0" />
        <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)}
          className="h-9 px-3 rounded-[10px] border border-thb-border bg-white text-[12.5px] text-thb-text-secondary focus:outline-none focus:ring-2 focus:ring-thb-primary/20">
          <option value="all">All Departments</option>
          {depts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <label className="inline-flex items-center gap-2 text-[12.5px] font-semibold text-thb-text-secondary cursor-pointer select-none">
          <input type="checkbox" checked={lateOnly} onChange={e => setLateOnly(e.target.checked)} className="w-4 h-4 accent-indigo-500" />
          Late only
        </label>
        <div className="flex-1" />
        <span className="text-[11.5px] text-thb-text-muted font-semibold">RECENT DAYS</span>
      </div>

      {/* ═══ DAY STRIP ═══ */}
      <div className="flex gap-1.5 overflow-x-auto pb-1 items-stretch">
        {weekStats.map(s => (
          <button key={s.date} onClick={() => setDay(s.date)}
            className={`min-w-[76px] text-left rounded-[10px] border px-2.5 py-1.5 flex flex-col gap-0.5 transition-colors
              ${s.date === day ? 'bg-indigo-500 border-indigo-500 text-white' : s.weekend ? 'border-thb-border text-thb-text-secondary' : 'border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200'}`}>
            <b className={`text-[12px] ${s.date === day ? 'text-white' : 'text-thb-text-primary'}`}>{DOWS[new Date(s.date).getDay()]} {+s.date.slice(8)}</b>
            <span className={`text-[10px] ${s.date === day ? 'text-indigo-100' : 'text-thb-text-muted'}`}>
              {s.today && s.date === day ? 'Today · live' : s.label}
            </span>
          </button>
        ))}
      </div>

      {/* ═══ RECORDS TABLE ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-4 py-3.5 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-sm font-bold text-thb-text-primary m-0">Attendance Records</h2>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
              {loading ? 'Loading…' : `${filtered.length} employee${filtered.length === 1 ? '' : 's'} · ${fmtDay(day)}`}
            </p>
          </div>
          <button onClick={() => load(day)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-thb-border bg-white text-xs font-semibold text-thb-text-secondary hover:bg-slate-50">
            <FiRefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                {['Employee', 'Status', 'Check in', 'Check out', 'Break', 'Late by', 'Prod. hours', 'Punctuality'].map((h, i) => (
                  <th key={h} className={`text-left px-4 py-2.5 text-[10px] font-extrabold uppercase tracking-wider text-thb-text-muted bg-slate-50/70 border-b border-thb-border whitespace-nowrap ${i === 7 ? 'text-right' : ''}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map(r => {
                const sm = STATUS_META[r.status] || STATUS_META.present;
                const isLate = r.status === 'late';
                return (
                  <tr key={r.id} className={isLate ? 'bg-red-50/70' : ''}>
                    <td className={`px-4 py-2.5 whitespace-nowrap ${isLate ? 'shadow-[inset_3px_0_0_#ef4444]' : ''}`}>
                      <div className="flex items-center gap-2.5">
                        <span className="w-8 h-8 rounded-[10px] bg-slate-100 border border-slate-200 grid place-items-center text-[11px] font-extrabold text-thb-text-secondary shrink-0">
                          {initials(r.employee?.firstName, r.employee?.lastName)}
                        </span>
                        <div>
                          <div className="text-sm font-semibold text-thb-text-primary leading-tight">
                            {r.employee ? `${r.employee.firstName} ${r.employee.lastName}` : 'Employee'}
                          </div>
                          <div className="text-[11px] text-thb-text-muted">{r.employee?.employeeId || r.employeeId}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-1 rounded-full ${sm.cls}`}>
                        <i className="w-1.5 h-1.5 rounded-full" style={{ background: sm.dot }} /> {sm.label}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-xs font-mono font-semibold text-thb-text-primary whitespace-nowrap">{fmtTime(r.checkIn)}</td>
                    <td className="px-4 py-2.5 text-xs font-mono font-semibold text-thb-text-primary whitespace-nowrap">
                      {r.checkOut ? fmtTime(r.checkOut) : (
                        <span className="inline-flex items-center gap-1.5 text-emerald-600"><i className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" /> live</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-mono text-thb-text-secondary whitespace-nowrap">{hm(r.breakMinutes ?? null)}</td>
                    <td className="px-4 py-2.5 text-xs font-mono whitespace-nowrap">{isLate ? 'Late' : '—'}</td>
                    <td className="px-4 py-2.5 text-xs font-mono font-semibold text-thb-text-secondary whitespace-nowrap">{r.workHours != null ? hm(Math.round(r.workHours * 60)) : '—'}</td>
                    <td className="px-4 py-2.5 text-right">
                      {r.status === 'present' ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-extrabold text-amber-700 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-full">
                          <FiStar className="w-3 h-3" /> On time
                        </span>
                      ) : isLate ? (
                        <span className="text-[10.5px] text-thb-text-muted">Late login</span>
                      ) : (
                        <span className="text-[10.5px] text-thb-text-muted">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {!loading && filtered.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-10 text-center text-sm text-thb-text-muted">
                  No records for {fmtDay(day)}{lateOnly ? ' with the Late filter on' : ''}.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
