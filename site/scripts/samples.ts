// Writes data/samples.json, each sample font the page offers with its file and its license, and
// public/samples/names.svg, each sample's name drawn from its own outlines as one symbol, so the
// page shows every face without loading any of them and its HTML carries no outlines.
//
//   cd site && pnpm exec tsx scripts/samples.ts

import { readFileSync, writeFileSync } from "node:fs";
import { loadCK } from "../lib/byeonhwa/test/load-ck";
import { Font } from "../lib/byeonhwa/font";
import { bbox, type Poly } from "../lib/byeonhwa/geom";

// the first is the font the case opens cast in (scripts/case-font.ts)
const SAMPLES = [
  { id: "inter", name: "Inter", file: "inter.woff2", license: "OFL-Inter.txt" },
  { id: "geist", name: "Geist", file: "geist.woff2", license: "OFL-Geist.txt" },
  { id: "dm-sans", name: "DM Sans", file: "dm-sans.woff2", license: "OFL-DM-Sans.txt" },
  { id: "ibm-plex-sans", name: "IBM Plex Sans", file: "ibm-plex-sans.woff2", license: "OFL-IBM-Plex.txt" },
  { id: "roboto", name: "Roboto", file: "roboto.woff2", license: "OFL-Roboto.txt" },
  { id: "jetbrains-mono", name: "JetBrains Mono", file: "jetbrains-mono.woff2", license: "OFL-JetBrains-Mono.txt" },
  { id: "manrope", name: "Manrope", file: "manrope.woff2", license: "OFL-Manrope.txt" },
  { id: "instrument-serif", name: "Instrument Serif", file: "instrument-serif.woff2", license: "OFL-Instrument-Serif.txt" },
  { id: "eb-garamond", name: "EB Garamond", file: "eb-garamond.woff2", license: "OFL-EB-Garamond.txt" },
  { id: "katagami-sans", name: "Katagami Sans", file: "katagami-sans.woff2", license: "OFL-Katagami.txt" },
  { id: "arvo", name: "Arvo", file: "arvo.ttf", license: "OFL-Arvo.txt" },
  { id: "playfair-display", name: "Playfair Display", file: "playfair-display.woff2", license: "OFL-Playfair-Display.txt" },
  { id: "oswald", name: "Oswald", file: "oswald.woff", license: "OFL-Oswald.txt" },
  { id: "fraunces", name: "Fraunces", file: "fraunces.woff2", license: "OFL-Fraunces.txt" },
];

await loadCK();
const out = SAMPLES.map((s) => {
  const font = Font.fromBytes(new Uint8Array(readFileSync(`public/samples/${s.file}`)));
  const polys: Poly[] = [];
  const parts: string[] = [];
  let x = 0;
  for (const ch of s.name) {
    if (ch !== " ") {
      for (const p of font.polys(ch, 4)) polys.push(p.map(([px, py]) => [px + x, py]));
      // fontkit's own path keeps the curves, which is a tenth the size of the polygons
      const g = font.fk.glyphForCodePoint(ch.codePointAt(0)!) as unknown as { path: { scale(x: number, y: number): { translate(x: number, y: number): { toSVG(): string } } } };
      parts.push(g.path.scale(font.k, -font.k).translate(x, 0).toSVG());
    }
    x += font.advance(ch);
  }
  const [, y0, , y1] = bbox(polys);
  const d = parts.join("").replace(/-?\d+\.\d+/g, (n) => String(Math.round(Number(n))));
  return { ...s, family: font.family, d, width: Math.round(x), top: Math.round(-y1), bottom: Math.round(-y0) };
});
// a symbol's box runs 30 units past the name's ink above and below
const box = (s: (typeof out)[number]) => `0 ${s.top - 30} ${s.width} ${s.bottom - s.top + 60}`;
writeFileSync(
  "public/samples/names.svg",
  `<svg xmlns="http://www.w3.org/2000/svg">` + out.map((s) => `<symbol id="${s.id}" viewBox="${box(s)}"><path d="${s.d}"/></symbol>`).join("") + `</svg>\n`,
);
// a button's box runs 30 units past the ink above and 30 below the baseline, so every name's capitals
// set at one size on one baseline and a descender hangs below the box
writeFileSync("data/samples.json", JSON.stringify(out.map(({ d, ...rest }) => ({ ...rest, box: `0 ${rest.top - 30} ${rest.width} ${60 - rest.top}` })), null, 1) + "\n");
console.log(out.map((s) => `${s.id} ${s.d.length}`).join("\n"));
