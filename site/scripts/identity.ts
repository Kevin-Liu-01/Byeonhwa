// Draws Byeonhwa's identity with Byeonhwa: the mark's two manuscript cells (변 and 화), and the
// icons, 변 polished on the face of a sort of type metal. Every glyph is drawn from Katagami
// Serif (data/katagami-serif.woff2, cut by port/site_data.py) by the same code the converter runs.
//
//   cd site && pnpm exec tsx scripts/identity.ts
//
// Writes data/mark.json, public/favicon.svg, public/favicon.ico and the PNG icons.

import { readFileSync, writeFileSync } from "node:fs";
import { loadCK } from "../lib/byeonhwa/test/load-ck";
import { loadDataNode } from "../lib/byeonhwa/data";
import { Font } from "../lib/byeonhwa/font";
import { measure } from "../lib/byeonhwa/measure";
import { drawGlyph, faceAdvance, styleFrom, type Style } from "../lib/byeonhwa/render";
import { ttContours } from "../lib/byeonhwa/contours";
import type { Medians } from "../lib/byeonhwa/data";

const SERIF = "data/katagami-serif.woff2";

const MARK = "변화";

// type metal as the page draws it (app/site.css): gradients from top to bottom, as stops of
// [offset, colour, opacity]. The body is lit from above, its top edge catches the lamp and its
// foot falls into shadow, and the face is polished where it prints.
type Stop = [number, string, number];
const BODY: Stop[] = [[0, "#5f5b55", 1], [0.46, "#3b3834", 1], [1, "#272522", 1]];
const EDGE: Stop[] = [[0, "#fff8ec", 0.42], [0.1, "#fff8ec", 0], [0.9, "#000000", 0], [1, "#000000", 0.6]];
const FACE: Stop[] = [[0, "#fffaf0", 1], [0.6, "#ebe4d6", 1], [1, "#c9c1b2", 1]];
const ROUND = 0.16; // a tile's corner radius, as a share of its side

const ck = await loadCK();
const { med, source } = loadDataNode("public/port");

function styleAt(wght: number): Style {
  const font = Font.fromBytes(new Uint8Array(readFileSync(SERIF)), wght);
  return styleFrom(measure(font), source.measure, source.cjk);
}

function glyph(m: Medians, ch: string, s: Style) {
  const path = drawGlyph(m.get(ch)!, s, ch, m.adv(ch));
  const contours = ttContours(path);
  path.delete();
  return { contours, advance: Math.round(faceAdvance(m.adv(ch), s)) };
}

const svgD = (contours: number[][][]) => contours.map((c) => "M" + c.map(([x, y]) => `${x} ${-y}`).join("L") + "Z").join("");

// the mark: 변 and 화 at a weight that holds at 20 px
const markStyle = styleAt(620);
const mark = Object.fromEntries([...MARK].map((ch) => [ch, svgD(glyph(med, ch, markStyle).contours)]));
writeFileSync("data/mark.json", JSON.stringify(mark) + "\n");

// the icons: one sort, with 변 drawn heavier for small sizes
const iconStyle = styleAt(760);
const bian = svgD(glyph(med, "변", iconStyle).contours);
// the glyph's ink box, centred on the face with its longer side at `art` of the face's side
const INK_BOX = (() => {
  const p = ck.Path.MakeFromSVGString(bian)!;
  const b = p.computeTightBounds();
  p.delete();
  return { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] };
})();
const ART = 0.7;
// a maskable icon keeps its art inside a circle of 40 percent of the side
const MASKABLE_ART = 0.54;
/** The scale and offset that set the ink box on a face of `size`. */
function place(size: number, art: number) {
  const k = (size * art) / Math.max(INK_BOX.w, INK_BOX.h);
  return { k, x: (size - INK_BOX.w * k) / 2 - INK_BOX.x * k, y: (size - INK_BOX.h * k) / 2 - INK_BOX.y * k };
}

const ckStops = (stops: Stop[]) => ({
  colors: stops.map(([, c, a]) => ck.Color(parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), a)),
  pos: stops.map(([o]) => o),
});

