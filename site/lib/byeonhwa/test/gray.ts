// Gray value: the ink of a sample's Chinese, Japanese and Korean paragraphs, as Byeonhwa draws
// them, against the ink of its Latin paragraph set in the input itself, each per advance times
// the em. Professional families measure 1.40 to 1.53 for a sans and 1.30 to 1.38 for a Ming
// (Chinese against English), and 1.10 to 1.21 for Korean.
//   pnpm exec tsx lib/byeonhwa/test/gray.ts
import { readFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { drawGlyph, faceAdvance, styleFrom } from "../render";
import { matchGray } from "../gray";

const ck = await loadCK();
const { med, source } = loadDataNode("public/port");
const texts = JSON.parse(readFileSync("data/port.json", "utf8")).texts as Record<string, string>;
const ALL = ["katagami-sans.woff2", "instrument-serif.woff2", "inter.woff2", "arvo.ttf", "eb-garamond.woff2", "playfair-display.woff2", "oswald.woff"];
const SAMPLES = process.argv.length > 2 ? process.argv.slice(2) : ALL; // or name some samples
const PX = 0.1; // pixels per unit

/** The share of a run's box (advances times the em) that its outlines cover. */
function ink(paths: [InstanceType<typeof ck.Path>, number][]): number {
  const width = paths.reduce((a, [, adv]) => a + adv, 0);
  const W = Math.ceil(width * PX) + 4, H = Math.ceil(1000 * PX) + 4;
  const surface = ck.MakeSurface(W, H)!;
  const c = surface.getCanvas();
  c.clear(ck.WHITE);
  const paint = new ck.Paint(); paint.setAntiAlias(true); paint.setColor(ck.BLACK);
  let x = 0;
  for (const [p, adv] of paths) {
    c.save(); c.translate(2 + x * PX, 2 + 880 * PX); c.scale(PX, -PX); c.drawPath(p, paint); c.restore();
    x += adv;
  }
  const img = surface.makeImageSnapshot();
  const px = img.readPixels(0, 0, { width: W, height: H, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB }) as Uint8Array;
  let dark = 0;
  for (let i = 0; i < px.length; i += 4) dark += 1 - px[i] / 255;
  img.delete(); surface.delete();
  return dark / ((width * PX) * (1000 * PX));
}

for (const file of SAMPLES) {
  const font = Font.fromBytes(new Uint8Array(readFileSync(`public/samples/${file}`)));
  const style = matchGray(styleFrom(measure(font), source.measure, source.cjk), font, med);
  const latin = ink([...texts.latin].filter((ch) => font.glyph(ch) !== null).map((ch) => [font.skpath(ch), font.advance(ch)]));
  const row = (key: string) => ink([...texts[key]].filter((ch) => med.get(ch)).map((ch) => [drawGlyph(med.get(ch)!, style, ch, med.adv(ch)), faceAdvance(med.adv(ch), style)]));
  const zh = row("zh"), ko = row("ko");
  console.log(`${file.padEnd(24)} Chinese/Latin ${(zh / latin).toFixed(2)}  Korean/Latin ${(ko / latin).toFixed(2)}  face ${style.sx.toFixed(2)} x ${style.sy.toFixed(2)}`);
}
