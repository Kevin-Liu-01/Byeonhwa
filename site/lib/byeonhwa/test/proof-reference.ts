// A professional CJK face above Byeonhwa's drawing from one or more inputs, glyph for glyph,
// to judge details against how a type designer drew them.
//   pnpm exec tsx lib/byeonhwa/test/proof-reference.ts <reference.ttc|ttf> <out.png> <chars> <input>...
import { readFileSync, writeFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { matchGray } from "../gray";
import { drawGlyph, styleFrom } from "../render";

const [refFile, out, chars, ...inputs] = process.argv.slice(2);
const ck = await loadCK();
const { med, source } = loadDataNode("public/port");
const ref = Font.fromBytes(new Uint8Array(readFileSync(refFile)));
const list = [...chars].filter((ch) => med.get(ch)), S = 260;
const surface = ck.MakeSurface(S * list.length, S * (1 + inputs.length))!;
const c = surface.getCanvas();
c.clear(ck.Color(244, 241, 230, 1));
const ink = new ck.Paint(); ink.setAntiAlias(true); ink.setColor(ck.Color(27, 31, 28, 1));
const k = (S * 0.88) / 1000;
const place = (p: InstanceType<typeof ck.Path>, col: number, row: number) => {
  c.save(); c.translate(col * S + S * 0.06, row * S + S * 0.06 + 880 * k); c.scale(k, -k); c.drawPath(p, ink); c.restore();
};
list.forEach((ch, i) => {
  const rp = ref.skpath(ch);
  rp.offset((1000 - ref.advance(ch)) / 2, 0);
  place(rp, i, 0);
  rp.delete();
});
inputs.forEach((file, row) => {
  const style = (() => { const font = Font.fromBytes(new Uint8Array(readFileSync(file))); return matchGray(styleFrom(measure(font), source.measure, source.cjk), font, med); })();
  list.forEach((ch, i) => {
    const p = drawGlyph(med.get(ch)!, style, ch, med.adv(ch));
    place(p, i, row + 1);
    p.delete();
  });
});
writeFileSync(out, surface.makeImageSnapshot().encodeToBytes()!);
