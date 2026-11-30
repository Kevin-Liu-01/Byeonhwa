// The stroke medians and the source's numbers the porter draws from, as port/web_data.py
// writes them to site/public/port/. The loader takes parsed JSON and the raw medians.bin, so
// a browser worker (fetch) and Node (loadDataNode) share it.

import type { CJKWidths, LatinMeasure } from "./render";
import type { EndKind, Pt, Stroke } from "./stroke";

/** medians.json: per key its source advance and the range of its strokes; per stroke its
 * flags and point count. The points are in medians.bin, int16 little-endian, `q` per unit. */
export interface MediansIndex {
  q: number;
  keys: string[];
  adv: number[];
  first: number[];
  count: number[];
  closed: number[];
  ends: number[][];
  heavy: number[];
  npts: number[];
}

export interface Medians {
  keys: string[];
  /** The strokes of a key (a character, or "ja:" and a character), or undefined. */
  get(key: string): Stroke[] | undefined;
  /** The key's source advance: 1000, or 920 for Hangul. */
  adv(key: string): number;
}

/** source.json: Noto Sans CJK's own Latin measures, its CJK widths, and the copyright line
 * and license every output font carries. */
export interface SourceData {
  measure: LatinMeasure;
  cjk: CJKWidths;
  copyright: string;
  license: string;
}

const ENDS: EndKind[] = ["free", "joined", "junction", "closed"];

export function loadMedians(index: MediansIndex, bin: ArrayBuffer | ArrayBufferView): Medians {
  const bytes = bin instanceof ArrayBuffer ? new Uint8Array(bin) : new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const q = index.q;
  // where each stroke's points start, in int16 values
  const start = new Int32Array(index.npts.length + 1);
  for (let i = 0; i < index.npts.length; i++) start[i + 1] = start[i] + 2 * index.npts[i];
  if (start[index.npts.length] * 2 > view.byteLength) throw new Error("medians.bin is shorter than medians.json says");
  const slot = new Map<string, number>();
  index.keys.forEach((k, i) => slot.set(k, i));
  const cache = new Map<number, Stroke[]>();

  function strokes(i: number): Stroke[] {
    let out = cache.get(i);
    if (out) return out;
    out = [];
    for (let s = index.first[i]; s < index.first[i] + index.count[i]; s++) {
      const pts: Pt[] = [];
      for (let o = start[s]; o < start[s + 1]; o += 2) pts.push([view.getInt16(2 * o, true) / q, view.getInt16(2 * o + 2, true) / q]);
      out.push({
        pts,
        closed: index.closed[s] === 1,
        ends: index.ends[s].map((e) => ENDS[e]),
        heavy: index.heavy[s],
        kind: "",
        hook: null,
      });
    }
    cache.set(i, out);
    return out;
  }

  return {
    keys: index.keys,
    get(key) {
      const i = slot.get(key);
      return i === undefined ? undefined : strokes(i);
    },
    adv(key) {
      const i = slot.get(key);
      if (i === undefined) throw new Error(`no medians for ${key}`);
      return index.adv[i];
    },
  };
}

/** Node only: read medians.json, medians.bin and source.json from a folder on disk
 * (site/public/port). It reaches fs through process.getBuiltinModule, so a browser bundle
 * that imports this file never resolves a Node module. */
export function loadDataNode(dir: string): { med: Medians; source: SourceData } {
  const fs = process.getBuiltinModule("fs") as typeof import("fs");
  const read = (name: string) => fs.readFileSync(`${dir.replace(/\/$/, "")}/${name}`);
  const index = JSON.parse(read("medians.json").toString("utf8")) as MediansIndex;
  const source = JSON.parse(read("source.json").toString("utf8")) as SourceData;
  return { med: loadMedians(index, read("medians.bin")), source };
}
