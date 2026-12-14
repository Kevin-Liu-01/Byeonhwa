import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import data from "@/data/port.json";
import { Logo } from "@/components/Logo";
import { AUTHOR_URL } from "@/components/JsonLd";
import { AboutLink } from "@/components/About";
import "./site.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0b0a09",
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

// The saved theme, set before the first paint so it never pops.
const EARLY =
  '(function(){try{var t=localStorage.getItem("port-theme");' +
  'if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}})()';

// The case's font is cached by its URL, so the URL carries a hash of its bytes: a font cast
// from another sample reaches every visitor at once.
const CASE = `/fonts/case.woff2?v=${createHash("sha256").update(readFileSync(join(process.cwd(), "public/fonts/case.woff2"))).digest("hex").slice(0, 10)}`;

// The page's own faces, cut from IBM Plex Sans and Mono (public/fonts/README.md), and the font the
// case opens cast in.
const faces = [
  `@font-face { font-family: "UI Sans"; src: url("/fonts/ui-sans.woff2") format("woff2"); font-weight: 100 700; font-display: swap; }`,
  `@font-face { font-family: "UI Mono"; src: url("/fonts/ui-mono.woff2") format("woff2"); font-weight: 400; font-display: swap; }`,
  `@font-face { font-family: "Byeonhwa Case"; src: url("${CASE}") format("woff2"); font-display: block; }`,
].join("\n");

// the author, linked to his portfolio; the whole credit and the licence are on the about sheet
// (components/About.tsx)
const AUTHOR_NAME = "Kevin Liu";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: EARLY }} />
        <link rel="preload" href="/fonts/ui-sans.woff2" as="font" type="font/woff2" crossOrigin="" />
        <link rel="preload" href={CASE} as="font" type="font/woff2" crossOrigin="" />
        <style dangerouslySetInnerHTML={{ __html: faces }} />
      </head>
      <body>
        <header className="top">
          <div className="title">
            <a className="name" href="/" aria-label={data.name}>
              <Logo />
            </a>
            <h1 className="lede">{data.description}</h1>
          </div>
          <nav className="slip links" aria-label="About">
            <AboutLink />
            <a className="author" href={AUTHOR_URL} aria-label={`${data.name} is by ${AUTHOR_NAME}`}>
              {AUTHOR_NAME}
            </a>
            <a className="repo" href={data.repo} target="_blank" rel="noopener noreferrer" aria-label={`${data.name} on GitHub`} title={`${data.name} on GitHub`}>
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
              </svg>
            </a>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
