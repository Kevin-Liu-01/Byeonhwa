// Draw CJK glyphs from stroke medians in the style measured from a Latin font: port/render.py
// on CanvasKit.
//
// The rule for every detail is the same: keep how the CJK source pairs with its own Latin,
// and change each detail by the ratio between the target Latin and the source's Latin.
//
// Arrays of points stand in for numpy arrays. Every helper returns new arrays and never
// changes the strokes it is given, since the medians are shared across glyphs.

import type { Path, PathOp } from "canvaskit-wasm";
import { CK } from "./ck";
import { makeStroke, rdp, type Pt, type Stroke } from "./stroke";

export const CENTER: Pt = [500.0, 380.0]; // centre of the ideographic em box (-120 to 880)
export const STEP = 4.0; // resampling step along a median, em units
export const SOURCE_STEM = 78.4; // Noto Sans CJK's vertical at wght 400, the width the source strokes are drawn at

// ---- numpy and Python semantics ---------------------------------------------------------

const DEG = 180.0 / Math.PI;
const RAD = Math.PI / 180.0;
const degrees = (r: number) => r * DEG;
const radians = (d: number) => d * RAD;

/** Python's float %: the result takes the divisor's sign. */
function pymod(a: number, b: number): number {
  const m = a % b;
  if (m === 0) return b < 0 ? -0 : 0;
  return m < 0 !== b < 0 ? m + b : m;
}

/** The first index whose value is above x (bisect_right). */
function bisectRight(xp: ArrayLike<number>, x: number): number {
  let lo = 0, hi = xp.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x >= xp[mid]) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The first index whose value is at or above x (np.searchsorted, side left). */
function searchsorted(xp: ArrayLike<number>, x: number): number {
  let lo = 0, hi = xp.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xp[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** np.interp: linear, clamped at both ends, for increasing xp. */
function interp(x: number, xp: ArrayLike<number>, fp: ArrayLike<number>): number {
  const n = xp.length;
  if (Number.isNaN(x)) return x;
  if (x > xp[n - 1]) return fp[n - 1];
  if (x < xp[0]) return fp[0];
  const j = bisectRight(xp, x) - 1;
  if (j === n - 1 || xp[j] === x) return fp[j];
  const slope = (fp[j + 1] - fp[j]) / (xp[j + 1] - xp[j]);
  let r = slope * (x - xp[j]) + fp[j];
  if (Number.isNaN(r)) {
    r = slope * (x - xp[j + 1]) + fp[j + 1];
    if (Number.isNaN(r) && fp[j] === fp[j + 1]) r = fp[j];
  }
  return r;
}

/** np.linspace for scalars. */
function linspace(a: number, b: number, k: number): number[] {
  const div = k - 1, delta = b - a, step = delta / div;
  const out = new Array<number>(k);
  for (let i = 0; i < k; i++) out[i] = (step === 0 ? (i / div) * delta : i * step) + a;
  if (k > 1) out[k - 1] = b;
  return out;
}

/** np.linspace between two points. */
function linspacePts(a: Pt, b: Pt, k: number): Pt[] {
  const div = k - 1, dx = b[0] - a[0], dy = b[1] - a[1];
  const sx = dx / div, sy = dy / div;
  const zero = sx === 0 || sy === 0;
  const out = new Array<Pt>(k);
  for (let i = 0; i < k; i++) out[i] = zero ? [(i / div) * dx + a[0], (i / div) * dy + a[1]] : [i * sx + a[0], i * sy + a[1]];
  if (k > 1) out[k - 1] = [b[0], b[1]];
  return out;
}

/** np.arange for floats. */
function arange(start: number, stop: number, step: number): number[] {
  const n = Math.max(0, Math.ceil((stop - start) / step));
  const out = new Array<number>(n);
  if (n > 0) out[0] = start;
  if (n > 1) {
    const delta = start + step - start;
    for (let i = 1; i < n; i++) out[i] = start + i * delta;
  }
  return out;
}

/** np.unwrap. */
function unwrap(p: number[]): number[] {
  const out = p.slice();
  let cum = 0;
  for (let i = 1; i < p.length; i++) {
    const dd = p[i] - p[i - 1];
    let ddmod = pymod(dd + Math.PI, 2 * Math.PI) - Math.PI;
    if (ddmod === -Math.PI && dd > 0) ddmod = Math.PI;
    let corr = ddmod - dd;
    if (Math.abs(dd) < Math.PI) corr = 0;
    cum += corr;
    out[i] = p[i] + cum;
  }
  return out;
}

/** np.gradient along a polyline: central differences inside, one-sided at the ends. */
function gradient(c: Pt[]): Pt[] {
  const n = c.length;
  const t = new Array<Pt>(n);
  t[0] = [c[1][0] - c[0][0], c[1][1] - c[0][1]];
  t[n - 1] = [c[n - 1][0] - c[n - 2][0], c[n - 1][1] - c[n - 2][1]];
  for (let i = 1; i < n - 1; i++) t[i] = [(c[i + 1][0] - c[i - 1][0]) / 2.0, (c[i + 1][1] - c[i - 1][1]) / 2.0];
  return t;
}

/** The angle of each segment of a polyline. */
function headings(c: Pt[]): number[] {
  const out = new Array<number>(Math.max(0, c.length - 1));
  for (let i = 0; i + 1 < c.length; i++) out[i] = Math.atan2(c[i + 1][1] - c[i][1], c[i + 1][0] - c[i][0]);
  return out;
}

/** Running lengths along a polyline, from 0. */
function runLengths(q: Pt[]): number[] {
  const sl = new Array<number>(q.length);
  sl[0] = 0;
  let acc = 0;
  for (let i = 1; i < q.length; i++) {
    acc += Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]);
    sl[i] = acc;
  }
  return sl;
}

/** A polyline's length. */
function polyLength(q: Pt[]): number {
  let acc = 0;
  for (let i = 1; i < q.length; i++) acc += Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]);
  return acc;
}

const allclose = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) <= 1e-8 + 1e-5 * Math.abs(b[0]) && Math.abs(a[1] - b[1]) <= 1e-8 + 1e-5 * Math.abs(b[1]);
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k];
const neg = (a: Pt): Pt => [-a[0], -a[1]];
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const last = <T>(a: T[]): T => a[a.length - 1];
const reversed = <T>(a: T[]): T[] => a.slice().reverse();

// ---- the style ---------------------------------------------------------------------------

/** A serif as measure() reads it off the l, in stems. */
export interface SerifSpec {
  serif?: boolean;
  reach_left: number;
  reach_right: number;
  depth: number;
  tip: number;
  flat?: number;
  slope_deg?: number;
}

/** (out degrees, cut degrees or null, thickness share, ball or 0, key) per Latin terminal. */
export type Terminal = [number, number | null, number, number, string];

export interface Style {
  name: string;
  widths: [number, number][]; // (line angle mod 180 in degrees, width), 0 and 180 included
  stem: number; // vertical stroke width: the unit for serifs and beaks
  head: SerifSpec | null; // l's head serif, in stems
  foot: SerifSpec | null; // l's foot serif, in stems
  beak: number; // E's arm beak, in stems; 0 for none
  corner: number; // radius at sharp corners, em units
  square: number; // tangent warp for curves; 0 keeps the source's curve tension
  dot_round: boolean;
  sx: number;
  sy: number;
  curve: [number, number, number]; // o: width at the top, at the side, stress
  hook_tip: number; // a falling hook's tip (竖钩, 横折钩, 弯钩), share of its stroke: j's tail
  hook_cut: number | null; // its cut, degrees from horizontal; null: square to the arm
  rise_tip: number; // a rising hook's tip (斜钩, 卧钩, 竖弯钩): t's tail
  rise_cut: number | null;
  dot_width: number; // a dot inside a letter (点), heavy end, em units: the i's dot
  dot_round_punct: boolean; // a punctuation dot (、): the period
  dot_width_punct: number;
  dot_taper: number; // a dot's light end, in dot widths: the Latin's stroke contrast
  terminals: Terminal[];
  script_square: [string, number][]; // share of the curve warp
}

/** The measures styleFrom reads from measure() of a Latin font. */
export interface SerifMeasure {
  serif?: boolean;
  reach_left?: number;
  reach_right?: number;
  depth?: number;
  tip?: number;
  flat?: number;
  slope_deg?: number;
}

export interface TerminalMeasure {
  out: number;
  cut?: number | null;
  thick: number;
  ball?: number | null;
}

export interface LatinMeasure {
  font: string;
  stem: number;
  bar: number;
  cap: number;
  xheight: number;
  o_sidebearings: number;
  o_top: number;
  o_side: number;
  stress_deg: number;
  superellipse_upper: number;
  superellipse_lower: number;
  diag_down_left: number;
  diag_down_left_angle: number;
  diag_down_right: number;
  diag_down_right_angle: number;
  contrast_straight: number;
  corner_radius: number;
  head: SerifMeasure;
  foot: SerifMeasure;
  beak?: number | null;
  j_tail_thick: number;
  j_tail_angle?: number | null;
  t_tail_thick: number;
  t_tail_angle?: number | null;
  dot: string;
  dot_size: number;
  i_dot?: string | null;
  i_dot_size?: number | null;
  terminals: Record<string, TerminalMeasure>;
}

/** cjk_widths() of the source: its stroke widths by direction, hook tip and dot. */
export interface CJKWidths {
  v: number;
  h: number;
  hook_tip: number;
  dot_width: number;
  dl: number;
  dr: number;
}

/** Straight strokes: the measured stem, bar and diagonals, by line angle. */
export function styleWidth(s: Style, angle: number): number {
  const a = pymod(angle, 180.0);
  return interp(a, s.widths.map((w) => w[0]), s.widths.map((w) => w[1]));
}

/** Curved strokes: the o's smooth change from its top to its side, about its stress. */
export function curveWidth(s: Style, angle: number): number {
  const [top, side, stress] = s.curve;
  return top + (side - top) * Math.sin(radians(angle - stress)) ** 2;
}

/** Re-integrate a curve with its tangent angles pushed toward the axes (a > 0, squarer)
 * or away from them (a < 0, rounder). The tangent angles are smoothed first, which also
 * irons out the skeleton's pixel noise; the drift is spread along the curve so its ends
 * (or, closed, its centre and size) stay where they were. */
function warp(pts: Pt[], a: number, closed = false, smooth = 9): Pt[] {
  if (pts.length < 3) return pts;
  const m = pts.length - 1;
  const ds = new Array<number>(m);
  for (let i = 0; i < m; i++) ds[i] = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  let th = unwrap(headings(pts));
  if (smooth && th.length > 2 * smooth) {
    const K = 2 * smooth + 1, k = 1 / K;
    let pad: number[];
    if (closed) {
      const off = th[th.length - 1] - th[0] + (th[1] - th[0]);
      pad = [...th.slice(-smooth).map((v) => v - off), ...th, ...th.slice(0, smooth).map((v) => v + off)];
    } else {
      pad = [...new Array<number>(smooth).fill(th[0]), ...th, ...new Array<number>(smooth).fill(th[th.length - 1])];
    }
    const out = new Array<number>(pad.length - K + 1);
    for (let n = 0; n < out.length; n++) {
      let acc = 0;
      for (let j = 0; j < K; j++) acc += pad[n + j] * k;
      out[n] = acc;
    }
    th = out;
  }
  const g = th.map((v) => v - (a * Math.sin(4 * v)) / 4);
  let nw: Pt[] = new Array<Pt>(m + 1);
  nw[0] = [0, 0];
  let x = 0, y = 0;
  for (let i = 0; i < m; i++) {
    x += Math.cos(g[i]) * ds[i];
    y += Math.sin(g[i]) * ds[i];
    nw[i + 1] = [x, y];
  }
  let total = 0;
  for (const d of ds) total += d;
  const share = runSums(ds).map((v) => v / Math.max(total, 1e-9));
  if (closed) {
    const drift = sub(nw[m], nw[0]);
    nw = nw.map((p, i) => [p[0] - share[i] * drift[0], p[1] - share[i] * drift[1]]);
    const c0 = mean(pts), c1 = mean(nw);
    const r0 = Math.sqrt(meanOf(pts.map((p) => (p[0] - c0[0]) ** 2 + (p[1] - c0[1]) ** 2)));
    const r1 = Math.sqrt(meanOf(nw.map((p) => (p[0] - c1[0]) ** 2 + (p[1] - c1[1]) ** 2)));
    const k = r0 / r1;
    return nw.map((p) => [c0[0] + (p[0] - c1[0]) * k, c0[1] + (p[1] - c1[1]) * k]);
  }
  const p0 = pts[0];
  nw = nw.map((p) => [p[0] + p0[0], p[1] + p0[1]]);
  const D = add(sub(sub(pts[m], p0), sub(nw[m], nw[0])), sub(nw[0], p0));
  return nw.map((p, i) => [p[0] + share[i] * D[0], p[1] + share[i] * D[1]]);
}

function runSums(v: number[]): number[] {
  const out = new Array<number>(v.length + 1);
  out[0] = 0;
  let acc = 0;
  for (let i = 0; i < v.length; i++) {
    acc += v[i];
    out[i + 1] = acc;
  }
  return out;
}

function mean(p: Pt[]): Pt {
  let x = 0, y = 0;
  for (const q of p) {
    x += q[0];
    y += q[1];
  }
  return [x / p.length, y / p.length];
}

