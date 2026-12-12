// The cloud 永 multiplies into: Byeonhwa's own glyphs, wave by wave of scripts, budding from
// each other as the reader scrolls. Everything here is a pure function of the scroll
// position, so the page draws only when the reader moves.

export type CloudGlyph = { d: string; b: [number, number, number, number] };
export type CloudData = { waves: { key: string; caption: string; mark?: string[]; gids: string[] }[]; glyphs: Record<string, CloudGlyph> };

export const NMAX = { wide: 640, narrow: 380 } as const;
export const BOX = { wide: [1600, 900], narrow: [900, 1600] } as const; // the stage, in box units
export const SEED = { wide: 600, narrow: 760 } as const; // 永's em on its stage, in box units
const WAVE_ENDS = [18, 46, 90, 150]; // glyphs in the cloud when each wave of scripts is complete
const WAVE_V = [0.3, 0.47, 0.62, 0.76]; // where in the cloud's scroll each wave completes
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const SPACING = 0.72; // em: the phyllotaxis step, about one glyph and a half apart
export const BUD = 0.035; // share of the cloud's scroll a glyph takes to bud from its parent
const ZOOM = 0.36; // the camera pulls back as the cloud's count to this power
const GAP = 0.06; // em of paper kept between two glyphs' ink at rest
const FLOOR = 0.4; // em: no glyph is shrunk below this to clear its neighbours
const SEED_INK = 0.47; // half of 永's ink box, in its em (0.41 to 0.465 across the inputs)
// From the second wave on, a wave's glyphs bud where the ring has grown past the screen's edge.
// So each later wave sends heralds: its first glyphs bud from 永 into the middle at the size
// the Hanzi wave had, hold there in the vermilion while the wave's caption shows, then settle to
// their own places. Meanwhile the waves before it step back, so the vermilion stands out.
const HERALDS = { wide: [0, 6, 6, 6], narrow: [0, 5, 5, 5] }; // per wave; the last wave's take its five scripts in turn
const HERALD_REF = 0.165; // cloud scroll at which the Hanzi wave's glyphs have the heralds' size
const SETTLE = 0.05; // share of the cloud's scroll in which heralds fly to their places
const BACK = 0.7; // how far the earlier waves fade back while a later wave buds
const BACK_IN = 0.03, BACK_OUT = 0.05; // the step back's ramp in, and its release after the last wave
const CLEAR = 0.85; // how far a stepped-back glyph under a lit herald fades further, so the herald stands clear
// a herald is a whole letter: these first, where the wave has them (a dotless or joining form,
// a vowel sign or a half form would read as something else)
const HERALD_FIRST: Record<string, string> = { ar: "مبنت", de: "नमकत", he: "שםאב", th: "สกดม" };

export type Layout = {
  n: number;
  x: Float32Array; // em from 永's centre
  y: Float32Array;
  s: Float32Array; // size, in 永's em
  parent: Int32Array;
  gid: string[];
  birth: Float32Array; // cloud scroll (0 to 1) where each glyph starts to bud
  phi: Float32Array; // order of dissolving, 0 first
  wave: Int8Array; // the wave each glyph comes with, or -1 for 永 and the glyphs after the last wave
  anchors: [number, number][]; // (cloud scroll, count)
  hx: Float32Array; // a herald's spot in the middle, in the em of zRef (NaN if not a herald)
  hy: Float32Array;
  hs: Float32Array;
  zRef: number;
  hw: Float32Array; // half the ink box per em of size
  hh: Float32Array;
  heralds: number[][]; // per wave, its heralds
  memo: { v: number; boxes: [number, number, number, number][] }; // the current heralds' ink boxes at v
};

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The count of glyphs at cloud scroll v: log-linear between the waves' anchors. */
export function countAt(anchors: [number, number][], v: number) {
  if (v <= 0) return 0;
  for (let i = 1; i < anchors.length; i++) {
    const [v0, c0] = anchors[i - 1], [v1, c1] = anchors[i];
    if (v <= v1) {
      const t = (v - v0) / (v1 - v0);
      return Math.exp(Math.log(1 + c0) + (Math.log(1 + c1) - Math.log(1 + c0)) * t) - 1;
    }
  }
  return anchors[anchors.length - 1][1];
}

