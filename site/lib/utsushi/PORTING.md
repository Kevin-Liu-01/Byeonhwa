# Porting Utsushi to TypeScript

The in-browser porter runs the Python pipeline's drawing rules in TypeScript, on CanvasKit
(Skia compiled to WebAssembly, the same Skia that skia-python wraps). Every module here has a
Python original in `port/`, and parity with it is the measure of done.

## Layout

| TypeScript (`site/lib/utsushi/`) | Python original | What it does |
| --- | --- | --- |
| `ck.ts` | none | holds the CanvasKit instance: `setCK(ck)`, `CK()` |
| `geom.ts` | `port/glyphs.py` helpers, `port/skeleton.py` `rdp` | polygon helpers: `runs`, `ray`, `bbox`, `area`, `segDist`, `rdp` |
| `font.ts` | `port/glyphs.py` `Font` | a fontkit font as polygons and straight lines at 1000 units per em |
| `measure.ts` | `port/measure.py` | `measure(font)`: the Latin numbers, same keys as Python |
| `render.ts` | `port/render.py` (and `Stroke` from `port/skeleton.py`) | `styleFrom`, `drawGlyph`, `faceAdvance`, `cornerRound` |
| `contours.ts` | `port/build_font.py` `contours`, `tt_glyph` | a CanvasKit path as polygons, oriented for TrueType |
| `ttf.ts` | `port/build_font.py` `build_font` | writes the TrueType file |
| `data.ts` | `port/web_data.py` | reads `site/public/port/medians.{json,bin}` and `source.json` |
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

`site/lib/utsushi/test/` holds Node harnesses (run from `site/` with `pnpm tsx lib/utsushi/test/<name>.ts`):

- **render:** draws the test set from each `style-<label>.json` and compares it to `ref-<label>.json`, rasterised at 256 px, by intersection over union. The target is a mean of 0.98 or more per input, with no glyph under 0.9.
- **measure:** compares each numeric field with `measure-<label>.json`.
- **ttf:** writes a font. Then:
  - fontTools reads it back;
  - Chrome loads it through `FontFace`, which runs OTS;
  - CoreText accepts it (`swift` with `CTFontManagerCreateFontDescriptorsFromData`).
