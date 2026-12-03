// Draws the share cards from what the converter draws: a sample's letters on a copybook's
// lines, 永 taken apart in a manuscript square, and a row of squares with the glyphs
// Byeonhwa drew from the same font.
//
//   cd site && pnpm exec tsx scripts/cards.ts
//
// Writes public/og.png (Katagami Serif) and public/og-how.png (EB Garamond), 1200 by 630.

import { readFileSync, writeFileSync } from "node:fs";
import type { Canvas, CanvasKit, Paint } from "canvaskit-wasm";
import { loadCK } from "../lib/byeonhwa/test/load-ck";
import { loadDataNode } from "../lib/byeonhwa/data";
import { Font } from "../lib/byeonhwa/font";
import { measure } from "../lib/byeonhwa/measure";
import { drawGlyph, styleFrom } from "../lib/byeonhwa/render";
import { ttContours } from "../lib/byeonhwa/contours";
import { specimen } from "../lib/byeonhwa/probes";
import { anatomy } from "../lib/byeonhwa/anatomy";
import mark from "../data/mark.json";

const W = 1200, H = 630;
const PAPER = "#f4f1e6", INK = "#1b1f1c", RULE = "#a8cbb2", GREEN = "#2c7549";
const ROW = "汉字かな한글永国学道心のか";

const ck: CanvasKit = await loadCK();
const { med, source } = loadDataNode("public/port");
const ui = Font.fromBytes(new Uint8Array(readFileSync("public/fonts/ui-sans.woff2")), 600);

function paint(color: string, stroke = 0): Paint {
  const p = new ck.Paint();
  p.setAntiAlias(true);
  p.setColor(ck.parseColorString(color));
  if (stroke) {
    p.setStyle(ck.PaintStyle.Stroke);
    p.setStrokeWidth(stroke);
    p.setStrokeCap(ck.StrokeCap.Round);
    p.setStrokeJoin(ck.StrokeJoin.Round);
  }
  return p;
}

/** SVG path data in em units (y down, baseline 0) at `size` px, its origin at (x, y). */
function svg(c: Canvas, d: string, x: number, y: number, size: number, p: Paint) {
  const path = ck.Path.MakeFromSVGString(d);
  if (!path) return;
  c.save();
  c.translate(x, y);
  c.scale(size / 1000, size / 1000);
  c.drawPath(path, p);
  c.restore();
  path.delete();
}

/** A line of text in Katagami Sans from its outlines, its baseline at (x, y). */
function text(c: Canvas, s: string, x: number, y: number, size: number, p: Paint) {
  let at = 0;
  for (const ch of s) {
    if (ch !== " ") {
      const polys = ui.polys(ch, 12);
      const d = polys.map((q) => "M" + q.map(([px, py]) => `${px} ${-py}`).join("L") + "Z").join("");
      svg(c, d, x + (at * size) / 1000, y, size, p);
    }
    at += ui.advance(ch);
  }
}

function card(file: string, out: string, title: string) {
  const font = Font.fromBytes(new Uint8Array(readFileSync(file)));
  const m = measure(font);
  const style = styleFrom(m, source.measure, source.cjk);
  const spec = specimen(font, m);
  const surface = ck.MakeSurface(W, H)!;
  const c = surface.getCanvas();
  c.clear(ck.parseColorString(PAPER));
  const ink = paint(INK), rule = paint(RULE, 2), edge = paint(GREEN, 3);

  // the mark and the title
  for (const [i, ch] of (["변", "화"] as const).entries()) {
    const x = 64 + i * 62;
    c.drawRect(ck.LTRBRect(x, 56, x + 58, 114), edge);
    svg(c, mark[ch], x + 5, 56 + 5 + 880 * 0.048, 48, ink);
  }
  text(c, title, 200, 102, 50, ink);

  // the letters on their lines, with their marks
  const size = 132, base = 330, left = 64;
  for (const y of [spec.ascender, spec.cap, spec.xheight, 0, spec.descender]) {
    const yy = base - (y * size) / 1000;
    c.drawLine(0, yy, 690, yy, y === 0 ? paint(GREEN, 2) : rule);
  }
  let x = left;
  const probe = paint(GREEN, 2.5);
  for (const l of spec.letters.slice(0, 7)) {
    svg(c, l.d, x, base, size, ink);
    for (const p of l.probes) {
      const k = size / 1000;
      if (p.kind === "ring") c.drawCircle(x + p.c[0] * k, base - p.c[1] * k, p.r * k, probe);
      else c.drawLine(x + p.a[0] * k, base - p.a[1] * k, x + p.b[0] * k, base - p.b[1] * k, probe);
    }
    x += ((l.advance + 120) * size) / 1000;
  }

  // 永 taken apart in its square
  const a = anatomy(med.get("永")!, style, "永");
  const S = 400, X = 740, Y = 64, k = S / 1000;
  c.drawRect(ck.LTRBRect(X, Y, X + S, Y + S), edge);
  const guide = paint(RULE, 1.5);
  guide.setPathEffect(ck.PathEffect.MakeDash([8, 7], 0));
  c.drawLine(X + S / 2, Y, X + S / 2, Y + S, guide);
  c.drawLine(X, Y + S / 2, X + S, Y + S / 2, guide);
  c.drawLine(X, Y, X + S, Y + S, guide);
  c.drawLine(X + S, Y, X, Y + S, guide);
  const median = paint(GREEN, 10); // em units, drawn at the square's scale
  for (const s of a.strokes) svg(c, s.d, X, Y + 880 * k, S, ink);
  for (const s of a.strokes) svg(c, s.median, X, Y + 880 * k, S, median);

  // a row of squares with glyphs drawn from the same font
  const cell = 72, gap = 0, rowY = 498;
  ROW.split("").forEach((ch, i) => {
    const cx = 64 + i * (cell + gap);
    if (cx + cell > W - 40) return;
    c.drawRect(ck.LTRBRect(cx, rowY, cx + cell, rowY + cell), rule);
    const g = drawGlyph(med.get(ch)!, style, ch, med.adv(ch));
    const d = ttContours(g).map((r) => "M" + r.map(([px, py]) => `${px} ${-py}`).join("L") + "Z").join("");
    g.delete();
    svg(c, d, cx + cell * 0.1 + ((1000 - med.adv(ch)) / 2) * (cell * 0.8) / 1000, rowY + cell * 0.1 + 880 * (cell * 0.8) / 1000, cell * 0.8, ink);
  });

  const img = surface.makeImageSnapshot();
  writeFileSync(out, img.encodeToBytes()!);
  img.delete();
  surface.delete();
}

card("public/samples/katagami-serif.woff2", "public/og.png", "Byeonhwa");
card("public/samples/eb-garamond.woff2", "public/og-how.png", "How it works");
console.log("og.png and og-how.png written");