function birthOf(anchors: [number, number][], i: number) {
  for (let k = 1; k < anchors.length; k++) {
    const [v0, c0] = anchors[k - 1], [v1, c1] = anchors[k];
    if (i <= c1) return v0 + ((Math.log(1 + i) - Math.log(1 + c0)) / (Math.log(1 + c1) - Math.log(1 + c0))) * (v1 - v0);
  }
  return 1;
}

/** Where each glyph of the cloud sits, what it is, and when it buds. Deterministic. */
export function layout(cloud: CloudData, lay: "wide" | "narrow", aspect: number): Layout {
  const n = NMAX[lay];
  const r = rng(lay === "wide" ? 20261129 : 11292026);
  const waves = cloud.waves.filter((w) => w.gids.length);
  const ends = WAVE_ENDS.slice(0, waves.length);
  const anchors: [number, number][] = [[0, 0], ...ends.map((c, i): [number, number] => [WAVE_V[i], c]), [1, n - 1]];
  const x = new Float32Array(n), y = new Float32Array(n), s = new Float32Array(n), birth = new Float32Array(n), phi = new Float32Array(n);
  const parent = new Int32Array(n).fill(-1);
  const wave = new Int8Array(n).fill(-1);
  const gid: string[] = new Array(n).fill("");
  const fx = Math.sqrt(aspect); // an ellipse as wide as the screen, at the same density
  const all = waves.flatMap((w) => w.gids);
  const order = waves.map((w, k) => (k === waves.length - 1 && k > 0 ? byScript(w.gids) : w.gids.slice()));
  const hw = new Float32Array(n), hh = new Float32Array(n); // half the ink box per em of size
  s[0] = 1;
  phi[0] = 1;
  hw[0] = hh[0] = SEED_INK;
  for (let i = 1; i < n; i++) {
    const rad = SPACING * Math.sqrt(i + 0.8) * (1 + (r() - 0.5) * 0.1);
    const th = i * GOLDEN + (r() - 0.5) * 0.2;
    x[i] = rad * Math.cos(th) * fx;
    y[i] = (rad * Math.sin(th)) / fx;
    s[i] = i <= 8 ? 0.8 + 0.12 * r() : 0.56 + 0.34 * r();
    let w = ends.findIndex((c) => i <= c);
    wave[i] = w;
    if (w < 0) gid[i] = all[Math.floor(r() * all.length)];
    else {
      const start = w === 0 ? 1 : ends[w - 1] + 1;
      const k = i - start;
      const list = order[w];
      if (k > 0 && k % list.length === 0) {
        // a fresh order for each pass after the first
        for (let a = list.length - 1; a > 0; a--) {
          const b = Math.floor(r() * (a + 1));
          [list[a], list[b]] = [list[b], list[a]];
        }
      }
      gid[i] = list[k % list.length];
    }
    // a letter is drawn at its own size in its em (Hebrew, Greek, Arabic sit well inside
    // it): each glyph is sized by its ink, so every script reads at one size in the cloud
    const g = cloud.glyphs[gid[i]];
    if (g) s[i] = Math.min(0.95, s[i] * Math.min(1.6, Math.max(0.85, 820 / Math.max(g.b[2] - g.b[0], g.b[3] - g.b[1], 1))));
    hw[i] = g ? (g.b[2] - g.b[0]) / 2000 : SEED_INK;
    hh[i] = g ? (g.b[3] - g.b[1]) / 2000 : SEED_INK;
    birth[i] = birthOf(anchors, i);
    phi[i] = r();
    // at rest no glyph touches another: each is shrunk until its ink box clears, on x or
    // on y, the ink box of every glyph placed before it, by GAP. Portrait screens squeeze
    // the cloud sideways, so this is what keeps 어 off カ at 390. A glyph that would have
    // to shrink below FLOOR moves outward along its radius until it fits at FLOOR.
    // Budding may overlap
    const fit = () => {
      let cap = s[i];
      for (let j = 0; j < i; j++) {
        const ax = Math.abs(x[j] - x[i]), ay = Math.abs(y[j] - y[i]);
        if (ax > 2.2 || ay > 2.2) continue;
        const clear = Math.max((ax - s[j] * hw[j] - GAP) / hw[i], (ay - s[j] * hh[j] - GAP) / hh[i]);
        if (clear < cap) cap = clear;
      }
      return cap;
    };
    let cap = fit();
    for (let step = 0; cap < FLOOR && step < 60; step++) {
      const len = Math.hypot(x[i], y[i]) || 1;
      x[i] += (x[i] / len) * 0.04;
      y[i] += (y[i] / len) * 0.04;
      cap = fit();
    }
    s[i] = Math.max(FLOOR, cap);
    let best = Infinity;
    for (let j = 0; j < i; j++) {
      const d = (x[j] - x[i]) ** 2 + (y[j] - y[i]) ** 2;
      if (d < best) {
        best = d;
        parent[i] = j;
      }
    }
  }
  // heralds: each later wave's first glyphs, on spots spread over the part of the screen the
  // stage shows (an ellipse inside it, clear of the edges and of the caption at the foot), at
  // the Hanzi wave's size as near as they fit. A second generator, so the cloud is unchanged
  const zRef = Math.pow(1 + countAt(anchors, HERALD_REF), -ZOOM);
  const [W, H] = BOX[lay];
  const unit = SEED[lay] * zRef; // box units to the em at zRef
  const across = aspect >= W / H; // the screen is wider than the stage: its height bounds it
  const vw = across ? H * aspect : W, vh = across ? H : W / aspect;
  // spots' centres stay on the screen and above the caption; a herald may run past the edge
  // as the Hanzi wave's glyphs do
  const ax = Math.max(0.4, vw / 2 / unit - 0.3), up = Math.max(0.4, vh / 2 / unit - 0.45), down = Math.max(0.4, vh / 2 / unit - 0.9);
  const hx = new Float32Array(n).fill(NaN), hy = new Float32Array(n).fill(NaN), hs = new Float32Array(n).fill(NaN);
  const rh = rng(lay === "wide" ? 777 : 778);
  for (let w = 1; w < ends.length; w++) {
    const start = ends[w - 1] + 1, K = Math.min(HERALDS[lay][w] ?? 0, n - start);
    const xs: number[] = [], ys: number[] = [], ss: number[] = [];
    for (let k = 0; k < K; k++) {
      const i = start + k;
      const t = Math.sqrt((k + 0.6) / K) * (1 + (rh() - 0.5) * 0.08);
      const th = k * GOLDEN + w * 0.9;
      xs.push(ax * t * Math.cos(th));
      ys.push((Math.sin(th) > 0 ? down : up) * t * Math.sin(th));
      const ink = Math.min(1.15, Math.max(0.85, 820 / Math.max(hw[i] * 2000, hh[i] * 2000, 1)));
      ss.push(Math.min(0.92, (0.76 + 0.12 * rh()) * ink));
    }
    // push apart any two whose ink would touch, then back inside the ellipse
    for (let it = 0; it < 80; it++) {
      for (let a = 0; a < K; a++)
        for (let b = a + 1; b < K; b++) {
          const dx = xs[b] - xs[a], dy = ys[b] - ys[a], d = Math.hypot(dx, dy) || 1e-6;
          const need = 0.45 * (ss[a] + ss[b]) + GAP;
          if (d >= need) continue;
          const m = (need - d) / 2;
          xs[a] -= (dx / d) * m; ys[a] -= (dy / d) * m;
          xs[b] += (dx / d) * m; ys[b] += (dy / d) * m;
        }
      for (let a = 0; a < K; a++) {
        const ry = ys[a] > 0 ? down : up, q = Math.hypot(xs[a] / ax, ys[a] / ry);
        if (q > 1) { xs[a] /= q; ys[a] /= q; }
      }
    }
    for (let k = 0; k < K; k++) {
      hx[start + k] = xs[k];
      hy[start + k] = ys[k];
      hs[start + k] = ss[k];
    }
  }
  const heralds = ends.map((_, w) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) if (wave[i] === w && !Number.isNaN(hx[i])) out.push(i);
    return out;
  });
  return { n, x, y, s, parent, gid, birth, phi, wave, anchors, hx, hy, hs, zRef, hw, hh, heralds, memo: { v: NaN, boxes: [] } };
}

