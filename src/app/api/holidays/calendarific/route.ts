import { NextRequest, NextResponse } from 'next/server';

/**
 * Calendarific holiday-data proxy (server-side).
 *
 * Why a proxy: Calendarific keys must stay private (their own docs) and every
 * call counts against the monthly quota, so the browser never talks to
 * calendarific.com directly — this route injects the key from env, caches a
 * (country, year, location) response for 24h, and maps Indian PIN codes to
 * ISO-3166-2 subdivision codes (the API's `location` parameter).
 *
 * GET /api/holidays/calendarific?year=2027&country=IN&pincode=380001
 *   → { source, country, year, location, stateName, pincode, fetchedAt,
 *       holidays: [{ name, description, date, types[], primaryType,
 *                    locations, weekend, suggestedType }] }
 *
 * Errors surface as { error, hint } with the upstream HTTP status preserved.
 */

// ─── Indian PIN-code prefix → state mapping (ISO-3166-2 subdivision) ────────
// India PINs are 6 digits; the first two digits identify the postal circle.
// This table maps the 2-digit prefix ranges to states Calendarific supports
// via `location=in-xx`. Ranges follow the India Post postal-circle layout.
const PIN_PREFIXES: Array<{ min: number; max: number; code: string; name: string }> = [
  { min: 11, max: 12, code: 'in-dl', name: 'Delhi' },
  { min: 13, max: 14, code: 'in-hr', name: 'Haryana' },
  { min: 15, max: 16, code: 'in-pb', name: 'Punjab' },
  { min: 17, max: 17, code: 'in-hp', name: 'Himachal Pradesh' },
  { min: 18, max: 19, code: 'in-up', name: 'Uttar Pradesh' },
  { min: 20, max: 28, code: 'in-up', name: 'Uttar Pradesh' },
  { min: 30, max: 34, code: 'in-rj', name: 'Rajasthan' },
  { min: 36, max: 36, code: 'in-gj', name: 'Gujarat (Daman)' },
  { min: 37, max: 39, code: 'in-gj', name: 'Gujarat' },
  { min: 40, max: 44, code: 'in-mh', name: 'Maharashtra' },
  { min: 45, max: 48, code: 'in-mp', name: 'Madhya Pradesh' },
  { min: 49, max: 49, code: 'in-cg', name: 'Chhattisgarh' },
  { min: 50, max: 53, code: 'in-tg', name: 'Telangana' },
  { min: 56, max: 59, code: 'in-ap', name: 'Andhra Pradesh' },
  { min: 60, max: 60, code: 'in-tn', name: 'Tamil Nadu (Chennai)' },
  { min: 50, max: 50, code: 'in-tg', name: 'Telangana (Hyderabad)' },
  { min: 53, max: 53, code: 'in-ka', name: 'Karnataka (Bengaluru)' },
  { min: 56, max: 56, code: 'in-tn', name: 'Tamil Nadu' },
  { min: 60, max: 64, code: 'in-tn', name: 'Tamil Nadu' },
  { min: 67, max: 69, code: 'in-ka', name: 'Karnataka' },
  { min: 70, max: 74, code: 'in-wb', name: 'West Bengal' },
  { min: 75, max: 77, code: 'in-or', name: 'Odisha' },
  { min: 78, max: 78, code: 'in-as', name: 'Assam' },
  { min: 79, max: 79, code: 'in-ml', name: 'Meghalaya / NE states' },
  { min: 80, max: 80, code: 'in-as', name: 'Assam' },
  { min: 78, max: 78, code: 'in-as', name: 'Assam' },
  { min: 84, max: 85, code: 'in-br', name: 'Bihar / Jharkhand' },
  { min: 82, max: 82, code: 'in-up', name: 'Uttar Pradesh (Varanasi)' },
  { min: 83, max: 83, code: 'in-jh', name: 'Jharkhand' },
  { min: 86, max: 86, code: 'in-br', name: 'Bihar (Muzaffarpur)' },
  { min: 87, max: 87, code: 'in-jh', name: 'Jharkhand (Jamshedpur)' },
  { min: 88, max: 88, code: 'in-wb', name: 'West Bengal (Siliguri)' },
  { min: 90, max: 90, code: 'in-kl', name: 'Kerala' },
  { min: 91, max: 92, code: 'in-tn', name: 'Tamil Nadu' },
  { min: 93, max: 94, code: 'in-kl', name: 'Kerala' },
  { min: 95, max: 95, code: 'in-tn', name: 'Tamil Nadu (Kanyakumari)' },
  { min: 96, max: 96, code: 'in-mn', name: 'Manipur' },
  { min: 97, max: 97, code: 'in-mn', name: 'Manipur' },
  { min: 98, max: 98, code: 'in-mn', name: 'Manipur' },
  { min: 99, max: 99, code: 'in-mn', name: 'Manipur' },
  { min: 79, max: 79, code: 'in-mz', name: 'Mizoram' },
  { min: 744, max: 744, code: 'in-an', name: 'Andaman & Nicobar' },
  { min: 160, max: 160, code: 'in-ch', name: 'Chandigarh' },
  { min: 171, max: 171, code: 'in-hp', name: 'Himachal Pradesh' },
  { min: 140, max: 140, code: 'in-pb', name: 'Punjab (Mohali)' },
  { min: 201, max: 201, code: 'in-up', name: 'Uttar Pradesh (Noida)' },
  { min: 122, max: 122, code: 'in-hr', name: 'Haryana (Gurugram)' },
  { min: 400, max: 400, code: 'in-mh', name: 'Maharashtra (Mumbai)' },
  { min: 560, max: 560, code: 'in-ka', name: 'Karnataka (Bengaluru)' },
  { min: 600, max: 600, code: 'in-tn', name: 'Tamil Nadu (Chennai)' },
  { min: 700, max: 700, code: 'in-wb', name: 'West Bengal (Kolkata)' },
  { min: 500, max: 500, code: 'in-tg', name: 'Telangana (Hyderabad)' },
  { min: 380, max: 380, code: 'in-gj', name: 'Gujarat (Ahmedabad)' },
  { min: 110, max: 110, code: 'in-dl', name: 'Delhi (New Delhi)' },
];