function meanOf(v: number[]): number {
  let acc = 0;
  for (const x of v) acc += x;
  return acc / v.length;
}

function nOfWarp(a: number): number {
  const t = linspace(0, Math.PI / 2, 400);
  const q: Pt[] = t.map((v) => [Math.cos(v), Math.sin(v)]);
  const w = warp(q, a, false, 0);
  // where the curve crosses y = x
  const s = w.map((p) => p[1] - p[0]);
  let i = 0;
  while (i + 1 < s.length && Math.sign(s[i + 1]) - Math.sign(s[i]) === 0) i++;
  const f = s[i] / (s[i] - s[i + 1]);
  const p = w[i][0] + f * (w[i + 1][0] - w[i][0]);
  return -Math.log(2) / Math.log(p);
}

export const CAP_WEIGHT = 0.75; // the face's share taken from cap height; the rest from x-height

const WARP_A = linspace(-0.8, 0.95, 36);
let WARP_N: number[] | null = null;

export function warpFor(n: number): number {
  WARP_N ??= WARP_A.map(nOfWarp);
  return interp(n, WARP_N, WARP_A);
}

/** m: the target Latin's measures; src: the CJK source's Latin; cjk: the source's CJK widths. */
export function styleFrom(m: LatinMeasure, src: LatinMeasure, cjk: CJKWidths): Style {
  const wv = (cjk.v * m.stem) / src.stem;
  const wh = (cjk.h * m.bar) / src.bar;
  const wdl = (cjk.dl * m.diag_down_left) / src.diag_down_left;
  const wdr = (cjk.dr * m.diag_down_right) / src.diag_down_right;
  const widths: [number, number][] = [[0.0, wh], [m.diag_down_left_angle, wdl], [90.0, wv], [m.diag_down_right_angle, wdr], [180.0, wh]];
  const n_t = (m.superellipse_upper + m.superellipse_lower) / 2;
  const n_s = (src.superellipse_upper + src.superellipse_lower) / 2;
  // the face: Noto pairs its CJK with its Latin; keep that pairing through the cap height
  // and x-height, three parts caps to one part x-height so a short x-height (Garamond's)
  // does not shrink the CJK, and narrow or widen it by the Latin's side bearings (o's)
  const sy = (CAP_WEIGHT * m.cap) / src.cap + ((1 - CAP_WEIGHT) * m.xheight) / src.xheight;
  const sx = (sy * (1 - m.o_sidebearings)) / (1 - src.o_sidebearings);
  const terms: Terminal[] = [];
  for (const [key, t] of Object.entries(m.terminals)) {
    const ref = src.terminals[key];
    const ball = (t.ball || 0.0) * wv; // a Latin ball, in stems, drawn at the CJK vertical's width
    terms.push([t.out, t.cut ?? null, Math.min(1.0, Math.max(0.4, t.thick / ref.thick)), ball, key]);
  }
  const iDotSize = m.i_dot_size ?? m.dot_size;
  const srcDotSize = src.i_dot_size ?? src.dot_size;
  return {
    name: m.font,
    widths,
    stem: wv,
    head: m.head.serif ? (m.head as SerifSpec) : null,
    foot: m.foot.serif ? (m.foot as SerifSpec) : null,
    beak: m.foot.serif ? Math.max(0.0, m.beak ?? 0.0) : 0.0,
    corner: m.corner_radius * m.stem,
    square: warpFor(n_t) - warpFor(n_s),
    dot_round: (m.i_dot ?? m.dot) === "round",
    sx,
    sy,
    curve: [(cjk.h * m.o_top) / src.o_top, (cjk.v * m.o_side) / src.o_side, m.stress_deg],
    hook_tip: (cjk.hook_tip * m.j_tail_thick) / src.j_tail_thick,
    hook_cut: m.j_tail_angle ?? null,
    rise_tip: (cjk.hook_tip * m.t_tail_thick) / src.t_tail_thick,
    rise_cut: m.t_tail_angle ?? null,
    dot_width: (cjk.dot_width * (iDotSize * m.stem)) / (srcDotSize * src.stem),
    dot_round_punct: m.dot === "round",
    dot_width_punct: (cjk.dot_width * (m.dot_size * m.stem)) / (src.dot_size * src.stem),
    dot_taper: Math.min(0.9, Math.max(0.45, m.contrast_straight)),
    terminals: terms,
    script_square: [["han", 1.0], ["hangul", 1.0], ["kana", 0.35], ["other", 0.0], ["latin", 1.0]],
  };
}

// ---- paths -------------------------------------------------------------------------------

/** A path under construction, as CanvasKit commands, built in one call. */
class Shape {
  cmds: number[] = [];
  circles: number[] = [];

  /** A closed polygon, wound positively. */
  poly(pts: Pt[]) {
    let a = 0, b = 0;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[(i + 1) % pts.length];
      a += pts[i][0] * q[1];
      b += pts[i][1] * q[0];
    }
    const ps = a - b < 0 ? reversed(pts) : pts;
    const ck = CK();
    this.cmds.push(ck.MOVE_VERB, ps[0][0], ps[0][1]);
    for (let i = 1; i < ps.length; i++) this.cmds.push(ck.LINE_VERB, ps[i][0], ps[i][1]);
    this.cmds.push(ck.CLOSE_VERB);
  }

  circle(x: number, y: number, r: number) {
    this.circles.push(x, y, r);
  }

  path(): Path {
    const ck = CK();
    const p = this.cmds.length ? ck.Path.MakeFromCmds(this.cmds) : new ck.Path();
    if (!p) throw new Error("CanvasKit could not build a path");
    for (let i = 0; i < this.circles.length; i += 3) p.addCircle(this.circles[i], this.circles[i + 1], this.circles[i + 2]);
    return p;
  }
}

function polyPath(pts: Pt[]): Path {
  const sh = new Shape();
  sh.poly(pts);
  return sh.path();
}

/** skia's boolean op. It can fail on near-degenerate input, so it is tried again with b
 * moved by a hundredth of a unit, then with a simplified and b moved by a tenth, then with
 * a rebuilt on an eighth-unit grid, which drops the slivers skia cannot order; a is kept as
 * it was if all fail. Returns a new path and leaves a and b alone. */
function op(a: Path, b: Path, kind: PathOp): Path {
  const ck = CK();
  const attempt = (aa: Path, dx: number, dy: number): Path | null => {
    let bb = b;
    if (dx) {
      bb = b.copy();
      bb.offset(dx, dy);
    }
    const out = ck.Path.MakeFromOp(aa, bb, kind);
    if (bb !== b) bb.delete();
    return out;
  };
  for (const [dx, dy] of [[0.0, 0.0], [0.013, 0.007], [-0.011, 0.017]]) {
    const out = attempt(a, dx, dy);
    if (out) return out;
  }
  const simple = a.copy();
  if (simple.simplify()) {
    for (const [dx, dy] of [[0.0, 0.0], [0.13, 0.07], [-0.11, 0.17]]) {
      const out = attempt(simple, dx, dy);
      if (out) {
        simple.delete();
        return out;
      }
    }
  }
  simple.delete();
  const grid = gridPath(a);
  const out = attempt(grid, 0, 0);
  grid.delete();
  return out ?? a.copy();
}

/** A path's contours as polygons on an eighth-unit grid, curves sampled at eight steps as
 * render.py's _source_polys does, with the path's fill type. */
function gridPath(a: Path): Path {
  const ck = CK();
  const cmds = a.toCmds();
  const polys: Pt[][] = [];
  let cur: Pt[] = [];
  const flush = () => {
    if (cur.length > 2) polys.push(cur);
    cur = [];
  };
  let i = 0;
  while (i < cmds.length) {
    const v = cmds[i];
    const lastPt = (): Pt => cur.length ? cur[cur.length - 1] : [0, 0];
    if (v === ck.MOVE_VERB) {
      flush();
      cur = [[cmds[i + 1], cmds[i + 2]]];
      i += 3;
    } else if (v === ck.LINE_VERB) {
      cur.push([cmds[i + 1], cmds[i + 2]]);
      i += 3;
    } else if (v === ck.QUAD_VERB || v === ck.CONIC_VERB) {
      const P0 = lastPt(), P1: Pt = [cmds[i + 1], cmds[i + 2]], P2: Pt = [cmds[i + 3], cmds[i + 4]];
      const w = v === ck.CONIC_VERB ? cmds[i + 5] : 1.0;
      for (let s = 1; s <= 8; s++) {
        const tt = s / 8, A = (1 - tt) ** 2, B = 2 * w * (1 - tt) * tt, C = tt * tt;
        cur.push([(A * P0[0] + B * P1[0] + C * P2[0]) / (A + B + C), (A * P0[1] + B * P1[1] + C * P2[1]) / (A + B + C)]);
      }
      i += v === ck.CONIC_VERB ? 6 : 5;
    } else if (v === ck.CUBIC_VERB) {
      const P0 = lastPt(), P1: Pt = [cmds[i + 1], cmds[i + 2]], P2: Pt = [cmds[i + 3], cmds[i + 4]], P3: Pt = [cmds[i + 5], cmds[i + 6]];
      for (let s = 1; s <= 8; s++) {
        const tt = s / 8, u = 1 - tt;
        cur.push([
          u ** 3 * P0[0] + 3 * u * u * tt * P1[0] + 3 * u * tt * tt * P2[0] + tt ** 3 * P3[0],
          u ** 3 * P0[1] + 3 * u * u * tt * P1[1] + 3 * u * tt * tt * P2[1] + tt ** 3 * P3[1],
        ]);
      }
      i += 7;
    } else {
      flush();
      i += 1;
    }
  }
  flush();
  const out: number[] = [];
  for (const q of polys) {
    const g = q.map(([x, y]): Pt => [Math.round(x * 8) / 8, Math.round(y * 8) / 8]);
    const kept = g.filter((p, j) => j === 0 || p[0] !== g[j - 1][0] || p[1] !== g[j - 1][1]);
    if (kept.length < 3) continue;
    out.push(ck.MOVE_VERB, kept[0][0], kept[0][1]);
    for (let j = 1; j < kept.length; j++) out.push(ck.LINE_VERB, kept[j][0], kept[j][1]);
    out.push(ck.CLOSE_VERB);
  }
  const path = out.length ? ck.Path.MakeFromCmds(out) ?? new ck.Path() : new ck.Path();
  path.setFillType(a.getFillType());
  return path;
}

/** op(a, b) that frees a. */
function opInto(a: Path, b: Path, kind: PathOp): Path {
  const out = op(a, b, kind);
  a.delete();
  return out;
}

/** skia.Simplify as a new path (even-odd); a copy of p if it fails. */
function simplified(p: Path): Path {
  const q = p.copy();
  if (q.simplify()) return q;
  q.delete();
  return p.copy();
}

/** SkCornerPathEffect: each corner between two lines becomes a quad from `radius` before
 * the corner to `radius` after it (from the middle of a line shorter than twice the radius);
 * curves are copied. It walks the path as SkPath::Iter does without forcing contours closed:
 * a closed contour gets a line back to its start when its last point is elsewhere. */
