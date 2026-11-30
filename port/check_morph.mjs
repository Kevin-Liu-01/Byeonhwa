// The story build's check on the morph: it runs the page's own motion (site/components/
// morph.ts) over every move of every input, in both layouts, and fails when
//   - a stroke thins to a neck on its way: along its median, a width under the widths on
//     both sides of it by more than either end of the move has (widths are read between
//     the stroke's two sides, away from its ends), or
//   - a stroke gets thinner than the input's thinnest Latin stroke, or than both ends of
//     its move, or
//   - the last frame of a move is not the glyph it lands on, or a frame near the landing
//     shows the strokes and the outline at once (a doubled, grey outline).
//
//   node port/check_morph.mjs [site/public/story]     prints one line per move
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { between, CAP, K, move, N, Places, same, SIDE, slide } from "../site/components/morph.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const STEPS = 40; // frames sampled along each stroke's move
const NECK = 0.15; // a neck deeper than the deeper end of the move by this share fails
const FLOOR = 0.9; // a width under this share of the floor fails
const LAND = 0.002; // share of the glyph's ink that may differ at the landing
const GHOST = 0.02; // more half-covered ink than the outline's own edges have, as a share

// ---- widths ------------------------------------------------------------------------------------

/** The stroke's width at each inner point of its median (its first and last fifth are
 * the ends, which change shape on purpose): the distance from the point to the nearest
 * stretch of the left side plus the distance to the nearest stretch of the right side.
 * `sides` gives each side's first and last sample; by default the layout of morph.ts. */
export function widths(px, py, mx, my, sides = [[0, SIDE - 1], [SIDE + CAP, 2 * SIDE + CAP - 1]]) {
  const out = [], n = mx.length;
  const near = (x, y, [i0, i1]) => {
    let best = Infinity;
    for (let i = i0; i < i1; i++) {
      const ax = px[i], ay = py[i], ex = px[i + 1] - ax, ey = py[i + 1] - ay;
      const L2 = ex * ex + ey * ey || 1e-12;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / L2));
      best = Math.min(best, Math.hypot(x - ax - t * ex, y - ay - t * ey));
    }
    return best;
  };
  for (let j = Math.round(n / 5); j <= n - 1 - Math.round(n / 5); j++) out.push(near(mx[j], my[j], sides[0]) + near(mx[j], my[j], sides[1]));
  return out;
}

/** How far the deepest dip in a width profile falls under the widths on both sides of it. */
export function neck(w) {
  let deep = 0;
  for (let j = 1; j < w.length - 1; j++) {
    let before = 0, after = 0;
    for (let i = 0; i < j; i++) before = Math.max(before, w[i]);
    for (let i = j + 1; i < w.length; i++) after = Math.max(after, w[i]);
    const side = Math.min(before, after);
    if (side > 0) deep = Math.max(deep, 1 - w[j] / side);
  }
  return deep;
}

// ---- pixels --------------------------------------------------------------------------------------

