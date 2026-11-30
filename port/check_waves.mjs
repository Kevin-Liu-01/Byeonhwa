// The story build's check on the cloud's waves: each wave must show the reader its new
// glyphs. For every input and screen (1440 by 900 and 390 by 844), at the middle of each
// wave's caption hold, it sums the red ink of that wave's glyphs on the screen (each glyph's
// own ink, at its size and opacity, clipped to the screen) and fails a wave whose red is under
// the Hanzi wave's. It runs the page's own cloud (site/components/cloud.ts), laid out for the
// screen's aspect as Story.tsx lays it out. A later wave's heralds must each be one whole
// letter (no mark, vowel sign, half form or joining form) and stand clear: no glyph of an
// earlier wave that can still be seen (over 10% opacity) may meet a herald's ink box.
//
//   node port/check_waves.mjs [site/public/story]     prints one line per wave
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { backAt, BOX, layout, placeAt, redAt, SEED, wholeLetter, zoomAt } from "../site/components/cloud.ts";
import { Raster } from "./check_morph.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SCREENS = [["wide", 1440, 900], ["narrow", 390, 844]];

/** The cloud's compact path data (M x y, then l with relative pairs, z) as polygons,
 * moved by (X, Y). */
function polys(d, X, Y) {
  const out = [];
  let cur = [], x = 0, y = 0, sx = 0, sy = 0, cmd = "";
  const tok = d.match(/[MmLlZz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  for (let i = 0; i < tok.length; ) {
    if (/[A-Za-z]/.test(tok[i])) cmd = tok[i++];
    if (cmd === "z" || cmd === "Z") {
      if (cur.length > 2) out.push(cur);
      cur = [];
      x = sx; y = sy;
      cmd = "";
      continue;
    }
    const a = parseFloat(tok[i++]), b = parseFloat(tok[i++]);
    if (cmd === "M" || cmd === "m") {
      if (cur.length > 2) out.push(cur);
      x = cmd === "M" ? a : x + a; y = cmd === "M" ? b : y + b;
      sx = x; sy = y;
      cur = [[X + x, Y + y]];
      cmd = cmd === "M" ? "L" : "l";
    } else {
      x = cmd === "L" ? a : x + a; y = cmd === "L" ? b : y + b;
      cur.push([X + x, Y + y]);
    }
  }
  if (cur.length > 2) out.push(cur);
  return out;
}

/** Each glyph's ink as a share of its em square, read once from a raster. */
function inkShares(glyphs) {
  const out = {};
  for (const [id, g] of Object.entries(glyphs)) {
    const R = new Raster(1000, 1000, 0.08);
    R.fill(polys(g.d, -g.b[0], -g.b[1]), 1, true); // its ink box moved into the square
    let ink = 0;
    for (const v of R.a) ink += v;
    out[id] = ink / R.a.length;
  }
  return out;
}

/** At cloud scroll v: wave w's heralds as letters, any that is not a whole letter, and how
 * many glyphs of earlier waves that can still be seen meet a herald's ink box. */
function heraldsAt(L, cloud, w, v) {
  const GAP = 0.06, boxes = [];
  const letters = [], parts = [];
  for (const h of L.heralds[w] ?? []) {
    const id = L.gid[h], m = /uni([0-9A-F]{4,8})/.exec(id);
    letters.push(m ? String.fromCodePoint(parseInt(m[1].slice(0, 4), 16)) : id);
    if (!wholeLetter(id)) parts.push(id);
    const [x, y, s, a] = placeAt(L, h, v, 0);
    if (a > 0.05 && L.birth[h] < v) boxes.push([x, y, s * L.hw[h], s * L.hh[h]]);
  }
  let touching = 0;
  for (let i = 0; i < L.n && L.birth[i] < v; i++) {
    if (i > 0 && (L.wave[i] < 0 || L.wave[i] >= w)) continue;
    const [x, y, s, a] = placeAt(L, i, v, 0);
    if (a <= 0.1) continue;
    const bw = i === 0 ? 0.47 : s * L.hw[i], bh = i === 0 ? 0.47 : s * L.hh[i];
    if (boxes.some(([hx, hy, hw, hh]) => Math.abs(x - hx) < bw + hw + GAP && Math.abs(y - hy) < bh + hh + GAP)) touching++;
  }
  return { letters: letters.join(" "), parts, touching };
}

/** The middle of wave w's caption hold, in cloud scroll (Story.tsx's caption opacity). */
function holdOf(L, w) {
  const s0 = L.anchors[w][0], s1 = L.anchors[w + 1][0];
  return (s0 + 0.04 + s1 - 0.02) / 2;
}

/** Red ink of wave w's glyphs on the screen at cloud scroll v, as a share of the screen, and
 * how far the glyphs of earlier waves have stepped back on average. */
function redOn(L, cloud, ink, lay, cw, ch, w, v) {
  const [W, H] = BOX[lay];
  const E = SEED[lay];
  const k = Math.min(cw / W, ch / H), ox = (cw - W * k) / 2, oy = (ch - H * k) / 2;
  const z = zoomAt(L, v);
  let red = 0, back = 0, earlier = 0;
  for (let i = 1; i < L.n && L.birth[i] < v; i++) {
    const [x, y, s, a] = placeAt(L, i, v, 0);
    if (L.wave[i] >= 0 && L.wave[i] < w) {
      earlier++;
      back += backAt(L, i, v);
    }
    if (L.wave[i] !== w || a <= 0) continue;
    const g = cloud.glyphs[L.gid[i]];
    if (!g) continue;
    const r = redAt(L, i, v);
    const S = k * E * z * s; // the glyph's em on the screen, in CSS pixels
    const cx = ox + k * (W / 2 + E * z * x), cy = oy + k * (H / 2 + E * z * y);
    const bw = ((g.b[2] - g.b[0]) * S) / 1000, bh = ((g.b[3] - g.b[1]) * S) / 1000;
    const x0 = Math.max(0, cx - bw / 2), x1 = Math.min(cw, cx + bw / 2), y0 = Math.max(0, cy - bh / 2), y1 = Math.min(ch, cy + bh / 2);
    if (x1 <= x0 || y1 <= y0) continue;
    const seen = ((x1 - x0) * (y1 - y0)) / (bw * bh);
    red += ink[L.gid[i]] * S * S * seen * a * r;
  }
  return { red: red / (cw * ch), back: earlier ? back / earlier : 0 };
}

export function measure(data) {
  const ink = inkShares(data.cloud.glyphs);
  const rows = [];
  for (const [lay, cw, ch] of SCREENS) {
    const L = layout(data.cloud, lay, cw / ch);
    const waves = L.anchors.length - 2;
    const per = [];
    for (let w = 0; w < waves; w++) {
      const v = holdOf(L, w);
      per.push({ w, key: data.cloud.waves[w]?.key ?? String(w), v, ...redOn(L, data.cloud, ink, lay, cw, ch, w, v), ...heraldsAt(L, data.cloud, w, v) });
    }
    const floor = per[0].red;
    for (const p of per) rows.push({ lay, screen: `${cw}x${ch}`, ...p, floor, ok: p.w === 0 || (p.red >= floor && !p.parts.length && !p.touching) });
  }
  return rows;
}

function main() {
  const dir = process.argv[2] ?? path.join(here, "../site/public/story");
  let bad = 0;
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    for (const r of measure(data)) {
      bad += r.ok ? 0 : 1;
      console.log(`${r.ok ? "ok  " : "FAIL"} ${f.padEnd(14)} ${r.screen.padEnd(8)} ${r.key.padEnd(7)} at ${r.v.toFixed(3)}  red ${(r.red * 100).toFixed(2)}% of the screen` +
        (r.w ? `  (Hanzi ${(r.floor * 100).toFixed(2)}%)  earlier waves back ${(r.back * 100).toFixed(0)}%  heralds ${r.letters}` +
          (r.parts.length ? `  not whole: ${r.parts.join(", ")}` : "") + (r.touching ? `  ${r.touching} seen glyph${r.touching > 1 ? "s" : ""} touching` : "") : ""));
    }
  }
  if (bad) {
    console.error(`check_waves: ${bad} wave${bad > 1 ? "s" : ""} failed (red under the Hanzi wave's, a herald not a whole letter, or a seen glyph touching a herald)`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
