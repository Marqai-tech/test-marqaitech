'use client';

/**
 * GEO FENCING — Attendance → Configuration (tenant-admin).
 *
 * The dynamic fence source for WEB + SELFIE punches. Every web/selfie punch:
 *   - captures GPS live at punch time,
 *   - is validated against the fences configured here (circle radius or the
 *     drawn polygon area, checked server-side with Turf.js) — inside → punch
 *     recorded; outside → rejected with the distance,
 *   - no fence configured at all → punches are rejected until one is added.
 *
 * UI: a real map editor (Leaflet + OpenFreeMap tiles + Nominatim search —
 * ₹0, no API keys) + list of fences with create / edit / activate / delete.
 * Clicking the map fills the latitude/longitude fields directly; the radius
 * slider redraws the circle live; "Draw area" traces a polygon fence saved
 * as standard GeoJSON [lng, lat].
 *
 * LIVES at /attendance/geo-fencing. API: /api/attendance/geofence.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  FiMapPin, FiPlus, FiCheck, FiX, FiEdit2, FiTrash2, FiRefreshCw,
  FiShield, FiInfo, FiCrosshair, FiAlertTriangle, FiHexagon,
} from 'react-icons/fi';
import toast from 'react-hot-toast';
import { getToken } from '@/lib/token-storage';
import { DottedMap } from '@/components/ui/dotted-map';
import FenceMapEditor from './FenceMapEditorLazy';

type Fence = {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  isActive: boolean;
  polygon?: unknown;
  branch?: { name?: string; city?: string } | null;
  updatedAt?: string;
};

function authHeaders(): Record<string, string> {
  const token = typeof window !== 'undefined' ? getToken() : null;
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

/* GeoJSON helpers — a stored fence polygon may be a Feature (drawn on the map)
 * or the legacy {type:'Circle', center:[lat,lng], radius} marker. */
