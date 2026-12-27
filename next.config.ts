import type { NextConfig } from "next";

/**
 * Files the image engine reads from disk (lib/image-marks.ts, lib/pdf-preview.ts): the mark font
 * (Liberation Sans Bold, Arial's metrics), the white tree for tiled marks, and PDFium's
 * WebAssembly. Sharp and @napi-rs/canvas load their native binaries through require(), which the
 * tracer follows on its own.
 */
const IMAGE_ENGINE_FILES = [
  "./public/brand/fonts/liberation-sans-700.ttf",
  "./public/brand/watermark-tree.png",
  "./node_modules/@hyzyla/pdfium/dist/pdfium.wasm",
];

const nextConfig: NextConfig = {
  // The public site address is used by both server and browser code.
  env: {
    ALMDAM_ORIGIN: process.env.ALMDAM_ORIGIN || "https://assets.autumnlakemarketing.com",
  },
  serverExternalPackages: ["exifr", "sharp", "@napi-rs/canvas", "@hyzyla/pdfium"],
  // Brand template downloads run headless Chromium (puppeteer-core and @sparticuz/chromium are on
  // Next's built-in external list). Ship the compressed binary, template fonts, and art with the routes.
  // Routes that can run the image engine (the media route, embeds, ZIPs, Core, brand templates, AI
  // renditions after uploads, MCP) get its files.
  outputFileTracingIncludes: {
    "/api/brand-templates/render": [
      "./node_modules/@sparticuz/chromium/bin/**/*",
      "./public/brand/**/*",
      "./brand-fonts/**/*",
    ],
    // The preview reads the designer's Corporate marks (business card and envelope) from disk.
    "/api/brand-templates/context": ["./public/brand/templates/**/*"],
    "/api/**/*": IMAGE_ENGINE_FILES,
    "/e/*": IMAGE_ENGINE_FILES,
    "/branding/brand/*": IMAGE_ENGINE_FILES,
  },
  // `forbidden()` from requireRole needs this; without it a wrong-role page visit crashes instead of showing app/forbidden.tsx.
  experimental: {
    authInterrupts: true,
    // Dynamic pages stay in the signed-in browser for 2 minutes, so Back and section
    // changes reuse the last payload. Prefetch={true} uses the static window (5 minutes).
    staleTimes: {
      dynamic: 120,
      static: 300,
    },
  },
  async redirects() {
    return [
      { source: "/libraries", destination: "/collections", permanent: true },
      { source: "/libraries/:path*", destination: "/collections/:path*", permanent: true },
      { source: "/links", destination: "/admin/links", permanent: true },
      { source: "/links/:path*", destination: "/admin/links/:path*", permanent: true },
      // Core was renamed Branding. Old bookmarks and links already sent (notifications, Slack) keep working.
      { source: "/core", destination: "/branding", permanent: true },
      { source: "/core/:path*", destination: "/branding/:path*", permanent: true },
      { source: "/admin/core-import", destination: "/admin/branding-import", permanent: true },
    ];
  },
};

export default nextConfig;
