// The cloud 永 multiplies into: Byeonhwa's own glyphs, wave by wave of scripts, budding from
// each other as the reader scrolls. Everything here is a pure function of the scroll
// position, so the page draws only when the reader moves.

export type CloudGlyph = { d: string; b: [number, number, number, number] };
export type CloudData = { waves: { key: string; caption: string; mark?: string[]; gids: string[] }[]; glyphs: Record<string, CloudGlyph> };

export const NMAX = { wide: 640, narrow: 380 } as const;
const WAVE_ENDS = [18, 46, 90, 150]; // glyphs in the cloud when each wave of scripts is complete
const WAVE_V = [0.3, 0.47, 0.62, 0.76]; // where in the cloud's scroll each wave completes
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const SPACING = 0.72; // em: the phyllotaxis step, about one glyph and a half apart
export const BUD = 0.035; // share of the cloud's scroll a glyph takes to bud from its parent
const ZOOM = 0.36; // the camera pulls back as the cloud's count to this power
const GAP = 0.06; // em of paper kept between two glyphs' ink at rest
const FLOOR = 0.4; // em: no glyph is shrunk below this to clear its neighbours
const SEED_INK = 0.47; // half of 永's ink box, in its em (0.41 to 0.465 across the inputs)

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
  const order = waves.map((w) => w.gids.slice());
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
  return { n, x, y, s, parent, gid, birth, phi, wave, anchors };
}

/** How red glyph i is at cloud scroll v. A wave's glyphs bud in the red while its caption
 * shows and settle to ink as the next wave's caption comes in; the last wave's stay red.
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
  if (i === 0) return [0, 0, 1, 1 - smooth(f * 1.7 - 0.7)];
  const tau = (v - L.birth[i]) / BUD;
  if (tau <= 0) return [0, 0, 0, 0];
  const e = easeOut(Math.min(1, tau));
  const p = L.parent[i];
  const x = L.x[p] + (L.x[i] - L.x[p]) * e, y = L.y[p] + (L.y[i] - L.y[p]) * e;
  const a = Math.min(1, e * 1.6) * (1 - smooth(f * 1.7 - L.phi[i] * 0.7));
  return [x, y, L.s[i] * (0.25 + 0.75 * e), a];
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
