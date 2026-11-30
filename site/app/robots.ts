import type { MetadataRoute } from "next";
import data from "@/data/port.json";

// Every crawler may read every page.
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", allow: "/" }], sitemap: `${data.url}/sitemap.xml`, host: data.url };
}
