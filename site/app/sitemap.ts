import type { MetadataRoute } from "next";
import data from "@/data/port.json";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: data.url, changeFrequency: "monthly", priority: 1 },
    { url: `${data.url}/convert`, changeFrequency: "monthly", priority: 0.8 },
  ];
}
