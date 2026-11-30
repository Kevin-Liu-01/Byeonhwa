// Measure a Latin font's design details from its outlines: a port of port/measure.py.
//
// Every length is in units of a 1000-unit em unless its name says it is a ratio. The letters
// measured: l and H for stems, H for the bar, o for curve contrast, stress and curve tension,
// v for the two diagonals, c for the terminal cut, l for the head and foot serifs, E for the
// beak on an arm, H, E and l for corners, the period for the dot, j and t for their tails, i
// for its dot, c, e, s, a and r for curved terminals, and x, H, n and o (with the advances of
// a to z) for proportions and spacing.
//
// Python rounds with two rules: a numpy float rounds as rint(x * 10^n) / 10^n (npRound), a
// Python float to the nearest decimal (pyRound). Each field uses the rule its type has in
// Python, so the numbers come out digit for digit the same.

import type { Path } from "canvaskit-wasm";
import { CK } from "./ck";
import type { Font } from "./font";
import { area, bbox, ray, runs, segDist, type Poly, type Pt, type Run } from "./geom";

export interface Serif {
  serif: boolean;
  reach_left?: number;
  reach_right?: number;
  depth?: number;
  tip?: number;
  flat?: number;
  slope_deg?: number;
}

export interface Terminal {
  out: number;
  cut: number | null;
  thick: number;
  /** Present for a curved end only: the ball's diameter in stems, or null for a taper. */
  ball?: number | null;
}

/** What port/measure.py's measure() returns, key for key. */
export interface Measure {
  font: string;
  wght: number | null;
  stem: number;
  stem_cap: number;
  bar: number;
  contrast_straight: number;
  cap: number;
  o_side: number;
  o_top: number;
  o_bottom: number;
  contrast_curve: number;
  stress_deg: number;
  o_width_ratio: number;
  superellipse_upper: number;
  superellipse_lower: number;
  counter_superellipse?: number;
  /** Python leaves the four diagonal keys out when v does not show two strokes; measure()
   * stops there instead, since style_from cannot go on without them. */
  diag_down_right: number;
  diag_down_right_angle: number;
  diag_down_left: number;
  diag_down_left_angle: number;
  terminal: "cut" | "curved";
  terminal_angle?: number;
  terminal_face?: number;
  foot: Serif;
  head: Serif;
  stem_top_deg?: number;
  arm?: number;
  beak?: number;
  corner_radius: number;
  corners_each: number[];
  dot_fill: number;
  dot_size: number;
  dot: "square" | "round";
  j_tail_thick: number;
  j_tail_angle?: number;
  t_tail_thick: number;
  t_tail_angle?: number;
  i_dot_size?: number;
  i_dot_fill?: number;
  i_dot?: "square" | "round";
  terminals: Record<string, Terminal>;
  xheight: number;
  xheight_ratio: number;
  n_width_ratio: number;
  n_sidebearings: number;
  o_sidebearings: number;
  counter_ratio: number;
  mean_lower_advance: number;
}

// ---- numpy and Python number rules ----

const DEG = 180 / Math.PI; // math.degrees multiplies by this
const RAD = Math.PI / 180; // math.radians multiplies by this
const P10 = [1, 10, 100, 1000];

/** np.rint: to the nearest integer, ties to even. */
function rint(y: number): number {
  if (Math.abs(y - Math.trunc(y)) === 0.5) return 2 * Math.round(y / 2);
  return Math.round(y);
}

/** round() of a numpy float: rint(x * 10^n) / 10^n. */
function npRound(x: number, n: number): number {
  return rint(x * P10[n]) / P10[n];
}