export function cornerRound(src: Path, radius: number): Path {
  const ck = CK();
  const out = new ck.Path();
  out.setFillType(src.getFillType());
  if (!(radius > 0)) return out;
  const f32 = Math.fround, r32 = f32(radius);
  const cmds = src.toCmds();
  const M = ck.MOVE_VERB, Li = ck.LINE_VERB, Q = ck.QUAD_VERB, Co = ck.CONIC_VERB, Cu = ck.CUBIC_VERB, Cl = ck.CLOSE_VERB;
  // the raw verbs and points
  type V = { verb: number; p: number[]; w: number };
  const verbs: V[] = [];
  for (let i = 0; i < cmds.length; ) {
    const v = cmds[i++];
    const n = v === M || v === Li ? 2 : v === Q ? 4 : v === Co ? 4 : v === Cu ? 6 : 0;
    const p = Array.from(cmds.subarray(i, i + n));
    i += n;
    let w = 1;
    if (v === Co) w = cmds[i++];
    verbs.push({ verb: v, p, w });
  }
  const dst: number[] = [];
  // SkPath::Iter, forceClose false
  let vi = 0;
  let moveX = 0, moveY = 0, lastX = 0, lastY = 0;
  const isClosedContour = () => {
    let j = vi;
    if (j >= verbs.length) return false;
    if (verbs[j].verb === M) j++;
    for (; j < verbs.length; j++) {
      if (verbs[j].verb === M) break;
      if (verbs[j].verb === Cl) return true;
    }
    return false;
  };
  const DONE = -1;
  // returns the verb and fills pts (as SkPath::Iter::next)
  const pts: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  let conicW = 1;
  const next = (): number => {
    if (vi >= verbs.length) return DONE;
    const { verb, p, w } = verbs[vi++];
    switch (verb) {
      case M:
        if (vi >= verbs.length) return DONE; // a trailing moveTo
        moveX = lastX = p[0];
        moveY = lastY = p[1];
        pts[0] = p[0];
        pts[1] = p[1];
        return M;
      case Li:
        pts[0] = lastX; pts[1] = lastY; pts[2] = p[0]; pts[3] = p[1];
        lastX = p[0]; lastY = p[1];
        return Li;
      case Q:
      case Co:
        pts[0] = lastX; pts[1] = lastY; pts[2] = p[0]; pts[3] = p[1]; pts[4] = p[2]; pts[5] = p[3];
        lastX = p[2]; lastY = p[3];
        conicW = w;
        return verb;
      case Cu:
        pts[0] = lastX; pts[1] = lastY;
        for (let k = 0; k < 6; k++) pts[2 + k] = p[k];
        lastX = p[4]; lastY = p[5];
        return Cu;
      case Cl:
        if (lastX !== moveX || lastY !== moveY) {
          pts[0] = lastX; pts[1] = lastY; pts[2] = moveX; pts[3] = moveY;
          lastX = moveX; lastY = moveY;
          vi--; // the close comes next
          return Li;
        }
        pts[0] = moveX; pts[1] = moveY;
        lastX = moveX; lastY = moveY;
        return Cl;
    }
    return DONE;
  };
  let prevVerb = DONE;
  let prevIsValid = true;
  let mvX = 0, mvY = 0, cornerX = 0, cornerY = 0;
  let firstX = 0, firstY = 0, stepX = 0, stepY = 0;
  for (;;) {
    const verb = next();
    if (verb === M) {
      // close out the previous (open) contour
      if (prevVerb === Li) dst.push(Li, cornerX, cornerY);
      if (isClosedContour()) {
        mvX = pts[0];
        mvY = pts[1];
        prevIsValid = false;
      } else {
        dst.push(M, pts[0], pts[1]);
        prevIsValid = true;
      }
    } else if (verb === Li) {
      // ComputeStep, in skia's float arithmetic
      stepX = f32(pts[2] - pts[0]);
      stepY = f32(pts[3] - pts[1]);
      const d = f32(Math.sqrt(f32(f32(stepX * stepX) + f32(stepY * stepY))));
      let drawSegment: boolean;
      if (d <= r32 * 2) {
        stepX = f32(stepX * 0.5);
        stepY = f32(stepY * 0.5);
        drawSegment = false;
      } else {
        const k = f32(r32 / d);
        stepX = f32(stepX * k);
        stepY = f32(stepY * k);
        drawSegment = true;
      }
      if (!prevIsValid) {
        dst.push(M, f32(mvX + stepX), f32(mvY + stepY));
        prevIsValid = true;
      } else {
        dst.push(Q, pts[0], pts[1], f32(pts[0] + stepX), f32(pts[1] + stepY));
      }
      if (drawSegment) dst.push(Li, f32(pts[2] - stepX), f32(pts[3] - stepY));
      cornerX = pts[2];
      cornerY = pts[3];
      prevIsValid = true;
    } else if (verb === Q || verb === Co || verb === Cu) {
      if (!prevIsValid) {
        dst.push(M, pts[0], pts[1]);
        prevIsValid = true;
      }
      if (verb === Q) {
        dst.push(Q, pts[2], pts[3], pts[4], pts[5]);
        cornerX = pts[4]; cornerY = pts[5];
      } else if (verb === Co) {
        dst.push(Co, pts[2], pts[3], pts[4], pts[5], conicW);
        cornerX = pts[4]; cornerY = pts[5];
      } else {
        dst.push(Cu, pts[2], pts[3], pts[4], pts[5], pts[6], pts[7]);
        cornerX = pts[6]; cornerY = pts[7];
      }
      firstX = 0;
      firstY = 0;
    } else if (verb === Cl) {
      if (firstX || firstY) dst.push(Q, cornerX, cornerY, f32(cornerX + firstX), f32(cornerY + firstY));
      dst.push(Cl);
      prevIsValid = false;
    } else {
      if (prevIsValid) dst.push(Li, cornerX, cornerY);
      break;
    }
    if (prevVerb === M) {
      firstX = stepX;
      firstY = stepY;
    }
    prevVerb = verb;
  }
  out.delete();
  const res = dst.length ? ck.Path.MakeFromCmds(dst) : new ck.Path();
  if (!res) throw new Error("CanvasKit could not build the rounded path");
  res.setFillType(src.getFillType());
  return res;
}

// ---- geometry ----------------------------------------------------------------------------

/** Signed turn in degrees from direction a to direction b. */
function turn(a: Pt, b: Pt): number {
  return degrees(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
}

function unit(v: Pt): Pt {
  const n = Math.hypot(v[0], v[1]);
  return n > 1e-9 ? [v[0] / n, v[1] / n] : [1.0, 0.0];
}

/** A skeleton cuts every corner with a short slanted segment: put the corner back where
 * the two strokes' lines meet. */
function snap(pts0: Pt[], closed: boolean, short: number): Pt[] {
  const pts: Pt[] = pts0.map((p) => [p[0], p[1]]);
  let changed = true;
  while (changed && pts.length >= 4) {
    changed = false;
    const n = pts.length;
    const lo = closed ? 0 : 1, hi = closed ? n : n - 2;
    for (let i = lo; i < hi; i++) {
      const a = pts[(i - 1 + n) % n], b = pts[i % n], c = pts[(i + 1) % n], d = pts[(i + 2) % n];
      if (dist(b, c) > short) continue;
      const t1 = turn(sub(b, a), sub(c, b)), t2 = turn(sub(c, b), sub(d, c));
      // a V sharper than 40 degrees inside keeps its cut: the lines meet far past it
      if (t1 * t2 > 0 && Math.abs(t1) > 12 && Math.abs(t2) > 12 && 50 < Math.abs(t1 + t2) && Math.abs(t1 + t2) <= 140) {
        const u = sub(b, a), v = sub(d, c);
        const den = u[0] * v[1] - u[1] * v[0];
        if (Math.abs(den) < 1e-9) continue;
        const s = ((c[0] - a[0]) * v[1] - (c[1] - a[1]) * v[0]) / den;
        const x = add(a, mul(u, s));
        if (dist(x, b) > 3 * short) continue;
        const j = (i + 1) % n;
        pts[i % n] = x;
        pts.splice(j, 1);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

/** Split a median at its corners. Returns segments, the turn at the end of each, and
 * whether it is a closed loop with no corner. */
function split(pts: Pt[], closed: boolean, cornerDeg = 38.0, close = 30.0): [Pt[][], (number | null)[], boolean] {
  const n = pts.length;
  let turns: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      turns.push(0.0);
      continue;
    }
    const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
    turns.push(turn(sub(b, a), sub(c, b)));
  }
  let corners: number[] = [];
  for (let i = 0; i < n; i++) if (Math.abs(turns[i]) > cornerDeg) corners.push(i);
  // two corners closer than `close` are one corner: keep the sharper
  const merged: number[] = [];
  for (const i of corners) {
    if (merged.length && dist(pts[last(merged)], pts[i]) < close) {
      if (Math.abs(turns[i]) > Math.abs(turns[last(merged)])) merged[merged.length - 1] = i;
    } else merged.push(i);
  }
  corners = merged;
  if (closed) {
    if (!corners.length) return [[[...pts, pts[0]]], [null], true];
    const c0 = corners[0];
    pts = pts.map((_, j) => pts[(j + c0) % n]);
    turns = turns.map((_, j) => turns[(j + c0) % n]);
    corners = [...corners.map((c) => c - c0), n];
    pts = [...pts, pts[0]];
  } else {
    corners = [0, ...corners, n - 1];
  }
  const segs: Pt[][] = [], ends: (number | null)[] = [];
  for (let k = 0; k + 1 < corners.length; k++) {
    const a = corners[k], b = corners[k + 1];
    segs.push(pts.slice(a, b + 1));
    ends.push(closed || b < n - 1 ? turns[b % n] : null);
  }
  return [segs, ends, false];
}

/** Centripetal Catmull-Rom through the vertices, resampled about every `step` units.
 * Closed: v ends where it starts, and the curve runs through that point without a kink. */
function catmull(v: Pt[], step = STEP, closed = false): Pt[] {
  if (v.length === 2) {
    const L = dist(v[0], v[1]);
    const k = Math.max(2, Math.trunc(L / step) + 1);
    return linspacePts(v[0], v[1], k);
  }
  const P: Pt[] = closed
    ? [v[v.length - 2], ...v, v[1]]
    : [sub(mul(v[0], 2), v[1]), ...v, sub(mul(last(v), 2), v[v.length - 2])];
  const out: Pt[] = [[v[0][0], v[0][1]]];
  for (let i = 1; i < P.length - 2; i++) {
    const p0 = P[i - 1], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2];
    const t0 = 0.0;
    const t1 = t0 + Math.max(dist(p0, p1), 1e-6) ** 0.5;
    const t2 = t1 + Math.max(dist(p1, p2), 1e-6) ** 0.5;
    const t3 = t2 + Math.max(dist(p2, p3), 1e-6) ** 0.5;
    const k = Math.max(2, Math.trunc(dist(p1, p2) / step) + 1);
    const ts = linspace(t1, t2, k);
    for (let j = 1; j < ts.length; j++) {
      const t = ts[j];
      const a1 = add(mul(p0, (t1 - t) / (t1 - t0)), mul(p1, (t - t0) / (t1 - t0)));
      const a2 = add(mul(p1, (t2 - t) / (t2 - t1)), mul(p2, (t - t1) / (t2 - t1)));
      const a3 = add(mul(p2, (t3 - t) / (t3 - t2)), mul(p3, (t - t2) / (t3 - t2)));
      const b1 = add(mul(a1, (t2 - t) / (t2 - t0)), mul(a2, (t - t0) / (t2 - t0)));
      const b2 = add(mul(a2, (t3 - t) / (t3 - t1)), mul(a3, (t - t1) / (t3 - t1)));
      out.push(add(mul(b1, (t2 - t) / (t2 - t1)), mul(b2, (t - t1) / (t2 - t1))));
    }
  }
  return out;
}

function totalTurn(c: Pt[]): number {
  const th = unwrap(headings(c));
  return th.length > 1 ? Math.abs(degrees(th[th.length - 1] - th[0])) : 0.0;
}

/** A stroke of varying width along a dense centre line, as positively wound quads. A
 * closed line takes the same tangent on both sides of its seam, so the ring has no nick. */
function ribbon(sh: Shape, c: Pt[], w: number[], closed = false) {
  const t = gradient(c);
  if (closed && c.length > 2 && allclose(c[0], last(c))) {
    const v = sub(c[1], c[c.length - 2]);
    t[0] = v;
    t[t.length - 1] = [v[0], v[1]];
  }
  const L: Pt[] = [], R: Pt[] = [];
  for (let i = 0; i < c.length; i++) {
    const n = Math.max(Math.hypot(t[i][0], t[i][1]), 1e-9);
    const tx = t[i][0] / n, ty = t[i][1] / n;
    const nx = -ty, ny = tx;
    L.push([c[i][0] + nx * (w[i] / 2), c[i][1] + ny * (w[i] / 2)]);
    R.push([c[i][0] - nx * (w[i] / 2), c[i][1] - ny * (w[i] / 2)]);
  }
  for (let i = 0; i < c.length - 1; i++) sh.poly([L[i], L[i + 1], R[i + 1], R[i]]);
}

/** A serif in a local frame: a across the stroke (+ right), d into the stroke from its
 * end. The outer end is `tip` thick and its edge climbs to `depth` at the stroke in a
 * curve (a bracket); a slab has tip = depth and no curve. */
function serif(w: number, W: number, reachL: number, reachR: number, depth: number, tip: number, slope = 0.0): Pt[] {
  const L = w / 2 + reachL * W, R = w / 2 + reachR * W;
  const D = Math.max(depth, tip) * W, T = tip * W;
  const br = (p: Pt, q: Pt, ctl: Pt): Pt[] =>
    linspace(0, 1, 10).map((s) => [
      (1 - s) ** 2 * p[0] + 2 * (1 - s) * s * ctl[0] + s * s * q[0],
      (1 - s) ** 2 * p[1] + 2 * (1 - s) * s * ctl[1] + s * s * q[1],
    ]);
  let pts: Pt[] = [[-L, 0.0], [R, 0.0]];
  pts.push(...(reachR > 0.02 ? br([R, T], [w / 2, D], [w / 2, T]) : ([[w / 2, 0.0], [w / 2, D]] as Pt[])));
  pts.push(...(reachL > 0.02 ? br([-w / 2, D], [-L, T], [-w / 2, T]) : ([[-w / 2, D], [-w / 2, 0.0]] as Pt[])));
  if (slope) {
    const k = Math.tan(radians(slope));
    pts = pts.map((p) => [p[0], p[1] + -p[0] * k]);
  }
  return pts;
}

function toWorld(local: Pt[], P: Pt, u: Pt, across: Pt): Pt[] {
  return local.map(([a, d]) => sub(add(P, mul(across, a)), mul(u, d)));
}

/** The region beyond a cut line through P at angleDeg, on the side u points to. */
function cutter(P: Pt, u: Pt, angleDeg: number, R: number): Pt[] {
  const t: Pt = [Math.cos(radians(angleDeg)), Math.sin(radians(angleDeg))];
  let n: Pt = [-t[1], t[0]];
  if (dot(n, u) < 0) n = neg(n);
  return [sub(P, mul(t, R)), add(P, mul(t, R)), add(add(P, mul(t, R)), mul(n, R)), add(sub(P, mul(t, R)), mul(n, R))];
}

/** Thin a closed polygon's points to within `tol` units of its outline. */
export function rdpPoly(poly: Pt[], tol: number): Pt[] {
  if (poly.length < 4) return poly;
  return rdp([...poly, poly[0]], tol).slice(0, -1);
}

// ---- one glyph ---------------------------------------------------------------------------

function endKind(u: Pt): string {
  const ang = degrees(Math.atan2(u[1], u[0]));
  if (Math.abs(u[1]) < Math.sin(radians(25))) return u[0] > 0 ? "h_right" : "h_left";
  if (Math.abs(u[0]) < Math.sin(radians(25))) return u[1] > 0 ? "v_top" : "v_bottom";
  if (u[1] > 0) return Math.abs(ang - 90) < 60 && (u[0] < 0 || ang > 50) ? "diag_top" : "rise";
  return u[0] < 0 ? "tail" : "leg";
}

/** The point a length x along a polyline whose running lengths are sl. */
function at(q: Pt[], sl: number[], x: number): Pt {
  const n = sl.length;
  if (Number.isNaN(x)) return [x, x];
  if (x > sl[n - 1]) return [q[n - 1][0], q[n - 1][1]];
  if (x < sl[0]) return [q[0][0], q[0][1]];
  const j = bisectRight(sl, x) - 1;
  if (j === n - 1 || sl[j] === x) return [q[j][0], q[j][1]];
  const dx = sl[j + 1] - sl[j], f = x - sl[j];
  return [((q[j + 1][0] - q[j][0]) / dx) * f + q[j][0], ((q[j + 1][1] - q[j][1]) / dx) * f + q[j][1]];
}

type HookMode = "wedge" | "taper";
interface Hook {
  C: Pt;
  T: Pt;
  a: Pt;
  mode: HookMode;
  kind: string;
}

/** A hook at end k: the stroke runs straight, then turns 60 degrees or more within its
 * last stretch into a short arm. The skeleton rounds the turn off, so the corner is put
 * back where the stem's line meets the arm's. Returns the stem with the arm cut off and
 * the hook (corner C, tip T, stem direction a toward C, "wedge" or "taper", its class), or
 * null. */
function findHook(pts: Pt[], k: number): [Pt[], Hook] | null {
  const q = k === 0 ? pts : reversed(pts); // q[0] is the end
  const sl = runLengths(q);
  const L = last(sl);
  if (L < 450) return null;
  const T = q[0];
  const b = unit(sub(T, at(q, sl, 40.0)));
  const far0 = Math.min(320.0, 0.45 * L), far1 = Math.min(480.0, 0.7 * L);
  const a = unit(sub(at(q, sl, far0), at(q, sl, far1))); // the stem, pointing toward the end
  const total = turn(a, b);
  // a hook turns back hard (竖钩, 横折钩, 斜钩, 卧钩): its stem runs down or sideways
  // into the turn and its arm points left or up; a 捺's foot or a kana sweep turns less
  if (Math.abs(total) < 78 || a[1] > 0.3 || !(b[0] < -0.3 || b[1] > 0.3)) return null;
  // an arm that points up (斜钩, 卧钩, 竖弯钩) leaves the right end of a stem moving right;
  // one that points left (竖钩, 横折钩, 弯钩) leaves a stem coming down, or (横钩) running
  // right. ㄴ's upright is neither.
  if (rising(b)) {
    if (a[0] <= 0.2) return null;
  } else if (!(b[0] < -0.5 && (a[1] < -0.5 || a[0] > 0.5))) return null;
  // where the bend ends: walking in from the tip, the direction is back within a fifth
  // of the turn of the stem's
  let back: number | null = null;
  for (const x of arange(40.0, far0, 8.0)) {
    const d = unit(sub(at(q, sl, x - 8), at(q, sl, x + 8)));
    if (Math.abs(turn(a, d)) < 0.2 * Math.abs(total)) {
      back = x;
      break;
    }
  }
  if (back === null) return null;
  // the corner sits on the stem's line, as deep as the median goes along it
  const p0 = at(q, sl, back + 30.0);
  const i = searchsorted(sl, back + 30.0);
  let depth = -Infinity;
  for (const x of q.slice(0, i + 1)) depth = Math.max(depth, dot(sub(x, p0), a));
  const C = add(p0, mul(a, depth));
  const arm = dist(C, T);
  if (arm > 300 || arm > 0.9 * (L - back)) return null;
  const bow = Math.abs(
    turn(unit(sub(at(q, sl, back + 30), at(q, sl, back + 130))), unit(sub(at(q, sl, back + 230), at(q, sl, back + 330)))),
  );
  const kind = hookClass(a, unit(sub(T, C)), bow, q.slice(i));
  if (Math.abs(total) >= 140) {
    // a U-turn (斜钩) may leave a bowed stem; it tapers along its curve
    return bow <= 50 ? [pts, { C, T, a, mode: "taper", kind }] : null;
  }
  // a turn under 140 degrees is a hook only when it is abrupt, off a straight stem: the
  // stem resumes within a fifth of the arm's length past the arm (1.04 to 1.13 on the
  // test set's hooks), where a kana's sweep turns over a long stretch (1.31 to 1.71)
  if (bow > 22 || back > 1.2 * arm) return null;
  // where the source turns on a curve (か's bowl) rather than at a corner its skeleton
  // rounds, the stem's line runs on past the source's outer edge: the corner is held half
  // a source stroke from the median, so the hook's outer corner reaches no farther past
  // the source than half the port's own stroke
  const ft = foot(C, q);
  const off = dist(C, ft);
  const Ch = off > HOOK_CORNER * SOURCE_STEM ? add(ft, mul(sub(C, ft), (HOOK_CORNER * SOURCE_STEM) / off)) : C;
  return [stemCut(q, Ch, i, k), { C: Ch, T, a, mode: "wedge", kind }];
}

/** The point of a polyline nearest to P. */
function foot(P: Pt, line: Pt[]): Pt {
  let best = Infinity, ft: Pt = line[0];
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], ab = sub(line[i + 1], a);
    const t = Math.min(1, Math.max(0, dot(sub(P, a), ab) / Math.max(dot(ab, ab), 1e-9)));
    const q = add(a, mul(ab, t));
    if (dist(P, q) < best) {
      best = dist(P, q);
      ft = q;
    }
  }
  return ft;
}

