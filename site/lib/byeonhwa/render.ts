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
const RING_ROOM = 0.15; // stems: the least a ring keeps clear of the strokes above and below it
const RING_FILL = 0.88; // the most of its bounding box a ring's median fills
const RING_SQUASH = 0.15; // the most of its height a ring gives up to keep its room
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
  ming_ear?: number; // Ming's head ear past the stem, share of its reach; 0 draws none. Default 1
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

/** How far an input sits toward Ming: 0 for an even stroke (bar as heavy as the stem, as
 * Gothic draws it), 1 for a hairline bar (Ming's is about 0.3 of its stem). Ming's details
 * (a hook's kick, a 捺's swell, the uroko) are drawn in this share. */
export function mingness(s: Style): number {
  const h = styleWidth(s, 0), v = styleWidth(s, 90);
  return Math.min(1, Math.max(0, (0.95 - h / Math.max(v, 1e-6)) / 0.6));
}

/** A kana's straight strokes: one width for every direction, the bar's or three quarters of
 * the stem's, whichever is heavier, so a high-contrast input's kana keep a brush's weight. */
export function kanaWidth(s: Style): number {
  return Math.max(styleWidth(s, 0), 0.75 * styleWidth(s, 90));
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
  // the CJK vertical against the Latin l: Noto's sans pairing (0.86) for an even input, and
  // toward 0.99 for a high-contrast one, as Ming's verticals run 0.95 to 1.03 of the stem
  // beside a hairline bar (Hiragino Mincho, Songti); otherwise a serif input's CJK is 15 to
  // 25% lighter than its Latin text
  const contrastShare = Math.min(1, Math.max(0, (0.95 - m.contrast_straight) / 0.6));
  const wv = m.stem * ((cjk.v / src.stem) + (0.99 - cjk.v / src.stem) * contrastShare);
  const wh = (cjk.h * m.bar) / src.bar;
  const wdl = (cjk.dl * m.diag_down_left) / src.diag_down_left;
  const wdr = (cjk.dr * m.diag_down_right) / src.diag_down_right;
  const widths: [number, number][] = [[0.0, wh], [m.diag_down_left_angle, wdl], [90.0, wv], [m.diag_down_right_angle, wdr], [180.0, wh]];
  const n_t = (m.superellipse_upper + m.superellipse_lower) / 2;
  const n_s = (src.superellipse_upper + src.superellipse_lower) / 2;
  // the face: Noto pairs its CJK with its Latin; keep that pairing through the cap height
  // and x-height, three parts caps to one part x-height so a short x-height (Garamond's)
  // does not shrink the CJK, and narrow or widen it by the Latin's side bearings (o's)
  // held within a few percent of Noto's face, which fills 0.87 to 0.92 of the em as every
  // professional CJK face does: a Latin with small capitals (EB Garamond's) shrank its CJK to
  // 0.73 of the em, where families adapt the Latin to the CJK instead
  const sy = Math.min(1.03, Math.max(0.96, (CAP_WEIGHT * m.cap) / src.cap + ((1 - CAP_WEIGHT) * m.xheight) / src.xheight));
  const sx = Math.min(1.05, Math.max(0.93, (sy * (1 - m.o_sidebearings)) / (1 - src.o_sidebearings)));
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
    // the i's dot sets a dot's shape and, scaled, its size, but no CJK face draws a dot
    // narrower than 0.85 of its stem or wider than 1.1 (Ming top dots 0.95 to 1.10, side
    // dots 0.85 to 0.92, Gothic 0.81 to 0.97): a small i dot (EB Garamond's) would leave
    // 小's and 火's dots as specks, and Playfair Display's ball drew 道's as balls
    dot_width: Math.min(1.1 * wv, Math.max(0.85 * wv, (cjk.dot_width * (iDotSize * m.stem)) / (srcDotSize * src.stem))),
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

/** The convex hull of some points, counter-clockwise (Andrew's monotone chain). */
function convexHull(pts: Pt[]): Pt[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], last(lower), q) <= 0) lower.pop();
    lower.push(q);
  }
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], last(upper), q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** A polygon with its corners rounded as a pen rounds them: corner i is cut back r[i] along
 * both its edges (half of either at most) and joined by a quadratic through the corner, in
 * lines, since PathOps and the corner rounding misread conics. An r of 0 keeps the corner. */
