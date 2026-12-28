'use client';

/**
 * QrLightbox — the ENLARGED view of a QR pass (2026-12-24 request):
 * clicking "Show QR" (or the row thumbnail) opens the QR full-screen with
 * Download / Print buttons on EVERY surface, plus Share on the GATE PASS
 * screen only (other menus get download/print only).
 *
 * The QR renders large from the /api/qr-pass/image endpoint (SVG, up to
 * 1024 px). Download/Print/Share use a PNG rendered locally from that SVG
 * (canvas), so the file the user saves, prints and shares is a real image,
 * crisp at any size.
 */
import { useEffect, useState } from 'react';
import { FiDownload, FiPrinter, FiShare2, FiX, FiCamera, FiCopy } from 'react-icons/fi';
import toast from 'react-hot-toast';
import { qrActionOptions, type QrActionScreen } from '@/lib/qr-pass-source';

function getAuthHeaders() {
  const token = typeof window !== 'undefined'
    ? sessionStorage.getItem('tb_token') || localStorage.getItem('tb_token')
    : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

export default function QrLightbox({
  open, onClose, token, title, subtitle, screen, selfie, manualCode,
}: {
  open: boolean;
  onClose: () => void;
  token: string | null;
  title: string;
  subtitle?: string | null;
  screen: QrActionScreen;
  selfie?: boolean;
  manualCode?: string | null;
}) {
  const actions = qrActionOptions(screen);
  const [png, setPng] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const [sharing, setSharing] = useState(false);

  /* PNG used by Download / Print / Share — the SVG from the image
   * endpoint drawn onto a canvas at high resolution. */
  useEffect(() => {
    if (!open || !token) { setPng(null); setRendered(false); return; }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/qr-pass/image?t=${encodeURIComponent(token)}&s=864`, { headers: getAuthHeaders() });
        const svg = await res.text();
        if (!res.ok || !svg.startsWith('<svg')) throw new Error('render failed');
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        try {
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('draw failed'));
            img.src = url;
          });
          const canvas = document.createElement('canvas');
          canvas.width = 864; canvas.height = 864;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('no ctx');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, 864, 864);
          ctx.drawImage(img, 0, 0, 864, 864);
          if (!cancelled) { setPng(canvas.toDataURL('image/png', 0.95)); setRendered(true); }
        } finally {
          URL.revokeObjectURL(url);
        }
      } catch {
        if (!cancelled) { setPng(null); setRendered(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [open, token]);

  if (!open || !token) return null;

  /* Copy the manual entry code to the clipboard. */
  const copyCode = async () => {
    if (!manualCode) return;
    try {
      await navigator.clipboard.writeText(manualCode);
      toast.success(`Code ${manualCode} copied`);
    } catch {
      toast.error('Could not copy — note the code shown below the QR');
    }
  };

  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fileBase = (title || 'qr-pass').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'qr-pass';

  const download = () => {
    if (!png) return toast.error('QR not ready — try again');
    const a = document.createElement('a');
    a.href = png;
    a.download = `qr-pass-${fileBase}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast.success('QR downloaded');
  };

  const print = () => {
    if (!png) return toast.error('QR not ready — try again');
    const w = window.open('', '_blank', 'width=820,height=980');
    if (!w) return toast.error('Pop-up blocked — allow pop-ups for this site');
    w.document.write(`<!doctype html><html><head><title>QR pass — ${esc(title)}</title>
      <style>
        body { display:flex; align-items:center; justify-content:center; flex-direction:column; font-family:system-ui,sans-serif; }
        h1 { font-size:20px; color:#0f172a; margin:0 0 4px; }
        p { font-size:12px; color:#64748b; margin:0 0 14px; }
        img { width:620px; height:620px; }
        .codelabel { margin-top:18px; font-size:11px; font-weight:700; letter-spacing:2px; color:#9ca3af; text-transform:uppercase; }
        .code { margin-top:8px; font-family:monospace; font-size:34px; font-weight:800; letter-spacing:10px; color:#5b21b6; border:3px dashed #c4b5fd; border-radius:12px; padding:10px 26px; }
      </style></head><body>
      <h1>${esc(title)}</h1>
      ${subtitle ? `<p>${esc(subtitle)}</p>` : ''}
      <img src="${png}" alt="QR pass" />
      ${manualCode ? `<p class="codelabel">Manual entry code</p><div class="code">${esc(manualCode)}</div>` : ''}
      </body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  };

  const share = async () => {
    if (!png) return toast.error('QR not ready — try again');
    setSharing(true);
    try {
      const blob = await (await fetch(png)).blob();
      const file = new File([blob], `qr-pass-${fileBase}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: `QR pass — ${title}`,
          text: subtitle || 'Scan this QR pass at the gate.' + (manualCode ? ` Manual entry code: ${manualCode}.` : ''),
        });
        toast.success('Shared');
      } else {
        await navigator.clipboard.writeText(`hrms://v1/${token}`);
        toast.success('Web share unavailable here — QR link copied to clipboard instead');
      }
    } catch {
      toast.error('Share cancelled or failed');
    } finally { setSharing(false); }
  };

  return (
    <div
      className="fixed inset-0 z-[100] grid place-items-center bg-slate-900/70 p-4"
      role="dialog"
      aria-modal="true"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-white rounded-2xl shadow-2xl max-w-[92vw] w-[92vw] sm:w-[520px] p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-bold text-slate-800 truncate">{title}</h3>
            {subtitle && <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
          <button onClick={onClose} aria-label="Close enlarged QR"
            className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 shrink-0">
            <FiX className="w-5 h-5" />
          </button>
        </div>

        {/* the enlarged QR */}
        <div className="grid place-items-center bg-white rounded-xl border border-slate-200 p-3">
          {!rendered && <p className="text-[11px] text-slate-400 mb-2">Rendering QR…</p>}
          {rendered && (
            <img
              src={png ?? undefined}
              alt={`QR pass — ${title}`}
              className="w-[min(300px,64vw)] h-[min(300px,64vw)] sm:w-[420px] sm:h-[420px] rounded-xl"
            />
          )}
          {selfie && (
            <span className="mt-2 inline-flex items-center gap-1.5 text-[10px] px-2 py-1 rounded-full bg-amber-100 text-amber-700 border border-amber-200">
              <FiCamera className="w-3 h-3" /> Selfie proof required at the gate
            </span>
          )}
          {/* 2026-12-28: the UNIQUE manual entry code printed BELOW every
           * generated QR — 3 letters + 4 digits (ex. RTS8990). The guard
           * types it into the QR Scanner's "Manual token entry" field when
           * the camera cannot read the QR (glare, damaged print, technical
           * issues). Dead as soon as the QR is revoked / expired / fully
           * punched — it can never validate another pass. */}
          {manualCode && (
            <div className="mt-3 w-full rounded-xl border-2 border-dashed border-violet-300 bg-violet-50/60 px-4 py-2.5 flex items-center justify-between gap-3">
              <div className="text-left">
                <p className="text-[9px] font-bold uppercase tracking-widest text-violet-500">Manual entry code</p>
                <p className="font-mono text-2xl font-extrabold tracking-[0.28em] text-violet-800 leading-tight">{manualCode}</p>
              </div>
              <button onClick={() => void copyCode()}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-violet-200 text-violet-700 text-xs font-bold hover:bg-violet-50">
                <FiCopy className="w-3.5 h-3.5" /> Copy
              </button>
            </div>
          )}
          {manualCode && (
            <p className="mt-1.5 text-[10px] text-slate-400 text-center">
              Camera not reading the QR? Type this code into the QR Scanner’s manual entry.
            </p>
          )}
        </div>

        {/* actions — Share is exclusive to the gate pass screen */}
        <div className={`grid gap-2 mt-4 ${actions.share ? 'grid-cols-3' : 'grid-cols-2'}`}>
          <button onClick={download}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold">
            <FiDownload className="w-4 h-4" /> Download
          </button>
          <button onClick={print}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-bold">
            <FiPrinter className="w-4 h-4" /> Print
          </button>
          {actions.share && (
            <button onClick={() => void share()} disabled={sharing}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold disabled:opacity-50">
              <FiShare2 className="w-4 h-4" /> {sharing ? 'Sharing…' : 'Share QR'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