/** The arm points up rather than back to the left. */
function rising(b: Pt): boolean {
  return b[0] >= -0.5 && b[1] > 0.5;
}

/** Name the hook by its stem and arm: the arm rises (斜钩, 卧钩, 竖弯钩) or falls back
 * left (竖钩, 弯钩, 横折钩). */
function hookClass(a: Pt, b: Pt, bow: number, rest: Pt[]): string {
  const ang = degrees(Math.atan2(a[1], a[0]));
  if (rising(b)) {
    if (-75 <= ang && ang <= -20) return "斜钩";
    return bow > 10 ? "卧钩" : "竖弯钩";
  }
  const th = rest.length - 1 > 1 ? unwrap(headings(rest)) : [0];
  if (th.length > 1) {
    let mx = -Infinity;
    for (let j = 0; j + 1 < th.length; j++) mx = Math.max(mx, Math.abs(degrees(th[j + 1] - th[j])));
    if (mx > 60) return "横折钩";
  }
  return bow > 8 ? "弯钩" : "竖钩";
}

/** The median with its hook replaced by the corner, back in its own order. */
function stemCut(q: Pt[], C: Pt, i: number, k: number): Pt[] {
  const stem = [C, ...q.slice(i)];
  return k === 1 ? stem.reverse() : stem;
}

export const RISING = ["斜钩", "卧钩", "竖弯钩"];
export const HOOK_THROAT = 0.5; // how far a hook's throat bows toward the stem's inner corner, from the chord
export const HOOK_ROOT = 0.9; // strokes: the highest a hook's throat leaves the stem, above its corner
export const HOOK_CORNER = 0.5; // source strokes: the farthest a hook's corner sits from the median

/** A hook as a wedge: from the stem's outer corner, rounded about C, its underside runs
 * to the tip; its top leaves the stem's inner edge up to HOOK_ROOT strokes above C and bows
 * into the tip. The tip is cut like the Latin j's tail and as thick as it, scaled. */
function hookWedge(C: Pt, T: Pt, a: Pt, w: number, s: Style, kind = "竖钩"): Pt[] {
  const b = unit(sub(T, C));
  const n = unit(sub(b, mul(a, dot(b, a)))); // across the stem, toward the hook
  const L = dist(C, T);
  const h = Math.min(0.9 * w + 0.2 * L, HOOK_ROOT * w); // a long arm (月's) does not heap its root higher
  const inner = sub(add(C, mul(n, w / 2)), mul(a, h));
  const edge = sub(C, mul(n, w / 2));
  const [tipShare, tipCut] = RISING.includes(kind) ? [s.rise_tip, s.rise_cut] : [s.hook_tip, s.hook_cut];
  const tip = Math.max(1.0, tipShare * w);
  let cut: Pt = [-b[1], b[0]];
  if (tipCut !== null) {
    const c: Pt = [Math.cos(radians(tipCut)), Math.sin(radians(tipCut))];
    const cr = Math.abs(c[0] * b[1] - c[1] * b[0]);
    if (cr > Math.sin(radians(35))) cut = [c[0] / cr, c[1] / cr];
  }
  const t1: Pt = [T[0] + (cut[0] * tip) / 2, T[1] + (cut[1] * tip) / 2];
  const t2: Pt = [T[0] - (cut[0] * tip) / 2, T[1] - (cut[1] * tip) / 2];
  const [top, bot] = dot(sub(t1, T), neg(a)) > dot(sub(t2, T), neg(a)) ? [t1, t2] : [t2, t1];
  const mid: Pt = [(inner[0] + top[0]) / 2, (inner[1] + top[1]) / 2];
  const ctl = add(mid, mul(sub(add(C, mul(n, w / 2)), mid), HOOK_THROAT));
  const throat = linspace(0, 1, 12).map(
    (u): Pt => [
      (1 - u) ** 2 * inner[0] + 2 * (1 - u) * u * ctl[0] + u * u * top[0],
      (1 - u) ** 2 * inner[1] + 2 * (1 - u) * u * ctl[1] + u * u * top[1],
    ],
  );
  // the outer corner turns on a quarter circle about C, as the source's does, so the
  // hook's root is as heavy as the source's and no heavier (月's 横折钩)
  const arc = linspace(Math.PI / 2, 0, 7).map((f): Pt => add(C, mul(add(mul(n, -Math.cos(f)), mul(a, Math.sin(f))), w / 2)));
  return [...throat, bot, ...arc, sub(edge, mul(a, w))]; // up the stem past the rounded corner
}

/** A dot (点): a short straight stroke, touching at most one other. It falls to the right
 * like 永's first stroke, or is too short to be anything else, or is 心's left dot: a steep
 * hanzi stroke standing alone that falls left, too short for a 撇 and as wide as a stem in
 * Noto's heavy master. Straight means the chord is at least 0.9 of the length, since
 * thinning can curl a dot's ends. */
function isDot(st: Stroke, pts: Pt[], script = "han"): boolean {
  const ends = st.ends;
  const L = polyLength(pts);
  const joined = ends.filter((e) => e === "joined").length;
  if (ends.includes("junction") || joined > 1 || L > 460 || (joined && L > 250)) return false;
  if (L < 60) return true; // a lone dot (．・：)
  if (dist(last(pts), pts[0]) < 0.9 * L) return false;
  const [top, low] = pts[0][1] > last(pts)[1] ? [pts[0], last(pts)] : [last(pts), pts[0]];
  const v = sub(low, top);
  const slant = degrees(Math.atan2(-v[1], Math.abs(v[0]))); // below horizontal, 0 to 90
  if (!(10 <= slant && slant <= 80)) return false;
  if (v[0] > 0 || L < 240) return true;
  // falls left: 心's left dot, which Noto's heavy master keeps a stem wide (a 撇 thins to half)
  return script === "han" && slant >= 60 && ends.length === 2 && ends[0] === "free" && ends[1] === "free" && L < 420 && st.heavy >= 0.6;
}

export const DOT_LEN = 2.4; // the longest a dot is drawn, in dot widths (the Latin i dot's, scaled)

/** A dot is straight, along the line that best fits its median (the principal axis of
 * points spaced evenly along it), from where its first end falls on that line to where its
 * last does: a line from end to end would follow the median's end curls (心's left dot ends
 * in a flick to the left) off the dot's middle. */
function axis(pts: Pt[], n = 12): Pt[] {
  const sl = runLengths(pts);
  const L = last(sl);
  if (pts.length < 3 || L < 1e-6) return linspacePts(pts[0], last(pts), n);
  const q = linspace(0, L, 40).map((x) => at(pts, sl, x));
  const m: Pt = [q.reduce((a, p) => a + p[0], 0) / q.length, q.reduce((a, p) => a + p[1], 0) / q.length];
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of q) {
    const dx = p[0] - m[0], dy = p[1] - m[1];
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const d: Pt = [Math.cos(th), Math.sin(th)];
  return linspacePts(add(m, mul(d, dot(sub(pts[0], m), d))), add(m, mul(d, dot(sub(last(pts), m), d))), n);
}

