import type { NextConfig } from "next";

// One static page. The fonts and the data it draws are written by port/site_data.py.
const config: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/fonts/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] }];
  },
};

export default config;
