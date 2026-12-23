/**
 * GET /api/geo/pincode?pin=500081
 *
 * Pin-code → location lookup for the Company Module address blocks
 * (Company / Plant / Branch forms auto-fill Taluka, City, District, State
 * and Country from the PIN, per the reference "Company Module Masters").
 *
 * Strategy (mirrors /api/geo/search):
 *   1. Curated static table for the common corporate pin codes — instant and
 *      always available (the reference UI ships with these four).
 *   2. Live lookup against api.postalpincode.in (India Post public API),
 *      proxied server-side with a short cache so the browser never hits it
 *      directly and failures degrade gracefully (null fields, UI keeps the
 *      manual entry open).
 */
import { NextResponse } from 'next/server';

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

// [taluka, city, district, state, country]
const PIN_DB: Record<string, [string, string, string, string, string]> = {
  '500081': ['Serilingampally', 'Hyderabad', 'Rangareddy', 'Telangana', 'India'],
  '500084': ['Serilingampally', 'Hyderabad', 'Rangareddy', 'Telangana', 'India'],
  '500032': ['Shaikpet', 'Hyderabad', 'Hyderabad', 'Telangana', 'India'],
  '500016': ['Ameerpet', 'Hyderabad', 'Hyderabad', 'Telangana', 'India'],
  '411001': ['Pune City', 'Pune', 'Pune', 'Maharashtra', 'India'],
  '411014': ['Hadapsar', 'Pune', 'Pune', 'Maharashtra', 'India'],
  '560001': ['Bangalore North', 'Bengaluru', 'Bengaluru Urban', 'Karnataka', 'India'],
  '560066': ['Bellandur', 'Bengaluru', 'Bengaluru Urban', 'Karnataka', 'India'],
  '560103': ['Whitefield', 'Bengaluru', 'Bengaluru Urban', 'Karnataka', 'India'],
  '600001': ['Egmore', 'Chennai', 'Chennai', 'Tamil Nadu', 'India'],
  '600096': ['Perungudi', 'Chennai', 'Chennai', 'Tamil Nadu', 'India'],
  '400001': ['Fort', 'Mumbai', 'Mumbai', 'Maharashtra', 'India'],
  '400051': ['Bandra East', 'Mumbai', 'Mumbai Suburban', 'Maharashtra', 'India'],
  '400076': ['Andheri East', 'Mumbai', 'Mumbai Suburban', 'Maharashtra', 'India'],
  '110001': ['Connaught Place', 'New Delhi', 'New Delhi', 'Delhi', 'India'],
  '122002': ['Gurgaon', 'Gurugram', 'Gurugram', 'Haryana', 'India'],
  '201301': ['Noida', 'Noida', 'Gautam Buddha Nagar', 'Uttar Pradesh', 'India'],
  '380001': ['Ahmedabad', 'Ahmedabad', 'Ahmedabad', 'Gujarat', 'India'],
  '682016': ['Kochi', 'Ernakulam', 'Ernakulam', 'Kerala', 'India'],
  '700001': ['Kolkata', 'Kolkata', 'Kolkata', 'West Bengal', 'India'],
  '500019': ['Begum Bazar', 'Hyderabad', 'Hyderabad', 'Telangana', 'India'],
  '500073': ['Madhapur', 'Hyderabad', 'Rangareddy', 'Telangana', 'India'],
  '500090': ['Gachibowli', 'Hyderabad', 'Rangareddy', 'Telangana', 'India'],
  '411045': ['Hinjewadi', 'Pune', 'Pune', 'Maharashtra', 'India'],
  '641001': ['Coimbatore South', 'Coimbatore', 'Coimbatore', 'Tamil Nadu', 'India'],
  '620001': ['Tiruchirappalli', 'Tiruchirappalli', 'Tiruchirappalli', 'Tamil Nadu', 'India'],
};

type Result = { taluka: string; city: string; district: string; state: string; country: string; source: 'table' | 'india-post' };

const CACHE_MS = 60 * 60 * 1000; // pin codes rarely change
const cache = new Map<string, { at: number; data: Result | null }>();

export async function GET(request: Request) {
  const url = new URL(request.url);
  const pin = (url.searchParams.get('pin') || '').replace(/\D/g, '').slice(0, 6);
  if (pin.length !== 6) {
    return NextResponse.json({ error: 'pin must be a 6-digit code' }, { status: 400, headers: corsHeaders() });
  }

  const hit = cache.get(pin);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json({ pin, found: !!hit.data, ...(hit.data || {}) }, { headers: corsHeaders() });
  }

  // 1. Static table
  const local = PIN_DB[pin];
  if (local) {
    const data: Result = { taluka: local[0], city: local[1], district: local[2], state: local[3], country: local[4], source: 'table' };
    cache.set(pin, { at: Date.now(), data });
    return NextResponse.json({ pin, found: true, ...data }, { headers: corsHeaders() });
  }

  // 2. India Post public API (best-effort, 6s timeout)
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const payload = await res.json();
      const rec = Array.isArray(payload) ? payload[0] : null;
      const office = Array.isArray(rec?.PostOffice) ? rec.PostOffice[0] : null;
      if (office?.District) {
        const data: Result = {
          taluka: String(office.Taluk || office.Block || office.District),
          city: String(office.Block || office.District),
          district: String(office.District),
          state: String(office.State),
          country: String(office.Country || 'India'),
          source: 'india-post',
        };
        cache.set(pin, { at: Date.now(), data });
        return NextResponse.json({ pin, found: true, ...data }, { headers: corsHeaders() });
      }
    }
  } catch {
    // fall through to "not found"
  }

  // Not found — cache briefly so we don't hammer the upstream for a bad pin
  cache.set(pin, { at: Date.now() - CACHE_MS + 60_000, data: null });
  return NextResponse.json({ pin, found: false, message: 'Pin code not found — please enter the location manually' }, { headers: corsHeaders() });
}
