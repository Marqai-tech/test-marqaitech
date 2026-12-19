/**
 * tenant-filter.ts — SHARED, FOOLPROOF tenant visibility filter
 *
 * ═══════════════════════════════════════════════════════════════════
 * GOLDEN RULE (PERMANENT FIX):
 * On 3boxeshrms.com (LIVE), these slugs are NEVER shown anywhere:
 *   - '3boxes-hrms-demo' (demo/showcase tenant with sample data)
 *   - '3boxeshrms' (platform placeholder "Marq AI Tech Pvt Ltd")
 *
 * On demo/showcase sites, the live tenant is hidden:
 *   - 'marqaitechgroup' (real production tenant)
 *
 * This module provides FOOLPROOF detection that does NOT rely on:
 *   - SITE_MODE / NEXT_PUBLIC_SITE_MODE env vars (may be unset)
 *   - isLiveMode() / isDemoMode() (depends on host header routing)
 *   - Zustand store state (may be stale)
 *
 * Instead, it directly checks the hostname against a HARDCODED list
 * of known production domains. This is the ULTIMATE backstop.
 * ═══════════════════════════════════════════════════════════════════
 */

import { isLiveMode } from '@/lib/site-mode';

// ─── Known LIVE (production) domains ────────────────────────────────
// Any request arriving on these domains is ALWAYS in LIVE mode.
const LIVE_DOMAINS = [
  '3boxeshrms.com',
  // Common aliases
  'www.3boxeshrms.com',
];

// ─── Hidden tenant slugs ────────────────────────────────────────────
// LIVE_HIDDEN_SLUGS includes all known placeholder/demo tenants:
//   - '3boxes-hrms-demo' (demo/showcase tenant)
//   - '3boxeshrms' (platform placeholder "Marq AI Tech Pvt Ltd")
//   - '3boxes-corp' (older seed tenant, also named "Marq AI Tech Pvt Ltd")
//   - '*-demo' sample tenants (created ONLY for the demo site's Super Admin
//     tenant-management testing: acme-global-demo, zenith-retail-demo,
//     nova-tech-demo). They exist as shared-mode tenants in the platform DB
//     and must NEVER be listed or selectable on the LIVE platform.
export const LIVE_HIDDEN_SLUGS = [
  '3boxes-hrms-demo',
  '3boxeshrms',
  '3boxes-corp',
  'acme-global-demo',
  'zenith-retail-demo',
  'nova-tech-demo',
];
export const DEMO_HIDDEN_SLUGS = ['marqaitechgroup'];

/** Test Super Admin host (develop). Sample tenants stay visible; MarqAI is hidden. */
export function isTestPlatformHost(host: string): boolean {
  const h = (host || '').split(':')[0].toLowerCase();
  return (
    h === 'test.3boxeshrms.com' ||
    h === 'www.test.3boxeshrms.com' ||
    // Old Vercel project (team: marq01marqaitech-7911)
    h === 'test-marqaitech-ontt.vercel.app' ||
    // New Vercel project (team: marshshaik-5449s-projects) — added 2026-11-06
    h === 'test-marqaitech.vercel.app' ||
    h === 'test-marqaitech-marshshaik-5449s-projects.vercel.app' ||
    h === 'test-marqaitech-git-main-marshshaik-5449s-projects.vercel.app' ||
    h === '3boxes-hrms.vercel.app' ||
    h === '3boxes-hrms-beta.vercel.app' ||
    // New Vercel account (team: hrms / hrms-a6b1) — added 2026-11-25.
    // Stable production alias, plus any deployment/preview URL of the
    // 3boxes-hrms-* projects. Test-platform rules apply exactly like the
    // old account hosts above; 3boxeshrms.com is never matched by this.
    h === '3boxes-hrms-inky.vercel.app' ||
    (h.startsWith('3boxes-hrms-') && h.endsWith('.vercel.app')) ||
    // New Vercel account (team: marqai1) — added 2026-12. QA deployment of the
    // same repo. Stable alias test-marqaitech-marqai.vercel.app, the generated
    // project alias, and every deployment/preview URL of the test-marqaitech-*
    // projects. Test-platform rules apply: all roles may log in and data routes
    // to the TEST_TENANT_SLUG tenant. 3boxeshrms.com is never matched by this.
    h === 'test-marqaitech-marqai.vercel.app' ||
    h === 'test-marqaitech-mocha.vercel.app' ||
    (h.startsWith('test-marqaitech-') && h.endsWith('.vercel.app'))
  );
}

/**
 * Local development host (localhost / 127.0.0.1 / *.localhost). Treated like
 * the test platform site: every role may log in — local dev mirrors the test
 * environment, not production. NEVER true for production hosts.
 */
export function isLocalDevHost(host: string): boolean {
  const h = (host || '').split(':')[0].toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
}

// ─── The "Marq AI Tech Pvt Ltd" tenant — the specific leak we're fixing
export const PLATFORM_PLACEHOLDER_SLUG = '3boxeshrms';
export const PLATFORM_PLACEHOLDER_NAME = 'Marq AI Tech Pvt Ltd';