/** round() of a Python float: the nearest n-place decimal to the exact value, ties to even. */
function pyRound(x: number, n: number): number {
  if (!Number.isFinite(x) || Math.abs(x) >= 1e15) return x;
  const s = Math.abs(x).toFixed(100); // the exact binary value, to 100 places
  const dot = s.indexOf(".");
  const digits = s.slice(0, dot) + s.slice(dot + 1, dot + 1 + n);
  const rest = s.slice(dot + 1 + n);
  let v = BigInt(digits);
  const half = rest[0] === "5" && !/[1-9]/.test(rest.slice(1));
  if (rest[0] > "5" || (rest[0] === "5" && !half) || (half && v % 2n === 1n)) v += 1n;
  const out = Number(`${v}e-${n}`);
  return x < 0 ? -out : out;
}

/** Python's float %: the result takes the divisor's sign. */
function pyMod(a: number, b: number): number {
  let m = a % b;
  if (m !== 0) {
    if (m < 0 !== b < 0) m += b;
  } else {
    m = b < 0 ? -0 : 0;
  }
  return m;
}

/** np.add.reduce of float64: pairwise summation, eight accumulators per block. */
function npSum(a: readonly number[], lo = 0, n = a.length): number {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[lo + i];
    return res;
  }
  if (n <= 128) {
    const r = a.slice(lo, lo + 8);
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[lo + i + j];
    let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += a[lo + i];
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return npSum(a, lo, n2) + npSum(a, lo + n2, n - n2);
}

function npMean(a: readonly number[]): number {
  return npSum(a) / a.length;
}

/** np.linspace(a, b, n) with its endpoint. */
function linspace(a: number, b: number, n: number): number[] {
  const step = (b - a) / (n - 1);
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(i * step + a);
  out[n - 1] = b;
  return out;
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Python's comparison of (key, a, b) tuples whose a and b are points. */
function cmpFace(p: [number, Pt, Pt], q: [number, Pt, Pt]): number {
  return p[0] - q[0] || p[1][0] - q[1][0] || p[1][1] - q[1][1] || p[2][0] - q[2][0] || p[2][1] - q[2][1];
}

/** min(items, key=key) and max(items, key=key): the first of the best. */
function minBy<T>(items: readonly T[], key: (t: T) => number): T {
  let best = items[0];
  let bk = key(best);
  for (let i = 1; i < items.length; i++) {
    const k = key(items[i]);
    if (k < bk) {
      best = items[i];
      bk = k;
    }
  }
  return best;
}

function maxBy<T>(items: readonly T[], key: (t: T) => number): T {
  let best = items[0];
  let bk = key(best);
  for (let i = 1; i < items.length; i++) {
    const k = key(items[i]);
    if (k > bk) {
      best = items[i];
      bk = k;
    }
  }
  return best;
}

/** A measurement whose shape Python takes for granted; a font that breaks it stops here. */
class Unmeasurable extends Error {}

function need<T>(items: readonly T[], what: string): readonly T[] {
  if (!items.length) throw new Unmeasurable(what);
  return items;
}

/** A closed path of straight edges through the polygons, for contains(). */
function polyPath(polys: readonly Poly[]): Path {
  const path = new (CK().Path)();
  for (const poly of polys) {
    path.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) path.lineTo(poly[i][0], poly[i][1]);
    path.close();
  }
  return path;
}

// ---- the measurements ----

function nearest(rs: readonly Run[], x: number, what: string): Run {
  return minBy(need(rs, what), (r) => Math.abs((r[0] + r[1]) / 2 - x));
}

function width(r: Run | readonly [number, number]): number {
  return r[1] - r[0];
}

function stems(f: Font) {
  const l = f.polys("l");
  const [x0, y0, x1, y1] = bbox(l);
  const stem_l = width(nearest(runs(l, (y0 + y1) / 2), (x0 + x1) / 2, "l has no ink at half its height"));
  const H = f.polys("H");
  const [hx0, , hx1, cap] = bbox(H);
  const left = need(runs(H, cap * 0.25), "H has no ink at a quarter of its height")[0];
  const stem_H = width(left);
  const bar_runs = runs(H, (hx0 + hx1) / 2, "x");
  const bar = width(nearest(bar_runs, cap / 2, "H has no ink down its middle"));
  return {
    stem: npRound(stem_l, 1),
    stem_cap: npRound(stem_H, 1),
    bar: npRound(bar, 1),
    contrast_straight: npRound(bar / stem_H, 3),
    cap: npRound(cap, 1),
  };
}

