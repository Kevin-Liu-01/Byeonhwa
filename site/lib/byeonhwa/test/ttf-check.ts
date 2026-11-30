// Writes a small font with contours.ts and ttf.ts into build/web/ttf-check.ttf, then checks it
// three ways: fontTools and HarfBuzz read it (and it matches what FontBuilder builds from the
// same glyphs), Chrome loads it through FontFace (OTS), and CoreText accepts it.
//
//   pnpm tsx lib/byeonhwa/test/ttf-check.ts      (from site/)

import { execFileSync } from "child_process";
import { mkdirSync, writeFileSync } from "fs";
import { createRequire } from "module";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import type { CanvasKit, Path } from "canvaskit-wasm";
import { ttContours } from "../contours";
import { writeTTF, type TTFGlyph, type TTFSpec } from "../ttf";
import { loadCK } from "./load-ck";

const require = createRequire(import.meta.url);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const OUT = join(ROOT, "build/web");
const FONT = join(OUT, "ttf-check.ttf");
const PY = join(homedir(), "repos/Katagami/.venv/bin/python");
const PLAYWRIGHT = join(homedir(), "repos/Prototemplate/node_modules/playwright-core");

const results: [string, boolean, string][] = [];
function report(name: string, ok: boolean, detail: string) {
  results.push([name, ok, detail]);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

// ---- the font ------------------------------------------------------------------------------

/** Test glyphs from plain CanvasKit paths, and how many contours each must come out with. */
function testGlyphs(ck: CanvasKit): { glyph: TTFGlyph; contours: number }[] {
  const rect = (p: Path, l: number, b: number, r: number, t: number) => p.addRect(ck.LTRBRect(l, b, r, t));
  const draw = (fill: "winding" | "evenodd", build: (p: Path) => void) => {
    const p = new ck.Path();
    p.setFillType(fill === "evenodd" ? ck.FillType.EvenOdd : ck.FillType.Winding);
    build(p);
    const contours = ttContours(p);
    p.delete();
    return contours;
  };
  return [
    // 一: one bar
    { glyph: { name: "uni4E00", codepoint: 0x4e00, advance: 1000, contours: draw("winding", (p) => rect(p, 80, 360, 920, 440)) }, contours: 1 },
    // 一 in its Japanese form: a thinner bar and a dot, reached only by locl
    {
      glyph: {
        name: "uni4E00.jp", codepoint: null, advance: 1000,
        contours: draw("winding", (p) => { rect(p, 120, 380, 880, 420); p.addCircle(500, 600, 40); }),
      },
      contours: 2,
    },
    // 口: a counter, both rectangles drawn the same way round under even-odd fill
    { glyph: { name: "uni53E3", codepoint: 0x53e3, advance: 1000, contours: draw("evenodd", (p) => { rect(p, 80, 80, 920, 920); rect(p, 200, 200, 800, 800); }) }, contours: 2 },
    // 十: two overlapping bars, one outline once the overlap is removed
    { glyph: { name: "uni5341", codepoint: 0x5341, advance: 1000, contours: draw("winding", (p) => { rect(p, 80, 360, 920, 440); rect(p, 460, 40, 540, 860); }) }, contours: 1 },
    // 〇: a ring of conics, with an unusual advance so Chrome's check can tell the font is used
    { glyph: { name: "uni3007", codepoint: 0x3007, advance: 870, contours: draw("evenodd", (p) => { p.addCircle(435, 380, 400); p.addCircle(435, 380, 320); }) }, contours: 2 },
    // 한: a Hangul-width glyph, a ring whose hole is drawn the other way round (winding) and a bar
    {
      glyph: {
        name: "uniD55C", codepoint: 0xd55c, advance: 920,
        contours: draw("winding", (p) => {
          p.addOval(ck.LTRBRect(160, 100, 760, 700));
          p.addOval(ck.LTRBRect(260, 200, 660, 600), true);
          rect(p, 60, 760, 860, 820);
        }),
      },
      contours: 3,
    },
  ];
}

// ---- 1. fontTools and HarfBuzz -------------------------------------------------------------

// Reads the font back, checks it against the spec, shapes 一 as Japanese and Chinese, and builds
// the same glyphs with FontBuilder as port/build_font.py does to compare every table.
const PY_CHECK = String.raw`
import io, json, logging, sys
from fontTools.ttLib import TTFont
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
import uharfbuzz as hb

path, spec_path = sys.argv[1], sys.argv[2]
spec = json.load(open(spec_path))
log = io.StringIO()
handler = logging.StreamHandler(log)
handler.setLevel(logging.WARNING)
logging.getLogger("fontTools").addHandler(handler)
problems = []

font = TTFont(path, checkChecksums=2)  # a table whose checksum is wrong raises
def dump(f):
    out = {}
    for tag in sorted(f.keys()):
        if tag != "GlyphOrder":
            buf = io.StringIO()
            f.saveXML(buf, tables=[tag])  # decompiles the table
            out[tag] = [l for l in buf.getvalue().splitlines()[2:]]
    return out
ours = dump(font)
data = open(path, "rb").read()
total = sum(int.from_bytes(data[i:i + 4], "big") for i in range(0, len(data), 4)) & 0xFFFFFFFF
if total != 0xB1B0AFBA:
    problems.append(f"the file sums to {total:#x}, not 0xB1B0AFBA")

glyphs = spec["glyphs"]
order = font.getGlyphOrder()
if len(order) != len(glyphs):
    problems.append(f"{len(order)} glyphs, expected {len(glyphs)}")
best = font.getBestCmap()
if set(best) != {g["codepoint"] for g in glyphs if g["codepoint"] is not None}:
    problems.append(f"cmap holds {sorted(best)}")
glyf, hmtx = font["glyf"], font["hmtx"]

def inside(p, c):
    hit = False
    for (ax, ay), (bx, by) in zip(c, c[1:] + c[:1]):
        if (ay > p[1]) != (by > p[1]) and p[0] < ax + (p[1] - ay) * (bx - ax) / (by - ay):
            hit = not hit
    return hit

def area(c):
    return sum(ax * by - bx * ay for (ax, ay), (bx, by) in zip(c, c[1:] + c[:1])) / 2

for i, g in enumerate(glyphs):
    name = order[i]
    if g["codepoint"] is not None and best.get(g["codepoint"]) != name:
        problems.append(f"U+{g['codepoint']:04X} maps to {best.get(g['codepoint'])}, not glyph {i}")
    adv, lsb = hmtx[name]
    if adv != g["advance"]:
        problems.append(f"{g['name']}: advance {adv}, expected {g['advance']}")
    gl = glyf[name]
    if gl.numberOfContours == 0:
        if g["contours"]:
            problems.append(f"{g['name']} is empty")
        continue
    coords, ends, flags = gl.getCoordinates(glyf)
    pts = [tuple(p) for p in coords]
    contours = [pts[a:b + 1] for a, b in zip([0] + [e + 1 for e in ends[:-1]], ends)]
    if [list(map(list, c)) for c in contours] != g["contours"]:
        problems.append(f"{g['name']}: the points read back differ from the spec")
    if any(not (f & 1) for f in flags):
        problems.append(f"{g['name']} has off-curve points")
    if lsb != gl.xMin:
        problems.append(f"{g['name']}: lsb {lsb}, xMin {gl.xMin}")
    for k, c in enumerate(contours):
        depth = sum(inside(c[0], d) for j, d in enumerate(contours) if j != k)
        if (area(c) < 0) != (depth % 2 == 0):
            problems.append(f"{g['name']} contour {k} (depth {depth}) runs the wrong way")

gid = {g["name"]: i for i, g in enumerate(glyphs)}
table = font["GSUB"].table
systems = sorted((r.ScriptTag, r.Script.DefaultLangSys is not None, tuple(l.LangSysTag for l in r.Script.LangSysRecord)) for r in table.ScriptList.ScriptRecord)
if systems != [(s, False, ("JAN ",)) for s in ("DFLT", "hani", "kana")]:
    problems.append(f"GSUB language systems {systems}")
if [f.FeatureTag for f in table.FeatureList.FeatureRecord] != ["locl"]:
    problems.append("GSUB features are not just locl")
lookup = table.LookupList.Lookup[0]
mapping = {font.getGlyphID(a): font.getGlyphID(b) for a, b in lookup.SubTable[0].mapping.items()}
if lookup.LookupType != 1 or mapping != {gid[a]: gid[b] for a, b in spec["jp"]}:
    problems.append(f"locl lookup type {lookup.LookupType} maps {mapping}")

hbfont = hb.Font(hb.Face(hb.Blob(data)))
def shape(text, lang):
    buf = hb.Buffer()
    buf.add_str(text)
    buf.language = lang
    buf.guess_segment_properties()
    hb.shape(hbfont, buf, {})
    return [g.codepoint for g in buf.glyph_infos]
shaped = {lang: shape(spec["jp_text"], lang) for lang in ("ja", "zh")}
base, jp = spec["jp"][0]
if shaped != {"ja": [gid[jp]], "zh": [gid[base]]}:
    problems.append(f"HarfBuzz shaped {spec['jp_text']} as {shaped}")

# What port/build_font.py builds from the same glyphs with FontBuilder.
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder([g["name"] for g in glyphs])
fb.setupCharacterMap({g["codepoint"]: g["name"] for g in glyphs if g["codepoint"] is not None})
pens = {}
for g in glyphs:
    pen = TTGlyphPen(None)
    for c in g["contours"]:
        pen.moveTo(tuple(c[0]))
        for p in c[1:]:
            pen.lineTo(tuple(p))
        pen.closePath()
    pens[g["name"]] = pen.glyph()
fb.setupGlyf(pens)
rglyf = fb.font["glyf"]
metrics = {}
for g in glyphs:
    rg = rglyf[g["name"]]
    rg.recalcBounds(rglyf)
    metrics[g["name"]] = (g["advance"], getattr(rg, "xMin", 0) if rg.numberOfContours else 0)
fb.setupHorizontalMetrics(metrics)
fb.setupHorizontalHeader(ascent=1160, descent=-288)
n = spec["names"]
fb.setupNameTable({"copyright": n["copyright"], "familyName": n["family"], "styleName": n["style"],
                   "uniqueFontIdentifier": n["uniqueId"], "fullName": n["fullName"], "psName": n["psName"],
                   "version": n["version"], "description": n["description"],
                   "licenseDescription": n["license"], "licenseInfoURL": n["licenseURL"]})
fb.setupOS2(sTypoAscender=880, sTypoDescender=-120, sTypoLineGap=0, usWinAscent=1160, usWinDescent=288,
            usWeightClass=400, fsType=0, achVendID="NONE",
            ulCodePageRange1=(1 << 0) | (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20))
fb.font["OS/2"].recalcUnicodeRanges(fb.font)
fb.setupPost(keepGlyphNames=False)
subs = "\n".join(f"    sub {a} by {b};" for a, b in spec["jp"])
systems = "".join(f"languagesystem {s} {l};\n" for s in ("DFLT", "hani", "kana") for l in ("dflt", "JAN "))
body = "".join(f"  script {s};\n  language JAN;\n  lookup JP;\n" for s in ("DFLT", "hani", "kana"))
fb.addOpenTypeFeatures(f"{systems}lookup JP {{\n{subs}\n}} JP;\nfeature locl {{\n{body}}} locl;\n")
buf = io.BytesIO()
fb.save(buf)
buf.seek(0)
ref = dump(TTFont(buf))
# Kept apart on purpose: the timestamps and checksum, fontRevision (ours reads name 5's number,
# FontBuilder leaves 1.0), and OS/2 version 4 with fsSelection REGULAR (FontBuilder: 3 and 0).
skip = ("<created", "<modified", "<checkSumAdjustment", "<fontRevision", "<version", "<fsSelection")
differ = {}
for tag in sorted(set(ours) | set(ref)):
    a = [l for l in ours.get(tag, []) if not l.strip().startswith(skip)]
    b = [l for l in ref.get(tag, []) if not l.strip().startswith(skip)]
    if a != b:
        differ[tag] = [l for l in a if l not in b][:3] + ["vs"] + [l for l in b if l not in a][:3]
if differ:
    problems.append(f"differs from FontBuilder in {differ}")

warnings = [l for l in log.getvalue().splitlines() if l.strip()]
problems += [f"fontTools warned: {w}" for w in warnings]
tables = [(tag, f"{e.checkSum:#010x}", e.length, e.offset) for tag, e in sorted(font.reader.tables.items())]
print(json.dumps({"problems": problems, "tables": tables, "shaped": shaped, "compared": sorted(set(ours) - {"loca"})}))
`;

function checkFontTools(specPath: string) {
  try {
    const out = execFileSync(PY, ["-I", "-B", "-c", PY_CHECK, FONT, specPath], { encoding: "utf8" });
    const r = JSON.parse(out) as { problems: string[]; tables: [string, string, number, number][]; shaped: Record<string, number[]>; compared: string[] };
    console.log("  tag     checksum    length    offset");
    for (const [tag, sum, len, off] of r.tables) console.log(`  ${tag.padEnd(4)}  ${sum}  ${String(len).padStart(8)}  ${String(off).padStart(8)}`);
    report(
      "fontTools",
      !r.problems.length,
      r.problems.length
        ? r.problems.join("; ")
        : `reads all ${r.tables.length} tables with no warnings; glyphs, cmap, advances, points and contour directions match; ` +
            `HarfBuzz shapes the base character to glyph ${r.shaped.ja} in Japanese and ${r.shaped.zh} in Chinese; ` +
            `${r.compared.join(", ")} match FontBuilder's`,
    );
  } catch (e) {
    report("fontTools", false, e instanceof Error ? e.message : String(e));
  }
}

// ---- 2. Chrome (OTS) -----------------------------------------------------------------------

interface Page {
  on(event: "console", fn: (m: { text(): string }) => void): void;
  goto(url: string): Promise<unknown>;
  evaluate<R>(expression: string): Promise<R>;
}
interface Browser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

// Runs in the page, as a string: tsx's helpers do not exist there. Loads the font from its bytes,
// measures three advances at 100 px and draws 口, whose em box spans x 50..150 and y 50..150.
const BROWSER_CHECK = String.raw`async (b64) => {
  const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const face = new FontFace("TTFCheck", data.buffer);
  try {
    await face.load();
  } catch (e) {
    return { error: String(e), status: face.status, widths: [], inked: 0, counter: 0, stroke: 0 };
  }
  document.fonts.add(face);
  const canvas = document.createElement("canvas");
  canvas.width = 200;
  canvas.height = 200;
  const g = canvas.getContext("2d");
  g.font = "100px TTFCheck";
  const widths = ["\u4E00", "\u3007", "\uD55C"].map((ch) => g.measureText(ch).width);
  g.fillText("\u53E3", 50, 150);
  const px = g.getImageData(0, 0, 200, 200).data;
  const alpha = (x, y) => px[(y * 200 + x) * 4 + 3];
  let inked = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 128) inked++;
  return { error: "", status: face.status, widths, inked, counter: alpha(100, 100), stroke: alpha(64, 100) };
}`;

interface BrowserResult {
  error: string;
  status: string;
  widths: number[];
  inked: number;
  counter: number;
  stroke: number;
}

async function checkChrome(bytes: Uint8Array) {
  const { chromium } = require(PLAYWRIGHT) as { chromium: { launch(): Promise<Browser> } };
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const logs: string[] = [];
    page.on("console", (m) => logs.push(m.text()));
    await page.goto("about:blank");
    const r = await page.evaluate<BrowserResult>(`(${BROWSER_CHECK})(${JSON.stringify(Buffer.from(bytes).toString("base64"))})`);
    const ots = logs.filter((l) => /OTS|font/i.test(l));
    const widthsOk = [100, 87, 92].every((w, i) => Math.abs((r.widths[i] ?? 0) - w) < 0.01);
    const ok = !r.error && r.status === "loaded" && widthsOk && r.inked > 1000 && r.counter === 0 && r.stroke > 200 && !ots.length;
    report(
      "Chrome",
      ok,
      r.error
        ? `FontFace.load() failed: ${r.error} ${ots.join(" ")}`
        : `FontFace ${r.status}; advances at 100 px ${r.widths.map((w) => w.toFixed(1)).join(", ")} (expected 100, 87, 92); ` +
            `口 inks ${r.inked} px with its counter empty (alpha ${r.counter}) and its side inked (alpha ${r.stroke})` +
            (ots.length ? `; console: ${ots.join(" ")}` : ""),
    );
  } finally {
    await browser.close();
  }
}

