// A CanvasKit path as polygons, and polygons as the contours of a TrueType glyph: port/build_font.py
// contours() and tt_glyph().

import type { Path } from "canvaskit-wasm";
import { CK } from "./ck";
import { rdp, type Pt } from "./stroke";

// toCmds() verbs
const MOVE = 0, LINE = 1, QUAD = 2, CONIC = 3, CUBIC = 4, CLOSE = 5;

/** Thin a closed polygon's points to within `tol` units of its outline (render.py rdp_poly). */
function rdpPoly(poly: Pt[], tol: number): Pt[] {
  if (poly.length < 4) return poly;
  return rdp([...poly, poly[0]], tol).slice(0, -1);
}

/** The contours of toCmds() output, curves sampled at 8 steps. With `forceClose`, every contour
 * ends with a line back to its start when it ends elsewhere, as skia.Path.Iter(path, True) does. */
function flatten(cmds: Float32Array, forceClose: boolean): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  let move: Pt = [0, 0], last: Pt = [0, 0];
  const end = () => {
    if (forceClose && cur.length && (last[0] !== move[0] || last[1] !== move[1])) cur.push(move);
    if (cur.length > 2) out.push(cur);
    cur = [];
    last = move;
  };
  for (let i = 0; i < cmds.length; ) {
    const verb = cmds[i++];
    if (verb === MOVE) {
      end();
      move = last = [cmds[i++], cmds[i++]];
      cur = [move];
    } else if (verb === LINE) {
      last = [cmds[i++], cmds[i++]];
      cur.push(last);
    } else if (verb === QUAD || verb === CONIC || verb === CUBIC) {
      const n = verb === CUBIC ? 3 : 2;
      const P: Pt[] = [last];
      for (let k = 0; k < n; k++) P.push([cmds[i++], cmds[i++]]);
      const w = verb === CONIC ? cmds[i++] : 1; // a quad is a conic of weight 1
      for (let s = 1; s <= 8; s++) {
        const t = s / 8, u = 1 - t;
        if (verb === CUBIC) {
          const a = u ** 3, b = 3 * u * u * t, c = 3 * u * t * t, d = t ** 3;
          cur.push([a * P[0][0] + b * P[1][0] + c * P[2][0] + d * P[3][0], a * P[0][1] + b * P[1][1] + c * P[2][1] + d * P[3][1]]);
        } else {
          const a = u * u, b = 2 * w * u * t, c = t * t, den = a + b + c;
          cur.push([(a * P[0][0] + b * P[1][0] + c * P[2][0]) / den, (a * P[0][1] + b * P[1][1] + c * P[2][1]) / den]);
        }
      }
      last = P[n];
    } else if (verb === CLOSE) {
      end();
    } else {
      throw new Error(`unknown path verb ${verb}`);
    }
  }
  end();
  return out;
}

/** A path as polygons (lines kept, curves sampled, then thinned to `tol` units) and whether it
 * fills even-odd, as skia's boolean operations leave it. */
export function pathToPolys(path: Path, tol = 0.6): { polys: Pt[][]; evenOdd: boolean } {
  const polys = flatten(path.toCmds(), true).map((c) => rdpPoly(c, tol));
  return { polys, evenOdd: path.getFillType().value === CK().FillType.EvenOdd.value };
}

/** Twice the signed area: positive when the contour runs counterclockwise in y-up units. */
function area2(c: Pt[]): number {
  let s = 0;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) s += c[j][0] * c[i][1] - c[i][0] * c[j][1];
  return s;
}

/** Where p lies against polygon c: 1 inside, -1 outside, 0 on its outline (within 1e-6 units). */
function side(p: Pt, c: Pt[]): number {
  let inside = false;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [ax, ay] = c[j], [bx, by] = c[i];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / L2)) : 0;
    if (Math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy) < 1e-6) return 0;
    if (ay > p[1] !== by > p[1] && p[0] < ax + ((p[1] - ay) * dx) / dy) inside = !inside;
  }
  return inside ? 1 : -1;
}

/** Whether contour a lies inside contour b. The contours do not cross, so the first point of a,
 * vertex or edge midpoint, that is off b's outline decides. */
function within(a: Pt[], b: Pt[]): boolean {
  const mids = a.map((p, i): Pt => [(p[0] + a[(i + 1) % a.length][0]) / 2, (p[1] + a[(i + 1) % a.length][1]) / 2]);
  for (const p of [...a, ...mids]) {
    const s = side(p, b);
    if (s) return s > 0;
  }
  return false;
}

const otRound = (v: number) => Math.floor(v + 0.5);

/** Polygons to a TrueType glyph's contours (tt_glyph): overlaps removed, outer contours
 * clockwise and counters counterclockwise in y-up units, points rounded to integers, and
 * contours that rounding leaves with no area dropped. */
export function ttGlyph(polys: Pt[][], evenOdd = false, grid = 1): Pt[][] {
  const ck = CK();
  const p = new ck.Path();
  p.setFillType(evenOdd ? ck.FillType.EvenOdd : ck.FillType.Winding);
  for (const poly of polys) {
    if (poly.length < 3) continue;
    p.addPoly(Float32Array.from(poly.flat()), true);
  }
  // Simplify leaves non-overlapping contours that fill the same area under even-odd.
  const ok = p.simplify();
  const cmds = p.toCmds();
  p.delete();
  if (!ok) throw new Error("simplify failed on the glyph's polygons");
  const raw = flatten(cmds, false).map(dedupe).filter((c) => c.length > 2);
  // A contour inside an odd number of others is a counter.
  const box = raw.map(bounds);
  const size = raw.map((c) => Math.abs(area2(c)));
  const out: Pt[][] = [];
  raw.forEach((c, i) => {
    let depth = 0;
    raw.forEach((d, j) => {
      if (j !== i && size[j] > size[i] && enclosed(box[i], box[j]) && within(c, d)) depth++;
    });
    const r = dedupe(c.map(([x, y]): Pt => [otRound(x * grid) / grid, otRound(y * grid) / grid]));
    const a = r.length > 2 ? area2(r) : 0;
    if (!a) return;
    // TrueType fills clockwise outlines: outer contours clockwise (negative area), counters
    // counterclockwise. Reversing keeps the first point.
    const outer = depth % 2 === 0;
    out.push(outer === a > 0 ? [r[0], ...r.slice(1).reverse()] : r);
  });
  return out;
}

/** A path as a TrueType glyph's contours: pathToPolys() then ttGlyph(), as build_font.py draws
 * each glyph with contours() and tt_glyph(). */
export function ttContours(path: Path, tol = 0.6, grid = 1): Pt[][] {
  const { polys, evenOdd } = pathToPolys(path, tol);
  return ttGlyph(polys, evenOdd, grid);
}

/** The contour without repeated points, its closing point included. */
function dedupe(c: Pt[]): Pt[] {
  const out = c.filter((p, i) => i === 0 || p[0] !== c[i - 1][0] || p[1] !== c[i - 1][1]);
  while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
  return out;
}

function bounds(c: Pt[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of c) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

function enclosed(a: number[], b: number[]): boolean {
  return a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
}
