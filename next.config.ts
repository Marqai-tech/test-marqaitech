// Build: task152-152fix-cachebust-2026-10-25 (fresh build cache for missing API routes)
// Build: 3boxes-hrms-favicon-fix-2026-08-06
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
  // No path rewrites — video meeting signaling is served by the app's own
  // /api/collaboration/chat/calls/* routes (DB-relayed WebRTC).
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [],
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