/** A dot as a teardrop, drawn straight from end to end: light where the brush lands, as
 * the Latin's contrast is (Garamond's taper, Katagami Sans's near even weight), and its
 * lower end as heavy as the Latin dot and shaped like it, round or square. */
function drawDot(pts: Pt[], s: Style, punct = false): Path {
  if (pts[0][1] < last(pts)[1]) pts = reversed(pts); // top first: the heavy end is the lower one
  let c = axis(pts);
  const [D, rnd] = punct ? [s.dot_width_punct, s.dot_round_punct] : [s.dot_width, s.dot_round];
  let sl = runLengths(c);
  let L = last(sl);
  if (L > DOT_LEN * D) {
    // a long 点 (永's first stroke in SC) keeps a dot's length, centred
    const keep = c.filter((_, i) => Math.abs(sl[i] - L / 2) <= (DOT_LEN * D) / 2);
    c = [at(c, sl, L / 2 - (DOT_LEN * D) / 2), ...keep, at(c, sl, L / 2 + (DOT_LEN * D) / 2)];
    sl = runLengths(c);
    L = last(sl);
  }
  if (rnd) {
    // the round end's centre sits half a dot inside the end
    const lim = Math.max(L - D / 2, L * 0.4);
    const idx = sl.map((v, i) => (v <= lim ? i : -1)).filter((i) => i >= 0);
    if (idx.length < 2) {
      // a dot shorter than itself (．) is its round end alone
      const sh = new Shape();
      sh.circle((c[0][0] + last(c)[0]) / 2, (c[0][1] + last(c)[1]) / 2, D / 2);
      return sh.path();
    }
    c = idx.map((i) => c[i]);
    sl = idx.map((i) => sl[i]);
    // and so does the light end's, so the dot ends where the source's does and does not
    // reach into the stroke above it (幺's dot in 糸)
    const r0 = Math.min((s.dot_taper * D) / 2, 0.5 * last(sl));
    c = [at(c, sl, r0), ...c.filter((_, i) => sl[i] > r0)];
    sl = runLengths(c);
  }
  const top = Math.max(last(sl), 1e-9);
  const w = sl.map((v) => interp(v / top, [0, 0.7, 1], [s.dot_taper * D, D, D]));
  const sh = new Shape();
  ribbon(sh, c, w);
  if (rnd) {
    sh.circle(last(c)[0], last(c)[1], D / 2);
    sh.circle(c[0][0], c[0][1], (s.dot_taper * D) / 2);
  }
  const p = sh.path();
  const out = simplified(p);
  p.delete();
  return out;
}

export const MITER = 0.75; // widths: an acute corner's miter is cut square to its point this far from the corner

/** The piece that fills a sharp corner: from the corner to the end of each segment's
 * outer edge and out to where those edges meet, or straight across past a miter of
 * three widths. An acute corner (幺's foot, where two strokes meet at 25 degrees) would
 * run out to a spike two widths long, which the source never draws: its point is cut
 * square to the corner's bisector MITER widths from the corner, and half a width for a V
 * sharper than 40 degrees inside, as Noto blunts it. */
function miter(Ca: Pt, ua: Pt, wa: number, Cb: Pt, ub: Pt, wb: number): Pt[] {
  const left = ua[0] * ub[1] - ua[1] * ub[0] < 0; // a right turn puts the outer side on the left
  const na = mul([-ua[1], ua[0]], left ? 1 : -1);
  const nb = mul([-ub[1], ub[0]], left ? 1 : -1);
  const A = add(Ca, mul(na, wa / 2)), B = add(Cb, mul(nb, wb / 2));
  const den = ua[0] * ub[1] - ua[1] * ub[0];
  const C: Pt = [(Ca[0] + Cb[0]) / 2, (Ca[1] + Cb[1]) / 2];
  if (Math.abs(den) > 1e-6) {
    const BA = sub(B, A);
    const s_ = (BA[0] * ub[1] - BA[1] * ub[0]) / den;
    const M = add(A, mul(ua, s_));
    // a V sharper than 40 degrees inside (会's 厶) is cut half a stroke from its corner
    const reach = (Math.abs(turn(ua, ub)) < 140 ? MITER : 0.5) * Math.max(wa, wb);
    if (s_ > 0 && dist(M, C) < 3 * Math.max(wa, wb)) {
      if (dist(M, C) <= reach) return [C, A, M, B];
      const bis = unit(sub(M, C));
      const depth = (q: Pt) => dot(sub(q, C), bis);
      if (depth(A) < reach && depth(B) < reach) {
        const A2 = add(A, mul(sub(M, A), (reach - depth(A)) / (depth(M) - depth(A))));
        const B2 = add(B, mul(sub(M, B), (reach - depth(B)) / (depth(M) - depth(B))));
        return [C, A, A2, B2, B];
      }
    }
  }
  return [C, A, B];
}

/** A median bends over its last stretch: into a junction toward the junction's centre,
 * and at a free end toward one corner of the source's slanted cut. A joined end would then
 * be cut across the stroke it meets, and a free end would be classed by the bend. Each end
 * is put back on the line its stroke runs along before it. A free end is straightened only
 * at a stroke's start, where that stroke ran straight and the bend is under 60 degrees:
 * a finish keeps its tail (a 捺's flat foot), and hooks and kana curves keep their bends. */
function straighten(st: Stroke, reach: number, longJoins = false): Stroke {
  if (st.closed || st.pts.length < 3) return st;
  let pts = st.pts;
  const e0 = pts[0], e1 = last(pts);
  const finish = e1[1] < e0[1] - 0.2 * reach ? 1 : e0[1] < e1[1] - 0.2 * reach ? 0 : e1[0] > e0[0] ? 1 : 0;
  for (const k of [0, 1]) {
    let q = k === 0 ? pts : reversed(pts);
    const sl = runLengths(q);
    if (last(sl) < 4.5 * reach) continue;
    let r = reach;
    if (longJoins && st.ends[k] !== "free" && last(sl) >= 4.5 * 1.6 * reach) {
      // a long stroke bends into what it meets over more (你's vertical), where it ran
      // straight before the bend; 目's frame turns a corner within that stretch
      const a = at(q, sl, 1.6 * reach), b = at(q, sl, 4 * reach);
      const ab = sub(a, b), nl = Math.max(Math.hypot(ab[0], ab[1]), 1e-9);
      const n: Pt = [-ab[1] / nl, ab[0] / nl];
      let off = 0, any = false;
      q.forEach((p, i) => {
        if (sl[i] > 1.6 * reach && sl[i] < 4 * reach) {
          any = true;
          off = Math.max(off, Math.abs((p[0] - b[0]) * n[0] + (p[1] - b[1]) * n[1]));
        }
      });
      if (!any || off < 2 * WOBBLE) r = 1.6 * reach;
    }
    const a = at(q, sl, r), b = at(q, sl, 2.5 * r);
    const d = unit(sub(a, b));
    const bend = Math.abs(turn(d, unit(sub(q[0], a)))); // degrees
    if (bend < (st.ends[k] === "free" ? 12 : 1)) continue; // a joined end hides inside what it meets
    if (st.ends[k] === "free" && (k === finish || bend > 60 || Math.abs(turn(unit(sub(b, at(q, sl, 4 * reach))), d)) > 8)) continue;
    q = [add(a, mul(d, r)), a, ...q.filter((_, i) => sl[i] > r)];
    pts = k === 0 ? q : q.reverse();
  }
  return pts !== st.pts ? { ...st, pts } : st;
}

/** Thinning splits a stroke where another leaves it: に's left stem is two strokes
 * meeting where its hook turns off. Two junction ends that meet (within 0.45 of a stem)
 * and run on in one line (within 25 degrees) are one stroke again, so it is drawn
 * through the junction without a notch. The straightest pairs join first. */
function through(strokes: Stroke[]): Stroke[] {
  const heading = (st: Stroke, k: number): Pt => {
    const rq = k === 1 ? reversed(st.pts) : st.pts; // from end k back along the stroke
    const sl = runLengths(rq);
    const back = at(rq, sl, Math.min(1.5 * JOIN_REACH, last(sl)));
    return unit(sub(rq[0], back));
  };
  const ends: [number, number][] = [];
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    for (const k of [0, 1]) if (st.ends[k] === "junction") ends.push([i, k]);
  });
  const pairs: [number, number, number, number, number][] = [];
  for (let x = 0; x < ends.length; x++) {
    for (let y = x + 1; y < ends.length; y++) {
      const [i, ki] = ends[x], [j, kj] = ends[y];
      if (i === j) continue;
      const Pi = ki === 0 ? strokes[i].pts[0] : last(strokes[i].pts);
      const Pj = kj === 0 ? strokes[j].pts[0] : last(strokes[j].pts);
      if (Math.hypot(Pi[0] - Pj[0], Pi[1] - Pj[1]) > 0.45 * SOURCE_STEM) continue;
      const hj = heading(strokes[j], kj);
      const tt = Math.abs(turn(heading(strokes[i], ki), [-hj[0], -hj[1]]));
      if (tt <= 25) pairs.push([tt, i, ki, j, kj]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3] || a[4] - b[4]);
  const used = new Set<number>(), merged: Stroke[] = [];
  for (const [, i, ki, j, kj] of pairs) {
    if (used.has(i) || used.has(j)) continue;
    used.add(i);
    used.add(j);
    const a = strokes[i], b = strokes[j];
    const qa = ki === 1 ? a.pts : reversed(a.pts); // runs into the junction
    const qb = kj === 0 ? b.pts : reversed(b.pts); // runs out of it
    const mid: Pt = [(last(qa)[0] + qb[0][0]) / 2, (last(qa)[1] + qb[0][1]) / 2];
    const heavy = polyLength(qa) >= polyLength(qb) ? a.heavy : b.heavy;
    merged.push(makeStroke([...qa.slice(0, -1), mid, ...qb.slice(1)], false, [a.ends[1 - ki], b.ends[1 - kj]], heavy));
  }
  if (!merged.length) return strokes;
  return [...strokes.filter((_, n) => !used.has(n)), ...merged];
}

export const FLATTEST = 40.0; // degrees: the least angle a cut end makes with its stroke
export const ENTRY_SPUR = 33.0; // degrees: a stroke's start turning less is the source's slanted entry cut; more, its own curl
export const WOBBLE = 4.5; // face units: a segment whose median strays less than this from its chord is straight
export const JOIN_REACH = 45.0; // source units: about half of Noto's stem, past which a median's end bends

/** The direction of the median segment nearest to P. */
function nearestHeading(P: Pt, medians: Pt[][]): Pt {
  let best = Infinity, head: Pt = [1.0, 0.0];
  for (const m of medians) {
    for (let i = 0; i + 1 < m.length; i++) {
      const a = m[i], ab = sub(m[i + 1], a);
      const t = Math.min(1, Math.max(0, dot(sub(P, a), ab) / Math.max(dot(ab, ab), 1e-9)));
      const d = dist(P, add(a, mul(ab, t)));
      if (d < best && Math.hypot(ab[0], ab[1]) > 1e-6) {
        best = d;
        head = unit(ab);
      }
    }
  }
  return head;
}

const faceOf = (s: Style) => (q: Pt): Pt => [CENTER[0] + (q[0] - CENTER[0]) * s.sx, CENTER[1] + (q[1] - CENTER[1]) * s.sy];

interface Drawn {
  body: Path;
  sharp: Path;
  kinds: [number | null, string][];
}

function freeDrawn(d: Drawn) {
  d.body.delete();
  d.sharp.delete();
}

/** Joined ends that stop short of the stroke they meet (a ring smoothed away from the
 * stem that touched it), each run on along its line until it overlaps that stroke by a
 * third of a stem. Returns the strokes that changed. */
function reachEnds(strokes: Stroke[], drawn: Drawn[], s: Style): Map<number, Stroke> {
  const bodies = drawn.map((d) => d.body);
  const face = faceOf(s);
  const out = new Map<number, Stroke>();
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    let pts = st.pts;
    for (const k of [0, 1]) {
      if (st.ends[k] === "free") continue;
      const [P, nb] = k === 0 ? [pts[0], pts[1]] : [last(pts), pts[pts.length - 2]];
      const u = unit(sub(P, nb));
      const others = bodies.filter((_, j) => j !== i);
      const inOthers = (x: Pt) => {
        const f = face(x);
        return others.some((b) => b.contains(f[0], f[1]));
      };
      if (inOthers(P)) continue;
      const step = 2.0;
      let gap: number | null = null;
      for (const t_ of arange(step, 0.75 * s.stem, step)) {
        if (inOthers(add(P, mul(u, t_)))) {
          gap = t_;
          break;
        }
      }
      if (gap === null) continue;
      const E = add(P, mul(u, gap + s.stem / 3));
      pts = k === 0 ? [E, ...pts] : [...pts, E];
    }
    if (pts !== st.pts) out.set(i, { ...st, pts });
  });
  return out;
}

/** Two joined ends that meet (子's 撇 and vertical) make a corner, as a 横折 does inside
 * one stroke, and get the same miter: the outer edges run on until they meet. A free end
 * is left out, since its own cut does not follow the miter. Returns, per stroke, the piece
 * to add to its body. */
