'use client';

/**
 * Gate QR Scan Console — security guard's phone / desk camera (html5-qrcode)
 *
 * Per the QR R&D: html5-qrcode (Apache-2.0) scans codes directly in the
 * browser on Android/iOS/desktop over HTTPS. formatsToSupport restricted
 * to QR_CODE only so scanning stays fast at the gate; camera + manual
 * token entry both feed /api/qr-pass/consume, which runs the one atomic
 * guarded UPDATE (blocks double-scans / screenshot sharing).
 *
 * Roles: security desk + admin roles (server-enforced).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Html5Qrcode,
  Html5QrcodeSupportedFormats,
  type QrcodeErrorCallback,
  type QrcodeSuccessCallback,
} from 'html5-qrcode';
import toast from 'react-hot-toast';
import { FiShield, FiCamera, FiX, FiCheckCircle, FiRefreshCw } from 'react-icons/fi';
import { useAuthStore } from '@/store/authStore';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface ScanResult {
  purpose?: string;
  message?: string;
  holder?: string | null;
  scansLeft?: number;
  usedCount?: number;
  maxUses?: number;
  expiresAt?: string;
  legacy?: boolean;
  gateScanEndpoint?: string;
}

const GUARD_ROLES = ['security', 'it_admin', 'admin', 'tenant_admin', 'ceo', 'super_admin', 'hr_admin'];

export default function GateScanConsolePage() {
  const { user } = useAuthStore();
  const allowed = GUARD_ROLES.includes(user?.role || '');
  const [cameraOn, setCameraOn] = useState(false);
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<ScanResult | null>(null);
  const [log, setLog] = useState<{ at: string; text: string; ok: boolean }[]>([]);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const record = useCallback((text: string, ok: boolean) => {
    setLog(prev => [{ at: new Date().toLocaleTimeString(), text, ok }, ...prev].slice(0, 25));
  }, []);

  const consume = useCallback(async (scanned: string) => {
    if (!scanned.trim() || busy) return;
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
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ scanned, scanType: 'out', ...geo }),
      });
      const data = await res.json();
      if (res.ok) {
        if (data.legacy) {
          // GP-… token → existing attendance gate-scan flow
          const res2 = await fetch(data.gateScanEndpoint, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ token: data.token, scanType: 'out' }),
          });
          const data2 = await res2.json();
          if (res2.ok) {
            toast.success(data2.message || 'Gate scan accepted');
            record(`GP pass — ${data2.message || 'accepted'}`, true);
          } else {
            toast.error(data2.error || 'Gate scan rejected');
            record(`GP pass REJECTED — ${data2.error}`, false);
          }
        } else {
          toast.success(data.message || 'Scan accepted');
          setLast(data);
          record(`${data.holder || 'Holder'} — ${data.message} (${data.scansLeft ?? 0} scan(s) left)`, true);
        }
      } else {
        toast.error(data.error || 'Scan rejected');
        record(`REJECTED — ${data.error}`, false);
      }
    } catch {
      toast.error('Scan request failed');
      record('Scan request failed', false);
    } finally {
      setBusy(false);
    }
  }, [busy, record]);

  const startCamera = useCallback(async () => {
    const el = boxRef.current;
    if (!el) return;
    try {
      const scanner = new Html5Qrcode('gate-scan-box', {
        formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
        verbose: false,
      });
      scannerRef.current = scanner;
      const onScan: QrcodeSuccessCallback = (decodedText: string) => {
        // Let the camera keep running for the next person; the guard taps
        // through each result.
        consume(decodedText);
      };
      const onErr: QrcodeErrorCallback = () => { /* per-frame decode misses — ignore */ };
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        onScan,
        onErr,
      );
      setCameraOn(true);
    } catch (e) {
      toast.error('Camera unavailable — use manual token entry below');
      console.error('[gate-scan] camera start failed', e);
    }
  }, [consume]);

  const stopCamera = useCallback(async () => {
    try {
      await scannerRef.current?.stop();
      scannerRef.current?.clear();
    } catch { /* already stopped */ }
    scannerRef.current = null;
    setCameraOn(false);
  }, []);

  useEffect(() => {
    return () => { void stopCamera(); };
  }, [stopCamera]);

  if (!allowed) {
    return (
      <div className="max-w-md mx-auto mt-16 p-6 rounded-2xl border border-slate-200 bg-white text-center">
        <FiShield className="w-8 h-8 mx-auto text-slate-400" />
        <h2 className="text-lg font-bold mt-3 text-slate-800">Security desk only</h2>
        <p className="text-sm text-slate-500 mt-1">
          The gate scan console is for the security desk and admin roles.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="flex items-center gap-2 text-xl font-bold text-thb-text-primary mb-1">
        <FiShield className="w-5 h-5 text-cyan-600" /> Gate QR Scan Console
      </h1>
      <p className="text-sm text-thb-text-muted mb-4">
        Scan the employee&apos;s QR pass with the gate camera — verification, expiry and single-use
        locking are enforced server-side atomically. Screenshot sharing and double scans are rejected.
      </p>

      {/* Camera scanner */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 mb-4">
        <div className="flex items-center justify-between mb-3">
          <span className="flex items-center gap-2 text-sm font-bold text-slate-700">
            <FiCamera className="w-4 h-4" /> Gate camera
          </span>
          {cameraOn ? (
            <button onClick={() => void stopCamera()}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-rose-50 text-rose-600 border border-rose-200">
              <FiX className="w-3.5 h-3.5" /> Stop camera
            </button>
          ) : (
            <button onClick={() => void startCamera()}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200">
              <FiCamera className="w-3.5 h-3.5" /> Start camera
            </button>
          )}
        </div>
        <div id="gate-scan-box" ref={boxRef} className="w-full min-h-56 rounded-xl overflow-hidden bg-slate-900 grid place-items-center">
          {!cameraOn && (
            <p className="text-xs text-slate-400 px-4 py-10 text-center">
              Camera off. Start the camera to scan a pass, or enter the token manually below.
            </p>
          )}
        </div>
      </div>

      {/* Manual entry (fallback when the printed code is damaged) */}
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
            onClick={() => { void consume(manual); setManual(''); }}
            disabled={!manual.trim() || busy}
            className="rounded-lg px-4 py-2 text-sm font-bold bg-cyan-600 text-white disabled:opacity-50"
          >
            Verify
          </button>
        </div>
      </div>

      {/* Last result */}
      {last && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 mb-4">
          <span className="flex items-center gap-2 text-sm font-bold text-emerald-800">
            <FiCheckCircle className="w-4 h-4" /> {last.message}
          </span>
          <p className="text-xs text-emerald-700 mt-1">
            Holder: {last.holder || '—'} · Scans left: {last.scansLeft} · Purpose: {last.purpose}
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
