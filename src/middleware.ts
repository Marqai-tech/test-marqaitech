import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { jwtVerify } from 'jose'
// BUG_303 — ESS activation gate: shared path allow-list + 403 payload.
// ess-gate.ts is dependency-free (type-only imports), so it is Edge-safe.
import { isEssAllowedApiPath, ESS_NOT_ACTIVATED_BODY } from '@/lib/ess-gate'
import { isSelfServiceRole } from '@/lib/roleAccess'

/**
 * Combined middleware: i18n locale detection + tenant detection.
 *
 * IMPORTANT: We intentionally do NOT use next-intl's createMiddleware here.
 *
 * Why: next-intl's middleware expects the app to be structured under
 * `app/[locale]/`. With `localePrefix: 'as-needed'`, it rewrites
 * `/login` → `/en/login` INTERNALLY (server-side). Since our app uses
 * `app/login/`, `app/(dashboard)/`, etc. — with NO `[locale]` segment —
 * the rewritten path `/en/login` doesn't match any route, and Next.js
 * returns 404 for EVERY page. This was the root cause of the
 * 2026-06-21 production outage on 3boxeshrms-mu.vercel.app.
 *
 * Fix: implement locale detection OURSELVES. We:
 *   1. Read NEXT_LOCALE cookie (set when user explicitly switches locale)
 *   2. Fall back to Accept-Language header
 *   3. Fall back to default locale ('en')
 *   4. Set the `x-next-intl-locale` request header so next-intl's
 *      `getLocale()` and `getMessages()` in layout.tsx work correctly.
 *   5. Set the NEXT_LOCALE cookie if not already set (so future requests
 *      remember the user's locale).
 *
 * We ALSO keep the existing tenant-detection logic (subdomain / ?tenant= query).
 *
 * GOLDEN RULE: Demo link (nexus-hrms-mu.vercel.app) must resolve to demo tenant.
 * Tenant links (tenant-site.3boxeshrms.com) resolve to their own tenant.
 * x-tenant-slug is set on ALL requests so API routes can route to the correct DB.
 *
 * No URL rewriting happens — `/login` stays `/login`, `/dashboard` stays
 * `/dashboard`. Locale is a runtime concept, not a URL structure.
 *
 * PRODUCTION (Vercel): Subdomain routing works like this:
 *   - 3boxeshrms.com          → main site (super admin login)
 *   - tenant-site.3boxeshrms.com → tenant "marqaitechgroup" login
 *   - nexus-hrms-mu.vercel.app → demo tenant
 *   - *.3boxeshrms.com        → any tenant subdomain
 */

const LOCALES = ['en', 'es', 'fr', 'de', 'hi', 'ar'] as const;
const DEFAULT_LOCALE = 'en';

// Root domain for multi-tenant subdomain resolution
const ROOT_DOMAIN = process.env.NEXT_PUBLIC_ROOT_DOMAIN || '3boxeshrms.com';

// Subdomains that should NOT be treated as tenant slugs
const RESERVED_SUBDOMAINS = ['www', 'api', 'app', 'admin', 'mail', 'ftp', 'localhost', 'staging', 'dev', 'test'];

// ─── Demo domain configuration ───────────────────────────────────────

// Domains that should resolve to the demo tenant
const DEMO_DOMAINS = [
  'nexus-hrms-mu.vercel.app',
  'nexus-hrms.vercel.app',
  '3boxes-hrms.vercel.app',
  '3boxeshrms.vercel.app',
  '3boxes-hrms-mu.vercel.app',
]

// The demo tenant slug — this tenant's dedicated DB contains sample data only
const DEMO_SLUG = '3boxes-hrms-demo'

