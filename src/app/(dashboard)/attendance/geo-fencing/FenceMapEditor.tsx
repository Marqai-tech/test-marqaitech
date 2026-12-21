'use client';

/**
 * FenceMapEditor — the map section of Geo Fencing (tenant-admin).
 *
 * Stack: Leaflet + OpenFreeMap raster tiles (free, no API key, no billing) +
 * Turf.js on the server for punch validation + Nominatim for address search.
 *
 * Behaviors (the user's requirements):
 *  - Click the map → a pin drops and the latitude/longitude FORM FIELDS fill
 *    in automatically (and the circle re-centers).
 *  - The radius slider / number → the fence circle redraws live on the map.
 *  - "Draw area" mode → click vertices to trace a polygon fence; the polygon
 *    is saved as standard GeoJSON [lng, lat] coordinates.
 *  - Nominatim search box → type an address, jump to it, optionally set it
 *    as the fence center.
 *  - All existing fences are drawn dynamically (green active / orange paused,
 *    dashed); editing a fence flies to it and re-draws its shape.
 *
 * This component is loaded with next/dynamic { ssr:false } by the page —
 * Leaflet must never run on the server.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import toast from 'react-hot-toast';
import { FiCrosshair, FiSearch, FiCircle, FiInfo } from 'react-icons/fi';

export type MapFence = {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  isActive: boolean;
  polygon?: unknown; // GeoJSON Feature (polygon fences) or {type:'Circle',...}
};

type Props = {
  fences: MapFence[];
  /* editor state flows DOWN from the page so the lat/lng fields + radius stay the single source of truth */
  form: { name: string; centerLat: string; centerLng: string; radiusMeters: string };
  setForm: (updater: (f: { name: string; centerLat: string; centerLng: string; radiusMeters: string }) => { name: string; centerLat: string; centerLng: string; radiusMeters: string }) => void;
  editingId: string | null;         // fence being edited (its shape is highlighted)
  editorOpen: boolean;              // map only reacts to clicks while the editor is open
  initialPolygon?: [number, number][][] | null; // [lng,lat] ring preloaded when editing an area fence
  onMapClick?: (lat: number, lng: number) => void;
  onPolygonChange?: (ring: [number, number][][] | null) => void; // traced area → the page's save payload
};

/* OpenFreeMap raster tiles — free & keyless. Fallback to OSM raster if OFM is slow/unreachable. */
const TILE_URL = 'https://tiles.openfreemap.org/planet/{z}/{x}/{y}.png';
const TILE_FALLBACK = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a> · Tiles © <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a>';

const DEFAULT_CENTER: [number, number] = [13.0985, 77.5856]; // Bengaluru (livesite default city)
const DEFAULT_ZOOM = 13;

