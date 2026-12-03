# Porting Byeonhwa to TypeScript

The in-browser porter runs Byeonhwa's drawing rules in TypeScript, on CanvasKit (Skia
compiled to WebAssembly, the same Skia that skia-python wraps). It began as a port of the
Python pipeline in `port/`. For Chinese, Japanese and Korean it now leads: it draws details
`port/render.py` does not (gray matching, Ming and Myungjo strokes), and `port/story.py`,
`port/legible.py` and `port/site_data.py` draw those scripts through it (`port/ts_engine.py`
runs `site/scripts/engine.ts`). `render.py` still draws the story's other scripts. A change is
measured by Vision reading it back (`test/legible-ocr.ts`), by gray against professional
faces (`test/gray.ts`), and by proofs beside Hiragino Mincho, Hiragino Sans GB and AppleMyungjo
(`test/proof-reference.ts`).

## Layout

| TypeScript (`site/lib/byeonhwa/`) | Python original | What it does |
| --- | --- | --- |
| `ck.ts` | none | holds the CanvasKit instance: `setCK(ck)`, `CK()` |
| `geom.ts` | `port/glyphs.py` helpers, `port/skeleton.py` `rdp` | polygon helpers: `runs`, `ray`, `bbox`, `area`, `segDist`, `rdp` |
| `font.ts` | `port/glyphs.py` `Font` | a fontkit font as polygons and straight lines at 1000 units per em, a variable one at wght 400 |
| `measure.ts` | `port/measure.py` | `measure(font)`: the Latin numbers, same keys as Python |
| `render.ts` | `port/render.py` (and `Stroke` from `port/skeleton.py`) | `styleFrom`, `drawGlyph`, `faceAdvance`, `cornerRound` |
| `contours.ts` | `port/build_font.py` `contours`, `tt_glyph` | a CanvasKit path as polygons, oriented for TrueType |
| `ttf.ts` | `port/build_font.py` `build_font` | writes the TrueType file |
| `data.ts` | `port/web_data.py` | reads `site/public/port/medians.{json,bin}` and `source.json` |
| `probes.ts` | `port/measure.py`'s probe points | the letters `measure()` reads, as outlines, with where each number was taken, for the page's specimen |
| `anatomy.ts` | `port/site_data.py` `borrowed`, `end_letter` | one glyph's strokes: the line each was drawn along, its outline, and the Latin letter each end borrows |
| `gray.ts` | none | `matchGray`: scales every width so the CJK sits as dark beside the input's Latin as a professional family's |
| `worker.ts` | none | one worker of the page's pool (`site/lib/porter.ts`): measure, anatomy, draw a batch, write |
| `test/*.ts` | none | parity harnesses, run with `pnpm tsx` from `site/` |

## Conventions

- TypeScript strict, ES modules, no dependencies beyond `canvaskit-wasm` and `fontkit`.
- Coordinates are font units at 1000 per em, y up, as in Python.
- Points are `[x, y]` tuples (`type Pt = [number, number]`). Follow numpy semantics exactly where Python relies on them:
  - `np.gradient` is central differences inside and one-sided at the ends;
  - `np.interp` clamps at both ends;
  - `np.unwrap` unwraps angles;
  - `round` is banker's rounding in Python, so use it only where Python does.
- Keep names and the order of operations close to Python's, so a diff of behaviour can be traced line by line. Keep Python's comments where they explain a rule.
- CanvasKit objects live in WebAssembly memory. `delete()` every intermediate `Path` once it is no longer needed. A worker draws about 4,000 glyphs.

## skia-python to CanvasKit

| skia-python | CanvasKit 0.40 |
| --- | --- |
| `skia.Path()` | `new ck.Path()` |
| `path.moveTo / lineTo / quadTo / conicTo / cubicTo / close` | the same names |
| `path.addCircle(x, y, r)` | `path.addCircle(x, y, r)` |
| `skia.Op(a, b, op)` | `ck.Path.MakeFromOp(a, b, ck.PathOp.Union / Difference / Intersect)`; returns a new path or null |
| `skia.Simplify(p)` | `const q = p.copy(); q.simplify()`: in place, returns the path, sets fill to EvenOdd |
| `path.contains(x, y)` | the same |
| `path.computeTightBounds()` | returns `Float32Array [left, top, right, bottom]` |
| `path.getFillType() / setFillType()` | `ck.FillType.Winding / EvenOdd` |
| `path.offset(dx, dy)` | in place |
| `skia.Path(p)` (copy) | `p.copy()` |
| `skia.Path.Iter` | `path.toCmds()`: a flat Float32Array of `verb, points…`. MOVE=0 x y, LINE=1 x y, QUAD=2 x1 y1 x2 y2, CONIC=3 x1 y1 x2 y2 w, CUBIC=4 x1 y1 x2 y2 x3 y3, CLOSE=5 |
| `skia.CornerPathEffect.Make(r).filterPath(...)` | not exposed: `cornerRound(path, r)` in `render.ts` reimplements SkCornerPathEffect. It rounds each corner between two line segments with a quad from `radius` before the corner to `radius` after it (half the segment when the segment is shorter than twice the radius), and leaves curves alone |
| `ck.MakeSurface(w, h)` | a CPU raster surface, also in Node, for parity tests |

## Data

- `site/public/port/medians.json` and `medians.bin` (written by `port/web_data.py`):
  - `keys` are characters, or `"ja:"` and a character for the Japanese forms;
  - `adv` is each key's source advance (1000, or 920 for Hangul);
  - `first[k]` and `count[k]` index the strokes;
  - per stroke: `closed` (0/1), `ends` (two codes: 0 free, 1 joined, 2 junction, 3 closed), `heavy`, and `npts`;
  - the points are int16 in sixteenths of a unit (`q: 16`), in stroke order, two values per point.
