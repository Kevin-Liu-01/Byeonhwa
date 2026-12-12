// The case's layout: three trays side by side in one wooden frame, Chinese, then kana, then
// Korean, each holding its glyphs in the order a run draws them, row by row from the back.
// Every glyph has its own sort, and its sort's face is its own cell of the atlas: the glyph's
// place in the run's order. A tray's last row is filled out with quads.

import { BLANK, type Layout, type Sort, type Wall } from "./case";

const ROWS = 52;
const FRAME = 0.9; // the frame's walls, as wide as this many sorts
const DIVIDER = 0.6; // and the walls between trays
const FRAME_TOP = 0.3; // how far the frame stands over the type
const DIVIDER_TOP = 0.18;

/** Which tray a glyph's key goes in: Chinese (with Japanese forms), kana with the CJK
 * punctuation, or Korean. */
function tray(key: string): 0 | 1 | 2 {
  if (key.startsWith("ja:")) return 0;
  const c = key.codePointAt(0)!;
  if (c >= 0xac00 && c <= 0xd7af) return 2;
  if (c >= 0x4e00 && c <= 0x9fff) return 0;
  return 1;
}

export type Trays = Layout & {
  /** Each sort's key, or "" for a quad. */
  keys: string[];
  /** Each key's sort. */
  sortOf: Map<string, number>;
};

export function trays(order: string[]): Trays {
  const groups: string[][] = [[], [], []];
  for (const k of order) groups[tray(k)].push(k);
  const slotOf = new Map(order.map((k, i) => [k, i]));
  const cols = groups.map((g) => Math.max(1, Math.ceil(g.length / ROWS)));
  const width = cols.reduce((a, b) => a + b, 0) + DIVIDER * 2;
  let r = 11;
  const rand = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const sorts: Sort[] = [];
  const keys: string[] = [];
  const walls: Wall[] = [];
  const z0 = -ROWS / 2;
  let left = -width / 2;
  groups.forEach((g, t) => {
    for (let i = 0; i < cols[t] * ROWS; i++) {
      const key = g[i] ?? "";
      sorts.push({
        x: left + (i % cols[t]) + 0.5,
        z: z0 + Math.floor(i / cols[t]) + 0.5,
        slot: key ? slotOf.get(key)! : BLANK,
        seed: rand(),
        quad: !key,
      });
      keys.push(key);
    }
    left += cols[t];
    if (t < 2) {
      walls.push({ x: left + DIVIDER / 2, z: 0, w: DIVIDER, d: ROWS, top: DIVIDER_TOP });
      left += DIVIDER;
    }
  });
  const x1 = width / 2, z1 = ROWS / 2;
  walls.push(
    { x: -x1 - FRAME / 2, z: 0, w: FRAME, d: ROWS + FRAME * 2, top: FRAME_TOP },
    { x: x1 + FRAME / 2, z: 0, w: FRAME, d: ROWS + FRAME * 2, top: FRAME_TOP },
    { x: 0, z: z0 - FRAME / 2, w: width, d: FRAME, top: FRAME_TOP },
    { x: 0, z: z1 + FRAME / 2, w: width, d: FRAME, top: FRAME_TOP },
  );
  return {
    sorts,
    walls,
    bounds: { x0: -x1, x1, z0, z1 },
    keys,
    sortOf: new Map(keys.flatMap((k, i) => (k ? [[k, i] as [string, number]] : []))),
  };
}
