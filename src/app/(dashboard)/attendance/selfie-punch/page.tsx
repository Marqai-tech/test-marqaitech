'use client';

/**
 * SELFIE PUNCH — Attendance module (employee self-service view) · v2 redesign
 *
 * A single focused flow instead of the old wall of cards:
 *   1. Status strip — Face training state (train → pending → approved) with
 *      a live clock and today's punch state, so the employee always knows
 *      where they stand.
 *   2. 270° FACE TRAINING (first time only) — camera-only wizard (front ·
 *      left · right), GPS captured with the training, save & send for admin
 *      approval. No upload option, ever.
 *   3. PUNCH CONSOLE (after approval) — big camera stage with a live
 *      location chip, one primary action ("Capture & punch in/out"). Every
 *      punch captures GPS + selfie dynamically: the software asks for
 *      location, validates against the admin's Geo Fence (Configuration →
 *      Geo Fencing) and stores image + GPS + time with the punch.
 *   4. Today + recent punches timeline.
 *
 * LIVES at /attendance/selfie-punch.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FiCamera, FiCalendar, FiChevronRight, FiRefreshCw, FiX, FiCheck,
  FiMapPin, FiShield, FiClock, FiLogIn, FiLogOut, FiInfo, FiNavigation,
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
  // One dedicated ref per <video> stage (wizard + punch console). The old
  // single shared videoRef made srcObject land on whichever element React
  // last mounted — after an enrollStatus re-render remounted the nodes, the
  // live stream ended up attached to a detached <video>, so the camera LED
  // was on but the visible block stayed black (face not displayed).
  const wizardVideoRef = useRef<HTMLVideoElement | null>(null);
  const consoleVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'on' | 'denied' | 'unavailable'>('idle');
  const [captured, setCaptured] = useState<string | null>(null);
  const [punching, setPunching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [lastGps, setLastGps] = useState<{ lat: number; lng: number; accuracy: number | null } | null>(null);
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

  /* ── Selfie Punch 270° enrollment (initial setup → admin approval) ── */
  // status: 'none' — no enrollment yet (show the 270° wizard);
  //         'pending' — submitted, waiting for admin approval;
  //         'approved' — face training done, selfie punch unlocked;
  //         'rejected' — admin rejected, show reason + re-train.
  const [enrollStatus, setEnrollStatus] = useState<'none' | 'pending' | 'approved' | 'rejected' | null>(null);
  const [enrollRejectReason, setEnrollRejectReason] = useState<string | null>(null);
  const [wizardStep, setWizardStep] = useState(0); // 0 front · 1 left · 2 right · 3 review
  const [wizardShots, setWizardShots] = useState<{ front: string | null; left: string | null; right: string | null }>({ front: null, left: null, right: null });
  const [wizardGps, setWizardGps] = useState<{ lat: number; lng: number; accuracy: number | null } | null>(null);
  const [submittingEnrollment, setSubmittingEnrollment] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => { if (streamRef.current) streamRef.current.getTracks().forEach(tr => tr.stop()); clearInterval(t); };
  }, []);

  const today = isoDate(now);

  /* Geolocation — captured dynamically for every punch (web + selfie):
   * the software asks for location access, gets the coordinates and sends
   * them with the punch for Geo Fence validation + storage. */
  const getPosition = (): Promise<{ lat: number; lng: number; accuracy: number | null } | null> =>
    new Promise(resolve => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy ?? null }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
      );
    });

  const loadRecent = useCallback(async () => {
    try {
      const [logRes, permRes, enrollRes] = await Promise.all([
        fetch('/api/attendance/punch-log?limit=10', { headers: authHeaders() }),
        fetch('/api/attendance/remote-permissions?me=1', { headers: authHeaders() }),
        fetch('/api/attendance/selfie-enrollment', { headers: authHeaders() }),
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
      // 270° enrollment status for the initial-setup wizard
      if (enrollRes.ok) {
        const data = await enrollRes.json();
        const me = data.me;
        if (me) {
          setEnrollStatus(String(me.status || 'pending') as 'pending' | 'approved' | 'rejected');
          if (String(me.status) === 'rejected') setEnrollRejectReason(me.rejectReason || null);
        } else {
          setEnrollStatus('none');
        }
      }
    } catch { /* non-fatal */ }
  }, [today]);

  useEffect(() => { loadRecent() }, [loadRecent]);

  /* ── camera ── */
  // Attach the live stream to every mounted <video> stage. Safe to call
  // repeatedly (re-assigning srcObject is a no-op for the same stream) and
  // after re-renders, so a remounted stage always shows the live picture.
  const attachStream = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    for (const ref of [wizardVideoRef, consoleVideoRef]) {
      const el = ref.current;
      if (el && el.srcObject !== stream) {
        el.srcObject = stream;
        el.play().catch(() => null); // autoplay is muted+playsInline → allowed
      }
    }
  }, []);

  // While the camera is on, re-attach whenever a stage (re)mounts —
  // covers the enrollStatus-driven re-renders that previously left the
  // visible stage without a srcObject (the "face not displayed" bug).
  useEffect(() => { attachStream() }, [attachStream, cameraState, enrollStatus, wizardStep]);

  const startCamera = async () => {
    setCameraState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } });
      streamRef.current = stream;
      setCameraState('on');
      // Attach AFTER the state flip so React has mounted the stage that
      // renders for cameraState === 'on'; the effect above re-attaches any
      // stage mounted later.
      attachStream();
      // Ensure at least one stage has real frames before capture is possible.
      const el = wizardVideoRef.current || consoleVideoRef.current;
      if (el) {
        await new Promise<void>(resolve => {
          if (el.readyState >= 1) return resolve();
          const onReady = () => { el.removeEventListener('loadedmetadata', onReady); resolve(); };
          el.addEventListener('loadedmetadata', onReady, { once: true });
          window.setTimeout(resolve, 2000); // don't hang forever
        });
      }
    } catch (e) {
      const name = (e as DOMException)?.name || '';
      setCameraState(name === 'NotAllowedError' ? 'denied' : 'unavailable');
    }
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) { streamRef.current.getTracks().forEach(tr => tr.stop()); streamRef.current = null; }
    for (const ref of [wizardVideoRef, consoleVideoRef]) {
      const el = ref.current;
      if (el) el.srcObject = null;
    }
    setCameraState('idle');
  }, []);

  const capture = () => {
    if (cameraState !== 'on') return null;
    // Prefer the stage that actually has live frames (videoWidth > 0) —
    // guards against capturing a still-empty <video> right after start.
    const stages = [wizardVideoRef.current, consoleVideoRef.current].filter(Boolean) as HTMLVideoElement[];
    const video = stages.find(v => v.videoWidth > 0) || stages[0];
    if (!video || !canvasRef.current) return null;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  };

  /* ── 270° enrollment wizard ── */
  const VIEWS = [
    { key: 'front' as const, title: 'Front face', hint: 'Look straight into the camera — neutral expression, good light.' },
    { key: 'left' as const, title: 'Left side (90°)', hint: 'Slowly turn your head to your right so the camera sees your left cheek.' },
    { key: 'right' as const, title: 'Right side (90°)', hint: 'Slowly turn your head to your left so the camera sees your right cheek.' },
  ];

  // Ask for location access once when the wizard opens (captured along with
  // the training views, shown to the admin on the approval card).
  const askLocation = async () => {
    const pos = await getPosition();
    if (pos) setWizardGps(pos);
  };

  const captureWizardShot = () => {
    const shot = capture();
    if (!shot) { toast.error('Camera is not ready — click "Start camera" first'); return; }
    const view = VIEWS[wizardStep].key;
    setWizardShots(s => ({ ...s, [view]: shot }));
    stopCamera();
    if (wizardStep < 2) setWizardStep(wizardStep + 1);
    else setWizardStep(3);
  };

  const submitEnrollment = async () => {
    if (!wizardShots.front || !wizardShots.left || !wizardShots.right) {
      toast.error('Capture all three views (front, left, right) before saving');
      return;
    }
    setSubmittingEnrollment(true);
    try {
      const res = await fetch('/api/attendance/selfie-enrollment', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          frontImage: wizardShots.front,
          leftImage: wizardShots.left,
          rightImage: wizardShots.right,
          gps: wizardGps || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ? String(data.error).slice(0, 200) : 'Submission failed');
        return;
      }
      toast.success('Face training submitted — waiting for admin approval');
      setEnrollStatus('pending');
      setWizardStep(0);
      setWizardShots({ front: null, left: null, right: null });
    } catch {
      toast.error('Submission failed');
    } finally {
      setSubmittingEnrollment(false);
    }
  };

  const punch = async (selfieData: string | null) => {
    const empId = user?.employee?.id;
    if (!empId) {
      toast.error('Punch needs your employee record — reload or contact HR');
      return;
    }
    // Selfie Punch prerequisite: face training must be approved before a
    // selfie can be validated (no upload option — camera capture only).
    if (selfieData && enrollStatus !== 'approved') {
      toast.error('Complete your 270° face training and get admin approval first — the punch selfie is matched against it.');
      return;
    }
    // Geo location is captured WITH the punch (web + selfie alike) — the
    // software fetches it dynamically and the endpoint validates it against
    // the configured Geo Fence.
    setLocating(true);
    const punchGps = await getPosition();
    setLastGps(punchGps);
    setLocating(false);
    if (!punchGps) {
      toast.error('Location access is required — enable location and try again. The punch is validated against the office fence.');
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
          utcTimestamp: new Date().toISOString(),
          method: 'web',
          notes: selfieData ? 'Selfie punch' : undefined,
          // Punch Configuration: flag a captured selfie so the API's
          // selfieRequired='mandatory' gate can verify it; the image itself
          // travels as selfieData for face comparison + storage (≤1MB).
          selfieVerified: Boolean(selfieData),
          selfieData: selfieData || undefined,
          // Geo-location captured along with the selfie — validated against
          // the office geofence radius by the punch endpoint.
          gps: { lat: punchGps.lat, lng: punchGps.lng, accuracy: punchGps.accuracy ?? undefined },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        // Remote/web punch is gated by the admin's per-employee punch
        // configuration (webCheckInEnabled / selfieRequired / Geo Fencing) —
        // surface the API's own guidance instead of a generic error
        // (prototype: "If a check fails → Pending manager approval").
        toast.error(data.error ? String(data.error).slice(0, 240) : 'Punch failed — use the office biometric device or contact your administrator');
        return;
      }
      toast.success(`${todayPunchedIn ? 'Punched out' : 'Punched in'}${selfieData ? ' · selfie verified' : ''} · GPS ${punchGps.lat.toFixed(3)}, ${punchGps.lng.toFixed(3)}`);
      setTodayPunchedIn(!todayPunchedIn);
      setCaptured(selfieData);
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
  const webBlocked = myPerms != null && myPerms.webCheckInEnabled === false;

  /* training progress for the status strip */
  const trainState: { label: string; tone: string; dot: string; icon: React.ReactNode } =
    enrollStatus === 'approved' ? { label: 'Face training approved', tone: 'text-emerald-700 bg-emerald-50 border-emerald-100', dot: 'bg-emerald-500', icon: <FiCheck className="w-3.5 h-3.5" /> }
    : enrollStatus === 'pending' ? { label: 'Training awaiting admin approval', tone: 'text-amber-700 bg-amber-50 border-amber-100', dot: 'bg-amber-500 animate-pulse', icon: <FiClock className="w-3.5 h-3.5" /> }
    : enrollStatus === 'rejected' ? { label: 'Training rejected — retrain needed', tone: 'text-red-700 bg-red-50 border-red-100', dot: 'bg-red-500', icon: <FiX className="w-3.5 h-3.5" /> }
    : { label: 'Face training required — first time setup', tone: 'text-violet-700 bg-violet-50 border-violet-100', dot: 'bg-violet-500 animate-pulse', icon: <FiCamera className="w-3.5 h-3.5" /> };

  return (
    <div className="space-y-4">

      {/* ═══ 1 · STATUS STRIP ═══ */}
      <div className="thb-card overflow-hidden" style={{ background: 'linear-gradient(120deg, #4f46e5 0%, #7c3aed 55%, #a855f7 100%)', border: 'none' }}>
        <div className="px-5 py-4 flex items-center gap-4 flex-wrap text-white">
          <div className="flex items-center gap-3 flex-1 min-w-[240px]">
            <span className="w-11 h-11 rounded-[14px] grid place-items-center bg-white/15 border border-white/20 backdrop-blur-sm shrink-0">
              <FiCamera className="w-5 h-5" />
            </span>
            <div>
              <h2 className="text-lg font-extrabold tracking-tight m-0">Selfie Punch</h2>
              <div className="flex items-center gap-1.5 text-[11.5px] opacity-80 font-medium">
                <span>Attendance</span><FiChevronRight className="w-3 h-3" /><span>Selfie punch</span>
                <span className="mx-1 opacity-40">·</span><span>{fmtDay(today)}</span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-2 bg-white/12 border border-white/20 rounded-full px-3 py-2 text-[12px] font-bold backdrop-blur-sm">
              <i className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {now.toLocaleTimeString('en-IN', { hour12: true })}
            </span>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-[11.5px] font-bold ${trainState.tone}`}>
              {trainState.icon} {trainState.label}
            </span>
            <Link href="/attendance/my-calendar"
              className="inline-flex items-center gap-1.5 bg-white/12 border border-white/20 rounded-full px-3 py-2 text-[12px] font-bold backdrop-blur-sm hover:bg-white/25 transition-colors">
              <FiCalendar className="w-3.5 h-3.5" /> My calendar
            </Link>
          </div>
        </div>
        {/* thin progress rail: train → approve → punch */}
        <div className="flex items-center h-[5px]">
          {['Train face', 'Admin approval', 'Selfie punch live'].map((s, i) => {
            const done = (enrollStatus === 'approved' && i < 2) || (enrollStatus === 'pending' && i === 0);
            return <div key={s} className={`flex-1 h-full ${done ? 'bg-emerald-300' : 'bg-white/15'}`} title={s} />;
          })}
        </div>
      </div>

      {/* ═══ 2 · 270° FACE TRAINING (first time) ═══ */}
      {(enrollStatus === null || enrollStatus === 'none' || enrollStatus === 'rejected') && (
        <div className="thb-card overflow-hidden" style={{ borderColor: 'rgba(124,58,237,.35)', boxShadow: '0 6px 24px rgba(124,58,237,.14)' }}>
          <div className="px-5 py-4 border-b border-thb-border flex items-center gap-3 flex-wrap">
            <span className="w-10 h-10 rounded-[12px] grid place-items-center text-white shrink-0" style={{ background: 'linear-gradient(135deg,#7c3aed,#a855f7)' }}>
              <FiCamera className="w-4.5 h-4.5" />
            </span>
            <div className="flex-1 min-w-[220px]">
              <h3 className="text-sm font-bold text-thb-text-primary m-0">360° Face training — one-time setup</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
                Capture a 270° view of your face (front · left · right) — <b>camera only, no uploads</b> — then save &amp; send it for admin approval.
                Every punch selfie is validated against this training.
              </p>
            </div>
            {enrollStatus === 'rejected' && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1.5 rounded-full bg-red-50 text-red-700 border border-red-100">
                <FiX className="w-3.5 h-3.5" /> Rejected — retrain
              </span>
            )}
          </div>
          {enrollStatus === 'rejected' && enrollRejectReason && (
            <div className="px-5 pt-3">
              <div className="rounded-[10px] border border-red-100 bg-red-50 px-3.5 py-2 text-[11.5px] text-red-700">
                <b>Admin reason:</b> {enrollRejectReason}
              </div>
            </div>
          )}
          <div className="p-5">
            {/* step rail */}
            <div className="flex items-center gap-2 mb-4">
              {['Front', 'Left', 'Right', 'Send'].map((label, i) => (
                <div key={label} className="flex items-center gap-2 flex-1">
                  <span className={`w-7 h-7 rounded-full grid place-items-center text-[11px] font-extrabold shrink-0 transition-colors ${wizardStep === i ? 'bg-violet-600 text-white ring-4 ring-violet-100' : wizardStep > i ? 'bg-emerald-500 text-white' : 'bg-slate-100 text-slate-500'}`}>
                    {wizardStep > i ? <FiCheck className="w-3.5 h-3.5" /> : i + 1}
                  </span>
                  {i < 3 && <span className={`h-[3px] flex-1 rounded-full ${wizardStep > i ? 'bg-emerald-400' : 'bg-slate-100'}`} />}
                  <span className={`text-[10.5px] font-bold ${wizardStep === i ? 'text-violet-600' : 'text-thb-text-muted'}`}>{label}</span>
                </div>
              ))}
            </div>

            {wizardStep < 3 ? (
              <div className="grid grid-cols-1 md:grid-cols-[210px_1fr] gap-4 items-start">
                {/* captured views */}
                <div className="space-y-2">
                  {VIEWS.map((v, i) => (
                    <button key={v.key} onClick={() => wizardShots[v.key] || i === wizardStep ? setWizardStep(i) : null}
                      className={`w-full text-left rounded-[12px] border overflow-hidden transition-all ${wizardStep === i ? 'border-violet-400 ring-2 ring-violet-100' : 'border-thb-border hover:border-violet-200'} ${wizardShots[v.key] ? '' : 'bg-slate-50'}`}>
                      {wizardShots[v.key]
                        ? <img src={wizardShots[v.key]!} alt={v.title} className="w-full h-[76px] object-cover" />
                        : <div className="h-[76px] grid place-items-center text-[10.5px] text-thb-text-muted font-semibold">{i < wizardStep ? 'Tap to retake' : 'Not captured'}</div>}
                      <div className="px-2 py-1.5 text-[10px] font-bold text-thb-text-muted uppercase tracking-wide flex items-center gap-1">
                        {wizardShots[v.key] && <FiCheck className="w-3 h-3 text-emerald-500" />} {v.title}
                      </div>
                    </button>
                  ))}
                  {wizardGps && (
                    <p className="text-[10.5px] text-thb-text-muted m-0 flex items-center gap-1.5">
                      <FiMapPin className="w-3 h-3 text-emerald-500" /> {wizardGps.lat.toFixed(4)}, {wizardGps.lng.toFixed(4)} (±{Math.round(wizardGps.accuracy ?? 0)}m)
                    </p>
                  )}
                </div>

                {/* live capture */}
                <div>
                  <b className="block text-[13.5px] text-thb-text-primary">{VIEWS[wizardStep].title}</b>
                  <span className="block text-[12px] text-thb-text-muted mt-0.5 mb-2.5">{VIEWS[wizardStep].hint}</span>
                  <div className="relative rounded-2xl overflow-hidden border border-thb-border bg-slate-900 aspect-video grid place-items-center mb-3">
                    <video ref={wizardVideoRef} playsInline muted className={`absolute inset-0 w-full h-full object-cover ${cameraState === 'on' ? '' : 'opacity-0'}`} />
                    {cameraState !== 'on' && (
                      <div className="text-center px-6 relative z-10">
                        <span className="w-12 h-12 rounded-full grid place-items-center bg-slate-800 mx-auto mb-2.5">
                          <FiCamera className="w-5 h-5 text-slate-300" />
                        </span>
                        <b className="block text-white text-[13px]">{cameraState === 'denied' ? 'Camera access blocked' : 'Camera is off'}</b>
                        <span className="text-[11.5px] text-slate-400">{cameraState === 'denied' ? 'Allow camera access in browser settings, then try again.' : 'Click "Start camera" to capture this view'}</span>
                      </div>
                    )}
                    {cameraState === 'on' && (
                      <>
                        <div className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 text-[10.5px] font-bold px-2.5 py-1 rounded-full bg-black/60 text-white">
                          <i className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" /> LIVE
                        </div>
                        <div className="absolute inset-0 pointer-events-none grid place-items-center">
                          <div className={`w-[44%] h-[72%] rounded-[50%] border-2 border-white/70 border-dashed ${wizardStep === 0 ? '' : 'opacity-40'}`} />
                        </div>
                      </>
                    )}
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    {cameraState === 'on' ? (
                      <button onClick={captureWizardShot}
                        className="inline-flex items-center gap-2 text-white rounded-xl px-5 py-2.5 text-[12.5px] font-bold shadow-lg hover:scale-[1.02] active:scale-95 transition-transform"
                        style={{ background: 'linear-gradient(135deg,#7c3aed,#a855f7)', boxShadow: '0 6px 16px rgba(124,58,237,.35)' }}>
                        <FiCamera className="w-4 h-4" /> Capture {VIEWS[wizardStep].title.toLowerCase()}
                      </button>
                    ) : (
                      <button onClick={async () => { await startCamera(); if (!wizardGps) askLocation(); }}
                        className="inline-flex items-center gap-2 text-white rounded-xl px-5 py-2.5 text-[12.5px] font-bold shadow-lg hover:scale-[1.02] active:scale-95 transition-transform"
                        style={{ background: 'linear-gradient(135deg,#4f46e5,#7c3aed)', boxShadow: '0 6px 16px rgba(79,70,229,.35)' }}>
                        <FiCamera className="w-4 h-4" /> Start camera
                      </button>
                    )}
                    {wizardShots[VIEWS[wizardStep].key] && cameraState !== 'on' && (
                      <button onClick={() => setWizardStep(Math.min(wizardStep + 1, 3))}
                        className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-[12.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-violet-200 transition-colors">
                        Next view →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* step 4 — review & submit */
              <div>
                <b className="block text-[13.5px] text-thb-text-primary mb-3">Review your 270° training &amp; send for approval</b>
                <div className="grid grid-cols-3 gap-3 mb-4">
                  {VIEWS.map(v => (
                    <div key={v.key} className="rounded-[12px] border border-thb-border overflow-hidden group relative">
                      {wizardShots[v.key] && <img src={wizardShots[v.key]!} alt={v.title} className="w-full h-[120px] object-cover" />}
                      <div className="px-2 py-1.5 text-[10px] font-bold text-thb-text-muted uppercase tracking-wide bg-slate-50">{v.title}</div>
                      <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full grid place-items-center bg-emerald-500 text-white shadow">
                        <FiCheck className="w-3 h-3" />
                      </span>
                    </div>
                  ))}
                </div>
                <div className="flex gap-2 flex-wrap">
                  <button onClick={() => setWizardStep(2)}
                    className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-[12.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-violet-200 transition-colors">
                    <FiRefreshCw className="w-4 h-4" /> Retake
                  </button>
                  <button onClick={submitEnrollment} disabled={submittingEnrollment}
                    className="inline-flex items-center gap-2 text-white rounded-xl px-5 py-2.5 text-[12.5px] font-bold shadow-lg hover:scale-[1.02] active:scale-95 disabled:opacity-50 transition-all"
                    style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 6px 16px rgba(22,163,74,.4)' }}>
                    <FiShield className="w-4 h-4" /> {submittingEnrollment ? 'Sending…' : 'Save & send for approval'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* pending-approval banner */}
      {enrollStatus === 'pending' && (
        <div className="thb-card px-5 py-4 flex items-center gap-3 flex-wrap" style={{ borderColor: 'rgba(245,158,11,.4)', background: 'linear-gradient(90deg,#fffbeb,white)' }}>
          <span className="w-10 h-10 rounded-[12px] grid place-items-center bg-amber-100 text-amber-600 shrink-0"><FiClock className="w-4.5 h-4.5" /></span>
          <div className="flex-1 min-w-[220px]">
            <b className="block text-[13px] text-thb-text-primary">Face training sent — waiting for admin approval</b>
            <span className="block text-[11.5px] text-thb-text-muted mt-0.5">
              Your 270° reference views are saved. Once your tenant admin approves them, selfie punch unlocks below.
            </span>
          </div>
          <button onClick={loadRecent} className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[12px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-amber-200 transition-colors">
            <FiRefreshCw className="w-3.5 h-3.5" /> Refresh status
          </button>
        </div>
      )}

      {/* approved banner */}
      {enrollStatus === 'approved' && (
        <div className="thb-card px-5 py-3.5 flex items-center gap-3 flex-wrap" style={{ borderColor: 'rgba(16,185,129,.4)', background: 'linear-gradient(90deg,#ecfdf5,white)' }}>
          <span className="w-10 h-10 rounded-[12px] grid place-items-center bg-emerald-100 text-emerald-600 shrink-0"><FiCheck className="w-4.5 h-4.5" /></span>
          <div className="flex-1 min-w-[220px]">
            <b className="block text-[13px] text-thb-text-primary">Face training approved — selfie punch is live</b>
            <span className="block text-[11.5px] text-thb-text-muted mt-0.5">
              Punch below: the selfie is matched against your enrolled views and GPS is validated against the office Geo Fence.
            </span>
          </div>
        </div>
      )}

      {/* ═══ 3 · PUNCH CONSOLE ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.45fr_1fr] gap-4">
        <div className="thb-card overflow-hidden">
          <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Punch console — {todayPunchedIn ? 'punch out' : 'punch in'}</h3>
              <p className="text-xs text-thb-text-muted mt-0.5 mb-0">
                {MDAYS[now.getDay()]}, {fmtDay(today)} · selfie + GPS captured live with every punch
              </p>
            </div>
            <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1.5 rounded-full ${todayPunchedIn ? 'bg-amber-50 text-amber-700 border border-amber-100' : 'bg-emerald-50 text-emerald-700 border border-emerald-100'}`}>
              {todayPunchedIn ? <><FiLogOut className="w-3.5 h-3.5" /> Checked in · next is OUT</> : <><FiLogIn className="w-3.5 h-3.5" /> Not punched yet today</>}
            </span>
          </div>

          <div className="p-5 space-y-4">
            {/* live chips */}
            <div className="flex gap-2 flex-wrap">
              <span className={`inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-full transition-colors ${lastGps ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-slate-50 text-thb-text-secondary border border-thb-border'}`}>
                <FiNavigation className={`w-3.5 h-3.5 ${locating ? 'animate-pulse' : ''}`} />
                {locating ? 'Locating…' : lastGps ? `GPS ${lastGps.lat.toFixed(4)}, ${lastGps.lng.toFixed(4)} ±${Math.round(lastGps.accuracy ?? 0)}m` : 'GPS captured at punch time'}
              </span>
              <span className={`inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-full ${enrollStatus === 'approved' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-amber-50 text-amber-700 border border-amber-100'}`}>
                <FiShield className="w-3.5 h-3.5" /> {enrollStatus === 'approved' ? 'Face verified vs training' : 'Train face first'}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-full bg-violet-50 text-violet-700 border border-violet-100">
                <FiMapPin className="w-3.5 h-3.5" /> Geo Fence validated
              </span>
            </div>

            {/* camera stage */}
            <div className="relative rounded-2xl overflow-hidden border border-thb-border bg-slate-900 aspect-video grid place-items-center">
              <video ref={consoleVideoRef} playsInline muted className={`absolute inset-0 w-full h-full object-cover ${cameraState === 'on' ? '' : 'opacity-0'}`} />
              {captured && <img src={captured} alt="Selfie capture" className="absolute inset-0 w-full h-full object-cover" />}
              {cameraState !== 'on' && !captured && (
                <div className="text-center px-6 relative z-10">
                  <span className="w-14 h-14 rounded-full grid place-items-center bg-slate-800 mx-auto mb-3">
                    <FiCamera className="w-6 h-6 text-slate-300" />
                  </span>
                  <b className="block text-white text-sm">{cameraState === 'denied' ? 'Camera access blocked' : 'No webcam found'}</b>
                  <p className="text-[11.5px] text-slate-400 mt-2 max-w-xs mx-auto">
                    {cameraState === 'denied'
                      ? 'Allow camera access in your browser settings, then click "Try again".'
                      : 'Check that the webcam isn\'t switched off or covered. If you use an external camera, plug it in — then click "Try again".'}
                  </p>
                </div>
              )}
              {cameraState === 'on' && (
                <>
                  <div className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 text-[10.5px] font-bold px-2.5 py-1 rounded-full bg-black/60 text-white">
                    <i className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" /> LIVE
                  </div>
                  <div className="absolute inset-0 pointer-events-none grid place-items-center">
                    <div className="w-[42%] h-[70%] rounded-[50%] border-2 border-white/60 border-dashed" />
                  </div>
                </>
              )}
            </div>
            <canvas ref={canvasRef} className="hidden" />

            <p className="text-[11px] text-thb-text-muted m-0 flex items-start gap-1.5">
              <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              Live capture only — gallery and file uploads are disabled. The webcam turns off as soon as the photo is taken.
            </p>

            {webBlocked && (
              <div className="rounded-[12px] border border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-3">
                <FiShield className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <b className="block text-[12.5px] text-amber-800">Web punch is not enabled for your account</b>
                  <span className="block text-[11px] text-amber-700 mt-0.5">
                    Your admin decides who can punch from the web — ask them to enable Web punch for you from Attendance → Configuration. Meanwhile, please mark attendance using the office biometric device.
                  </span>
                </div>
              </div>
            )}

            {/* actions */}
            <div className="flex gap-2 flex-wrap">
              {cameraState === 'on' ? (
                <button onClick={onCaptureAndPunch} disabled={punching || locating || webBlocked}
                  className="inline-flex items-center gap-2 text-white rounded-2xl px-6 py-3.5 text-[14px] font-extrabold shadow-lg hover:scale-[1.02] active:scale-95 disabled:opacity-50 transition-all"
                  style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', boxShadow: '0 8px 20px rgba(22,163,74,.4)' }}>
                  {punching ? 'Punching…' : <><FiCamera className="w-4.5 h-4.5" /> Capture &amp; punch {todayPunchedIn ? 'out' : 'in'}</>}
                </button>
              ) : cameraState === 'idle' ? (
                <button onClick={startCamera} disabled={webBlocked}
                  className="inline-flex items-center gap-2 text-white rounded-2xl px-6 py-3.5 text-[14px] font-extrabold shadow-lg hover:scale-[1.02] active:scale-95 disabled:opacity-50 transition-all"
                  style={{ background: 'linear-gradient(135deg,#4f46e5,#7c3aed)', boxShadow: '0 8px 20px rgba(79,70,229,.4)' }}>
                  <FiCamera className="w-4.5 h-4.5" /> Start camera
                </button>
              ) : (
                <button onClick={startCamera} disabled={webBlocked}
                  className="inline-flex items-center gap-2 rounded-2xl px-5 py-3.5 text-[14px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 transition-colors disabled:opacity-50">
                  <FiRefreshCw className="w-4 h-4" /> Try again
                </button>
              )}
              <button onClick={onCaptureAndPunch} disabled={punching || webBlocked}
                className="inline-flex items-center gap-2 rounded-2xl px-5 py-3.5 text-[13.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 hover:bg-indigo-50/50 transition-colors disabled:opacity-40"
                title="Presentation mode: simulate camera (prototype demo fallback)">
                <FiLogIn className="w-4 h-4" /> Simulate punch
              </button>
              {cameraState === 'on' && (
                <button onClick={stopCamera} className="inline-flex items-center gap-2 rounded-2xl px-5 py-3.5 text-[13.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-red-200 hover:bg-red-50/50 transition-colors">
                  <FiX className="w-4 h-4" /> Stop camera
                </button>
              )}
            </div>

            <p className="text-[11px] text-thb-text-muted m-0">Last synced {now.toLocaleTimeString('en-IN', { hour12: true })}</p>
          </div>
        </div>

        {/* how it works / rules */}
        <div className="thb-card overflow-hidden h-fit">
          <div className="px-5 py-4 border-b border-thb-border flex items-center gap-2">
            <FiShield className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-bold text-thb-text-primary m-0">How this punch is validated</h3>
          </div>
          <div className="p-5 space-y-3">
            {[
              { n: 1, t: 'Face match', d: 'The captured selfie is compared against your approved 270° training — mismatch blocks the punch.' },
              { n: 2, t: 'Geo Fence radius', d: 'GPS is captured with the punch and checked against the office fence (Configuration → Geo Fencing). Outside the radius → punch not recorded.' },
              { n: 3, t: 'Stored evidence', d: 'Selfie image (≤1MB) + GPS coordinates + date & time are stored and visible to your tenant admin.' },
            ].map(s => (
              <div key={s.n} className="flex gap-3 items-start">
                <span className="w-6 h-6 rounded-full grid place-items-center text-[11px] font-extrabold text-white shrink-0" style={{ background: 'linear-gradient(135deg,#4f46e5,#7c3aed)' }}>{s.n}</span>
                <div>
                  <b className="block text-[12.5px] text-thb-text-primary">{s.t}</b>
                  <span className="block text-[11px] text-thb-text-muted mt-0.5 leading-relaxed">{s.d}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ═══ 4 · RECENT PUNCHES TIMELINE ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Recent punches</h3>
            <p className="text-xs text-thb-text-muted mt-0.5 mb-0">Your last selfie / web punch events with GPS</p>
          </div>
          <button onClick={loadRecent} className="inline-flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-[11.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-indigo-200 transition-colors">
            <FiRefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>
        <div>
          {lastPunches.length ? lastPunches.map((r, i) => {
            const dt = r.createdAt || r.timestamp || r.localDate || '';
            const d = new Date(dt);
            const valid = !isNaN(d.getTime());
            return (
              <div key={r.id || i} className="flex items-center gap-3 px-5 py-3 border-t border-slate-100 first:border-0 hover:bg-slate-50/60 transition-colors">
                <span className={`w-9 h-9 rounded-[11px] grid place-items-center shrink-0 ${String(r.action).includes('out') ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
                  {String(r.action || '').toLowerCase().includes('out') ? <FiLogOut className="w-4 h-4" /> : <FiLogIn className="w-4 h-4" />}
                </span>
                <div className="flex-1 min-w-0">
                  <b className="block text-[13px] text-thb-text-primary capitalize">{String(r.action || 'checkin').replace('_', ' ')} · {r.method || 'web'}</b>
                  <span className="text-[11px] text-thb-text-muted">{valid ? `${MDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}` : isoDate(String(dt))}</span>
                </div>
                <b className="font-mono text-[12.5px] text-thb-text-primary shrink-0">{valid ? fmtTimeHM(d) : '--:--'}</b>
              </div>
            );
          }) : (
            <div className="text-center py-10 text-sm text-thb-text-muted">
              <FiCamera className="inline w-5 h-5 mr-1.5 mb-1 text-thb-text-muted/60" />
              No punches yet — capture a selfie above to create your first one.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