/** Polygons from SVG path data (M L Q C Z, absolute), curves cut into short lines. */
export function flattenD(d, X = 0, Y = 0, k = 1) {
  const polys = [];
  let cur = [], x = 0, y = 0;
  const tok = d.match(/[MLQCZ]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const P = (a, b) => [X + a * k, Y + b * k];
  for (let i = 0; i < tok.length; ) {
    const c = tok[i++];
    const n = () => parseFloat(tok[i++]);
    if (c === "M") {
      if (cur.length > 2) polys.push(cur);
      x = n(); y = n();
      cur = [P(x, y)];
    } else if (c === "L") {
      x = n(); y = n();
      cur.push(P(x, y));
    } else if (c === "Q") {
      const x1 = n(), y1 = n(), x2 = n(), y2 = n();
      for (let s = 1; s <= 8; s++) {
        const t = s / 8, u = 1 - t;
        cur.push(P(u * u * x + 2 * u * t * x1 + t * t * x2, u * u * y + 2 * u * t * y1 + t * t * y2));
      }
      x = x2; y = y2;
    } else if (c === "C") {
      const x1 = n(), y1 = n(), x2 = n(), y2 = n(), x3 = n(), y3 = n();
      for (let s = 1; s <= 12; s++) {
        const t = s / 12, u = 1 - t;
        cur.push(P(u ** 3 * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3,
          u ** 3 * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3));
      }
      x = x3; y = y3;
    } else if (c === "Z") {
      if (cur.length > 2) polys.push(cur);
      cur = [];
    }
  }
  if (cur.length > 2) polys.push(cur);
  return polys;
}

/** A canvas of coverage (0 to 1) at `scale` pixels per stage unit, 4 by 4 samples a pixel. */
export class Raster {
  constructor(W, H, scale) {
    this.w = Math.ceil(W * scale);
    this.h = Math.ceil(H * scale);
    this.s = scale;
    this.a = new Float32Array(this.w * this.h);
  }
  /** Fill polygons (arrays of [x, y]) nonzero or even-odd, at opacity alpha, over what is there. */
  fill(polys, alpha = 1, evenodd = false) {
    const SS = 4, { w, h, s } = this;
    const cov = new Float32Array(w * h);
    const edges = [];
    for (const p of polys)
      for (let i = 0; i < p.length; i++) {
        const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length];
        if (y0 !== y1) edges.push([x0 * s * SS, y0 * s * SS, x1 * s * SS, y1 * s * SS]);
      }
    let lo = Infinity, hi = -Infinity;
    for (const e of edges) {
      lo = Math.min(lo, e[1], e[3]);
      hi = Math.max(hi, e[1], e[3]);
    }
    const r0 = Math.max(0, Math.floor(lo)), r1 = Math.min(h * SS - 1, Math.ceil(hi));
    for (let r = r0; r <= r1; r++) {
      const yc = r + 0.5, xs = [];
      for (const [x0, y0, x1, y1] of edges) {
        if ((yc >= y0) !== (yc >= y1)) xs.push([x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0), y1 > y0 ? 1 : -1]);
      }
      xs.sort((p, q) => p[0] - q[0]);
      let wind = 0;
      for (let i = 0; i < xs.length - 1; i++) {
        wind += xs[i][1];
        const inside = evenodd ? (i + 1) % 2 === 1 : wind !== 0;
        if (!inside) continue;
        const a = Math.max(0, Math.ceil(xs[i][0] - 0.5)), b = Math.min(w * SS - 1, Math.floor(xs[i + 1][0] - 0.5));
        const row = Math.floor(r / SS) * w;
        for (let c = a; c <= b; c++) cov[row + Math.floor(c / SS)] += 1 / (SS * SS);
      }
    }
    for (let i = 0; i < cov.length; i++) {
      const c = Math.min(1, cov[i]) * alpha;
      this.a[i] = c + this.a[i] * (1 - c);
    }
    return this;
  }
}

/** The share of the ink that is half covered: edges alone give a little, a doubled outline a lot. */
export function grey(R) {
  let ink = 0, half = 0;
  for (const v of R.a) {
    if (v > 0.5) ink++;
    if (v > 0.15 && v < 0.85) half++;
  }
  return ink ? half / ink : 0;
}

/** The share of the ink of A that B differs from by more than half a pixel's coverage. */
export function differ(A, B) {
  let ink = 0, bad = 0;
  for (let i = 0; i < A.a.length; i++) {
    if (A.a[i] > 0.5 || B.a[i] > 0.5) ink++;
    if (Math.abs(A.a[i] - B.a[i]) > 0.5) bad++;
  }
  return ink ? bad / ink : 0;
}

// ---- the check -----------------------------------------------------------------------------------

const BOX = { wide: [1600, 900], narrow: [900, 1600] };

function outlineRaster(data, st, W, H, scale) {
  const R = new Raster(W, H, scale);
  for (const [gid, X, Y, k] of st.inst) R.fill(flattenD(data.glyphs[gid].d, X, Y, k), 1, true);
  return R;
}

function frameRaster(P, A, B, t, W, H, scale) {
  const R = new Raster(W, H, scale);
  move(P, A, B, t, W, (px, py, alpha) => {
    if (alpha <= 0.002) return;
    const poly = Array.from({ length: K }, (_, i) => [px[i], py[i]]);
    R.fill([poly], alpha);
  });
  return R;
}