function roundedPoly(pts: Pt[], r: number[], steps = 6): Pt[] {
  const n = pts.length, out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const P = pts[i], A = pts[(i + n - 1) % n], B = pts[(i + 1) % n];
    const d = Math.min(r[i], dist(A, P) / 2, dist(B, P) / 2);
    if (!(d > 0.05)) {
      out.push(P);
      continue;
    }
    const p0 = add(P, mul(unit(sub(A, P)), d)), p2 = add(P, mul(unit(sub(B, P)), d));
    for (let j = 0; j <= steps; j++) {
      const t = j / steps;
      out.push([(1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * P[0] + t * t * p2[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * P[1] + t * t * p2[1]]);
    }
  }
  return out;
}

/** skia's boolean op. It can fail on near-degenerate input, so it is tried again with b
 * moved by a hundredth of a unit, then with a simplified and b moved by a tenth, then with
 * a rebuilt on an eighth-unit grid, which drops the slivers skia cannot order; a is kept as
 * it was if all fail. A union that does not reach as far as both of its paths has failed
 * too: skia can return one path whole (势's 撇 lost its body to its tail's end piece).
 * Returns a new path and leaves a and b alone. */
function op(a: Path, b: Path, kind: PathOp): Path {
  const ck = CK();
  const reach = (out: Path): boolean => {
    if (kind !== ck.PathOp.Union) return true;
    const o = out.computeTightBounds();
    return [a, b].every((p) => {
      if (p.isEmpty()) return true;
      const q = p.computeTightBounds();
      return q[0] >= o[0] - 0.5 && q[1] >= o[1] - 0.5 && q[2] <= o[2] + 0.5 && q[3] <= o[3] + 0.5;
    });
  };
  const attempt = (aa: Path, dx: number, dy: number): Path | null => {
    let bb = b;
    if (dx) {
      bb = b.copy();
      bb.offset(dx, dy);
    }
    const out = ck.Path.MakeFromOp(aa, bb, kind);
    if (bb !== b) bb.delete();
    if (out && !reach(out)) {
      out.delete();
      return null;
    }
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
/** Whether two paths share any area. */
function Path_intersects(a: Path, b: Path): boolean {
  const x = op(a, b, CK().PathOp.Intersect);
  const any = !x.isEmpty();
  x.delete();
  return any;
}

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
/** Each contour's bounds, [x0, y0, x1, y1], read from its points. */
function contourBounds(p: Path): number[][] {
  const ck = CK(), cmds = p.toCmds(), out: number[][] = [];
  let b: number[] | null = null;
  const take = (x: number, y: number) => {
    if (!b) b = [x, y, x, y];
    else b = [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)];
  };
  for (let i = 0; i < cmds.length; ) {
    const v = cmds[i++];
    if (v === ck.MOVE_VERB && b) {
      out.push(b);
      b = null;
    }
    const n = v === ck.MOVE_VERB || v === ck.LINE_VERB ? 1 : v === ck.QUAD_VERB || v === ck.CONIC_VERB ? 2 : v === ck.CUBIC_VERB ? 3 : 0;
    for (let j = 0; j < n; j++, i += 2) take(cmds[i], cmds[i + 1]);
    if (v === ck.CONIC_VERB) i++;
  }
  if (b) out.push(b);
  return out;
}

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

/** The radius of the circle through three points: Infinity when they are in a line. */
function circumradius(a: Pt, b: Pt, c: Pt): number {
  const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return area2 > 1e-9 ? (dist(a, b) * dist(b, c) * dist(a, c)) / (2 * area2) : Infinity;
}

/** Signed turn in degrees from direction a to direction b. */
function turn(a: Pt, b: Pt): number {
  return degrees(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
}

function unit(v: Pt): Pt {
  const n = Math.hypot(v[0], v[1]);
  return n > 1e-9 ? [v[0] / n, v[1] / n] : [1.0, 0.0];
}

export const SNAP_ROUND = 0.35; // source stems: the least radius on which a median turns round, read ROUND_BEND stems each way

/** A skeleton cuts every corner with a short slanted segment: put the corner back where
 * the two strokes' lines meet. Where the median turns round (风's U under its hook, on 0.41
 * stems), every segment is short, and snapping them one by one ran the turn to a point that
 * the corner's miter drew as a keel below the source's curve. A turn whose median, read
 * ROUND_BEND stems each way, runs on a radius of SNAP_ROUND stems or more stays round: thinning
 * turns a sharp corner's median on 0.2 to 0.3 stems (口's, 幺's 撇折). */
function snap(pts0: Pt[], closed: boolean, short: number): Pt[] {
  const pts: Pt[] = pts0.map((p) => [p[0], p[1]]);
  const sl0 = runLengths(pts0), w = ROUND_BEND * SOURCE_STEM;
  const round = (P: Pt): boolean => {
    if (closed) return false;
    const s = along(P, pts0)[1];
    if (s < w || last(sl0) - s < w) return false;
    return circumradius(at(pts0, sl0, s - w), at(pts0, sl0, s), at(pts0, sl0, s + w)) >= SNAP_ROUND * SOURCE_STEM;
  };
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
        if (round(b) && round(c)) continue;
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

/** Thinning rounds a written turn (女's 撇点, 辶's bend into its sweep) over several short
 * segments, each under split's corner angle, so the turn is drawn as a curve too tight for
 * the stroke's width: its inside folds over and its outside goes flat. Where the lines coming
 * in and going out, each read between 0.45 and 1.1 stems from a vertex, turn 50 to 140
 * degrees and cross within 0.6 of a stem of it, the bend between them becomes the point
 * where they cross, as Ming turns a stroke there. A turn of 90 degrees or more on a radius
 * of ROUND_BEND source stems or more is one the source draws round (乙's foot, 戈's hook),
 * and no reading inside it is sharpened: thinning turns a sharp corner's median within 0.3
 * stems, and a miter on a round turn would reach out past the source's curve. */
export const ROUND_BEND = 0.4; // source stems: a median turning 90 degrees or more on this radius is the source's curve

function sharpen(pts0: Pt[], stem: number): Pt[] {
  let pts = pts0;
  const r = 0.45 * stem;
  for (let pass = 0; pass < 4; pass++) {
    const sl = runLengths(pts), L = last(sl);
    const found: { turn: number; i: number; X: Pt; a: number; b: number }[] = [];
    const round: [number, number][] = []; // the stretches of the source's round turns
    for (let i = 1; i + 1 < pts.length; i++) {
      if (sl[i] < 2.5 * r || L - sl[i] < 2.5 * r) continue;
      const A0 = at(pts, sl, sl[i] - 2.5 * r), A1 = at(pts, sl, sl[i] - r);
      const B1 = at(pts, sl, sl[i] + r), B0 = at(pts, sl, sl[i] + 2.5 * r);
      const u = unit(sub(A1, A0)), v = unit(sub(B0, B1));
      const t = Math.abs(turn(u, v));
      if (t < 50 || t > 172) continue; // up to a 撇折 turning back (幺's), which thinning curls
      const den = u[0] * v[1] - u[1] * v[0];
      if (Math.abs(den) < 1e-6) continue;
      const k = ((B1[0] - A1[0]) * v[1] - (B1[1] - A1[1]) * v[0]) / den;
      const X = add(A1, mul(u, k));
      if (k < 0 || dist(X, pts[i]) > 0.6 * stem) continue;
      // the radius the median turns on, from how far outside it its lines cross: a sharp
      // corner's lines cross on the median itself
      if (t >= 90 && dist(X, foot(X, pts)) / (1 / Math.cos((t * Math.PI) / 360) - 1) >= ROUND_BEND * SOURCE_STEM) {
        round.push([sl[i] - 2.5 * r, sl[i] + 2.5 * r]);
        continue;
      }
      found.push({ turn: t, i, X, a: sl[i] - r, b: sl[i] + r });
    }
    let best: (typeof found)[number] | null = null;
    for (const f of found) {
      if (round.some(([lo, hi]) => lo <= sl[f.i] && sl[f.i] <= hi)) continue; // read inside a round turn
      if (!best || f.turn > best.turn) best = f;
    }
    if (!best) break;
    const b = best;
    const before = pts.filter((_, n) => sl[n] < b.a), after = pts.filter((_, n) => sl[n] > b.b);
    pts = distinct([...before, at(pts, sl, b.a), b.X, at(pts, sl, b.b), ...after]);
  }
  return pts;
}

/** The polyline without a point repeated in place: a turn read across a zero step is none,
 * and a corner whose point came twice was drawn as a tight curve. */
function distinct(pts: Pt[]): Pt[] {
  return pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.01);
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

/** The widths along a dense centre line, each averaged with its neighbours' (a Gaussian of
 * spread `sig` units, out to two spreads or to the nearer end, so the ends keep theirs). */
function eased(c: Pt[], w: number[], sig: number): number[] {
  const sl = runLengths(c), L = last(sl);
  return w.map((wj, j) => {
    const h = Math.min(2 * sig, sl[j], L - sl[j]);
    if (h <= 0) return wj;
    let num = 0, den = 0;
    for (let q = 0; q < c.length; q++) {
      const d = sl[q] - sl[j];
      if (Math.abs(d) > h) continue;
      const g = Math.exp(-(d * d) / (2 * sig * sig));
      num += g * w[q];
      den += g;
    }
    return num / den;
  });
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
  // the corner sits on the stem's line, as deep as the median goes along it. Where a falling
  // stem's arm turns back left, it sits no lower than the median goes: read along a stem that
  // leans the way its arm runs (力, 马), depth gains the arm's run sideways and sinks the heel
  // below the source's underside
  const p0 = at(q, sl, back + 30.0);
  const i = searchsorted(sl, back + 30.0);
  let depth = -Infinity, low = -Infinity;
  for (const x of q.slice(0, i + 1)) {
    depth = Math.max(depth, dot(sub(x, p0), a));
    low = Math.max(low, (x[1] - p0[1]) / a[1]);
  }
  if (a[1] < -0.7 && !rising(b)) depth = Math.min(depth, low);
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
export const HOOK_ROUND = 0.5; // strokes: how much rounder than half a stroke a sans hook's outer corner turns
export const TAPER_REACH = 1.5; // stems: how far a stroke leaving another sideways widens back to full
export const ACUTE_SHARE = 0.7; // of the stroke it leaves: the widest a stroke leaving another alongside starts
export const ACUTE_REACH = 4.0; // stems: how far that stroke widens back to full
export const CLIP_SLANT = 15.0; // degrees from upright: the least a stroke leans for an upright to hang from it
export const END_GAP = 0.3; // source stems: the least gap a free end keeps from a stroke the source stops it short of
const END_SMOOTH = 0.25; // stems: the radius that rounds the inner corners of the cut along a stroke an end stops short of
export const LANDED = 0.4; // source stems: a free end this near its own stroke's median, clear of END_APART, runs into it in the source
export const END_APART = 0.5; // source stems: a free end this far from another stroke's median stops short of it in the source
export const APART_LEAST = 0.2; // source stems: two facing free ends at least this far apart are two strokes with a gap between

/** A hook as a wedge: from the stem's outer corner, rounded about C, its underside runs
 * to the tip; its top leaves the stem's inner edge up to HOOK_ROOT strokes above C and bows
 * into the tip. The tip is cut like the Latin j's tail and as thick as it, scaled. Also
 * returns the stem's corner outside a round turn, which the stem gives up, or null. */
function hookWedge(C: Pt, Tin: Pt, a: Pt, w: number, s: Style, kind = "竖钩"): [Pt[], Pt[] | null] {
  // a Ming-like input draws Ming's hook (Hiragino Mincho's 了): its top leaves the stem low
  // and runs out level, never dipping, and its underside sweeps level from the stem's rounded
  // heel before it rises to the tip. A sans input keeps Noto's deep throat and straight
  // underside
  const m = mingness(s);
  // Ming's rising hook is a short spike off the stroke (Hiragino Mincho's 心, 七 and 儿, about
  // 1.5 stems), where Noto's 心 rises 240 units before it hooks: it shortens in the share the
  // input is Ming-like
  const L0 = dist(C, Tin), spike = 1.5 * s.stem;
  const T0 = RISING.includes(kind) && m > 0 && L0 > spike ? add(C, mul(sub(Tin, C), (L0 * (1 - m) + spike * m) / L0)) : Tin;
  const n0 = unit(sub(sub(T0, C), mul(a, dot(sub(T0, C), a))));
  const L = dist(C, T0);
  const dips = dot(sub(T0, C), a) > 0; // the tip sits below the corner
  const T = dips ? add(mul(T0, 1 - m), mul(add(C, mul(n0, L)), m)) : T0;
  const b = unit(sub(T, C));
  const n = unit(sub(b, mul(a, dot(b, a)))); // across the stem, toward the hook
  const h = Math.min(0.9 * w + 0.2 * L, HOOK_ROOT * w) * (1 - 0.6 * m); // a long arm (月's) does not heap its root higher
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
  const ctl = add(mid, mul(sub(add(C, mul(n, w / 2)), mid), HOOK_THROAT * (1 - 0.7 * m)));
  const quad = (p: Pt, q: Pt, c: Pt, k = 12) =>
    linspace(0, 1, k).map((u): Pt => [(1 - u) ** 2 * p[0] + 2 * (1 - u) * u * c[0] + u * u * q[0], (1 - u) ** 2 * p[1] + 2 * (1 - u) * u * c[1] + u * u * q[1]]);
  const throat = quad(inner, top, ctl);
  // the outer corner turns on a quarter circle, as the source's does, so the hook's root is
  // as heavy as the source's and no heavier (月's 横折钩). Noto's sans hook turns down and
  // back on a radius of about a stroke (用's, 也's, 小's): a corner as round as half a stroke
  // left the root a square block heavier than the source's, so a sans input's hook turns
  // HOOK_ROUND of a stroke wider, and the stem's own corner outside that turn goes (the
  // trim). A Ming-like input's hook, a rising hook and a serif roof's 横钩 stay sharp
  const rho = RISING.includes(kind) || kind === "横钩" ? 0 : HOOK_ROUND * w * Math.max(0, 1 - 2 * m);
  const Cr = add(C, add(mul(a, -rho), mul(n, rho)));
  const arc = linspace(Math.PI / 2, 0, 7 + Math.round(rho / 8)).map((f): Pt => add(Cr, mul(add(mul(n, -Math.cos(f)), mul(a, Math.sin(f))), w / 2 + rho)));
  const K = add(C, mul(sub(a, n), w / 2 + 2));
  const trim = rho > 0.1 * w ? [...arc, K] : null;
  // the underside runs from the tip back to the bottom of that arc: straight for a sans, and
  // for a Ming-like input level out of the heel first, so heel, underside and tip are one sweep
  const heel = arc[0];
  const level = add(heel, mul(n, dot(sub(bot, heel), n)));
  const under = quad(bot, heel, add(mul(add(bot, heel), 0.5 * (1 - m)), mul(level, m)));
  return [[...throat, ...under.slice(0, -1), ...arc, sub(edge, mul(a, w + rho))], trim]; // up the stem past the rounded corner
}

/** A dot (点): a short straight stroke, touching at most one other, and no longer than
 * DOT_MAX. It falls to the right like 永's first stroke, or is too short to be anything
 * else, or is 心's left dot: a steep hanzi stroke standing alone that falls left, too short
 * for a 撇 and as wide as a stem in Noto's heavy master. Straight means the chord is at
 * least 0.9 of the length, since thinning can curl a dot's ends. */
function isDot(st: Stroke, pts: Pt[], script = "han"): boolean {
  const ends = st.ends;
  const L = polyLength(pts);
  const joined = ends.filter((e) => e === "joined").length;
  if (ends.includes("junction") || joined > 1 || L > DOT_MAX || (joined && L > 250)) return false;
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
export const DOT_MAX = 460.0; // source units: the longest stroke read as a dot
export const DOT_SPARE = 0.5; // source stems: the most of a long 点 a dot leaves undrawn past each end
export const PEN_LIFT = 0.5; // a Gothic stroke's width where the pen leaves it, at a 撇's tail or a 提's end
export const DOT_SHAPE = 1.7; // the shortest a dot is drawn, in its widths, before it narrows

/** Whether a hook's arm, from its corner to its tip, passes a junction the stroke runs on
 * through (see through()), half a stem or more from the corner. */
function throughArm(st: Stroke, h: Hook, s: Style): boolean {
  const face = faceOf(s), ct = sub(h.T, h.C), L2 = Math.max(dot(ct, ct), 1e-9);
  return (st.via ?? []).some((v) => {
    const V = face(v), t = dot(sub(V, h.C), ct) / L2;
    return t > 0 && t < 1 && dist(V, add(h.C, mul(ct, t))) < 0.5 * s.stem && dist(V, h.C) > 0.5 * s.stem;
  });
}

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
function drawDot(pts: Pt[], s: Style, punct = false, land: [Pt, Pt] | null = null, leaves = false, crosses = false, least = 0,
                 taper: Taper | null = null): Path {
  if (pts[0][1] < last(pts)[1]) pts = reversed(pts); // top first: the heavy end is the lower one
  let c = axis(pts);
  // a Gothic dot is a short straight stroke cut at both ends (Hiragino Sans GB's 小 and 心):
  // a round i dot drew it as a pill, a blob where the pen leaves the paper. Ming's teardrop
  // (round at its heavy end) and a rounded design (Katagami Round) keep the round end
  const [D0, rnd0] = punct ? [s.dot_width_punct, s.dot_round_punct] : [s.dot_width, s.dot_round];
  const rnd = punct ? rnd0 : rnd0 && (mingness(s) >= 0.4 || s.corner > 0.5);
  let sl = runLengths(c);
  let L = last(sl);
  // a dot is a stroke, about twice as long as it is wide (Hiragino Mincho's 丷 and 心): a
  // short one narrows to keep its length, to 0.75 of its width at most, so a heavy style's
  // dot is no ball. A full stop keeps its round
  const D = punct ? D0 : Math.min(D0, Math.max(L / DOT_SHAPE, 0.75 * D0));
  if (punct && !rnd && L < D) {
    // a full stop's median is a stub (．'s and ：'s, 8 units): a square one is a square of its
    // width about the stub's middle. Drawn along the stub, it was a hairline its width tall
    const m: Pt = [(c[0][0] + last(c)[0]) / 2, (c[0][1] + last(c)[1]) / 2];
    const a: Pt = L > 1e-6 ? unit(sub(last(c), c[0])) : [1, 0], b: Pt = [-a[1], a[0]], h = D / 2;
    const sq = new Shape();
    sq.poly([[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]): Pt => add(m, add(mul(a, x), mul(b, y)))));
    return sq.path();
  }
  // a cut Gothic dot runs about twice its width (Hiragino Sans GB's 小): drawn to a round
  // dot's 2.4 widths, 小's dots read as strokes and Vision took 囉's 糸 for another. A long
  // 点 (头's last, 贝's in 费) runs to `least`, or most of its source is left undrawn
  const most = Math.max((rnd || punct ? DOT_LEN : 2.0) * D, punct ? 0 : least);
  // a dot lands only on a stroke at least half as wide as it: a hairline (Katagami Serif's
  // bars) cannot hide a cut end, and the round end stays
  const lands = land !== null && styleWidth(s, degrees(Math.atan2(land[1][1], land[1][0]))) >= D / 2;
  if (L > most && !crosses) {
    // a long 点 (永's first stroke in SC) keeps a dot's length, centred; one that lands on a
    // stroke keeps its heavy end there and gives up its light end. One that another stroke
    // crosses or meets in its middle (厶's 点 and its 提) keeps its whole length, or it stops
    // on that stroke
    const mid = lands ? L - most / 2 : L / 2;
    const keep = c.filter((_, i) => Math.abs(sl[i] - mid) <= most / 2);
    c = [at(c, sl, mid - most / 2), ...keep, at(c, sl, mid + most / 2)];
    sl = runLengths(c);
    L = last(sl);
  }
  if (rnd) {
    // the round end's centre sits half a dot inside the end. A dot that lands on a stroke
    // (善's 丷 on its bar) runs on into it, cut: a round end there is wider than the dot and
    // bulges out of the junction, where the source's dot runs straight in
    const lim = lands ? L : Math.max(L - D / 2, L * 0.4);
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
    // reach into the stroke above it (幺's dot in 糸). A light end joined to a stroke (欧's ⺈
    // off its bar) runs on into it, cut, and the two turn a corner
    const r0 = leaves ? 0 : Math.min((s.dot_taper * D) / 2, 0.5 * last(sl));
    c = [at(c, sl, r0), ...c.filter((_, i) => sl[i] > r0)];
    sl = runLengths(c);
  }
  // a landing dot whose square cut would poke a corner out of the stroke's far side (奥's 丿
  // over its 米) runs on past that stroke's centre line and is cut along it
  const [F, u] = land ?? [null, null];
  const nl: Pt | null = u && [-u[1], u[0]];
  const side = nl && F ? dot(sub(c[0], F), nl) : 0;
  const pokes = (): boolean => {
    const n = mul(nl!, Math.sign(side)), E = last(c), a = unit(sub(E, c[0]));
    const across = Math.max(...[1, -1].map((k) => -dot(sub(add(E, mul([-a[1], a[0]], (k * D) / 2)), F!), n)));
    return across > 0.75 * (styleWidth(s, degrees(Math.atan2(u![1], u![0]))) / 2);
  };
  const clip = lands && Math.abs(side) > D / 2 && pokes();
  if (clip) {
    c = [...c, add(last(c), mul(unit(sub(last(c), c[0])), D))];
    sl = runLengths(c);
  }
  const top = Math.max(last(sl), 1e-9);
  // a dot that leaves another stroke alongside it starts narrower again and widens over the
  // taper's reach (see joins), as a stroke does
  const [tr, reach] = taper ?? [1, 1];
  const w = sl.map((v) => interp(v / top, [0, 0.7, 1], [s.dot_taper * D, D, D]) * interp(v, [0, reach * s.stem], [tr, 1]));
  const sh = new Shape();
  ribbon(sh, c, w);
  if (rnd) {
    // the round end is as wide as the dot there: a short tapered dot is not yet full at its
    // end, and a full circle bulged out of its sides in a notch (满's 两)
    if (!lands) sh.circle(last(c)[0], last(c)[1], last(w) / 2);
    if (!leaves) sh.circle(c[0][0], c[0][1], (s.dot_taper * D) / 2);
  }
  let p = sh.path();
  if (clip) {
    const n = mul(nl!, Math.sign(side)), far = 4 * D + top;
    const half = new Shape();
    half.poly([add(F!, mul(u!, far)), add(F!, mul(u!, -far)), add(add(F!, mul(u!, -far)), mul(n, far)), add(add(F!, mul(u!, far)), mul(n, far))]);
    const hp = half.path();
    const cut = op(p, hp, CK().PathOp.Intersect);
    hp.delete();
    p.delete();
    p = cut;
  }
  const out = simplified(p);
  p.delete();
  return out;
}

export const MITER = 0.75; // widths: an acute corner's miter is cut square to its point this far from the corner
export const VEE_MITER = 0.35; // widths: the same for a V sharper than 40 degrees inside

/** The piece that fills a sharp corner: from the corner to the end of each segment's
 * outer edge and out to where those edges meet, or straight across past a miter of
 * three widths. An acute corner (幺's foot, where two strokes meet at 25 degrees) would
 * run out to a spike two widths long, which the source never draws: its point is cut
 * square to the corner's bisector MITER widths from the corner, and VEE_MITER widths for a
 * V sharper than 40 degrees inside, as Noto blunts it, so its point stays off the stroke
 * beside it (李's 子 under 木, 屋's 厶 beside 尸). A flat corner fills only between the
 * two ends' outer corners. Two square ends that cross start the piece where they cross,
 * so no sliver opens between it and them. */
function miter(Ca: Pt, ua: Pt, wa: number, Cb: Pt, ub: Pt, wb: number, flat = false): Pt[] {
  const left = ua[0] * ub[1] - ua[1] * ub[0] < 0; // a right turn puts the outer side on the left
  const na = mul([-ua[1], ua[0]], left ? 1 : -1);
  const nb = mul([-ub[1], ub[0]], left ? 1 : -1);
  const A = add(Ca, mul(na, wa / 2)), B = add(Cb, mul(nb, wb / 2));
  const den = ua[0] * ub[1] - ua[1] * ub[0];
  const C: Pt = [(Ca[0] + Cb[0]) / 2, (Ca[1] + Cb[1]) / 2];
  // where the two square ends cross on their inner halves
  let X: Pt | null = null;
  const nden = na[0] * nb[1] - na[1] * nb[0];
  if (Math.abs(nden) > 1e-6) {
    const d = sub(Cb, Ca);
    const sa = (d[0] * nb[1] - d[1] * nb[0]) / nden, sb = (d[0] * na[1] - d[1] * na[0]) / nden;
    if (-wa / 2 <= sa && sa <= 0 && -wb / 2 <= sb && sb <= 0) X = add(Ca, mul(na, sa));
  }
  const piece = (...q: Pt[]): Pt[] => [X ?? C, ...q];
  if (flat) return piece(A, B);
  if (Math.abs(den) > 1e-6) {
    const BA = sub(B, A);
    const s_ = (BA[0] * ub[1] - BA[1] * ub[0]) / den;
    const M = add(A, mul(ua, s_));
    // a V sharper than 40 degrees inside (会's 厶) is cut closer to its corner
    const reach = (Math.abs(turn(ua, ub)) < 140 ? MITER : VEE_MITER) * Math.max(wa, wb);
    if (s_ > 0 && dist(M, C) < 3 * Math.max(wa, wb)) {
      if (dist(M, C) <= reach) return piece(A, M, B);
      const bis = unit(sub(M, C));
      const depth = (q: Pt) => dot(sub(q, C), bis);
      if (depth(A) < reach && depth(B) < reach) {
        const A2 = add(A, mul(sub(M, A), (reach - depth(A)) / (depth(M) - depth(A))));
        const B2 = add(B, mul(sub(M, B), (reach - depth(B)) / (depth(M) - depth(B))));
        return piece(A, A2, B2, B);
      }
    }
  }
  return piece(A, B);
}

const SPUR_TIP = 0.25; // source stems: the longest a skeleton's spur into a turn's outer corner runs
const SPUR_TURN = 150.0; // degrees: a median turning more than this at one vertex runs back on itself

/** Thinning runs a median into the outer corner of a turn and back (子's 横撇, 女's 撇点):
 * it reverses there, over SPUR_TURN degrees, beside a segment under SPUR_TIP stems. Read
 * as it stands, that corner turns 180 degrees, which no join draws, and the turn's outer
 * corner is left open. The spur's tip goes, so the corner turns as the stroke does. A
 * short segment at an end is a hook or a flick, and stays. */
function despur(st: Stroke): Stroke {
  if (st.pts.length < 4) return st;
  const pts = st.pts.slice();
  const short = SPUR_TIP * SOURCE_STEM;
  let changed = true;
  while (changed && pts.length >= 4) {
    changed = false;
    const n = pts.length;
    const lo = st.closed ? 0 : 1, hi = st.closed ? n : n - 1;
    for (let i = lo; i < hi; i++) {
      const a = pts[(i - 1 + n) % n], b = pts[i], c = pts[(i + 1) % n];
      if (Math.abs(turn(sub(b, a), sub(c, b))) <= SPUR_TURN) continue;
      const ab = dist(a, b), bc = dist(b, c);
      if (!st.closed && ((ab < short && i - 1 === 0) || (bc < short && i + 1 === n - 1))) continue;
      if (Math.min(ab, bc) < short) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts.length !== st.pts.length ? { ...st, pts } : st;
}

/** How far along q, between from and to, the median runs before it has turned 20 degrees
 * from its heading at from: to when it turns less. */
function cornerAt(q: Pt[], sl: number[], from: number, to: number): number {
  let total = 0;
  for (let i = 1; i + 1 < q.length; i++) {
    if (sl[i] <= from) continue;
    if (sl[i] >= to) break;
    total += Math.abs(turn(sub(q[i], q[i - 1]), sub(q[i + 1], q[i])));
    if (total > 20) return sl[i];
  }
  return to;
}

/** A median bends over its last stretch: into a junction toward the junction's centre,
 * and at a free end toward one corner of the source's slanted cut. A joined end would then
 * be cut across the stroke it meets, and a free end would be classed by the bend. Each end
 * is put back on the line its stroke runs along before it. A free end is straightened only
 * at a stroke's start, where that stroke ran straight and the bend is under 60 degrees:
 * a finish keeps its tail (a 捺's flat foot), and hooks and kana curves keep their bends.
 * Ends are read on strokes 4.5 reaches long and more. With shortJoins, a joined end is read
 * on strokes 3 reaches long: a dot that lands on a bar (帝's 丷) bends back into it, and a
 * sans dot drawn along the bend lands on a foot wider than its stroke. */
function straighten(st: Stroke, reach: number, longJoins = false, shortJoins = false): Stroke {
  if (st.closed || st.pts.length < 3) return st;
  let pts = st.pts;
  const e0 = pts[0], e1 = last(pts);
  const finish = e1[1] < e0[1] - 0.2 * reach ? 1 : e0[1] < e1[1] - 0.2 * reach ? 0 : e1[0] > e0[0] ? 1 : 0;
  for (const k of [0, 1]) {
    let q = k === 0 ? pts : reversed(pts);
    const sl = runLengths(q);
    if (last(sl) < (shortJoins && st.ends[k] !== "free" ? 3 : 4.5) * reach) continue;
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
    // the line is read from r to 2.5 r back, and no farther than where the stroke turns a
    // corner: 量's box sides run 97 units to theirs, and a line read across it slants
    const reachOf = cornerAt(q, sl, r, 2.5 * r);
    if (reachOf < 1.5 * r) continue;
    const a = at(q, sl, r), b = at(q, sl, reachOf);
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
    merged.push({ ...makeStroke([...qa.slice(0, -1), mid, ...qb.slice(1)], false, [a.ends[1 - ki], b.ends[1 - kj]], heavy), via: [...(a.via ?? []), mid, ...(b.via ?? [])] });
  }
  if (!merged.length) return strokes;
  return [...strokes.filter((_, n) => !used.has(n)), ...merged];
}

/** The distance from Q to the polyline q, and how far along q (from q[0]) its foot lies. */
function along(Q: Pt, q: Pt[]): [number, number] {
  let best = Infinity, at_ = 0, run = 0;
  for (let m = 0; m + 1 < q.length; m++) {
    const a = q[m], ab = sub(q[m + 1], a), L = Math.hypot(ab[0], ab[1]);
    const t = Math.min(1, Math.max(0, dot(sub(Q, a), ab) / Math.max(L * L, 1e-9)));
    const d = dist(Q, add(a, mul(ab, t)));
    if (d < best) [best, at_] = [d, run + t * L];
    run += L;
  }
  return [best, at_];
}

/** Whether two polylines cross: a segment of each passes through a segment of the other. */
function polylinesCross(a: Pt[], b: Pt[]): boolean {
  const side = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const [p, q, r, t] = [a[i], a[i + 1], b[j], b[j + 1]];
      if (side(p, q, r) * side(p, q, t) < 0 && side(r, t, p) * side(r, t, q) < 0) return true;
    }
  }
  return false;
}

/** A short stroke's free end that stops within half a stem of another stroke's joined end
 * meets that stroke there (欧's ⺈, whose short 撇 thinning left free at the bar's joined
 * end): it is joined, and corners() reads the two as one written turn where they meet at an
 * angle. So does a dot's at any length: a dot that ends where another stroke starts is a
 * turning stroke's leg (写's 与, 廴's 折 in 健), drawn whole into the turn. */
function meets(strokes: Stroke[]): Stroke[] {
  const joinedEnds: [number, Pt][] = [];
  strokes.forEach((st, j) => {
    if (st.closed || st.pts.length < 2) return;
    if (st.ends[0] === "joined") joinedEnds.push([j, st.pts[0]]);
    if (st.ends[1] === "joined") joinedEnds.push([j, last(st.pts)]);
  });
  return strokes.map((st, i) => {
    if (st.closed || st.pts.length < 2) return st;
    // a dot, or a stroke under four Noto stems: a long stroke's free end is a hook, a tail
    // or a terminal, and joining it would take that away (用's 横折钩, 也)
    const near = polyLength(st.pts) <= 4 * SOURCE_STEM || isDot(st, st.pts);
    const ends = st.ends.slice();
    for (const k of [0, 1]) {
      if (ends[k] !== "free") continue;
      const P = k === 0 ? st.pts[0] : last(st.pts);
      if (near && joinedEnds.some(([j, Q]) => j !== i && dist(P, Q) < 0.5 * SOURCE_STEM)) ends[k] = "joined";
    }
    return ends.some((e, k) => e !== st.ends[k]) ? { ...st, ends } : st;
  });
}

/** A free end inside its own stroke, within LANDED of its median, two stems back from the
 * end or more and clear of the stroke's other end, stops there and lands: it is joined
 * (す's loop, which closes on its own upright). An end inside another stroke stays free:
 * joined there, it ran on into that stroke as a joint and thickened it (音's 撇 under its
 * bar), or closed a counter the source leaves open (额's 夂). This runs after corners(),
 * which reads two joined ends side by side as one turn. */
function landed(strokes: Stroke[]): Stroke[] {
  return strokes.map((st) => {
    if (st.closed || st.pts.length < 2) return st;
    const sl = runLengths(st.pts), L = last(sl);
    const ends = st.ends.map((e, k) => {
      if (e !== "free") return e;
      const P = k === 0 ? st.pts[0] : last(st.pts);
      const q = k === 1 ? st.pts.filter((_, n) => sl[n] < L - 2 * SOURCE_STEM) : st.pts.filter((_, n) => sl[n] > 2 * SOURCE_STEM);
      if (q.length < 2) return e;
      const clear = (st.ends[1 - k] === "free" ? 0.6 : 1.5) * SOURCE_STEM; // from the other end
      const [d, a] = along(P, q);
      const inside = d < LANDED * SOURCE_STEM && (k === 1 ? a > clear && a < polyLength(q) - 0.6 * SOURCE_STEM : a > 0.6 * SOURCE_STEM && a < polyLength(q) - clear);
      return inside ? "joined" : e;
    });
    return ends.some((e, k) => e !== st.ends[k]) ? { ...st, ends } : st;
  });
}

/** A written stroke that turns back sharply (比's and 长's 竖提, 么's 撇折) comes out of
 * thinning as two strokes whose joined ends meet near the turn, each running past the
 * other, so the corner shows a spur and a notch. Two joined ends within 0.8 of a stem, whose strokes leave the corner less than 80 degrees apart, with no third stroke
 * there, are one stroke again, turning at the point where their lines cross, and the corner
 * is mitred as a written turn is. 口's corners meet at 90 degrees and stay apart: Ming runs
 * the upright past the bar there. Two strokes that both run up into the joint start there
 * (ㅅ's legs, which leave one upright head) and stay apart, so the head keeps its height. */
function corners(strokes: Stroke[]): Stroke[] {
  const into = (st: Stroke, k: number): Pt => {
    const rq = k === 1 ? reversed(st.pts) : st.pts;
    const sl = runLengths(rq);
    return unit(sub(rq[0], at(rq, sl, Math.min(1.5 * JOIN_REACH, last(sl)))));
  };
  const endAt = (st: Stroke, k: number) => (k === 0 ? st.pts[0] : last(st.pts));
  const ends: [number, number][] = [];
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    // joined ends only: a junction end is where thinning split strokes at a T or a cross
    // (日's middle bar at its side), which through() reads, and joining two of those runs a
    // stroke across the box
    for (const k of [0, 1]) if (st.ends[k] === "joined") ends.push([i, k]);
  });
  // two legs that both run up into their joint and keep within a third of a stem of each
  // other below it share an upright head (ㅅ's): the leg that reaches farther left (the 撇,
  // written first) keeps it, and the other starts where it leaves the first, x along it
  const headOf = (i: number, ki: number, j: number, kj: number) => {
    const farX = (n: number, k: number) => (k === 0 ? last(strokes[n].pts) : strokes[n].pts[0])[0];
    const [a, ka, b, kb] = farX(i, ki) <= farX(j, kj) ? [i, ki, j, kj] : [j, kj, i, ki];
    const qb = kb === 0 ? strokes[b].pts : reversed(strokes[b].pts); // from the head down its leg
    const sl = runLengths(qb);
    const off = (x: number) => dist(at(qb, sl, x), foot(at(qb, sl, x), strokes[a].pts));
    let x = 0;
    while (x < last(sl) / 2 && off(x) < SOURCE_STEM / 3) x += 4;
    return x > 0 && x < last(sl) / 2 ? { a, ka, b, kb, qb, sl, x } : null;
  };
  const pairs: [number, number, number, number, number][] = [];
  const heads: NonNullable<ReturnType<typeof headOf>>[] = [];
  for (let x = 0; x < ends.length; x++) {
    for (let y = x + 1; y < ends.length; y++) {
      const [i, ki] = ends[x], [j, kj] = ends[y];
      if (i === j) continue;
      const Pi = endAt(strokes[i], ki), Pj = endAt(strokes[j], kj);
      if (dist(Pi, Pj) > 0.8 * SOURCE_STEM) continue;
      const ui = into(strokes[i], ki), uj = into(strokes[j], kj);
      const apart = degrees(Math.acos(Math.max(-1, Math.min(1, dot(ui, uj)))));
      if (apart >= 80) continue;
      const head = ui[1] > 0.3 && uj[1] > 0.3 ? headOf(i, ki, j, kj) : null;
      if (head) {
        heads.push(head);
        continue;
      }
      const mid = mul(add(Pi, Pj), 0.5);
      const crowded = strokes.some((st, n) => n !== i && n !== j && st.pts.length >= 2 && dist(mid, foot(mid, st.pts)) < 0.6 * SOURCE_STEM);
      if (!crowded) pairs.push([apart, i, ki, j, kj]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3] || a[4] - b[4]);
  const used = new Set<number>(), merged: Stroke[] = [];
  // a leg that starts at a head turns no corner elsewhere (ㅆ's inner legs, which meet below)
  const legs = new Set(heads.flatMap((h) => [h.a, h.b]));
  for (const [, i, ki, j, kj] of pairs) {
    if (used.has(i) || used.has(j) || legs.has(i) || legs.has(j)) continue;
    used.add(i);
    used.add(j);
    const a = strokes[i], b = strokes[j];
    const qa = ki === 1 ? a.pts : reversed(a.pts); // runs into the corner
    const qb = kj === 0 ? b.pts : reversed(b.pts); // runs out of it
    // each stroke's last stretch bends toward the other's end, as thinning leaves a joint,
    // and straighten() may have run it on along that bend. Each stroke's line is read from
    // farther back, between 100 and 300 units from the corner (less on a short stroke), and
    // the two lines run straight to where they cross
    const line = (q: Pt[]): [Pt, Pt, Pt[]] | null => {
      const sl = runLengths(q), L = last(sl);
      const d1 = Math.min(100, 0.3 * L), d2 = Math.min(300, 0.8 * L);
      if (d2 - d1 < 40) return null;
      const P1 = at(q, sl, d1), P2 = at(q, sl, d2);
      return [P1, unit(sub(P1, P2)), [P1, ...q.filter((_, n) => sl[n] > d1)]];
    };
    const la = line(reversed(qa)), lb = line(qb);
    if (!la || !lb) {
      used.delete(i);
      used.delete(j);
      continue;
    }
    const [Pa, ua, restA] = la, [Pb, ub, keepB] = lb;
    const keepA = reversed(restA);
    const den = ua[0] * ub[1] - ua[1] * ub[0];
    let C: Pt = mul(add(Pa, Pb), 0.5);
    if (Math.abs(den) > 1e-6) {
      const t = ((Pb[0] - Pa[0]) * ub[1] - (Pb[1] - Pa[1]) * ub[0]) / den;
      const X = add(Pa, mul(ua, t));
      if (t > 0 && dist(X, Pa) < 2 * SOURCE_STEM && dist(X, Pb) < 2 * SOURCE_STEM) C = X;
    }
    const heavy = polyLength(qa) >= polyLength(qb) ? a.heavy : b.heavy;
    merged.push({ ...makeStroke([...keepA, C, ...keepB], false, [a.ends[1 - ki], b.ends[1 - kj]], heavy), via: [...(a.via ?? []), ...(b.via ?? [])] });
  }
  // the head is drawn once, by the leg that keeps it, whose top is then a free end; the other
  // leg starts on its side, joined to it, as Noto's right leg leaves the 撇
  const out = strokes.slice();
  const headed = new Set<number>();
  for (const { a, ka, b, kb, qb, sl, x } of heads) {
    if ([a, b].some((n) => used.has(n) || headed.has(n))) continue;
    const kept = [at(qb, sl, x), ...qb.filter((_, n) => sl[n] > x)];
    const ends = strokes[b].ends.slice();
    ends[kb] = "joined";
    out[b] = { ...strokes[b], pts: kb === 0 ? kept : reversed(kept), ends };
    const endsA = strokes[a].ends.slice();
    endsA[ka] = "free"; // the head's top is where the brush lands, with no stroke beyond it
    out[a] = { ...strokes[a], ends: endsA };
    headed.add(a);
    headed.add(b);
  }
  if (!merged.length && !headed.size) return strokes;
  return [...out.filter((_, n) => !used.has(n)), ...merged];
}

export const FLATTEST = 40.0; // degrees: the least angle a cut end makes with its stroke
export const ENTRY_SPUR = 33.0; // degrees: a stroke's start turning less is the source's slanted entry cut; more, its own curl
export const WOBBLE = 4.5; // face units: a segment whose median strays less than this from its chord is straight
export const BEND_EASE = 0.4; // stems: the spread over which a bend's widths are averaged
export const STRAIGHT_EASE = 0.25; // stems: the same for a stroke that does not bend
export const WARP_TURN = 90.0; // degrees: a curve turning more than this is squared by the face's warp
export const SWEEP_TURN = 30.0; // degrees: a curve turning more than this, and no more than WARP_TURN, is smoothed
export const SWEEP_SMOOTH = 5; // samples either way over which a sweep's headings are averaged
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
  sharp: Path; // serifs, beaks and hook wedges, which corner rounding leaves alone
  kinds: [number | null, string][];
  serifs: Path; // the serifs and beaks alone: the Latin's own shapes, which closing jogs leaves alone
  line: Pt[]; // the line the stroke was drawn along, in the face: its median with curves warped
}

function freeDrawn(d: Drawn) {
  d.body.delete();
  d.sharp.delete();
  d.serifs.delete();
}

/** A ring thinning leaves apart from every other stroke (ㅎ's ㅇ under its bar) has room
 * around it in the source. The port's heavier strokes can close that room, and the ring
 * and the bar fuse into one thick mass. Above its top and below its bottom, the ring keeps
 * RING_ROOM of a stem clear of other ink: it is squashed toward its middle by what it
 * lacks. A stroke with an end on the ring (ㅗ's upright under ㅎ in 홰) is joined to it,
 * and the ring keeps no room from it. A ring that would give up more than RING_SQUASH of
 * its height sits that tight in the source, and stays. Returns the rings that changed. */
function ringRoom(strokes: Stroke[], drawn: Drawn[], s: Style): Map<number, Stroke> {
  const face = faceOf(s), out = new Map<number, Stroke>();
  const want = RING_ROOM * s.stem;
  strokes.forEach((st, i) => {
    if (!st.closed || st.pts.length < 4) return;
    const ys = st.pts.map((p) => p[1]);
    const top = Math.max(...ys), bot = Math.min(...ys), H = top - bot;
    if (H < SOURCE_STEM) return;
    const xs = st.pts.map((p) => p[0]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), xm = (x0 + x1) / 2;
    // a ring, not a box (ㅁ): its median fills under RING_FILL of the box around it (an
    // ellipse fills 0.79, ㅁ's square median 0.95 and more)
    let area = 0;
    st.pts.forEach((p, k) => {
      const q = st.pts[(k + 1) % st.pts.length];
      area += p[0] * q[1] - q[0] * p[1];
    });
    const fill = Math.abs(area) / 2 / Math.max((x1 - x0) * H, 1e-9);
    if (fill > RING_FILL) return;
    const ring = [...st.pts, st.pts[0]];
    const onRing = (o: Stroke) => !o.closed && [0, 1].some((k) => o.ends[k] !== "free" && along(k === 0 ? o.pts[0] : last(o.pts), ring)[0] < 0.5 * SOURCE_STEM);
    const others = drawn.filter((_, j) => j !== i && !onRing(strokes[j])).map((d) => d.body);
    const inOthers = (x: number, y: number) => others.some((b) => b.contains(x, y));
    const mine = drawn[i].body;
    // the room the port leaves beyond the ring's edge at x, going dir (1 up, -1 down), from
    // its median at y: negative where other ink overlaps the ring
    const roomAt = (x: number, y: number, dir: number): number => {
      let e = y;
      for (let n = 0; n < 3 * s.stem && mine.contains(x, e + dir); n++) e += dir;
      if (inOthers(x, e)) {
        let o = 0;
        while (o < s.stem && inOthers(x, e - dir * (o + 1))) o++;
        return -o;
      }
      for (let g = 1; g <= want; g++) if (inOthers(x, e + dir * g)) return g - 1;
      return Infinity;
    };
    const lack = (dir: number): number => {
      let worst = Infinity;
      for (const f of [-0.2, -0.1, 0, 0.1, 0.2]) {
        const xs_ = xm + f * (x1 - x0);
        // the median's crossing of x nearest the ring's top (or bottom)
        let yb = dir > 0 ? -Infinity : Infinity;
        const n = st.pts.length;
        for (let k = 0; k < n; k++) {
          const a = st.pts[k], b = st.pts[(k + 1) % n];
          if ((a[0] - xs_) * (b[0] - xs_) > 0 || a[0] === b[0]) continue;
          const y = a[1] + ((xs_ - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
          yb = dir > 0 ? Math.max(yb, y) : Math.min(yb, y);
        }
        if (!isFinite(yb)) continue;
        const P = face([xs_, yb]);
        worst = Math.min(worst, roomAt(P[0], P[1], dir));
      }
      return isFinite(worst) && worst < want ? (want - worst) / s.sy : 0;
    };
    const dTop = lack(1), dBot = lack(-1);
    if (dTop + dBot <= 0) return;
    if (dTop + dBot > RING_SQUASH * H) return; // a ring that sits that tight in the source too
    const k = (H - dTop - dBot) / H;
    out.set(i, { ...st, kind: st.kind || "ring", pts: st.pts.map((p): Pt => [p[0], bot + dBot + (p[1] - bot) * k]) });
  });
  return out;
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

/** Two free ends that face each other across a short gap (ㅉ's two bars) keep a gap in the
 * port. Heavier strokes, ball terminals and entry serifs ran the bars together and shut the
 * room between the two ㅈ. Each end draws back along its stroke by half of what the gap lacks,
 * so END_GAP of a source stem lies between their inks. Returns the strokes that changed. */
function apart(strokes: Stroke[], drawn: Drawn[], s: Style): Map<number, Stroke> {
  const ck = CK(), face = faceOf(s), out = new Map<number, Stroke>();
  const g = END_GAP * SOURCE_STEM;
  const work = strokes.map((st) => st.pts);
  const free = (i: number, k: number) => !strokes[i].closed && strokes[i].pts.length >= 2 && strokes[i].ends[k] === "free";
  // an end and the way out of it, read over its last half stem
  const endOf = (i: number, k: number): [Pt, Pt] => {
    const q = k === 0 ? strokes[i].pts : reversed(strokes[i].pts);
    const sl = runLengths(q);
    return [q[0], unit(sub(q[0], at(q, sl, Math.min(0.5 * SOURCE_STEM, last(sl)))))];
  };
  const inks = drawn.map((d) => op(d.body, d.sharp, ck.PathOp.Union));
  strokes.forEach((_, i) => {
    for (let j = i + 1; j < strokes.length; j++) {
      for (const ki of [0, 1]) {
        for (const kj of [0, 1]) {
          if (!free(i, ki) || !free(j, kj)) continue;
          const [Pi, ui] = endOf(i, ki), [Pj, uj] = endOf(j, kj);
          const d = dist(Pi, Pj);
          if (d < APART_LEAST * SOURCE_STEM || d > 1.5 * SOURCE_STEM) continue;
          const w = unit(sub(Pj, Pi));
          if (dot(ui, w) < Math.cos(radians(20)) || dot(uj, neg(w)) < Math.cos(radians(20))) continue;
          // the inks' reach toward each other, along the line from end to end, within a
          // stem of it
          const Fi = face(Pi), Fj = face(Pj), a = unit(sub(Fj, Fi)), n: Pt = [-a[1], a[0]], L = dist(Fi, Fj);
          const strip = polyPath([
            add(sub(Fi, mul(a, 1.5 * s.stem)), mul(n, s.stem)), add(add(Fj, mul(a, 1.5 * s.stem)), mul(n, s.stem)),
            sub(add(Fj, mul(a, 1.5 * s.stem)), mul(n, s.stem)), sub(sub(Fi, mul(a, 1.5 * s.stem)), mul(n, s.stem)),
          ]);
          const reach = (ink: Path, sign: number): number | null => {
            const p = op(ink, strip, ck.PathOp.Intersect);
            if (p.isEmpty()) {
              p.delete();
              return null;
            }
            p.transform([a[0], a[1], 0, -a[1], a[0], 0, 0, 0, 1]);
            const [x0, , x1] = p.computeTightBounds();
            p.delete();
            return sign > 0 ? x1 - dot(a, Fi) : dot(a, Fj) - x0;
          };
          const ri = reach(inks[i], 1), rj = reach(inks[j], -1);
          strip.delete();
          if (ri === null || rj === null) continue;
          const gap = L - ri - rj;
          if (gap >= g) continue;
          const need = Math.min((g - gap) / 2 + 1, 0.4 * s.stem);
          for (const [m, k, u] of [[i, ki, ui], [j, kj, uj]] as [number, number, Pt][]) {
            const t = need / Math.max(Math.hypot(u[0] * s.sx, u[1] * s.sy), 1e-6);
            const q = k === 0 ? work[m] : reversed(work[m]);
            const sl = runLengths(q);
            if (last(sl) < 2 * SOURCE_STEM) continue;
            const cut = [at(q, sl, t), ...q.filter((_, x) => sl[x] > t)];
            work[m] = k === 0 ? cut : reversed(cut);
          }
        }
      }
    }
  });
  inks.forEach((p) => p.delete());
  work.forEach((pts, i) => {
    if (pts !== strokes[i].pts) out.set(i, { ...strokes[i], pts });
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
      // a T, not a corner: a third end there runs one of the two straight on (量's box side
      // goes on past its middle bar), and a miter would jut out of that side
      const straightOn = ends.some(([n, Pn, un, jn], c) => c !== a && c !== b && jn && n !== i && n !== j && dist(Pn, Pi) <= 0.6 * s.stem
        && (Math.abs(turn(un, neg(ui))) < 25 || Math.abs(turn(un, neg(uj))) < 25));
      if (straightOn) continue;
      // two ends that both arrive heading down meet in a V below (ㅆ's and ㅉ's inner legs),
      // and thinning ran both medians into its point: a miter would draw a second point under it
      const vee = ui[1] < -0.5 && uj[1] < -0.5;
      const piece = polyPath(miter(Pi, ui, width(i, Pi, ui), Pj, neg(uj), width(j, Pj, uj), vee));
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

/** A taper at a stroke's end: the share of its width it starts at, and over how many
 * stems it widens back to full. */
type Taper = [number, number];

/** For each stroke, the ends where it leaves another stroke alongside it (within 40
 * degrees, as 永's 捺 leaves the vertical) and sticks out of it or would heap up beside it,
 * and the taper it starts with there. A stroke that meets another across it keeps its
 * width. */
function joins(strokes: Stroke[], drawn: Drawn[], s: Style): [Map<number, Map<number, Taper>>, Map<number, Pt[][]>] {
  const bodies = drawn.map((d) => d.body);
  const face = faceOf(s);
  // a closed stroke's median closes: 口's bottom bar can be the segment from its last point
  // back to its first, and a stroke joined there leaves that bar
  const medians = strokes.map((st) => (st.closed ? [...st.pts, st.pts[0]] : st.pts).map(face));
  const out = new Map<number, Map<number, Taper>>();
  const clips = new Map<number, Pt[][]>();
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    const pts = medians[i];
    // a dot is drawn straight from end to end (drawDot), so it leaves a stroke along that
    // line: its median's end bends along the bar it hangs from (⺮'s dots), and read there
    // the dot ran alongside the bar
    const dotted = drawn[i].kinds.some(([, kd]) => kd === "dot");
    for (const k of [0, 1]) {
      let [P, nb] = k === 0 ? [pts[0], dotted ? last(pts) : pts[1]] : [last(pts), dotted ? pts[0] : pts[pts.length - 2]];
      const u = unit(sub(P, nb));
      P = sub(P, mul(u, 2)); // just inside the stroke's own end
      let hit: number[] = [];
      const hits = (Q: Pt) => bodies.flatMap((b, j) => (j !== i && b.contains(Q[0], Q[1]) ? [j] : []));
      hit = hits(P);
      // an end that runs on past a hairline (亻's upright over Playfair's 撇) stands outside
      // the stroke it crossed: walk back along it into that stroke
      for (let t = 2; !hit.length && st.ends[k] !== "free" && t < 1.5 * s.stem; t += 2) {
        const Q = sub(P, mul(u, t));
        hit = hits(Q);
        if (hit.length) P = Q;
      }
      if (!hit.length) continue;
      const alongside = (j: number) => Math.abs(dot(u, nearestHeading(P, [medians[j]]))) >= Math.cos(radians(40));
      // it meets the stroke nearest it across it; one that starts where two cross (木's 撇
      // under its bar, beside its upright) still leaves the one alongside it, and tapers, when
      // it starts along that stroke's length: at that stroke's end (港's upright on 八's head)
      // the two only meet
      const across = !alongside(hit.reduce((b, j) => (dist(P, foot(P, medians[j])) < dist(P, foot(P, medians[b])) ? j : b), hit[0]));
      const withinLength = (j: number) => {
        const a = along(P, medians[j])[1];
        return a > s.stem / 2 && a < polyLength(medians[j]) - s.stem / 2;
      };
      const beside = hit.filter((j) => alongside(j) && (!across || withinLength(j)));
      if (!beside.length) continue;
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
      // a stroke heavier than the one it leaves alongside (Katagami Sans's 撇, 1.14 of its
      // stem, off 木's upright) filled the angle between them into a ball at full width. It
      // starts at ACUTE_SHARE of that stroke's width, read across that stroke's median, and
      // widens over ACUTE_REACH stems. Its own width is read a stem in from its end, past the
      // overlap. A free end that starts inside another stroke (禾's 撇 under its bar) takes it too
      const near = beside.reduce((b, j) => (dist(P, foot(P, medians[j])) < dist(P, foot(P, medians[b])) ? j : b), beside[0]);
      const tj = nearestHeading(P, [medians[near]]);
      const width = (body: Path, Q: Pt, v: Pt) => {
        let t = 0.0;
        while (t < 400 && body.contains(Q[0] + v[0] * t, Q[1] + v[1] * t)) t += 2.0;
        return t;
      };
      // a dot widens from its light end to full width at 0.7 of its length (drawDot), and
      // is read there: a stem in, 木's right 点 is still narrow, and at full width it heaped
      // into a ball beside the upright
      const run0 = k === 0 ? pts : reversed(pts);
      const F = foot(P, medians[near]), m: Pt = [-tj[1], tj[0]];
      const Pin = dotted ? at(run0, runLengths(run0), 0.7 * polyLength(run0)) : sub(P, mul(u, s.stem));
      const wOther = width(bodies[near], F, m) + width(bodies[near], F, neg(m));
      const acute = (ACUTE_SHARE * wOther) / Math.max(width(bodies[i], Pin, n) + width(bodies[i], Pin, neg(n)), 1);
      if (r >= 0.95 && acute < 0.95) {
        if (!out.has(i)) out.set(i, new Map());
        out.get(i)!.set(k, [Math.max(0.3, acute), ACUTE_REACH]);
        continue;
      }
      if (across || st.ends[k] === "free") continue;
      const upright = Math.abs(u[0]) < Math.sin(radians(25));
      if (r < 0.95 && upright && Math.abs(tj[0]) >= Math.sin(radians(CLIP_SLANT))) {
        // an upright hanging from a 撇 (亻, 彳) keeps its full width, as Ming draws it, and
        // stops at the 撇's centre line, cut along it: the 撇 covers everything below that
        // line, so the upright neither pinches nor shows above the 撇, even when it is
        // wider than a hairline 撇 (Playfair Display)
        const far = foot(P, medians[near]);
        const t = dot(tj, u) < 0 ? neg(tj) : tj;
        const side: Pt = [-t[1], t[0]];
        const away = dot(side, u) > 0 ? side : neg(side);
        const R = 3 * s.stem;
        if (!clips.has(i)) clips.set(i, []);
        clips.get(i)!.push([sub(far, mul(t, R)), add(far, mul(t, R)), add(add(far, mul(t, R)), mul(away, R)), add(sub(far, mul(t, R)), mul(away, R))]);
      } else if (r < 0.95) {
        if (!out.has(i)) out.set(i, new Map());
        // an upright that runs into an upright alongside it (配's 酉, whose left leg curls into
        // its side) tapers over ACUTE_REACH: over TAPER_REACH it heaped into a ball there
        out.get(i)!.set(k, [Math.max(0.3, r), upright ? ACUTE_REACH : TAPER_REACH]);
      }
    }
  });
  return [out, clips];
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

type Extra = { kind: "circle"; c: Pt; r: number } | { kind: "poly" | "serif"; pts: Pt[] };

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
function drawStroke(st: Stroke, s: Style, script = "han", punct = false, taper: Map<number, Taper> | null = null,
                    clear: Path | null = null, butted: Set<number> | null = null, crosses = false, landOn: ([Pt, Pt] | null)[] | null = null): Drawn {
  const ck = CK();
  const [cx, cy] = CENTER;
  let pts: Pt[] = st.pts.map(faceOf(s));
  // a dot is read on the source's own strokes, so one stroke is a dot in every input or in
  // none: read on the face, EB Garamond's smaller face made 小's side strokes dots, drawn at
  // a dot's length, where Katagami Serif drew them as strokes
  if (st.kind === "dot" || (!st.closed && isDot(st, st.pts, script))) {
    const low = st.pts[0][1] < last(st.pts)[1] ? 0 : 1; // the heavy end is the lower one
    const joins = (k: number) => !st.closed && st.ends[k] !== "free";
    // a dot lands on a stroke's length (善's 丷 on its bar); at a stroke's end the two meet
    // at a corner, which the round end fills
    const on = landOn?.[low] ?? null;
    const face = faceOf(s);
    const land: [Pt, Pt] | null = joins(low) && on ? [face(on[0]), unit(sub(face(add(on[0], on[1])), face(on[0])))] : null;
    // a dot is drawn to within DOT_SPARE source stems of each end of its source
    const Ls = polyLength(st.pts);
    const least = Ls > 0 ? (Math.max(0, Ls - 2 * DOT_SPARE * SOURCE_STEM) * polyLength(pts)) / Ls : 0;
    return { body: drawDot(pts, s, punct, land, joins(1 - low), crosses, least, taper?.get(1 - low) ?? null), sharp: new ck.Path(), kinds: [[null, "dot"]], serifs: new ck.Path(), line: pts };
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
        // a hook's arm is a free end: one that runs on through a junction (ㅂ's right stem past
        // its middle bar, which through() ran on into the loop below) is a turning stroke's leg
        if (found && throughArm(st, found[1], s)) continue;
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
          continue;
        }
        // the same cut's lower corner can pull the end the other way, steeper, over two or
        // three points (亻's 撇: 40 units turning 28 degrees down): read over its last 0.6
        // stem, a down-left stroke whose end turns 15 to 75 degrees toward plumb loses that
        // stretch, or the point keeps a bulb. A 撇 never curls that way of its own
        const q = k === 0 ? pts : reversed(pts);
        const sl = runLengths(q);
        const reach = 0.6 * SOURCE_STEM;
        let j = 0;
        while (j + 1 < q.length && sl[j + 1] <= reach) j++; // the last point within the reach
        if (j > 0 && sl[j] > 0.4 * reach && j + 1 < q.length && sl[sl.length - 1] > 3 * reach) {
          const back = at(q, sl, sl[j] + 60);
          const dd = unit(sub(q[j], back)), spur = unit(sub(q[0], q[j]));
          const steer = Math.abs(turn(dd, spur));
          // a falling end, left or right, whose last stretch turns steeper (亻's 撇, 女's 撇点)
          const steeper = Math.abs(dd[0]) > 0.2 && dd[1] < -0.2 && 15 < steer && steer < 75 && Math.abs(spur[0]) < Math.abs(dd[0]) && spur[1] < dd[1];
          // a hanzi stroke rising to its last end (比's 竖弯钩, a 提) that curls back there:
          // the curl is the source's cut, and kept it leaves a knob on the end
          const rising = script === "han" && k !== upper && dd[1] > 0.3 && 20 < steer && steer < 75;
          // a level stroke whose end bends down there (림's and よ's bars) reaches into the
          // lower corner of the source's square cut, and kept it drew the end as an arrowhead
          const droops = Math.abs(dd[1]) < Math.sin(radians(20)) && 20 < steer && steer < 75 && spur[1] < dd[1];
          // and a Hangul bar whose end bends up (땃's ㄷ) reaches into its upper corner. A kana
          // stroke's upturn is its own (こ's lower stroke)
          const lifts = script === "hangul" && Math.abs(dd[1]) < Math.sin(radians(20)) && 20 < steer && steer < 75 && spur[1] > dd[1];
          if (steeper || rising || droops || lifts) {
            const kept = q.slice(j);
            pts = k === 0 ? kept : reversed(kept);
            continue;
          }
        }
        if (short && k === upper && 20 < tt && tt < ENTRY_SPUR) {
          const end = add(p1, mul(d, Math.max(dot(sub(e, p1), d), 0.0)));
          pts = k === 0 ? [end, ...pts.slice(1)] : [...pts.slice(0, -1), end];
        }
      }
    }
  }
  if (!st.closed && (script === "han" || script === "hangul")) pts = sharpen(pts, s.stem);
  pts = snap(pts, st.closed, 0.75 * s.stem);
  pts = distinct(pts);
  let [segs, turns, loop] = split(pts, st.closed, 38.0, 0.45 * s.stem);
  // a ring squashed to keep its room (see ringRoom) turns harder at its sides: it stays a ring
  if (st.kind === "ring" && st.closed && !loop) [segs, turns] = [[pts], [null]];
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
    // a sweep (ㅅ's legs, a 撇) keeps its line: squared, its middle bowed toward the stroke it
    // leaves and filled the angle between them. A bowl or a hook takes the face's squareness
    const bent = totalTurn(c) > WARP_TURN || loop;
    // a Myungjo ㅇ is a round ring: a Ming-like input's squared o would square it into lumps
    if (bent) c = warp(c, loop && script === "hangul" ? square * (1 - mingness(s)) : square, loop);
    // a sweep's headings are smoothed, not squared: thinning curls its last few points (a
    // 捺's foot), and its end, cut across the heading they give, stood askew to its body
    else if (totalTurn(c) > SWEEP_TURN) c = warp(c, 0, loop, SWEEP_SMOOTH);
    curves.push(c);
    bends.push(totalTurn(c) > 60 || loop);
  }
  let length = 0;
  for (const c of curves) length += polyLength(c);
  // kana take one brush width on their straight strokes, never the Latin's thin bar: even a
  // Ming kana's horizontals are two to four times its kanji hairline (Hiragino Mincho ニ 48 to
  // 55 against 一's 23), and their curves swell no thinner than that
  const kana = script === "kana" ? kanaWidth(s) : 0;
  // a broad nib draws a Latin "/" thin, and a Ming-like input measures v's and w's hairline
  // there, but Ming holds its 撇 and 提 near its stem (Hiragino Mincho's 撇 0.87 to 0.95 of
  // 十's upright at the head): only a level stroke keeps the hairline. In the share an input
  // is Ming-like, a stroke slanting t degrees runs toward 0.9 of the stem by 35 degrees
  const brush = script === "han" ? mingness(s) : 0, brushH = script === "hangul" ? mingness(s) : 0;
  const bar = styleWidth(s, 0), stemW = styleWidth(s, 90);
  const toward = (a: number, w: number) => {
    if (brush <= 0) return w;
    const t = Math.min(1, Math.abs(Math.sin(radians(a))) / Math.sin(radians(35))) ** 2;
    const target = bar + (0.9 * stemW - bar) * t;
    return target > w ? w + (target - w) * brush : w;
  };
  const widths: number[][] = curves.map((c, i) => {
    const fn = bends[i] ? curveWidth : styleWidth;
    return gradient(c).map(([x, y]) => {
      const a = degrees(Math.atan2(y, x));
      // Hangul bars hold about half the stem in a serif (AppleMyungjo's, against kanji's
      // 0.29), so ㅊ's and ㅎ's top bars stay in a small size. 0.42 keeps a heavy input's
      // Korean within professional gray (1.10 to 1.21 of its Latin)
      // and a Myungjo ㅇ is a nearly even ring (AppleMyungjo's), where the Latin o's contrast
      // drew a hairline top: a loop runs toward 0.62 of the stem in the Ming share
      const ring = script === "hangul" && loop ? (fn(s, a) + (0.62 * stemW - fn(s, a)) * brushH) : fn(s, a);
      const w = script === "hangul" ? Math.max(ring, 0.42 * stemW) : toward(a, fn(s, a));
      return kana ? (bends[i] ? Math.max(w, 0.85 * kana) : kana) : w;
    });
  });
  // a stroke that does not bend takes a new width at each vertex where its angle changes:
  // its widths ease over STRAIGHT_EASE stems
  if (!loop) curves.forEach((c, i) => !bends[i] && (widths[i] = eased(c, widths[i], STRAIGHT_EASE * s.stem)));
  const kinds: [number | null, string][] = [];
  const scaleEnd = (i: number, k: number, ramp: number[]) => {
    const r = k === 0 ? ramp : reversed(ramp);
    widths[i] = widths[i].map((w, j) => w * r[j]);
  };
  // thins end k to share of its width, back to full over ramp, across every segment the ramp
  // reaches: thinning curls a 撇's last 40 units, and that curl alone is shorter than it
  const taperBack = (k: number, share: number, ramp: number) => {
    let before = 0;
    for (let j = 0; j < curves.length && before < ramp; j++) {
      const i = k === 0 ? j : curves.length - 1 - j;
      const sl = runLengths(k === 0 ? curves[i] : reversed(curves[i]));
      scaleEnd(i, k, sl.map((x) => interp(before + x, [0, ramp], [share, 1.0])));
      before += last(sl);
    }
  };
  // a Ming-like input swells a 捺 and tapers a 撇 as a brush does, in the share it is
  // Ming-like (measured on Hiragino Mincho and Songti, in stems of the stroke's own width):
  // a 捺 runs 0.72 at its head, 1.0 at its middle and 1.22 over its foot; a 撇 holds its
  // head, thins to 0.82 by 70% of its length and to 0.35 at its point. A sans stays even
  const ming = mingness(s);
  let brushed = false; // a 捺's or 撇's profile is drawn
  if (ming > 0 && script === "han" && !st.closed && hooks.size === 0 && curves.length <= 2) {
    const e0 = curves[0][0], e1 = last(last(curves));
    const upFirst = e0[1] >= e1[1];
    const [top, low] = upFirst ? [e0, e1] : [e1, e0];
    const lowFree = st.ends[upFirst ? 1 : 0] === "free";
    const d = sub(low, top), L = Math.hypot(d[0], d[1]);
    let turnAll = 0;
    for (const c of curves) turnAll += totalTurn(c);
    // the stroke falls from its head: 你's ⺈ runs level, then turns down into its leg, and is
    // a 横折 whose ends alone sit as a 捺's do
    const head = upFirst ? curves[0] : reversed(last(curves));
    const hd = sub(last(head), head[0]), hl = Math.max(Math.hypot(hd[0], hd[1]), 1e-9);
    const falls = hd[1] < -0.3 * hl;
    const na = falls && d[0] > 0.35 * L && d[1] < -0.35 * L && lowFree && length > 3 * s.stem && turnAll < 70;
    const pie = falls && d[0] < -0.3 * L && d[1] < -0.3 * L && lowFree && length > 2.5 * s.stem;
    if (na || pie) {
      brushed = true;
      const prof = (t: number) =>
        na
          ? t < 0.5 ? 0.72 + (1.0 - 0.72) * (t / 0.5) : t < 0.9 ? 1.0 + (1.22 - 1.0) * ((t - 0.5) / 0.4) : 1.22
          : t < 0.15 ? 1.0 : t < 0.7 ? 1.0 + (0.82 - 1.0) * ((t - 0.15) / 0.55) : 0.82 + (0.35 - 0.82) * ((t - 0.7) / 0.3);
      let before = 0;
      curves.forEach((c, i) => {
        const sl = runLengths(c);
        widths[i] = widths[i].map((w, j) => {
          const along = (before + sl[j]) / length; // from the curves' first point
          const t = upFirst ? along : 1 - along;
          return w * (1 + (prof(t) - 1) * ming);
        });
        before += last(sl);
      });
    }
  }
  // a flat 捺 (辶's and 之's sweep, 走's and 是's foot) curves down out of its corner and
  // levels off to the right. Ming starts it at a third of the stem and swells it to a broad
  // foot of 1.15 stems by 85% of its length (Hiragino Mincho's 道), where a sans keeps it
  // even. It is told from a bar by its bend: a 横 runs straight
  let flatNa: number | null = null;
  if (ming > 0 && script === "han" && !st.closed && hooks.size === 0) {
    const V = styleWidth(s, 90);
    for (const k of [0, 1]) {
      if (st.ends[k] !== "free") continue;
      const ci = k === 0 ? 0 : curves.length - 1;
      const cc = k === 0 ? reversed(curves[ci]) : curves[ci]; // toward end k
      const d = sub(last(cc), cc[0]), L = polyLength(cc);
      const slope = degrees(Math.atan2(d[1], d[0]));
      if (d[0] > 0.85 * L && -30 < slope && slope < 8 && totalTurn(cc) > 12 && L > 4 * V) {
        flatNa = k;
        const sl = runLengths(cc);
        const prof = sl.map((x) => {
          const t = Math.min(1, x / (0.85 * L));
          return V * (0.35 + (1.15 - 0.35) * t * t * (3 - 2 * t));
        });
        const ws = k === 0 ? reversed(widths[ci]) : widths[ci];
        const out = ws.map((w, j) => (prof[j] > w ? w + (prof[j] - w) * ming : w));
        widths[ci] = k === 0 ? reversed(out) : out;
        break;
      }
    }
  }
  // a Ming kana presses the free right end of a level bar (Hiragino Mincho's ニ, サ and ユ:
  // 48 to 55 units running, 85 at the end): the bar's last 45% swells to 1.6 of its width and
  // ends round
  const pressed = new Set<number>();
  if (ming >= 0.4 && (script === "kana" || script === "hangul") && !st.closed && hooks.size === 0) {
    // a Myungjo bar enters heavy and presses at its end (AppleMyungjo's 32 to 36 running, 55
    // at its entry, 64 to 67 at its end), where a kana's enters light
    for (const k of [0, 1]) {
      if (st.ends[k] !== "free") continue;
      const ci = k === 0 ? 0 : curves.length - 1;
      const cc = k === 0 ? reversed(curves[ci]) : curves[ci]; // toward end k
      const d = sub(last(cc), cc[0]), L = polyLength(cc);
      if (!(d[0] > 0.9 * L && Math.abs(degrees(Math.atan2(d[1], d[0]))) < 15 && L > 2 * s.stem)) continue;
      pressed.add(k);
      const sl = runLengths(cc);
      const press = script === "hangul" ? 0.85 : 0.6, entry = script === "hangul" ? 0.55 : -0.35;
      const ramp = sl.map((x) => {
        const t = Math.max(0, (x / L - 0.55) / 0.45);
        return 1 + press * ming * t * t;
      });
      scaleEnd(ci, k, reversed(ramp)); // scaleEnd reads from end k inward
      // and its free left end enters where the brush lands, light in a kana and heavy in Hangul,
      // back to the bar's width by 30% of its length
      if (curves.length === 1 && st.ends[1 - k] === "free") {
        const fromLeft = runLengths(k === 0 ? reversed(curves[0]) : curves[0]);
        scaleEnd(0, 1 - k, fromLeft.map((x) => 1 + entry * ming * Math.max(0, 1 - x / (0.3 * L)) ** 2));
      }
    }
  }
  // Ming draws the stroke a rising hook ends (心's 卧钩, 七's, 也's and 儿's 竖弯钩) as one
  // brush stroke, its bottom near the stem's weight (Hiragino Mincho's 七 and 乱), where a 横
  // keeps the hairline: it holds 0.8 of the stem in the share the input is Ming-like
  if (ming > 0 && script === "han" && [...hooks.values()].some((hk) => hk.kind === "卧钩" || hk.kind === "竖弯钩")) {
    const floor = 0.8 * styleWidth(s, 90);
    for (let i = 0; i < widths.length; i++) widths[i] = widths[i].map((w) => (w < floor ? w + (floor - w) * ming : w));
  }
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
  // to stay inside it, and widens to full width (see joins)
  for (const [k, [r, reach]] of taper ?? []) {
    const i = k === 0 ? 0 : curves.length - 1;
    const c = k === 0 ? curves[i] : reversed(curves[i]);
    const xp = [0, reach * s.stem], fp = [r, 1.0];
    scaleEnd(i, k, runLengths(c).map((x) => interp(x, xp, fp)));
  }
  // corners: the outer edges run on until they meet, in a miter, at any turn (横折, 横撇, a
  // 捺's foot). A square corner, each segment run on half the other's width, meets cleanly
  // only at 90 degrees: under it the two ends leave a notch on the outer side, and over it
  // one end stands out past the other's edge in a step
  const miters: Pt[][] = [], mitered: number[] = [], shoulders: Pt[][] = [];
  for (let i = 0; i < curves.length - 1; i++) {
    const a = curves[i], b = curves[i + 1];
    const ua = unit(sub(last(a), a[a.length - 2])), ub = unit(sub(b[1], b[0]));
    const wa = last(widths[i]), wb = widths[i + 1][0];
    if (Math.abs(turns[i]!) < 170) {
      miters.push(miter(last(a), ua, wa, b[0], ub, wb));
      mitered.push(i);
    }
    // a median may run either way through the corner: 書's ヨ runs up its side into its top
    const downward = ua[0] > 0.9 && ub[1] < -0.9, upward = ub[0] < -0.9 && ua[1] > 0.9;
    const [barW, upW] = downward ? [wa, wb] : [wb, wa];
    if (ming >= 0.4 && script === "han" && (downward || upward) && polyLength(a) > 1.5 * upW && polyLength(b) > 1.5 * upW) {
      // Ming turns a bar down (口's, 月's 横折) on a shoulder (Hiragino Mincho's 口): the bar's
      // top rises a quarter of the upright's width over it, and a rounded ear stands out a
      // third of a width past its outer edge, back in a width down.
      // The shoulder is one convex piece over the turn's outer corner, so the corner's miter
      // cannot stand out of it as a step. Hiragino's peak is a point, but its ear ends on a
      // curve (口 and 中), and so do this one's corners: drawn as facets meeting at points, the
      // ear read as a spike at the corner of every box
      const wb = upW, C = last(a), top = C[1] + barW / 2, x0 = C[0] - wb / 2, x1 = C[0] + wb / 2;
      const ear = 0.32 * wb * ming;
      const radius = new Map<Pt, number>();
      const at = (p: Pt, r: number): Pt => (radius.set(p, r), p);
      const hull = convexHull([
        at([x0, top - 1], 0), at([C[0] - 0.05 * wb, top + 0.24 * wb * ming], 0.05 * wb),
        // the miter's corner, moved out so the curve the slope takes into the ear passes over it
        at([x1 + 0.03 * wb, top + 0.03 * wb], 0.15 * wb),
        at([x1 + 0.7 * ear, top - 0.22 * wb], 0.16 * wb), at([x1 + ear, top - 0.4 * wb], 0.16 * wb),
        at([x1 + 0.7 * ear, top - 0.55 * wb], 0.12 * wb),
        at([x1 - 1, top - 1.0 * wb], 0), at([x0 + 1, top - 1.0 * wb], 0),
      ]);
      shoulders.push(roundedPoly(hull, hull.map((p) => radius.get(p) ?? 0)));
    }
  }
  if (loop === false && st.closed && curves.length > 1) {
    // a closed stroke's seam is a corner too
    const a = last(curves), b = curves[0];
    const ua = unit(sub(last(a), a[a.length - 2])), ub = unit(sub(b[1], b[0]));
    if (Math.abs(turn(ua, ub)) < 170) {
      miters.push(miter(last(a), ua, last(last(widths)), b[0], ub, widths[0][0]));
      mitered.push(curves.length - 1);
    } else {
      curves[curves.length - 1] = [...a, add(last(a), mul(ua, widths[0][0] / 2))];
      widths[widths.length - 1] = [...last(widths), last(last(widths))];
      curves[0] = [sub(b[0], mul(ub, last(last(widths)) / 2)), ...b];
      widths[0] = [widths[0][0], ...widths[0]];
    }
  }
  // free ends. A Latin terminal finishes a stroke, so only the end a stroke finishes at
  // takes one: the lower end (the right one when both sit level), or the upper end of a
  // short straight stroke rising to the right (提), which is written upward
  const cuts: { k: number; poly: Pt[]; r: number }[] = [], extras: Extra[] = shoulders.map((pts): Extra => ({ kind: "poly", pts }));
  const trims: Pt[][] = []; // the stem's corners outside a hook's round turn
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
        if (hk.mode === "wedge") {
          const [wedge, trim] = hookWedge(hk.C, hk.T, hk.a, w, s, hk.kind);
          extras.push({ kind: "poly", pts: wedge });
          if (trim) trims.push(trim);
        }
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
      if (kind === "v_top" || kind === "v_bottom") {
        // l's serifs belong to a straight upright: the end's whole segment runs within 15
        // degrees of plumb and hardly bends. A 撇 that starts steep (尔's ⺈) or the curl
        // thinning leaves at a 撇's foot (亻) is classed by where its segment heads, as Ming
        // gives a 撇 a pressed head and a point, never a serif
        // read over the stretch next to the end, 2.5 stems long, so an upright that bends
        // further on (匕's 竖弯钩) keeps its head
        const fromEnd = k === 0 ? c : reversed(c);
        const sl = runLengths(fromEnd);
        const stretch = fromEnd.filter((_, j) => sl[j] <= 2.5 * s.stem);
        const tail = stretch.length >= 2 ? stretch : fromEnd.slice(0, 2);
        const chord = unit(sub(tail[0], last(tail)));
        if (Math.abs(chord[0]) > Math.sin(radians(15)) || totalTurn(tail) > 20) {
          heading = chord;
          kind = endKind(heading);
          if (kind === "v_top") kind = "diag_top";
          else if (kind === "v_bottom") kind = chord[0] <= 0 ? "tail" : "leg";
        }
      }
      if (k === 1 && curves.length > 1 && (kind === "v_bottom" || kind === "leg") && u[1] < -0.5 && u[0] <= 0.25) {
        // a short leg turned down from a bar (尔's ⺈, 又, 了): the brush turns at the corner
        // and lifts, so the leg ends like a 撇, never on a foot serif
        // short against the bar it turns from, and short outright: 口's right side is a long
        // leg of one stroke with its left side and top, and keeps its foot
        const prev = curves[curves.length - 2];
        const bar = unit(sub(last(prev), prev[0]));
        const leg = polyLength(c);
        if (leg < 0.45 * (polyLength(prev) + leg) && leg < 3.5 * s.stem && Math.abs(bar[1]) < Math.sin(radians(25))) {
          kind = "tail";
          heading = u;
        }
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
        // kana and Hangul feet take no Latin foot serif: 바탕's verticals taper at the foot and
        // kana feet end with the brush (AppleMyungjo ㅣ, 63 thinning to 41)
        // Ming's free foot is the stem cut off, 1.05 to 1.1 stems wide at most (Hiragino
        // Mincho's 目 and 口 run their uprights past the bottom bar with none), so a
        // Ming-like input takes no Latin foot either
        if (kind === "v_bottom" && script === "hangul" && ming >= 0.4) {
          // a Myungjo upright's foot tapers (AppleMyungjo's ㅣ, 63 thinning to 41) over its
          // last two stems, in the Ming share
          const share = 1 - 0.35 * ming;
          taperBack(k, share, 2 * s.stem);
          w = w * share;
        }
        // a top another stroke ends against (女's 撇 under its 横's end) is a junction, not a
        // free top: Ming's head or l's head serif there stood out of the bar it meets as a step
        const mingHead = kind === "v_top" && script === "han" && ming >= 0.4 && !plain && !butted?.has(k);
        const spec = kind === "v_top" ? (mingHead || butted?.has(k) ? null : s.head) : script === "han" && ming < 0.4 ? s.foot : null;
        if (mingHead) {
          // Ming's free top (Hiragino Mincho's 十): cut falling to the right, 0.18 of the
          // stem over 1.24 stems, with a rounded ear on the right, 1.5 stems wide in all,
          // back into the stem 0.69 stems down. The Latin l's head flags the other way. The
          // ear goes where it would run into another stroke
          const fall = 0.18 / 1.24;
          // built along the stroke, which leans up to 15 degrees (女's く)
          const uu = unit(heading);
          let acr: Pt = unit([uu[1], -uu[0]]);
          if (acr[0] < 0) acr = neg(acr);
          angle = degrees(Math.atan2(acr[1], acr[0])) - degrees(Math.atan(fall)) * ming;
          const out = (x: number) => 1 + (x - 1) * ming; // the ear's reach past the stem, in the Ming share
          const head = (ear: number): Pt[] =>
            toWorld(([[0, 0], [1.24, -0.18], [1.38, -0.2], [1.47, -0.24], [1.51, -0.3], [1.5, -0.36], [1.44, -0.42], [1.0, -0.69], [0, -0.69]] as Pt[])
              .map(([x, y]): Pt => [w * (x > 1 ? 1 + (out(x) - 1) * ear : x) - w / 2, -((w / 2) * fall * ming + w * y * (x > 0 ? ming : 1))]), P, uu, acr);
          let pts = head(s.ming_ear ?? 1);
          if (clearK) {
            const hp = polyPath(pts);
            if (Path_intersects(clearK, hp)) pts = head(0);
            hp.delete();
          }
          sf = pts;
        } else if (spec && !plain) {
          // the serif sits square to the stroke, which leans up to 15 degrees (女's く): built
          // level, its side stood out of the leaning stroke as a step
          const slope = kind === "v_top" ? (spec.slope_deg ?? 0.0) : 0.0;
          const uu = unit(heading);
          let acrossW: Pt = unit([uu[1], -uu[0]]);
          if (acrossW[0] < 0) acrossW = neg(acrossW);
          angle = degrees(Math.atan2(acrossW[1], acrossW[0])) + slope;
          const sl0 = kind === "v_top" ? slope : 0.0;
          const [rl, rr] = clearReach(clearK, (a, b) => toWorld(serif(w, s.stem, a, b, spec.depth, spec.tip, sl0), P, uu, acrossW),
                                      spec.reach_left, spec.reach_right);
          sf = toWorld(serif(w, s.stem, rl, rr, spec.depth, spec.tip, sl0), P, uu, acrossW);
        }
      } else if (pressed.has(k) && kind === "h_right") {
        // a kana or Hangul bar's pressed end is round: the bar is cut square to its last
        // stretch and a half disc of lines stands on that cut, facing the way the bar runs.
        // Lines, since the corner rounding misreads the conics a circle's union leaves and
        // drops the stroke (Garamond's 글); a cut level across a bar that rises into its end
        // left a sliver beside a half disc (안), and a whole disc hung below it (녕)
        angle = degrees(Math.atan2(u[1], u[0])) + 90;
        const n_: Pt = [-u[1], u[0]], back = sub(P, u); // a unit inside the cut, so no hairline opens
        const arc = linspace(-Math.PI / 2, Math.PI / 2, 13).map((t): Pt => add(P, add(mul(u, (Math.cos(t) * w) / 2), mul(n_, (Math.sin(t) * w) / 2))));
        extras.push({ kind: "poly", pts: [sub(back, mul(n_, w / 2)), ...arc, add(back, mul(n_, w / 2))] });
      } else if (k === flatNa && kind === "h_right") {
        // a flat 捺's foot is cut on a slant, its top edge running out farthest
        angle = 60.0;
      } else if (kind === "h_right" || kind === "h_left") {
        angle = 90.0;
        const flat = Math.abs(degrees(Math.atan2(last(c)[1] - c[0][1], Math.abs(last(c)[0] - c[0][0])))) < 12;
        if (kind === "h_left" && ming >= 0.4 && script === "han" && !plain && flat && polyLength(c) > 2.5 * s.stem) {
          // Ming enters a bar on a flare (Hiragino Mincho's 書 and 三): its start stands 1.7
          // bars tall, the top edge rising 0.45 of the bar and the bottom falling 0.27, cut
          // leaning back at the top, both edges curving in to the bar over 1.3 stems. It is
          // built along the bar: built level on a bar rising 10 degrees (武's and 倒's last),
          // its bottom edge met the bar's in a step
          const L = 1.3 * s.stem, top = w / 2, bot = -w / 2, a = neg(u), up: Pt = [-a[1], a[0]];
          const quad = (b0: Pt, b1: Pt, q: Pt, n = 10) =>
            linspace(0, 1, n).map((t): Pt => {
              const x = (1 - t) ** 2 * b0[0] + 2 * (1 - t) * t * q[0] + t * t * b1[0], y = (1 - t) ** 2 * b0[1] + 2 * (1 - t) * t * q[1] + t * t * b1[1];
              return add(P, add(mul(a, x), mul(up, y)));
            });
          const upper = quad([L, top - 1], [-0.28 * w * ming, top + 0.45 * w * ming], [0.3 * L, top]);
          const lower = quad([0, bot - 0.27 * w * ming], [0.8 * L, bot + 1], [0.25 * L, bot]);
          extras.push({ kind: "poly", pts: [...upper, ...lower] });
          kinds.push([k, "entry"]);
        }
        // a beak ends a bar: 2.5 stems at least, within 12 degrees of level. The short level
        // foot a 捺 flattens into (大, 人) and a 提 rising to the right (长, 以) are no bars,
        // and a beak on them stood as a stub or a triangle
        const level = Math.abs(degrees(Math.atan2(last(c)[1] - c[0][1], Math.abs(last(c)[0] - c[0][0])))) < 12;
        if (s.beak && kind === "h_right" && !plain && k === finish && script === "han" && polyLength(c) > 2.5 * s.stem && level) {
          // E's beak ends its arm as Ming's uroko does: always rising above the bar, on the
          // top, middle and bottom bars alike, where E's top arm turns its beak down
          const acr: Pt = [0.0, 1.0];
          const uu: Pt = [1.0, 0.0];
          const ming = mingness(s);
          if (ming >= 0.4) {
            // a Ming-like input ends its bars on Ming's uroko, a triangle on the bar: a straight
            // slope from 1.8 stems back rises to an apex 0.3 stem short of the end and about a
            // stem up, then falls steeply to the bar's lower corner (Hiragino Mincho's 三). A
            // short bar's is smaller. E's beak says there is one
            // crowded under another stroke (書's stacked bars) it shrinks, to 0.75 and then 0.55
            // of its size as Ming's does, before it goes
            // The ground beside other strokes is grown by the input's longest serif reach and a
            // fifth of a stem, so the uroko is tested on a box that much lower: its apex rises
            // no higher than the middle of the white over its bar, where the eye reads the gap
            // between stacked bars (言's and 信's)
            const V = s.stem, top = P[1] + w / 2, bottom = P[1] - w / 2;
            const grown = clearK ? reach_ * V : 0;
            for (const size of [polyLength(c) < 5 * V ? 0.85 : 1.0, 0.75, 0.55]) {
              // the ground is grown sideways as much as up: an upright standing 1.35 stems
              // back from the bar's end (書's ヨ over its long bar) leaves room for one
              const high = Math.max(0.15 * V, (2.0 * size - 0.2) * V - grown);
              const back = Math.max(0.3 * V, 1.9 * V * size - grown);
              const box = polyPath([[P[0] - back, top + 1], [P[0] + 0.2 * V, top + 1], [P[0] + 0.2 * V, top + high], [P[0] - back, top + high]]);
              const blocked = clearK ? Path_intersects(clearK, box) : false;
              box.delete();
              if (blocked) continue;
              // its apex is a point, but its foot, where the fall meets the bar's underside, is
              // round (Hiragino's 三: a fifth of a stem), or every bar ended on a barb
              sf = roundedPoly([
                [P[0] - 1.8 * V * size, top - 1],
                [P[0] - 0.3 * V * size, top + 1.0 * V * size],
                [P[0] + 0.12 * V, bottom],
                [P[0] - 1.8 * V * size, bottom + 1],
              ], [0, 0.03 * V, 0.18 * V, 0]);
              kinds.push([k, "beak"]);
              break;
            }
          } else {
            sf = toWorld(serif(w, s.stem, 0.0, s.beak, s.foot!.depth, s.foot!.tip), P, uu, acr);
            if (clearReach(clearK, (a, b) => toWorld(serif(w, s.stem, a, b, s.foot!.depth, s.foot!.tip), P, uu, acr), 0.0, s.beak)[1] === 0.0) sf = null;
            else kinds.push([k, "beak"]);
          }
        }
      } else if (kind === "diag_top" && punct) {
        // a punctuation stroke's head (，'s, ；'s) ends as the input's period does, round or
        // square to the stroke, within its median: cut level, it ran out into a point past
        // the source's round head
        angle = degrees(Math.atan2(u[1], u[0])) + 90;
        if (s.dot_round_punct) {
          const Q = sub(P, mul(u, w / 2));
          cuts.push({ k, poly: cutter(Q, u, angle, 3 * w), r: 2 * w + 2 });
          extras.push({ kind: "circle", c: Q, r: w / 2 });
          angle = null;
        }
      } else if (kind === "diag_top") {
        angle = 0.0;
      }
      if (
        k === finish && !butted?.has(k) &&
        (kind === "tail" || kind === "rise" || (plain && !["v_top", "v_bottom", "h_left", "h_right"].includes(kind) && nearTurn > 12))
      ) {
        // an end another stroke ends against (糸's 点 on its 提) is a junction and takes no
        // terminal: a ball there hung out of the stroke it meets as a step
        // a curved end takes the Latin terminal pointing its way: thinned to that
        // terminal's share of the source's, and cut at its angle or rounded off
        const [, cut, share0, , key] = terminalFor(s, heading);
        kinds.push([k, "term:" + key[0]]);
        const ci = k === 0 ? 0 : curves.length - 1;
        const cc = k === 0 ? curves[ci] : reversed(curves[ci]);
        // where the pen leaves the paper, at a 撇's tail or a 提's rising end, the stroke
        // thins as it lifts: to half its width in a Gothic (Hiragino Sans GB's 打, 习 and 我),
        // to 0.35 in Ming, over 2.5 to 3 stems and no more than 70% of the stroke. A lone
        // Ming 撇 has its profile already
        const taperTail = script === "han" && (kind === "tail" || kind === "rise") && !brushed;
        const lift = PEN_LIFT * (1 - ming) + 0.35 * ming;
        const share = taperTail ? Math.min(share0, lift) : share0;
        const ramp = taperTail ? Math.min((2.5 + 0.5 * ming) * s.stem, 0.7 * length) : 1.5 * s.stem;
        if (taperTail) taperBack(k, share, ramp);
        else scaleEnd(ci, k, runLengths(cc).map((x) => interp(x, [0, ramp], [share, 1.0])));
        w = w * share;
        sf = null;
        if (cut === null) {
          // a round end at the stroke's own width. A Latin ball is not carried over: CJK ends
          // follow the brush, and a ball on 水's or 道's sweep reads as a blob
          angle = null;
          extras.push({ kind: "circle", c: P, r: w / 2 });
        } else {
          // the Latin's cut angle does not travel: a CJK face cuts a stroke's end square to
          // the stroke (TPTQ Sans CJK's "cut angle follows the habits of Chinese characters"),
          // where a's level cut would leave a 撇 standing on a foot
          void cut;
          angle = degrees(Math.atan2(heading[1], heading[0])) + 90;
        }
      } else if (kind === "tail" && script === "han" && !brushed) {
        // a 撇 ending a stroke written the other way (辶's, whose sweep finishes on the
        // right) lifts off the paper as any 撇 does
        const share = PEN_LIFT * (1 - ming) + 0.35 * ming;
        taperBack(k, share, Math.min((2.5 + 0.5 * ming) * s.stem, 0.7 * length));
        w = w * share;
      } else if (kind === "leg") {
        // a 捺 is cut level for its foot; a leg after a turn ends square to itself
        angle = curves.length > 1 ? degrees(Math.atan2(heading[1], heading[0])) + 90 : 0.0;
        const steep = Math.abs(degrees(Math.atan2(u[1], u[0]))) > 120 || Math.abs(u[1]) > Math.sin(radians(30));
        // a 捺 standing alone stands on a foot; the down-right half of a 撇点 (女's く) ends
        // like the dot it is, with none
        // a Ming-like input's 捺 swells to a broad flat foot of its own (大, 人) and takes no
        // Latin serif, which clearing its neighbours left as a stub
        if (s.foot && steep && !plain && script === "han" && curves.length === 1 && mingness(s) < 0.4) {
          const wl = w / Math.max(Math.abs(u[1]), 0.3);
          const foot = s.foot;
          const [rl, rr] = clearReach(clearK, (a, b) => toWorld(serif(wl, s.stem, a, b, foot.depth, foot.tip), P, [0.0, -1.0], [1.0, 0.0]),
                                      foot.reach_left, foot.reach_right);
          sf = toWorld(serif(wl, s.stem, rl, rr, foot.depth, foot.tip), P, [0.0, -1.0], [1.0, 0.0]);
          // a slab's square corner stands out past the 捺's slanted edge, a part clearReach does
          // not read: where it runs into the ground beside the stroke (困's 木 in its box), the
          // foot goes and the 捺 ends cut level
          if (clearK && !clearK.isEmpty()) {
            const sh = new Shape();
            ribbon(sh, c, k === 0 ? widths[0] : last(widths));
            const own = sh.path(), fp = polyPath(sf), past = op(fp, own, ck.PathOp.Difference);
            const hit = op(past, clearK, ck.PathOp.Intersect);
            if (!hit.isEmpty()) sf = null;
            for (const q of [own, fp, past, hit]) q.delete();
          }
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
      if (sf !== null) extras.push({ kind: "serif", pts: sf });
      if (clearK !== clear && clearK) clearK.delete();
    }
  }
  // a cut squares off its own end only. A short curved stroke (ส's bowl, る's loop) passes
  // back within the cutter's reach, and a stroke's two ends can sit close (ด's bowl and
  // foot): so each end piece is drawn apart and cut by its own cutter, and the rest of the
  // stroke is left whole. The reach runs back across segments: a stroke whose last segment
  // is shorter than the reach (好's 撇 after its tip) has the segment before it cut too, or
  // that segment's squared corner would stand out past the cut
  // a contrast input turns from its thin bar to its thick stem within a tight bend (完's and
  // 呢's hooks, 代's 斜钩), where the width stepped and the inner edge stepped with it: a
  // bend's widths ease over BEND_EASE stems
  if (!loop) curves.forEach((c, i) => bends[i] && (widths[i] = eased(c, widths[i], BEND_EASE * s.stem)));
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
  // a corner within a cut's reach of the end (好's 撇, its tip a short last segment) is cut
  // with the end, or its miter would stand out past the cut
  miters.forEach((m, j) => {
    const at = lens.slice(0, mitered[j] + 1).reduce((x, y) => x + y, 0);
    const near = [...radius].filter(([k, r]) => (k === 0 ? at : total - at) <= r);
    if (near.length) endShapes.get(near[0][0])!.poly(m);
    else sh.poly(m);
  });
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
  let sharp = new ck.Path(), serifs = new ck.Path();
  for (const e of extras) {
    if (e.kind === "circle") {
      const ep = new ck.Path();
      ep.addCircle(e.c[0], e.c[1], e.r);
      path = opInto(path, ep, ck.PathOp.Union);
      ep.delete();
    } else {
      const ep = polyPath(e.pts);
      sharp = opInto(sharp, ep, ck.PathOp.Union);
      if (e.kind === "serif") serifs = opInto(serifs, ep, ck.PathOp.Union);
      ep.delete();
    }
  }
  for (const trim of trims) {
    const tp = polyPath(trim);
    path = opInto(path, tp, ck.PathOp.Difference);
    tp.delete();
  }
  // the line runs on into each hook drawn as a wedge, whose arm the stem was cut short of
  const h0 = hooks.get(0), h1 = hooks.get(1);
  const line = [...(h0 && h0.mode === "wedge" ? [h0.T] : []), ...curves.flat(), ...(h1 && h1.mode === "wedge" ? [h1.T] : [])];
  return { body: path, sharp, kinds, serifs, line };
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
  // a high-contrast input's horizontals keep their hairline in every glyph, as Ming's bars do
  // (Hiragino Mincho's bars hold 1.00 of 十's to 鬱); a low-contrast input thins them with
  // its verticals, as Gothic does (0.61 to 0.67 at 鬱)
  const ming = mingness(s);
  const byAngle = (a: number, w: number) => {
    const upright = Math.sin(radians(a)) ** 2;
    const share = 1 - ming * (1 - upright); // 1 thins fully, 0 keeps the width
    return w + (thin(w) - w) * share;
  };
  return {
    ...s,
    widths: s.widths.map(([a, w]): [number, number] => [a, byAngle(a, w)]),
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
  // a Ming dot is drawn thin into its bar, and read along a short stroke its edge kinks
  let strokes = crossings(strokes0.map(despur)).map((st) => straighten(st, JOIN_REACH, cjk, cjk && mingness(s) < 0.4));
  if (cjk) strokes = corners(meets(through(strokes))); // letters keep the strokes thinning gives
  if (cjk) strokes = landed(strokes);
  if (s.foot && scriptOf(ch) === "han") strokes = roofs(strokes);
  const script = scriptOf(ch), punct = isPunct(ch);
  // the free ends another stroke ends against: its joined end lies on this stroke's median
  // (within half a stem) no more than 1.2 stems from this end (女's 撇 under its 横, 糸's 点
  // on its 提)
  const endsOf = (st: Stroke): Pt[] => (st.closed || st.pts.length < 2 ? [] : [st.pts[0], last(st.pts)]);
  // per stroke, its butted ends, each with the stroke that ends against it and where
  const against = strokes.map((st, i) => {
    const out = new Map<number, [number, Pt]>();
    if (st.closed || st.pts.length < 2) return out;
    for (const k of [0, 1]) {
      if (st.ends[k] !== "free") continue;
      const q = k === 0 ? st.pts : reversed(st.pts);
      strokes.forEach((o, j) => {
        if (j === i || out.has(k)) return;
        endsOf(o).forEach((Q, kq) => {
          if (o.ends[kq] === "free" || out.has(k)) return;
          const [d, a] = along(Q, q);
          if (d < 0.5 * SOURCE_STEM && a < 1.2 * SOURCE_STEM) out.set(k, [j, Q]);
        });
      });
    }
    return out;
  });
  const butted = against.map((m) => new Set(m.keys()));
  // the strokes another crosses, or ends on away from their ends (厶's 点, which its 提 meets
  // in the middle)
  const crossing = strokes.map((st, i) => {
    if (st.closed || st.pts.length < 2) return false;
    const L = polyLength(st.pts);
    return strokes.some((o, j) => {
      if (j === i) return false;
      if (polylinesCross(st.pts, o.pts)) return true;
      return endsOf(o).some((Q, kq) => {
        if (o.ends[kq] === "free") return false;
        const [d, a] = along(Q, st.pts);
        return d < 0.5 * SOURCE_STEM && a > 0.6 * SOURCE_STEM && a < L - 0.6 * SOURCE_STEM;
      });
    });
  });
  // where each end lies on another stroke's length, half a stem or more from its ends: the
  // foot on that stroke's median and its heading there
  const inner = strokes.map((st, i) => endsOf(st).map((P): [Pt, Pt] | null => {
    const o = strokes.find((o, j) => {
      if (j === i || o.closed || o.pts.length < 2) return false;
      const [d, a] = along(P, o.pts);
      return d < 0.5 * SOURCE_STEM && a > 0.6 * SOURCE_STEM && a < polyLength(o.pts) - 0.6 * SOURCE_STEM;
    });
    return o ? [foot(P, o.pts), nearestHeading(P, [o.pts])] : null;
  }));
  const drawn = strokes.map((st, i) => drawStroke(st, s, script, punct, null, null, butted[i], crossing[i], inner[i]));
  for (const [i, st] of reachEnds(strokes, drawn, s)) {
    strokes[i] = st;
    freeDrawn(drawn[i]);
    drawn[i] = drawStroke(st, s, script, punct, null, null, butted[i], crossing[i], inner[i]);
  }
  if (script === "hangul") {
    for (const [i, st] of ringRoom(strokes, drawn, s)) {
      strokes[i] = st;
      freeDrawn(drawn[i]);
      drawn[i] = drawStroke(st, s, script, punct, null, null, butted[i], crossing[i], inner[i]);
    }
  }
  if (cjk) {
    for (const [i, st] of apart(strokes, drawn, s)) {
      strokes[i] = st;
      freeDrawn(drawn[i]);
      drawn[i] = drawStroke(st, s, script, punct, null, null, butted[i], crossing[i], inner[i]);
    }
  }
  const [tapers, clips] = joins(strokes, drawn, s);
  for (const [i, taper] of tapers) {
    freeDrawn(drawn[i]);
    drawn[i] = drawStroke(strokes[i], s, script, punct, taper, null, butted[i], crossing[i], inner[i]);
  }
  for (const [i, polys] of clips) {
    for (const poly of polys) {
      const cp = polyPath(poly);
      drawn[i] = { ...drawn[i], body: opInto(drawn[i].body, cp, CK().PathOp.Difference) };
      cp.delete();
    }
  }
  // a round dot's butted end stops at the far edge of the stroke that ends against it: past where
  // that stroke meets it, what lies outside that stroke goes. 糸's last 点 crossed its 提 and
  // hung below it as a step (a free end may stop 1.5 strokes short of its source). An upright
  // keeps its overrun: 日's sides run on below the bottom bar that ends against them
  {
    const faceB = faceOf(s);
    // only a dot drawn round: a Gothic dot is a cut stroke, and it crosses the stroke as the
    // source's does (囉's 糸, which Vision read as another character once its 点 stopped short)
    const roundDots = s.dot_round && (mingness(s) >= 0.4 || s.corner > 0.5);
    against.forEach((m, i) => {
      if (!roundDots || !drawn[i].kinds.some(([, kind]) => kind === "dot")) return;
      for (const [k, [j, Q0]] of m) {
        const st = strokes[i];
        // only at the end that stroke meets in this end's half: ぼ's 横 ends on the middle of its
        // short left ゛, 68 and 93 units from its ends, and cut at both, the ゛ was cut back to
        // the 横 from both sides
        if (along(Q0, k === 0 ? st.pts : reversed(st.pts))[1] > polyLength(st.pts) / 2) continue;
        const [P0, N0] = k === 0 ? [st.pts[0], st.pts[1]] : [last(st.pts), st.pts[st.pts.length - 2]];
        const Q = faceB(Q0), v = unit(sub(faceB(P0), faceB(N0))), n: Pt = [-v[1], v[0]];
        const r = 2 * s.stem;
        const past = polyPath([add(Q, mul(n, r)), add(add(Q, mul(n, r)), mul(v, r)), add(sub(Q, mul(n, r)), mul(v, r)), sub(Q, mul(n, r))]);
        const cut = op(past, drawn[j].body, CK().PathOp.Difference);
        past.delete();
        drawn[i] = { ...drawn[i], body: opInto(drawn[i].body, cut, CK().PathOp.Difference) };
        cut.delete();
      }
    });
  }
  // a joined end stops at the far edge of the stroke it runs into: past its tip, what lies
  // outside that stroke goes. 女's 横 runs into its 撇, and once the 撇 took a brush's
  // weight the bar's square end stood out past it as a step
  const face = faceOf(s);
  strokes.forEach((st, i) => {
    if (st.closed || st.pts.length < 2) return;
    for (const k of [0, 1]) {
      if (st.ends[k] === "free") continue;
      const [P0, N0] = k === 0 ? [st.pts[0], st.pts[1]] : [last(st.pts), st.pts[st.pts.length - 2]];
      const P = face(P0), u = unit(sub(P, face(N0))), n: Pt = [-u[1], u[0]];
      const into = drawn.findIndex((d, j) => j !== i && d.body.contains(P[0], P[1]));
      if (into < 0) continue;
      const r = 1.2 * s.stem;
      const beyond = polyPath([add(P, mul(n, r)), add(add(P, mul(n, r)), mul(u, r)), add(sub(P, mul(n, r)), mul(u, r)), sub(P, mul(n, r))]);
      const cut = op(beyond, drawn[into].body, CK().PathOp.Difference);
      beyond.delete();
      drawn[i] = { ...drawn[i], body: opInto(drawn[i].body, cut, CK().PathOp.Difference) };
      cut.delete();
    }
  });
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
      const redo = drawStroke(strokes[i], s, script, punct, tapers.get(i) ?? null, clear, butted[i], crossing[i], inner[i]);
      d.sharp.delete();
      d.serifs.delete();
      redo.body.delete();
      drawn[i] = { body: d.body, sharp: redo.sharp, kinds: redo.kinds, serifs: redo.serifs, line: d.line };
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
  // a free end the source stops short of a stroke (内's 捺 inside 冂, 夕's 点 under its 撇)
  // stops short of it in the port: drawn heavier, its corners ran into that stroke and shut
  // the source's opening. Such an end (or a roof's hook tip, 带's 冖 over 巾) heads for the
  // other stroke and is where its stroke comes nearest it within two stems, END_APART source
  // stems or more from that stroke's median. Within 1.5 stems of the end, its ink nearer that
  // stroke than END_GAP goes, so the end is cut along that stroke's edge
  {
    const faceE = faceOf(s);
    // the farthest the port's ink reaches from two medians toward each other: an end's
    // corner (three quarters of a stem) with its serif, and the other stroke's half width
    // with its own; ends farther apart than that and the gap cannot close it
    const wide_ = Math.max(...s.widths.map(([, w]) => w), s.curve[0], s.curve[1], s.dot_width);
    const reach = 0.75 * wide_ + 0.5 * wide_ + 2 * serifReach(s) * s.stem + END_GAP * SOURCE_STEM;
    // the stroke's median within two source stems of its end k, every 8 units
    const near = (q: Pt[], k: number): Pt[] => {
      const r = k === 0 ? q : reversed(q);
      const sl = runLengths(r);
      return arange(0, Math.min(last(sl), 2 * SOURCE_STEM), 8).map((x) => at(r, sl, x));
    };
    strokes.forEach((st, i) => {
      if (st.closed || st.pts.length < 2) return;
      for (const k of [0, 1]) {
        if (st.ends[k] !== "free" || butted[i].has(k)) continue;
        const tip = k === 1 && st.kind === "roof" && st.hook ? st.hook : null;
        const P = tip ?? (k === 0 ? st.pts[0] : last(st.pts));
        const mine = [...near(st.pts, k), ...(tip ? [tip] : [])];
        const back = mine.length > 4 ? mine[4] : last(mine); // 32 units in from the end
        const u = tip ? unit(sub(tip, last(st.pts))) : unit(sub(P, back)); // out of the end
        const heads: number[] = [];
        strokes.forEach((o, j) => {
          if (j === i || o.pts.length < 2) return;
          const q = o.closed ? [...o.pts, o.pts[0]] : o.pts;
          const [dEnd, aEnd] = along(P, q);
          if (dEnd < END_APART * SOURCE_STEM || dEnd > Math.min(2 * SOURCE_STEM, reach)) return;
          // it stops short of the stroke's side: past that stroke's end (ビ's ゛ beyond its ヒ)
          // the two ends only pass near each other
          if (!o.closed && (aEnd < 0.5 || aEnd > polyLength(q) - 0.5)) return;
          // the end heads for that stroke, within 84 degrees: a stroke beside it is not one it stops short of
          if (dot(u, unit(sub(foot(P, q), P))) < 0.1) return;
          if (mine.every((x) => along(x, q)[0] >= dEnd - 1)) heads.push(j);
        });
        if (!heads.length) continue;
        const F = faceE(P), g = END_GAP * SOURCE_STEM;
        const circle = (r: number) => polyPath(linspace(0, 2 * Math.PI, 25).slice(0, -1).map((t): Pt => [F[0] + r * Math.cos(t), F[1] + r * Math.sin(t)]));
        const disk = circle(1.5 * s.stem), wide = circle(1.5 * s.stem + 2 * g);
        let cut = new ck.Path();
        for (const j of heads) {
          // only the other stroke's ink near the end is grown
          let other = op(drawn[j].body, wide, ck.PathOp.Intersect);
          if (!drawn[j].sharp.isEmpty()) {
            const sharp = op(drawn[j].sharp, wide, ck.PathOp.Intersect);
            other = opInto(other, sharp, ck.PathOp.Union);
            sharp.delete();
          }
          if (other.isEmpty()) {
            other.delete();
            continue;
          }
          // grown by the gap with mitred corners, so an end is cut in one line past that stroke's
          // corner (梦's 夕 under its 撇), then closed by a disk: its inner corners round and its
          // outer ones stay. Grown as it stood, the cut carried the step where a bar meets its
          // round terminal (す's under ず's ゛) into the end, as a jog
          const band = other.copy();
          band.stroke({ width: 2 * g });
          const mitred = op(other, band, ck.PathOp.Union);
          const ring = mitred.copy();
          ring.stroke({ width: 2 * END_SMOOTH * s.stem, join: ck.StrokeJoin.Round, cap: ck.StrokeCap.Round });
          const big = op(mitred, ring, ck.PathOp.Union);
          const rim = big.copy();
          rim.stroke({ width: 2 * END_SMOOTH * s.stem, join: ck.StrokeJoin.Round, cap: ck.StrokeCap.Round });
          // a closing holds what it closes: where the difference drops a piece of it (哈's 撇 lost
          // half its cut, and kept a shoulder the cut takes), the mitred growth stands
          const grown = opInto(op(big, rim, ck.PathOp.Difference), mitred, ck.PathOp.Union);
          other.delete();
          band.delete();
          mitred.delete();
          ring.delete();
          big.delete();
          rim.delete();
          const piece = op(grown, disk, ck.PathOp.Intersect);
          grown.delete();
          cut = opInto(cut, piece, ck.PathOp.Union);
          piece.delete();
        }
        disk.delete();
        wide.delete();
        const d = drawn[i];
        const hit = op(d.body, cut, ck.PathOp.Intersect);
        const touches = !hit.isEmpty() || !d.sharp.isEmpty();
        hit.delete();
        if (cut.isEmpty() || !touches) {
          cut.delete();
          continue;
        }
        drawn[i] = {
          ...d,
          body: opInto(d.body, cut, ck.PathOp.Difference),
          sharp: opInto(d.sharp, cut, ck.PathOp.Difference),
          serifs: opInto(d.serifs, cut, ck.PathOp.Difference),
        };
        cut.delete();
      }
    });
  }
  return strokes.map((st, i) => [st, drawn[i]]);
}

/** Each stroke of the glyph drawn on its own, in the em: its path, what its ends became
 * as (end index, kind) pairs, and the stroke it was drawn from. A kind is an end kind, a
 * hook class, "dot" (index null) or "term:" and the Latin letter a curved end takes. */
export function glyphParts(strokes: Stroke[], s: Style, ch = "永"): { path: Path; kinds: [number | null, string][]; stroke: Stroke; line: Pt[] }[] {
  const ck = CK();
  return drawnStrokes(strokes, s, ch).map(([st, d]) => {
    let path = d.body;
    if (!d.sharp.isEmpty()) {
      path = op(d.body, d.sharp, ck.PathOp.Union);
      d.body.delete();
    }
    d.sharp.delete();
    d.serifs.delete();
    return { path, kinds: d.kinds, stroke: st, line: d.line };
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

// ---- jogs ---------------------------------------------------------------------------------
// Each stroke is drawn on its own and the glyph is their union, so where two pieces meet
// (a joined end in the stroke it meets, a bar's end at a 撇's start, two segments of different
// widths, a ribbon folding on the inside of a tight curve) their edges can miss by a few
// units. The union's outline then jogs aside for a short stretch and goes on: a step, a nick
// or a spike, which reads as a cut at the finale's size. A jog is a run of outline no longer
// than JOG between two edges at least JOG_EDGE long that head within JOG_NET degrees of each
// other, which turns at least JOG_WIGGLE degrees more than that on the way and strays
// JOG_DEPTH or more from the line it came in on. The outline is read with its curves sampled
// and thinned to JOG_TOL. As port/render.py's _dejog.
const JOG = 22.0; // units
const JOG_SLACK = 1.0; // units: the gate reads runs on the outline simplified and rounded to 1/8 unit, which shortens a run by up to this
const JOG_EDGE = 6.0; // units
const JOG_DEPTH = 0.9; // units: the gate (port/legible.py) fails 1.5 on whole units, and rounding to them grows a jog by up to 0.6
const JOG_NET = 75.0; // degrees: a step at a corner (你's 亻, where a 撇's level-cut tail rises into its edge) turns that far
const JOG_WIGGLE = 60.0; // degrees
const JOG_TOL = 0.5; // units
const JOG_RAMP = 2.5; // a step between parallel edges ramps over this many times its depth, each side

const wrap180 = (a: number) => pymod(a + 180.0, 360.0) - 180.0;

/** The vertices of a closed polygon that thinning to `tol` keeps (Ramer-Douglas-Peucker),
 * as indices, in order. */
function thinRing(P: Pt[], tol: number): number[] {
  const n = P.length;
  if (n < 4) return P.map((_, k) => k);
  let far = 0, fd = -Infinity;
  for (let k = 0; k < n; k++) {
    const d = dist(P[k], P[0]);
    if (d > fd) {
      fd = d;
      far = k;
    }
  }
  const keep = new Array<boolean>(n + 1).fill(false);
  keep[0] = keep[far] = keep[n] = true;
  const Q = [...P, P[0]];
  const todo: [number, number][] = [[0, far], [far, n]];
  while (todo.length) {
    const [lo, hi] = todo.pop()!;
    if (hi - lo < 2) continue;
    const a = Q[lo], ab = sub(Q[hi], a);
    const L = Math.hypot(ab[0], ab[1]);
    let k = -1, dk = -Infinity;
    for (let m = lo + 1; m < hi; m++) {
      const q = Q[m];
      const d = L > 1e-9 ? Math.abs((q[0] - a[0]) * ab[1] - (q[1] - a[1]) * ab[0]) / L : dist(q, a);
      if (d > dk) {
        dk = d;
        k = m;
      }
    }
    if (dk > tol) {
      keep[k] = true;
      todo.push([lo, k], [k, hi]);
    }
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(k);
  return out;
}

/** The jogs of a closed polygon, thinned: [i, j] per jog, where the run leaves its in-edge
 * (Q[i-1] to Q[i]) at Q[i] and joins its out-edge (Q[j] to Q[j+1]) at Q[j]. */
function jogsOf(Q: Pt[]): [number, number][] {
  const n = Q.length;
  const out: [number, number][] = [];
  if (n < 4) return out;
  const E = Q.map((q, k) => sub(Q[(k + 1) % n], q));
  const L = E.map((e) => Math.hypot(e[0], e[1]));
  const H = E.map((e) => Math.atan2(e[1], e[0]) * DEG);
  const T = H.map((h, k) => wrap180(h - H[(k - 1 + n) % n]));
  const used = new Set<number>();
  for (let i = 0; i < n; i++) {
    const ip = (i - 1 + n) % n;
    if (L[ip] < JOG_EDGE || used.has(i)) continue;
    const u = mul(E[ip], 1 / L[ip]);
    let run = 0, wig = Math.abs(T[i]);
    for (let m = 1; m < 8; m++) {
      run += L[(i + m - 1) % n];
      if (run > JOG + JOG_SLACK) break;
      const j = (i + m) % n;
      wig += Math.abs(T[j]);
      if (L[j] < JOG_EDGE) continue;
      const net = wrap180(H[j] - H[ip]);
      if (Math.abs(net) > JOG_NET || wig < Math.abs(net) + JOG_WIGGLE) continue;
      const ks: number[] = [];
      for (let q = 1; q <= m; q++) ks.push((i + q) % n);
      let dev = 0;
      for (const k of ks) dev = Math.max(dev, Math.abs(u[0] * (Q[k][1] - Q[i][1]) - u[1] * (Q[k][0] - Q[i][0])));
      if (dev < JOG_DEPTH || [i, ...ks].some((k) => used.has(k))) continue;
      for (const k of [i, ...ks]) used.add(k);
      out.push([i, j]);
      break;
    }
  }
  return out;
}

type Seg = { verb: "L" | "Q" | "K" | "C"; ctrl: Pt[]; end: Pt; w: number };

/** Per contour: its start and its segments. */
function segmentsOf(path: Path): { start: Pt; segs: Seg[] }[] {
  const c = path.toCmds();
  const out: { start: Pt; segs: Seg[] }[] = [];
  let start: Pt = [0, 0], segs: Seg[] | null = null;
  for (let i = 0; i < c.length; ) {
    const v = c[i];
    if (v === 0) {
      if (segs && segs.length) out.push({ start, segs });
      start = [c[i + 1], c[i + 2]];
      segs = [];
      i += 3;
    } else if (v === 1) {
      segs!.push({ verb: "L", ctrl: [], end: [c[i + 1], c[i + 2]], w: 1 });
      i += 3;
    } else if (v === 2) {
      segs!.push({ verb: "Q", ctrl: [[c[i + 1], c[i + 2]]], end: [c[i + 3], c[i + 4]], w: 1 });
      i += 5;
    } else if (v === 3) {
      segs!.push({ verb: "K", ctrl: [[c[i + 1], c[i + 2]]], end: [c[i + 3], c[i + 4]], w: c[i + 5] });
      i += 6;
    } else if (v === 4) {
      segs!.push({ verb: "C", ctrl: [[c[i + 1], c[i + 2]], [c[i + 3], c[i + 4]]], end: [c[i + 5], c[i + 6]], w: 1 });
      i += 7;
    } else {
      if (segs && segs.length) out.push({ start, segs });
      segs = null;
      i += 1;
    }
  }
  if (segs && segs.length) out.push({ start, segs });
  return out;
}

/** A contour as points: each segment's end, and a curve's samples between, with the segment
 * each belongs to (-1 for the start) and whether it ends a line. A curve shorter than a jog
 * reads as the lines through its samples. */
function flatOf(start: Pt, segs: Seg[]): { P: Pt[]; tag: number[]; line: boolean[] } {
  const P: Pt[] = [start], tag = [-1], line = [true];
  segs.forEach((sg, k) => {
    let short = false;
    if (sg.verb !== "L") {
      const P0 = last(P);
      const poly = [P0, ...sg.ctrl, sg.end];
      let around = dist(P0, sg.end);
      for (let q = 0; q + 1 < poly.length; q++) around += dist(poly[q], poly[q + 1]);
      short = around < 2 * JOG;
      for (let q = 1; q < 8; q++) {
        const t = q / 8;
        let pt: Pt;
        if (sg.verb === "C") {
          const u = 1 - t;
          pt = add(add(mul(P0, u ** 3), mul(sg.ctrl[0], 3 * u * u * t)), add(mul(sg.ctrl[1], 3 * u * t * t), mul(sg.end, t ** 3)));
        } else {
          const a = (1 - t) ** 2, b = 2 * sg.w * (1 - t) * t, cc = t * t;
          pt = mul(add(add(mul(P0, a), mul(sg.ctrl[0], b)), mul(sg.end, cc)), 1 / (a + b + cc));
        }
        P.push(pt);
        tag.push(k);
        line.push(short);
      }
    }
    P.push(sg.end);
    tag.push(k);
    line.push(sg.verb === "L" || short);
  });
  if (P.length > 2 && dist(P[0], last(P)) < 1e-6) {
    P.pop();
    tag.pop();
    line.pop();
  }
  return { P, tag, line };
}

function emitSeg(out: Path, sg: Seg) {
  if (sg.verb === "L") out.lineTo(sg.end[0], sg.end[1]);
  else if (sg.verb === "Q") out.quadTo(sg.ctrl[0][0], sg.ctrl[0][1], sg.end[0], sg.end[1]);
  else if (sg.verb === "K") out.conicTo(sg.ctrl[0][0], sg.ctrl[0][1], sg.end[0], sg.end[1], sg.w);
  else out.cubicTo(sg.ctrl[0][0], sg.ctrl[0][1], sg.ctrl[1][0], sg.ctrl[1][1], sg.end[0], sg.end[1]);
}

/** Whether q lies in `path` or within r of it, read at four points around it. */
function onPath(path: Path, q: Pt, r = 1.0): boolean {
  return ([[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]] as Pt[]).some(([dx, dy]) => path.contains(q[0] + dx, q[1] + dy));
}

const JOG_ROUNDS = 3; // a jog whose run overlaps another's edit waits for the next round

/** The outline with its straight jogs closed: a jog between edges on one line (a nick, a
 * spike) becomes that line, a step between edges that meet near it their corner, and one
 * between parallel edges a ramp JOG_RAMP times its depth along each. A jog whose run or new
 * edges would move a curve stays, and so does one with a point on `keep` (the input's
 * serifs and beaks). Two jogs whose edits overlap close in turn, over up to JOG_ROUNDS
 * rounds. Leaves `path` alone; the caller deletes the result. */
function dejog(path: Path, keep: Path | null = null): Path {
  let cur = path.copy();
  for (let r = 0; r < JOG_ROUNDS; r++) {
    const [next, edited] = dejogOnce(cur, keep);
    cur.delete();
    cur = next;
    if (!edited) break;
  }
  return cur;
}

/** A closed jog's run (Q[i] to Q[j]), and how far its new edges reach back along its
 * in-edge and on along its out-edge. */
type Ramp = { i: number; j: number; back: number; on: number };

/** One round of dejog: the outline, and how many jogs it closed. */
function dejogOnce(path: Path, keep: Path | null): [Path, number] {
  const ck = CK();
  const out = new ck.Path();
  let edited = 0;
  out.setFillType(path.getFillType());
  for (const { start, segs } of segmentsOf(path)) {
    const { P, tag, line } = flatOf(start, segs);
    const n = P.length;
    const idx = thinRing(P, JOG_TOL);
    const Q = idx.map((k) => P[k]);
    const ni = Q.length;
    const free = P.map((_, k) => line[k] && line[(k + 1) % n]);
    const span = (a: number, b: number) => {
      const o: number[] = [];
      for (let q = 0; q <= pymod(b - a, n); q++) o.push((a + q) % n);
      return o;
    };
    const edits = new Map<number, [number, Pt[]]>(), taken = new Set<number>();
    const ramps: Ramp[] = [];
    for (const [i, j] of jogsOf(Q)) {
      const a0 = idx[pymod(i - 1, ni)], a1 = idx[i], b0 = idx[j], b1 = idx[(j + 1) % ni];
      if (keep && span(a1, b0).some((k) => onPath(keep, P[k]))) continue;
      const Qi = Q[i], Qj = Q[j], Qp = Q[pymod(i - 1, ni)], Qn = Q[(j + 1) % ni];
      const u = unit(sub(Qi, Qp)), v = unit(sub(Qn, Qj));
      const Lin = dist(Qi, Qp), Lout = dist(Qn, Qj);
      const off = (q: Pt) => u[0] * (q[1] - Qi[1]) - u[1] * (q[0] - Qi[0]);
      let first: number, lastK: number, nw: Pt[], back = 0, on = 0;
      if (Math.abs(off(Qj)) < JOG_DEPTH) {
        // the edges run on one line: the run goes
        if (pymod(b0 - a1, n) < 2) continue;
        first = (a1 + 1) % n;
        lastK = pymod(b0 - 1, n);
        nw = [];
      } else {
        const den = u[0] * v[1] - u[1] * v[0];
        let X: Pt | null = null, t1 = 0, t2 = 0;
        if (Math.abs(den) > 1e-6) {
          const d = sub(Qj, Qi);
          t1 = (d[0] * v[1] - d[1] * v[0]) / den;
          X = add(Qi, mul(u, t1));
          t2 = dot(sub(Qj, X), v);
          if (!(-0.8 * Lin < t1 && t1 < JOG && -0.8 * Lout < t2 && t2 < JOG)) X = null;
        }
        if (X !== null) {
          // the edges meet: at their corner
          back = Math.max(0, -t1);
          on = Math.max(0, -t2);
          nw = [X];
        } else {
          // they run side by side: a ramp from one to the other
          const d = Math.abs(off(Qj));
          back = Math.min(JOG_RAMP * d, 0.8 * Lin);
          on = Math.min(JOG_RAMP * d, 0.8 * Lout);
          nw = [sub(Qi, mul(u, back)), add(Qj, mul(v, on))];
        }
        first = a1;
        while (first !== a0 && dist(P[pymod(first - 1, n)], Qi) < back - 1e-6) first = pymod(first - 1, n);
        lastK = b0;
        while (lastK !== b1 && dist(P[(lastK + 1) % n], Qj) < on - 1e-6) lastK = (lastK + 1) % n;
      }
      const gone = span(first, lastK);
      if (!gone.every((k) => free[k]) || gone.some((k) => taken.has(k))) continue;
      // two jogs one edge apart (EB Garamond's け, down its tail) each run a ramp along that
      // edge: where the two ramps overlap, the outline ran past itself and back, so the second
      // waits for the next round
      const overlaps = (r: Ramp) =>
        ((r.j + 1) % ni === i && r.on + back > dist(Q[r.j], Qi)) || ((j + 1) % ni === r.i && on + r.back > dist(Qj, Q[r.i]));
      if (ramps.some(overlaps)) continue;
      ramps.push({ i, j, back, on });
      for (const k of gone) taken.add(k);
      edits.set(first, [lastK, nw]);
    }
    edited += edits.size;
    if (!edits.size) {
      out.moveTo(start[0], start[1]);
      for (const sg of segs) emitSeg(out, sg);
      out.close();
      continue;
    }
    // start at a point no edit drops, reached by a line, so the contour closes on a line
    let k = 0;
    for (let q = 0; q < n; q++) {
      if (line[q] && !taken.has(q)) {
        k = q;
        break;
      }
    }
    let firstPt = true, steps = 0;
    const put = (q: Pt) => {
      if (firstPt) out.moveTo(q[0], q[1]);
      else out.lineTo(q[0], q[1]);
      firstPt = false;
    };
    while (steps < n) {
      const e = edits.get(k);
      if (e) {
        for (const q of e[1]) put(q);
        const d = pymod(e[0] - k, n) + 1;
        k = (e[0] + 1) % n;
        steps += d;
        continue;
      }
      if (!line[k] && k + 1 < n && tag[k + 1] === tag[k]) {
        // a curve's sample: the curve is drawn at its end
      } else if (firstPt || line[k] || tag[k] < 0) put(P[k]);
      else emitSeg(out, segs[tag[k]]);
      k = (k + 1) % n;
      steps += 1;
    }
    out.close();
  }
  return [out, edited];
}

/** The ported glyph, placed in faceAdvance(advance, s); `advance` is the source's. The
 * caller deletes the path. */
/** Whether a union of `base` and `pieces` fills background that neither covers (a counter,
 * open or shut): read at a 16 by 16 grid of points over base's bounds, which costs point
 * tests where a full check costs boolean operations. */
function counterFilled(all: Path, base: Path, pieces: Path[]): boolean {
  const [x0, y0, x1, y1] = base.computeTightBounds();
  for (let a = 1; a <= 16; a++) {
    for (let b = 1; b <= 16; b++) {
      const x = x0 + ((x1 - x0) * a) / 17, y = y0 + ((y1 - y0) * b) / 17;
      if (all.contains(x, y) && !base.contains(x, y) && !pieces.some((p) => p.contains(x, y))) return true;
    }
  }
  return false;
}

/** Whether a union holds no ink beyond its parts, but for slivers a unit across. */
function unionHolds(all: Path, base: Path, pieces: Path[]): boolean {
  const ck = CK();
  let extra = op(all, base, ck.PathOp.Difference);
  for (const p of pieces) extra = opInto(extra, p, ck.PathOp.Difference);
  const holds = contourBounds(extra).every(([x0, y0, x1, y1]) => Math.max(x1 - x0, y1 - y0) <= 1);
  extra.delete();
  return holds;
}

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
  const bodies = union(drawn.map((d) => d.body));
  let out = dejog(bodies);
  bodies.delete();
  if (s.corner > 0.5) {
    // round the bodies' outer corners, as Katagami Round's corner_radius does. Rounding fills
    // the inner corners where strokes meet as well, and no CJK face does that: Ming and Gothic
    // keep a crisp corner under every junction. Rounding an outer corner only takes ink away
    // and filling an inner one only adds it, so what the rounded and the plain outline share
    // has the outer corners round and the inner ones crisp
    // Rounding only shaves corners: a piece it takes away that runs longer than three radii is
    // the rounding misreading a contour (Garamond's 글 lost its ㄹ), and so is ink the plain
    // outline lacks (Garamond's 欢, where it filled 人 between its legs). Then the glyph stays plain
    const rounded = cornerRound(out, s.corner);
    const outer = op(out, rounded, CK().PathOp.Intersect);
    rounded.delete();
    const lost = op(out, outer, CK().PathOp.Difference);
    const gained = op(outer, out, CK().PathOp.Difference);
    const sound =
      contourBounds(lost).every(([x0, y0, x1, y1]) => Math.max(x1 - x0, y1 - y0) <= 3 * s.corner) &&
      contourBounds(gained).every(([x0, y0, x1, y1]) => Math.max(x1 - x0, y1 - y0) <= 1);
    lost.delete();
    gained.delete();
    if (sound) {
      out.delete();
      out = outer;
    } else outer.delete();
  }
  const sharp = drawn.map((d) => d.sharp).filter((p) => !p.isEmpty());
  if (sharp.length) {
    // serifs, beaks and hook tips stay as sharp as the Latin draws them
    let all = union([out, ...sharp]);
    if (counterFilled(all, out, sharp)) {
      // PathOps can return a union that holds ink neither side has (Katagami Serif's 댓, whose
      // ㄷ filled): each piece is added in turn, retried nudged a hundredth of a unit, and
      // dropped where both fail, so a serif goes rather than a counter
      all.delete();
      all = simplified(out);
      for (const p of sharp) {
        for (const [dx, dy] of [[0, 0], [0.013, 0.007], [-0.011, 0.017]]) {
          const q = p.copy();
          if (dx) q.offset(dx, dy);
          const next = op(all, q, CK().PathOp.Union);
          const ok = unionHolds(next, all, [q]);
          q.delete();
          if (ok) {
            all.delete();
            all = next;
            break;
          }
          next.delete();
        }
      }
    }
    out.delete();
    out = all;
  }
  // what came after the bodies' union can jog too: a hook's wedge off a slanted stem (き).
  // The input's serifs and beaks keep theirs
  const serifs = drawn.map((d) => d.serifs).filter((p) => !p.isEmpty());
  const keep = serifs.length ? union(serifs) : null;
  const done = dejog(out, keep);
  out.delete();
  keep?.delete();
  for (const d of drawn) freeDrawn(d);
  return done;
}
