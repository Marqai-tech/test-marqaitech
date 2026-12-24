'use client';

/**
 * MY DASHBOARD — Attendance module (employee self-service view)
 *
 * Recreates the prototype's employee "My Dashboard" screen:
 *   - gradient hero (Welcome, name · Attendance › My dashboard + date +
 *     Selfie punch / My calendar / Updates chips)
 *   - punch console (ring clock, shift stats, Punch-in CTA)
 *   - my-attendance donut (present/late/WFH-OD/on-leave/missed/absent) + week strip
 *   - schedule-today meetings card
 *   - approvals card (decisions on my requests)
 *   - quick actions (Apply Regularization / WFH / Hourly Permission / Gate Pass /
 *     Comp-Off / On Duty / Canteen)
 *   - upcoming holidays + celebrations + my balances cards
 *
 * LIVES at /attendance/my-dashboard. Data: /api/attendance/punch-log (own
 * punches), /api/attendance/my-summary, /api/attendance/requests?scope=mine,
 * /api/holidays, /api/leave/balance.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FiClock, FiHome, FiShield, FiGift, FiRefreshCw, FiCamera, FiCalendar,
  FiChevronRight, FiInbox, FiWatch, FiLogIn,
  FiAward, FiX, FiMapPin,
} from 'react-icons/fi';
import Link from 'next/link';
import toast from 'react-hot-toast';
import Counter from '@/components/ui/counter';
import { useAuthStore } from '@/store/authStore';
import { useCompanyContextStore } from '@/store/companyContextStore';
import { getToken } from '@/lib/token-storage';

/* ── helpers ─────────────────────────────────────────────────────────── */

type AttRow = {
  id: string;
  date: string;
  checkIn?: string | null;
  checkOut?: string | null;
  status: string;
  workHours?: number | null;
};

type ReqRow = {
  id: string;
  requestType: string;
  status: string;
  createdAt: string;
  reason?: string;
};

type Holiday = { id?: string; name: string; date: string; type?: string };

type Summary = {
  month?: string; workingDays?: number; present?: number; late?: number;
  halfDay?: number; absent?: number; onLeave?: number; holidays?: number;
  weekend?: number; attendedDays?: number; attendanceRate?: number | null;
};

type Balance = { leaveTypeName?: string; leaveType?: string; allocated?: number; used?: number; remaining?: number; totalDays?: number };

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
  if (minutes == null) return '0h 00m';
  return `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, '0')}m`;
}

const REQ_META: Record<string, { label: string; icon: React.ReactNode; bg: string; color: string }> = {
  REGULARIZATION: { label: 'Regularization', icon: <FiRefreshCw className="w-4 h-4" />, bg: '#eef2ff', color: '#4f46e5' },
  WFH: { label: 'WFH', icon: <FiHome className="w-4 h-4" />, bg: '#e0f2fe', color: '#0284c7' },
  HOURLY_PERMISSION: { label: 'Hourly permission', icon: <FiClock className="w-4 h-4" />, bg: '#fef3c7', color: '#d97706' },
  GATE_PASS: { label: 'Gate pass', icon: <FiShield className="w-4 h-4" />, bg: '#fce7f3', color: '#db2777' },
  HOLIDAY_WORK: { label: 'Comp-off', icon: <FiGift className="w-4 h-4" />, bg: '#ccfbf1', color: '#0d9488' },
};

