'use client';

/**
 * QR SCANNER module — the gate punch console (2026-12-28 redesign, round 2).
 *
 * Assigned to gate personnel via Tenant Admin → RBAC (module key
 * 'qr-scanner'). Flow per scan:
 *   1. Camera (html5-qrcode, QR_CODE-only) decodes the pass. A synchronous
 *      ref-lock (flowLockRef) guards the whole scan pipeline, so the camera
 *      decoding the SAME QR at 10 fps can NEVER fire a second attempt while
 *      one is in flight (the millisecond re-scan flood is fixed at the
 *      root). The camera also STOPS the moment a flow resolves — invalid or
 *      valid — so a QR still held in front of the lens cannot re-trigger.
 *   2. VALIDATING stage — the pass is checked server-side (peek): only a
 *      QR the admin actually generated, that is not revoked / expired /
 *      punched-out, is valid.
 *   3. INVALID QR → the scanner CLOSES and a full block takes its place:
 *      "Invalid or Unrecognizable QR" + the exact reason + a Try Again
 *      button that re-opens the scanner for the next attempt.
 *   4. Valid + selfie required by the admin → the FULL-SCREEN selfie
 *      stage opens (its own screen). The FIRST punch captures the holder's
 *      selfie as the reference — nothing is compared on the first punch;
 *      every later punch is compared against it dynamically — a different
 *      face is rejected and the punch is NOT taken.
 *   5. Valid + selfie not required (or selfie captured) → the punch is
 *      taken atomically and the APPROVED block shows the pass details:
 *      holder name, reason, expiry (if the admin set one), punch limit
 *      (default 2 / admin-increased) and punches used.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Html5Qrcode,
  Html5QrcodeSupportedFormats,
  type QrcodeErrorCallback,
  type QrcodeSuccessCallback,
} from 'html5-qrcode';
import toast from 'react-hot-toast';
import {
  FiAperture, FiCamera, FiX, FiCheckCircle, FiRefreshCw, FiUser, FiLoader, FiAlertTriangle,
  FiShield, FiZap, FiActivity, FiClock, FiTag, FiRepeat, FiList,
} from 'react-icons/fi';
import { useAuthStore } from '@/store/authStore';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? sessionStorage.getItem('tb_token') || localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface PeekInfo {
  id?: string; holder?: string; purpose?: string; selfieRequired?: boolean;
  selfieMode?: 'capture_reference' | 'verify' | null;
  selfiePlan?: 'none' | 'capture_reference' | 'verify_first_punch' | null;
  nextScanRole?: string; scansLeft?: number; usedCount?: number; maxUses?: number;
  expiresSoon?: boolean; visitorName?: string | null;
}

interface ScanOutcome {
  purpose?: string; reason?: string | null; expiresAt?: string | null;
  scanRole?: string; message?: string; holder?: string | null;
  selfieVerified?: boolean; scansLeft?: number; usedCount?: number; maxUses?: number;
  manualCode?: string | null;
}

type Stage = 'scan' | 'validating' | 'selfie' | 'working';

/** The closed-scanner block: why this QR/punch was not taken. */
interface BlockedInfo {
  kind: 'invalid' | 'rejected';
  title: string;
  detail: string | null;
}

const ROLE_LABEL: Record<string, string> = {
  out: 'OUT punch', in: 'IN punch', entry: 'ENTRY punch', exit: 'EXIT punch', single: 'Punch',
};

const PURPOSE_LABEL: Record<string, string> = {
  short_permission: 'Hourly permission', visitor_pass: 'Visitor pass',
  gate_pass: 'Gate pass', temp_login: 'Temporary login',
};

