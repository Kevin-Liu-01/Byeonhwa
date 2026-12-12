// Reads Byeonhwa's drawing back with macOS Vision: each sample's Chinese, Japanese and Korean
// paragraph, 24 characters, set in rows at 24, 36 and 56 px. Prints the share of characters
// read. Needs ocr.swift compiled to ~/Library/Logs/yinni/bin/ocr (port/ocr.swift).
//   pnpm exec tsx lib/byeonhwa/test/legible-ocr.ts <outdir>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { loadCK } from "./load-ck";
import { loadDataNode } from "../data";
import { Font } from "../font";
import { measure } from "../measure";
import { matchGray } from "../gray";
import { drawGlyph, styleFrom } from "../render";

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const ck = await loadCK();
const { med, source } = loadDataNode("public/port");
const texts = JSON.parse(readFileSync("data/port.json", "utf8")).texts as Record<string, string>;
const LANGS: [string, string][] = [["zh", "zh-Hans"], ["ja", "ja-JP"], ["ko", "ko-KR"]];
const SAMPLES = ["katagami-sans.woff2", "instrument-serif.woff2", "inter.woff2", "arvo.ttf", "eb-garamond.woff2", "playfair-display.woff2", "oswald.woff"];
const SIZES = [24, 36, 56];
const jobs: { png: string; lang: string }[] = [];
const meta: { font: string; engine: string; key: string; text: string }[] = [];
for (const file of SAMPLES) {
  const m = measure(Font.fromBytes(new Uint8Array(readFileSync(`public/samples/${file}`))));
  {
    const engine = "now";
    const style = matchGray(styleFrom(m, source.measure, source.cjk), Font.fromBytes(new Uint8Array(readFileSync(`public/samples/${file}`))), med);
    for (const [key, lang] of LANGS) {
      const chars = [...texts[key]].filter((c) => med.get(c)).slice(0, 24);
      const paths = chars.map((c) => drawGlyph(med.get(c)!, style, c, med.adv(c)));
      for (const px of SIZES) {
        const k = px / 1000, perRow = 12, rows = Math.ceil(chars.length / perRow);
        const surface = ck.MakeSurface(Math.ceil(perRow * px * 1.05 + 2 * px), Math.ceil(rows * px * 1.5 + px))!;
        const c = surface.getCanvas();
        c.clear(ck.WHITE);
        const ink = new ck.Paint(); ink.setAntiAlias(true); ink.setColor(ck.BLACK);
        paths.forEach((p, i) => {
          c.save(); c.translate(px + (i % perRow) * px * 1.05, px + Math.floor(i / perRow) * px * 1.5 + 880 * k); c.scale(k, -k); c.drawPath(p, ink); c.restore();
        });
        const png = `${out}/${file}-${engine}-${key}-${px}.png`;
        writeFileSync(png, surface.makeImageSnapshot().encodeToBytes()!);
        surface.delete();
        jobs.push({ png, lang });
        meta.push({ font: file, engine, key, text: chars.join("") });
      }
      paths.forEach((p) => p.delete());
    }
  }
}
writeFileSync(`${out}/jobs.json`, JSON.stringify(jobs));
const reads: string[] = JSON.parse(execFileSync(`${homedir()}/Library/Logs/yinni/bin/ocr`, [`${out}/jobs.json`], { maxBuffer: 1 << 26 }).toString());
function lcs(a: string[], b: string[]) {
  const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) L[i][j] = a[i - 1] === b[j - 1] ? L[i - 1][j - 1] + 1 : Math.max(L[i - 1][j], L[i][j - 1]);
  return L[a.length][b.length];
}
const score = new Map<string, [number, number]>();
meta.forEach((mm, i) => {
  const want = [...mm.text], got = [...reads[i].replace(/\s+/g, "")];
  const k = `${mm.font} ${mm.engine}`;
  const [a, b] = score.get(k) ?? [0, 0];
  score.set(k, [a + lcs(want, got), b + want.length]);
});
for (const [k, [a, b]] of score) console.log(`${k.padEnd(32)} ${((100 * a) / b).toFixed(1)}% of characters read`);