export default function FenceMapEditor({ fences, form, setForm, editingId, editorOpen, initialPolygon, onMapClick, onPolygonChange }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const centerMarkerRef = useRef<L.Marker | null>(null);
  const editCircleRef = useRef<L.Circle | null>(null);
  const editPolygonRef = useRef<L.Polygon | null>(null);
  const vertexMarkersRef = useRef<L.CircleMarker[]>([]);
  const fenceLayerRef = useRef<L.LayerGroup | null>(null);

  /* draw-mode state: 'circle' | 'polygon' */
  const [drawMode, setDrawMode] = useState<'circle' | 'polygon'>('circle');
  const [vertices, setVertices] = useState<[number, number][]>([]); // [lat, lng]
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<Array<{ label: string; lat: number; lng: number }>>([]);
  const [tilesOk, setTilesOk] = useState(true);

  /* Live refs: the map's click handler is registered ONCE (at mount), so it
   * must read the CURRENT editor state through refs — capturing the props
   * directly in the closure would freeze them at first-render values and
   * silently ignore every click (stale-closure bug). */
  const editorOpenRef = useRef(editorOpen);
  const drawModeRef = useRef(drawMode);
  const setFormRef = useRef(setForm);
  const onMapClickRef = useRef(onMapClick);
  editorOpenRef.current = editorOpen;
  drawModeRef.current = drawMode;
  setFormRef.current = setForm;
  onMapClickRef.current = onMapClick;

  /* preload an existing area fence's ring for re-editing ([lng,lat] ring → [lat,lng] vertices).
   * ONLY on editor-open transitions — never while drawing. The traced ring
   * flows back up via onPolygonChange → initialPolygon prop changes → if this
   * effect ran on every prop change it would re-set vertices after EVERY click
   * (feedback loop: state resets, ring re-closed with a duplicate point). */
  const lastLoadedRef = useRef<string | null>(null);
  useEffect(() => {
    if (editorOpen && initialPolygon && initialPolygon[0] && initialPolygon[0].length >= 4) {
      const key = JSON.stringify(initialPolygon);
      if (key !== lastLoadedRef.current) {
        lastLoadedRef.current = key;
        setVertices(initialPolygon[0].map(([lng, lat]) => [lat, lng] as [number, number]));
        setDrawMode('polygon');
      }
    } else if (!editorOpen) {
      lastLoadedRef.current = null;
      setVertices([]);
      setDrawMode('circle');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorOpen, initialPolygon]);

  /* the traced ring flows UP to the page (its save payload) — auto-closed */
  useEffect(() => {
    if (!onPolygonChange) return;
    if (vertices.length >= 3) {
      const ring: [number, number][] = vertices.map(([lat, lng]) => [lng, lat]);
      /* GeoJSON rings must be closed (first == last) */
      const [firstLng, firstLat] = ring[0];
      const [lastLng, lastLat] = ring[ring.length - 1];
      if (firstLng !== lastLng || firstLat !== lastLat) ring.push([firstLng, firstLat]);
      onPolygonChange([ring]);
    } else {
      onPolygonChange(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vertices]);

  /* polygon mode: auto-derive the fence CENTER from the traced vertices
   * (area average) so the save payload always carries a valid center —
   * the editor's lat/lng fields are only REQUIRED for circle fences.
   * The radius becomes the max vertex distance (covers the whole shape). */
  useEffect(() => {
    if (drawMode !== 'polygon' || vertices.length < 3) return;
    const n = vertices.length;
    const cLat = vertices.reduce((s, v) => s + v[0], 0) / n;
    const cLng = vertices.reduce((s, v) => s + v[1], 0) / n;
    let maxM = 0;
    vertices.forEach(([lat, lng]) => {
      const dLat = (lat - cLat) * Math.PI / 180, dLng = (lng - cLng) * Math.PI / 180;
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(cLat * Math.PI / 180) * Math.cos(lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
      maxM = Math.max(maxM, 2 * 6371000 * Math.asin(Math.sqrt(a)));
    });
    setFormRef.current(f => ({
      ...f,
      centerLat: cLat.toFixed(6),
      centerLng: cLng.toFixed(6),
      radiusMeters: String(Math.max(20, Math.round(maxM))),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawMode, vertices]);

  /* helper — pull the outer [lng,lat] ring out of a stored fence's GeoJSON */
  const fenceRing = useCallback((f: MapFence): [number, number][] | null => {
    try {
      const p = f.polygon as Record<string, unknown> | null | undefined;
      if (!p || typeof p !== 'object') return null;
      const geo = (p.type === 'Feature' ? p.geometry : p) as Record<string, unknown> | null;
      if (!geo || geo.type !== 'Polygon' || !Array.isArray(geo.coordinates)) return null;
      const rings = geo.coordinates as [number, number][][];
      return rings.length >= 1 && rings[0].length >= 4 ? rings[0] : null;
    } catch { return null; }
  }, []);

  /* helper — [lng,lat] ring → [lat,lng] array for Leaflet */
  const ringToLatLng = useCallback((ring: [number, number][]): [number, number][] =>
    ring.map(([lng, lat]) => [lat, lng] as [number, number]), []);

  /* ── 1. create the map once ── */
  useEffect(() => {
    if (mapRef.current || !hostRef.current) return;
    const map = L.map(hostRef.current, { center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM, zoomControl: true });
    const tiles = L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, maxZoom: 19, crossOrigin: true });
    tiles.on('tileerror', () => {
      /* OpenFreeMap hiccup → swap to the OSM raster fallback so the map never goes blank */
      if (tileLayerRef.current === tiles) {
        setTilesOk(false);
        map.removeLayer(tiles);
        const fb = L.tileLayer(TILE_FALLBACK, { attribution: ATTRIBUTION, maxZoom: 19, crossOrigin: true });
        fb.addTo(map);
        tileLayerRef.current = fb;
      }
    });
    tiles.addTo(map);
    tileLayerRef.current = tiles;
    fenceLayerRef.current = L.layerGroup().addTo(map);
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (!editorOpenRef.current) return; // the map is inert while the editor is closed (view-only)
      const { lat, lng } = e.latlng;
      if (drawModeRef.current === 'polygon') {
        setVertices(v => [...v, [lat, lng] as [number, number]]);
      } else {
        /* THE core requirement: clicking the map fills the lat/lng form fields */
        setFormRef.current(f => ({ ...f, centerLat: lat.toFixed(6), centerLng: lng.toFixed(6) }));
        onMapClickRef.current?.(lat, lng);
      }
    });
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── 2. draw the saved fences (dynamic fetch → map) ── */
  useEffect(() => {
    const map = mapRef.current, layer = fenceLayerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();

    fences.forEach(f => {
      const active = f.isActive;
      const color = active ? '#059669' : '#d97706';
      const ring = fenceRing(f);
      let shape: L.Polygon | L.Circle;
      if (ring && ring.length >= 3) {
        shape = L.polygon(ringToLatLng(ring), {
          color, weight: 2, fillColor: color, fillOpacity: 0.10,
          dashArray: active ? undefined : '6 5',
        });
      } else {
        shape = L.circle([f.centerLat, f.centerLng], {
          radius: f.radiusMeters, color, weight: 2, fillColor: color, fillOpacity: 0.10,
          dashArray: active ? undefined : '6 5',
        });
      }
      shape.bindTooltip(`${f.name} · ${ring ? 'area fence' : `r=${f.radiusMeters.toLocaleString('en-IN')}m`}${active ? '' : ' (paused)'}`, { direction: 'top', opacity: 0.9 });
      if (f.id === editingId) shape.setStyle({ color: '#0d9488', weight: 3, fillOpacity: 0.18 });
      shape.addTo(layer);
    });

    /* fit to the fences the first time they appear (view stays put afterwards) */
    if (fences.length > 0) {
      const seen = (map as unknown as { __fittedOnce?: boolean }).__fittedOnce;
      if (!seen) {
        const bounds = L.latLngBounds([]);
        fences.forEach(f => {
          const ring = fenceRing(f);
          if (ring && ring.length >= 3) ring.forEach(([lng, lat]) => bounds.extend([lat, lng]));
          else {
            bounds.extend([f.centerLat + f.radiusMeters / 111320, f.centerLng]);
            bounds.extend([f.centerLat - f.radiusMeters / 111320, f.centerLng]);
            bounds.extend([f.centerLat, f.centerLng + f.radiusMeters / (111320 * Math.cos(f.centerLat * Math.PI / 180))]);
            bounds.extend([f.centerLat, f.centerLng - f.radiusMeters / (111320 * Math.cos(f.centerLat * Math.PI / 180))]);
          }
        });
        if (bounds.isValid()) map.fitBounds(bounds.pad(0.25), { animate: false });
        (map as unknown as { __fittedOnce?: boolean }).__fittedOnce = true;
      }
    }
  }, [fences, editingId, fenceRing, ringToLatLng]);

  /* ── 3. the editor's pin + circle / polygon (live redraw on every keystroke) ── */
  const lat = Number(form.centerLat);
  const lng = Number(form.centerLng);
  const radius = Number(form.radiusMeters);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (drawMode === 'circle' && editorOpen) {
      /* polygon leftovers must go when switching back to circle mode */
      editPolygonRef.current?.remove(); editPolygonRef.current = null;
      vertexMarkersRef.current.forEach(m => m.remove()); vertexMarkersRef.current = [];

      const has = Number.isFinite(lat) && (lat !== 0 || lng !== 0) && Number.isFinite(lng);
      if (has) {
        if (!centerMarkerRef.current) {
          centerMarkerRef.current = L.marker([lat, lng], {
            draggable: true,
            icon: L.divIcon({ className: 'gf-pin', html: '<div style="width:26px;height:26px;border-radius:50% 50% 50% 0;background:#0d9488;box-shadow:2px 2px 8px rgba(0,0,0,.35);transform:rotate(-45deg);border:2px solid white"></div>', iconSize: [26, 26], iconAnchor: [13, 26] }),
          }).addTo(map);
          /* dragging the pin also fills the form fields (same as a click) */
          centerMarkerRef.current.on('dragend', () => {
            const p = centerMarkerRef.current!.getLatLng();
            setForm(f => ({ ...f, centerLat: p.lat.toFixed(6), centerLng: p.lng.toFixed(6) }));
          });
        }
        centerMarkerRef.current.setLatLng([lat, lng]);
        if (Number.isFinite(radius) && radius > 0) {
          if (!editCircleRef.current) editCircleRef.current = L.circle([lat, lng], { radius, color: '#0d9488', weight: 2, fillColor: '#0d9488', fillOpacity: 0.15 }).addTo(map);
          editCircleRef.current.setLatLng([lat, lng]);
          editCircleRef.current.setRadius(radius);
        }
        map.panTo([lat, lng], { animate: true });
      } else {
        centerMarkerRef.current?.remove(); centerMarkerRef.current = null;
        editCircleRef.current?.remove(); editCircleRef.current = null;
      }
    }

    if (drawMode === 'polygon' && editorOpen) {
      centerMarkerRef.current?.remove(); centerMarkerRef.current = null;
      editCircleRef.current?.remove(); editCircleRef.current = null;
      editPolygonRef.current?.remove(); editPolygonRef.current = null;
      vertexMarkersRef.current.forEach(m => m.remove()); vertexMarkersRef.current = [];
      if (vertices.length > 0) {
        vertices.forEach((v, i) => {
          const m = L.circleMarker(v, { radius: 6, color: '#fff', fillColor: '#0d9488', fillOpacity: 1, weight: 2 }).addTo(map)
            .bindTooltip(`vertex ${i + 1} — click to remove`, { direction: 'top' });
          m.on('click', (e: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(e);
            setVertices(vs => vs.filter((_, idx) => idx !== i));
          });
          vertexMarkersRef.current.push(m);
        });
        if (vertices.length >= 2) {
          editPolygonRef.current = L.polygon(vertices, { color: '#0d9488', weight: 2, dashArray: '5 5', fillOpacity: 0.12 }).addTo(map);
        }
        map.panTo(vertices[0], { animate: true });
      }
    }

    if (!editorOpen) {
      /* editor closed → clean the editor overlays (saved fences remain) */
      centerMarkerRef.current?.remove(); centerMarkerRef.current = null;
      editCircleRef.current?.remove(); editCircleRef.current = null;
      editPolygonRef.current?.remove(); editPolygonRef.current = null;
      vertexMarkersRef.current.forEach(m => m.remove()); vertexMarkersRef.current = [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng, radius, drawMode, editorOpen, vertices]);

  /* ── 4. Nominatim address search (via our /api/geo/search proxy —
   * server-side UA per Nominatim policy, works behind office NATs) ── */
  const runSearch = async () => {
    const q = search.trim();
    if (!q) return;
    setSearching(true); setResults([]);
    try {
      const res = await fetch(`/api/geo/search?q=${encodeURIComponent(q)}&limit=5`);
      const data = await res.json() as { results?: Array<{ label: string; lat: number; lng: number }>; error?: string };
      setResults(data.results || []);
      if (!data.results?.length) {
        toast(data.error || `No address found for "${q}" — try a shorter query (e.g. "Koramangala Bengaluru") or click the map.`, { icon: '🗺️' });
      }
    } catch {
      setResults([]);
      toast('Address search failed — type coordinates or click the map instead.', { icon: '🗺️' });
    }
    setSearching(false);
  };

  /* search-as-you-type (debounced) — no Find-click needed */
  useEffect(() => {
    const q = search.trim();
    if (q.length < 4) { setResults([]); return; }
    const t = setTimeout(() => { runSearch(); }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const gotoResult = (r: { label: string; lat: number; lng: number }, setCenter: boolean) => {
    mapRef.current?.flyTo([r.lat, r.lng], 16);
    setResults([]);
    if (setCenter && drawMode === 'circle') {
      setForm(f => ({ ...f, centerLat: r.lat.toFixed(6), centerLng: r.lng.toFixed(6) }));
    }
  };

  /* ── "My view": fly the map to the user's REAL GPS position ──
   * Leaflet's bare map.locate() can silently serve a cached / low-accuracy
   * fix (no maximumAge) and gives no user feedback when it fails. We ask the
   * browser directly for a FRESH high-accuracy fix instead (maximumAge: 0
   * forbids caching), then fly there ourselves.
   * A fix worse than ±200 m is a NETWORK/IP position (the "±50000 m"
   * symptom) that can be kilometres off — flying there would send the view
   * to a WRONG location. Retry once for real GPS; if still coarse, refuse
   * to move and say why. */
  const [locating, setLocating] = useState(false);
  const gotoMyLocation = () => {
    if (!navigator.geolocation) {
      toast('GPS is not available in this browser — search an address instead.', { icon: '📡' });
      return;
    }
    setLocating(true);
    const fly = (lat: number, lng: number, acc: number) => {
      setLocating(false);
      mapRef.current?.flyTo([lat, lng], 16);
      toast(`Map moved to your GPS location (${lat.toFixed(4)}, ${lng.toFixed(4)}) (±${Math.round(acc)} m)`, { icon: '📡' });
    };
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (accuracy > 200) {
          navigator.geolocation.getCurrentPosition(
            p2 => {
              if (p2.coords.accuracy > 200) {
                setLocating(false);
                toast(`Location fix too imprecise (±${Math.round(p2.coords.accuracy)} m — an approximate NETWORK position, not real GPS, which can be kilometres off). Map NOT moved to it — move outdoors or near a window and press again, or search the address.`, { icon: '📡' });
              } else {
                fly(p2.coords.latitude, p2.coords.longitude, p2.coords.accuracy);
              }
            },
            () => { setLocating(false); toast('GPS timed out on the precision retry — press again outdoors or search an address.', { icon: '📡' }); },
            { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
          );
        } else {
          fly(latitude, longitude, accuracy);
        }
      },
      err => {
        setLocating(false);
        const why = err.code === err.PERMISSION_DENIED
          ? 'Location permission denied — allow access in the browser address bar.'
          : err.code === err.TIMEOUT
            ? 'GPS timed out — move to open sky / check device location settings.'
            : 'GPS position unavailable — try again or search an address.';
        toast(why, { icon: '📡' });
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  };

  return (
    <div className="space-y-2.5">
      {/* toolbar: search + mode */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center rounded-xl border border-thb-border bg-white px-2.5 h-9 flex-1 min-w-[220px]">
          <FiSearch className="w-3.5 h-3.5 text-thb-text-muted shrink-0" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); runSearch(); } }}
            placeholder="Search an address / office (Nominatim)…"
            className="flex-1 min-w-[120px] px-2 text-[12px] font-medium text-thb-text-primary outline-none"
          />
          <button onClick={runSearch} disabled={searching}
            className="text-[11px] font-bold rounded-lg px-2.5 py-1 bg-teal-50 text-teal-700 border border-teal-200 hover:bg-teal-100 disabled:opacity-50">
            {searching ? '…' : 'Find'}
          </button>
        </div>
        {editorOpen && (
          <div className="flex rounded-xl border border-thb-border bg-white overflow-hidden h-9">
            <button onClick={() => { setDrawMode('circle'); }}
              className={`inline-flex items-center gap-1.5 px-3 text-[11.5px] font-bold transition-colors ${drawMode === 'circle' ? 'bg-teal-50 text-teal-700 border-b-2 border-teal-600' : 'text-thb-text-secondary hover:bg-slate-50'}`}>
              <FiCircle className="w-3.5 h-3.5" /> Radius circle
            </button>
          </div>
        )}
        <button onClick={gotoMyLocation} disabled={locating}
          title="Fly to my location"
          className="inline-flex items-center gap-1.5 rounded-xl px-3 h-9 text-[11.5px] font-bold border border-thb-border bg-white text-thb-text-secondary hover:border-teal-200 hover:text-teal-600 disabled:opacity-60 transition-colors">
          <FiCrosshair className={`w-3.5 h-3.5 ${locating ? 'animate-pulse' : ''}`} /> {locating ? 'Locating…' : 'My view'}
        </button>
      </div>

      {/* search results */}
      {results.length > 0 && (
        <div className="rounded-xl border border-teal-200 bg-teal-50/60 divide-y divide-teal-100">
          {results.map((r, i) => (
            <div key={i} className="px-3.5 py-2 flex items-center gap-2">
              <span className="flex-1 text-[11.5px] text-thb-text-primary leading-snug">{r.label}</span>
              <button onClick={() => gotoResult(r, false)}
                className="text-[10.5px] font-bold rounded-lg px-2 py-1 border border-thb-border bg-white text-thb-text-secondary hover:border-teal-200">Go</button>
              <button onClick={() => gotoResult(r, true)}
                className="text-[10.5px] font-bold rounded-lg px-2 py-1 bg-teal-600 text-white hover:bg-teal-700">Set center</button>
            </div>
          ))}
        </div>
      )}

      {/* the map */}
      <div ref={hostRef}
        className="w-full h-[420px] rounded-2xl border border-thb-border bg-slate-100 overflow-hidden"
        style={{ zIndex: 0 }} />

      {/* status strip */}
      <div className="flex items-start gap-1.5 text-[10.5px] text-thb-text-muted">
        <FiInfo className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <span className="leading-relaxed">
          {editorOpen ? (
            drawMode === 'circle'
              ? 'Click the map (or drag the pin) to drop the fence center — the latitude/longitude fields fill in automatically. The circle redraws as you change the radius.'
              : `Click to add vertices; click a vertex to remove it. ${vertices.length} plotted — 3+ closes the area. The polygon is saved as standard GeoJSON [lng, lat].`
          ) : (
            'Admin-only map: existing fences are drawn live from the database (green active / orange dashed paused). Employees never load this map — their punch sends GPS to the server for Turf.js validation.'
          )}
          {!tilesOk && ' · OpenFreeMap unreachable — showing OpenStreetMap tiles.'}
        </span>
      </div>
    </div>
  );
}
