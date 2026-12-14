import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Keep Prisma as a real external module so its generated client can resolve
  // `@prisma/client/runtime/library` at runtime (Turbopack's proxy breaks it).
  serverExternalPackages: ["@prisma/client", ".prisma/client"],
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