- `site/public/port/source.json` holds `measure` (`measure()` of Noto Sans CJK's Latin), `cjk` (`cjk_widths()`), `copyright` and `license`.
- `build/web/` holds the Python references, not served:
  - `measure-<label>.json`: what `measure()` returns for each input;
  - `style-<label>.json`: `asdict(style_from(...))`;
  - `ref-<label>.json`: `draw_glyph()` of the test set as contours.
- The labels are `KSans`, `KSerif`, `Slab` and `Oldstyle`. The inputs are `~/repos/Katagami/fonts/sans/KatagamiSans[wght].ttf`, `~/repos/Katagami/fonts/serif/KatagamiSerif[wght].ttf`, `vendor/arvo/Arvo-Regular.ttf` and `vendor/eb-garamond/EBGaramond[wght].ttf`, all at their default instance (wght 400).

## Parity

`site/lib/byeonhwa/test/` holds Node harnesses (run from `site/` with `pnpm tsx lib/byeonhwa/test/<name>.ts`):

- **render:** draws the test set and the finale's CJK (你好哈囉こんにちは안녕하세요) from each `style-<label>.json` and compares it to `ref-<label>.json`, rasterised at 256 px, by intersection over union. Python draws the references from the medians as `medians.bin` stores them, in sixteenths of a unit, so a rule's threshold reads the same points in both. 囉 is outside the porter's set, so its reference carries its strokes. The target is a mean of 0.98 or more per input, with no glyph under 0.9.
- **measure:** compares each numeric field with `measure-<label>.json`.
- **ttf:** writes a font. Then:
  - fontTools reads it back;
  - Chrome loads it through `FontFace`, which runs OTS;
  - CoreText accepts it (`swift` with `CTFontManagerCreateFontDescriptorsFromData`).

## Failures

Every failure ends the run with one message from the worker (`{ type: "error", error }`),
shown as it is. The page has a case for each:

| Dropped | Message |
| --- | --- |
| a file over 30 MB | "This file is 31 MB. Byeonhwa reads Latin fonts up to 30 MB, and a font this large is usually a CJK font already." |
| a file fontkit cannot read | "not-a-font.ttf is not a font Byeonhwa can read. It reads .ttf, .otf, .woff and .woff2 files." |
| an italic | "Katagami Sans is italic. Byeonhwa measures upright letters, so drop the upright style of this family." |
| a symbol font (only a Windows symbol cmap) | "Webdings is a symbol font: it draws pictures where the letters would be, so it has no Latin to measure." |
| fewer than 20 of A to Z and a to z | "… has no Latin letters to measure, so it may be a symbol font. Byeonhwa measures H, E, the letters a to z and the period." |
| a font missing letters measure() reads | "Arvo has no j and x, which Byeonhwa measures." |
| a font measure() cannot read | "… cannot be measured: its v does not show two strokes at 40% and 62% of the x-height." |

A variable font is not a failure. Python's `Font(path, 400)` reads it at wght 400, and so does
`font.ts`: it sets fontkit's variation coordinates on the font it opened, because fontkit's
`getVariation()` re-reads a WOFF or WOFF2 file as plain TrueType. WOFF2 decodes its glyf table
in one pass that breaks with variations set, so `font.ts` decodes it first and applies the
gvar deltas to each glyph itself. A variable WOFF keeps its default instance, since fontkit
reads its gvar from the compressed stream. The page notes the weight it measured.

`/?font=/path/to/font.ttf` runs a font this site serves the way a dropped file runs.
The phone timings are taken this way, since a test cannot drive a phone's file picker.

## Adding Hebrew

The porter draws CJK only. Hebrew is the first script outside it that the story shows as
ported, and adding it to the converter takes four pieces of work.

- **Data.** `port/web_data.py` writes the medians of Noto Sans Hebrew's 27 letters, the five
  final forms included, beside the CJK ones; these are a few kilobytes. Unlike CJK, the
  drawing needs the source outline itself, so `source.json` also carries each Hebrew glyph's
  outline as polygons and its advance.
- **Drawing.** `render.ts` takes the rules `render.py` applies to the scripts it calls "other":
  - `_scripted`: the source's own scale and advance, with no curve warp;
  - no CJK hooks;
  - the spur trims and `_landed`;
  - `_round_corner`, and the flat corners: `_ink_edge`, `_beyond` and `_crotch`;
  - miters kept within the source grown by a quarter stem;
  - `_keep_counters` with `raster_holes`, which counts counters on a raster drawn with
    `ck.MakeSurface`.

  That is about 600 lines of Python. All of them are reached only when the source outline is
  given, so the CJK path stays as it is.
- **The font.** `ttf.ts` maps U+05D0 to U+05EA, sets OS/2 Unicode range bit 11 and takes the
  advances from Noto Sans Hebrew. It adds Noto Sans Hebrew's OFL copyright line to name 0.
  Plain Hebrew letters need no GSUB.
- **The check.** The story counts a script as ported only where every glyph keeps its source's
  counters in all four inputs. The converter has to run that check for each dropped font: it
  leaves out a Hebrew letter that loses a counter and says so on the page, with no Noto
  fallback. Parity gets `ref-<label>.json` entries for the Hebrew letters.

Drawing 27 letters adds well under a second to a run. Most of the work is the port of
`_keep_counters` and its raster count, and parity for it.
