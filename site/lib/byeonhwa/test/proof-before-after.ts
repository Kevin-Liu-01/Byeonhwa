// A reference face, the engine on origin/main and the engine now, glyph for glyph, from one input.
//   pnpm exec tsx lib/byeonhwa/test/proof-before-after.ts <reference> <input> <out.png> <chars>
import { readFileSync, writeFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { matchGray } from "../gray";
import { drawGlyph, styleFrom } from "../render";
import * as before from "../render_main";

const [refFile, file, out, chars] = process.argv.slice(2);
const ck = await loadCK();
const { med, source } = loadDataNode("public/port");
const ref = Font.fromBytes(new Uint8Array(readFileSync(refFile)));
const input = Font.fromBytes(new Uint8Array(readFileSync(file)));
const m = measure(input);
const styleNow = matchGray(styleFrom(m, source.measure, source.cjk), input, med);
const styleBefore = before.styleFrom(m, source.measure, source.cjk);
const list = [...chars].filter((ch) => med.get(ch)), S = 240;
const surface = ck.MakeSurface(S * list.length, S * 3)!;
const c = surface.getCanvas();
c.clear(ck.Color(244, 241, 230, 1));
const ink = new ck.Paint(); ink.setAntiAlias(true); ink.setColor(ck.Color(27, 31, 28, 1));
const k = (S * 0.88) / 1000;
const place = (p: InstanceType<typeof ck.Path>, col: number, row: number) => {
  c.save(); c.translate(col * S + S * 0.06, row * S + S * 0.06 + 880 * k); c.scale(k, -k); c.drawPath(p, ink); c.restore();
  p.delete();
};
list.forEach((ch, i) => {
  const rp = ref.skpath(ch);
  rp.offset((1000 - ref.advance(ch)) / 2, 0);
  place(rp, i, 0);
  place(before.drawGlyph(med.get(ch)!, styleBefore, ch, med.adv(ch)), i, 1);
  place(drawGlyph(med.get(ch)!, styleNow, ch, med.adv(ch)), i, 2);
});
writeFileSync(out, surface.makeImageSnapshot().encodeToBytes()!);
