// Prints each stroke of a glyph as drawGlyph sees it: its median's turns, its end types, and
// what each end became.
//   pnpm exec tsx lib/byeonhwa/test/explain-glyph.ts <font> <char>
import { readFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { matchGray } from "../gray";
import { glyphParts, styleFrom } from "../render";
import { rdp } from "../stroke";

const [file, ch] = process.argv.slice(2);
await loadCK();
const { med, source } = loadDataNode("public/port");
const style = (() => { const font = Font.fromBytes(new Uint8Array(readFileSync(file))); return matchGray(styleFrom(measure(font), source.measure, source.cjk), font, med); })();
glyphParts(med.get(ch)!, style, ch).forEach(({ kinds, stroke, path }, i) => {
  const v = rdp(stroke.pts, 6).map(([x, y]) => `${x.toFixed(0)},${y.toFixed(0)}`).join(" ");
  console.log(`${i}: ends ${stroke.ends.join("/")} kind "${stroke.kind}" -> ${kinds.map(([k, s]) => `${k}:${s}`).join(" ")}\n   ${v}`);
  path.delete();
});
