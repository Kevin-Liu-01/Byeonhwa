// One glyph drawn large in several inputs, with each stroke's median in green and its ends
// marked (free white, joined orange, junction red), to judge the joints by eye.
//   pnpm exec tsx lib/byeonhwa/test/proof-glyph.ts <out.png> <char> <font>...
import { readFileSync, writeFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { matchGray } from "../gray";
import { CENTER, drawGlyph, styleFrom } from "../render";

const [out, ch, ...files] = process.argv.slice(2);
const ck = await loadCK();
const { med, source } = loadDataNode("public/port");
const S = 700;
const surface = ck.MakeSurface(S * files.length, S)!;
const c = surface.getCanvas();
c.clear(ck.Color(244, 241, 230, 1));
const paint = (r: number, g: number, b: number, a = 1, stroke = 0) => {
  const p = new ck.Paint(); p.setAntiAlias(true); p.setColor(ck.Color(r, g, b, a));
  if (stroke) { p.setStyle(ck.PaintStyle.Stroke); p.setStrokeWidth(stroke); }
  return p;
};
const ink = paint(27, 31, 28, 0.88), line = paint(40, 150, 80, 1, 2);
const endColor = { free: paint(255, 255, 255), joined: paint(240, 140, 20), junction: paint(220, 30, 30), closed: paint(90, 90, 200) };
files.forEach((file, i) => {
  const style = (() => { const font = Font.fromBytes(new Uint8Array(readFileSync(file))); return matchGray(styleFrom(measure(font), source.measure, source.cjk), font, med); })();
  const p = drawGlyph(med.get(ch)!, style, ch, med.adv(ch));
  const k = (S * 0.9) / 1000, x0 = i * S + S * 0.05, y0 = S * 0.05 + 880 * k;
  c.save(); c.translate(x0, y0); c.scale(k, -k); c.drawPath(p, ink); c.restore();
  p.delete();
  const face = ([x, y]: number[]) => [x0 + (CENTER[0] + (x - CENTER[0]) * style.sx) * k, y0 - (CENTER[1] + (y - CENTER[1]) * style.sy) * k];
  for (const st of med.get(ch)!) {
    const pts = st.pts.map(face);
    for (let j = 1; j < pts.length; j++) c.drawLine(pts[j - 1][0], pts[j - 1][1], pts[j][0], pts[j][1], line);
    const ends = [pts[0], pts[pts.length - 1]];
    ends.forEach((e, j) => { c.drawCircle(e[0], e[1], 6, endColor[st.ends[j]]); c.drawCircle(e[0], e[1], 6, paint(0, 0, 0, 1, 1)); });
  }
});
writeFileSync(out, surface.makeImageSnapshot().encodeToBytes()!);
