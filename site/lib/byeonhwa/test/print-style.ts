// Prints the style numbers each input draws with, after gray matching.
//   pnpm exec tsx lib/byeonhwa/test/print-style.ts <font>...
import { readFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { matchGray } from "../gray";
import { mingness, styleFrom } from "../render";

await loadCK();
const { med, source } = loadDataNode("public/port");
const r = (x: number) => Math.round(x);
for (const f of process.argv.slice(2)) {
  const font = Font.fromBytes(new Uint8Array(readFileSync(f)));
  const s0 = styleFrom(measure(font), source.measure, source.cjk);
  const s = matchGray(s0, font, med);
  console.log(f.split("/").pop(), "m", mingness(s).toFixed(2), "stem", r(s.stem), "widths", s.widths.map(([a, w]) => `${r(a)}:${r(w)}`).join(" "),
    "dot", r(s.dot_width), "round", s.dot_round, "taper", s.dot_taper.toFixed(2), "curve", s.curve.map(r).join(","), "f", (s.stem / s0.stem).toFixed(2));
}