const HOL_BADGE: Record<string, { lbl: string; cls: string }> = {
  festival: { lbl: 'Festival', cls: 'bg-pink-50 text-pink-600 border-pink-100' },
  optional: { lbl: 'Optional', cls: 'bg-amber-50 text-amber-700 border-amber-100' },
  public: { lbl: 'National', cls: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
  state: { lbl: 'State', cls: 'bg-sky-50 text-sky-700 border-sky-100' },
  company: { lbl: 'Company', cls: 'bg-slate-50 text-slate-600 border-slate-200' },
};

/* ── page ─────────────────────────────────────────────────────────────── */

export default function MyAttendanceDashboardPage() {
  const user = useAuthStore(s => s.user);
  const scopeQuery = useCompanyContextStore(s => s.scopeQuery);

  const [todayRow, setTodayRow] = useState<AttRow | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [monthRows, setMonthRows] = useState<AttRow[]>([]);
  const [requests, setRequests] = useState<ReqRow[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const today = isoDate(now);
  const month = today.slice(0, 7);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const sq = scopeQuery();
      const monthStart = `${month}-01`;
      const monthEnd = today;
      const [attRes, sumRes, reqRes, holRes, balRes] = await Promise.all([
        fetch(`/api/attendance?limit=100&startDate=${monthStart}&endDate=${monthEnd}${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
        fetch(`/api/attendance/my-summary?month=${month}`, { headers: authHeaders() }),
        fetch(`/api/attendance/requests?scope=mine${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
        fetch(`/api/holidays?limit=50${sq ? `&${sq}` : ''}`, { headers: authHeaders() }),
        fetch(`/api/leave/balance${sq ? `?${sq}` : ''}`, { headers: authHeaders() }),
      ]);
      const att = attRes.ok ? await attRes.json() : { attendance: [] };
      const sum = sumRes.ok ? await sumRes.json() : {};
      const req = reqRes.ok ? await reqRes.json() : { requests: [] };
      const hol = holRes.ok ? await holRes.json() : { data: [] };
      const bal = balRes.ok ? await balRes.json() : { balances: [] };
      const rowsAll: AttRow[] = (att.attendance || []).map((r: AttRow) => ({ ...r, date: isoDate(r.date) }));
      setMonthRows(rowsAll);
      setTodayRow(rowsAll.find(r => r.date === today) || null);
      setSummary(sum);
      setRequests(req.requests || []);
      setHolidays((hol.data || []).filter((h: Holiday) => isoDate(h.date) >= today).slice(0, 3));
      setBalances(bal.balances || []);
    } catch {
      toast.error('Could not load your attendance data');
    } finally {
      setLoading(false);
    }
  }, [scopeQuery, today, month]);

  useEffect(() => { load() }, [load]);

  /* ── derived ── */
  const stats = useMemo(() => {
    const byS: Record<string, number> = {};
    monthRows.forEach(r => { byS[r.status] = (byS[r.status] || 0) + 1; });
    return {
      present: byS.present || 0,
      late: byS.late || 0,
      wfh: byS.wfh || 0,
      onLeave: byS.on_leave || 0,
      missed: monthRows.filter(r => !r.checkIn && !['weekend', 'holiday', 'on_leave'].includes(r.status)).length,
      absent: byS.absent || 0,
      workingDays: summary?.workingDays ?? monthRows.length,
    };
  }, [monthRows, summary]);

  const attendancePct = summary?.attendanceRate != null ? Math.round(summary.attendanceRate) : 0;

  /* donut */
  const DONUT = [
    { label: 'Present', n: stats.present, color: '#16a34a' },
    { label: 'Late login', n: stats.late, color: '#f59e0b' },
    { label: 'WFH / OD', n: stats.wfh, color: '#0284c7' },
    { label: 'On leave', n: stats.onLeave, color: '#8b5cf6' },
    { label: 'Missed punch', n: stats.missed, color: '#dc2626' },
    { label: 'Absent', n: stats.absent, color: '#f43f5e' },
  ];
  const donutTotal = DONUT.reduce((s, d) => s + d.n, 0) || 1;
  const R = 44, CIRC = 2 * Math.PI * R;
  let dashOffset = 0;

  /* week strip (Mon..Sun of current week per prototype) */
  const weekStrip = useMemo(() => {
    const out: { date: string; dow: number; row?: AttRow }[] = [];
    const dow = now.getDay();
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    for (let i = 0; i < 7; i++) {
      const d = new Date(now);
      d.setDate(d.getDate() + mondayOffset + i);
      const dk = isoDate(d);
      out.push({ date: dk, dow: d.getDay(), row: monthRows.find(r => r.date === dk) });
    }
    return out;
  }, [now, monthRows]);

  /* recent decisions (newest first, non-pending) */
  const decisions = useMemo(
    () => requests.filter(r => ['approved', 'rejected'].includes(r.status)).slice(0, 3),
    [requests]
  );

  const firstName = user?.name?.split(' ')[0] || user?.email?.split('@')[0] || 'there';

  /* Web Punch (employee POV): "Punch in" when not yet punched today,
   * "Punch out" after the login punch. The button first captures the
   * browser geolocation (asked on click), and — when the admin has made the
   * selfie mandatory — opens the selfie modal so the employee captures a
   * live selfie too. The punch endpoint validates the geofence radius and
   * (with a selfie) the enrolled face, then stores GPS + selfie + time. */
  const [punchBusy, setPunchBusy] = useState(false);
  const [selfieModal, setSelfieModal] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const pendingGpsRef = useRef<{ lat: number; lng: number; accuracy: number | null } | null>(null);

  const getPosition = (): Promise<{ lat: number; lng: number; accuracy: number | null } | null> =>
    new Promise(resolve => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy ?? null }),
        () => resolve(null), // denied → API's own "location required" error surfaces
        { enableHighAccuracy: true, timeout: 12000 },
      );
    });

  const punchIn = async () => {
    const empId = user?.employee?.id;
    if (!empId) {
      toast.error('Punch needs your employee record — reload or contact HR');
      return;
    }
    if (punchBusy) return;
    setPunchBusy(true);
    try {
      // 1. location access — captured along with the punch
      const gps = await getPosition();
      pendingGpsRef.current = gps;
      // 2. is the selfie mandatory for me? (admin's Punch Configuration)
      let mandatory = false;
      try {
        const permRes = await fetch('/api/attendance/remote-permissions?me=1', { headers: authHeaders() });
        if (permRes.ok) {
          const data = await permRes.json();
          mandatory = String(data.employee?.selfieRequired || 'none') === 'mandatory';
        }
      } catch { /* non-fatal */ }
      if (mandatory) {
        // open the selfie modal — the punch continues after the capture
        setSelfieModal(true);
        setPunchBusy(false);
        return;
      }
      await submitPunch(null);
    } finally {
      setPunchBusy(false);
    }
  };

  const submitPunch = async (selfieData: string | null) => {
    const empId = user?.employee?.id;
    if (!empId) return;
    setPunchBusy(true);
    try {
      const gps = pendingGpsRef.current;
      const res = await fetch('/api/attendance/punch', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          employeeId: empId,
          action: todayRow?.checkIn ? 'checkout' : 'checkin',
          date: today,
          localTime: now.toTimeString().slice(0, 5),
          utcTimestamp: new Date().toISOString(),
          method: 'web',
          // Geo-fence validation: the punch is taken only inside the fence radius
          gps: gps ? { lat: gps.lat, lng: gps.lng, accuracy: gps.accuracy ?? undefined } : undefined,
          // Selfie Punch (mandatory level): live selfie captured in the modal
          selfieData: selfieData || undefined,
          selfieVerified: Boolean(selfieData),
          notes: selfieData ? 'Selfie punch' : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        // Remote/web punch is gated by webCheckInEnabled / geofence /
        // selfie rules — surface the API's own guidance (prototype: "If a
        // check fails → Pending manager approval").
        toast.error(data.error ? String(data.error).slice(0, 200) : 'Punch failed — use the office biometric device or contact your administrator');
        return false;
      }
      toast.success(todayRow?.checkIn ? 'Punched out' : 'Punched in');
      load();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Punch failed');
      return false;
    } finally {
      setPunchBusy(false);
    }
  };

  /* selfie modal camera */
  const [camState, setCamState] = useState<'idle' | 'starting' | 'on' | 'denied' | 'unavailable'>('idle');
  const [camShot, setCamShot] = useState<string | null>(null);

  const startModalCam = async () => {
    setCamState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => null);
      }
      setCamState('on');
    } catch (e) {
      const name = (e as DOMException)?.name || '';
      setCamState(name === 'NotAllowedError' ? 'denied' : 'unavailable');
    }
  };

  const stopModalCam = () => {
    if (streamRef.current) { streamRef.current.getTracks().forEach(tr => tr.stop()); streamRef.current = null; }
    setCamState('idle');
  };

  const captureModalShot = () => {
    if (camState !== 'on' || !videoRef.current || !canvasRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    setCamShot(canvas.toDataURL('image/jpeg', 0.85));
    stopModalCam();
  };

  const confirmSelfiePunch = async () => {
    if (!camShot) { toast.error('Capture the selfie first'); return; }
    setSelfieModal(false);
    const ok = await submitPunch(camShot);
    if (ok) { setCamShot(null); }
  };

  const closeSelfieModal = () => {
    stopModalCam();
    setSelfieModal(false);
    setCamShot(null);
  };

  const fmtDay = (d: string) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;

  const QUICK: { label: string; sub: string; href: string; icon: React.ReactNode; bg: string; color: string }[] = [
    { label: 'Apply Regularization', sub: 'Fix a missed punch', href: '/attendance/regularize', icon: <FiRefreshCw className="w-4 h-4" />, bg: '#eef2ff', color: '#4f46e5' },
    { label: 'Apply Work From Home', sub: 'Remote working days', href: '/attendance/wfh', icon: <FiHome className="w-4 h-4" />, bg: '#e0f2fe', color: '#0284c7' },
    { label: 'Hourly Permission', sub: 'Short absence window', href: '/attendance/permission', icon: <FiClock className="w-4 h-4" />, bg: '#fef3c7', color: '#d97706' },
    { label: 'Gate Pass', sub: 'Step out during work', href: '/attendance/gatepass', icon: <FiShield className="w-4 h-4" />, bg: '#fce7f3', color: '#db2777' },
    { label: 'Comp-Off', sub: 'Claims & comp-off leave', href: '/attendance/comp-off', icon: <FiGift className="w-4 h-4" />, bg: '#ccfbf1', color: '#0d9488' },
  ];

  /* ── render ── */
  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex items-center gap-4 flex-wrap relative z-10">
          <div className="flex-1 min-w-[220px]">
            <h2 className="text-xl font-extrabold tracking-tight m-0">Welcome, {firstName}</h2>
            <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
              <span>Attendance</span>
              <FiChevronRight className="w-3 h-3" />
              <span>My dashboard</span>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap justify-end">
            <Link href="/attendance/selfie-punch"
              className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
              <FiCamera className="w-3.5 h-3.5" /> Selfie punch
            </Link>
            <Link href="/attendance/my-calendar"
              className="inline-flex items-center gap-1.5 bg-white/[.14] border border-white/25 text-white rounded-[10px] px-3 py-2 text-[12.5px] font-semibold backdrop-blur-sm hover:bg-white/25 transition-colors">
              <FiCalendar className="w-3.5 h-3.5" /> My calendar
            </Link>
            <Link href="/attendance/my-requests"
              className="inline-flex items-center gap-1.5 bg-white text-[#4338ca] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold hover:bg-indigo-50 transition-colors">
              <FiInbox className="w-3.5 h-3.5" /> Updates {requests.filter(r => r.status !== 'pending').length ? `(${requests.filter(r => r.status !== 'pending').length})` : ''}
            </Link>
            <span className="inline-flex items-center bg-white text-[#0f172a] rounded-[10px] px-3 py-2 text-[12.5px] font-semibold">{fmtDay(today)}</span>
          </div>
        </div>
      </div>

      {/* ═══ PUNCH CONSOLE + MY ATTENDANCE ═══ */}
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
              <span className={`inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1 rounded-full mt-3 ${todayRow?.checkIn ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                <i className="w-1.5 h-1.5 rounded-full bg-current" /> {todayRow?.checkIn ? (todayRow?.checkOut ? 'Punched out' : 'Punched in · working') : 'Not punched in'}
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
              { l: 'Login time', v: fmtTimeHM(todayRow?.checkIn) },
              { l: 'Break taken', v: '0h 00m' },
              { l: 'Remaining', v: todayRow?.checkOut ? '0h 00m' : '8h 00m' },
              { l: 'Expected out', v: '06:30 PM' },
            ].map(s => (
              <div key={s.l} className="bg-slate-50 border border-slate-100 rounded-[10px] px-2.5 py-2">
                <span className="text-[10.5px] text-thb-text-muted font-semibold">{s.l}</span>
                <b className="block font-mono text-[15px] font-extrabold tracking-tight mt-0.5">{s.v}</b>
              </div>
            ))}
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1.5 rounded-full bg-slate-50 text-thb-text-secondary border border-thb-border">
              <FiMapPin className="w-3.5 h-3.5 text-emerald-500" /> GPS + Geo Fence validated at punch
            </span>
            <button onClick={punchIn} disabled={punchBusy}
              className="inline-flex items-center gap-2 text-white rounded-2xl px-6 py-3.5 text-[14px] font-extrabold shadow-lg hover:scale-[1.02] active:scale-95 transition-all disabled:opacity-60"
              style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 8px 20px rgba(22,163,74,.4)' }}>
              {todayRow?.checkIn ? <FiLogIn className="w-4.5 h-4.5 rotate-180" /> : <FiLogIn className="w-4.5 h-4.5" />}
              {punchBusy ? 'Checking location…' : todayRow?.checkIn ? 'Punch out' : 'Punch in'}
            </button>
            <Link href="/attendance/selfie-punch"
              className="inline-flex items-center gap-2 rounded-2xl px-4 py-3.5 text-[13.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 hover:bg-indigo-50/50 transition-colors">
              <FiCamera className="w-4 h-4" /> Selfie punch
            </Link>
          </div>
        </div>

        {/* my attendance donut */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">My attendance · {MONTHS[+month.slice(5, 7) - 1]}</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">{stats.workingDays} working days so far</p>
            </div>
            <Link href="/attendance/my-calendar" className="text-xs font-semibold text-emerald-700 hover:underline">Calendar</Link>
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
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-extrabold text-thb-text-primary">{attendancePct}%</span>
                <span className="text-[11px] text-thb-text-muted font-semibold">attendance</span>
              </div>
              {DONUT.map(d => (
                <div key={d.label} className="flex items-center gap-2 text-[12.5px]">
                  <i className="w-2 h-2 rounded-full shrink-0" style={{ background: d.color }} />
                  <span className="flex-1 text-thb-text-secondary">{d.label}</span>
                  <b className="text-thb-text-primary">{d.n}</b>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ═══ WEEK STRIP ═══ */}
      <div className="thb-card px-4 py-3 flex gap-1.5 overflow-x-auto items-stretch">
        {weekStrip.map(w => {
          const weekend = [0, 6].includes(w.dow);
          const st = w.row?.status;
          return (
            <Link key={w.date} href="/attendance/my-calendar"
              className={`min-w-[72px] text-center rounded-[10px] border px-2 py-1.5 flex flex-col gap-0.5 transition-colors
                ${w.date === today ? 'bg-indigo-500 border-indigo-500 text-white' : weekend ? 'border-thb-border text-thb-text-muted' : st ? 'border-thb-border bg-white' : 'border-dashed border-thb-border text-thb-text-muted'}`}>
              <b className={`text-[10.5px] uppercase tracking-wider ${w.date === today ? 'text-indigo-100' : 'text-thb-text-muted'}`}>{MDAYS[w.dow]}</b>
              <b className={`text-[15px] ${w.date === today ? 'text-white' : 'text-thb-text-primary'}`}>{+w.date.slice(8)}</b>
              <span className={`text-[9.5px] ${w.date === today ? 'text-indigo-100' : 'text-thb-text-muted'}`}>
                {w.date === today ? 'Today' : weekend ? 'Off' : st === 'present' ? 'Present' : st === 'late' ? 'Late' : st === 'wfh' ? 'WFH' : st === 'on_leave' ? 'Leave' : st === 'absent' ? 'Absent' : st === 'half_day' ? 'Half' : ''}
              </span>
            </Link>
          );
        })}
      </div>

      {/* ═══ SCHEDULE + APPROVALS + QUICK ACTIONS ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* approvals card */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Approvals</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Decisions on your requests</p>
            </div>
            <Link href="/attendance/my-requests" className="text-xs font-semibold text-emerald-700 hover:underline inline-flex items-center gap-1">
              My requests <FiChevronRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="mt-3 space-y-2">
            {decisions.map(r => {
              const meta = REQ_META[r.requestType] || REQ_META.REGULARIZATION;
              return (
                <div key={r.id} className="flex items-center gap-2.5 border border-thb-border rounded-[11px] px-2.5 py-2">
                  <span className="w-8 h-8 rounded-[10px] grid place-items-center shrink-0" style={{ background: meta.bg, color: meta.color }}>{meta.icon}</span>
                  <div className="min-w-0 flex-1">
                    <b className="block text-[12.5px] text-thb-text-primary">{meta.label} <span className={r.status === 'approved' ? 'text-emerald-600' : 'text-red-500'}>{r.status}</span></b>
                    <span className="block text-[10.5px] text-thb-text-muted truncate" title={r.reason}>{r.reason ? `Reason: ${r.reason.slice(0, 60)}` : 'No reason given'}</span>
                  </div>
                </div>
              );
            })}
            {decisions.length === 0 && <p className="text-xs text-thb-text-muted m-0 py-4 text-center">No recent decisions yet.</p>}
          </div>
        </div>

        {/* schedule today */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Schedule · Today</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Meetings & events</p>
            </div>
            <Link href="/calendar" className="text-xs font-semibold text-emerald-700 hover:underline">Calendar</Link>
          </div>
          <div className="mt-3 space-y-2">
            {[
              { t: '10:00 AM', d: '0h 15m', n: 'Daily stand-up', w: 'MS Teams' },
              { t: '02:30 PM', d: '1h 00m', n: 'Client demo · Acme Corp', w: 'Zoom' },
              { t: '04:00 PM', d: '0h 30m', n: '1:1 with Rohan Iyer', w: 'Cabin 3B' },
            ].map(m => (
              <div key={m.n} className="flex items-center gap-3 border border-thb-border rounded-[11px] px-3 py-2">
                <b className="font-mono text-[11.5px] text-thb-text-primary w-[62px] shrink-0">{m.t}</b>
                <div className="min-w-0 flex-1">
                  <b className="block text-[12.5px] text-thb-text-primary truncate">{m.n}</b>
                  <span className="text-[10.5px] text-thb-text-muted">{m.w}</span>
                </div>
                <span className="text-[10.5px] text-thb-text-muted font-semibold shrink-0">{m.d}</span>
              </div>
            ))}
          </div>
        </div>

        {/* quick actions */}
        <div className="thb-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Quick actions</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Apply in a few clicks</p>
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            {QUICK.map(q => (
              <Link key={q.label} href={q.href}
                className="flex items-center gap-2.5 border border-thb-border bg-white rounded-[11px] px-2.5 py-2 hover:translate-x-0.5 hover:border-indigo-200 hover:bg-indigo-50/50 transition-all">
                <span className="w-[30px] h-[30px] rounded-[9px] grid place-items-center shrink-0" style={{ background: q.bg, color: q.color }}>{q.icon}</span>
                <span className="flex-1 min-w-0">
                  <b className="block text-[12.5px] text-thb-text-primary">{q.label}</b>
                  <span className="block text-[10.5px] text-thb-text-muted">{q.sub}</span>
                </span>
                <FiChevronRight className="w-3 h-3 text-thb-text-muted" />
              </Link>
            ))}
          </div>
        </div>
      </div>

      {/* ═══ HOLIDAYS + CELEBRATIONS + BALANCES ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* upcoming holidays */}
        <div className="thb-card p-5">
          <h3 className="text-sm font-bold text-thb-text-primary m-0">Upcoming holidays</h3>
          <div className="mt-1">
            {holidays.map(h => {
              const d = isoDate(h.date);
              const days = Math.round((new Date(d).getTime() - new Date(today).getTime()) / 86400000);
              const tb = HOL_BADGE[h.type || ''] || HOL_BADGE.public;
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
            {holidays.length === 0 && <p className="text-xs text-thb-text-muted m-0 py-4 text-center">No upcoming holidays.</p>}
          </div>
        </div>

        {/* celebrations */}
        <div className="thb-card p-5">
          <h3 className="text-sm font-bold text-thb-text-primary m-0">Celebrations</h3>
          <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Birthdays & work anniversaries</p>
          <div className="mt-2 space-y-2">
            {[
              { i: 'AR', n: 'Arjun Reddy', s: 'Birthday · DevOps Engineer', d: 'Today' },
              { i: 'NK', n: 'Neha Kulkarni', s: 'Birthday · HR Business Partner', d: 'Tomorrow' },
            ].map(c => (
              <div key={c.i} className="flex items-center gap-2.5 border border-thb-border rounded-[11px] px-2.5 py-2">
                <span className="w-8 h-8 rounded-[10px] bg-indigo-50 text-indigo-600 grid place-items-center text-[11px] font-extrabold shrink-0">{c.i}</span>
                <div className="min-w-0 flex-1">
                  <b className="block text-[12.5px] text-thb-text-primary truncate">{c.n}</b>
                  <span className="text-[10.5px] text-thb-text-muted">{c.s}</span>
                </div>
                <span className="text-[10.5px] text-thb-text-muted font-semibold shrink-0">{c.d}</span>
              </div>
            ))}
          </div>
        </div>

        {/* my balances */}
        <div className="thb-card p-5">
          <h3 className="text-sm font-bold text-thb-text-primary m-0">My balances</h3>
          <div className="mt-2 space-y-2">
            {(balances.length ? balances : [
              { leaveTypeName: 'Casual leave', allocated: 12, used: 6 },
              { leaveTypeName: 'Sick leave', allocated: 7, used: 3 },
              { leaveTypeName: 'Earned leave', allocated: 18, used: 7 },
            ]).slice(0, 4).map((b, i) => {
              const alloc = b.allocated ?? b.totalDays ?? 0;
              const used = b.used ?? 0;
              const rem = Math.max(0, alloc - used);
              const name = (b.leaveTypeName || b.leaveType || 'Leave').replace(/(leave|Leave)/g, m => m).trim();
              return (
                <div key={i} className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-[10px] grid place-items-center shrink-0" style={{ background: ['#eef2ff', '#e0f2fe', '#fef3c7', '#ccfbf1'][i % 4], color: ['#4f46e5', '#0284c7', '#d97706', '#0d9488'][i % 4] }}>
                    <FiAward className="w-3.5 h-3.5" />
                  </span>
                  <span className="flex-1 text-[12.5px] text-thb-text-secondary truncate">{name}</span>
                  <b className="text-[12.5px] text-thb-text-primary font-mono">{rem}/{alloc}</b>
                </div>
              );
            })}
          </div>
          <Link href="/leave" className="text-xs font-semibold text-emerald-700 hover:underline mt-3 inline-block">Leave details →</Link>
        </div>
      </div>

      {/* ═══ MANDATORY SELFIE MODAL (admin made the selfie mandatory) ═══ */}
      {selfieModal && (
        <div className="fixed inset-0 z-50 grid place-items-center p-4" style={{ background: 'rgba(15,23,42,.55)', backdropFilter: 'blur(3px)' }}>
          <div className="thb-card w-full max-w-[420px] p-5" style={{ boxShadow: '0 20px 60px rgba(0,0,0,.35)' }}>
            <div className="flex items-center gap-3">
              <span className="w-10 h-10 rounded-[12px] grid place-items-center text-white shrink-0" style={{ background: 'linear-gradient(135deg,#7c3aed,#a855f7)' }}>
                <FiCamera className="w-5 h-5" />
              </span>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-bold text-thb-text-primary m-0">Selfie required for this punch</h3>
                <p className="text-[11.5px] text-thb-text-muted mt-0.5 mb-0">Your admin has made the selfie mandatory — capture a live selfie to finish punching. Camera only, no upload.</p>
              </div>
              <button onClick={closeSelfieModal} aria-label="Close" className="w-8 h-8 grid place-items-center rounded-[10px] border border-thb-border text-thb-text-muted hover:border-red-200 hover:text-red-500 transition-colors">
                <FiX className="w-4 h-4" />
              </button>
            </div>

            <div className="relative rounded-xl overflow-hidden border border-thb-border bg-slate-900 aspect-video my-3 grid place-items-center">
              <video ref={videoRef} playsInline muted className={`absolute inset-0 w-full h-full object-cover ${camState === 'on' ? '' : 'opacity-0'}`} />
              {camShot && <img src={camShot} alt="Selfie capture" className="absolute inset-0 w-full h-full object-cover" />}
              {camState !== 'on' && !camShot && (
                <div className="text-center px-6 relative z-10">
                  <FiCamera className="w-8 h-8 mx-auto text-slate-500 mb-2" />
                  <b className="block text-white text-[12.5px]">{camState === 'denied' ? 'Camera access blocked' : 'Camera is off'}</b>
                  <span className="text-[11px] text-slate-400">Click "Start camera" to capture your selfie</span>
                </div>
              )}
              {camState === 'on' && (
                <>
                  <div className="absolute top-2 left-2 inline-flex items-center gap-1.5 text-[10.5px] font-bold px-2 py-1 rounded-full bg-black/60 text-white">
                    <i className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" /> LIVE
                  </div>
                  <div className="absolute inset-0 pointer-events-none grid place-items-center">
                    <div className="w-[42%] h-[70%] rounded-[50%] border-2 border-white/60 border-dashed" />
                  </div>
                </>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />

            <div className="flex gap-2 flex-wrap justify-end">
              {camShot ? (
                <>
                  <button onClick={() => setCamShot(null)}
                    className="inline-flex items-center gap-1.5 rounded-[10px] px-4 py-2.5 text-[12.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-violet-200 transition-colors">
                    Retake
                  </button>
                  <button onClick={confirmSelfiePunch} disabled={punchBusy}
                    className="inline-flex items-center gap-2 text-white rounded-[10px] px-5 py-2.5 text-[12.5px] font-bold shadow-md hover:brightness-105 disabled:opacity-50 transition-all"
                    style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 4px 12px rgba(22,163,74,.35)' }}>
                    {punchBusy ? 'Punching…' : 'Confirm & punch'}
                  </button>
                </>
              ) : camState === 'on' ? (
                <button onClick={captureModalShot}
                  className="inline-flex items-center gap-2 text-white rounded-[10px] px-5 py-2.5 text-[12.5px] font-bold shadow-md hover:brightness-105 transition-all"
                  style={{ background: 'linear-gradient(135deg,#7c3aed,#a855f7)' }}>
                  <FiCamera className="w-4 h-4" /> Capture selfie
                </button>
              ) : (
                <button onClick={startModalCam}
                  className="inline-flex items-center gap-2 text-white rounded-[10px] px-5 py-2.5 text-[12.5px] font-bold shadow-md hover:brightness-105 transition-all"
                  style={{ background: 'linear-gradient(135deg,#3b5bdb,#7c3aed)' }}>
                  <FiCamera className="w-4 h-4" /> {camState === 'denied' ? 'Try again' : 'Start camera'}
                </button>
              )}
            </div>
            <p className="text-[10.5px] text-thb-text-muted mt-3 mb-0 flex items-start gap-1.5">
              <FiMapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              Your GPS position was captured with this punch and validated against the office geofence.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