/** Least squares for th ≈ a + b cos 2t + c sin 2t, by the normal equations. */
function fitCos2(ts: number[], th: number[]): [number, number, number] {
  const M = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const v = [0, 0, 0];
  for (let i = 0; i < ts.length; i++) {
    const row = [1, Math.cos(2 * ts[i]), Math.sin(2 * ts[i])];
    for (let j = 0; j < 3; j++) {
      v[j] += row[j] * th[i];
      for (let k = 0; k < 3; k++) M[j][k] += row[j] * row[k];
    }
  }
  // Gaussian elimination with partial pivoting
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    [v[c], v[p]] = [v[p], v[c]];
    for (let r = c + 1; r < 3; r++) {
      const m = M[r][c] / M[c][c];
      for (let k = c; k < 3; k++) M[r][k] -= m * M[c][k];
      v[r] -= m * v[c];
    }
  }
  const x = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = v[r];
    for (let k = r + 1; k < 3; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return [x[0], x[1], x[2]];
}

/** o: curve contrast, stress and curve tension (superellipse exponent). */
function bowl(f: Font) {
  const o = f.polys("o");
  const outer = maxBy(o, (p) => Math.abs(area(p)));
  const inner = o.filter((p) => p !== outer);
  const [x0, y0, x1, y1] = bbox([outer]);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const side = npMean(runs(o, cy).map(width));
  const tb = need(runs(o, cx, "x"), "o has no ink down its middle");
  const top = width(tb[tb.length - 1]);
  const bottom = width(tb[0]);
  // ring thickness along rays from the centre; fit a + b cos 2t + c sin 2t
  const th: number[] = [];
  const ts: number[] = [];
  for (let deg = 0; deg < 360; deg += 5) {
    const t = deg * RAD;
    const hits = ray(o, [cx, cy], [Math.cos(t), Math.sin(t)]);
    if (hits.length >= 2) {
      th.push(hits[1] - hits[0]);
      ts.push(t);
    }
  }
  if (ts.length < 3) throw new Unmeasurable("o has no ring around its centre");
  const [, b, c] = fitCos2(ts, th);
  const thick_dir = 0.5 * Math.atan2(c, b) * DEG; // direction of the thickest part
  const stress = pyMod(thick_dir + 90, 180) - 90; // thin axis tilt from vertical; + leans left at the top

  function exponent(poly: Poly, up: boolean): number {
    const [px0, py0, px1, py1] = bbox([poly]);
    const qx = (px0 + px1) / 2;
    const qy = (py0 + py1) / 2;
    const ax = (px1 - px0) / 2;
    const by = (py1 - py0) / 2;
    const ns: number[] = [];
    for (const sx of [-1, 1]) {
      const d: Pt = [sx * ax, (up ? 1 : -1) * by];
      const hit = need(ray([poly], [qx, qy], d), "o's bowl does not close around its centre")[0];
      const s = hit / Math.hypot(d[0], d[1]);
      ns.push(-Math.log(2) / Math.log(s));
    }
    return npMean(ns);
  }

  const out: Record<string, number> = {
    o_side: npRound(side, 1),
    o_top: npRound(top, 1),
    o_bottom: npRound(bottom, 1),
    contrast_curve: npRound(top / side, 3),
    stress_deg: pyRound(stress, 1),
    o_width_ratio: npRound((x1 - x0) / (y1 - y0), 3),
    superellipse_upper: pyRound(exponent(outer, true), 3),
    superellipse_lower: pyRound(exponent(outer, false), 3),
  };
  if (inner.length) {
    const cnt = maxBy(inner, (p) => Math.abs(area(p)));
    out.counter_superellipse = pyRound((exponent(cnt, true) + exponent(cnt, false)) / 2, 3);
  }
  return out;
}

