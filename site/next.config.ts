import type { NextConfig } from "next";

// One static page. The fonts and the data it draws are written by port/site_data.py.
const config: NextConfig = {
  poweredByHeader: false,
  // canvaskit-wasm requires fs and path in its Node branch; a browser build gets nothing
  turbopack: { resolveAlias: { fs: { browser: "./lib/empty.ts" }, path: { browser: "./lib/empty.ts" } } },
  async headers() {
    return [{ source: "/fonts/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] }];
  },
};

export default config;
