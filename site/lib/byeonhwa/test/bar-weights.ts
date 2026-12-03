// Prints a reference face's horizontal bar weights in sample glyphs: the dark runs down
// scanlines at a quarter, half and three quarters of the ink's width, and the vertical
// stems' runs across a scanline at mid height.
//   pnpm exec tsx lib/byeonhwa/test/bar-weights.ts <font> <chars>
import { readFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { Font } from "../font";

const [file, chars] = process.argv.slice(2);
const ck = await loadCK();
const font = Font.fromBytes(new Uint8Array(readFileSync(file)));
for (const ch of chars) {
  const p = font.skpath(ch);
  const b = p.computeTightBounds();
  const N = 1200;
  const surface = ck.MakeSurface(N, N)!;
  const c = surface.getCanvas();
  c.clear(ck.WHITE);
  const paint = new ck.Paint(); paint.setAntiAlias(false); paint.setColor(ck.BLACK);
  c.save(); c.translate(100, 100 + 880); c.scale(1, -1); c.drawPath(p, paint); c.restore();
  const img = surface.makeImageSnapshot();
  const px = img.readPixels(0, 0, { width: N, height: N, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB }) as Uint8Array;
  const dark = (x: number, y: number) => px[(y * N + x) * 4] < 128;
  const runsDown = (x: number) => { const r: number[] = []; let n = 0; for (let y = 0; y < N; y++) { if (dark(x, y)) n++; else if (n) { r.push(n); n = 0; } } return r; };
  const runsAcross = (y: number) => { const r: number[] = []; let n = 0; for (let x = 0; x < N; x++) { if (dark(x, y)) n++; else if (n) { r.push(n); n = 0; } } return r; };
  const xs = [0.3, 0.5, 0.7].map((f) => Math.round(100 + b[0] + (b[2] - b[0]) * f));
  const ym = Math.round(100 + 880 - (b[1] + b[3]) / 2);
  console.log(ch, "bars", xs.map((x) => runsDown(x).filter((n) => n < 60).join("/")).join("  "), "| stems", runsAcross(ym).filter((n) => n < 160).join("/"));
  paint.delete(); img.delete(); surface.delete(); p.delete();
}
