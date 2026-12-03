// The Latin letters measure() reads, as outlines, and where on each it took its numbers: the
// page draws them as the specimen. Every place is found the way measure.ts finds it, from the
// same polygons, so a mark sits where its number came from.

import { bbox, runs, type Poly, type Pt, type Run } from "./geom";
import type { Font } from "./font";
import { TERMINALS, type Measure } from "./measure";

/** A measured width (a span from a to b), a circled feature, or a line the letter is read
 * along. Em units, y up, in the letter's own coordinates. */
export type Probe =
  | { kind: "span"; a: Pt; b: Pt }
  | { kind: "ring"; c: Pt; r: number }
  | { kind: "axis"; a: Pt; b: Pt };

export interface SpecimenLetter {
  ch: string;
  /** SVG path data, y down. */
  d: string;
  advance: number;
  probes: Probe[];
  /** What was read from the letter, in a few words and a number. */
  label: string;
}

export interface Specimen {
  letters: SpecimenLetter[];
  /** The lines the letters stand on: ascender (l), cap height (H), x-height (x), descender (j). */
  ascender: number;
  cap: number;
  xheight: number;
  descender: number;
}

/** The order the specimen sets the letters in: the straight strokes, the bowl and the
 * diagonals, the curved terminals, the hooks and the dots. */
export const SPECIMEN = ["H", "E", "l", "o", "v", "c", "e", "s", "a", "r", "j", "t", "i", "."];

function svgD(polys: readonly Poly[]): string {
  return polys.map((p) => "M" + p.map(([x, y]) => `${x.toFixed(1)} ${(-y).toFixed(1)}`).join("L") + "Z").join("");
}

const mid = (r: Run) => (r[0] + r[1]) / 2;
const fmt = (v: number | undefined, d = 0) => (v === undefined || !Number.isFinite(v) ? "" : v.toFixed(d));

function terminalLabel(m: Measure, key: string): string {
  const t = m.terminals[key];
  if (!t) return "";
  if (t.ball) return "ball";
  if (t.cut === null) return "round end";
  return `cut ${fmt(Math.abs(t.cut))}°`;
}

function probesFor(f: Font, m: Measure, ch: string, polys: Poly[]): [Probe[], string] {
  const [x0, y0, x1, y1] = bbox(polys);
  const stem = m.stem;
  const ring = (c: Pt, r = stem * 0.9): Probe => ({ kind: "ring", c, r });
  switch (ch) {
    case "H": {
      const out: Probe[] = [];
      const left = runs(polys, m.cap * 0.25)[0];
      if (left) out.push({ kind: "span", a: [left[0], m.cap * 0.25], b: [left[1], m.cap * 0.25] });
      const cx = (x0 + x1) / 2;
      const bar = runs(polys, cx, "x").reduce<Run | null>((best, r) => (!best || Math.abs(mid(r) - m.cap / 2) < Math.abs(mid(best) - m.cap / 2) ? r : best), null);
      if (bar) out.push({ kind: "span", a: [cx, bar[0]], b: [cx, bar[1]] });
      return [out, `bar ${fmt(m.bar)}`];
    }
    case "E": {
      const top = runs(polys, x1 - 0.12 * m.stem_cap, "x");
      const arm = top.length ? top.reduce((a, b) => (b[1] > a[1] ? b : a)) : null;
      const out: Probe[] = arm ? [ring([x1 - 0.12 * m.stem_cap, mid(arm)], m.stem_cap)] : [];
      return [out, m.beak && Math.abs(m.beak) > 0.05 ? `beak ${fmt(m.beak, 2)}` : "no beak"];
    }
    case "l": {
      const y = (y0 + y1) / 2;
      const r = runs(polys, y).reduce<Run | null>((best, q) => (!best || Math.abs(mid(q) - (x0 + x1) / 2) < Math.abs(mid(best) - (x0 + x1) / 2) ? q : best), null);
      const out: Probe[] = r ? [{ kind: "span", a: [r[0], y], b: [r[1], y] }] : [];
      if (m.head.serif) out.push(ring([(x0 + x1) / 2, y1 - stem * 0.5], stem * 1.1));
      if (m.foot.serif) out.push(ring([(x0 + x1) / 2, y0 + stem * 0.5], stem * 1.1));
      return [out, `stem ${fmt(m.stem)}`];
    }
    case "o": {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      // the stress: the axis through the bowl's thinnest points, measured from the vertical
      const t = (m.stress_deg * Math.PI) / 180;
      const h = (y1 - y0) / 2 + stem * 0.6;
      const out: Probe[] = [{ kind: "axis", a: [cx - Math.sin(t) * h, cy - Math.cos(t) * h], b: [cx + Math.sin(t) * h, cy + Math.cos(t) * h] }];
      const side = runs(polys, cy);
      if (side.length) out.push({ kind: "span", a: [side[0][0], cy], b: [side[0][1], cy] });
      return [out, `stress ${fmt(Math.round(m.stress_deg) || 0)}°`];
    }
    case "v": {
      const out: Probe[] = [];
      for (const y of [m.xheight * 0.4, m.xheight * 0.62]) for (const r of runs(polys, y)) out.push({ kind: "span", a: [r[0], y], b: [r[1], y] });
      return [out, `diagonals ${fmt(m.diag_down_right)} ${fmt(m.diag_down_left)}`];
    }
    case "c":
    case "e":
    case "s":
    case "a":
    case "r": {
      const out: Probe[] = [];
      const labels: string[] = [];
      for (const [key, [letter, fx, fy]] of Object.entries(TERMINALS)) {
        if (letter !== ch || !m.terminals[key]) continue;
        out.push(ring([x0 + fx * (x1 - x0), y0 + fy * (y1 - y0)]));
        labels.push(terminalLabel(m, key));
      }
      // two cut terminals on one letter (s) read as one label: "cut 20° 17°"
      const cuts = labels.filter((l) => l.startsWith("cut "));
      const rest = labels.filter((l) => !l.startsWith("cut "));
      const cut = cuts.length ? ["cut " + [...new Set(cuts.map((l) => l.slice(4)))].join(" ")] : [];
      return [out, [...cut, ...new Set(rest)].join(" ")];
    }
    case "j":
      return [[ring([x0 + 0.3 * stem, y0 + 0.4 * stem])], `tail ${fmt(m.j_tail_thick, 2)}`];
    case "t":
      return [[ring([x1 - 0.3 * stem, y0 + 0.4 * stem])], `tail ${fmt(m.t_tail_thick, 2)}`];
    case "i": {
      const dots = polys.filter((p) => Math.min(...p.map((q) => q[1])) > 1.02 * m.xheight);
      if (!dots.length) return [[], "dot"];
      const [a, b, c, d] = bbox(dots);
      return [[ring([(a + c) / 2, (b + d) / 2], Math.max(c - a, d - b) * 0.9)], `${m.i_dot ?? "round"} dot`];
    }
    case ".":
      return [[ring([(x0 + x1) / 2, (y0 + y1) / 2], Math.max(x1 - x0, y1 - y0) * 0.9)], `${m.dot} dot`];
  }
  return [[], ""];
}

export function specimen(f: Font, m: Measure): Specimen {
  const letters = SPECIMEN.map((ch) => {
    const polys = f.polys(ch);
    const [probes, label] = probesFor(f, m, ch, polys);
    return { ch, d: svgD(polys), advance: f.advance(ch), probes, label };
  });
  return {
    letters,
    ascender: bbox(f.polys("l"))[3],
    cap: m.cap,
    xheight: m.xheight,
    descender: bbox(f.polys("j"))[1],
  };
}