export default function QrScannerPage() {
  const { user } = useAuthStore();
  const [qrCameraOn, setQrCameraOn] = useState(false);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [peek, setPeek] = useState<PeekInfo | null>(null);
  const [pendingScanned, setPendingScanned] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [log, setLog] = useState<{ at: string; text: string; ok: boolean }[]>([]);
  const [stage, setStage] = useState<Stage>('scan');
  const [blocked, setBlocked] = useState<BlockedInfo | null>(null);
  /* Synchronous flow lock — the SAME ref object in every closure (fresh or
   * stale), so repeat camera decodes of a held-up QR can never start a
   * second validation while one is running. */
  const flowLockRef = useRef(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const selfieVideoRef = useRef<HTMLVideoElement | null>(null);
  const selfieStreamRef = useRef<MediaStream | null>(null);
  const selfieCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const record = useCallback((text: string, ok: boolean) => {
    setLog(prev => [{ at: new Date().toLocaleTimeString(), text, ok }, ...prev].slice(0, 25));
  }, []);

  /* ── peek: the ONLY gate forward — a pass must be admin-generated AND
   * alive to get past "Validating…". Returns the reason on failure. ── */
  const doPeek = useCallback(async (scanned: string): Promise<{ info: PeekInfo } | { error: string }> => {
    try {
      const res = await fetch('/api/qr-pass/peek', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ scanned }),
      });
      const data = await res.json();
      if (!res.ok) {
        return { error: data.error || 'Invalid QR — validation failed' };
      }
      return { info: data as PeekInfo };
    } catch {
      return { error: 'Validation failed — network error, try again' };
    }
  }, []);

  /* ── selfie stage ── */
  const startSelfie = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      selfieStreamRef.current = stream;
      setStage('selfie');
      requestAnimationFrame(() => {
        if (selfieVideoRef.current) {
          selfieVideoRef.current.srcObject = stream;
          void selfieVideoRef.current.play().catch(() => null);
        }
      });
    } catch {
      toast.error('Selfie camera unavailable — this pass requires selfie proof');
      record('SELFIE CAMERA UNAVAILABLE', false);
      setStage('scan');
    }
  }, [record]);

  const stopSelfie = useCallback(() => {
    selfieStreamRef.current?.getTracks().forEach(t => t.stop());
    selfieStreamRef.current = null;
    setStage('scan');
    setPeek(null);
    setPendingScanned(null);
  }, []);

  const captureSelfie = useCallback((): string | null => {
    const video = selfieVideoRef.current;
    const canvas = selfieCanvasRef.current;
    if (!video || !canvas || !video.videoWidth) return null;
    const side = Math.min(video.videoWidth, video.videoHeight);
    const sx = (video.videoWidth - side) / 2;
    const sy = (video.videoHeight - side) / 2;
    canvas.width = 480; canvas.height = 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, sx, sy, side, side, 0, 0, 480, 480);
    return canvas.toDataURL('image/jpeg', 0.8);
  }, []);

  /* ── consume: the atomic punch ── */
  const consume = useCallback(async (scanned: string, selfieDataUrl?: string) => {
    setStage('working');
    setBusy(true);
    try {
      const geo = await new Promise<{ lat?: number; lng?: number }>(resolve => {
        if (!navigator.geolocation) return resolve({});
        navigator.geolocation.getCurrentPosition(
          p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
          () => resolve({}),
          { timeout: 4000 },
        );
      });
      const res = await fetch('/api/qr-pass/consume', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ scanned, ...geo, ...(selfieDataUrl ? { selfieDataUrl } : {}) }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message || 'Punch recorded');
        setOutcome(data);
        setStage('scan');
        record(`${data.holder || 'Holder'} — ${data.message}`, true);
      } else {
        toast.error(data.error || 'Punch rejected');
        // Punch NOT taken — the closed-scanner block shows why + Try Again.
        setBlocked({
          kind: 'rejected',
          title: 'Punch not taken',
          detail: data.error || 'Punch rejected',
        });
        setStage('scan');
        record(`REJECTED — ${data.error}`, false);
      }
      selfieStreamRef.current?.getTracks().forEach(t => t.stop());
      selfieStreamRef.current = null;
      setPeek(null);
      setPendingScanned(null);
    } catch {
      toast.error('Punch request failed');
      record('Punch request failed', false);
      setStage('scan');
      selfieStreamRef.current?.getTracks().forEach(t => t.stop());
      selfieStreamRef.current = null;
    } finally {
      setBusy(false);
    }
  }, [record]);

  /* ── camera lifecycle ── */
  const stopQrCamera = useCallback(async () => {
    try {
      await scannerRef.current?.stop();
      scannerRef.current?.clear();
    } catch { /* already stopped */ }
    scannerRef.current = null;
    setQrCameraOn(false);
  }, []);

  const startQrCamera = useCallback(async () => {
    try {
      // The camera card is conditionally rendered (the invalid-QR block
      // replaces it) — wait for #qr-scanner-box to be back in the DOM
      // before html5-qrcode grabs it (Try Again / Scan next pass race).
      for (let i = 0; i < 40; i++) {
        if (typeof document !== 'undefined' && document.getElementById('qr-scanner-box')) break;
        await new Promise(r => setTimeout(r, 25));
      }
      if (typeof document === 'undefined' || !document.getElementById('qr-scanner-box')) {
        throw new Error('Scanner box not ready');
      }
      const scanner = new Html5Qrcode('qr-scanner-box', {
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        verbose: false,
      });
      scannerRef.current = scanner;
      const onScan: QrcodeSuccessCallback = (decodedText: string) => {
        void handleScanRef.current?.(decodedText);
      };
      const onErr: QrcodeErrorCallback = () => { /* per-frame misses */ };
      await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 230, height: 230 } }, onScan, onErr);
      setQrCameraOn(true);
    } catch (e: unknown) {
      const name = e instanceof Error ? e.name : '';
      const msg = name === 'NotAllowedError'
        ? 'Camera permission denied — allow camera access for this site in the browser (address-bar icon) and try again'
        : name === 'NotFoundError'
          ? 'No camera found on this device — connect one or use manual entry below'
          : 'Camera unavailable — use manual entry below';
      toast.error(msg);
      record(`CAMERA START FAILED — ${name || msg}`, false);
      console.error('[qr-scanner] camera start failed', e);
    }
  }, []);

  /* Always-current scan handler for the running camera (html5-qrcode keeps
   * the callback it was started with; the ref makes sure that callback
   * reaches TODAY's handler, not a stale closure). */
  const handleScanRef = useRef<((code: string) => Promise<void>) | null>(null);

  /* ── scan pipeline: decode → VALIDATING → (selfie screen | punch) ── */
  const handleScan = useCallback(async (scanned: string) => {
    const code = (scanned || '').trim();
    if (!code) return;
    if (flowLockRef.current) return; // an attempt is already in flight
    flowLockRef.current = true;     // synchronous — beats every later frame
    setOutcome(null);
    setBlocked(null);
    setStage('validating');
    try {
      // brief hold so the guard sees the Validating state (network is fast)
      const [peeked] = await Promise.all([
        doPeek(code),
        new Promise<void>(r => setTimeout(r, 600)),
      ]);
      if ('error' in peeked) {
        /* INVALID / UNRECOGNIZABLE QR — close the scanner, show the block.
         * The camera is stopped, so the same QR held in front of the lens
         * cannot re-fire: one attempt, one block, one Try Again. */
        await stopQrCamera();
        record(`INVALID QR — ${peeked.error}`, false);
        setBlocked({
          kind: 'invalid',
          title: 'Invalid or Unrecognizable QR',
          detail: `${peeked.error} — this QR is not able to be validated. Scan again properly with a valid QR generated by the admin.`,
        });
        setStage('scan');
        return;
      }
      // VALID pass — stop the scanner (no background decodes during the
      // selfie stage / the punch), then take the flow forward.
      await stopQrCamera();
      const info = peeked.info;
      setPeek(info);
      setPendingScanned(code);
      if (info.selfieRequired) {
        await startSelfie();
      } else {
        await consume(code);
      }
    } finally {
      flowLockRef.current = false;
    }
  }, [doPeek, stopQrCamera, startSelfie, consume]);
  handleScanRef.current = handleScan;

  useEffect(() => () => {
    void stopQrCamera();
    selfieStreamRef.current?.getTracks().forEach(t => t.stop());
  }, [stopQrCamera]);

  /* Try Again (invalid / rejected) → re-open the scanner for the next attempt. */
  const tryAgain = useCallback(() => {
    setBlocked(null);
    void startQrCamera();
  }, [startQrCamera]);

  /* Scan next pass (approved) → back to a live scanner. */
  const scanNext = useCallback(() => {
    setOutcome(null);
    void startQrCamera();
  }, [startQrCamera]);

  const selfieHint = peek?.purpose === 'visitor_pass' || peek?.selfieMode === 'capture_reference'
    ? 'First punch — this selfie is stored as the reference verified on every later punch.'
    : peek?.selfiePlan === 'capture_reference'
      ? 'First punch — this selfie is stored as the reference verified on every later punch.'
      : peek?.selfiePlan === 'verify_first_punch'
        ? 'Look straight into the camera — verified live against the selfie captured at the first punch.'
        : 'Look straight into the camera.';

  const expiryLabel = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;

  /* ═══════════════════ FULL-SCREEN SELFIE STAGE ═══════════════════
   * Its own screen (not below the scanner): camera view, live scan-line,
   * punch N of M, the mode hint, capture / cancel. */
  if (stage === 'selfie' || (stage === 'working' && peek)) {
    const punchNo = Math.min((peek?.usedCount ?? 0) + 1, peek?.maxUses ?? 1);
    return (
      <div className="fixed inset-0 z-[90] overflow-y-auto bg-gradient-to-b from-slate-950 via-violet-950/60 to-slate-950">
        <div className="min-h-full flex items-center justify-center p-4 sm:p-8">
          <div className="w-full max-w-md">
            {/* header */}
            <div className="text-center mb-6">
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-violet-500/10 border border-violet-400/30 text-[11px] font-bold uppercase tracking-widest text-violet-300">
                <FiShield className="w-3.5 h-3.5" /> Secure punch verification
              </span>
              <h2 className="mt-3 text-2xl font-bold text-white">
                {peek?.holder || 'Holder'}
              </h2>
              <p className="mt-1 text-sm text-violet-200/80">
                {ROLE_LABEL[peek?.nextScanRole || 'single'] ?? 'Punch'}{' '}
                <span className="font-mono font-bold text-violet-300">{punchNo} / {peek?.maxUses ?? 1}</span>
                {' '}· pass {peek?.purpose?.replace('_', ' ')}
              </p>
            </div>

            {/* camera ring */}
            <div className="relative mx-auto w-64 h-64 sm:w-72 sm:h-72">
              <div className="absolute -inset-3 rounded-full bg-violet-500/20 blur-xl" aria-hidden="true" />
              <div className="relative w-full h-full rounded-full overflow-hidden border-4 border-violet-400/60 shadow-[0_0_60px_-15px_rgba(139,92,246,0.7)] bg-slate-900">
                <video
                  ref={selfieVideoRef}
                  className="w-full h-full object-cover"
                  autoPlay playsInline muted
                />
                {/* scan line */}
                <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-full">
                  <div className="absolute left-0 right-0 h-0.5 bg-gradient-to-r from-transparent via-violet-300 to-transparent animate-[selfie-scan_2.2s_ease-in-out_infinite]" />
                </div>
              </div>
              {/* corner ticks */}
              <span className="absolute -top-1 -left-1 w-6 h-6 border-t-4 border-l-4 border-violet-300 rounded-tl-xl" aria-hidden="true" />
              <span className="absolute -top-1 -right-1 w-6 h-6 border-t-4 border-r-4 border-violet-300 rounded-tr-xl" aria-hidden="true" />
              <span className="absolute -bottom-1 -left-1 w-6 h-6 border-b-4 border-l-4 border-violet-300 rounded-bl-xl" aria-hidden="true" />
              <span className="absolute -bottom-1 -right-1 w-6 h-6 border-b-4 border-r-4 border-violet-300 rounded-br-xl" aria-hidden="true" />
            </div>

            <p className="mt-6 text-center text-sm text-violet-100/90 leading-relaxed px-2">
              {selfieHint}
            </p>

            {/* actions */}
            <div className="mt-7 flex justify-center gap-3">
              <button
                onClick={() => {
                  const selfie = captureSelfie();
                  if (!selfie) { toast.error('Camera not ready — try again'); return; }
                  if (pendingScanned) void consume(pendingScanned, selfie);
                }}
                disabled={busy}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-gradient-to-r from-violet-600 to-fuchsia-600 text-white text-sm font-bold shadow-lg shadow-violet-900/50 hover:from-violet-500 hover:to-fuchsia-500 transition disabled:opacity-50"
              >
                {busy ? <FiLoader className="w-4 h-4 animate-spin" /> : <FiCamera className="w-4 h-4" />}
                {busy ? 'Verifying punch…' : 'Capture & punch'}
              </button>
              <button onClick={stopSelfie} disabled={busy}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-white/10 border border-white/20 text-slate-200 text-sm font-bold hover:bg-white/20 transition disabled:opacity-50">
                <FiX className="w-4 h-4" /> Cancel
              </button>
            </div>
            <canvas ref={selfieCanvasRef} className="hidden" />
            <style>{`@keyframes selfie-scan{0%,100%{top:12%}50%{top:86%}}`}</style>
          </div>
        </div>
      </div>
    );
  }

  /* ═══════════════════ SCANNER SCREEN ═══════════════════ */
  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="flex items-center gap-2 text-xl font-bold text-thb-text-primary mb-1">
        <FiAperture className="w-5 h-5 text-violet-600" /> QR Scanner
      </h1>
      <p className="text-sm text-thb-text-muted mb-4">
        Gate punch console{user?.email ? ` · ${user.email}` : ''} — only admin-generated QR passes
        validate here; every punch is verified server-side atomically.
      </p>

      {/* ══ Invalid-QR / rejected-punch block — IN PLACE OF the scanner ══
       * The scanner is closed whenever this shows; Try Again re-opens it. */}
      {blocked ? (
        <div className="rounded-2xl border border-rose-200 bg-gradient-to-br from-rose-50 via-white to-rose-50 p-6 mb-4 relative overflow-hidden">
          <div className="absolute -right-10 -top-10 w-40 h-40 rounded-full bg-rose-100/70 blur-2xl" aria-hidden="true" />
          <div className="relative flex flex-col items-center text-center">
            <span className="relative inline-grid place-items-center w-16 h-16 rounded-2xl bg-rose-100 shrink-0 mb-4">
              <span className="absolute inset-0 rounded-2xl bg-rose-300/30 animate-pulse" aria-hidden="true" />
              <FiAlertTriangle className="relative w-8 h-8 text-rose-600" />
            </span>
            <h3 className="text-lg font-extrabold text-rose-800 tracking-tight">
              {blocked.title}
            </h3>
            <p className="mt-2 text-sm text-rose-700 max-w-md leading-relaxed">
              This QR is not able to be validated — only QR passes generated by the admin can punch
              here. Scan again properly with a valid QR.
            </p>
            {blocked.detail && (
              <p className="mt-3 text-xs text-rose-700/90 bg-rose-100/80 border border-rose-200 rounded-xl px-3 py-2 max-w-lg break-words text-left">
                {blocked.detail}
              </p>
            )}
            <button
              onClick={tryAgain}
              className="mt-5 inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-bold shadow-lg shadow-rose-900/20 hover:bg-rose-500 hover:shadow-rose-900/30 transition"
            >
              <FiRefreshCw className="w-4 h-4" /> Try Again
            </button>
          </div>
        </div>
      ) : (
        /* ══ QR camera ══ */
        <div className="rounded-2xl border border-slate-200 bg-white p-4 mb-4">
          <div className="flex items-center justify-between mb-3">
            <span className="flex items-center gap-2 text-sm font-bold text-slate-700">
              <FiCamera className="w-4 h-4" /> Pass camera
            </span>
            {qrCameraOn ? (
              <button onClick={() => void stopQrCamera()}
                className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-rose-50 text-rose-600 border border-rose-200">
                <FiX className="w-3.5 h-3.5" /> Stop
              </button>
            ) : (
              <button onClick={() => void startQrCamera()}
                className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200">
                <FiCamera className="w-3.5 h-3.5" /> Start camera
              </button>
            )}
          </div>
          {/*
            FIX (2026-12-24 crash): html5-qrcode mounts its own <video> children
            directly into #qr-scanner-box via the DOM API; the library owns an
            ISOLATED leaf div and React never renders children into it.
          */}
          <div className="relative w-full min-h-52 rounded-xl overflow-hidden bg-slate-900">
            <div id="qr-scanner-box" className="w-full" />
            {!qrCameraOn && (
              <p className="absolute inset-0 z-10 grid place-items-center text-center bg-slate-900/95 text-xs text-slate-300 px-4 pointer-events-none">
                Camera off — or enter the token manually below.
              </p>
            )}
            {stage === 'validating' && (
              <div className="absolute inset-0 z-20 grid place-items-center bg-slate-950/80 backdrop-blur-sm">
                <div className="text-center">
                  <span className="relative inline-grid place-items-center">
                    <span className="absolute w-16 h-16 rounded-full bg-violet-500/30 animate-ping" aria-hidden="true" />
                    <FiZap className="relative w-8 h-8 text-violet-300 animate-pulse" />
                  </span>
                  <p className="mt-4 text-sm font-bold tracking-widest uppercase text-violet-200">
                    Validating<span className="animate-pulse">…</span>
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">Checking this QR against the admin-issued passes</p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ══ APPROVED block — the pass details after a taken punch ══ */}
      {outcome && (
        <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 via-white to-emerald-50 p-5 mb-4 relative overflow-hidden">
          <div className="absolute -right-10 -top-10 w-40 h-40 rounded-full bg-emerald-100/70 blur-2xl" aria-hidden="true" />
          <div className="relative flex items-start gap-3">
            <span className="relative inline-grid place-items-center w-11 h-11 rounded-2xl bg-emerald-100 shrink-0">
              <span className="absolute inset-0 rounded-2xl bg-emerald-300/30 animate-pulse" aria-hidden="true" />
              <FiCheckCircle className="relative w-6 h-6 text-emerald-600" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-extrabold text-emerald-800 tracking-tight">Punch approved</h3>
                {outcome.scanRole && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-200 text-[11px] font-bold uppercase tracking-wide text-emerald-700">
                    <FiActivity className="w-3 h-3" /> {ROLE_LABEL[outcome.scanRole] ?? outcome.scanRole}
                  </span>
                )}
                {outcome.selfieVerified && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-100 border border-violet-200 text-[11px] font-bold uppercase tracking-wide text-violet-700">
                    <FiShield className="w-3 h-3" /> Selfie verified
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm font-semibold text-emerald-900">{outcome.message}</p>

              {/* pass details grid */}
              <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
                {[
                  { icon: <FiUser className="w-3.5 h-3.5" />, label: 'Generated for', value: outcome.holder || '—' },
                  { icon: <FiTag className="w-3.5 h-3.5" />, label: 'Reason', value: outcome.reason || PURPOSE_LABEL[outcome.purpose || ''] || '—' },
                  {
                    icon: <FiRepeat className="w-3.5 h-3.5" />, label: 'Punch limit',
                    value: typeof outcome.maxUses === 'number'
                      ? `${outcome.maxUses} punch${outcome.maxUses === 1 ? '' : 'es'} ${outcome.maxUses === 2 ? '(default)' : '(admin-set)'}`
                      : '—',
                  },
                  {
                    icon: <FiList className="w-3.5 h-3.5" />, label: 'Punches used',
                    value: typeof outcome.usedCount === 'number' && typeof outcome.maxUses === 'number'
                      ? `${outcome.usedCount} of ${outcome.maxUses}${typeof outcome.scansLeft === 'number' ? ` · ${outcome.scansLeft} left` : ''}`
                      : '—',
                  },
                  {
                    icon: <FiClock className="w-3.5 h-3.5" />, label: 'Expiry',
                    value: expiryLabel(outcome.expiresAt) || 'No expiry set',
                  },
                  {
                    icon: <FiTag className="w-3.5 h-3.5" />, label: 'Pass code',
                    value: outcome.manualCode || '—',
                  },
                ].map(cell => (
                  <div key={cell.label} className="rounded-xl bg-white/80 border border-emerald-100 px-3 py-2 min-w-0">
                    <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-600/80">
                      {cell.icon} {cell.label}
                    </span>
                    <p className="mt-0.5 text-xs font-semibold text-emerald-900 break-words leading-snug">{cell.value}</p>
                  </div>
                ))}
              </div>

              <button
                onClick={scanNext}
                className="mt-4 inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold shadow-lg shadow-emerald-900/20 hover:bg-emerald-500 transition"
              >
                <FiRefreshCw className="w-4 h-4" /> Scan next pass
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual entry */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 mb-4">
        <span className="block text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">Manual token entry</span>
        <div className="flex gap-2">
          <input
            value={manual}
            onChange={e => setManual(e.target.value.toUpperCase())}
            placeholder="Ex. RTS8990"
            maxLength={12}
            className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono font-bold tracking-widest uppercase"
          />
          <button
            onClick={() => { void handleScan(manual); setManual(''); }}
            disabled={!manual.trim() || busy || stage !== 'scan' || flowLockRef.current}
            className="rounded-lg px-4 py-2 text-sm font-bold bg-violet-600 text-white disabled:opacity-50"
          >
            Verify
          </button>
        </div>
        {/* 2026-12-28: the manual entry accepts the UNIQUE code printed below
           * every generated QR (3 letters + 4 digits, ex. RTS8990) or the
           * full hrms://v1 token — for the camera-fails / damaged-print cases. */}
        <p className="mt-2 text-[11px] text-slate-400 leading-relaxed">
          Enter the unique code printed below the QR (3 letters + 4 digits) when the camera cannot
          scan it — it validates the same pass and stops working once the QR expires or its punches are used up.
        </p>
      </div>

      {/* Scan log */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
          <FiRefreshCw className="w-3.5 h-3.5" /> Punch log (latest 25)
        </span>
        {log.length === 0 ? (
          <p className="text-xs text-slate-400">No scans yet this session.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {log.map((l, i) => (
              <li key={i} className="py-1.5 flex gap-2 items-start text-xs">
                <span className="font-mono text-slate-400 mt-0.5">{l.at}</span>
                <span className={l.ok ? 'text-emerald-700' : 'text-rose-700 font-semibold'}>{l.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
