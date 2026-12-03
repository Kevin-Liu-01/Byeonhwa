// Byeonhwa's engine over standard input and output, one JSON request per line and one JSON
// reply per line, so port/story.py and port/site_data.py draw Chinese, Japanese and Korean
// with the engine the converter runs (port/ts_engine.py starts it).
//   {op:"style", font, wght?}            -> {style}  measured, styled and matched to gray
//   {op:"draw", strokes, style, ch, adv} -> {contours}  the glyph, as the TrueType contours a font holds
//   {op:"parts", strokes, style, ch}     -> {parts: [{contours, kinds, stroke}]}  each stroke drawn on its own
// Contours are polygons on an eighth of a unit, oriented for TrueType (nonzero fill): skia-python's
// older boolean ops give up on some outlines this engine's CanvasKit draws (EB Garamond's 永),
// with their curves or drawn straight, and take them as a font holds them.
// A failed request replies {error}.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Path } from "canvaskit-wasm";
import { loadCK } from "../lib/byeonhwa/test/load-ck";
import { loadDataNode } from "../lib/byeonhwa/data";
import { Font } from "../lib/byeonhwa/font";
import { measure } from "../lib/byeonhwa/measure";
import { matchGray } from "../lib/byeonhwa/gray";
import { drawGlyph, glyphParts, styleFrom, type Style } from "../lib/byeonhwa/render";
import type { Stroke } from "../lib/byeonhwa/stroke";
import { ttContours } from "../lib/byeonhwa/contours";

await loadCK();
const { med, source } = loadDataNode("public/port");

// on an eighth of a unit: whole units narrowed a hairline by up to one, and the story's
// morph check reads a stroke a hundredth under its floor as thin
const outline = (p: Path) => ({ contours: ttContours(p, 0.6, 8) });

function reply(req: { op: string; font?: string; wght?: number; strokes?: Stroke[]; style?: Style; ch?: string; adv?: number }) {
  if (req.op === "style") {
    const font = Font.fromBytes(new Uint8Array(readFileSync(req.font!)), req.wght ?? undefined);
    return { style: matchGray(styleFrom(measure(font), source.measure, source.cjk), font, med) };
  }
  if (req.op === "draw") {
    const p = drawGlyph(req.strokes!, req.style!, req.ch!, req.adv ?? 1000);
    const out = outline(p);
    p.delete();
    return out;
  }
  if (req.op === "parts") {
    return {
      parts: glyphParts(req.strokes!, req.style!, req.ch!).map(({ path, kinds, stroke }) => {
        const out = { ...outline(path), kinds, stroke };
        path.delete();
        return out;
      }),
    };
  }
  throw new Error(`no op ${req.op}`);
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  let out: unknown;
  try {
    out = reply(JSON.parse(line));
  } catch (err) {
    out = { error: err instanceof Error ? err.stack ?? err.message : String(err) };
  }
  process.stdout.write(JSON.stringify(out) + "\n");
}
