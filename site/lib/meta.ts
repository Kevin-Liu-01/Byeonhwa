import type { Metadata } from "next";
import data from "@/data/port.json";

/** One page's title, description, canonical link and share card. port/cards.py draws the cards. */
export function pageMeta(p: { path: string; title: string; description: string; card: string; alt: string }): Metadata {
  const images = [{ url: p.card, width: 1200, height: 630, alt: p.alt, type: "image/png" }];
  return {
    title: p.title,
    description: p.description,
    alternates: { canonical: p.path },
    openGraph: {
      type: "website",
      siteName: data.name,
      locale: "en_US",
      url: p.path,
      title: p.title,
      description: p.description,
      images,
    },
    twitter: { card: "summary_large_image", title: p.title, description: p.description, images },
  };
}