/** v: perpendicular thickness of the down-right (left) and down-left (right) strokes. */
function diagonals(f: Font, xh: number) {
  const v = f.polys("v");
  const ya = xh * 0.4;
  const yb = xh * 0.62;
  const ra = runs(v, ya);
  const rb = runs(v, yb);
  const out: Record<string, number> = {};
  if (ra.length !== 2 || rb.length !== 2) return out;
  for (const [i, key] of [
    [0, "diag_down_right"],
    [1, "diag_down_left"],
  ] as const) {
    const ca = (ra[i][0] + ra[i][1]) / 2;
    const cb = (rb[i][0] + rb[i][1]) / 2;
    const ang = Math.atan2(yb - ya, cb - ca);
    const w = ((width(ra[i]) + width(rb[i])) / 2) * Math.abs(Math.sin(ang));
    out[key] = npRound(w, 1);
    out[key + "_angle"] = pyRound(ang * DEG, 1);
  }
  return out;
}

/** c: the angle of the straight face that cuts its upper terminal, from horizontal. */
function terminal(f: Font, stem: number): Partial<Measure> {
  const pen = f.outline("c");
  const [x0, y0, x1, y1] = bbox(pen.polys);
  const cx = (x0 + x1) / 2;
  const faces: [number, Pt, Pt][] = [];
  for (const [a, b] of pen.lines) {
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    if (mx > cx && dist(a, b) > 0.3 * stem && my > (y0 + y1) / 2) faces.push([my, a, b]);
  }
  if (!faces.length) return { terminal: "curved" };
  const [, a, b] = faces.reduce((m, x) => (cmpFace(x, m) > 0 ? x : m));
  let ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * DEG;
  ang = pyMod(ang + 90, 180) - 90;
  // thickness of the terminal: the face length projected across the stroke
  return { terminal: "cut", terminal_angle: pyRound(ang, 1), terminal_face: npRound(dist(a, b), 1) };
}

function profile(polys: readonly Poly[], yFrom: number, yTo: number, n = 60): [number[], Run[][]] {
  const ys = linspace(yFrom, yTo, n);
  return [ys, ys.map((y) => runs(polys, y))];
}

