'use client';

/**
 * My QR Passes — the employee side of the QR stack.
 *
 *  - Temporary login QR: the 90-second auto-refreshing single-use code —
 *    scan it on the shared terminal / guard kiosk to log in for a scoped
 *    15-minute session (no passwords in the QR).
 *  - My gate passes / short permissions: the QR the security desk verifies
 *    at the turnstile (OUT on leaving, IN on return for gate passes).
 *
 * The QR images come from /api/qr-pass/image (SVG, quiet zone) using the
 * RAW token that the issue endpoints returned once — the server only
 * stores the SHA-256 hash, so this token is the only place it exists.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  FiClock, FiShield, FiRefreshCw, FiZap, FiLoader, FiTag,
} from 'react-icons/fi';
import { useAuthStore } from '@/store/authStore';

function getAuthHeaders() {
  const token = typeof window !== 'undefined' ? localStorage.getItem('tb_token') : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

interface PassRow {
  id: string; purpose: string; issuedTo?: string | null; maxUses: number; usedCount: number;
  expiresAt: string; lastUsedAt?: string | null; revokedAt?: string | null; createdAt: string;
  manualCode?: string | null;
}

const PURPOSE_META: Record<string, { label: string; icon: React.ReactNode; tone: string }> = {
  gate_pass: { label: 'Gate Pass', icon: <FiShield className="w-4 h-4" />, tone: 'cyan' },
  short_permission: { label: 'Hourly Permission', icon: <FiZap className="w-4 h-4" />, tone: 'emerald' },
  temp_login: { label: 'Temp Login', icon: <FiClock className="w-4 h-4" />, tone: 'violet' },
  visitor_pass: { label: 'Visitor Pass', icon: <FiShield className="w-4 h-4" />, tone: 'rose' },
};

const TONE_CLS: Record<string, string> = {
  cyan: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  violet: 'bg-violet-50 text-violet-700 border-violet-200',
  rose: 'bg-rose-50 text-rose-700 border-rose-200',
};

function fmtDT(v?: string | null) {
  if (!v) return '—';
  return new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function MyQrPassesPage() {
  const { user } = useAuthStore();
  const [passes, setPasses] = useState<PassRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tempToken, setTempToken] = useState<string | null>(null);
  const [tempExpiry, setTempExpiry] = useState<number>(0);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const rotateTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const tickTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchPasses = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/qr-pass', { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok) setPasses((data.passes || []).filter((p: PassRow) => p.purpose !== 'temp_login'));
      else toast.error(data.error || 'Failed to load passes');
    } catch { toast.error('Failed to load passes'); }
    finally { setLoading(false); }
  }, []);

  /* Temp-login QR rotation: fetch fresh 90 s pass; auto re-fetch when the
   * countdown drops below ~6 s (the QR visibly rotates, screenshots age out). */
  const fetchTempLogin = useCallback(async () => {
    try {
      const res = await fetch('/api/qr-pass/temp-login', { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok && data.token) {
        setTempToken(data.token);
        setTempExpiry(Math.floor(Date.parse(data.expiresAt) / 1000));
      } else {
        toast.error(data.error || 'Failed to issue login QR');
        setTempToken(null);
      }
    } catch { toast.error('Failed to issue login QR'); }
  }, []);

  useEffect(() => {
    void fetchPasses();
    void fetchTempLogin();
  }, [fetchPasses, fetchTempLogin]);

  useEffect(() => {
    tickTimer.current = setInterval(() => {
      setSecondsLeft(Math.max(0, tempExpiry - Math.floor(Date.now() / 1000)));
    }, 1000);
    return () => { if (tickTimer.current) clearInterval(tickTimer.current); };
  }, [tempExpiry]);

  useEffect(() => {
    rotateTimer.current = setInterval(() => {
      if (tempExpiry && Date.now() / 1000 > tempExpiry - 6) void fetchTempLogin();
    }, 1000);
    return () => { if (rotateTimer.current) clearInterval(rotateTimer.current); };
  }, [tempExpiry, fetchTempLogin]);

  const [tokens, setTokens] = useState<Record<string, string>>({});
  /* Live pass rows carry only the SHA-256 hash — the raw token exists
   * nowhere once issued. Clicking "Show QR" re-issues the pass (fresh token,
   * same holder/purpose) via /api/qr-pass/reissue and renders that. */
  const reissue = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/qr-pass/reissue?id=${encodeURIComponent(id)}`, { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok && data.token) {
        setTokens(prev => ({ ...prev, [id]: data.token }));
        toast.success('QR re-issued — fresh expiry window');
        void fetchPasses();
      } else {
        toast.error(data.error || 'Could not re-issue this pass');
      }
    } catch { toast.error('Could not re-issue this pass'); }
  }, [fetchPasses]);

  const qrSrc = tempToken ? `/api/qr-pass/image?t=${encodeURIComponent(tempToken)}&s=220` : null;

  return (
    <div className="max-w-4xl mx-auto">
      <h1 className="text-xl font-bold text-thb-text-primary mb-1">My QR Passes</h1>
      <p className="text-sm text-thb-text-muted mb-5">
        Gate passes, short permissions and your rotating temporary-login QR — verified and
        expired server-side at the scan.
      </p>

      {/* Rotating temp-login QR */}
      <div className="rounded-2xl border border-violet-200 bg-violet-50/60 p-5 mb-6 grid sm:grid-cols-[auto,1fr] gap-5 items-center">
        <div className="w-[248px] h-[248px] rounded-xl bg-white border border-violet-200 grid place-items-center relative overflow-hidden">
          {qrSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- SVG endpoint, not a static asset
            <img src={qrSrc} alt="Temporary login QR" className="w-[220px] h-[220px]" />
          ) : (
            <div className="text-violet-400 grid place-items-center">
              <FiLoader className="w-8 h-8 animate-spin" />
            </div>
          )}
        </div>
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-violet-800">
            <FiClock className="w-4 h-4" /> Temporary login QR
          </h2>
          <p className="text-xs text-violet-700/80 mt-1 leading-relaxed">
            Scan this on the shared terminal or guard kiosk to log in for a scoped 15-minute
            session. The code is single-use and refreshes every 90 seconds — a screenshot
            ages out in 90 s, and one scan consumes it forever.
          </p>
          <div className="mt-3 flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1.5 rounded-full bg-violet-100 text-violet-700 border border-violet-200 font-mono">
              {secondsLeft}s left
            </span>
            <button
              onClick={() => void fetchTempLogin()}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-white text-violet-700 border border-violet-200"
            >
              <FiRefreshCw className="w-3.5 h-3.5" /> Refresh now
            </button>
          </div>
          {user?.email && (
            <p className="text-[11px] text-violet-700/60 mt-2">
              Signed in as {user.email} — the kiosk session will carry your identity.
            </p>
          )}
        </div>
      </div>

      {/* My gate passes / short permissions */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="flex items-center gap-2 text-sm font-bold text-slate-700 mb-3">
          <FiShield className="w-4 h-4 text-cyan-600" /> My gate passes &amp; permissions
        </h2>
        {loading ? (
          <p className="text-xs text-slate-400">Loading…</p>
        ) : passes.length === 0 ? (
          <p className="text-xs text-slate-400">
            No QR passes issued to you yet. Approved gate passes and short permissions appear
            here — tap Show QR to display one at the turnstile.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {passes.map(p => {
              const meta = PURPOSE_META[p.purpose] || { label: p.purpose, icon: <FiShield className="w-4 h-4" />, tone: 'slate' };
              const dead = !!p.revokedAt || Date.now() > Date.parse(p.expiresAt);
              const spent = p.usedCount >= p.maxUses;
              const tok = tokens[p.id];
              return (
                <li key={p.id} className="py-3 flex items-center gap-4">
                  <div className="w-14 h-14 rounded-lg bg-white border border-slate-200 grid place-items-center overflow-hidden shrink-0">
                    {dead || spent || !tok ? (
                      <FiClock className="w-5 h-5 text-slate-300" />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element -- dynamic SVG QR endpoint
                      <img
                        src={`/api/qr-pass/image?t=${encodeURIComponent(tok)}&s=56`}
                        alt="pass QR"
                        className="w-12 h-12"
                        onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }}
                      />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2 py-0.5 rounded-full border ${TONE_CLS[meta.tone] || 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                      {meta.icon} {meta.label}
                    </span>
                    <p className="text-xs text-slate-500 mt-1">
                      Scans {p.usedCount}/{p.maxUses} · {p.revokedAt
                        ? `revoked ${fmtDT(p.revokedAt)}`
                        : `expires ${fmtDT(p.expiresAt)}`}
                    </p>
                    {/* 2026-12-28: the manual entry code — click to copy */}
                    {p.manualCode && (
                      <button
                        type="button"
                        title="Manual entry code — click to copy. Typed into the QR Scanner when the camera cannot read the QR."
                        onClick={() => { void navigator.clipboard?.writeText(p.manualCode as string).then(() => toast.success(`Code ${p.manualCode} copied`)).catch(() => toast.error('Could not copy')); }}
                        className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-[11px] font-bold tracking-widest px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                      >
                        <FiTag className="w-3 h-3 text-slate-400" /> {p.manualCode}
                      </button>
                    )}
                  </div>
                  {!dead && !spent && (
                    <button
                      onClick={() => void reissue(p.id)}
                      className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-cyan-50 text-cyan-700 border border-cyan-200"
                    >
                      <FiRefreshCw className="w-3.5 h-3.5" /> Show QR
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
