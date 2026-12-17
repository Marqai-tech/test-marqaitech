'use client';

/**
 * GEO FENCING — Attendance → Configuration (tenant-admin).
 *
 * The dynamic fence source for WEB + SELFIE punches. Every web/selfie punch:
 *   - captures GPS live at punch time,
 *   - is validated against the fences configured here (inside the radius →
 *     punch recorded; outside → rejected with the distance),
 *   - no fence configured at all → punches are rejected until one is added.
 *
 * UI: a visual canvas-style editor (the fence circle is drawn to scale on a
 * lat/lng grid) + list of fences with create / edit / activate / delete.
 * LIVES at /attendance/geo-fencing. API: /api/attendance/geofence.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FiMapPin, FiPlus, FiCheck, FiX, FiEdit2, FiTrash2, FiRefreshCw,
  FiShield, FiInfo, FiCrosshair, FiCircle, FiAlertTriangle,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { getToken } from '@/lib/token-storage';

type Fence = {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  isActive: boolean;
  branch?: { name?: string; city?: string } | null;
  updatedAt?: string;
};

function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

const DEG = 111320; // meters per degree of latitude (for scale drawing)

export default function GeoFencingPage() {
  const [fences, setFences] = useState<Fence[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  /* editor state */
  const [editing, setEditing] = useState<Fence | null>(null);            // null = closed, 'new' handled via mode
  const [mode, setMode] = useState<'closed' | 'new' | 'edit'>('closed');
  const [form, setForm] = useState({ name: '', centerLat: '', centerLng: '', radiusMeters: '200' });
  const [locating, setLocating] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/attendance/geofence', { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setFences((data.geofences || []).map((f: Record<string, unknown>) => ({
          ...f,
          centerLat: Number(f.centerLat),
          centerLng: Number(f.centerLng),
          radiusMeters: Number(f.radiusMeters),
          isActive: f.isActive !== false,
        })));
      }
    } catch { /* non-fatal */ }
    setLoading(false);
  }, []);

  useEffect(() => { load() }, [load]);

  const openNew = () => {
    setMode('new'); setEditing(null);
    setForm({ name: '', centerLat: '', centerLng: '', radiusMeters: '200' });
  };
  const openEdit = (f: Fence) => {
    setMode('edit'); setEditing(f);
    setForm({
      name: f.name,
      centerLat: String(f.centerLat),
      centerLng: String(f.centerLng),
      radiusMeters: String(f.radiusMeters),
    });
  };
  const closeEditor = () => { setMode('closed'); setEditing(null); };

  /* "use my current location" — fills the center with the admin's GPS */
  const useMyLocation = async () => {
    setLocating(true);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 12000 });
      });
      setForm(f => ({ ...f, centerLat: pos.coords.latitude.toFixed(6), centerLng: pos.coords.longitude.toFixed(6) }));
      toast.success(`Center set to your location (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}) — walk to the office center and press again to pin it precisely.`);
    } catch {
      toast.error('Could not read your location — allow location access or type the coordinates.');
    } finally {
      setLocating(false);
    }
  };

  const save = async () => {
    const name = form.name.trim();
    const lat = Number(form.centerLat);
    const lng = Number(form.centerLng);
    const radius = Number(form.radiusMeters);
    if (!name) { toast.error('Give the fence a name (e.g. "Bangalore HQ")'); return; }
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) { toast.error('Set a valid center — use "Use my location" at the office center or type coordinates'); return; }
    if (!Number.isFinite(radius) || radius < 20 || radius > 50000) { toast.error('Radius must be between 20 m and 50,000 m'); return; }

    setBusy('save');
    try {
      const res = await fetch(mode === 'edit' && editing ? `/api/attendance/geofence/${editing.id}` : '/api/attendance/geofence', {
        method: mode === 'edit' && editing ? 'PATCH' : 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ name, centerLat: lat, centerLng: lng, radiusMeters: radius }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(String(data.error || 'Save failed').slice(0, 160)); return; }
      toast.success(mode === 'edit' ? `Fence "${name}" updated — applies to web & selfie punches immediately` : `Fence "${name}" created — web & selfie punches are now validated against it`);
      closeEditor();
      load();
    } catch {
      toast.error('Save failed');
    } finally {
      setBusy(null);
    }
  };

  const toggleActive = async (f: Fence) => {
    setBusy(f.id);
    try {
      const res = await fetch(`/api/attendance/geofence/${f.id}`, {
        method: 'PATCH', headers: authHeaders(),
        body: JSON.stringify({ isActive: !f.isActive }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(String(data.error || 'Update failed').slice(0, 140)); return; }
      toast.success(f.isActive ? `"${f.name}" paused — no longer validates punches` : `"${f.name}" activated`);
      load();
    } finally { setBusy(null); }
  };

  const remove = async (f: Fence) => {
    if (!window.confirm(`Delete fence "${f.name}"? Web & selfie punches will be rejected until another active fence exists.`)) return;
    setBusy(f.id);
    try {
      const res = await fetch(`/api/attendance/geofence/${f.id}`, { method: 'DELETE', headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(String(data.error || 'Delete failed').slice(0, 140)); return; }
      toast.success(`Fence "${f.name}" deleted`);
      load();
    } finally { setBusy(null); }
  };

  const activeCount = fences.filter(f => f.isActive).length;

  /* ── mini scale-map: draws the fences on a lat/lng canvas, auto-fit ── */
  const mapRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const cv = mapRef.current;
    if (!cv || fences.length === 0) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);

    const pts = fences.flatMap(f => [
      { lat: f.centerLat + f.radiusMeters / DEG, lng: f.centerLng + f.radiusMeters / (DEG * Math.cos(f.centerLat * Math.PI / 180)) },
      { lat: f.centerLat - f.radiusMeters / DEG, lng: f.centerLng - f.radiusMeters / (DEG * Math.cos(f.centerLat * Math.PI / 180)) },
    ]);
    const minLat = Math.min(...pts.map(p => p.lat)), maxLat = Math.max(...pts.map(p => p.lat));
    const minLng = Math.min(...pts.map(p => p.lng)), maxLng = Math.max(...pts.map(p => p.lng));
    const spanLat = Math.max(maxLat - minLat, 1e-4), spanLng = Math.max(maxLng - minLng, 1e-4);
    const pad = 0.12;
    const X = (lng: number) => ((lng - minLng) / spanLng) * (W * (1 - 2 * pad)) + W * pad;
    const Y = (lat: number) => H - (((lat - minLat) / spanLat) * (H * (1 - 2 * pad)) + H * pad);

    // grid
    ctx.strokeStyle = 'rgba(148,163,184,.25)'; ctx.lineWidth = 1;
    for (let i = 0; i <= 6; i++) {
      ctx.beginPath(); ctx.moveTo((W / 6) * i, 0); ctx.lineTo((W / 6) * i, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, (H / 6) * i); ctx.lineTo(W, (H / 6) * i); ctx.stroke();
    }
    // fences
    fences.forEach((f, i) => {
      const cx = X(f.centerLng), cy = Y(f.centerLat);
      const rDeg = f.radiusMeters / (DEG * Math.cos(f.centerLat * Math.PI / 180));
      const rx = (rDeg / spanLng) * W * (1 - 2 * pad);
      const ry = (f.radiusMeters / DEG / spanLat) * H * (1 - 2 * pad);
      const hue = f.isActive ? 145 : 25; // green active / orange paused
      ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(rx, 2), Math.max(ry, 2), 0, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${hue}, 80%, 45%, .12)`;
      ctx.fill();
      ctx.strokeStyle = `hsla(${hue}, 70%, 40%, .8)`;
      ctx.lineWidth = 2; ctx.setLineDash(f.isActive ? [] : [6, 5]); ctx.stroke(); ctx.setLineDash([]);
      // center pin
      ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fillStyle = `hsl(${hue}, 70%, 38%)`; ctx.fill();
      ctx.fillStyle = '#0f172a'; ctx.font = 'bold 11px system-ui';
      ctx.fillText(f.name, cx + 8, cy - 8);
      void i;
    });
  }, [fences]);

  return (
    <div className="space-y-4">

      {/* ═══ HERO ═══ */}
      <div className="thb-card overflow-hidden" style={{ background: 'linear-gradient(120deg, #0d9488 0%, #0891b2 60%, #2563eb 100%)', border: 'none' }}>
        <div className="px-5 py-4 flex items-center gap-4 flex-wrap text-white">
          <span className="w-11 h-11 rounded-[14px] grid place-items-center bg-white/15 border border-white/20 backdrop-blur-sm shrink-0">
            <FiMapPin className="w-5 h-5" />
          </span>
          <div className="flex-1 min-w-[220px]">
            <h2 className="text-lg font-extrabold tracking-tight m-0">Geo Fencing</h2>
            <p className="text-[12px] opacity-85 m-0 mt-0.5 font-medium">
              Attendance → Configuration · the fence every web &amp; selfie punch is validated against
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-[11.5px] font-bold ${activeCount ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'}`}>
              {activeCount ? <><FiCheck className="w-3.5 h-3.5" /> {activeCount} active fence{activeCount > 1 ? 's' : ''}</> : <><FiAlertTriangle className="w-3.5 h-3.5" /> No active fence — punches rejected</>}
            </span>
            <button onClick={openNew}
              className="inline-flex items-center gap-1.5 text-white rounded-xl px-4 py-2 text-[12.5px] font-bold bg-white/15 border border-white/25 backdrop-blur-sm hover:bg-white/25 transition-colors">
              <FiPlus className="w-4 h-4" /> New fence
            </button>
          </div>
        </div>
      </div>

      {/* ═══ NO-FENCE WARNING ═══ */}
      {!loading && activeCount === 0 && (
        <div className="thb-card px-5 py-4 flex items-start gap-3 flex-wrap" style={{ borderColor: 'rgba(239,68,68,.45)', background: 'linear-gradient(90deg,#fef2f2,white)' }}>
          <span className="w-10 h-10 rounded-[12px] grid place-items-center bg-red-100 text-red-600 shrink-0"><FiAlertTriangle className="w-4.5 h-4.5" /></span>
          <div className="flex-1 min-w-[240px]">
            <b className="block text-[13px] text-thb-text-primary">Geo Fencing must be configured before punches are recorded</b>
            <span className="block text-[11.5px] text-thb-text-muted mt-0.5">
              Until an active fence exists, every web / selfie punch is rejected with "Geo Fencing is not configured yet". Create your office fence below — set the center at the office location and the radius that covers it.
            </span>
          </div>
          <button onClick={openNew}
            className="inline-flex items-center gap-1.5 text-white rounded-xl px-4 py-2.5 text-[12px] font-bold shadow-md hover:scale-[1.02] active:scale-95 transition-all"
            style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)', boxShadow: '0 6px 16px rgba(13,148,136,.35)' }}>
            <FiPlus className="w-3.5 h-3.5" /> Create the office fence
          </button>
        </div>
      )}

      {/* ═══ EDITOR ═══ */}
      {mode !== 'closed' && (
        <div className="thb-card overflow-hidden" style={{ borderColor: 'rgba(13,148,136,.4)', boxShadow: '0 8px 28px rgba(13,148,136,.15)' }}>
          <div className="px-5 py-4 border-b border-thb-border flex items-center gap-3 flex-wrap">
            <span className="w-9 h-9 rounded-[11px] grid place-items-center text-white shrink-0" style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)' }}>
              {mode === 'new' ? <FiPlus className="w-4 h-4" /> : <FiEdit2 className="w-4 h-4" />}
            </span>
            <div className="flex-1 min-w-[180px]">
              <h3 className="text-sm font-bold text-thb-text-primary m-0">{mode === 'new' ? 'New office fence' : `Edit fence — ${editing?.name || ''}`}</h3>
              <p className="text-[11.5px] text-thb-text-muted m-0 mt-0.5">Web &amp; selfie punches are accepted only inside this circle</p>
            </div>
            <button onClick={closeEditor} className="w-8 h-8 grid place-items-center rounded-[10px] border border-thb-border text-thb-text-muted hover:border-red-200 hover:text-red-500 transition-colors">
              <FiX className="w-4 h-4" />
            </button>
          </div>
          <div className="p-5 grid grid-cols-1 lg:grid-cols-[1fr_260px] gap-5">
            {/* form */}
            <div className="space-y-3.5">
              <div>
                <label className="block text-[11.5px] font-bold text-thb-text-secondary mb-1.5">Fence name</label>
                <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                  placeholder='e.g. "Bangalore HQ"'
                  className="w-full rounded-xl border border-thb-border bg-white px-3.5 py-2.5 text-[13px] font-semibold text-thb-text-primary outline-none focus:ring-2 focus:ring-teal-100 focus:border-teal-300" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-bold text-thb-text-secondary mb-1.5">Center latitude</label>
                  <input value={form.centerLat} onChange={e => setForm(f => ({ ...f, centerLat: e.target.value }))}
                    placeholder="13.098522" inputMode="decimal"
                    className="w-full rounded-xl border border-thb-border bg-white px-3.5 py-2.5 text-[13px] font-mono text-thb-text-primary outline-none focus:ring-2 focus:ring-teal-100 focus:border-teal-300" />
                </div>
                <div>
                  <label className="block text-[11.5px] font-bold text-thb-text-secondary mb-1.5">Center longitude</label>
                  <input value={form.centerLng} onChange={e => setForm(f => ({ ...f, centerLng: e.target.value }))}
                    placeholder="77.585562" inputMode="decimal"
                    className="w-full rounded-xl border border-thb-border bg-white px-3.5 py-2.5 text-[13px] font-mono text-thb-text-primary outline-none focus:ring-2 focus:ring-teal-100 focus:border-teal-300" />
                </div>
              </div>
              <button onClick={useMyLocation} disabled={locating}
                className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-[12.5px] font-bold border border-teal-200 bg-teal-50 text-teal-700 hover:bg-teal-100 disabled:opacity-60 transition-colors">
                <FiCrosshair className={`w-4 h-4 ${locating ? 'animate-pulse' : ''}`} />
                {locating ? 'Reading GPS…' : 'Use my current location'}
              </button>
              <div>
                <label className="flex items-center justify-between text-[11.5px] font-bold text-thb-text-secondary mb-1.5">
                  <span>Radius (meters)</span>
                  <b className="text-teal-700 font-mono">{Number.isFinite(Number(form.radiusMeters)) ? `${Number(form.radiusMeters).toLocaleString('en-IN')} m` : '—'}</b>
                </label>
                <input type="range" min={20} max={5000} step={10} value={Math.min(Math.max(Number(form.radiusMeters) || 200, 20), 5000)}
                  onChange={e => setForm(f => ({ ...f, radiusMeters: e.target.value }))} className="w-full accent-teal-600" />
                <input value={form.radiusMeters} onChange={e => setForm(f => ({ ...f, radiusMeters: e.target.value }))}
                  placeholder="200" inputMode="numeric"
                  className="mt-2 w-32 rounded-xl border border-thb-border bg-white px-3.5 py-2 text-[12.5px] font-mono text-thb-text-primary outline-none focus:ring-2 focus:ring-teal-100 focus:border-teal-300" />
              </div>
              <div className="flex gap-2 pt-1">
                <button onClick={save} disabled={busy === 'save'}
                  className="inline-flex items-center gap-2 text-white rounded-xl px-5 py-2.5 text-[12.5px] font-bold shadow-lg hover:scale-[1.02] active:scale-95 disabled:opacity-50 transition-all"
                  style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)', boxShadow: '0 6px 16px rgba(13,148,136,.35)' }}>
                  <FiCheck className="w-4 h-4" /> {busy === 'save' ? 'Saving…' : mode === 'new' ? 'Create fence' : 'Save changes'}
                </button>
                <button onClick={closeEditor}
                  className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-[12.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-red-200 transition-colors">
                  Cancel
                </button>
              </div>
            </div>

            {/* live preview circle */}
            <div className="rounded-2xl border border-thb-border bg-slate-50 p-4 grid place-items-center">
              <div className="text-center">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold text-thb-text-muted uppercase tracking-wide mb-2">
                  <FiCircle className="w-3 h-3" /> Live preview
                </span>
                <svg viewBox="0 0 160 160" className="w-full max-w-[200px]">
                  <defs>
                    <radialGradient id="fenceGrad" cx="50%" cy="50%">
                      <stop offset="0%" stopColor="#0d9488" stopOpacity=".15" />
                      <stop offset="100%" stopColor="#0d9488" stopOpacity=".02" />
                    </radialGradient>
                  </defs>
                  <circle cx="80" cy="80" r="62" fill="url(#fenceGrad)" stroke="#0d9488" strokeWidth="2" />
                  <circle cx="80" cy="80" r="4" fill="#0d9488" />
                  <line x1="80" y1="80" x2="142" y2="80" stroke="#0d9488" strokeDasharray="4 3" strokeWidth="1.5" />
                  <text x="100" y="75" fontSize="9" fill="#0f766e" fontWeight="bold">r = {Number.isFinite(Number(form.radiusMeters)) ? Number(form.radiusMeters).toLocaleString('en-IN') : '—'} m</text>
                  <text x="80" y="150" fontSize="9" fill="#64748b" textAnchor="middle">
                    {form.centerLat && form.centerLng ? `${Number(form.centerLat).toFixed(4)}, ${Number(form.centerLng).toFixed(4)}` : 'center'}
                  </text>
                </svg>
                <p className="text-[10.5px] text-thb-text-muted mt-1.5 m-0 leading-relaxed">
                  Punches are accepted only inside the green circle.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══ FENCE MAP + LIST ═══ */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-4">
        {/* scale map */}
        <div className="thb-card overflow-hidden">
          <div className="px-5 py-4 border-b border-thb-border flex items-center gap-2">
            <FiCrosshair className="w-4 h-4 text-teal-600" />
            <h3 className="text-sm font-bold text-thb-text-primary m-0">Fence map</h3>
            <span className="text-[11px] text-thb-text-muted ml-auto">auto-scaled to fit all fences</span>
          </div>
          <div className="p-4">
            {fences.length ? (
              <canvas ref={mapRef} width={560} height={340} className="w-full rounded-xl border border-thb-border bg-white" />
            ) : (
              <div className="h-[200px] grid place-items-center text-center rounded-xl border border-dashed border-thb-border bg-slate-50">
                <div>
                  <FiMapPin className="w-6 h-6 mx-auto text-thb-text-muted/50 mb-1.5" />
                  <b className="block text-[12.5px] text-thb-text-muted">No fences yet</b>
                  <span className="text-[11px] text-thb-text-muted/80">Create the office fence to draw it here</span>
                </div>
              </div>
            )}
            <p className="text-[10.5px] text-thb-text-muted mt-2.5 mb-0 flex items-start gap-1.5">
              <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              The nearest active fence decides every punch: inside its radius → recorded with GPS + selfie; outside → rejected with the distance.
            </p>
          </div>
        </div>

        {/* fence list */}
        <div className="thb-card overflow-hidden">
          <div className="px-5 py-4 border-b border-thb-border flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FiShield className="w-4 h-4 text-teal-600" />
              <h3 className="text-sm font-bold text-thb-text-primary m-0">Fences</h3>
            </div>
            <button onClick={load} className="inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[11.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-teal-200 transition-colors">
              <FiRefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
          {loading ? (
            <div className="p-8 text-center text-sm text-thb-text-muted">Loading fences…</div>
          ) : fences.length ? (
            <div className="divide-y divide-slate-100">
              {fences.map(f => (
                <div key={f.id} className={`px-5 py-3.5 flex items-center gap-3 flex-wrap ${busy === f.id ? 'opacity-60' : ''} ${f.isActive ? '' : 'bg-slate-50/70'}`}>
                  <span className={`w-9 h-9 rounded-[11px] grid place-items-center shrink-0 ${f.isActive ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                    <FiMapPin className="w-4 h-4" />
                  </span>
                  <div className="flex-1 min-w-[160px]">
                    <b className="block text-[13px] text-thb-text-primary flex items-center gap-2">
                      {f.name}
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${f.isActive ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-slate-100 text-slate-500 border border-slate-200'}`}>
                        {f.isActive ? 'ACTIVE' : 'PAUSED'}
                      </span>
                    </b>
                    <span className="block text-[11px] text-thb-text-muted font-mono mt-0.5">
                      {f.centerLat.toFixed(4)}, {f.centerLng.toFixed(4)} · r={f.radiusMeters.toLocaleString('en-IN')}m
                    </span>
                  </div>
                  <div className="flex gap-1.5">
                    <button onClick={() => openEdit(f)} title="Edit"
                      className="w-8 h-8 grid place-items-center rounded-[10px] border border-thb-border bg-white text-thb-text-secondary hover:border-teal-200 hover:text-teal-600 transition-colors">
                      <FiEdit2 className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => toggleActive(f)} title={f.isActive ? 'Pause (stops validating punches)' : 'Activate'}
                      className={`w-8 h-8 grid place-items-center rounded-[10px] border transition-colors ${f.isActive ? 'border-amber-200 text-amber-600 hover:bg-amber-50' : 'border-emerald-200 text-emerald-600 hover:bg-emerald-50'}`}>
                      {f.isActive ? <FiX className="w-3.5 h-3.5" /> : <FiCheck className="w-3.5 h-3.5" />}
                    </button>
                    <button onClick={() => remove(f)} title="Delete"
                      className="w-8 h-8 grid place-items-center rounded-[10px] border border-thb-border bg-white text-thb-text-secondary hover:border-red-200 hover:text-red-500 transition-colors">
                      <FiTrash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-10 text-center">
              <FiMapPin className="w-6 h-6 mx-auto text-thb-text-muted/50 mb-2" />
              <b className="block text-[13px] text-thb-text-muted">No fences configured</b>
              <span className="block text-[11.5px] text-thb-text-muted/80 mt-0.5">Add the office fence to start validating web &amp; selfie punches.</span>
              <button onClick={openNew}
                className="mt-3 inline-flex items-center gap-1.5 text-white rounded-xl px-4 py-2 text-[12px] font-bold shadow-md hover:scale-[1.02] active:scale-95 transition-all"
                style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)', boxShadow: '0 6px 16px rgba(13,148,136,.35)' }}>
                <FiPlus className="w-3.5 h-3.5" /> New fence
              </button>
            </div>
          )}
        </div>
      </div>

      {/* how it works */}
      <div className="thb-card px-5 py-4 flex items-start gap-3 flex-wrap" style={{ background: 'linear-gradient(90deg,#f0fdfa,white)', borderColor: 'rgba(13,148,136,.3)' }}>
        <span className="w-10 h-10 rounded-[12px] grid place-items-center bg-teal-100 text-teal-700 shrink-0"><FiShield className="w-4.5 h-4.5" /></span>
        <div className="flex-1 min-w-[280px]">
          <b className="block text-[13px] text-thb-text-primary">How Geo Fencing applies to punches</b>
          <span className="block text-[11.5px] text-thb-text-muted mt-1 leading-relaxed">
            Every web &amp; selfie punch asks for location access, reads the employee's GPS and stores it with the punch. The employee must be inside an active fence's radius for the punch to be recorded — outside it, they get a warning with the distance and nothing is stored. If no active fence exists, punches are rejected until the admin configures one here. WFH-pre-approved employees keep their authorized remote path with an audit note.
          </span>
        </div>
      </div>
    </div>
  );
}