/** l: the foot and head serifs as reach (stems past each side), depth and tip (stems). */
function serifs(f: Font, stem: number, xh: number) {
  const l = f.polys("l");
  const [x0, y0, x1, y1] = bbox(l);
  const mid = nearest(runs(l, (y0 + y1) / 2), (x0 + x1) / 2, "l has no ink at half its height");
  const out: { foot?: Serif; head?: Serif; stem_top_deg?: number } = {};
  for (const [end, ya, yb] of [
    ["foot", y0 + 1, y0 + 0.35 * xh],
    ["head", y1 - 1, y1 - 0.35 * xh],
  ] as const) {
    const [ys, rs] = profile(l, ya, yb);
    const near = rs.map((r) => (r.length ? nearest(r, (mid[0] + mid[1]) / 2, "") : null));
    const widths = near.map((n) => (n ? width(n) : 0));
    const top = need(
      near.slice(0, 30).filter((n): n is Run => n !== null),
      `l has no ink near its ${end}`,
    );
    const first: Run = [Math.min(...top.map((n) => n[0])), Math.max(...top.map((n) => n[1]))];
    const reach_l = (mid[0] - first[0]) / stem;
    const reach_r = (first[1] - mid[1]) / stem;
    // a foot serif reaches both ways (an l's tail reaches one); a head serif may reach one
    if ((end === "foot" ? Math.min : Math.max)(reach_l, reach_r) < 0.2) {
      out[end] = { serif: false };
      continue;
    }
    const imax = widths.indexOf(Math.max(...widths));
    let depth = Math.abs(yb - ya);
    for (let i = imax; i < ys.length; i++) {
      if (widths[i] <= width(mid) * 1.04) {
        depth = Math.abs(ys[i] - ys[0]);
        break;
      }
    }
    let flat = 0;
    for (let i = imax; i < ys.length; i++) {
      if (widths[i] < widths[imax] * 0.97) {
        flat = Math.abs(ys[i] - ys[0]);
        break;
      }
    }
    // tip: height of the serif just inside its outer end, on the wider side
    const tx = reach_l >= reach_r ? first[0] + 0.06 * (mid[0] - first[0]) : first[1] - 0.06 * (first[1] - mid[1]);
    const tr = runs(l, tx, "x");
    const tip_run: Run = tr.length
      ? minBy(tr, (r) => (end === "foot" ? Math.abs(r[0] - y0) : Math.abs(r[1] - y1)))
      : [0, 0];
    const tip = width(tip_run);
    // slope of the serif's outer edge across the stem (a sloped head reads as a wedge)
    const sa = runs(l, mid[0] + 0.1 * stem, "x");
    const sb = runs(l, mid[1] - 0.1 * stem, "x");
    let slope = 0.0;
    if (end === "head" && sa.length && sb.length) {
      slope = Math.atan2(Math.max(...sb.map((r) => r[1])) - Math.max(...sa.map((r) => r[1])), width(mid) * 0.8) * DEG;
    }
    out[end] = {
      serif: true,
      reach_left: npRound(reach_l, 3),
      reach_right: npRound(reach_r, 3),
      depth: npRound(depth / stem, 3),
      tip: npRound(tip / stem, 3),
      flat: npRound(flat / stem, 3),
      slope_deg: pyRound(slope, 1),
    };
  }
  // the top of a sans l: its cut angle
  const sa = runs(l, mid[0] + 0.1 * stem, "x");
  const sb = runs(l, mid[1] - 0.1 * stem, "x");
  if (sa.length && sb.length) {
    out.stem_top_deg = pyRound(
      Math.atan2(Math.max(...sb.map((r) => r[1])) - Math.max(...sa.map((r) => r[1])), width(mid) * 0.8) * DEG,
      1,
    );
  }
  return out as { foot: Serif; head: Serif; stem_top_deg?: number };
}

/** E: how far the end of the top arm runs past the arm's thickness, in stems. */
function beak(f: Font, stem: number) {
  const E = f.polys("E");
  const [x0, , x1] = bbox(E);
  const end = runs(E, x1 - 0.12 * stem, "x");
  const mid = runs(E, x0 + 1.6 * stem + 0.3 * (x1 - x0 - 1.6 * stem), "x");
  if (!end.length || !mid.length) return {};
  const arm_end = maxBy(end, (r) => r[1]);
  const arm = maxBy(mid, (r) => r[1]);
  return { arm: npRound(width(arm), 1), beak: npRound((width(arm_end) - width(arm)) / stem, 3) };
}

/** Radius at outer corners (H bottom left, E top left, l top right), in stems. */
function corners(f: Font, stem: number) {
  const rs: number[] = [];
  for (const [ch, cx, cy] of [
    ["H", 0, 0],
    ["E", 0, 1],
    ["l", 1, 1],
    ["H", 1, 1],
  ] as const) {
    const ps = f.polys(ch, 48);
    const b = bbox(ps);
    const pt: Pt = [cx ? b[2] : b[0], cy ? b[3] : b[1]];
    let d = Infinity;
    for (const p of ps) for (const q of p) d = Math.min(d, Math.hypot(q[0] - pt[0], q[1] - pt[1]));
    rs.push(d / (Math.SQRT2 - 1) / stem);
  }
  // the smallest: a sloped head or a serif's tip can only make a corner look softer
  return { corner_radius: pyRound(Math.min(...rs), 3), corners_each: rs.map((r) => npRound(r, 3)) };
}

function dot(f: Font, stem: number) {
  const ps = f.polys(".", 48);
  const [x0, y0, x1, y1] = bbox(ps);
  let s = 0;
  for (const p of ps) s += area(p);
  const fill = Math.abs(s) / ((x1 - x0) * (y1 - y0));
  return {
    dot_fill: npRound(fill, 3),
    dot_size: npRound((x1 - x0) / stem, 3),
    dot: (fill > 0.9 ? "square" : "round") as "square" | "round",
  };
}

