import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import data from "@/data/port.json";
import { Logo } from "@/components/Logo";
import Ground from "@/components/Ground";
import Screens from "@/components/Screens";
import { AUTHOR_URL } from "@/components/JsonLd";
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

// The saved theme, the story's input and the screen (#port is the converter's), set before
// the first paint so none of them pops.
const EARLY =
  '(function(){var d=document.documentElement;if(location.hash==="#port")d.dataset.screen="port";' +
  'try{var t=localStorage.getItem("port-theme");' +
  'if(t==="light"||t==="dark")d.dataset.theme=t;var i=localStorage.getItem("port-input");' +
  `if(${JSON.stringify(data.inputs.map((i) => i.id))}.indexOf(i)>=0)d.dataset.input=i}catch(e){}})()`;

// The page's own faces, Katagami Sans and Mono, then each story input's Latin face and its
// ported CJK face, which the story names through --latin and --port.
const faces = [
  `@font-face { font-family: "UI Sans"; src: url("/fonts/ui-sans.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }`,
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

// the footer names Kevin ("Byeonhwa is by Kevin Liu."); his name links to his portfolio
const AUTHOR_NAME = "Kevin Liu";
const nameAt = data.footer.indexOf(AUTHOR_NAME);

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-input={data.inputs[0].id} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EARLY }} />
        <link rel="preload" href="/fonts/ui-sans.woff2" as="font" type="font/woff2" crossOrigin="" />
        <style dangerouslySetInnerHTML={{ __html: faces }} />
      </head>
      <body>
        <Ground paras={[data.texts.zh, data.texts.ja, data.texts.ko]} />
        <header className="top">
          <a className="name" href="/" aria-label={data.name}>
            <Logo />
          </a>
          <Screens repo={data.repo} name={data.name} />
        </header>
        {children}
        <footer className="foot">
          <p>
            {nameAt < 0 ? data.footer : <>{data.footer.slice(0, nameAt)}<a href={AUTHOR_URL}>{AUTHOR_NAME}</a>{data.footer.slice(nameAt + AUTHOR_NAME.length)}</>}
          </p>
        </footer>
      </body>
    </html>
  );
}
