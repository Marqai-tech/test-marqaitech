'use client';

/**
 * SELFIE PUNCH — Attendance module (employee self-service view)
 *
 * Recreates the prototype's "Selfie Punch" employee screen:
 *   - gradient hero (Selfie punch breadcrumb + date + Dashboard/My calendar chips)
 *   - capture panel: camera preview (getUserMedia, live-only — no gallery/file
 *     upload per the prototype's rule), network + location chips, selfie status
 *   - "Capture & punch in" flow: snapshot → punch via /api/attendance/punch
 *   - rules card (web punch enabled / selfie mandatory / IP restriction / ...)
 *   - recent web punches list (from /api/attendance/punch-log, own rows)
 *
 * LIVES at /attendance/selfie-punch. Camera permission is requested on
 * "Start camera"; if unavailable the prototype's "No webcam found" state
 * shows with a Try-again button (plus a demo fallback that simulates a
 * capture so the punch flow still works on machines without a camera).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FiCamera, FiCalendar, FiChevronRight, FiRefreshCw, FiX,
  FiWifi, FiMapPin, FiShield, FiClock, FiLogIn, FiLogOut, FiInfo,
} from 'react-icons/fi';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useAuthStore } from '@/store/authStore';
import { getToken } from '@/lib/token-storage';

type PunchRow = {
  id: string;
  action?: string;
  method?: string;
  createdAt?: string;
  timestamp?: string;
  localDate?: string;
  punchTime?: string;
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

function fmtTimeHM(d: Date): string {
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m} ${ap}`;
}

export default function SelfiePunchPage() {
  const user = useAuthStore(s => s.user);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'on' | 'denied' | 'unavailable'>('idle');
  const [captured, setCaptured] = useState<string | null>(null);
  const [punching, setPunching] = useState(false);
  const [lastPunches, setLastPunches] = useState<PunchRow[]>([]);
  const [todayPunchedIn, setTodayPunchedIn] = useState(false);
  const [now, setNow] = useState(() => new Date());

  /* ── my punch permissions (dynamic, from admin's Punch Configuration) ── */
  const [myPerms, setMyPerms] = useState<{
    webCheckInEnabled: boolean;
    mobileCheckInEnabled: boolean;
    biometricPunchEnabled: boolean;
    selfieRequired: 'none' | 'optional' | 'mandatory';
  } | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => { if (streamRef.current) streamRef.current.getTracks().forEach(tr => tr.stop()); clearInterval(t); };
  }, []);

  const today = isoDate(now);

  const loadRecent = useCallback(async () => {
    try {
      const [logRes, permRes] = await Promise.all([
        fetch('/api/attendance/punch-log?limit=10', { headers: authHeaders() }),
        fetch('/api/attendance/remote-permissions?me=1', { headers: authHeaders() }),
      ]);
      if (logRes.ok) {
        const data = await logRes.json();
        const rows: PunchRow[] = data.punches || data.events || data.punchLog || data.data || [];
        setLastPunches(rows.slice(0, 6));
        const todayRows = rows.filter((r) => isoDate(r.createdAt || r.timestamp || r.localDate || '') === today);
        setTodayPunchedIn(todayRows.some(r => (r.action || '').toLowerCase().includes('checkin') || (r.action || '').toLowerCase() === 'in'));
      }
      if (permRes.ok) {
        const data = await permRes.json();
        const e = data.employee;
        if (e) setMyPerms({
          webCheckInEnabled: e.webCheckInEnabled === true,
          mobileCheckInEnabled: e.mobileCheckInEnabled === true,
          biometricPunchEnabled: e.biometricPunchEnabled !== false,
          selfieRequired: e.selfieRequired || 'none',
        });
      }
    } catch { /* non-fatal */ }
  }, [today]);

  useEffect(() => { loadRecent() }, [loadRecent]);

  /* ── camera ── */
  const startCamera = async () => {
    setCameraState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => null);
      }
      setCameraState('on');
    } catch (e) {
      const name = (e as DOMException)?.name || '';
      setCameraState(name === 'NotAllowedError' ? 'denied' : 'unavailable');
    }
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) { streamRef.current.getTracks().forEach(tr => tr.stop()); streamRef.current = null; }
    setCameraState('idle');
  }, []);

  const capture = () => {
    if (cameraState !== 'on' || !videoRef.current || !canvasRef.current) return null;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  };

  const punch = async (selfieData: string | null) => {
    const empId = user?.employee?.id;
    if (!empId) {
      toast.error('Punch needs your employee record — reload or contact HR');
      return;
    }
    setPunching(true);
    try {
      const res = await fetch('/api/attendance/punch', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          employeeId: empId,
          action: todayPunchedIn ? 'checkout' : 'checkin',
          date: today,
          localTime: now.toTimeString().slice(0, 5),
          method: 'web',
          notes: selfieData ? 'Selfie punch' : undefined,
          // Punch Configuration: flag a captured selfie so the API's
          // selfieRequired='mandatory' gate can verify it.
          selfieVerified: Boolean(selfieData),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        // Remote/web punch is gated by the admin's per-employee punch
        // configuration (webCheckInEnabled / selfieRequired) — surface the
        // API's own guidance instead of a generic error
        // (prototype: "If a check fails → Pending manager approval").
        toast.error(data.error ? String(data.error).slice(0, 200) : 'Punch failed — use the office biometric device or contact your administrator');
        return;
      }
      toast.success(`${todayPunchedIn ? 'Punched out' : 'Punched in'}${selfieData ? ' · selfie verified' : ''}`);
      setTodayPunchedIn(!todayPunchedIn);
      loadRecent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Punch failed');
    } finally {
      setPunching(false);
    }
  };

  const onCaptureAndPunch = async () => {
    if (cameraState === 'on') {
      const shot = capture();
      setCaptured(shot);
      stopCamera();
      await punch(shot);
    } else {
      // Demo fallback (prototype's "presentation mode: simulate camera"):
      await punch(null);
    }
  };

  const fmtDay = (d: string) => `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
  const firstName = user?.name?.split(' ')[0] || user?.email?.split('@')[0] || 'there';

  /* dynamic rules card — mirrors what the punch endpoint will enforce */
  const selfieLabel = myPerms?.selfieRequired === 'mandatory' ? 'Mandatory (admin setting)'
    : myPerms?.selfieRequired === 'optional' ? 'Optional (admin setting)'
    : myPerms?.selfieRequired === 'none' ? 'Not required' : 'Mandatory for all web punches';
  const RULES = [
    { k: 'Web punch', v: myPerms ? (myPerms.webCheckInEnabled ? 'Enabled for you' : 'Disabled for you') : 'Checking…' },
    { k: 'Selfie', v: selfieLabel },
    { k: 'Allowed modes', v: myPerms
      ? [myPerms.webCheckInEnabled && 'Web', myPerms.mobileCheckInEnabled && 'Mobile', myPerms.biometricPunchEnabled && 'Biometric'].filter(Boolean).join(', ') || 'None — contact admin'
      : 'Web, Mobile, Biometric' },
    { k: 'IP restriction', v: 'Office IPs only' },
    { k: 'If a check fails', v: 'Pending manager approval' },
  ];
  const webBlocked = myPerms != null && myPerms.webCheckInEnabled === false;

  return (
    <div className="space-y-4">
      {/* ═══ HERO ═══ */}
      <div className="relative overflow-hidden rounded-2xl px-6 py-5 text-white flex items-center gap-4 flex-wrap"
        style={{ background: 'linear-gradient(115deg, #3b5bdb 0%, #5b4bdf 45%, #7c3aed 100%)', boxShadow: '0 10px 30px rgba(79,70,229,.25)' }}>
        <div className="flex-1 min-w-[220px] relative z-10">
          <h2 className="text-xl font-extrabold tracking-tight m-0">Selfie Punch</h2>
          <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 mt-1 font-medium">
            <span>Attendance</span>
            <FiChevronRight className="w-3 h-3" />
            <span>Selfie punch</span>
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

      {/* ═══ CAPTURE PANEL + RULES ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-4">
        {/* capture panel */}
        <div className="thb-card overflow-hidden">
          <div className="px-5 py-4 border-b border-thb-border">
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Capture &amp; punch {todayPunchedIn ? 'out' : 'in'}</h3>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
              {MDAYS[now.getDay()]}, {today.slice(8)} {MONTHS[+today.slice(5, 7) - 1]} · General Shift 09:30 AM – 06:30 PM
            </p>
          </div>

          <div className="p-5 space-y-4">
            {/* chips row: network + location */}
            <div className="flex gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-[10px] bg-emerald-50 text-emerald-700 border border-emerald-100">
                <FiWifi className="w-3.5 h-3.5" /> Office Wi-Fi
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-[10px] bg-slate-50 text-thb-text-secondary border border-thb-border">
                <FiMapPin className="w-3.5 h-3.5" /> Location · office zone
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-[10px] bg-indigo-50 text-indigo-600 border border-indigo-100">
                <FiCamera className="w-3.5 h-3.5" /> Selfie · mandatory
              </span>
            </div>

            {/* camera viewport */}
            <div className="relative rounded-xl overflow-hidden border border-thb-border bg-slate-900 aspect-video grid place-items-center">
              <video ref={videoRef} playsInline muted className={`absolute inset-0 w-full h-full object-cover ${cameraState === 'on' ? '' : 'opacity-0'}`} />
              {captured && <img src={captured} alt="Selfie capture" className="absolute inset-0 w-full h-full object-cover" />}
              {cameraState !== 'on' && !captured && (
                <div className="text-center px-6 relative z-10">
                  <FiCamera className="w-10 h-10 mx-auto text-slate-500 mb-3" />
                  <b className="block text-white text-sm">{cameraState === 'denied' ? 'Camera access blocked' : 'No webcam found'}</b>
                  <p className="text-[11.5px] text-slate-400 mt-2 max-w-xs mx-auto">
                    {cameraState === 'denied'
                      ? 'Allow camera access in your browser settings, then click "Try again".'
                      : 'Check that the webcam isn\'t switched off or covered. If you use an external camera, plug it in — then click "Try again".'}
                  </p>
                </div>
              )}
              {cameraState === 'on' && (
                <div className="absolute top-2 left-2 inline-flex items-center gap-1.5 text-[10.5px] font-bold px-2 py-1 rounded-full bg-black/60 text-white">
                  <i className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" /> LIVE
                </div>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />

            {/* privacy note (prototype copy) */}
            <p className="text-[11px] text-thb-text-muted m-0 flex items-start gap-1.5">
              <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              Live capture only. Gallery and file uploads are disabled. The webcam turns off as soon as the photo is taken.
            </p>

            {/* blocked banner — admin has not enabled web punch for you */}
            {webBlocked && (
              <div className="rounded-[12px] border border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-3">
                <FiShield className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <b className="block text-[12.5px] text-amber-800">Web punch is not enabled for your account</b>
                  <span className="block text-[11px] text-amber-700 mt-0.5">
                    Your admin decides who can punch from the web — ask them to enable Web punch for you from Attendance → Configuration → Selfie &amp; Web Punch (Employee punch permissions). Meanwhile, please mark attendance using the office biometric device.
                  </span>
                </div>
              </div>
            )}

            {/* actions */}
            <div className="flex gap-2 flex-wrap">
              {cameraState === 'on' ? (
                <button onClick={onCaptureAndPunch} disabled={punching || webBlocked}
                  className="inline-flex items-center gap-2 text-white rounded-[11px] px-[18px] py-3 text-[13.5px] font-bold shadow-md hover:brightness-105 disabled:opacity-50 transition-all"
                  style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 4px 12px rgba(22,163,74,.35)' }}>
                  {punching ? 'Punching…' : <><FiCamera className="w-4 h-4" /> Capture &amp; punch {todayPunchedIn ? 'out' : 'in'}</>}
                </button>
              ) : cameraState === 'idle' ? (
                <button onClick={startCamera} disabled={webBlocked}
                  className="inline-flex items-center gap-2 text-white rounded-[11px] px-[18px] py-3 text-[13.5px] font-bold shadow-md hover:brightness-105 disabled:opacity-50 transition-all"
                  style={{ background: 'linear-gradient(135deg,#3b5bdb,#7c3aed)' }}>
                  <FiCamera className="w-4 h-4" /> Start camera
                </button>
              ) : (
                <button onClick={startCamera} disabled={webBlocked}
                  className="inline-flex items-center gap-2 rounded-[11px] px-4 py-3 text-[13.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 transition-colors disabled:opacity-50">
                  <FiRefreshCw className="w-4 h-4" /> Try again
                </button>
              )}
              <button onClick={onCaptureAndPunch} disabled={punching || webBlocked}
                className="inline-flex items-center gap-2 rounded-[11px] px-4 py-3 text-[13.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 hover:bg-indigo-50/50 transition-colors disabled:opacity-40"
                title="Presentation mode: simulate camera (prototype demo fallback)">
                <FiLogIn className="w-4 h-4" /> Simulate punch
              </button>
              {cameraState === 'on' && (
                <button onClick={stopCamera} className="inline-flex items-center gap-2 rounded-[11px] px-4 py-3 text-[13.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-red-200 hover:bg-red-50/50 transition-colors">
                  <FiX className="w-4 h-4" /> Stop camera
                </button>
              )}
            </div>

            <p className="text-[11px] text-thb-text-muted m-0">
              Last synced {now.toLocaleTimeString('en-IN', { hour12: true })}
            </p>
          </div>
        </div>

        {/* rules card */}
        <div className="thb-card overflow-hidden h-fit">
          <div className="px-5 py-4 border-b border-thb-border flex items-center gap-2">
            <FiShield className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Rules set by Tenant Admin</h3>
          </div>
          <div className="p-5">
            <div className="space-y-2.5">
              {RULES.map(r => (
                <div key={r.k} className="flex items-start gap-2.5 text-[12.5px]">
                  <span className="w-[86px] shrink-0 text-thb-text-muted font-semibold">{r.k}</span>
                  <b className="flex-1 text-thb-text-primary font-semibold">{r.v}</b>
                </div>
              ))}
            </div>
            <div className="mt-5 pt-4 border-t border-thb-border">
              <p className="text-[11px] text-thb-text-muted m-0 flex items-center gap-1.5">
                <FiClock className="w-3.5 h-3.5" /> Master reference photo — your selfies are matched against this photo.
              </p>
              <Link href="/my-profile" className="text-xs font-semibold text-emerald-700 hover:underline mt-2 inline-block">Update in profile →</Link>
            </div>
          </div>
        </div>
      </div>

      {/* ═══ RECENT WEB PUNCHES ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Recent web punches</h3>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Your last selfie / web punch events</p>
          </div>
          <FiClock className="w-4 h-4 text-thb-text-muted" />
        </div>
        <div>
          {lastPunches.length ? lastPunches.map((r, i) => {
            const dt = r.createdAt || r.timestamp || r.localDate || '';
            const d = new Date(dt);
            const valid = !isNaN(d.getTime());
            return (
              <div key={r.id || i} className="flex items-center gap-3 px-5 py-3 border-t border-slate-100 first:border-0">
                <span className={`w-8 h-8 rounded-[10px] grid place-items-center shrink-0 ${String(r.action).includes('out') ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
                  {String(r.action || '').toLowerCase().includes('out') ? <FiLogOut className="w-3.5 h-3.5" /> : <FiLogIn className="w-3.5 h-3.5" />}
                </span>
                <div className="flex-1 min-w-0">
                  <b className="block text-[13px] text-thb-text-primary">{r.action || 'checkin'} · {r.method || 'web'}</b>
                  <span className="text-[11px] text-thb-text-muted">{valid ? `${MDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}` : isoDate(String(dt))}</span>
                </div>
                <b className="font-mono text-[12px] text-thb-text-primary shrink-0">{valid ? fmtTimeHM(d) : '--:--'}</b>
              </div>
            );
          }) : (
            <div className="text-center py-10 text-sm text-thb-text-muted">
              <FiCamera className="inline w-5 h-5 mr-1.5 mb-1 text-thb-text-muted/60" />
              No web punches yet — capture a selfie above to create your first one.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