// ─── Placeholder-NAME filter (LIVE-only) ─────────────────────────────
// The name-substring filter exists ONLY to hide the platform PLACEHOLDER
// tenant ("Marq AI Tech Pvt Ltd", slug '3boxeshrms') on the LIVE site.
// Real tenants may legitimately carry that exact name — e.g. the test
// platform's tenant `marq` is named "Marq AI Tech Pvt Ltd". Applying the
// name filter on test/demo/local hosts wiped that tenant (and every group +
// company under it) out of the company switcher on 2026-11-25, so the name
// check must be gated to live hosts — mirroring the client-side pattern
// `_HARDCODED_HIDDEN_NAME = isClientLiveSite() ? PLATFORM_PLACEHOLDER_NAME : ''`.
export function getClientPlaceholderNameFilter(): string {
  return isClientLiveSite() ? PLATFORM_PLACEHOLDER_NAME : '';
}

export function getPlaceholderNameFilter(request: Request): string {
  return isServerLiveSite(request) ? PLATFORM_PLACEHOLDER_NAME : '';
}

/** True ONLY when the name matches the placeholder AND we are on the live site. */
export function isPlaceholderNamedTenant(name: string | null | undefined, request?: Request): boolean {
  const placeholder = request ? getPlaceholderNameFilter(request) : getClientPlaceholderNameFilter();
  if (!placeholder) return false;
  return (name || '').includes(placeholder);
}

// ─── Client-side: FOOLPROOF live mode detection ─────────────────────
// Checks window.location.hostname DIRECTLY — no env vars, no site-mode.ts
export function isClientLiveSite(): boolean {
  if (typeof window === 'undefined') return false; // SSR safety
  const h = window.location.hostname.toLowerCase();
  if (isTestPlatformHost(h)) return false;
  // Exact match on known live domains
  if (LIVE_DOMAINS.includes(h)) return true;
  // Any *.3boxeshrms.com subdomain (tenant subdomains) is also live
  if (h.endsWith('.3boxeshrms.com')) return true;
  return false;
}

// ─── Server-side: FOOLPROOF live mode detection ─────────────────────
// Checks the request host DIRECTLY — no env vars, no fallbacks
export function isServerLiveSite(request: Request): boolean {
  const host = (request.headers.get('x-tenant-domain') || request.headers.get('host') || '').split(':')[0].toLowerCase();
  if (isTestPlatformHost(host)) return false;
  if (LIVE_DOMAINS.includes(host)) return true;
  if (host.endsWith('.3boxeshrms.com')) return true;
  return false;
}

// ─── Get hidden slugs (client-side) ─────────────────────────────────
// Uses FOOLPROOF hostname detection as the PRIMARY method,
// falls back to site-mode.ts for edge cases.
export function getClientHiddenSlugs(): string[] {
  if (typeof window !== 'undefined') {
    const h = window.location.hostname.toLowerCase();
    // Test platform site AND local dev mirror each other: sample tenants
    // visible, only the production MarqAI tenant hidden.
    if (isTestPlatformHost(h) || isLocalDevHost(h)) return DEMO_HIDDEN_SLUGS;
  }
  if (isClientLiveSite()) return LIVE_HIDDEN_SLUGS;
  // On non-live sites, check if we're on a demo Vercel URL
  if (typeof window !== 'undefined') {
    const h = window.location.hostname.toLowerCase();
    if (h.endsWith('.vercel.app')) return DEMO_HIDDEN_SLUGS;
  }
  // Default: on unknown domains, use LIVE rules (safer — hides more)
  return LIVE_HIDDEN_SLUGS;
}

// ─── Get hidden slugs (server-side) ─────────────────────────────────
export function getServerHiddenSlugs(request: Request): string[] {
  const host = (request.headers.get('x-tenant-domain') || request.headers.get('host') || '').split(':')[0].toLowerCase();
  // Local dev mirrors the test platform site: sample tenants stay visible.
  if (isTestPlatformHost(host) || isLocalDevHost(host)) return DEMO_HIDDEN_SLUGS;
  if (isServerLiveSite(request)) return LIVE_HIDDEN_SLUGS;
  if (host.endsWith('.vercel.app')) return DEMO_HIDDEN_SLUGS;
  return LIVE_HIDDEN_SLUGS;
}

// ─── Check if a tenant slug is hidden (client-side) ────────────────
export function isTenantHiddenClient(slug: string): boolean {
  return getClientHiddenSlugs().includes(slug);
}

// ─── Check if a tenant slug is hidden (server-side) ────────────────
export function isTenantHiddenServer(slug: string, request: Request): boolean {
  return getServerHiddenSlugs(request).includes(slug);
}

// ─── Filter an array of tenant objects (client-side) ───────────────
export function filterHiddenTenantsClient<T extends { slug: string }>(tenants: T[]): T[] {
  const hidden = getClientHiddenSlugs();
  return tenants.filter(t => !hidden.includes(t.slug));
}

// ─── Filter an array of tenant objects (server-side) ───────────────
export function filterHiddenTenantsServer<T extends { slug: string }>(tenants: T[], request: Request): T[] {
  const hidden = getHiddenSlugsForRequest(request);
  return tenants.filter(t => !hidden.includes(t.slug));
}

/** Union of hostname rules and SITE_MODE, except test.3boxeshrms.com which is sample-only. */
export function getHiddenSlugsForRequest(request: Request): string[] {
  const host = (request.headers.get('x-tenant-domain') || request.headers.get('host') || '').split(':')[0];
  if (isTestPlatformHost(host) || isLocalDevHost(host)) return [...DEMO_HIDDEN_SLUGS];
  const foolproof = getServerHiddenSlugs(request);
  const siteMode = isLiveMode(request) ? LIVE_HIDDEN_SLUGS : DEMO_HIDDEN_SLUGS;
  return [...new Set([...foolproof, ...siteMode])];
}
