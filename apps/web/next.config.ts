import path from "node:path";
import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

const directory = path.dirname(fileURLToPath(import.meta.url));

// Excluded from middleware so uploads above 10 MB are not truncated.
const largeUploadRoutes = [
  "/api/assets/upload",
  "/api/assets/media-upload",
  "/api/assets/references",
  "/api/admin/learn/media",
];

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(directory, "../.."),
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: [
    "@aiwa/core",
    "@aiwa/ui",
    "@aiwa/organizations",
    "@aiwa/payments",
    "@aiwa/generation",
  ],
  typedRoutes: true,
  async headers() {
    return [
      ...largeUploadRoutes.map((source) => ({
        source,
        headers: [
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; frame-ancestors 'none'",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      })),
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "no-cache, max-age=0" }],
      },
      {
        source: "/offline.html",
        headers: [{ key: "Cache-Control", value: "no-cache, max-age=0" }],
      },
    ];
  },
  experimental: {
    ...(process.env.CI ? { cpus: 2 } : {}),
  },
};

export default nextConfig;
