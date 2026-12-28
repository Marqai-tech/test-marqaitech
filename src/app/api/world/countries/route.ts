/**
 * GET /api/world/countries — world reference data for the Company Settings
 * page (countries + currencies + primary time zones, ~250 entries).
 *
 * Live sources (free, no API key, CORS-open):
 *   1. jsDelivr CDN  — dr5hn/countries-states-cities-database (MIT licence)
 *   2. GitHub raw    — same dataset, used if the CDN is unreachable
 *   3. Bundled snapshot — src/data/world-countries.json, generated from the
 *      same dataset, so the page ALWAYS renders even when both upstreams fail.
 *
 * Responses are compact ({n,c2,rg,em,ph,cur,curN,curS,tz} per country) and
 * cached: 6h in the server's memory, 30 min in the browser, 6h on the CDN edge.
 */
import { NextResponse } from 'next/server';
import snapshot from '../../../../data/world-countries.json';

export const dynamic = 'force-dynamic';

type WorldCountry = { n: string; c2: string; rg: string; em: string; ph: string; cur: string; curN: string; curS: string; tz: string };
type RawTz = { zoneName: string; gmtOffset: number; gmtOffsetName: string };
type RawCountry = {
  name: string; iso2: string; emoji?: string; phonecode: string; capital?: string;
  currency: string; currency_name: string; currency_symbol?: string; region: string; timezones: RawTz[];
};

// Curated primary IANA zone for well-known multi-timezone countries (the raw
// dataset sorts zones by gmtOffset ascending, so tz[0] is wrong for US/RU/AU…)
const PRIMARY_ZONE_OVERRIDE: Record<string, string> = {
  US: 'America/New_York', CA: 'America/Toronto', RU: 'Europe/Moscow', AU: 'Australia/Sydney',
  BR: 'America/Sao_Paulo', MX: 'America/Mexico_City', AR: 'America/Argentina/Buenos_Aires',
  CL: 'America/Santiago', CO: 'America/Bogota', PE: 'America/Lima', EC: 'America/Guayaquil',
  VE: 'America/Caracas', BO: 'America/La_Paz', PY: 'America/Asuncion', UY: 'America/Montevideo',
  CN: 'Asia/Shanghai', ID: 'Asia/Jakarta', KZ: 'Asia/Almaty', MN: 'Asia/Ulaanbaatar',
  PG: 'Pacific/Port_Moresby', NZ: 'Pacific/Auckland', GL: 'America/Nuuk', FM: 'Pacific/Pohnpei',
  KI: 'Pacific/Tarawa', CD: 'Africa/Kinshasa', FR: 'Europe/Paris', ES: 'Europe/Madrid',
  PT: 'Europe/Lisbon', UA: 'Europe/Kyiv', TR: 'Europe/Istanbul', MY: 'Asia/Kuala_Lumpur',
  AQ: 'Antarctica/McMurdo', BV: 'Antarctica/Bouvet', HM: 'Antarctica/Mawson',
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

function pickPrimaryZone(c: RawCountry): string {
  const override = PRIMARY_ZONE_OVERRIDE[c.iso2];
  const zones: RawTz[] = c.timezones?.length ? c.timezones : [{ zoneName: 'UTC', gmtOffset: 0, gmtOffsetName: 'UTC' }];
  if (override) {
    const hit = zones.find((z) => z.zoneName === override);
    if (hit) return hit.zoneName;
  }
  if (c.capital) {
    const cap = norm(c.capital);
    const byCapital = zones.find((z) => norm(z.zoneName.split('/').pop() || '') === cap);
    if (byCapital) return byCapital.zoneName;
  }
  return zones[0].zoneName;
}

function normalize(raw: RawCountry[]): WorldCountry[] {
  return raw
    .filter((c) => c && c.name && c.iso2)
    .map((c) => ({
      n: c.name,
      c2: c.iso2,
      rg: c.region || 'Other',
      em: c.emoji || '',
      ph: `+${String(c.phonecode || '').replace(/\D/g, '')}`,
      cur: c.currency || '',
      curN: c.currency_name || '',
      curS: c.currency_symbol || '',
      tz: pickPrimaryZone(c),
    }))
    .sort((a, b) => a.n.localeCompare(b.n));
}

const CACHE_TTL = 6 * 60 * 60 * 1000;
let cache: { at: number; source: string; countries: WorldCountry[] } | null = null;

const SOURCES = [
  { name: 'jsdelivr', url: 'https://cdn.jsdelivr.net/gh/dr5hn/countries-states-cities-database@master/json/countries.json' },
  { name: 'github', url: 'https://raw.githubusercontent.com/dr5hn/countries-states-cities-database/master/json/countries.json' },
];

async function fetchLive(): Promise<{ source: string; countries: WorldCountry[] } | null> {
  for (const s of SOURCES) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 6000);
      const res = await fetch(s.url, { signal: ctl.signal, headers: { accept: 'application/json' }, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = (await res.json()) as unknown;
      if (!Array.isArray(json) || json.length < 200) continue;
      const countries = normalize(json as RawCountry[]);
      if (countries.length >= 200) return { source: s.name, countries };
    } catch {
      // try the next source
    }
  }
  return null;
}

function jsonResp(countries: WorldCountry[], source: string) {
  return NextResponse.json(
    { source, count: countries.length, countries },
    {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=1800, s-maxage=21600, stale-while-revalidate=86400',
      },
    }
  );
}

// GET /api/world/countries
export async function GET() {
  if (cache && Date.now() - cache.at < CACHE_TTL) {
    return jsonResp(cache.countries, cache.source);
  }
  const live = await fetchLive();
  if (live) {
    cache = { at: Date.now(), ...live };
    return jsonResp(live.countries, live.source);
  }
  const snap = snapshot as WorldCountry[];
  cache = { at: Date.now(), source: 'snapshot', countries: snap };
  return jsonResp(snap, 'snapshot');
}
