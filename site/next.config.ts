import type { NextConfig } from "next";
import data from "./data/port.json";

// Two static pages: the converter at / and the story at /how. The story's fonts and data are
// written by port/site_data.py; the page's own mark, fonts and samples by site/scripts.
const config: NextConfig = {
  poweredByHeader: false,
  // canvaskit-wasm requires fs and path in its Node branch; a browser build gets nothing
  turbopack: { resolveAlias: { fs: { browser: "./lib/empty.ts" }, path: { browser: "./lib/empty.ts" } } },
  // the site's one host is data.url (port/site_data.py's URL); its other names answer 308 to
  // the same path there
  // the converter was at /convert before it became the home page
  async redirects() {
    return [
      ...data.aliases.map((host) => ({ source: "/:path*", has: [{ type: "host" as const, value: host }], destination: `${data.url}/:path*`, permanent: true })),
      { source: "/convert", destination: "/", permanent: true },
    ];
  },
  async headers() {
    const cache = [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }];
    return [
      { source: "/fonts/:path*", headers: cache },
      { source: "/samples/:path*", headers: cache },
    ];
  },
};

export default config;