const LOWER = "abcdefghijklmnopqrstuvwxyz";

function proportions(f: Font, stem: number) {
  const xh = bbox(f.polys("x"))[3];
  const cap = bbox(f.polys("H"))[3];
  const n = f.polys("n");
  const [nx0, , nx1] = bbox(n);
  const nr = runs(n, xh * 0.45);
  const counter = nr.length >= 2 ? nr[1][0] - nr[0][1] : NaN;
  const adv_n = f.advance(f.glyph("n")!);
  const adv_o = f.advance(f.glyph("o")!);
  const o = bbox(f.polys("o"));
  const mean_adv = npMean([...LOWER].map((c) => f.advance(f.glyph(c)!)));
  return {
    xheight: npRound(xh, 1),
    xheight_ratio: npRound(xh / cap, 3),
    n_width_ratio: npRound((nx1 - nx0) / xh, 3),
    n_sidebearings: npRound((adv_n - (nx1 - nx0)) / adv_n, 3),
    o_sidebearings: npRound((adv_o - (o[2] - o[0])) / adv_o, 3),
    counter_ratio: npRound(counter / stem, 3),
    mean_lower_advance: pyRound(mean_adv, 1),
  };
}

/** j: its tail is the Latin stroke a CJK vertical hook (竖钩) answers to. The thickness just
 * inside the tail's end (stems) and, when the end is a straight cut, its angle. */
function jTail(f: Font, stem: number) {
  const pen = f.outline("j");
  const polys = pen.polys;
  const [x0, y0, , y1] = bbox(polys);
  const tr = runs(polys, x0 + 0.12 * stem, "x");
  const thick = tr.length ? Math.min(...tr.map(width)) : NaN;
  const faces: [number, Pt, Pt][] = [];
  for (const [a, b] of pen.lines) {
    if (
      Math.max(a[1], b[1]) < 0.3 * (y1 + Math.abs(y0)) + y0 &&
      dist(a, b) > 0.3 * stem &&
      Math.min(a[0], b[0]) < x0 + 0.5 * stem
    ) {
      faces.push([Math.min(a[0], b[0]), a, b]);
    }
  }
  const out: { j_tail_thick: number; j_tail_angle?: number } = { j_tail_thick: npRound(thick / stem, 3) };
  if (faces.length) {
    const [, a, b] = faces.reduce((m, x) => (cmpFace(x, m) < 0 ? x : m));
    const ang = pyMod(Math.atan2(b[1] - a[1], b[0] - a[0]) * DEG + 90, 180) - 90;
    out.j_tail_angle = pyRound(ang, 1);
  }
  return out;
}

/** t: its foot turns right and up; the Latin stroke a rising CJK hook (斜钩, 卧钩) answers
 * to. Thickness just inside the tail's end (stems) and its cut angle. */
function tTail(f: Font, stem: number) {
  const pen = f.outline("t");
  const polys = pen.polys;
  const [, y0, x1, y1] = bbox(polys);
  const tr = runs(polys, x1 - 0.12 * stem, "x");
  const low: Run = tr.length ? minBy(tr, (r) => r[0]) : [0, 0];
  const faces: [number, Pt, Pt][] = [];
  for (const [a, b] of pen.lines) {
    if (
      Math.max(a[0], b[0]) > x1 - 0.5 * stem &&
      Math.min(a[1], b[1]) < 0.35 * (y1 - y0) + y0 &&
      dist(a, b) > 0.3 * stem
    ) {
      faces.push([Math.max(a[0], b[0]), a, b]);
    }
  }
  const out: { t_tail_thick: number; t_tail_angle?: number } = { t_tail_thick: npRound(width(low) / stem, 3) };
  if (faces.length) {
    const [, a, b] = faces.reduce((m, x) => (cmpFace(x, m) > 0 ? x : m));
    out.t_tail_angle = pyRound(pyMod(Math.atan2(b[1] - a[1], b[0] - a[0]) * DEG + 90, 180) - 90, 1);
  }
  return out;
}