function cornerPieces(strokes: Stroke[], drawn: Drawn[], s: Style): Map<number, Path> {
  const ck = CK();
  const bodies = drawn.map((d) => d.body);
  const face = faceOf(s);
  const ends: [number, Pt, Pt, boolean][] = [];
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    const pts = st.pts.map(face);
    for (const k of [0, 1]) {
      const [P, nb] = k === 0 ? [pts[0], pts[1]] : [last(pts), pts[pts.length - 2]];
      ends.push([i, P, unit(sub(P, nb)), st.ends[k] !== "free"]); // u points out at the end
    }
  });

  // no stroke is wider than the style's widest: a run along a stroke is not its width
  const widest = Math.max(...s.widths.map(([, w]) => w), s.curve[0], s.curve[1]);
  const width = (i: number, P: Pt, u: Pt) => {
    const n: Pt = [-u[1], u[0]];
    const base = sub(P, mul(u, 2));
    const run = (v: Pt) => {
      for (let t_ = 0; t_ < 300; t_ += 2.0) {
        const x = add(base, mul(v, t_));
        if (!bodies[i].contains(x[0], x[1])) return t_;
      }
      return 300;
    };
    return Math.min(run(n) + run(neg(n)), widest);
  };

  const out = new Map<number, Path>();
  for (let a = 0; a < ends.length; a++) {
    for (let b = a + 1; b < ends.length; b++) {
      const [i, Pi, ui, ji] = ends[a], [j, Pj, uj, jj] = ends[b];
      if (i === j || !(ji && jj) || dist(Pi, Pj) > 0.6 * s.stem) continue; // a free end's cap would spike
      const tn = Math.abs(turn(ui, neg(uj))); // arriving along stroke i, leaving along stroke j
      if (!(25 <= tn && tn < 170)) continue;
      const piece = polyPath(miter(Pi, ui, width(i, Pi, ui), Pj, neg(uj), width(j, Pj, uj)));
      const prev = out.get(i);
      if (prev) {
        out.set(i, op(prev, piece, ck.PathOp.Union));
        prev.delete();
        piece.delete();
      } else out.set(i, piece);
    }
  }
  return out;
}

/** For each stroke, the joined ends where it leaves another stroke alongside it (within
 * 40 degrees, as 永's 捺 leaves the vertical) and sticks out of it, and the share of its
 * width at which it must start to stay inside. A stroke that meets another across it
 * keeps its width. */
function joins(strokes: Stroke[], drawn: Drawn[], s: Style): Map<number, Map<number, number>> {
  const bodies = drawn.map((d) => d.body);
  const face = faceOf(s);
  const medians = strokes.map((st) => st.pts.map(face));
  const out = new Map<number, Map<number, number>>();
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    const pts = medians[i];
    for (const k of [0, 1]) {
      if (st.ends[k] === "free") continue;
      let [P, nb] = k === 0 ? [pts[0], pts[1]] : [last(pts), pts[pts.length - 2]];
      const u = unit(sub(P, nb));
      P = sub(P, mul(u, 2)); // just inside the stroke's own end
      const hit: number[] = [];
      bodies.forEach((b, j) => {
        if (j !== i && b.contains(P[0], P[1])) hit.push(j);
      });
      if (!hit.length) continue;
      const tj = nearestHeading(P, hit.map((j) => medians[j]));
      if (Math.abs(dot(u, tj)) < Math.cos(radians(40))) continue; // it meets that stroke across it
      const others = hit.map((j) => bodies[j]);
      const n: Pt = [-u[1], u[0]];
      const run = (test: (x: Pt) => boolean, v: Pt) => {
        let t = 0.0;
        while (t < 400 && test(add(P, mul(v, t)))) t += 2.0;
        return t;
      };
      const own = (x: Pt) => bodies[i].contains(x[0], x[1]);
      const inside = (x: Pt) => others.some((b) => b.contains(x[0], x[1]));
      let r = 1.0;
      for (const v of [n, neg(n)]) r = Math.min(r, (run(inside, v) + 2) / Math.max(run(own, v), 1.0));
      if (r < 0.95) {
        if (!out.has(i)) out.set(i, new Map());
        out.get(i)!.set(k, Math.max(0.3, r));
      }
    }
  });
  return out;
}

/** The Latin curved terminal that points the way this stroke end does. */
function terminalFor(s: Style, u: Pt): Terminal {
  const ang = degrees(Math.atan2(u[1], u[0]));
  let best = s.terminals[0], bestKey = Infinity;
  for (const t of s.terminals) {
    const key = Math.abs(pymod(t[0] - ang + 180, 360) - 180);
    if (key < bestKey) {
      best = t;
      bestKey = key;
    }
  }
  return best;
}

type Extra = { kind: "circle"; c: Pt; r: number } | { kind: "poly"; pts: Pt[] };

/** The input's longest serif or beak reach, in stems. */
function serifReach(s: Style): number {
  const v = [s.beak];
  for (const spec of [s.head, s.foot]) if (spec) v.push(spec.reach_left, spec.reach_right);
  return Math.max(...v);
}

/** The ground a serif keeps clear of: other strokes grown by a fifth of a stem, and swept
 * level and upright by `reach` (the input's longest serif reach) either way, so a serif
 * that reaches past the middle of the gap beside its stroke (ㅔ's stems), or a beak past
 * the middle of the gap under its bar (隹's bars), runs into it. Leaves `others` alone. */
function ground(others: Path, stem: number, reach: number): Path {
  const ck = CK();
  const band = others.copy();
  band.stroke({ width: 0.4 * stem });
  let out = op(others, band, ck.PathOp.Union);
  band.delete();
  for (const d of linspace(-reach, reach, 5)) {
    for (const [dx, dy] of [[d, 0.0], [0.0, d]]) {
      if (!d) continue;
      const moved = others.copy();
      moved.offset(dx, dy);
      out = opInto(out, moved, ck.PathOp.Union);
      moved.delete();
    }
  }
  return out;
}

/** `clear` with the stroke's own body where it comes back near end k (ด's bowl, which
 * ends beside its own stem's foot): the body more than three widths along the stroke from
 * that end, where it lies nearer to the end than half its way along, as ground reads it.
 * Returns `clear` itself when nothing comes back; otherwise a new path. */
function withOwn(clear: Path | null, curves: Pt[][], widths: number[][], k: number, P: Pt, stem: number, reach: number): Path | null {
  if (reach <= 0) return clear;
  let c = curves.flat(), w = widths.flat();
  if (k === 1) {
    c = reversed(c);
    w = reversed(w);
  }
  const sl = runLengths(c);
  const far = c.map((q, i) => sl[i] > 3 * w[0] && Math.hypot(q[0] - P[0], q[1] - P[1]) < 0.5 * sl[i]);
  const fc = c.filter((_, i) => far[i]), fw = w.filter((_, i) => far[i]);
  if (fc.length < 2) return clear;
  let near = Infinity;
  fc.forEach((q, i) => (near = Math.min(near, Math.hypot(q[0] - P[0], q[1] - P[1]) - fw[i] / 2)));
  if (near > w[0] + 2 * reach) return clear;
  const sh = new Shape();
  ribbon(sh, fc, fw);
  const raw = sh.path();
  const body = simplified(raw);
  raw.delete();
  const own = ground(body, stem, reach);
  body.delete();
  if (clear === null || clear.isEmpty()) return own;
  const out = op(clear, own, CK().PathOp.Union);
  own.delete();
  return out;
}

/** A serif's reach on each side, with a side dropped where it would run into `clear`:
 * `make(left, right)` draws the serif with those reaches. A side is read alone, the serif
 * with no reach taken away, so the stroke's own end does not count. */
function clearReach(clear: Path | null, make: (a: number, b: number) => Pt[], left: number, right: number): [number, number] {
  if (clear === null || clear.isEmpty()) return [left, right];
  const ck = CK();
  const bare = polyPath(make(0.0, 0.0));
  const out: number[] = [];
  for (const side of [[left, 0.0], [0.0, right]]) {
    if (Math.max(...side) <= 0.02) {
      out.push(0.0);
      continue;
    }
    const whole = polyPath(make(side[0], side[1]));
    const half = op(whole, bare, ck.PathOp.Difference);
    whole.delete();
    const hit = op(half, clear, ck.PathOp.Intersect);
    out.push(hit.isEmpty() ? Math.max(...side) : 0.0);
    hit.delete();
    half.delete();
  }
  bare.delete();
  return [out[0], out[1]];
}

/** One stroke: its body (with any round end or ball), its sharp parts (serifs, beaks
 * and hook wedges, which corner rounding leaves alone) and what its ends became. `taper`
 * maps a joined end to the share of its width it starts at (see joins). */
