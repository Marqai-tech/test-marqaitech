'use client';

/**
 * SourceQrPanel — the QR side of a request, shared by the THREE request
 * surfaces (owner's scenarios 2026-12-24):
 *
 *   /attendance/permission  (sourceType 'hourly_permission', mode 'permission')
 *   /attendance/gatepass    (sourceType 'gatepass',           mode 'visitor')
 *   /attendance/requests    (own local panel — kept separate)
 *
 *  • Admin, post-approval: Generate QR with an OPTIONAL validity, right
 *    beside the row (per visitor for visitor gate passes). Leave the
 *    validity EMPTY = no time limit: the QR dies only after its punches
 *    (OUT + IN / entry + exit).
 *  • Employee: the QR appears beside their request — Show QR opens the
 *    ENLARGED lightbox (QrLightbox) with Download / Print (+ Share on the
 *    gate pass screen only), live countdown when a time limit exists,
 *    "expiring soon" alert (<10 min) + extension request with a reason;
 *    admins approve/reject extensions inline.
 */
import { Fragment, useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { FiAperture, FiCamera, FiClock } from 'react-icons/fi';
import QrLightbox from '@/components/attendance/QrLightbox';
import { passHasTimeLimit, type QrActionScreen } from '@/lib/qr-pass-source';

function getAuthHeaders() {
  const token = typeof window !== 'undefined'
    ? sessionStorage.getItem('tb_token') || localStorage.getItem('tb_token')
    : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

export interface QrPassLite {
  id: string;
  requestId?: string | null;
  purpose: string;
  issuedTo?: string | null;
  visitorName?: string | null;
  // 2026-12-28: unique manual entry code (3 letters + 4 digits, ex. RTS8990)
  manualCode?: string | null;
  selfieRequired: boolean;
  maxUses: number;
  usedCount: number;
  expiresAt: string | null;
  revokedAt?: string | null;
  extensionStatus?: string | null;
  extensionReason?: string | null;
  extensionMinutes?: number | null;
}

const SOURCE_KEY: Record<string, string> = {
  hourly_permission: 'permissionId',
  gatepass: 'gatepassId',
  attendance_request: 'requestId',
};

export default function SourceQrPanel({
  sourceId, sourceType, mode, isAdmin, passes, onRefresh,
}: {
  sourceId: string;
  sourceType: 'hourly_permission' | 'gatepass';
  mode: 'permission' | 'visitor';
  isAdmin: boolean;
  passes: QrPassLite[];
  onRefresh: () => void;
}) {
  const screen: QrActionScreen = sourceType === 'gatepass' ? 'gatepass' : 'permission';
  const [nowSec, setNowSec] = useState(Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const [genMinutes, setGenMinutes] = useState('');
  // 2026-12-28: how many punches the generated QR may record (default 2)
  const [genPunches, setGenPunches] = useState('2');
  const [genBusy, setGenBusy] = useState(false);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{ id: string; token: string; title: string; subtitle: string; selfie: boolean; manualCode: string | null } | null>(null);
  const [extReason, setExtReason] = useState<Record<string, string>>({});
  const [extBusy, setExtBusy] = useState(false);

  const generate = useCallback(async () => {
    setGenBusy(true);
    try {
      const res = await fetch('/api/qr-pass/issue-for-request', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({
          [SOURCE_KEY[sourceType]]: sourceId,
          validityMinutes: genMinutes ? Number(genMinutes) : undefined,
          punches: genPunches ? Number(genPunches) : undefined,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.exists
          ? 'A live QR already exists for this request'
          : mode === 'visitor'
            ? `Visitor QR passes issued (${(data.passes || []).length})`
            : 'Hourly permission QR issued — the employee can see it beside their request');
        onRefresh();
      } else {
        toast.error(data.error || 'Could not issue QR');
      }
    } catch { toast.error('Could not issue QR'); }
    finally { setGenBusy(false); }
  }, [sourceId, sourceType, mode, genMinutes, genPunches, onRefresh]);

  /* Show-QR: fetch a FRESH rotated token, then open the enlarged lightbox. */
  const showQr = useCallback(async (pass: QrPassLite) => {
    try {
      const res = await fetch(`/api/qr-pass/reissue?id=${encodeURIComponent(pass.id)}`, { headers: getAuthHeaders() });
      const data = await res.json();
      if (res.ok && data.token) {
        setTokens(prev => ({ ...prev, [pass.id]: data.token }));
        const title = pass.purpose === 'visitor_pass'
          ? `Visitor — ${pass.visitorName || pass.issuedTo || 'pass'}`
          : (pass.issuedTo || 'QR pass');
        const sub = pass.expiresAt
          ? `expires ${new Date(pass.expiresAt).toLocaleString()}`
          : 'no time limit — expires after both punches';
        // the manual entry code rides along (reissue backfills one for
        // passes issued before the manual-code feature)
        setLightbox({ id: pass.id, token: data.token, title, subtitle: sub, selfie: pass.selfieRequired, manualCode: data.manualCode || pass.manualCode || null });
        onRefresh();
      } else toast.error(data.error || 'Cannot show this QR');
    } catch { toast.error('Cannot show this QR'); }
  }, [onRefresh]);

  const requestExtension = useCallback(async (passId: string) => {
    const reason = (extReason[passId] || '').trim();
    if (!reason) return toast.error('Add a reason for the extension');
    setExtBusy(true);
    try {
      const res = await fetch('/api/qr-pass/extend', {
        method: 'POST', headers: getAuthHeaders(),
        body: JSON.stringify({ id: passId, reason }),
      });
      const data = await res.json();
      if (res.ok) { toast.success('Extension requested — an admin will review it'); onRefresh(); }
      else toast.error(data.error || 'Could not request extension');
    } catch { toast.error('Could not request extension'); }
    finally { setExtBusy(false); }
  }, [extReason, onRefresh]);

  const reviewExtension = useCallback(async (passId: string, action: 'approve' | 'reject', addMinutes?: number) => {
    setExtBusy(true);
    try {
      const res = await fetch('/api/qr-pass/extend', {
        method: 'PATCH', headers: getAuthHeaders(),
        body: JSON.stringify({ id: passId, action, ...(addMinutes ? { addMinutes } : {}) }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(action === 'approve' ? `Extended by ${data.addedMinutes} min` : 'Extension rejected');
        onRefresh();
      } else toast.error(data.error || 'Review failed');
    } catch { toast.error('Review failed'); }
    finally { setExtBusy(false); }
  }, [onRefresh]);

  if (passes.length === 0 && !isAdmin) return null;

  return (
    <div className="mt-2 rounded-xl border border-violet-200 bg-violet-50/60 p-3">
      {lightbox && (
        <QrLightbox
          open
          onClose={() => setLightbox(null)}
          token={lightbox.token}
          title={lightbox.title}
          subtitle={lightbox.subtitle}
          screen={screen}
          selfie={lightbox.selfie}
          manualCode={lightbox.manualCode}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-violet-700">
          <FiAperture className="w-3.5 h-3.5" /> QR Pass{mode === 'visitor' ? 'es' : ''}
        </span>
        {isAdmin && (
          <span className="flex items-center gap-1.5">
            <input
              type="number" min="5" max="720" value={genMinutes}
              onChange={e => setGenMinutes(e.target.value)}
              placeholder="validity (min) — empty = no time limit"
              className="w-52 px-2 py-1 rounded-lg border border-violet-200 text-[11px] font-mono bg-white"
            />
            <input
              type="number" min="1" max="10" value={genPunches}
              onChange={e => setGenPunches(e.target.value)}
              title="How many punches this QR may record (default 2 — first punch captures the selfie, later punches verify against it)"
              placeholder="punches"
              className="w-24 px-2 py-1 rounded-lg border border-violet-200 text-[11px] font-mono bg-white"
            />
            <button onClick={() => void generate()} disabled={genBusy}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-violet-600 text-white text-[11px] font-bold disabled:opacity-50">
              <FiAperture className="w-3 h-3" /> {genBusy ? 'Issuing…' : mode === 'visitor' ? 'Generate visitor QRs' : 'Generate QR'}
            </button>
          </span>
        )}
      </div>

      {passes.length === 0 && isAdmin && (
        <p className="text-[11px] text-violet-600/70">
          {mode === 'visitor'
            ? 'No visitor QRs yet — issue one QR per visitor (validity optional: empty = no time limit, expires after entry + exit punches).'
            : 'No QR yet — issue one beside this approved permission (validity optional: empty = no time limit, expires after OUT + IN punches).'}
        </p>
      )}

      {passes.map(p => {
        const timed = passHasTimeLimit(p);
        const expSec = timed ? Math.floor(Date.parse(p.expiresAt as string) / 1000) : 0;
        const left = expSec - nowSec;
        const dead = !!p.revokedAt || (timed && left <= 0);
        const spent = p.usedCount >= p.maxUses;
        const expiringSoon = timed && !dead && !spent && left <= 10 * 60;
        const tok = tokens[p.id];
        const passTitle = p.purpose === 'visitor_pass'
          ? `Visitor — ${p.visitorName || p.issuedTo || 'pass'}`
          : (p.issuedTo || 'QR pass');
        return (
          <div key={p.id} className="flex flex-wrap items-center gap-2.5 py-1.5 border-t border-violet-100 first:border-t-0">
            <div className="w-11 h-11 rounded-lg bg-white border border-violet-200 grid place-items-center overflow-hidden shrink-0">
              {dead || spent ? (
                <FiClock className="w-4 h-4 text-slate-300" />
              ) : tok ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/qr-pass/image?t=${encodeURIComponent(tok)}&s=44`}
                  alt="QR" className="w-10 h-10 cursor-zoom-in"
                  onClick={() => void showQr(p)} />
              ) : (
                <button aria-label="Show enlarged QR" onClick={() => void showQr(p)}
                  className="text-[9px] font-bold text-violet-600 leading-tight px-1">SHOW<br />QR</button>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-bold text-violet-800 truncate">
                {passTitle}
                {p.selfieRequired && (
                  <span className="ml-1.5 text-[9px] px-1 py-0.5 rounded bg-amber-100 text-amber-700 border border-amber-200 align-middle">
                    <FiCamera className="inline w-2.5 h-2.5 -mt-0.5" /> selfie
                  </span>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <p className="text-[10px] text-slate-500">
                  {p.revokedAt ? 'revoked'
                    : spent
                      ? `expired — all ${p.maxUses} punch(es) used (${p.usedCount}/${p.maxUses})`
                      : dead ? 'expired'
                      : timed
                        ? `expires in ${Math.floor(left / 60)}m ${left % 60}s · punches ${p.usedCount}/${p.maxUses}`
                        : `no time limit · punches ${p.usedCount}/${p.maxUses} · closes after ${p.maxUses === 1 ? 'the punch' : `punch ${p.maxUses}`}`}
                </p>
                {/* the manual entry code — clickable to copy */}
                {p.manualCode && (
                  <button
                    type="button"
                    title="Manual entry code — click to copy. Typed into the QR Scanner when the camera cannot read the QR."
                    onClick={() => { void navigator.clipboard?.writeText(p.manualCode as string).then(() => toast.success(`Code ${p.manualCode} copied`)).catch(() => toast.error('Could not copy')); }}
                    className="font-mono text-[10px] font-bold tracking-widest px-1.5 py-0.5 rounded border border-violet-200 bg-white text-violet-700 hover:bg-violet-50"
                  >
                    {p.manualCode}
                  </button>
                )}
              </div>
            </div>
            {!dead && !spent && (
              <button onClick={() => void showQr(p)}
                className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-lg bg-white text-violet-700 border border-violet-200">
                <FiAperture className="w-2.5 h-2.5" /> Show QR
              </button>
            )}

            {timed && expiringSoon && p.extensionStatus !== 'pending' && (
              <div className="w-full rounded-lg bg-amber-50 border border-amber-200 p-1.5">
                <p className="text-[10px] font-bold text-amber-800">
                  <FiClock className="inline w-2.5 h-2.5 -mt-0.5" /> About to expire — need more time?
                </p>
                <div className="flex gap-1.5 mt-1">
                  <input
                    value={extReason[p.id] || ''} onChange={e => setExtReason(prev => ({ ...prev, [p.id]: e.target.value }))}
                    placeholder="Reason for extension…"
                    className="flex-1 px-2 py-1 rounded-lg border border-amber-200 text-[10px] bg-white"
                  />
                  <button onClick={() => void requestExtension(p.id)} disabled={extBusy}
                    className="px-2 py-1 rounded-lg bg-amber-500 text-white text-[10px] font-bold disabled:opacity-50">Request</button>
                </div>
              </div>
            )}
            {p.extensionStatus === 'pending' && (
              <div className="w-full rounded-lg bg-sky-50 border border-sky-200 p-1.5">
                <p className="text-[10px] font-bold text-sky-800">
                  Extension requested{p.extensionReason ? ` — “${p.extensionReason}”` : ''}{p.extensionMinutes ? ` (${p.extensionMinutes} min)` : ''}
                </p>
                {isAdmin && (
                  <div className="flex gap-1.5 mt-1">
                    <button onClick={() => void reviewExtension(p.id, 'approve', genMinutes ? Number(genMinutes) : undefined)} disabled={extBusy}
                      className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-bold disabled:opacity-50">Approve{genMinutes ? ` +${genMinutes}m` : ' +30m'}</button>
                    <button onClick={() => void reviewExtension(p.id, 'reject')} disabled={extBusy}
                      className="px-2 py-1 rounded-lg bg-white border border-rose-200 text-rose-600 text-[10px] font-bold disabled:opacity-50">Reject</button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
