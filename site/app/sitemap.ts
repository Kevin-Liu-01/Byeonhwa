import type { MetadataRoute } from "next";
import data from "@/data/port.json";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: data.url, changeFrequency: "monthly", priority: 1 },
  ];
}
