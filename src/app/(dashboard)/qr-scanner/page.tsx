'use client';

/**
 * QR SCANNER module — the gate punch console (2026-12-28 redesign).
 *
 * Assigned to gate personnel via Tenant Admin → RBAC (module key
 * 'qr-scanner'). Flow per scan:
 *   1. Camera (html5-qrcode, QR_CODE-only) decodes the pass.
 *   2. VALIDATING stage — the pass is checked server-side (peek): only a
 *      QR the admin actually generated, that is not revoked / expired /
 *      punched-out, is valid. Anything else is rejected with the reason
 *      and NEVER opens the selfie screen (the old fake-validation bug).
 *   3. If the admin enabled mandatory selfie for QR punches, a FULL-SCREEN
 *      selfie stage opens (its own screen — not below the scanner). The
 *      FIRST punch captures the holder's selfie as the reference; every
 *      later punch is compared against it dynamically — a different face
 *      is rejected and the punch is NOT taken.
 *   4. CONSUME (one atomic guarded UPDATE) records the punch; when the
 *      admin-set punch count is reached the QR closes and can never punch
 *      again.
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
  FiShield, FiZap, FiActivity,
} from 'react-icons/fi';
import { useAuthStore } from '@/store/authStore';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? sessionStorage.getItem('tb_token') || localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface PeekInfo {
  id?: string; holder?: string; purpose?: string; selfieRequired?: boolean;
  selfieMode?: 'capture_reference' | 'verify' | null;
  selfiePlan?: 'none' | 'enrollment' | 'capture_reference' | 'verify_first_punch' | null;
  nextScanRole?: string; scansLeft?: number; usedCount?: number; maxUses?: number;
  expiresSoon?: boolean; visitorName?: string | null;
}

interface ScanOutcome {
  purpose?: string; scanRole?: string; message?: string; holder?: string | null;
  selfieVerified?: boolean; scansLeft?: number; usedCount?: number; maxUses?: number;
}

type Stage = 'scan' | 'validating' | 'selfie' | 'working';

const ROLE_LABEL: Record<string, string> = {
  out: 'OUT punch', in: 'IN punch', entry: 'ENTRY punch', exit: 'EXIT punch', single: 'Punch',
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
  const [reject, setReject] = useState<string | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const selfieVideoRef = useRef<HTMLVideoElement | null>(null);
  const selfieStreamRef = useRef<MediaStream | null>(null);
  const selfieCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const record = useCallback((text: string, ok: boolean) => {
    setLog(prev => [{ at: new Date().toLocaleTimeString(), text, ok }, ...prev].slice(0, 25));
  }, []);

  /* ── peek: the ONLY gate to the selfie screen — a pass must be
   * admin-generated AND alive to get past "Validating…". ── */
  const doPeek = useCallback(async (scanned: string): Promise<PeekInfo | null> => {
    try {
      const res = await fetch('/api/qr-pass/peek', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ scanned }),
      });
      const data = await res.json();
      if (!res.ok) {
        // INVALID QR — rejected up front; the selfie screen never opens.
        setReject(data.error || 'Invalid QR — validation failed');
        setStage('scan');
        toast.error(data.error || 'Invalid QR — validation failed');
        record(`INVALID QR — ${data.error}`, false);
        return null;
      }
      return data as PeekInfo;
    } catch {
      setReject('Validation failed — network error, try again');
      setStage('scan');
      toast.error('Validation failed — network error');
      return null;
    }
  }, [record]);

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
        setReject(data.error || 'Punch rejected');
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

  /* ── scan pipeline: decode → VALIDATING → (selfie screen | punch) ── */
  const handleScan = useCallback(async (scanned: string) => {
    if (busy || stage !== 'scan') return;
    const code = (scanned || '').trim();
    if (!code) return;
    setOutcome(null);
    setReject(null);
    setStage('validating');
    // brief hold so the guard sees the Validating state (network is fast)
    const [info] = await Promise.all([
      doPeek(code),
      new Promise<void>(r => setTimeout(r, 600)),
    ]);
    if (!info) return; // rejected — reason already shown
    setPeek(info);
    setPendingScanned(code);
    if (info.selfieRequired) {
      await startSelfie();
    } else {
      await consume(code);
    }
  }, [busy, stage, doPeek, startSelfie, consume]);

  const startQrCamera = useCallback(async () => {
    try {
      const scanner = new Html5Qrcode('qr-scanner-box', {
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        verbose: false,
      });
      scannerRef.current = scanner;
      const onScan: QrcodeSuccessCallback = (decodedText: string) => {
        void handleScan(decodedText);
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
  }, [handleScan]);

  const stopQrCamera = useCallback(async () => {
    try {
      await scannerRef.current?.stop();
      scannerRef.current?.clear();
    } catch { /* already stopped */ }
    scannerRef.current = null;
    setQrCameraOn(false);
  }, []);

  useEffect(() => () => {
    void stopQrCamera();
    selfieStreamRef.current?.getTracks().forEach(t => t.stop());
  }, [stopQrCamera]);

  const selfieHint = peek?.purpose === 'visitor_pass' || peek?.selfieMode === 'capture_reference'
    ? 'Look straight into the camera — this selfie becomes the reference verified on every later punch.'
    : peek?.selfiePlan === 'capture_reference'
      ? 'No enrolled face on file — this selfie is stored as the reference for every later punch.'
      : peek?.selfiePlan === 'verify_first_punch'
        ? 'Look straight into the camera — verified live against the selfie captured at the first punch.'
        : peek?.selfiePlan === 'enrollment'
          ? 'Look straight into the camera — verified against the enrolled face.'
          : 'Look straight into the camera.';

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

      {/* QR camera */}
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

      {/* Invalid-QR rejection banner — the reason, right on the console */}
      {reject && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 mb-4 flex items-start gap-3">
          <span className="grid place-items-center w-9 h-9 rounded-xl bg-rose-100 shrink-0">
            <FiAlertTriangle className="w-4.5 h-4.5 text-rose-600" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-bold text-rose-800">QR not validated</p>
            <p className="text-xs text-rose-700 mt-0.5 break-words">{reject}</p>
          </div>
          <button onClick={() => setReject(null)} aria-label="Dismiss"
            className="ml-auto p-1.5 rounded-lg hover:bg-rose-100 text-rose-500 shrink-0">
            <FiX className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Validated pass card — punch N of M */}
      {peek && (
        <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4 mb-4">
          <span className="flex items-center gap-2 text-sm font-bold text-violet-800">
            <FiCheckCircle className="w-4 h-4 text-emerald-500" /> QR validated — {peek.holder}
          </span>
          <p className="text-xs text-violet-700 mt-1">
            Purpose {peek.purpose} · punch <b>{Math.min((peek.usedCount ?? 0) + 1, peek.maxUses ?? 1)} of {peek.maxUses}</b> ({peek.nextScanRole})
            {' '}· {peek.scansLeft} punch(es) left after this
            {peek.selfieRequired ? ' · selfie verification required' : ''}
          </p>
        </div>
      )}

      {/* Manual entry */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 mb-4">
        <span className="block text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">Manual token entry</span>
        <div className="flex gap-2">
          <input
            value={manual}
            onChange={e => setManual(e.target.value)}
            placeholder="hrms://v1/…"
            className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono"
          />
          <button
            onClick={() => { void handleScan(manual); setManual(''); }}
            disabled={!manual.trim() || busy || stage !== 'scan'}
            className="rounded-lg px-4 py-2 text-sm font-bold bg-violet-600 text-white disabled:opacity-50"
          >
            Verify
          </button>
        </div>
      </div>

      {/* Outcome */}
      {outcome && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 mb-4">
          <span className="flex items-center gap-2 text-sm font-bold text-emerald-800">
            <FiCheckCircle className="w-4 h-4" /> {outcome.message}
          </span>
          <p className="text-xs text-emerald-700 mt-1">
            {outcome.holder || ''} · {outcome.scanRole ? `${outcome.scanRole.toUpperCase()} · ` : ''}
            {typeof outcome.usedCount === 'number' && typeof outcome.maxUses === 'number'
              ? `${outcome.usedCount}/${outcome.maxUses} punches used · ` : ''}
            {outcome.selfieVerified ? 'selfie verified · ' : ''}{outcome.scansLeft} punch(es) left
          </p>
        </div>
      )}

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