// ---- 3. CoreText ---------------------------------------------------------------------------

const SWIFT = `import CoreText
import Foundation

// Reads the font with CoreText without installing it, and prints what CoreText makes of it.
let data = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
guard let descriptors = CTFontManagerCreateFontDescriptorsFromData(data as CFData) as? [CTFontDescriptor],
      let descriptor = descriptors.first else {
  print("FAIL CoreText made no font descriptors")
  exit(1)
}
let font = CTFontCreateWithFontDescriptor(descriptor, 1000, nil)
var chars: [UniChar] = Array("\\u{53E3}".utf16)
var glyphs = [CGGlyph](repeating: 0, count: chars.count)
let mapped = CTFontGetGlyphsForCharacters(font, &chars, &glyphs, chars.count)
var advance = CGSize.zero
CTFontGetAdvancesForGlyphs(font, .horizontal, &glyphs, &advance, 1)
let box = CTFontCreatePathForGlyph(font, glyphs[0], nil)?.boundingBox ?? .zero
print("family=\\(CTFontCopyFamilyName(font) as String)")
print("postscript=\\(CTFontCopyPostScriptName(font) as String)")
print("glyphs=\\(CTFontGetGlyphCount(font)) mapped=\\(mapped) glyph=\\(glyphs[0]) advance=\\(advance.width) box=\\(box.minX),\\(box.minY),\\(box.maxX),\\(box.maxY)")
`;

