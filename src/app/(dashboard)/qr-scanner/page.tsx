'use client';

/**
 * QR SCANNER module — the gate entry/exit console for the security desk.
 *
 * Assigned to gate personnel via Tenant Admin → RBAC (module key
 * 'qr-scanner'). Flow per scan:
 *   1. Camera (html5-qrcode, QR_CODE-only) decodes the pass.
 *   2. PEEK (read-only) shows the holder, scan number and whether a
 *      SELFIE is required for this pass.
 *   3. When required, the guard captures the holder's selfie (a second
 *      camera stage) — the entry scan stores it as the visitor's exit
 *      reference; the exit scan verifies the face against it. Employee
 *      permission QRs verify against the requester's enrolled face —
 *      shared QRs fail here.
 *   4. CONSUME (one atomic guarded UPDATE) records the scan; screenshots
 *      and double scans are rejected server-side.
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
  selfieVerified?: boolean; scansLeft?: number;
}

export default function QrScannerPage() {
  const { user } = useAuthStore();
  const [qrCameraOn, setQrCameraOn] = useState(false);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [peek, setPeek] = useState<PeekInfo | null>(null);
  const [pendingScanned, setPendingScanned] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [log, setLog] = useState<{ at: string; text: string; ok: boolean }[]>([]);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const selfieVideoRef = useRef<HTMLVideoElement | null>(null);
  const selfieStreamRef = useRef<MediaStream | null>(null);
  const selfieCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selfieOn, setSelfieOn] = useState(false);

  const record = useCallback((text: string, ok: boolean) => {
    setLog(prev => [{ at: new Date().toLocaleTimeString(), text, ok }, ...prev].slice(0, 25));
  }, []);

  /* ── peek: read-only requirement check ── */
  const doPeek = useCallback(async (scanned: string): Promise<PeekInfo | null> => {
    try {
      const res = await fetch('/api/qr-pass/peek', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ scanned }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || 'Invalid pass');
        record(`PEEK REJECTED — ${data.error}`, false);
        return null;
      }
      if (data.legacy) {
        setPeek({ holder: 'Legacy GP gate pass', selfieRequired: false });
        return { holder: 'Legacy GP gate pass', selfieRequired: false };
      }
      setPeek(data);
      return data as PeekInfo;
    } catch {
      toast.error('Peek failed');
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
      setSelfieOn(true);
      requestAnimationFrame(() => {
        if (selfieVideoRef.current) {
          selfieVideoRef.current.srcObject = stream;
          void selfieVideoRef.current.play().catch(() => null);
        }
      });
    } catch {
      toast.error('Selfie camera unavailable — this pass requires selfie proof');
      record('SELFIE CAMERA UNAVAILABLE', false);
    }
  }, [record]);

  const stopSelfie = useCallback(() => {
    selfieStreamRef.current?.getTracks().forEach(t => t.stop());
    selfieStreamRef.current = null;
    setSelfieOn(false);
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

  /* ── consume: the atomic scan ── */
  const consume = useCallback(async (scanned: string, selfieDataUrl?: string) => {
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
        toast.success(data.message || 'Scan accepted');
        setOutcome(data);
        record(`${data.holder || 'Holder'} — ${data.message}`, true);
      } else {
        toast.error(data.error || 'Scan rejected');
        record(`REJECTED — ${data.error}`, false);
      }
      stopSelfie();
    } catch {
      toast.error('Scan request failed');
      record('Scan request failed', false);
      stopSelfie();
    } finally {
      setBusy(false);
    }
  }, [record, stopSelfie]);

  /* ── scan pipeline: decode → peek → (selfie) → consume ── */
  const handleScan = useCallback(async (scanned: string) => {
    if (busy || selfieOn) return;
    setOutcome(null);
    setBusy(true);
    const info = await doPeek(scanned);
    setBusy(false);
    if (!info) return;
    setPendingScanned(scanned);
    if (info.selfieRequired) {
      await startSelfie();
    } else {
      await consume(scanned);
    }
  }, [busy, selfieOn, doPeek, startSelfie, consume]);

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
    ? 'Capture the VISITOR\'S face — it becomes the reference checked at their exit.'
    : peek?.selfiePlan === 'capture_reference'
      ? 'No enrolled face on file — capture the holder\'s face: it becomes the reference checked on their return punch.'
      : peek?.selfiePlan === 'verify_first_punch'
        ? 'Capture the holder\'s face — it is verified against the selfie captured at their first punch.'
        : peek?.selfiePlan === 'enrollment'
          ? 'Capture the holder\'s face — it is verified against their enrolled face.'
          : 'Capture the holder\'s face for verification.';

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="flex items-center gap-2 text-xl font-bold text-thb-text-primary mb-1">
        <FiAperture className="w-5 h-5 text-violet-600" /> QR Scanner
      </h1>
      <p className="text-sm text-thb-text-muted mb-4">
        Gate entry / exit console{user?.email ? ` · ${user.email}` : ''} — every scan is verified and
        expired server-side atomically; selfie proof is enforced when the pass requires it.
      </p>

      {/* QR camera */}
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
          directly into #qr-scanner-box via the DOM API. React used to render
          the "Camera off" placeholder <p> inside the SAME div, so the re-render
          after setQrCameraOn(true) asked React to remove that <p> from a node
          the library had restructured → "removeChild … not a child" crash.
          The library container now owns an ISOLATED leaf div; React renders
          the placeholder OUTSIDE it, so it only ever manages its own nodes.
        */}
        <div className="relative w-full min-h-52 rounded-xl overflow-hidden bg-slate-900">
          {/* library-owned — React never renders children into this node */}
          <div id="qr-scanner-box" className="w-full" />
          {!qrCameraOn && (
            <p className="absolute inset-0 z-10 grid place-items-center text-center bg-slate-900/95 text-xs text-slate-300 px-4 text-center pointer-events-none">
              Camera off — or enter the token manually below.
            </p>
          )}
        </div>
      </div>

      {/* Peek card — the QR was scanned and VALIDATED server-side. Stays
          visible through the selfie step (2026-12-24 re-do: the guard must
          see the pass info BEFORE capturing the selfie, not jump blind
          into selfie validation). */}
      {peek && (
        <div className="rounded-2xl border border-violet-200 bg-violet-50 p-4 mb-4">
          <span className="flex items-center gap-2 text-sm font-bold text-violet-800">
            <FiCheckCircle className="w-4 h-4 text-emerald-500" /> QR validated — {peek.holder}
          </span>
          <p className="text-xs text-violet-700 mt-1">
            Purpose {peek.purpose} · punch <b>{Math.min((peek.usedCount ?? 0) + 1, peek.maxUses ?? 1)} of {peek.maxUses}</b> ({peek.nextScanRole})
            {' '}· {peek.scansLeft} scan(s) left after this
            {peek.selfieRequired ? ` · selfie step required (${peek.nextScanRole} punch)` : ''}
          </p>
        </div>
      )}

      {/* Selfie stage — shown UNDER the validated pass card */}
      {selfieOn && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 mb-4">
          <span className="flex items-center gap-2 text-sm font-bold text-amber-800">
            <FiAlertTriangle className="w-4 h-4" /> Selfie step — {peek?.holder || 'holder'}
            {' '}· {peek?.nextScanRole} punch ({Math.min((peek?.usedCount ?? 0) + 1, peek?.maxUses ?? 1)}/{peek?.maxUses ?? 1})
          </span>
          <p className="text-xs text-amber-700 mt-1">{selfieHint}</p>
          <div className="mt-3 grid place-items-center">
            <video
              ref={selfieVideoRef}
              className="w-56 h-56 rounded-full object-cover border-4 border-amber-300 bg-slate-900"
              autoPlay playsInline muted
            />
            <canvas ref={selfieCanvasRef} className="hidden" />
          </div>
          <div className="mt-4 flex justify-center gap-2">
            <button
              onClick={() => {
                const selfie = captureSelfie();
                if (!selfie) { toast.error('Camera not ready — try again'); return; }
                if (pendingScanned) void consume(pendingScanned, selfie);
              }}
              disabled={busy}
              className="inline-flex items-center gap-1.5 text-sm font-bold px-4 py-2 rounded-lg bg-amber-500 text-white disabled:opacity-50"
            >
              {busy ? <FiLoader className="w-4 h-4 animate-spin" /> : <FiCamera className="w-4 h-4" />}
              {busy ? 'Verifying…' : 'Capture & verify'}
            </button>
            <button onClick={stopSelfie}
              className="inline-flex items-center gap-1.5 text-sm font-bold px-4 py-2 rounded-lg bg-white text-slate-600 border border-slate-200">
              <FiX className="w-4 h-4" /> Cancel
            </button>
          </div>
        </div>
      )}

      {/* Manual entry */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 mb-4">
        <span className="block text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">Manual token entry</span>
        <div className="flex gap-2">
          <input
            value={manual}
            onChange={e => setManual(e.target.value)}
            placeholder="hrms://v1/… or GP-…"
            className="flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono"
          />
          <button
            onClick={() => { void handleScan(manual); setManual(''); }}
            disabled={!manual.trim() || busy || selfieOn}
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
            {outcome.holder || ''} · {outcome.scanRole ? `${outcome.scanRole.toUpperCase()} scan · ` : ''}
            {outcome.selfieVerified ? 'selfie verified · ' : ''}{outcome.scansLeft} scan(s) left
          </p>
        </div>
      )}

      {/* Scan log */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
          <FiRefreshCw className="w-3.5 h-3.5" /> Scan log (latest 25)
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