function fencePolygonRing(f: Fence): [number, number][][] | null {
  try {
    const p = f.polygon as Record<string, unknown> | null | undefined;
    if (!p || typeof p !== 'object') return null;
    const geo = (p.type === 'Feature' ? p.geometry : p) as Record<string, unknown> | null;
    if (!geo || geo.type !== 'Polygon' || !Array.isArray(geo.coordinates)) return null;
    return geo.coordinates as [number, number][][];
  } catch { return null; }
}
/* polygon centroid (lng,lat) — for saving a drawn area as centerLat/centerLng */
function ringCentroid(ring: [number, number][]): [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const cross = x1 * y2 - x2 * y1;
    a += cross; cx += (x1 + x2) * cross; cy += (y1 + y2) * cross;
  }
  if (Math.abs(a) < 1e-12) { // degenerate → average
    const sx = ring.reduce((s, p) => s + p[0], 0), sy = ring.reduce((s, p) => s + p[1], 0);
    return [sx / ring.length, sy / ring.length];
  }
  a *= 0.5;
  return [cx / (6 * a), cy / (6 * a)];
}
/* max distance (m) from centroid to a ring vertex → inscribed-ish radius */
function ringRadiusMeters(ring: [number, number][], center: [number, number]): number {
  const R = 6371000, toRad = (d: number) => d * Math.PI / 180;
  const [clng, clat] = center;
  let max = 0;
  ring.forEach(([lng, lat]) => {
    const dLat = toRad(lat - clat), dLng = toRad(lng - clng);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(clat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
    max = Math.max(max, 2 * R * Math.asin(Math.sqrt(a)));
  });
  return Math.round(max);
}

export default function GeoFencingPage() {
  const [fences, setFences] = useState<Fence[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  /* editor state */
  const [editing, setEditing] = useState<Fence | null>(null);            // null = closed, 'new' handled via mode
  const [mode, setMode] = useState<'closed' | 'new' | 'edit'>('closed');
  const [form, setForm] = useState({ name: '', centerLat: '', centerLng: '', radiusMeters: '200' });
  const [drawnPolygon, setDrawnPolygon] = useState<[number, number][][] | null>(null); // [[ [lng,lat], ... ]] when the user traced an area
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
    setDrawnPolygon(null);
  };
  const openEdit = (f: Fence) => {
    setMode('edit'); setEditing(f);
    setForm({
      name: f.name,
      centerLat: String(f.centerLat),
      centerLng: String(f.centerLng),
      radiusMeters: String(f.radiusMeters),
    });
    /* an area fence re-opens with its traced shape loaded for re-drawing */
    const ring = fencePolygonRing(f);
    setDrawnPolygon(ring && ring[0] && ring[0].length >= 4 ? ring : null);
  };
  const closeEditor = () => { setMode('closed'); setEditing(null); setDrawnPolygon(null); };

  /* "use my current location" — fills the center with the admin's GPS.
   * maximumAge: 0 forbids the browser serving a stale cached fix. A fix
   * worse than ±GPS_LIMIT metres is a NETWORK/IP position, not real GPS
   * (the "±50000 m" symptom — can be kilometres off, which is exactly a
   * "wrong location" pin), so after one automatic GPS retry it is
   * REJECTED: the fence center is only ever auto-filled from a
   * GPS-grade fix. */
  const GPS_LIMIT = 200; // metres — beyond this the browser gave an approximate network position
  const useMyLocation = async () => {
    setLocating(true);
    try {
      const getFix = (timeout: number) => new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, maximumAge: 0, timeout });
      });
      let pos = await getFix(8000);
      /* GPS often locks on the 2nd attempt — retry once with a longer timeout */
      if (pos.coords.accuracy > GPS_LIMIT) pos = await getFix(20000).catch(() => pos);
      const acc = pos.coords.accuracy;
      if (acc > GPS_LIMIT) {
        toast.error(`Location fix too imprecise (±${Math.round(acc)} m — an approximate NETWORK position, not real GPS, which can be kilometres off). Center NOT set from it — move outdoors or near a window (a phone with GPS on works best) and press again, or type/pick the coordinates.`);
        return;
      }
      setForm(f => ({ ...f, centerLat: pos.coords.latitude.toFixed(6), centerLng: pos.coords.longitude.toFixed(6) }));
      toast.success(`Center set to your GPS location (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}) (±${Math.round(acc)} m) — walk to the office center and press again to pin it precisely.`);
    } catch (err) {
      const ge = err as GeolocationPositionError;
      const why = ge && ge.code === ge.PERMISSION_DENIED
        ? 'Location permission denied — allow access in the browser address bar.'
        : ge && ge.code === ge.TIMEOUT
          ? 'GPS timed out — move to open sky / check device location settings.'
          : 'Could not read your location — allow location access or type the coordinates.';
      toast.error(why);
    } finally {
      setLocating(false);
    }
  };

  const save = async () => {
    const name = form.name.trim();
    const lat = Number(form.centerLat);
    const lng = Number(form.centerLng);
    const radius = Number(form.radiusMeters);
    /* drawnPolygon = [[ [lng,lat], … ]] — ONE ring; count its POINTS */
    const isAreaFence = !!drawnPolygon && drawnPolygon[0].length >= 4;
    if (!name) { toast.error('Give the fence a name (e.g. "Bangalore HQ")'); return; }
    /* circle fences REQUIRE a center; area fences get theirs auto-derived
     * from the traced vertices (centroid) — the field may be empty while
     * drawing, so only enforce it for circles. */
    if (!isAreaFence && (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0))) { toast.error('Set a valid center — click the map to drop the pin, or use "Use my location"'); return; }
    if (isAreaFence && (!Number.isFinite(lat) || !Number.isFinite(lng))) { toast.error('Trace at least 3 vertices to define the area center'); return; }
    if (!Number.isFinite(radius) || radius < 20 || radius > 50000) { toast.error('Radius must be between 20 m and 50,000 m'); return; }

    setBusy('save');
    try {
      const body: Record<string, unknown> = { name, centerLat: lat, centerLng: lng, radiusMeters: radius };
      if (drawnPolygon && drawnPolygon[0].length >= 4) {
        /* standard GeoJSON Polygon, coordinates as [lng, lat] (closed ring) */
        body.polygon = {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: drawnPolygon },
          properties: { name },
        };
      }
      const res = await fetch(mode === 'edit' && editing ? `/api/attendance/geofence/${editing.id}` : '/api/attendance/geofence', {
        method: mode === 'edit' && editing ? 'PATCH' : 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body),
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

  return (
    <div className="space-y-4">

      {/* ═══ HERO — 108px tall, DottedMap world-dots over ¾ of the width (magicui),
       *       theme-green gradient background ═══ */}
      <div className="thb-card overflow-hidden relative" style={{ height: 108, background: 'linear-gradient(120deg, #059669 0%, #10B981 55%, #22C55E 100%)', border: 'none' }}>
        {/* dotted world map: covers ¾ of the block width at 1:1 pixel scale
         * (viewBox 497×54 = ¾ of 662×108), medium-dark dots that fade out
         * SMOOTHLY over the last quarter — one continuous finish, no seam */}
        <div className="absolute inset-y-0 left-0 w-3/4 pointer-events-none select-none">
          <DottedMap width={497} height={54} mapSamples={11000} dotColor="rgba(6,44,30,0.55)" dotRadius={1.05} />
        </div>
        {/* the smooth fade: the dots' tail dissolves into the green gradient —
         * no hard edge at the ¾ mark */}
        <div className="absolute inset-y-0 left-1/2 w-1/2 pointer-events-none" style={{ background: 'linear-gradient(90deg, transparent 0%, rgba(16,185,129,0.5) 55%, #10B981 100%)' }} />
        <div className="relative px-5 py-4 flex items-center gap-4 flex-wrap text-white h-full">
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
              Until an active fence exists, every web / selfie punch is rejected with "Geo Fencing is not configured yet". Create your office fence below — search the office address, click the map to pin the center, then fix the radius and save.
            </span>
          </div>
          <button onClick={openNew}
            className="inline-flex items-center gap-1.5 text-white rounded-xl px-4 py-2.5 text-[12px] font-bold shadow-md hover:scale-[1.02] active:scale-95 transition-all"
            style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)', boxShadow: '0 6px 16px rgba(13,148,136,.35)' }}>
            <FiPlus className="w-3.5 h-3.5" /> Create the office fence
          </button>
        </div>
      )}

      {/* ═══ FENCE MAP (Leaflet + OpenFreeMap) — always visible, admin-only ═══ */}
      <div className="thb-card overflow-hidden">
        <div className="px-5 py-4 border-b border-thb-border flex items-center gap-2 flex-wrap">
          <FiCrosshair className="w-4 h-4 text-teal-600" />
          <h3 className="text-sm font-bold text-thb-text-primary m-0">Fence map</h3>
        </div>
        <div className="p-4">
          <FenceMapEditor
            fences={fences}
            form={form}
            setForm={setForm}
            editingId={mode === 'edit' && editing ? editing.id : null}
            editorOpen={mode !== 'closed'}
            initialPolygon={drawnPolygon}
          onMapClick={() => {
            /* circle-mode map click → the lat/lng fields just filled; clear
             * any traced area (polygon clicks never reach here — they add
             * vertices inside the editor instead) */
            setDrawnPolygon(p => (p && p.length ? null : p));
          }}
            onPolygonChange={ring => setDrawnPolygon(ring)}
          />
        </div>
      </div>

      {/* ═══ EDITOR ═══ */}
      {mode !== 'closed' && (
        <div className="thb-card overflow-hidden" style={{ borderColor: 'rgba(13,148,136,.4)', boxShadow: '0 8px 28px rgba(13,148,136,.15)' }}>
          <div className="px-5 py-4 border-b border-thb-border flex items-center gap-3 flex-wrap">
            <span className="w-9 h-9 rounded-[11px] grid place-items-center text-white shrink-0" style={{ background: 'linear-gradient(135deg,#0d9488,#0891b2)' }}>
              {mode === 'new' ? <FiPlus className="w-4 h-4" /> : <FiEdit2 className="w-4 h-4" />}
            </span>
            <div className="flex-1 min-w-[180px]">
              <h3 className="text-sm font-bold text-thb-text-primary m-0">{mode === 'new' ? 'New office fence' : `Edit fence — ${editing?.name || ''}`}</h3>
              <p className="text-[11.5px] text-thb-text-muted m-0 mt-0.5">
                {drawnPolygon ? 'Area fence — trace the office boundary on the map above (Draw area mode)' : 'Click the map above to drop the center — the coordinates fill in here automatically'}
              </p>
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

            {/* live summary */}
            <div className="rounded-2xl border border-thb-border bg-slate-50 p-4 grid place-items-center">
              <div className="text-center">
                <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold text-thb-text-muted uppercase tracking-wide mb-2">
                  {drawnPolygon ? <FiHexagon className="w-3 h-3" /> : <FiMapPin className="w-3 h-3" />} {drawnPolygon ? 'Area fence' : 'Live preview'}
                </span>
                <div className="text-center">
                  <div className="text-[13px] font-mono font-bold text-teal-700">
                    {form.centerLat && form.centerLng ? `${Number(form.centerLat).toFixed(4)}, ${Number(form.centerLng).toFixed(4)}` : '—, —'}
                  </div>
                  <div className="text-[11px] text-thb-text-muted mt-1">
                    {drawnPolygon
                      ? `${drawnPolygon[0].length} boundary points · GeoJSON [lng, lat]`
                      : `r = ${Number.isFinite(Number(form.radiusMeters)) ? Number(form.radiusMeters).toLocaleString('en-IN') : '—'} m`}
                  </div>
                  <div className="text-[10.5px] text-thb-text-muted mt-2.5 leading-relaxed border-t border-slate-200 pt-2.5">
                    Punches are accepted only inside the {drawnPolygon ? 'traced area' : 'circle'} — checked server-side with Turf.js.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══ FENCE LIST ═══ */}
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
            {fences.map(f => {
              const ring = fencePolygonRing(f);
              return (
                <div key={f.id} className={`px-5 py-3.5 flex items-center gap-3 flex-wrap ${busy === f.id ? 'opacity-60' : ''} ${f.isActive ? '' : 'bg-slate-50/70'}`}>
                  <span className={`w-9 h-9 rounded-[11px] grid place-items-center shrink-0 ${f.isActive ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-400'}`}>
                    {ring ? <FiHexagon className="w-4 h-4" /> : <FiMapPin className="w-4 h-4" />}
                  </span>
                  <div className="flex-1 min-w-[160px]">
                    <b className="block text-[13px] text-thb-text-primary flex items-center gap-2">
                      {f.name}
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${f.isActive ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-slate-100 text-slate-500 border border-slate-200'}`}>
                        {f.isActive ? 'ACTIVE' : 'PAUSED'}
                      </span>
                      {ring && <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-teal-50 text-teal-700 border border-teal-100">AREA</span>}
                    </b>
                    <span className="block text-[11px] text-thb-text-muted font-mono mt-0.5">
                      {ring
                        ? `${f.centerLat.toFixed(4)}, ${f.centerLng.toFixed(4)} · ${ring[0].length} boundary pts`
                        : `${f.centerLat.toFixed(4)}, ${f.centerLng.toFixed(4)} · r=${f.radiusMeters.toLocaleString('en-IN')}m`}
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
              );
            })}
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

      {/* how it works */}
      <div className="thb-card px-5 py-4 flex items-start gap-3 flex-wrap" style={{ background: 'linear-gradient(90deg,#f0fdfa,white)', borderColor: 'rgba(13,148,136,.3)' }}>
        <span className="w-10 h-10 rounded-[12px] grid place-items-center bg-teal-100 text-teal-700 shrink-0"><FiShield className="w-4.5 h-4.5" /></span>
        <div className="flex-1 min-w-[280px]">
          <b className="block text-[13px] text-thb-text-primary">How Geo Fencing applies to punches</b>
          <span className="block text-[11.5px] text-thb-text-muted mt-1 leading-relaxed">
            Every web &amp; selfie punch asks for location access, reads the employee's GPS and stores it with the punch. The employee must be inside an active fence (circle radius or the traced area, validated server-side with Turf.js) for the punch to be recorded — outside it, they get a warning with the distance and nothing is stored. If no active fence exists, punches are rejected until the admin configures one here. WFH-pre-approved employees keep their authorized remote path with an audit note.
          </span>
        </div>
      </div>
    </div>
  );
}
