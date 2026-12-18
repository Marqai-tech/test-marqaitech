/**
 * Geocoding proxy — Nominatim address search for the Geo Fencing fence map.
 *
 * WHY a proxy (not a direct browser → nominatim.openstreetmap.org call):
 *  - Nominatim's usage policy requires a valid User-Agent; browsers cannot
 *    set one (forbidden header), so requests can be blocked or throttled
 *    per-IP at the office NAT — the direct call works for some users and
 *    silently fails for others ("search bar not working").
 *  - This route adds the UA + a sane Accept header, caches briefly, and
 *    degrades gracefully (5 results, `[]` on failure — the UI shows a toast).
 *
 * GET /api/geo/search?q=<query>&limit=5
 *   → [{ label, lat, lng }] (label = display_name)
 */
import { NextResponse } from 'next/server';

const UA = '3boxes-hrms-geo-fence-editor/1.0 (HRMS admin map search)';
const CACHE_MS = 60_000;

type Cached = { at: number; data: Array<{ label: string; lat: number; lng: number }> };
const cache = new Map<string, Cached>();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return NextResponse.json({ results: [] });
  const limit = Math.min(Number(url.searchParams.get('limit') || 5) || 5, 8);

  const hit = cache.get(q);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json({ results: hit.data });
  }

  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&addressdetails=0&limit=${limit}&q=${encodeURIComponent(q)}`,
      {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) throw new Error(`nominatim ${res.status}`);
    const raw = (await res.json()) as Array<{ display_name: string; lat: string; lon: string }>;
    const results = (raw || []).map(r => ({
      label: r.display_name,
      lat: Number(r.lat),
      lng: Number(r.lon),
    })).filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lng));
    cache.set(q, { at: Date.now(), data: results });
    return NextResponse.json({ results });
  } catch {
    /* upstream blocked/slow — return empty so the UI can show a clear toast */
    return NextResponse.json({ results: [], error: 'Address search is unavailable right now — type coordinates or click the map instead.' });
  }
}
