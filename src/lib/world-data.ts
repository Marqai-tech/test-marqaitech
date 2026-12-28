'use client';

/**
 * World reference data for Company Settings — countries, currencies and time
 * zones, entirely from free resources (no API keys):
 *
 *   Countries / currencies · /api/world/countries — the free MIT
 *     dr5hn/countries-states-cities-dataset (jsDelivr + GitHub, with a bundled
 *     snapshot fallback) served compact and cached in localStorage for 6h.
 *   Time zones · the browser's own Intl IANA database via
 *     Intl.supportedValuesOf('timeZone') — every world zone with its current
 *     GMT offset. Falls back to the four legacy reference zones.
 *
 * Stored value shapes stay byte-compatible with previously saved settings:
 *   country  → 'India'                       (plain name)
 *   currency → 'Indian Rupee (INR)'          ('Name (CODE)')
 *   timezone → '(GMT+5:30) Asia/Kolkata'     ('(GMT±H:MM) Zone')
 */
import { useEffect, useState, useSyncExternalStore } from 'react';

export type WorldCountry = { n: string; c2: string; rg: string; em: string; ph: string; cur: string; curN: string; curS: string; tz: string };

const LS_KEY = 'world-countries-v1';
const LS_TTL = 6 * 60 * 60 * 1000;

let memCountries: WorldCountry[] | null = null;
let memPromise: Promise<WorldCountry[]> | null = null;

function fromLocalStorage(): WorldCountry[] | null {
  try {
    const raw = window.localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; countries: WorldCountry[] };
    if (!parsed?.countries?.length || Date.now() - parsed.at > LS_TTL) return null;
    return parsed.countries;
  } catch {
    return null;
  }
}

function toLocalStorage(countries: WorldCountry[]) {
  try {
    window.localStorage.setItem(LS_KEY, JSON.stringify({ at: Date.now(), countries }));
  } catch {
    /* private mode / quota — memory cache still applies */
  }
}

export function fetchWorldCountries(): Promise<WorldCountry[]> {
  if (memCountries) return Promise.resolve(memCountries);
  if (memPromise) return memPromise;
  const cached = typeof window !== 'undefined' ? fromLocalStorage() : null;
  if (cached) {
    memCountries = cached;
    return Promise.resolve(cached);
  }
  memPromise = (async () => {
    try {
      const res = await fetch('/api/world/countries');
      const json = await res.json();
      const countries = (Array.isArray(json?.countries) && json.countries.length ? json.countries : []) as WorldCountry[];
      if (!countries.length) throw new Error('empty world data');
      memCountries = countries;
      toLocalStorage(countries);
      return countries;
    } catch (err) {
      memPromise = null; // allow a fresh retry on the next mount
      throw err;
    }
  })();
  return memPromise;
}

export type WorldDataState = 'loading' | 'ready' | 'error';

