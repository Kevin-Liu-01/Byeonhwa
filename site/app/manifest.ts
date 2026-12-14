import type { MetadataRoute } from "next";
import data from "@/data/port.json";

// scripts/identity.ts draws every icon: 변 polished on the face of a sort of type metal.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: data.name,
    short_name: data.name,
    description: data.description,
    start_url: "/",
    display: "browser",
    background_color: "#0b0a09",
    theme_color: "#0b0a09",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