function drawStroke(st: Stroke, s: Style, glyphMidY: number, script = "han", punct = false, taper: Map<number, number> | null = null,
                    clear: Path | null = null): Drawn {
  const ck = CK();
  const [cx, cy] = CENTER;
  let pts: Pt[] = st.pts.map(faceOf(s));
  if (st.kind === "dot" || (!st.closed && isDot(st, pts, script))) {
    return { body: drawDot(pts, s, punct), sharp: new ck.Path(), kinds: [[null, "dot"]] };
  }
  const square = s.square * (s.script_square.find((e) => e[0] === script)?.[1] ?? 1.0);
  const hooks = new Map<number, Hook>();
  if (st.kind === "roof") {
    // 宀's 横钩: the bar's right end turns down-left into a wedge
    const T: Pt = [cx + (st.hook![0] - cx) * s.sx, cy + (st.hook![1] - cy) * s.sy];
    hooks.set(1, { C: last(pts), T, a: unit(sub(last(pts), pts[pts.length - 2])), mode: "wedge", kind: "横钩" });
  } else if (!st.closed) {
    for (const k of [0, 1]) {
      if (st.ends[k] === "free") {
        const found = findHook(pts, k);
        if (found) {
          pts = found[0];
          hooks.set(k, found[1]);
        }
      }
    }
  }
  // a stroke whose start (its upper end) turns as it starts, from 20 degrees within its first
  // stretch, curls there in the source (こ's lower stroke) or carries the spur of a slanted
  // entry cut: that start takes no entry serif or beak
  const turned = new Set<number>();
  if (!st.closed && pts.length >= 3) {
    const k = pts[0][1] >= last(pts)[1] ? 0 : 1;
    const n = pts.length;
    const [e, p1, p2] = k === 0 ? [pts[0], pts[1], pts[2]] : [pts[n - 1], pts[n - 2], pts[n - 3]];
    const tt = Math.abs(turn(unit(sub(p1, p2)), unit(sub(e, p1))));
    if (st.ends[k] === "free" && !hooks.has(k) && Math.hypot(e[0] - p1[0], e[1] - p1[1]) < 0.6 * SOURCE_STEM && 20 <= tt && tt < 75) turned.add(k);
  }
  if (!st.closed) {
    // thinning bends a stroke that sweeps down to the left (好's 撇, ん's foot, 세's ㅅ)
    // into a short spur toward the lower corner of the source's slanted cut: a last segment
    // under 0.6 of a stem that turns 30 to 75 degrees further left. It is dropped, so the
    // stroke ends on its own line. A 捺's flat foot turns right and stays; a hook is found first.
    // A stroke's upper end, where the brush lands, turns too: under ENTRY_SPUR degrees it is
    // the same spur from the source's slanted entry (に's rising tick, cut aslant at its
    // top), and it runs on along its line instead, as far as the spur went; from there it is
    // the stroke's own curl (こ's lower stroke), which stays
    const upper = pts[0][1] >= last(pts)[1] ? 0 : 1;
    for (const k of [0, 1]) {
      if (st.ends[k] === "free" && !hooks.has(k) && pts.length >= 3) {
        const n = pts.length;
        const [e, p1, p2] = k === 0 ? [pts[0], pts[1], pts[2]] : [pts[n - 1], pts[n - 2], pts[n - 3]];
        const d = unit(sub(p1, p2)), sp = unit(sub(e, p1));
        const tt = Math.abs(turn(d, sp));
        const short = Math.hypot(e[0] - p1[0], e[1] - p1[1]) < 0.6 * SOURCE_STEM;
        if (short && 30 < tt && tt < 75 && d[0] < -0.2 && d[1] < -0.2 && sp[0] < 0 && Math.abs(sp[1]) < Math.abs(d[1])) {
          pts = k === 0 ? pts.slice(1) : pts.slice(0, -1);
        } else if (short && k === upper && 20 < tt && tt < ENTRY_SPUR) {
          const end = add(p1, mul(d, Math.max(dot(sub(e, p1), d), 0.0)));
          pts = k === 0 ? [end, ...pts.slice(1)] : [...pts.slice(0, -1), end];
        }
      }
    }
  }
  pts = snap(pts, st.closed, 0.75 * s.stem);
  let [segs, turns, loop] = split(pts, st.closed, 38.0, 0.45 * s.stem);
  if (st.closed && !loop && segs.length === 1) {
    // a ring (ㅇ, ゜) has no corner: close it smoothly
    const v = segs[0];
    segs = [allclose(v[0], last(v)) ? v : [...v, v[0]]];
    turns = [null];
    loop = true;
  }
  const curves: Pt[][] = [], bends: boolean[] = [];
  for (let v of segs) {
    if (!loop && v.length > 2) {
      // thinning leaves a straight stroke wobbling a few units
      const ch = sub(last(v), v[0]);
      const run = polyLength(v);
      const chl = Math.hypot(ch[0], ch[1]);
      let off = -Infinity;
      for (const p of v) off = Math.max(off, Math.abs((p[0] - v[0][0]) * ch[1] - (p[1] - v[0][1]) * ch[0]) / Math.max(chl, 1e-9));
      if (chl > 0.9 * run && off < WOBBLE) v = linspacePts(v[0], last(v), v.length); // a ring's chord is nothing
    }
    let c = catmull(v, STEP, loop);
    const bent = totalTurn(c) > 30 || loop;
    if (bent) c = warp(c, square, loop);
    curves.push(c);
    bends.push(totalTurn(c) > 60 || loop);
  }
  let length = 0;
  for (const c of curves) length += polyLength(c);
  const widths: number[][] = curves.map((c, i) => {
    const fn = bends[i] ? curveWidth : styleWidth;
    return gradient(c).map(([x, y]) => fn(s, degrees(Math.atan2(y, x))));
  });
  const kinds: [number | null, string][] = [];
  const scaleEnd = (i: number, k: number, ramp: number[]) => {
    const r = k === 0 ? ramp : reversed(ramp);
    widths[i] = widths[i].map((w, j) => w * r[j]);
  };
  // a U-turn hook thins along its own curve to the Latin j's tip
  for (const [k, hk] of hooks) {
    if (hk.mode !== "taper") continue;
    const i = k === 0 ? 0 : curves.length - 1;
    const c = k === 0 ? curves[i] : reversed(curves[i]);
    const tip = RISING.includes(hk.kind) ? s.rise_tip : s.hook_tip;
    const xp = [0, dist(hk.C, hk.T)], fp = [tip, 1.0];
    scaleEnd(i, k, runLengths(c).map((x) => interp(x, xp, fp)));
  }
  // a stroke that leaves another sideways (永's 捺 from the vertical) starts narrow enough
  // to stay inside it, and widens to full width over a stroke and a half
  for (const [k, r] of taper ?? []) {
    const i = k === 0 ? 0 : curves.length - 1;
    const c = k === 0 ? curves[i] : reversed(curves[i]);
    const xp = [0, 1.5 * s.stem], fp = [r, 1.0];
    scaleEnd(i, k, runLengths(c).map((x) => interp(x, xp, fp)));
  }
  // corners: each segment runs half the other's width past the corner, squaring it. A turn
  // past 100 degrees (横撇) gets a miter instead: the outer edges run on until they meet
  const miters: Pt[][] = [];
  for (let i = 0; i < curves.length - 1; i++) {
    const a = curves[i], b = curves[i + 1];
    const ua = unit(sub(last(a), a[a.length - 2])), ub = unit(sub(b[1], b[0]));
    const wa = last(widths[i]), wb = widths[i + 1][0];
    const ti = Math.abs(turns[i]!);
    if (ti < 100) {
      curves[i] = [...a, add(last(a), mul(ua, wb / 2))];
      widths[i] = [...widths[i], wa];
      curves[i + 1] = [sub(b[0], mul(ub, wa / 2)), ...b];
      widths[i + 1] = [wb, ...widths[i + 1]];
    } else if (ti < 170) {
      miters.push(miter(last(a), ua, wa, b[0], ub, wb));
    }
  }
  if (loop === false && st.closed && curves.length > 1) {
    const a = last(curves), b = curves[0];
    const ua = unit(sub(last(a), a[a.length - 2])), ub = unit(sub(b[1], b[0]));
    curves[curves.length - 1] = [...a, add(last(a), mul(ua, widths[0][0] / 2))];
    widths[widths.length - 1] = [...last(widths), last(last(widths))];
    curves[0] = [sub(b[0], mul(ub, last(last(widths)) / 2)), ...b];
    widths[0] = [widths[0][0], ...widths[0]];
  }
  // free ends. A Latin terminal finishes a stroke, so only the end a stroke finishes at
  // takes one: the lower end (the right one when both sit level), or the upper end of a
  // short straight stroke rising to the right (提), which is written upward
  const cuts: { k: number; poly: Pt[]; r: number }[] = [], extras: Extra[] = [];
  if (!st.closed) {
    const e0 = curves[0][0], e1 = last(last(curves));
    const chord = e1[0] >= e0[0] ? sub(e1, e0) : sub(e0, e1); // left to right
    const rise = degrees(Math.atan2(chord[1], chord[0]));
    let turnSum = 0;
    for (const c of curves) turnSum += totalTurn(c);
    let finish: number;
    if (length < 350 && 15 <= rise && rise <= 60 && turnSum < 15) finish = e1[1] > e0[1] ? 1 : 0;
    else if (Math.abs(e0[1] - e1[1]) < 0.2 * length) finish = e1[0] > e0[0] ? 1 : 0;
    else finish = e1[1] < e0[1] ? 1 : 0;
    const nearN = Math.max(3, Math.trunc((1.5 * s.stem) / STEP));
    const reach_ = serifReach(s);
    for (const k of [0, 1]) {
      if (st.ends[k] !== "free") continue;
      const c = k === 0 ? curves[0] : last(curves);
      let w = k === 0 ? widths[0][0] : last(last(widths));
      const P = k === 0 ? c[0] : last(c);
      const u = k === 0 ? unit(sub(c[0], c[Math.min(3, c.length - 1)])) : unit(sub(last(c), c[c.length + Math.max(-4, -c.length)]));
      const clearK = withOwn(clear, curves, widths, k, P, s.stem, reach_ * s.stem);
      const hk = hooks.get(k);
      if (hk) {
        kinds.push([k, hk.kind]);
        if (hk.mode === "wedge") extras.push({ kind: "poly", pts: hookWedge(hk.C, hk.T, hk.a, w, s, hk.kind) });
        continue;
      }
      const near = k === 0 ? c.slice(0, nearN) : c.slice(-nearN);
      let kind = endKind(u);
      let heading = u;
      if ((kind === "h_left" || kind === "h_right") && totalTurn(c) > 30) {
        // a curve that flattens into its end (a 撇's tail, a 捺's foot) is classed by
        // where its whole last segment heads, not by its last few points
        heading = k === 0 ? unit(sub(c[0], last(c))) : unit(sub(last(c), c[0]));
        kind = endKind(heading);
      }
      kinds.push([k, kind]);
      // serifs and beaks go on straight strokes only, as Latin puts them on stems and
      // arms and leaves curves to their terminals; a stroke under three stems long
      // (a tick) gets none either
      const nearTurn = totalTurn(near);
      const plain = nearTurn > 12 || length < 3 * s.stem || turned.has(k);
      let angle: number | null = null; // cut line, degrees from horizontal; null keeps the square end
      let sf: Pt[] | null = null;
      if (kind === "v_top" || kind === "v_bottom") {
        angle = 0.0;
        const spec = kind === "v_top" ? s.head : s.foot;
        if (spec && !plain) {
          const slope = kind === "v_top" ? (spec.slope_deg ?? 0.0) : 0.0;
          angle = slope;
          const acrossW: Pt = [1.0, 0.0];
          const uu: Pt = [0.0, kind === "v_top" ? 1.0 : -1.0];
          const sl0 = kind === "v_top" ? slope : 0.0;
          const [rl, rr] = clearReach(clearK, (a, b) => toWorld(serif(w, s.stem, a, b, spec.depth, spec.tip, sl0), P, uu, acrossW),
                                      spec.reach_left, spec.reach_right);
          sf = toWorld(serif(w, s.stem, rl, rr, spec.depth, spec.tip, sl0), P, uu, acrossW);
        }
      } else if (kind === "h_right" || kind === "h_left") {
        angle = 90.0;
        if (s.beak && kind === "h_right" && !plain && k === finish) {
          // E's beak ends its arm
          const down = P[1] > glyphMidY; // E: the top arm's beak points down, the bottom's up
          const acr: Pt = [0.0, down ? -1.0 : 1.0];
          const uu: Pt = [1.0, 0.0];
          sf = toWorld(serif(w, s.stem, 0.0, s.beak, s.foot!.depth, s.foot!.tip), P, uu, acr);
          if (clearReach(clearK, (a, b) => toWorld(serif(w, s.stem, a, b, s.foot!.depth, s.foot!.tip), P, uu, acr), 0.0, s.beak)[1] === 0.0) sf = null;
          else kinds.push([k, "beak"]);
        }
      } else if (kind === "diag_top") {
        angle = 0.0;
      }
      if (
        k === finish &&
        (kind === "tail" || kind === "rise" || (plain && !["v_top", "v_bottom", "h_left", "h_right"].includes(kind) && nearTurn > 12))
      ) {
        // a curved end takes the Latin terminal pointing its way: thinned to that
        // terminal's share of the source's, and cut at its angle or rounded off
        const [, cut, share, ball, key] = terminalFor(s, heading);
        kinds.push([k, "term:" + key[0]]);
        const ci = k === 0 ? 0 : curves.length - 1;
        const cc = k === 0 ? curves[ci] : reversed(curves[ci]);
        const xp = [0, 1.5 * s.stem], fp = [share, 1.0];
        scaleEnd(ci, k, runLengths(cc).map((x) => interp(x, xp, fp)));
        w = w * share;
        sf = null;
        if (cut === null) {
          // a round end, or a ball whose far edge sits where the end's would
          angle = null;
          const r = Math.max(w / 2, ball / 2);
          extras.push({ kind: "circle", c: add(P, mul(u, w / 2 - r)), r });
        } else {
          angle = cut;
        }
      } else if (kind === "leg") {
        angle = 0.0;
        const steep = Math.abs(degrees(Math.atan2(u[1], u[0]))) > 120 || Math.abs(u[1]) > Math.sin(radians(30));
        if (s.foot && steep && !plain) {
          const wl = w / Math.max(Math.abs(u[1]), 0.3);
          const foot = s.foot;
          const [rl, rr] = clearReach(clearK, (a, b) => toWorld(serif(wl, s.stem, a, b, foot.depth, foot.tip), P, [0.0, -1.0], [1.0, 0.0]),
                                      foot.reach_left, foot.reach_right);
          sf = toWorld(serif(wl, s.stem, rl, rr, foot.depth, foot.tip), P, [0.0, -1.0], [1.0, 0.0]);
        }
      }
      if (angle !== null) {
        const t: Pt = [Math.cos(radians(angle)), Math.sin(radians(angle))];
        const sin_ = Math.abs(t[0] * u[1] - t[1] * u[0]);
        if (sin_ < Math.sin(radians(25))) {
          angle = null;
        } else {
          let tc = t, sc = sin_;
          if (sin_ < Math.sin(radians(FLATTEST))) {
            // a cut nearly along its stroke would chop a sliver a stroke long past the end:
            // it turns to FLATTEST degrees from it
            const n_: Pt = [-u[1], u[0]];
            const a_ = dot(t, u), b_ = dot(t, n_);
            tc = add(mul(u, Math.sign(a_ || 1) * Math.cos(radians(FLATTEST))), mul(n_, Math.sign(b_ || 1) * Math.sin(radians(FLATTEST))));
            angle = degrees(Math.atan2(tc[1], tc[0]));
            sc = Math.sin(radians(FLATTEST));
          }
          const ext = ((w / 2) * Math.abs(dot(tc, u))) / sc + 2;
          if (k === 0) {
            curves[0] = [add(P, mul(u, ext)), ...curves[0]];
            widths[0] = [w, ...widths[0]];
          } else {
            curves[curves.length - 1] = [...last(curves), add(P, mul(u, ext))];
            widths[widths.length - 1] = [...last(widths), w];
          }
          cuts.push({ k, poly: cutter(P, u, angle, 3 * w), r: ext + 1.5 * w });
        }
      }
      if (sf !== null) extras.push({ kind: "poly", pts: sf });
      if (clearK !== clear && clearK) clearK.delete();
    }
  }
  // a cut squares off its own end only. A short curved stroke (ส's bowl, る's loop) passes
  // back within the cutter's reach, and a stroke's two ends can sit close (ด's bowl and
  // foot): so each end piece is drawn apart and cut by its own cutter, and the rest of the
  // stroke is left whole. The reach runs back across segments: a stroke whose last segment
  // is shorter than the reach (好's 撇 after its tip) has the segment before it cut too, or
  // that segment's squared corner would stand out past the cut
  const radius = new Map<number, number>();
  for (const c of cuts) radius.set(c.k, c.r);
  const lens = curves.map((c) => polyLength(c));
  const total = lens.reduce((x, y) => x + y, 0);
  if (radius.size === 2) for (const [k, r] of [...radius]) radius.set(k, Math.min(r, total / 2));
  const endShapes = new Map<number, Shape>();
  for (const k of radius.keys()) endShapes.set(k, new Shape());
  const sh = new Shape();
  curves.forEach((c, i) => {
    const s0 = runLengths(c);
    const before = lens.slice(0, i).reduce((x, y) => x + y, 0);
    const after = lens.slice(i + 1).reduce((x, y) => x + y, 0);
    const dist = (k: number, j: number) => (k === 0 ? s0[j] + before : last(s0) - s0[j] + after);
    const keepC: Pt[] = [], keepW: number[] = [];
    c.forEach((q, j) => {
      let keep = true;
      for (const [k, r] of radius) if (!(dist(k, j) > r)) keep = false;
      if (keep) {
        keepC.push(q);
        keepW.push(widths[i][j]);
      }
    });
    if (keepC.length >= 2) ribbon(sh, keepC, keepW, loop);
    for (const [k, r] of radius) {
      const nc: Pt[] = [], nw: number[] = [];
      const forced = i === (k === 0 ? 0 : curves.length - 1) ? (k === 0 ? 0 : c.length - 1) : -1;
      c.forEach((q, j) => {
        if (dist(k, j) <= r + 3 * STEP || j === forced) {
          nc.push(q);
          nw.push(widths[i][j]);
        }
      });
      if (nc.length >= 2) ribbon(endShapes.get(k)!, nc, nw, false);
    }
  });
  for (const m of miters) sh.poly(m);
  const raw = sh.path();
  let path = simplified(raw);
  raw.delete();
  for (const cut of cuts) {
    const er = endShapes.get(cut.k)!.path();
    let piece = simplified(er);
    er.delete();
    if (piece.isEmpty()) {
      piece.delete();
      continue;
    }
    const cp = polyPath(cut.poly);
    piece = opInto(piece, cp, ck.PathOp.Difference);
    cp.delete();
    if (path.isEmpty()) {
      path.delete();
      path = piece;
    } else {
      path = opInto(path, piece, ck.PathOp.Union);
      piece.delete();
    }
  }
  let sharp = new ck.Path();
  for (const e of extras) {
    if (e.kind === "circle") {
      const ep = new ck.Path();
      ep.addCircle(e.c[0], e.c[1], e.r);
      path = opInto(path, ep, ck.PathOp.Union);
      ep.delete();
    } else {
      const ep = polyPath(e.pts);
      sharp = opInto(sharp, ep, ck.PathOp.Union);
      ep.delete();
    }
  }
  return { body: path, sharp, kinds };
}