export function useWorldCountries(): { countries: WorldCountry[]; state: WorldDataState } {
  const [countries, setCountries] = useState<WorldCountry[]>(memCountries || []);
  const [state, setState] = useState<WorldDataState>(memCountries ? 'ready' : 'loading');
  useEffect(() => {
    if (memCountries) return;
    let cancelled = false;
    fetchWorldCountries()
      .then((c) => {
        if (!cancelled) {
          setCountries(c);
          setState('ready');
        }
      })
      .catch(() => {
        if (!cancelled) setState('error');
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return { countries, state };
}

export function findCountry(countries: WorldCountry[], name: string): WorldCountry | undefined {
  return countries.find((c) => c.n === name);
}

/* ── countries → optgroups ── */

const REGION_ORDER = ['Asia', 'Europe', 'Americas', 'Africa', 'Oceania', 'Polar', 'Other'];

export function countryGroups(countries: WorldCountry[]): Array<{ region: string; items: WorldCountry[] }> {
  const map = new Map<string, WorldCountry[]>();
  for (const c of countries) {
    const rg = REGION_ORDER.includes(c.rg) ? c.rg : 'Other';
    if (!map.has(rg)) map.set(rg, []);
    map.get(rg)!.push(c);
  }
  return [...map.entries()]
    .sort((a, b) => REGION_ORDER.indexOf(a[0]) - REGION_ORDER.indexOf(b[0]))
    .map(([region, items]) => ({ region, items: items.sort((x, y) => x.n.localeCompare(y.n)) }));
}

/* ── currencies ── */

// Exact labels already stored by earlier saves — keep them canonical so
// existing settings always match an option.
export const CURRENCY_LABELS: Record<string, string> = {
  INR: 'Indian Rupee (INR)',
  USD: 'US Dollar (USD)',
  AED: 'UAE Dirham (AED)',
  EUR: 'Euro (EUR)',
  GBP: 'Pound Sterling (GBP)',
};

const LOWER_WORDS = new Set(['and', 'of', 'the', 'de', 'da']);

export function currencyLabel(cur: string, curN: string): string {
  if (CURRENCY_LABELS[cur]) return CURRENCY_LABELS[cur];
  if (!cur) return '';
  const name = (curN || cur)
    .split(/\s+/)
    .map((w, i) => (i > 0 && LOWER_WORDS.has(w.toLowerCase()) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
  return `${name} (${cur})`;
}

export function currencyOptions(countries: WorldCountry[]): string[] {
  const seen = new Map<string, string>();
  for (const c of countries) {
    if (!c.cur || seen.has(c.cur)) continue;
    seen.set(c.cur, currencyLabel(c.cur, c.curN));
  }
  for (const [code, label] of Object.entries(CURRENCY_LABELS)) {
    if (!seen.has(code)) seen.set(code, label);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/* ── time zones (Intl IANA database) ── */

export const LEGACY_TIMEZONES = ['(GMT+5:30) Asia/Kolkata', '(GMT+4:00) Asia/Dubai', '(GMT+8:00) Asia/Singapore', '(GMT+0:00) Europe/London'];

/** Current offset of an IANA zone in minutes east of UTC (DST-aware). */
export function tzOffsetMinutes(zone: string, at: Date = new Date()): number | null {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = dtf.formatToParts(at);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const y = get('year'), mo = get('month'), d = get('day'), h = get('hour'), mi = get('minute'), s = get('second');
    if ([y, mo, d, h, mi, s].some((v) => Number.isNaN(v))) return null;
    const asUTC = Date.UTC(y, mo - 1, d, h, mi, s);
    return Math.round((asUTC - at.getTime()) / 60000);
  } catch {
    return null;
  }
}

/** '(GMT+5:30) Asia/Kolkata' — the exact legacy label shape. */
export function tzLabel(zone: string, at: Date = new Date()): string {
  const min = tzOffsetMinutes(zone, at);
  if (min === null) return zone;
  const abs = Math.abs(min);
  return `(GMT${min < 0 ? '-' : '+'}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}) ${zone}`;
}

export type TzGroup = { offsetLabel: string; minutes: number; zones: string[] };

/** All world time zones grouped by GMT offset, sorted east from UTC. */
export function timezoneGroups(): TzGroup[] {
  let zones: string[] = LEGACY_TIMEZONES.map((l) => l.split(') ')[1]);
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (typeof supported === 'function') {
      const all = supported('timeZone');
      if (Array.isArray(all) && all.length) zones = all;
    }
  } catch {
    /* keep the legacy zones */
  }
  const groups = new Map<number, { offsetLabel: string; minutes: number; zones: string[] }>();
  for (const zone of zones) {
    const min = tzOffsetMinutes(zone) ?? 0;
    if (!groups.has(min)) {
      const abs = Math.abs(min);
      groups.set(min, {
        offsetLabel: `(GMT${min < 0 ? '-' : '+'}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')})`,
        minutes: min,
        zones: [],
      });
    }
    groups.get(min)!.zones.push(tzLabel(zone));
  }
  return [...groups.values()]
    .sort((a, b) => a.minutes - b.minutes || a.offsetLabel.localeCompare(b.offsetLabel))
    .map((g) => ({ ...g, zones: g.zones.sort((x, y) => x.localeCompare(y)) }));
}

// Client snapshot is computed once and cached (useSyncExternalStore requires a
// stable reference); the server snapshot is empty, so SSR markup matches the
// first client render and the full list fills in after hydration.
let tzCache: TzGroup[] | null = null;
const tzSubscribe = () => () => {};

/** World time-zone optgroups — [] during SSR, full IANA list on the client. */
export function useWorldTimezones(): TzGroup[] {
  return useSyncExternalStore(
    tzSubscribe,
    () => (tzCache ||= timezoneGroups()),
    () => []
  );
}

/* ── option helpers ── */

/** Keep a stored value selectable even when it is not part of the dataset. */
export function withCurrent(options: string[], value: string): string[] {
  if (value && !options.includes(value)) return [value, ...options];
  return options;
}