/** i: its dot, the other Latin dot beside the period. */
function iDot(f: Font, stem: number) {
  const pen = f.outline("i", 48);
  const xh = bbox(f.polys("x"))[3];
  // above the x-height: not a head serif
  const dots = pen.polys.filter((p) => Math.min(...p.map((q) => q[1])) > 1.02 * xh);
  if (!dots.length) return {};
  const [x0, y0, x1, y1] = bbox(dots);
  let s = 0;
  for (const p of dots) s += area(p);
  const fill = Math.abs(s) / ((x1 - x0) * (y1 - y0));
  return {
    i_dot_size: npRound((x1 - x0) / stem, 3),
    i_dot_fill: npRound(fill, 3),
    i_dot: (fill > 0.9 ? "square" : "round") as "square" | "round",
  };
}

// the curved terminals a CJK stroke end can borrow, each found near a corner of its letter's
// box: (letter, x share, y share)
export const TERMINALS: Record<string, [string, number, number]> = {
  c_top: ["c", 1.0, 0.8],
  c_bottom: ["c", 1.0, 0.2],
  e_bottom: ["e", 1.0, 0.2],
  s_top: ["s", 1.0, 0.8],
  s_bottom: ["s", 0.0, 0.2],
  a_top: ["a", 0.0, 0.85],
  r_arm: ["r", 1.0, 0.85],
};

/** The diameter of the largest circle inside the letter that reaches the terminal's tip:
 * a ball's size, or the stroke's own width where it ends in a taper or a cut. */
function endCircle(polys: readonly Poly[], target: Pt, outDir: Pt, stem: number): number {
  const near: Pt[] = [];
  for (const p of polys) for (const q of p) if (Math.hypot(q[0] - target[0], q[1] - target[1]) < 1.6 * stem) near.push(q);
  if (!near.length) return 0.0;
  const tip = maxBy(near, (q) => q[0] * outDir[0] + q[1] * outDir[1]);
  // np.mgrid[-stem:stem:3, -stem:stem:3] around the tip, inside 0.8 stems of it
  const size = Math.ceil((stem - -stem) / 3);
  const cand: Pt[] = [];
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      const q: Pt = [i * 3 + -stem + tip[0], j * 3 + -stem + tip[1]];
      if (Math.hypot(q[0] - tip[0], q[1] - tip[1]) <= 0.8 * stem) cand.push(q);
    }
  }
  const path = polyPath(polys);
  let g: Pt[];
  try {
    g = cand.filter((q) => path.contains(q[0], q[1]));
  } finally {
    path.delete();
  }
  if (!g.length) return 0.0;
  const r = segDist(g, polys);
  let best = 0;
  for (let i = 0; i < g.length; i++) {
    const reach = Math.hypot(g[i][0] - tip[0], g[i][1] - tip[1]) <= r[i] + 0.12 * stem;
    const v = reach ? r[i] : 0.0;
    if (v > best) best = v;
  }
  return 2 * best;
}

const BALL = 1.6; // a curved end this many hairlines wide (o's top) and at least 0.7 stems is a ball

/** For each curved terminal: the direction it points out of its letter, the angle of its cut
 * (null when it ends in a curve: a ball or a teardrop), its thickness in stems, and for a
 * curved end, the ball's diameter in stems (null when it tapers instead). */