// ─── BUG_303: ESS activation gate (edge, no DB) ───────────────────────
// The middleware CANNOT query the DB, so employee activation itself is
// enforced inside the module API routes via assertEssActivated() (src/lib/
// ess-gate.ts). What the edge CAN do cheaply:
//   1. allow-list the endpoints an unactivated joiner needs (onboarding
//      status/wizard, notifications, auth/logout, auth/me, me/context);
//   2. check the JWT — if the login token carries the lifecycle claim `ls`
//      and it is not 'active', reject every other dashboard API call with
//      403 {code: NOT_ACTIVATED} before it even hits the route.
// The `ls` claim is optional: tokens without it skip the check, so this gate
// can never lock out an admin or an activated employee. The claim is a
// login-time snapshot of employees.lifecycleStatus: when HR activates the
// employee the OLD token still says "not active" until it is refreshed —
// GET /api/auth/me (allow-listed, DB-backed) re-issues the token whenever the
// claim differs from the live status (HRMS_BUG_558), and the auth store swaps
// it in, so "everything opens after activation" without a re-login.
const ESS_JWT_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || '3boxes-hrms-fallback-secret'
) // mirrors src/lib/auth.ts

async function essTokenLifecycleClaim(token: string): Promise<{ role: string; ls: string } | null> {
  try {
    const { payload } = await jwtVerify(token, ESS_JWT_SECRET)
    return {
      role: typeof payload.role === 'string' ? payload.role : '',
      ls: typeof payload.ls === 'string' ? payload.ls : '',
    }
  } catch {
    return null // invalid/expired token — the route's own auth handles 401
  }
}

async function essGateApiDecision(request: NextRequest, pathname: string): Promise<NextResponse | null> {
  // Allow-listed endpoints (onboarding status/wizard, notifications read,
  // auth/logout, auth/me, me/context) pass untouched — any method where the
  // joiner needs it.
  if (isEssAllowedApiPath(pathname, request.method)) return null

  // Identity: APIs carry the token in an Authorization Bearer header; the
  // tb_token cookie is the fallback for cookie-only callers (auth/me).
  const authHeader = request.headers.get('authorization') || ''
  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : request.cookies.get('tb_token')?.value
  if (!token) return null

  const claim = await essTokenLifecycleClaim(token)
  if (!claim || !claim.ls) return null // no lifecycle claim → nothing to enforce
  if (!isSelfServiceRole(claim.role)) return null // admins/managers never gated
  if (claim.ls.toLowerCase() === 'active') return null // activated employee

  return NextResponse.json(ESS_NOT_ACTIVATED_BODY, { status: 403 })
}

function isSupportedLocale(loc: string | undefined | null): loc is typeof LOCALES[number] {
  return !!loc && (LOCALES as readonly string[]).includes(loc);
}

/** True when the hostname is a bare IP address (v4/v6) — an IP host is the
 * platform itself (sandbox/preview gateways, health checks, direct access),
 * never a tenant subdomain. Prevents e.g. 127.0.0.1 from being parsed as
 * tenant "127" by the generic 3+ part hostname rule below. */
function isIpHost(hostname: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true; // IPv4
  return hostname.includes(':') || hostname === '[::1]'; // IPv6 (port-stripped host)
}

function detectLocale(request: NextRequest): string {
  const cookieLocale = request.cookies.get('NEXT_LOCALE')?.value;
  if (isSupportedLocale(cookieLocale)) return cookieLocale;

  const acceptLang = request.headers.get('accept-language') || '';
  const candidates = acceptLang
    .split(',')
    .map((part) => part.trim().split(';')[0].toLowerCase())
    .map((tag) => tag.split('-')[0]);
  for (const lang of candidates) {
    if (isSupportedLocale(lang)) return lang;
  }

  return DEFAULT_LOCALE;
}

