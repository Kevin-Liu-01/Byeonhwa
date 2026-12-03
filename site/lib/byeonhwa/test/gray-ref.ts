// gray.ts's measure on a professional CJK face's own glyphs: its Chinese and Korean paragraphs
// against its own Latin paragraph, for the targets Byeonhwa's drawing should meet.
//   pnpm exec tsx lib/byeonhwa/test/gray-ref.ts <font.ttc|otf|ttf>...
import { readFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { Font } from "../font";

const ck = await loadCK();
const texts = JSON.parse(readFileSync("data/port.json", "utf8")).texts as Record<string, string>;
const PX = 0.1;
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
for (const file of process.argv.slice(2)) {
  const f = Font.fromBytes(new Uint8Array(readFileSync(file)));
  const run = (s: string) => ink([...s].filter((ch) => f.glyph(ch) !== null).map((ch) => [f.skpath(ch), f.advance(ch)]));
  const latin = run(texts.latin), zh = run(texts.zh), ko = run(texts.ko);
  console.log(`${f.family.padEnd(28)} Chinese/Latin ${(zh / latin).toFixed(2)}  Korean/Latin ${ko > 0 ? (ko / latin).toFixed(2) : "none"}`);
}
