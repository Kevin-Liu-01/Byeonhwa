// One glyph taken apart: each stroke's median in the face, its drawn outline, and the Latin
// letter each of its ends borrows. A port of port/site_data.py's borrowed() and end_letter(),
// which label the README's 永 (port/readme_images.py).

import { CENTER, glyphParts, RISING, type Style } from "./render";
import { ttContours } from "./contours";
import { rdp, type Pt, type Stroke } from "./stroke";

export interface AnatomyStroke {
  /** The median, as an SVG polyline in the face, y down. */
  median: string;
  /** The drawn stroke, as SVG path data, y down. */
  d: string;
  /** Where a label stands beyond each end that borrows a letter, and the letter. */
  ends: { x: number; y: number; letter: string }[];
}

export interface Anatomy {
  key: string;
  strokes: AnatomyStroke[];
}

/** The Latin letter an end kind borrows from, as end_letter() names it. */
export function endLetter(kind: string, foot: boolean): string | null {
  if (kind === "dot") return "i";
  if (kind.startsWith("term:")) return kind.slice(5);
  if (RISING.includes(kind)) return "t";
  if (kind === "竖钩" || kind === "弯钩" || kind === "横折钩" || kind === "横钩") return "j";
  if (kind === "v_top" || kind === "v_bottom") return "l";
  if (kind === "beak") return "E";
  if (kind === "h_left" || kind === "h_right") return "H";
  if (kind === "leg") return foot ? "l" : "v";
  if (kind === "diag_top") return "v";
  return null;
}

function contoursD(contours: number[][][]): string {
  return contours.map((c) => "M" + c.map(([x, y]) => `${x} ${-y}`).join("L") + "Z").join("");
}

export function anatomy(strokes: Stroke[], s: Style, key: string): Anatomy {
  const ch = key.startsWith("ja:") ? key.slice(3) : key;
  const parts = glyphParts(strokes, s, ch);
  const out: AnatomyStroke[] = parts.map(({ path, kinds, line }) => {
    // the line each stroke was drawn along: a curve is warped toward the Latin's o, so the
    // median as thinning left it runs beside the drawn stroke
    const pts = line;
    // one label per end: a terminal or a beak drawn there wins over the end kind
    const byEnd = new Map<number | null, string>();
    for (const [k, kind] of kinds) {
      const letter = endLetter(kind, Boolean(s.foot));
      if (letter && (!byEnd.has(k) || kind.startsWith("term:") || kind === "beak")) byEnd.set(k, letter);
    }
    const ends: AnatomyStroke["ends"] = [];
    for (const [k, letter] of byEnd) {
      if (pts.length < 2) continue;
      // a dot is labelled at its low end
      const last = k === 1 || (k === null && pts[pts.length - 1][1] < pts[0][1]);
      const [at, nb] = last ? [pts[pts.length - 1], pts[pts.length - 2]] : [pts[0], pts[1]];
      const len = Math.max(Math.hypot(at[0] - nb[0], at[1] - nb[1]), 1e-9);
      const u: Pt = [(at[0] - nb[0]) / len, (at[1] - nb[1]) / len];
      ends.push({ x: Math.round(at[0] + u[0] * 95), y: Math.round(-(at[1] + u[1] * 95)), letter });
    }
    const polyline = rdp(pts, 2.0).map(([x, y]) => `${x.toFixed(1)} ${(-y).toFixed(1)}`).join("L");
    const d = contoursD(ttContours(path));
    path.delete();
    return { median: "M" + polyline, d, ends };
  });
  return { key, strokes: out };
}