function terminals(f: Font, stem: number, hairline: number): Record<string, Terminal> {
  const out: Record<string, Terminal> = {};
  for (const [key, [ch, sx, sy]] of Object.entries(TERMINALS)) {
    const pen = f.outline(ch);
    const [x0, y0, x1, y1] = bbox(pen.polys);
    const target: Pt = [x0 + sx * (x1 - x0), y0 + sy * (y1 - y0)];
    const faces: [number, Pt, Pt][] = [];
    for (const [a, b] of pen.lines) {
      const m: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (dist(a, b) > 0.3 * stem && dist(m, target) < 1.6 * stem) faces.push([dist(m, target), a, b]);
    }
    if (faces.length) {
      const [, a, b] = faces.reduce((m, x) => (cmpFace(x, m) < 0 ? x : m));
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const L = dist(a, b);
      const t: Pt = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      let n: Pt = [-t[1], t[0]];
      const path = polyPath(pen.polys);
      try {
        if (path.contains(mid[0] + n[0] * 3, mid[1] + n[1] * 3)) n = [-n[0], -n[1]];
      } finally {
        path.delete();
      }
      const ang = pyMod(Math.atan2(t[1], t[0]) * DEG + 90, 180) - 90;
      out[key] = {
        out: pyRound(Math.atan2(n[1], n[0]) * DEG, 1),
        cut: pyRound(ang, 1),
        thick: npRound(L / stem, 3),
      };
    } else {
      // a curved end: point out from the letter's centre, thickness across the stroke there
      const c: Pt = [(x0 + x1) / 2, (y0 + y1) / 2];
      const h = Math.max(Math.hypot(target[0] - c[0], target[1] - c[1]), 1e-9);
      const n: Pt = [(target[0] - c[0]) / h, (target[1] - c[1]) / h];
      const hits = ray(pen.polys, c, n);
      const thick = hits.length >= 2 ? hits[hits.length - 1] - hits[hits.length - 2] : stem;
      const D = endCircle(pen.polys, target, n, stem);
      const ball = D >= BALL * hairline && D >= 0.7 * stem ? D / stem : null;
      out[key] = {
        out: pyRound(Math.atan2(n[1], n[0]) * DEG, 1),
        cut: null,
        thick: npRound(thick / stem, 3),
        ball: ball ? npRound(ball, 3) : null,
      };
    }
  }
  return out;
}

// the characters whose outlines measure() reads; it also averages the advances of a to z
const OUTLINES = "HEacehijlnorstvx.";

/** The characters measure() needs that the font lacks (no glyph, or a glyph with no outline),
 * capitals first, then small letters, then the period. */
export function missingLetters(f: Font): string[] {
  const missing = new Set<string>();
  for (const ch of OUTLINES) if (f.glyph(ch) === null || !f.polys(ch).length) missing.add(ch);
  for (const ch of LOWER) if (f.glyph(ch) === null) missing.add(ch);
  return [..."HE" + LOWER + "."].filter((ch) => missing.has(ch));
}

function nameList(chars: string[]): string {
  const names = chars.map((c) => (c === "." ? "the period" : c));
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function measure(f: Font): Measure {
  const family = f.family || "This font";
  const missing = missingLetters(f);
  if (missing.length) {
    throw new Error(`${family} has no ${nameList(missing)}, which Byeonhwa measures.`);
  }
  try {
    const s = stems(f);
    const p = proportions(f, s.stem);
    const out = { font: f.family, wght: f.wght } as Measure;
    Object.assign(out, s);
    Object.assign(out, bowl(f));
    const diag = diagonals(f, p.xheight);
    if (!("diag_down_left" in diag)) {
      throw new Unmeasurable("v does not show two strokes at 40% and 62% of the x-height");
    }
    Object.assign(out, diag);
    Object.assign(out, terminal(f, s.stem));
    Object.assign(out, serifs(f, s.stem, p.xheight));
    Object.assign(out, beak(f, s.stem_cap));
    Object.assign(out, corners(f, s.stem));
    Object.assign(out, dot(f, s.stem));
    Object.assign(out, jTail(f, s.stem));
    Object.assign(out, tTail(f, s.stem));
    Object.assign(out, iDot(f, s.stem));
    out.terminals = terminals(f, s.stem, out.o_top);
    Object.assign(out, p);
    return out;
  } catch (err) {
    if (err instanceof Unmeasurable) throw new Error(`${family} cannot be measured: its ${err.message}.`);
    throw err;
  }
}