/** Every number the check reads, for one input. */
export function measure(data) {
  const rows = [];
  for (const lay of ["wide", "narrow"]) {
    const [W, H] = BOX[lay];
    const stages = data.stages[lay];
    const P = new Places(data.glyphs);
    for (let i = 0; i + 1 < stages.length; i++) {
      const A = stages[i], B = stages[i + 1];
      let neckOver = 0, neckMax = 0, thinUnder = Infinity, strokes = 0;
      const px = new Float32Array(K), py = new Float32Array(K);
      const med = { x: new Float32Array(N), y: new Float32Array(N) };
      for (const [ia, ka, ib, kb, rev] of B.link ?? []) {
        if (ia < 0 || ib < 0) continue;
        strokes++;
        const a = P.get(A, ia, ka), b = P.get(B, ib, kb, !!rev);
        const kA = A.inst[ia][3], kB = B.inst[ib][3];
        // the page's own choice: a stroke that only moves slides, any other changes shape
        const step = same(A, B, ia, ka, ib, kb, rev)
          ? (tl, px, py, m) => {
              slide(a, b, tl, px, py);
              const lift = Math.sin(Math.PI * tl) * 0.18, dx = b.cx - a.cx, dy = b.cy - a.cy;
              if (m) for (let j = 0; j < N; j++) {
                m.x[j] = a.mx[j] + (b.mx[j] - a.mx[j]) * tl - dy * lift;
                m.y[j] = a.my[j] + (b.my[j] - a.my[j]) * tl + dx * lift;
              }
            }
          : (tl, px, py, m) => between(a, b, tl, px, py, m);
        const ends = [0, 1].map((tl) => {
          step(tl, px, py);
          const src = tl ? b : a;
          return widths(px, py, src.mx, src.my);
        });
        const deepEnd = Math.max(neck(ends[0]), neck(ends[1]));
        neckMax = Math.max(neckMax, deepEnd);
        const thinEnd = [Math.min(...ends[0]), Math.min(...ends[1])];
        for (let s = 1; s < STEPS; s++) {
          const tl = s / STEPS;
          step(tl, px, py, med);
          const w = widths(px, py, med.x, med.y);
          neckOver = Math.max(neckOver, neck(w) - deepEnd);
          neckMax = Math.max(neckMax, neck(w));
          const floor = Math.min(data.thin * (kA + (kB - kA) * tl), thinEnd[0] + (thinEnd[1] - thinEnd[0]) * tl);
          thinUnder = Math.min(thinUnder, Math.min(...w) / floor);
        }
      }
      // the landing: frames near the end of the move against the outline they land on
      let land = 0, ghost = 0;
      if (!B.off) {
        const scale = lay === "wide" ? 0.5 : 0.4;
        const O = outlineRaster(data, B, W, H, scale);
        const base = grey(O);
        land = differ(frameRaster(P, A, B, 1 - 1e-6, W, H, scale), O);
        for (const t of [0.8, 0.9, 0.95, 0.99, 1 - 1e-6]) ghost = Math.max(ghost, grey(frameRaster(P, A, B, t, W, H, scale)) - base);
      }
      // and the start: the first frame against the outline the move leaves
      let leave = 0;
      if (!A.off) {
        const scale = lay === "wide" ? 0.5 : 0.4;
        leave = differ(frameRaster(P, A, B, 1e-6, W, H, scale), outlineRaster(data, A, W, H, scale));
      }
      rows.push({ lay, move: `${A.key}>${B.key}`, strokes, neckOver, neckMax, thinUnder, land, leave, ghost });
    }
  }
  return rows;
}

function main() {
  const dir = process.argv[2] ?? path.join(here, "../site/public/story");
  let bad = 0;
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const r of measure(data)) {
      const fails = [];
      if (r.neckOver > NECK) fails.push("neck");
      if (r.thinUnder < FLOOR) fails.push("thin");
      if (r.land > LAND || r.leave > LAND) fails.push("landing");
      if (r.ghost > GHOST) fails.push("doubled");
      bad += fails.length ? 1 : 0;
      console.log(`${fails.length ? "FAIL" : "ok  "} ${f.padEnd(14)} ${r.lay.padEnd(6)} ${r.move.padEnd(12)} ` +
        `strokes ${String(r.strokes).padStart(3)}  neck +${r.neckOver.toFixed(3)} (deepest ${r.neckMax.toFixed(2)})  thinnest ${r.thinUnder.toFixed(2)} of floor  ` +
        `start ${(r.leave * 100).toFixed(2)}%  landing ${(r.land * 100).toFixed(2)}%  grey +${(r.ghost * 100).toFixed(2)}%` +
        (fails.length ? `  (${fails.join(", ")})` : ""));
    }
  }
  if (bad) {
    console.error(`check_morph: ${bad} move${bad > 1 ? "s" : ""} failed`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