function checkCoreText(spec: TTFSpec, glyphCount: number, mouth: number) {
  const script = join(OUT, "ttf-check.swift");
  writeFileSync(script, SWIFT);
  try {
    const out = execFileSync("swift", [script, FONT], { encoding: "utf8" });
    const field = (k: string) => new RegExp(`${k}=([^\\n ]*)`).exec(out)?.[1];
    const family = /family=(.*)/.exec(out)?.[1];
    const ok =
      family === spec.family && field("postscript") === spec.psName && field("glyphs") === String(glyphCount) &&
      field("mapped") === "true" && field("glyph") === String(mouth) && field("advance") === "1000.0" && field("box") === "80.0,80.0,920.0,920.0";
    report("CoreText", ok, out.trim().split("\n").join("; "));
  } catch (e) {
    report("CoreText", false, e instanceof Error ? e.message : String(e));
  }
}

// ---- run -----------------------------------------------------------------------------------

async function main() {
  const ck = await loadCK();
  const tests = testGlyphs(ck);
  for (const { glyph, contours } of tests) {
    if (glyph.contours.length !== contours) throw new Error(`${glyph.name}: ttContours gave ${glyph.contours.length} contours, expected ${contours}`);
  }
  const spec: TTFSpec = {
    family: "Byeonhwa TTF Check",
    style: "Regular",
    psName: "ByeonhwaTTFCheck-Regular",
    version: "Version 0.100; test build, not a release",
    uniqueId: "ByeonhwaTTFCheck-Regular;0.100;test",
    copyright: "Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'. Test shapes drawn by ttf-check.ts.",
    description: "A test font for Byeonhwa's TrueType writer.",
    license: "This Font Software is licensed under the SIL Open Font License, Version 1.1. This license is available with a FAQ at: https://openfontlicense.org",
    licenseURL: "https://openfontlicense.org",
    glyphs: tests.map((t) => t.glyph),
    jpSubstitutions: [["uni4E00", "uni4E00.jp"]],
  };
  const bytes = writeTTF(spec);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(FONT, bytes);
  console.log(`wrote ${FONT} (${bytes.length} bytes)`);

  // The spec as the checks see it: the three glyphs every font starts with, then the test glyphs.
  const all = [
    { name: ".notdef", codepoint: null, advance: 1000, contours: [[[100, -120], [100, 880], [900, 880], [900, -120]], [[160, -60], [840, -60], [840, 820], [160, 820]]] },
    { name: "space", codepoint: 0x20, advance: 250, contours: [] },
    { name: "uni3000", codepoint: 0x3000, advance: 1000, contours: [] },
    ...spec.glyphs,
  ];
  const specPath = join(OUT, "ttf-check.json");
  writeFileSync(specPath, JSON.stringify({
    glyphs: all, jp: spec.jpSubstitutions, jp_text: "一",
    names: { ...spec, fullName: `${spec.family} ${spec.style}`, glyphs: undefined, jpSubstitutions: undefined },
  }));

  checkFontTools(specPath);
  await checkChrome(bytes);
  checkCoreText(spec, all.length, all.findIndex((g) => g.name === "uni53E3"));
  const failed = results.filter((r) => !r[1]).length;
  console.log(failed ? `${failed} of ${results.length} checks failed` : `all ${results.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
