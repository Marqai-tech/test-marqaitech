// Build: task152-152fix-cachebust-2026-10-25 (fresh build cache for missing API routes)
// Build: e2e-cachebust-2026-12-30 — bust stale Vercel build cache that dropped
//   src/app/api/onboarding/documents/upload/route.ts from the production bundle
//   (candidate document upload 200s an HTML catch-all instead of the API).
import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  // Sandbox has 4 GB RAM — cap Turbopack's memory so dev compiles of the big
  // module pages don't get the dev server OOM-killed.
  // 768 MB (this key is the one Next 16.2.7 actually validates — a
  // `turbopack.memoryLimit` key is rejected there) forces Turbopack to
  // spill to disk instead of ballooning RSS. Verified on Vercel deploys.
  experimental: {
    turbopackMemoryLimit: 805306368, // 768 MB in bytes
  },
  // BUG FIX: allow dev origins — Next.js 16 blocks requests from unknown
  // origins in dev mode. NOTE (2026-12-17): allowedDevOrigins takes BARE
  // HOSTNAMES — the previous full-URL entries ('http://127.0.0.1:3000')
  // never matched, so every /_next dev resource was 403'd ("Blocked
  // cross-origin request ... from '127.0.0.1'" in dev.log) and hydration
  // silently never completed site-wide (buttons dead, login fell back to a
  // native GET /login? reload). Verified fix in this sandbox.
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    '172.22.144.1',
    'test-marqaitech.vercel.app',
    'test-marqaitech-marshshaik-5449s-projects.vercel.app',
    'test-marqaitech-git-main-marshshaik-5449s-projects.vercel.app',
  ],
  // FIX: pin the Turbopack workspace root. A stray package-lock.json in
  // C:\Users\User made Turbopack infer the wrong root on Windows dev machines.
  turbopack: {
    root: __dirname,
  },
  // Allow all subdomains of 3boxeshrms.com for image optimization and links
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**.3boxeshrms.com',
      },
      {
        protocol: 'https',
        hostname: '3boxeshrms.com',
      },
    ],
  },
  /* ─── MiroTalk SFU (OPTIONAL self-hosted video meeting server) ───
   *
   * When MIROTALK_URL points at a loopback SFU (dev/sandbox:
   * http://localhost:3010), these rewrites proxy the MiroTalk room UI + its
   * static assets + its socket.io through the Next.js origin so the meeting
   * room can be embedded in a SAME-ORIGIN <iframe> (the calls API returns an
   * origin-relative /join?... URL in that case — see joinUrlForClient() in
   * src/lib/mirotalk.ts).
   *
   * When MIROTALK_URL is unset (native WebRTC mode) these rewrites are not
   * emitted at all — behavior is identical to the pure-native deployment.
   * When MIROTALK_URL is a public https:// host, the iframe loads it
   * directly and the rewrites never trigger (those paths only exist on the
   * SFU host). Deliberately NOT proxied: /images, /favicon.ico,
   * /manifest.webmanifest, /sw.js (owned by the HRMS app).
   *
   * The /socket.io rewrite carries a "missing XTransformPort" guard: chat
   * realtime socket traffic always carries ?XTransformPort=… (routed by the
   * gateway to the chat service) and must NOT be hijacked into the SFU.
   */
  async rewrites() {
    const MIROTALK_TARGET = (process.env.MIROTALK_URL || '').trim().replace(/\/+$/, '');
    const mirotalkRewrites = MIROTALK_TARGET
      ? [
          { source: '/join', destination: `${MIROTALK_TARGET}/join` },
          { source: '/join/:path*', destination: `${MIROTALK_TARGET}/join/:path*` },
          {
            source: '/socket.io/:path*',
            missing: [{ type: 'query', key: 'XTransformPort' }],
            destination: `${MIROTALK_TARGET}/socket.io/:path*`,
          },
          // Static assets referenced relatively by the MiroTalk room page
          { source: '/css/:path*', destination: `${MIROTALK_TARGET}/css/:path*` },
          { source: '/js/:path*', destination: `${MIROTALK_TARGET}/js/:path*` },
          { source: '/sfu/:path*', destination: `${MIROTALK_TARGET}/sfu/:path*` },
          { source: '/lang/:path*', destination: `${MIROTALK_TARGET}/lang/:path*` },
          { source: '/sounds/:path*', destination: `${MIROTALK_TARGET}/sounds/:path*` },
          { source: '/svg/:path*', destination: `${MIROTALK_TARGET}/svg/:path*` },
          { source: '/video-effects/:path*', destination: `${MIROTALK_TARGET}/video-effects/:path*` },
          { source: '/advertisers/:path*', destination: `${MIROTALK_TARGET}/advertisers/:path*` },
          { source: '/sponsors/:path*', destination: `${MIROTALK_TARGET}/sponsors/:path*` },
          // MiroTalk helper endpoints used by the room UI
          { source: '/config', destination: `${MIROTALK_TARGET}/config` },
          { source: '/brand', destination: `${MIROTALK_TARGET}/brand` },
          { source: '/themes', destination: `${MIROTALK_TARGET}/themes` },
          { source: '/permission', destination: `${MIROTALK_TARGET}/permission` },
          { source: '/whoAreYou/:path*', destination: `${MIROTALK_TARGET}/whoAreYou/:path*` },
          { source: '/isScheduleMeetingEnabled', destination: `${MIROTALK_TARGET}/isScheduleMeetingEnabled` },
          { source: '/jwt/:path*', destination: `${MIROTALK_TARGET}/jwt/:path*` },
          { source: '/404.html', destination: `${MIROTALK_TARGET}/404.html` },
          { source: '/offline.html', destination: `${MIROTALK_TARGET}/offline.html` },
        ]
      : [];
    return {
      beforeFiles: [],
      afterFiles: mirotalkRewrites,
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
      {
        source: "/manifest.json",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=604800",
          },
        ],
      },
      {
        source: "/favicon.ico",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
        ],
      },
      {
        source: "/icons/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
        ],
      },
      // Security headers for all pages
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Frame-Options",
            value: "SAMEORIGIN",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
