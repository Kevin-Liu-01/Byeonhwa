import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import data from "@/data/port.json";
import "./site.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f1f2ef" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0f10" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(data.url),
  title: data.name,
  description: data.description,
  authors: [{ name: "Kevin Liu" }],
  icons: { icon: [{ url: "/favicon.svg", type: "image/svg+xml" }] },
  openGraph: { title: data.name, description: data.description, url: data.url, images: [{ url: "/og.png", width: 1200, height: 630 }] },
  twitter: { card: "summary_large_image", title: data.name, description: data.description, images: ["/og.png"] },
};

// The saved theme and input, set before the first paint so neither pops.
const EARLY =
  '(function(){var d=document.documentElement;try{var t=localStorage.getItem("port-theme");' +
  'if(t==="light"||t==="dark")d.dataset.theme=t;var i=localStorage.getItem("port-input");' +
  `if(${JSON.stringify(data.inputs.map((i) => i.id))}.indexOf(i)>=0)d.dataset.input=i}catch(e){}})()`;

// Each input's Latin face and its ported CJK face. The page names them through
// --latin and --port, which [data-input] switches.
const faces = [
  `@font-face { font-family: "UI Sans"; src: url("${data.ui.sans}") format("woff2"); font-weight: 100 900; font-display: swap; }`,
  `@font-face { font-family: "UI Mono"; src: url("${data.ui.mono}") format("woff2"); font-weight: 100 900; font-display: swap; }`,
  ...data.inputs.flatMap((i) => [
    `@font-face { font-family: "Latin ${i.id}"; src: url("${i.latin}") format("woff2"); font-display: swap; }`,
    `@font-face { font-family: "Port ${i.id}"; src: url("${i.port}") format("woff2"); font-display: swap; }`,
  ]),
  ...data.inputs.map(
    (i) => `[data-input="${i.id}"] { --latin: "Latin ${i.id}"; --port: "Port ${i.id}"; }`,
  ),
  // only the chosen input's drawings show
  ...data.inputs.map((i) => `[data-input="${i.id}"] .by-input:not([data-show="${i.id}"]) { display: none; }`),
  // a letter the chosen input's 永 does not borrow from stays quiet
  ...data.inputs.map(
    (i) =>
      `[data-input="${i.id}"] .letter:is(${data.letters
        .filter((l) => !i.feeds.includes(l))
        .map((l) => `[data-letter="${l}"]`)
        .join(", ") || "[data-none]"}) { color: var(--ink-2); opacity: 0.45; }`,
  ),
  // the lit letter, and every stroke, median and label that borrows from it
  ...data.letters.map(
    (l) =>
      `[data-letter="${l}"] .letter[data-letter="${l}"] { background: var(--cut); color: var(--on-accent); opacity: 1; }\n` +
      `[data-letter="${l}"] .lit[data-l~="${l}"] { fill: var(--cut); }\n` +
      `[data-letter="${l}"] .lit-line[data-l~="${l}"] { stroke: var(--cut); }\n` +
      `[data-letter="${l}"] .end-letter[data-l="${l}"] { fill: var(--cut); }`,
  ),
].join("\n");

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-input={data.inputs[0].id} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EARLY }} />
        <link rel="preload" href={data.ui.sans} as="font" type="font/woff2" crossOrigin="" />
        <style dangerouslySetInnerHTML={{ __html: faces }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
