import { NextRequest, NextResponse } from 'next/server';
import { getAuthInfo } from '@/lib/companyScope';
import Holidays from 'date-holidays';

/**
 * Holiday-data route backed by the `date-holidays` npm package (v3.40.1).
 *
 * Why a package instead of Calendarific: date-holidays ships its dataset
 * inside the app (207 countries, India with 35 states/UTs) — no API key,
 * no quota, no external network call, works offline. The route resolves
 * the (country, state, year) via the package and returns rows shaped for
 * the import wizard on the holiday-master page.
 *
 * GET /api/holidays/source?year=2027&country=IN&state=MH
 *   → { source: 'date-holidays', country, countryCode, state, stateCode,
 *       year, count, fetchedAt, holidays: [{ name, description, date,
 *       weekday, types[], primaryType, suggestedType, locations, weekend,
 *       note }] }
 *
 * GET /api/holidays/source?meta=1
 *   → { countries: { code: name }, states: { IN: { code: name } } }
 *
 * Errors surface as { error, hint } with the upstream HTTP status preserved.
 */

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

// date-holidays `type` values → our Holiday.type vocabulary.
function mapType(types: string[], primaryType?: string): string {
  const joined = (types || []).map(t => String(t).toLowerCase()).join(' ');
  const pt = String(primaryType || '').toLowerCase();
  if (joined.includes('public') || pt.includes('public')) return 'public';
  if (joined.includes('observance') || pt.includes('observance')) return 'observance';
  if (joined.includes('optional') || pt.includes('optional')) return 'optional';
  return 'public';
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function isoDate(d: string): string {
  return d && d.length >= 10 ? d.slice(0, 10) : d
}

function dowOf(d: string): number {
  return new Date(d + 'T00:00:00').getDay()
}

export async function GET(req: NextRequest) {
  // Auth guard: holiday data itself is public, but this is an internal
  // admin endpoint on the HRMS domain — keep the same signed-in staff check
  // as /api/holidays (admin-family roles) so the route is not a probe surface.
  const auth = await getAuthInfo(req);
  if (!auth) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: corsHeaders() });
  }
  if (!['super_admin', 'tenant_admin', 'ceo', 'admin', 'manager'].includes(auth.role)) {
    return NextResponse.json({ error: 'You do not have permission to import holidays' }, { status: 403, headers: corsHeaders() });
  }

  const url = new URL(req.url);

  // ── meta branch: countries + states lists for the wizard dropdowns ──
  if (url.searchParams.get('meta') === '1') {
    const hd = new Holidays();
    const countries = hd.getCountries('en');
    const states: Record<string, Record<string, string>> = {};
    for (const code of Object.keys(countries)) {
      try {
        const q = hd.query(code);
        if (q && Object.keys(q).length) states[code] = q;
      } catch { /* country has no subdivisions in the dataset */ }
    }
    return NextResponse.json(
      { source: 'date-holidays', countries, states, fetchedAt: new Date().toISOString() },
      { headers: corsHeaders() }
    );
  }

  const yearParam = url.searchParams.get('year') || String(new Date().getFullYear() + 1);
  const year = parseInt(yearParam, 10);
  const countryCode = (url.searchParams.get('country') || 'IN').toUpperCase();
  const stateCode = (url.searchParams.get('state') || '').toUpperCase();

  if (!/^\d{4}$/.test(yearParam) || Number.isNaN(year) || year < 1900 || year > 2199) {
    return NextResponse.json(
      { error: 'Invalid year', hint: 'Year must be a 4-digit number between 1900 and 2199.' },
      { status: 400, headers: corsHeaders() }
    );
  }

  const hd = new Holidays();

  // Validate country against the package's dataset before init().
  const countries = hd.getCountries('en');
  if (!(countryCode in countries)) {
    return NextResponse.json(
      { error: 'Unsupported country code', hint: `date-holidays knows ${Object.keys(countries).length} countries. Use an ISO alpha-2 code like IN, US, GB.` },
      { status: 400, headers: corsHeaders() }
    );
  }
  const countryName = countries[countryCode];

  // Validate state if provided.
  let stateName: string | null = null;
  if (stateCode) {
    const states = hd.query(countryCode) || {};
    if (!(stateCode in states)) {
      return NextResponse.json(
        { error: 'Unknown state code for ' + countryCode, hint: `Valid codes: ${Object.keys(states).slice(0, 40).join(', ')}` },
        { status: 400, headers: corsHeaders() }
      );
    }
    stateName = states[stateCode];
  }

  try {
    hd.init(countryCode, stateCode || undefined);
    const raw = hd.getHolidays(year, 'en') || [];
    const rows: Array<Record<string, unknown>> = raw.map(h => {
      const date = isoDate(String(h.date || ''));
      const types = [h.type].filter(Boolean).map(String);
      const weekday = WEEKDAYS[dowOf(date)];
      const weekend = dowOf(date) === 0 || dowOf(date) === 6;
      return {
        name: String(h.name || 'Holiday'),
        description: h.note ? String(h.note) : '',
        date,
        weekday,
        types,
        primaryType: String(h.type || 'public'),
        locations: stateName || countryName,
        weekend,
        suggestedType: mapType(types, String(h.type || '')),
        note: h.note ? String(h.note) : '',
      };
    })
      .filter(r => r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return NextResponse.json(
      {
        source: 'date-holidays',
        country: countryName,
        countryCode,
        state: stateName,
        stateCode: stateCode || null,
        year,
        count: rows.length,
        fetchedAt: new Date().toISOString(),
        holidays: rows,
      },
      { headers: corsHeaders() }
    );
  } catch (e) {
    return NextResponse.json(
      { error: 'Failed to resolve holidays', hint: e instanceof Error ? e.message : 'init failed' },
      { status: 400, headers: corsHeaders() }
    );
  }
}
