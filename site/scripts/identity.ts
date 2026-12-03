// Draws Byeonhwa's identity with Byeonhwa: the mark's two manuscript cells (변 and 화), the
// headline's CJK as a small font, and the icons. Every glyph is drawn from Katagami Serif by
// the same code the converter runs.
//
//   cd site && pnpm exec tsx scripts/identity.ts
//
// KATAGAMI points at a Katagami checkout (default ~/repos/Katagami). Writes data/mark.json,
// public/fonts/ui-port.ttf, public/favicon.svg, public/favicon.ico and the PNG icons.

import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadCK } from "../lib/byeonhwa/test/load-ck";
import { loadDataNode } from "../lib/byeonhwa/data";
import { Font } from "../lib/byeonhwa/font";
import { measure } from "../lib/byeonhwa/measure";
import { drawGlyph, faceAdvance, styleFrom, type Style } from "../lib/byeonhwa/render";
import { ttContours } from "../lib/byeonhwa/contours";
import { writeTTF } from "../lib/byeonhwa/ttf";
import type { Medians } from "../lib/byeonhwa/data";

const KATAGAMI = process.env.KATAGAMI ?? join(homedir(), "repos/Katagami");
const SERIF = join(KATAGAMI, "fonts/serif/KatagamiSerif[wght].ttf");

/** The CJK the page sets in its own type: the headline's script names and the mark. */
const UI_CJK = "汉字かな한글변화";
const MARK = "변화";

const PAPER = [0xf4, 0xf1, 0xe6];
const INK = [0x1b, 0x1f, 0x1c];
const RULE = [0x3f, 0x8f, 0x5c];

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

// the headline's CJK, drawn from the weight the headline sets Katagami Serif at
const headStyle = styleAt(500);
const glyphs = [...UI_CJK].map((ch) => {
  const g = glyph(med, ch, headStyle);
  const cp = ch.codePointAt(0)!;
  return { name: `uni${cp.toString(16).toUpperCase()}`, codepoint: cp, ...g };
});
const ttf = writeTTF({
  family: "Byeonhwa UI",
  style: "Regular",
  psName: "ByeonhwaUI-Regular",
  version: "Version 1.000; drawn by Byeonhwa from Katagami Serif",
  copyright: `${source.copyright} Strokes traced from Noto Sans CJK SC and redrawn by Byeonhwa, styled from measurements of Katagami Serif.`,
  description: "The CJK of Byeonhwa's own page, drawn by Byeonhwa from Katagami Serif.",
  license: source.license,
  licenseURL: "https://openfontlicense.org",
  glyphs,
  jpSubstitutions: [],
});
writeFileSync("public/fonts/ui-port.ttf", ttf);

// the icons: one manuscript cell on paper, with 변 drawn heavier for small sizes
const iconStyle = styleAt(760);
const bian = svgD(glyph(med, "변", iconStyle).contours);

/** One cell on paper at `size` px: the cell's square, inset by `pad`, and 변 inside it. */
function iconPNG(size: number, pad: number, line: number): Uint8Array {
  const surface = ck.MakeSurface(size, size)!;
  const c = surface.getCanvas();
  c.clear(ck.Color(PAPER[0], PAPER[1], PAPER[2], 1));
  const rule = new ck.Paint();
  rule.setAntiAlias(true);
  rule.setStyle(ck.PaintStyle.Stroke);
  rule.setStrokeWidth(line);
  rule.setColor(ck.Color(RULE[0], RULE[1], RULE[2], 1));
  const side = size - 2 * pad;
  c.drawRect(ck.LTRBRect(pad + line / 2, pad + line / 2, size - pad - line / 2, size - pad - line / 2), rule);
  const ink = new ck.Paint();
  ink.setAntiAlias(true);
  ink.setColor(ck.Color(INK[0], INK[1], INK[2], 1));
  const p = ck.Path.MakeFromSVGString(bian)!;
  // the em box runs from -880 to 120 in y down; the glyph fills the cell less a margin
  const inner = side - 2 * line;
  const k = (inner * 0.86) / 1000;
  c.save();
  c.translate(pad + line + (inner - 1000 * k) / 2, pad + line + (inner - 1000 * k) / 2 + 880 * k);
  c.scale(k, k);
  c.drawPath(p, ink);
  c.restore();
  const img = surface.makeImageSnapshot();
  const png = img.encodeToBytes()!;
  img.delete();
  p.delete();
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

writeFileSync("public/favicon.ico", ico([16, 32, 48].map((s) => [s, iconPNG(s, 0, Math.max(1, s / 16))])));
writeFileSync("public/apple-touch-icon.png", iconPNG(180, 22, 4));
writeFileSync("public/icon-192.png", iconPNG(192, 16, 4));
writeFileSync("public/icon-512.png", iconPNG(512, 40, 10));
// a maskable icon keeps its art inside the middle 80 percent
writeFileSync("public/icon-maskable-512.png", iconPNG(512, 96, 10));

const hex = (c: number[]) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
writeFileSync(
  "public/favicon.svg",
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><rect width="1000" height="1000" fill="${hex(PAPER)}"/>` +
    `<rect x="31" y="31" width="938" height="938" fill="none" stroke="${hex(RULE)}" stroke-width="62"/>` +
    `<path transform="translate(${(1000 - 806) / 2 + 0} ${(1000 - 806) / 2 + 880 * 0.806}) scale(0.806)" fill="${hex(INK)}" d="${bian}"/></svg>\n`,
);

console.log("mark, ui-port.ttf and icons written");