export function scriptOf(ch: string): string {
  const cp = ch.codePointAt(0)!;
  if ((0x3040 <= cp && cp <= 0x30ff) || (0x31f0 <= cp && cp <= 0x31ff)) return "kana";
  if ((0xac00 <= cp && cp <= 0xd7a3) || (0x1100 <= cp && cp <= 0x11ff) || (0x3130 <= cp && cp <= 0x318f)) return "hangul";
  if ((0x0590 <= cp && cp <= 0x0dff) || (0x0e00 <= cp && cp <= 0x0e7f) || (0x0600 <= cp && cp <= 0x06ff) || (0xfb1d <= cp && cp <= 0xfeff)) {
    return "other"; // Hebrew, Arabic, Indic and Thai: curves kept as kana keep theirs, no roofs
  }
  return "han";
}

export function isPunct(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return (0x3000 <= cp && cp <= 0x303f) || (0xff00 <= cp && cp <= 0xff65);
}

/** Split 冖 and 宀's roof the way serif CJK draws it. Noto's sans roof is one stroke: a
 * short leg up, the bar, a short leg down. A serif roof is a dot on the left and a bar
 * whose right end turns down-left into a hook (横钩), as long as the leg it replaces. */
function roofs(strokes: Stroke[]): Stroke[] {
  const out: Stroke[] = [];
  for (const st of strokes) {
    let p = !st.closed && st.ends.length === 2 && st.ends[0] === "free" && st.ends[1] === "free" ? rdp(st.pts, 8.0) : null;
    if (p === null || p.length !== 4) {
      out.push(st);
      continue;
    }
    if (p[0][0] > last(p)[0]) p = reversed(p); // left leg first
    const leg1 = sub(p[1], p[0]), bar = sub(p[2], p[1]), leg2 = sub(p[3], p[2]);
    const legs = [Math.abs(leg1[1]), Math.abs(leg2[1])];
    if (
      !(
        leg1[1] > 0 &&
        0 > leg2[1] &&
        bar[0] > 2 * Math.max(...legs) &&
        60 <= Math.min(...legs) &&
        Math.max(...legs) <= 300 &&
        Math.abs(bar[1]) < 0.1 * bar[0] &&
        Math.abs(leg1[0]) < 0.3 * legs[0] &&
        Math.abs(leg2[0]) < 0.3 * legs[1]
      )
    ) {
      out.push(st);
      continue;
    }
    out.push(makeStroke([p[1], p[0]], false, ["joined", "free"], 0.0, "dot"));
    const tip: Pt = [p[3][0] - 0.35 * legs[1], p[3][1] - 0.0];
    out.push(makeStroke([p[1], p[2]], false, ["free", "free"], 0.0, "roof", tip));
  }
  return out;
}

/** A glyph's advance in the port. Full-width glyphs keep the em. Narrower ones (Noto sets
 * Hangul at 920) keep their pairing of ink to advance through the face's width. */
export function faceAdvance(advance: number, s: Style): number {
  return Math.abs(advance - 1000) < 1 ? 1000.0 : advance * s.sx;
}

export const DENSE_INK = 0.4; // share of the em a glyph's medians cover at the source's stem, past which its strokes thin
export const THINNEST = 0.65; // the thinnest a dense glyph's strokes are drawn, as a share of the style's
export const HAIRLINE = 0.4; // source stems: thinning takes no stroke below this (31 units, 1.7 CSS px at the finale's phone size)

/** A dense CJK glyph (囉, 鬱) has more stroke than its em can hold at the style's widths,
 * and they clot. Noto thins such a glyph's strokes to keep its gaps; the port thins them by
 * the same measure: the length of the glyph's medians times the source's stem is the ink
 * it would lay down, and past DENSE_INK of the em every width, dot and serif is scaled so
 * the ink stays at DENSE_INK, but no thinner than THINNEST, and no stroke below HAIRLINE: a
 * serif input's hairlines are already as thin as the eye follows (Katagami Serif's 撇, 33 units). */
function thinned(s: Style, strokes: Stroke[], ch: string): Style {
  if (["other", "latin"].includes(scriptOf(ch))) return s;
  let length = 0;
  for (const st of strokes) {
    if (st.pts.length < 2) continue;
    length += polyLength(st.closed ? [...st.pts, st.pts[0]] : st.pts);
  }
  const ink = (length * SOURCE_STEM) / 1e6;
  const f = ink > 0 ? Math.min(1.0, Math.max(THINNEST, DENSE_INK / ink)) : 1.0;
  if (f >= 1.0) return s;
  const thin = (w: number) => Math.max(w * f, Math.min(w, HAIRLINE * SOURCE_STEM));
  return {
    ...s,
    widths: s.widths.map(([a, w]): [number, number] => [a, thin(w)]),
    stem: s.stem * f,
    curve: [thin(s.curve[0]), thin(s.curve[1]), s.curve[2]],
    corner: s.corner * f,
    dot_width: s.dot_width * f,
    dot_width_punct: s.dot_width_punct * f,
    terminals: s.terminals.map(([o, c, sh, ball, key]): Terminal => [o, c, sh, ball * f, key]),
  };
}

/** Where two strokes of one contour cross (は's loop over its stem), thinning leaves two
 * junctions joined by a stroke shorter than half a stem. It is no stroke of the source: it
 * goes, and the strokes on either side meet across it. */
function crossings(strokes: Stroke[]): Stroke[] {
  const out = strokes.filter(
    (st) => !(!st.closed && st.ends[0] === "junction" && st.ends[1] === "junction" && st.pts.length >= 2 && polyLength(st.pts) < 0.5 * SOURCE_STEM),
  );
  return out.length ? out : strokes;
}

/** Each stroke with drawStroke's (body, sharp parts, end kinds), its joined ends put
 * back on their lines and, where one sticks out of the stroke it meets, tapered into it. */
function drawnStrokes(strokes0: Stroke[], s0: Style, ch: string): [Stroke, Drawn][] {
  const ck = CK();
  const s = thinned(s0, strokes0, ch);
  const cjk = !["other", "latin"].includes(scriptOf(ch));
  let strokes = crossings(strokes0).map((st) => straighten(st, JOIN_REACH, cjk));
  if (cjk) strokes = through(strokes); // letters keep the strokes thinning gives
  if (s.foot && scriptOf(ch) === "han") strokes = roofs(strokes);
  let lo = Infinity, hi = -Infinity;
  for (const st of strokes) for (const p of st.pts) {
    lo = Math.min(lo, p[1]);
    hi = Math.max(hi, p[1]);
  }
  const mid = CENTER[1] + ((lo + hi) / 2 - CENTER[1]) * s.sy;
  const script = scriptOf(ch), punct = isPunct(ch);
  const drawn = strokes.map((st) => drawStroke(st, s, mid, script, punct));
  for (const [i, st] of reachEnds(strokes, drawn, s)) {
    strokes[i] = st;
    freeDrawn(drawn[i]);
    drawn[i] = drawStroke(st, s, mid, script, punct);
  }
  const tapers = joins(strokes, drawn, s);
  for (const [i, taper] of tapers) {
    freeDrawn(drawn[i]);
    drawn[i] = drawStroke(strokes[i], s, mid, script, punct, taper);
  }
  // a serif or a beak that runs within a fifth of a stem of another stroke (隹's bars under
  // Arvo's beak, 口's feet under its bottom bar), or reaches past the middle of the ground
  // beside it (ㅔ's two stems), all but closes that ground: that side of the serif goes,
  // and the beak goes (see ground)
  const reach = serifReach(s);
  for (let i = 0; i < drawn.length; i++) {
    const d = drawn[i];
    if (d.sharp.isEmpty() || reach <= 0) continue;
    const b = d.sharp.computeTightBounds();
    const r = [b[0] - s.stem, b[1] - s.stem, b[2] + s.stem, b[3] + s.stem];
    const near: Path[] = [];
    drawn.forEach((e, j) => {
      if (j === i) return;
      for (const p of [e.body, e.sharp]) {
        if (p.isEmpty()) continue;
        const q = p.computeTightBounds();
        if (r[0] < q[2] && q[0] < r[2] && r[1] < q[3] && q[1] < r[3]) near.push(p);
      }
    });
    if (!near.length) continue;
    const others = union(near);
    const clear = ground(others, s.stem, reach * s.stem);
    others.delete();
    const hit = op(d.sharp, clear, ck.PathOp.Intersect);
    if (!hit.isEmpty()) {
      const redo = drawStroke(strokes[i], s, mid, script, punct, tapers.get(i) ?? null, clear);
      d.sharp.delete();
      redo.body.delete();
      drawn[i] = { body: d.body, sharp: redo.sharp, kinds: redo.kinds };
    }
    hit.delete();
    clear.delete();
  }
  for (const [i, piece] of cornerPieces(strokes, drawn, s)) {
    const body = op(drawn[i].body, piece, ck.PathOp.Union);
    drawn[i].body.delete();
    piece.delete();
    drawn[i] = { ...drawn[i], body };
  }
  return strokes.map((st, i) => [st, drawn[i]]);
}

/** Each stroke of the glyph drawn on its own, in the em: its path, what its ends became
 * as (end index, kind) pairs, and the stroke it was drawn from. A kind is an end kind, a
 * hook class, "dot" (index null) or "term:" and the Latin letter a curved end takes. */
export function glyphParts(strokes: Stroke[], s: Style, ch = "永"): { path: Path; kinds: [number | null, string][]; stroke: Stroke }[] {
  const ck = CK();
  return drawnStrokes(strokes, s, ch).map(([st, d]) => {
    let path = d.body;
    if (!d.sharp.isEmpty()) {
      path = op(d.body, d.sharp, ck.PathOp.Union);
      d.body.delete();
    }
    d.sharp.delete();
    return { path, kinds: d.kinds, stroke: st };
  });
}

/** The union of the paths, one boolean op at a time. skia's OpBuilder takes a fast path
 * for an all-union build that trusts each contour's direction, and on even-odd outlines
 * (a simplified ring) it left an overlap empty, so it is not used. Leaves the paths alone. */
function union(paths: Path[]): Path {
  const ck = CK();
  let out = new ck.Path();
  for (const p of paths) {
    if (!out.isEmpty()) out = opInto(out, p, ck.PathOp.Union);
    else {
      out.delete();
      out = simplified(p);
    }
  }
  return out;
}

/** The ported glyph, placed in faceAdvance(advance, s); `advance` is the source's. The
 * caller deletes the path. */
export function drawGlyph(strokes: Stroke[], s: Style, ch = "永", advance = 1000.0): Path {
  if (Math.abs(advance - 1000) >= 1) {
    // centre in the em, draw, then move into the narrower advance
    const dx = (1000 - advance) / 2;
    const moved = strokes.map((st) => ({ ...st, pts: st.pts.map((p): Pt => [p[0] + dx, p[1] + 0]) }));
    const out = drawGlyph(moved, s, ch);
    out.offset((faceAdvance(advance, s) - 1000) / 2, 0);
    return out;
  }
  const drawn = drawnStrokes(strokes, s, ch).map(([, d]) => d);
  let out = union(drawn.map((d) => d.body));
  if (s.corner > 0.5) {
    // round the bodies' corners, as Katagami Round's corner_radius does
    const rounded = cornerRound(out, s.corner);
    out.delete();
    out = rounded;
  }
  const sharp = drawn.map((d) => d.sharp).filter((p) => !p.isEmpty());
  if (sharp.length) {
    // serifs, beaks and hook tips stay as sharp as the Latin draws them
    const all = union([out, ...sharp]);
    out.delete();
    out = all;
  }
  for (const d of drawn) freeDrawn(d);
  return out;
}
