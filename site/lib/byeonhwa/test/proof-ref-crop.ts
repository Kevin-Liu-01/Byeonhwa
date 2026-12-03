// A crop of a reference face's glyph beside Byeonhwa's, both very large, to compare one detail.
//   pnpm exec tsx lib/byeonhwa/test/proof-ref-crop.ts <reference> <input> <out.png> <char> <x0> <y0> <x1> <y1>
import { readFileSync, writeFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { drawGlyph, styleFrom } from "../render";
import { matchGray } from "../gray";

const [refFile, file, out, ch, ...box] = process.argv.slice(2);
const [x0, y0, x1, y1] = box.map(Number);
const ck = await loadCK();
const { med, source } = loadDataNode("public/port");
const ref = Font.fromBytes(new Uint8Array(readFileSync(refFile)));
const input = Font.fromBytes(new Uint8Array(readFileSync(file)));
const style = matchGray(styleFrom(measure(input), source.measure, source.cjk), input, med);
const W = 600, k = W / (x1 - x0), H = Math.round((y1 - y0) * k);
const surface = ck.MakeSurface(W * 2 + 20, H)!;
const c = surface.getCanvas();
c.clear(ck.Color(244, 241, 230, 1));
const ink = new ck.Paint(); ink.setAntiAlias(true); ink.setColor(ck.Color(27, 31, 28, 1));
const rp = ref.skpath(ch);
rp.offset((1000 - ref.advance(ch)) / 2, 0);
const bp = drawGlyph(med.get(ch)!, style, ch, med.adv(ch));
[rp, bp].forEach((p, i) => {
  // each glyph is clipped to its own half, so neither runs into the other's
  c.save(); c.clipRect(ck.XYWHRect(i * (W + 20), 0, W, H), ck.ClipOp.Intersect, true);
  c.translate(i * (W + 20) - x0 * k, y1 * k); c.scale(k, -k); c.drawPath(p, ink); c.restore();
  p.delete();
});
writeFileSync(out, surface.makeImageSnapshot().encodeToBytes()!);
