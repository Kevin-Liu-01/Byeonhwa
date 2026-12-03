import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import data from "@/data/port.json";
import { Logo } from "@/components/Logo";
import "./site.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f1e6" },
    { media: "(prefers-color-scheme: dark)", color: "#111814" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(data.url),
  title: data.name,
  description: data.description,
  authors: [{ name: "Kevin Liu" }],
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "16x16 32x32 48x48" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  applicationName: data.name,
};

// The saved theme and the story's input, set before the first paint so neither pops.
const EARLY =
  '(function(){var d=document.documentElement;try{var t=localStorage.getItem("port-theme");' +
  'if(t==="light"||t==="dark")d.dataset.theme=t;var i=localStorage.getItem("port-input");' +
  `if(${JSON.stringify(data.inputs.map((i) => i.id))}.indexOf(i)>=0)d.dataset.input=i}catch(e){}})()`;

// The page's own faces: Katagami Sans, Serif and Mono, and the CJK the headline sets, drawn
// by Byeonhwa from Katagami Serif (scripts/identity.ts). Then each story input's Latin face
// and its ported CJK face, which /how names through --latin and --port.
const UI_CJK = "U+6C49,U+5B57,U+304B,U+306A,U+D55C,U+AE00,U+BCC0,U+D654";
const faces = [
  `@font-face { font-family: "UI Sans"; src: url("/fonts/ui-sans.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }`,
  `@font-face { font-family: "UI Serif"; src: url("/fonts/ui-serif.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }`,
  `@font-face { font-family: "UI Serif"; src: url("/fonts/ui-port.ttf") format("truetype"); unicode-range: ${UI_CJK}; font-display: swap; }`,
  `@font-face { font-family: "UI Mono"; src: url("/fonts/ui-mono.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }`,
  ...data.inputs.flatMap((i) => [
    `@font-face { font-family: "Latin ${i.id}"; src: url("${i.latin}") format("woff2"); font-display: swap; }`,
    `@font-face { font-family: "Port ${i.id}"; src: url("${i.port}") format("woff2"); font-display: swap; }`,
  ]),
  ...data.inputs.map((i) => `[data-input="${i.id}"] { --latin: "Latin ${i.id}"; --port: "Port ${i.id}"; }`),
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
      `[data-letter="${l}"] .letter[data-letter="${l}"] { background: var(--green); color: var(--on-green); opacity: 1; }\n` +
      `[data-letter="${l}"] .lit[data-l~="${l}"] { fill: var(--green); }\n` +
      `[data-letter="${l}"] .lit-line[data-l~="${l}"] { stroke: var(--green); }\n` +
      `[data-letter="${l}"] .end-letter[data-l="${l}"] { fill: var(--green); }`,
  ),
].join("\n");

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-input={data.inputs[0].id} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EARLY }} />
        <link rel="preload" href="/fonts/ui-sans.woff2" as="font" type="font/woff2" crossOrigin="" />
        <link rel="preload" href="/fonts/ui-serif.woff2" as="font" type="font/woff2" crossOrigin="" />
        <style dangerouslySetInnerHTML={{ __html: faces }} />
      </head>
      <body>
        <header className="top">
          <a className="name" href="/" aria-label={data.name}>
            <Logo />
          </a>
          <nav className="links">
            <a href="/how">How it works</a>
            <a href={data.repo} target="_blank" rel="noopener noreferrer">
              GitHub
            </a>
          </nav>
        </header>
        {children}
        <footer className="foot">
          <p>{data.footer}</p>
        </footer>
      </body>
    </html>
  );
}
