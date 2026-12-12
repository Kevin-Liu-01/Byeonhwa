// Writes public/fonts/case.woff2, the font the type case is cast in when the page opens: every
// glyph the converter draws, from the first sample, with the engine the converter runs. The
// case holds the whole font before any run, and a run casts every sort again. Each Japanese
// form also takes a private-use code point, from U+E000 in the order the converter draws them,
// so the page can set it as plain text. The glyphs are drawn in parallel, a share to a process.
//
//   cd site && pnpm exec tsx scripts/case-font.ts

import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, availableParallelism } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import samples from "../data/samples.json";

type Drawn = { key: string; advance: number; contours: number[][][] };

const keys = (JSON.parse(readFileSync("public/port/medians.json", "utf8")) as { keys: string[] }).keys;
const sample = samples[0];
const share = process.argv.indexOf("--share");

if (share > 0) {
  // one process's share: every glyph whose place in the order is its number modulo the count
  const [n, of, out] = [Number(process.argv[share + 1]), Number(process.argv[share + 2]), process.argv[share + 3]];
  const { loadCK } = await import("../lib/byeonhwa/test/load-ck");
  const { loadDataNode } = await import("../lib/byeonhwa/data");
  const { Font } = await import("../lib/byeonhwa/font");
  const { measure } = await import("../lib/byeonhwa/measure");
  const { matchGray } = await import("../lib/byeonhwa/gray");
  const { drawGlyph, faceAdvance, styleFrom } = await import("../lib/byeonhwa/render");
  const { ttContours } = await import("../lib/byeonhwa/contours");
  await loadCK();
  const { med, source } = loadDataNode("public/port");
  const font = Font.fromBytes(new Uint8Array(readFileSync(`public/samples/${sample.file}`)));
  const style = matchGray(styleFrom(measure(font), source.measure, source.cjk), font, med);
  const drawn: Drawn[] = [];
  keys.forEach((key, i) => {
    if (i % of !== n) return;
    const strokes = med.get(key);
    if (!strokes || !strokes.length) return;
    const adv = med.adv(key);
    const path = drawGlyph(strokes, style, key.startsWith("ja:") ? key.slice(3) : key, adv);
    drawn.push({ key, advance: Math.round(faceAdvance(adv, style)), contours: ttContours(path) });
    path.delete();
  });
  writeFileSync(out, JSON.stringify(drawn));
  process.exit(0);
}

const { loadDataNode } = await import("../lib/byeonhwa/data");
const { writeTTF } = await import("../lib/byeonhwa/ttf");
const { source } = loadDataNode("public/port");
const dir = mkdtempSync(join(tmpdir(), "case-"));
const of = Math.max(1, Math.min(8, availableParallelism() - 2));
const t0 = performance.now();
const run = promisify(execFile);
await Promise.all(
  Array.from({ length: of }, (_, n) => run(process.execPath, [...process.execArgv, process.argv[1], "--share", String(n), String(of), join(dir, `${n}.json`)], { maxBuffer: 1 << 26 })),
);
const drawn = Array.from({ length: of }, (_, n) => JSON.parse(readFileSync(join(dir, `${n}.json`), "utf8")) as Drawn[]).flat();
const ms = performance.now() - t0;

const pua = new Map(keys.filter((k) => k.startsWith("ja:")).map((k, i) => [k, 0xe000 + i]));
const glyphs = drawn
  .sort((a, b) => (a.key < b.key ? -1 : 1))
  .map((g) => {
    const ja = g.key.startsWith("ja:");
    const cp = (ja ? g.key.slice(3) : g.key).codePointAt(0)!;
    return { name: `uni${cp.toString(16).toUpperCase().padStart(4, "0")}${ja ? ".jp" : ""}`, codepoint: ja ? pua.get(g.key)! : cp, advance: g.advance, contours: g.contours };
  });

const bytes = writeTTF({
  family: "Byeonhwa Case",
  style: "Regular",
  psName: "ByeonhwaCase-Regular",
  version: "Version 0.100; drawn by Byeonhwa",
  copyright: `${source.copyright} Strokes traced from Noto Sans CJK SC and redrawn by Byeonhwa, styled from measurements of ${sample.name}.`,
  description: `CJK drawn by Byeonhwa from Noto Sans CJK, styled from measurements of ${sample.name}.`,
  license: source.license,
  licenseURL: "https://openfontlicense.org",
  glyphs,
  jpSubstitutions: [],
});
writeFileSync(join(dir, "case.ttf"), bytes);
// a Python with fontTools and brotli: $PYTHON, or the repository's own (README: python3 -m venv .venv)
const py = process.env.PYTHON ?? (existsSync("../.venv/bin/python") ? "../.venv/bin/python" : "python3");
execFileSync(py, ["-I", "-m", "fontTools.ttLib.woff2", "compress", "-o", "public/fonts/case.woff2", join(dir, "case.ttf")]);
console.log(`${glyphs.length} glyphs from ${sample.name} on ${of} processes in ${(ms / 1000).toFixed(1)} s`);