function pinToState(pin: string): { code: string; name: string } | null {
  if (!/^\d{6}$/.test(pin)) return null;
  const prefix = parseInt(pin.slice(0, 3), 10); // 3-digit district code
  const two = parseInt(pin.slice(0, 2), 10);
  // Prefer the tighter 3-digit district match, then the 2-digit circle.
  const district = PIN_PREFIXES.find(p => prefix >= p.min && prefix <= p.max && p.min >= 100);
  if (district) return { code: district.code, name: district.name };
  const circle = PIN_PREFIXES.find(p => two >= p.min && two <= p.max && p.min < 100);
  if (circle) return { code: circle.code, name: circle.name };
  return null;
}

// ─── 24h in-memory cache (Calendarific advises caching; quota is monthly) ──
type CacheEntry = { at: number; body: unknown };
const CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders() });
}

// Calendarific `type` values → our Holiday.type vocabulary.
function mapType(types: string[], primaryType?: string): string {
  const joined = (types || []).map(t => String(t).toLowerCase()).join(' ');
  const pt = String(primaryType || '').toLowerCase();
  if (joined.includes('national') || pt.includes('federal')) return 'public';
  if (joined.includes('observance') || pt.includes('observance')) return 'observance';
  if (joined.includes('religious')) return 'festival';
  if (joined.includes('local') || pt.includes('local')) return 'state';
  return 'public';
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const year = url.searchParams.get('year') || String(new Date().getFullYear() + 1);
  const country = (url.searchParams.get('country') || 'IN').toUpperCase();
  const pincode = url.searchParams.get('pincode')?.trim() || '';
  const location = url.searchParams.get('location')?.trim() || '';
  const qtype = url.searchParams.get('type')?.trim() || '';

  const apiKey = process.env.CALENDARIFIC_API_KEY || process.env.CALENDARIFIC_KEY || '';
  if (!apiKey) {
    return NextResponse.json(
      { error: 'Calendarific API key is not configured', hint: 'Set CALENDARIFIC_API_KEY in the environment (.env locally, Vercel env in production) and retry.' },
      { status: 503, headers: corsHeaders() }
    );
  }

  // Location resolution: manual ISO code wins, else derive from PIN code.
  let loc = location;
  let stateName: string | null = null;
  if (!loc && pincode) {
    const st = pinToState(pincode);
    if (st) { loc = st.code; stateName = st.name; }
    else {
      return NextResponse.json(
        { error: 'Invalid PIN code', hint: 'Enter a 6-digit Indian PIN code (e.g. 380001 for Gujarat, 560001 for Karnataka).' },
        { status: 400, headers: corsHeaders() }
      );
    }
  }

  // Overridable base URL — lets local tests point this proxy at a mock.
  const base = process.env.CALENDARIFIC_BASE_URL || 'https://calendarific.com/api/v2';

  const params = new URLSearchParams({ api_key: apiKey, country, year });
  if (loc) params.set('location', loc);
  if (qtype) params.set('type', qtype);

  const cacheKey = `${country}-${year}-${loc}-${qtype}`;
  const hit = CACHE.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    const body = hit.body as Record<string, unknown>;
    return NextResponse.json(
      { ...body, cached: true, fetchedAt: new Date(hit.at).toISOString() },
      { headers: corsHeaders() }
    );
  }

  try {
    const res = await fetch(`${base}/holidays?${params.toString()}`, {
      // Calendarific responds within seconds; 15s guards a stuck request.
      signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/json' },
    });
    const json = await res.json().catch(() => ({}));

    if (!res.ok || json?.meta?.code !== 200) {
      const et = json?.meta?.error_type || `HTTP ${res.status}`;
      const ed = json?.meta?.error_detail || '';
      return NextResponse.json(
        { error: `Calendarific: ${et}`, hint: ed || 'Check the API key, plan limits (HTTP 429 = monthly quota exhausted) or parameters.' },
        { status: res.status || 502, headers: corsHeaders() }
      );
    }

    const raw = (json?.response?.holidays || []) as Array<Record<string, unknown>>;
    const holidays = raw.map(h => {
      const dateIso = String((h.date as Record<string, unknown>)?.iso || '').slice(0, 10);
      const dow = dateIso ? new Date(dateIso + 'T00:00:00').getDay() : 1;
      const types = (h.type as string[]) || [];
      return {
        name: String(h.name || 'Unnamed holiday'),
        description: String(h.description || '').replace(/\\n/g, ' ').slice(0, 240),
        date: dateIso,
        weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow],
        types,
        primaryType: String(h.primary_type || ''),
        locations: String(h.locations || ''),
        weekend: dow === 0 || dow === 6,
        suggestedType: mapType(types, String(h.primary_type || '')),
      };
    });

    const body = {
      source: 'calendarific',
      country,
      year,
      location: loc || null,
      locationName: stateName,
      pincode: pincode || null,
      count: holidays.length,
      fetchedAt: new Date().toISOString(),
      holidays,
    };
    CACHE.set(cacheKey, { at: Date.now(), body });
    return NextResponse.json(body, { headers: corsHeaders() });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json(
      { error: 'Calendarific request failed', hint: msg },
      { status: 502, headers: corsHeaders() }
    );
  }
}