function extractTenantSlug(request: NextRequest): string {
  // 1. ?tenant= query parameter (highest priority)
  const fromQuery = request.nextUrl.searchParams.get('tenant');
  if (fromQuery) return fromQuery;

  const host = request.headers.get('host') || '';
  const hostname = host.split(':')[0];

  // 2. Bare IP hosts (127.0.0.1, sandbox/preview gateways, direct-IP access)
  //    are the platform itself — never a tenant. Must run before the generic
  //    3+ part hostname rule, which would otherwise read the first octet
  //    (e.g. "127") as a tenant slug and 307 "/" to /login.
  if (isIpHost(hostname)) {
    return '';
  }

  // 2. Demo domain detection — resolves known demo Vercel URLs to the demo tenant
  if (DEMO_DOMAINS.includes(hostname)) {
    return DEMO_SLUG;
  }

  // Project deployment URLs (3-boxes-hrms.vercel.app and preview URLs) are the
  // platform login, not a tenant. Without this, the first hostname label
  // ("3-boxes-hrms") is treated as a tenant slug and super admin login is rejected.
  if (hostname.endsWith('.vercel.app')) {
    return '';
  }

  // 2c. Local development: browsers resolve *.localhost to 127.0.0.1, so
  // local-dev.localhost:3000 behaves like a tenant subdomain.
  // local-dev.localhost → tenant "local-dev". Plain "localhost" (no sub)
  // stays the platform login. Never applies in production.
  if (hostname.endsWith('.localhost')) {
    const sub = hostname.slice(0, -'.localhost'.length).toLowerCase();
    if (sub && !sub.includes('.') && !RESERVED_SUBDOMAINS.includes(sub)) return sub;
  }

  // 3. Subdomain of root domain.
  // tenant-site.3boxeshrms.com → tenant "marqaitechgroup" (production)
  // test.3boxeshrms.com → platform test site (super admin)
  // marqaitechgroup.test.3boxeshrms.com → tenant "marqaitechgroup" on the test site
  if (hostname.endsWith(`.${ROOT_DOMAIN}`)) {
    let sub = hostname.replace(`.${ROOT_DOMAIN}`, '').toLowerCase();
    if (sub.endsWith('.test')) {
      sub = sub.slice(0, -'.test'.length);
    }
    if (sub && !RESERVED_SUBDOMAINS.includes(sub)) return sub;
  }

  // 4. Generic 3+ part hostname (custom domains)
  const parts = hostname.split('.');
  if (parts.length >= 3) {
    const sub = parts[0].toLowerCase();
    if (sub && !RESERVED_SUBDOMAINS.includes(sub)) return sub;
  }

  return '';
}

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // 0. BUG_303 — ESS activation gate for dashboard APIs (edge-cheap: path
  //    allow-list + JWT claim, NO DB). Returns null when the request may
  //    proceed; the per-route assertEssActivated() guard remains the source
  //    of truth for employee activation state.
  if (pathname.startsWith('/api/')) {
    const essDenial = await essGateApiDecision(request, pathname);
    if (essDenial) return essDenial;
  }

  // 1. Detect locale
  const locale = detectLocale(request);

  // 2. Extract tenant slug — ALWAYS, even for API routes
  //    This is critical for per-tenant DB routing (Golden Rule)
  const tenantSlug = extractTenantSlug(request);
  const host = request.headers.get('host') || '';

  // 2b. Tenant subdomain redirect: if a tenant slug is resolved and the
  //     user visits the root path ("/") or any landing page path ("/landing/*"),
  //     redirect to /login — tenant users should see a branded login, not the
  //     public marketing landing page. The main domain (3boxeshrms.com) still
  //     shows the landing page as usual.
  if (tenantSlug && (pathname === '/' || pathname.startsWith('/landing'))) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    return NextResponse.redirect(loginUrl);
  }

  // 3. Build augmented request headers
  const requestHeaders = new Headers(request.headers);

  // Set locale header for page routes (not API)
  const isApiRoute = pathname.startsWith('/api/');
  if (!isApiRoute) {
    requestHeaders.set('x-next-intl-locale', locale);
  }

  // ALWAYS set tenant context headers — API routes need this for DB routing
  if (tenantSlug) {
    requestHeaders.set('x-tenant-slug', tenantSlug);
  }
  requestHeaders.set('x-tenant-domain', host);

  // 4. Continue with the SAME URL + augmented headers
  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  // 5. Persist locale cookie (non-API only)
  if (!isApiRoute) {
    const existingCookie = request.cookies.get('NEXT_LOCALE')?.value;
    if (existingCookie !== locale) {
      response.cookies.set('NEXT_LOCALE', locale, {
        path: '/',
        sameSite: 'lax',
        maxAge: 60 * 60 * 24 * 365,
      });
    }
  }

  return response;
}

export const config = {
  // Run middleware on every page route and API route.
  // Static assets, images, service worker, manifest are excluded.
  // ALL API routes now get tenant context headers for DB routing.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|icon-|robots.txt|sw.js|manifest.json|icons/).*)',
  ],
}