/** One sort's face at `size` px. A tile is rounded and stands on a clear ground; a full icon
 * fills its square, for the platforms that cut their own shape from it. `art` is the share of
 * the side the glyph's ink may take, smaller for a maskable icon. */
function iconPNG(size: number, { tile, art = ART }: { tile: boolean; art?: number }): Uint8Array {
  const surface = ck.MakeSurface(size, size)!;
  const c = surface.getCanvas();
  c.clear(ck.TRANSPARENT);
  const box = ck.LTRBRect(0, 0, size, size);
  const shape = ck.RRectXY(box, tile ? size * ROUND : 0, tile ? size * ROUND : 0);
  const fill = (stops: Stop[], y0: number, y1: number) => {
    const { colors, pos } = ckStops(stops);
    const paint = new ck.Paint();
    paint.setAntiAlias(true);
    paint.setShader(ck.Shader.MakeLinearGradient([0, y0], [0, y1], colors, pos, ck.TileMode.Clamp));
    return paint;
  };
  const body = fill(BODY, 0, size);
  c.drawRRect(shape, body);
  const edge = fill(EDGE, 0, size);
  c.drawRRect(shape, edge);
  const at = place(size, art);
  const p = ck.Path.MakeFromSVGString(bian)!;
  c.save();
  c.translate(at.x, at.y);
  c.scale(at.k, at.k);
  const face = fill(FACE, INK_BOX.y, INK_BOX.y + INK_BOX.h);
  c.drawPath(p, face);
  c.restore();
  const img = surface.makeImageSnapshot();
  const png = img.encodeToBytes()!;
  for (const x of [img, p, body, edge, face]) x.delete();
  surface.delete();
  return png;
}

function ico(pngs: [number, Uint8Array][]): Uint8Array {
  const head = 6 + 16 * pngs.length;
  const total = head + pngs.reduce((n, [, b]) => n + b.length, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint16(2, 1, true);
  v.setUint16(4, pngs.length, true);
  let at = head;
  pngs.forEach(([size, png], i) => {
    const e = 6 + 16 * i;
    v.setUint8(e, size % 256);
    v.setUint8(e + 1, size % 256);
    v.setUint16(e + 4, 1, true);
    v.setUint16(e + 6, 32, true);
    v.setUint32(e + 8, png.length, true);
    v.setUint32(e + 12, at, true);
    out.set(png, at);
    at += png.length;
  });
  return out;
}

writeFileSync("public/favicon.ico", ico([16, 32, 48].map((s) => [s, iconPNG(s, { tile: true, art: 0.76 })])));
// iOS rounds the touch icon itself and fills a clear corner with black, so it fills its square
writeFileSync("public/apple-touch-icon.png", iconPNG(180, { tile: false }));
writeFileSync("public/icon-192.png", iconPNG(192, { tile: true }));
writeFileSync("public/icon-512.png", iconPNG(512, { tile: true }));
writeFileSync("public/icon-maskable-512.png", iconPNG(512, { tile: false, art: MASKABLE_ART }));

const svgStops = (stops: Stop[]) =>
  stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a < 1 ? ` stop-opacity="${a}"` : ""}/>`).join("");
const R = 1000 * ROUND;
const svgAt = place(1000, 0.76);
const fmt = (n: number) => +n.toFixed(2);
writeFileSync(
  "public/favicon.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><defs>` +
    `<linearGradient id="b" x2="0" y2="1">${svgStops(BODY)}</linearGradient>` +
    `<linearGradient id="e" x2="0" y2="1">${svgStops(EDGE)}</linearGradient>` +
    `<linearGradient id="f" x2="0" y2="1">${svgStops(FACE)}</linearGradient></defs>` +
    `<rect width="1000" height="1000" rx="${R}" fill="url(#b)"/><rect width="1000" height="1000" rx="${R}" fill="url(#e)"/>` +
    `<path transform="translate(${fmt(svgAt.x)} ${fmt(svgAt.y)}) scale(${fmt(svgAt.k)})" fill="url(#f)" d="${bian}"/></svg>\n`,
);

console.log("mark and icons written");
