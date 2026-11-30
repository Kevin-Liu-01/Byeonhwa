// Render parity with port/render.py. For each input, draw the test set with drawGlyph from
// build/web/style-<label>.json, rasterise it and ref-<label>.json (Python's draw_glyph as
// contours) at 256 px, and report intersection over union. Then build the style with
// styleFrom from measure-<label>.json and source.json and compare every field with
// style-<label>.json.
//
// Two scores per input: "path" rasterises our path as drawn; "flat" first flattens it the
// way the reference was (pathToPolys: curves sampled, points thinned to 0.6 units), which
// removes the reference's own flattening from the comparison. Python draws the references
// from the medians as medians.bin stores them, in sixteenths of a unit, so a rule's
// threshold reads the same points in both (ン's curve turns 60 degrees to within a
// sixteenth). The references also hold the finale's CJK; one the porter has no medians for
// (囉) brings its strokes.
//
//   pnpm tsx lib/byeonhwa/test/render-parity.ts [label ...]

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import type { CanvasKit, Path } from "canvaskit-wasm";
import { loadCK } from "./load-ck";
import { pathToPolys } from "../contours";
import { loadDataNode } from "../data";
import { drawGlyph, styleFrom, type LatinMeasure, type Style } from "../render";
import { makeStroke, type Stroke } from "../stroke";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const LABELS = ["KSans", "KSerif", "Slab", "Oldstyle"];
const PX = 256; // pixels per em
const MARGIN = 32; // pixels around the em box (-120 to 880 high)

type Polys = { eo: boolean; polys: [number, number][][] };
// a reference for a glyph the porter has no medians for (囉) carries its strokes and advance
type Ref = Polys & { adv?: number; strokes?: { pts: [number, number][]; closed: boolean; ends: Stroke["ends"]; heavy: number }[] };

const readJSON = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;

function rasteriser(ck: CanvasKit) {
  const size = PX + 2 * MARGIN;
  const surface = ck.MakeSurface(size, size);
  if (!surface) throw new Error("no CPU surface");
  const canvas = surface.getCanvas();
  const paint = new ck.Paint();
  paint.setAntiAlias(false);
  paint.setColor(ck.WHITE);
  const k = PX / 1000;
  const info = { width: size, height: size, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB };
  return (path: Path): Uint8Array => {
    canvas.clear(ck.BLACK);
    canvas.save();
    canvas.translate(MARGIN, MARGIN + 880 * k);
    canvas.scale(k, -k);
    canvas.drawPath(path, paint);
    canvas.restore();
    const img = surface.makeImageSnapshot();
    const px = img.readPixels(0, 0, info) as Uint8Array;
    img.delete();
    const on = new Uint8Array(size * size);
    for (let i = 0; i < on.length; i++) on[i] = px[4 * i] > 127 ? 1 : 0;
    return on;
  };
}

function polyPath(ck: CanvasKit, ref: Polys): Path {
  const cmds: number[] = [];
  for (const poly of ref.polys) {
    if (poly.length < 3) continue;
    cmds.push(ck.MOVE_VERB, poly[0][0], poly[0][1]);
    for (const p of poly.slice(1)) cmds.push(ck.LINE_VERB, p[0], p[1]);
    cmds.push(ck.CLOSE_VERB);
  }
  const path = cmds.length ? ck.Path.MakeFromCmds(cmds)! : new ck.Path();
  path.setFillType(ref.eo ? ck.FillType.EvenOdd : ck.FillType.Winding);
  return path;
}

function iou(a: Uint8Array, b: Uint8Array): number {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) {
    inter += a[i] & b[i];
    uni += a[i] | b[i];
  }
  return uni ? inter / uni : 1;
}

function summary(scores: [string, number][]) {
  const vals = scores.map((s) => s[1]);
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const worst = [...scores].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([c, v]) => `${c} ${v.toFixed(4)}`).join(", ");
  return { mean, min: Math.min(...vals), worst };
}

/** Every field of two styles that differs, as "path: ours vs Python's". */
function diffs(ours: unknown, theirs: unknown, at = "style"): string[] {
  if (typeof theirs === "number" && typeof ours === "number") {
    const ok = ours === theirs || Math.abs(ours - theirs) <= 1e-9 * Math.max(1, Math.abs(theirs));
    return ok ? [] : [`${at}: ${ours} vs ${theirs}`];
  }
  if (Array.isArray(theirs) && Array.isArray(ours)) {
    if (ours.length !== theirs.length) return [`${at}: length ${ours.length} vs ${theirs.length}`];
    return theirs.flatMap((t, i) => diffs(ours[i], t, `${at}[${i}]`));
  }
  if (theirs && typeof theirs === "object" && ours && typeof ours === "object") {
    const o = ours as Record<string, unknown>, t = theirs as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(o), ...Object.keys(t)])];
    return keys.flatMap((k) => (k in o && k in t ? diffs(o[k], t[k], `${at}.${k}`) : [`${at}.${k}: ${k in o ? "only ours" : "only Python's"}`]));
  }
  return ours === theirs ? [] : [`${at}: ${JSON.stringify(ours)} vs ${JSON.stringify(theirs)}`];
}

async function main() {
  const labels = process.argv.slice(2).length ? process.argv.slice(2) : LABELS;
  const ck = await loadCK();
  const { med, source } = loadDataNode(`${ROOT}site/public/port`);
  const raster = rasteriser(ck);
  let failed = false;
  for (const label of labels) {
    const style = readJSON<Style>(`${ROOT}build/web/style-${label}.json`);
    const refs = readJSON<Record<string, Ref>>(`${ROOT}build/web/ref-${label}.json`);
    const asDrawn: [string, number][] = [], asFlat: [string, number][] = [];
    let ms = 0;
    for (const [ch, ref] of Object.entries(refs)) {
      const strokes = med.get(ch) ?? ref.strokes?.map((st) => makeStroke(st.pts, st.closed, st.ends, st.heavy));
      if (!strokes) throw new Error(`no medians for ${ch}`);
      const t0 = performance.now();
      const ours = drawGlyph(strokes, style, ch, ref.adv ?? med.adv(ch));
      ms += performance.now() - t0;
      const { polys, evenOdd } = pathToPolys(ours);
      const flat = polyPath(ck, { eo: evenOdd, polys });
      const theirs = polyPath(ck, ref);
      const r = raster(theirs);
      asDrawn.push([ch, iou(raster(ours), r)]);
      asFlat.push([ch, iou(raster(flat), r)]);
      ours.delete();
      flat.delete();
      theirs.delete();
    }
    const p = summary(asDrawn), f = summary(asFlat);
    const ok = p.mean >= 0.98 && p.min >= 0.9;
    failed ||= !ok;
    console.log(`${label.padEnd(9)} path mean ${p.mean.toFixed(4)} min ${p.min.toFixed(4)}   flat mean ${f.mean.toFixed(4)} min ${f.min.toFixed(4)}   ${(ms / asDrawn.length).toFixed(1)} ms/glyph   ${ok ? "ok" : "FAIL"}`);
    console.log(`${"".padEnd(9)} worst path: ${p.worst}`);
    console.log(`${"".padEnd(9)} worst flat: ${f.worst}`);

    const m = readJSON<LatinMeasure>(`${ROOT}build/web/measure-${label}.json`);
    const bad = diffs(styleFrom(m, source.measure, source.cjk), style);
    failed ||= bad.length > 0;
    console.log(`${"".padEnd(9)} styleFrom: ${bad.length ? `${bad.length} fields differ\n  ${bad.join("\n  ")}` : "every field matches"}`);
  }
  process.exitCode = failed ? 1 : 0;
}

main();