/** Whether a cloud glyph is one whole letter: a single code point (no joining, ligature or
 * half form in its name) that is a letter, not a mark. */
export function wholeLetter(id: string) {
  const m = /^C:[^:]+:uni([0-9A-F]{4})$/.exec(id);
  if (!m) return false;
  const ch = String.fromCodePoint(parseInt(m[1], 16));
  return /\p{L}/u.test(ch) && !/\p{M}/u.test(ch);
}

/** A wave's glyph ids with its scripts taken in turn (P:<input>:<script>:<glyph>), so the
 * first glyphs of a wave of several scripts show each of them. */
function byScript(gids: string[]) {
  const groups = new Map<string, string[]>();
  for (const g of gids) {
    const key = g.split(":")[1] ?? ""; // C:<script>:<glyph>
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(g);
  }
  // each script's whole letters first, its preferred ones before the rest
  const rank = (g: string) => {
    const key = g.split(":")[1] ?? "", m = /uni([0-9A-F]{4})$/.exec(g);
    const at = m ? (HERALD_FIRST[key] ?? "").indexOf(String.fromCodePoint(parseInt(m[1], 16))) : -1;
    return (wholeLetter(g) ? 0 : 100) + (at >= 0 ? at : 50);
  };
  const lists = [...groups.values()].map((l) => l.map((g, k) => [rank(g), k, g] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((e) => e[2]));
  const out: string[] = [];
  for (let k = 0; out.length < gids.length; k++) for (const l of lists) if (k < l.length) out.push(l[k]);
  return out;
}

/** The wave whose glyphs are budding at cloud scroll v, or -1 before the first and after the last. */
function waveAt(L: Layout, v: number) {
  const waves = L.anchors.length - 2;
  for (let w = 0; w < waves; w++) if (v >= L.anchors[w][0] && v < L.anchors[w + 1][0]) return w;
  return -1;
}

/** How far glyph i has stepped back at cloud scroll v (0 none, 1 all the way): while a later
 * wave buds, 永 and the glyphs of the waves before it fade back. */
export function backAt(L: Layout, i: number, v: number) {
  const waves = L.anchors.length - 2;
  const first = L.anchors[1][0], last = L.anchors[waves][0];
  if (v < first || v > last + BACK_OUT) return 0;
  const w = i === 0 ? -1 : L.wave[i];
  // a glyph steps back once a later wave than its own is budding
  const from = i === 0 || w < 0 ? first : w + 1 < waves ? L.anchors[w + 1][0] : Infinity;
  if (w >= 0 && w + 1 >= waves) return 0;
  if (i > 0 && w < 0) return 0; // the glyphs after the last wave come once the waves are done
  const into = smooth((v - from) / BACK_IN);
  const out = 1 - smooth((v - last) / BACK_OUT);
  return into * out;
}

/** How lit glyph i is at cloud scroll v. A wave's glyphs bud in the vermilion while its caption
 * shows and settle to ink as the next wave's caption comes in; the last wave's stay vermilion.
 * 永 and the glyphs after the last wave, which repeat the waves', are ink. */
export function redAt(L: Layout, i: number, v: number) {
  const w = L.wave[i];
  if (w < 0) return 0;
  if (w === L.anchors.length - 3) return 1;
  const s1 = L.anchors[w + 1][0];
  const t = (v - s1 + 0.02) / 0.03;
  return t <= 0 ? 1 : t >= 1 ? 0 : 1 - t;
}

export function zoomAt(L: Layout, v: number) {
  return Math.pow(1 + countAt(L.anchors, v), -ZOOM);
}

export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
export const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Where glyph i is (em from 永's centre), its size and its opacity at cloud scroll v and
 * dissolve f. Opacity 0 means it is not there yet or is gone. */
export function placeAt(L: Layout, i: number, v: number, f: number): [number, number, number, number] {
  const back = backAt(L, i, v);
  if (i === 0) return [0, 0, 1 - 0.06 * back, (1 - smooth(f * 1.7 - 0.7)) * (1 - BACK * back) * (back > 0 ? 1 - CLEAR * back * under(L, 0, 0, SEED_INK, SEED_INK, v) : 1)];
  const tau = (v - L.birth[i]) / BUD;
  if (tau <= 0) return [0, 0, 0, 0];
  const e = easeOut(Math.min(1, tau));
  let a = Math.min(1, e * 1.6) * (1 - smooth(f * 1.7 - L.phi[i] * 0.7)) * (1 - BACK * back);
  if (back > 0) a *= 1 - CLEAR * back * under(L, L.x[i], L.y[i], L.s[i] * L.hw[i], L.s[i] * L.hh[i], v);
  if (!Number.isNaN(L.hx[i])) {
    // a herald: from 永 to its spot in the middle (fixed on the screen as the camera pulls
    // back), held there in the vermilion, then to its own place as its wave ends
    const k = L.zRef / zoomAt(L, v);
    const sx = L.hx[i] * k, sy = L.hy[i] * k, ss = L.hs[i] * k;
    const end = L.anchors[L.wave[i] + 1][0];
    const u = smooth((v - (end - SETTLE)) / SETTLE);
    const x = sx * e + (L.x[i] - sx * e) * u, y = sy * e + (L.y[i] - sy * e) * u;
    const size = ss * (0.25 + 0.75 * e);
    return [x, y, size + (L.s[i] - size) * u, a];
  }
  const p = L.parent[i];
  const x = L.x[p] + (L.x[i] - L.x[p]) * e, y = L.y[p] + (L.y[i] - L.y[p]) * e;
  return [x, y, L.s[i] * (0.25 + 0.75 * e) * (1 - 0.06 * back), a];
}

/** The ink boxes of the heralds of the wave budding at v (x, y, half width, half height). */
function heraldBoxes(L: Layout, v: number) {
  if (L.memo.v === v) return L.memo.boxes;
  const w = waveAt(L, v), boxes: [number, number, number, number][] = [];
  for (const h of w >= 0 ? L.heralds[w] : []) {
    if (L.birth[h] >= v) continue;
    const [x, y, s, a] = placeAt(L, h, v, 0);
    if (a > 0.05) boxes.push([x, y, s * L.hw[h], s * L.hh[h]]);
  }
  L.memo = { v, boxes };
  return boxes;
}

/** 1 if an ink box (centre x, y, half extents in em) meets a lit herald's, with GAP between,
 * else 0. */
function under(L: Layout, x: number, y: number, bw: number, bh: number, v: number) {
  for (const [hx, hy, hw, hh] of heraldBoxes(L, v)) if (Math.abs(x - hx) < bw + hw + GAP && Math.abs(y - hy) < bh + hh + GAP) return 1;
  return 0;
}

/** Sprite atlases: every cloud glyph drawn once at an em of B device pixels, for each B. */
export const BUCKETS = [24, 48, 96];
export type Atlas = { B: number; cell: number; cols: number; canvas: HTMLCanvasElement; at: Map<string, number> };

export function buildAtlas(cloud: CloudData, B: number, ink: string, path: (d: string) => Path2D): Atlas {
  const ids = Object.keys(cloud.glyphs);
  const cell = Math.ceil(B * 1.3);
  const cols = Math.ceil(Math.sqrt(ids.length));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = cols * cell;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = ink;
  const at = new Map<string, number>();
  ids.forEach((id, k) => {
    const g = cloud.glyphs[id];
    const cx = (g.b[0] + g.b[2]) / 2, cy = (g.b[1] + g.b[3]) / 2;
    const sc = B / 1000;
    ctx.setTransform(sc, 0, 0, sc, (k % cols) * cell + cell / 2 - cx * sc, Math.floor(k / cols) * cell + cell / 2 - cy * sc);
    ctx.fill(path(g.d), "evenodd");
    at.set(id, k);
  });
  return { B, cell, cols, canvas, at };
}
