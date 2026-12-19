import { NextResponse } from 'next/server';

/**
 * GET /api/utils/pincode?pin=XXXXXX
 *
 * PIN-code auto-fill for the onboarding Address step (reference design:
 * "Auto-filled from PIN"). Proxies the public India Post PIN API so the
 * browser never talks to third-party hosts directly, with a short timeout
 * and a graceful { ok:false } response — the wizard keeps the city/state/
 * district fields editable whenever the lookup is unavailable.
 */

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const pin = (url.searchParams.get('pin') || '').trim();

    if (!/^\d{6}$/.test(pin)) {
      return NextResponse.json({ ok: false, error: 'PIN must be 6 digits' }, { status: 200 });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: 'Lookup unavailable' }, { status: 200 });
      }
      const payload = await res.json().catch(() => null);
      const first = Array.isArray(payload) ? payload[0] : null;
      const offices: any[] = Array.isArray(first?.PostOffice) ? first.PostOffice : [];

      if (!first || first.Status !== 'Success' || offices.length === 0) {
        return NextResponse.json({ ok: false, error: 'PIN not found' }, { status: 200 });
      }

      const primary = offices[0];
      const distinct = (values: (string | undefined)[]) =>
        values.filter((v): v is string => Boolean(v && String(v).trim()));

      // City preference: the office's Block/Taluka name, then Division, then District
      const city =
        distinct(offices.map((o) => o.Block)).find((v) => v.toLowerCase() !== 'na') ||
        distinct(offices.map((o) => o.Division)).find((v) => v.toLowerCase() !== 'na') ||
        primary.District ||
        '';

      const taluka = distinct(offices.map((o) => o.Taluk ?? o.Block)).find((v) => v.toLowerCase() !== 'na') || '';
      const district = distinct(offices.map((o) => o.District)).find((v) => v.toLowerCase() !== 'na') || '';
      const state = distinct(offices.map((o) => o.State)).find((v) => v.toLowerCase() !== 'na') || '';
      const country = distinct(offices.map((o) => o.Country)).find((v) => v.toLowerCase() !== 'na') || 'India';

      return NextResponse.json({
        ok: true,
        pin,
        city: String(city).trim(),
        taluka: String(taluka).trim(),
        district: String(district).trim(),
        state: String(state).trim(),
        country: String(country).trim(),
        postOffice: String(primary.Name || '').trim(),
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    // Graceful — the wizard treats any non-ok response as "lookup unavailable"
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: msg }, { status: 200 });
  }
}
