import type { NextConfig } from "next";
import data from "./data/port.json";

// Two static pages. The fonts and the data they draw are written by port/site_data.py.
const config: NextConfig = {
  poweredByHeader: false,
  // canvaskit-wasm requires fs and path in its Node branch; a browser build gets nothing
  turbopack: { resolveAlias: { fs: { browser: "./lib/empty.ts" }, path: { browser: "./lib/empty.ts" } } },
  // the site's one host is data.url (port/site_data.py's URL); its other names answer 308 to
  // the same path there
  async redirects() {
    return data.aliases.map((host) => ({ source: "/:path*", has: [{ type: "host" as const, value: host }], destination: `${data.url}/:path*`, permanent: true }));
  },
  async headers() {
    return [{ source: "/fonts/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] }];
  },
};

export default config;
