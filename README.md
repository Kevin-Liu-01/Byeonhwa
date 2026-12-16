# Byeonhwa

Byeonhwa draws Chinese, Japanese and Korean glyphs in the style of a Latin font. It measures the Latin font's stems, serifs, terminals and curves, and redraws the strokes of Noto Sans CJK with them.

Try it at [byeonhwa.kevinliu.studio](https://byeonhwa.kevinliu.studio). Pick one of fourteen sample fonts or drop a .ttf, .otf, .woff or .woff2 file, and download the TrueType font Byeonhwa draws from it. The work happens in your browser, and the file is never uploaded.

![Byeonhwa's site: a case of metal type, where each sort is cast again in the new font as its glyph is drawn](docs/case.webp)

![Katagami Sans, Katagami Serif, Arvo and EB Garamond, each followed by the Chinese, Japanese and Korean that Byeonhwa drew from it](docs/inputs.png)

## What it makes

Each font has 8,926 glyphs:

- the 3,500 most frequent hanzi in Jun Da's Modern Chinese frequency list, which cover 99.5% of running Chinese text;
- the 2,136 jōyō kanji, Japan's official list of kanji for general use, which add 803 characters the hanzi leave out, such as 時, 語 and 駅;
- the 2,350 Hangul syllables of KS X 1001, the set EUC-KR encodes;
- all 183 kana and 24 CJK punctuation marks;
- 2,066 Japanese forms, which text marked `lang="ja"` selects through a `locl` lookup.

A run in the browser took 28 seconds for Inter and 4 minutes 8 seconds for EB Garamond on a Mac with 18 cores that other work kept busy. Serif fonts take longer because each serif, beak and terminal is joined to its stroke with a path boolean.

## Limits

- Every glyph keeps the structure and proportions of Noto Sans CJK. Byeonhwa changes stroke widths, contrast, stroke ends and curves. It does not redesign a character. A serif input keeps Noto's Gothic skeleton and gains serif ends and Ming-style triangles on its bars, which is still some way from a true Ming or Mincho design.
- The 3,500 hanzi leave about one character in 220 of Chinese prose to another font. Kanji outside the jōyō list, such as many of those in Japanese personal names, fall back too.
- The fonts have no hinting, no kerning and no vertical metrics. Outlines are straight segments at a tolerance of 0.6 units.
- Light serif fonts come out light. EB Garamond's horizontals are 35 units, from its 38-unit bar.
- Dots, hooks and the end a stroke finishes at are found by rule from each stroke's shape, so some are misread. The rising tick of 氵 is drawn as a teardrop.
- Italic and symbol fonts are refused, since Byeonhwa measures upright letters.
- In the last census, run before the set grew past 1,000 hanzi, 39 of 7,248 glyphs drawn from four test fonts had a fault the legibility gate counts, such as a jog where two strokes meet.

## How it works

![永 at each step for Katagami Serif: Noto's outlines, the stroke medians, the Latin letter each stroke end borrows from, and the redrawn glyph](docs/pipeline.png)

1. **Strokes.** Noto Sans CJK draws most strokes as separate overlapping contours. Byeonhwa thins each contour to its median, a one-pixel center line, and marks each end free or joined. Where Noto cut one stroke into two contours, they are joined again, so 永 comes out as five strokes.
2. **Measures.** Byeonhwa reads the Latin font at weight 400. It takes the stem from l and H, the bar from H, contrast and stress from o, the diagonals from v, the terminals from c, e, s, a and r, the serifs from l, the beak from E, the hook tails from j and t, and the dots from i and the period.
3. **Mapping.** Each width is Noto's own CJK width, scaled by the ratio between the input's Latin and Noto's Latin. Each free stroke end takes a Latin end:

   | CJK stroke end | Latin end |
   | --- | --- |
   | free top of a vertical | l's head serif |
   | free bottom of a vertical | l's foot serif |
   | free right end of a horizontal | E's beak |
   | end of a curved stroke | the terminal of c, e, s, a or r that points the same way |
   | falling hook | j's tail |
   | rising hook | t's tail |
   | dot | the dot of i |
   | 、 | the period |

4. **Drawing.** Strokes are drawn one at a time and united with path booleans. Turns get mitred corners, and small steps where two strokes' edges miss are closed.
5. **Checking.** A legibility gate compares each port with Noto at a phone's text size: counters stay open, gaps stay clear, and no stroke goes missing. macOS Vision then reads the ported words back.

[docs/engine.md](docs/engine.md) gives every rule with its numbers, the legibility gate, the Japanese forms, and the known failures in detail.

## Why Noto Sans CJK

| Source | Strokes | License | Result |
| --- | --- | --- | --- |
| Noto Sans CJK (Source Han Sans) | overlapping contours, mostly one per stroke | OFL 1.1 | used |
| Katagami CJK 1.8 | merged per component | OFL 1.1 | would need skeletons through junctions |
| Make Me a Hanzi, Hanzi Writer | stroke medians | Arphic Public License | cannot become OFL |
| KanjiVG | stroke paths, Japanese only | CC BY-SA 3.0 | cannot become OFL |

Few-shot machine learning generators, such as FontDiffuser, were read about but not run. They output small raster images that need tracing, their training sets carry no OFL-compatible license, and they cannot keep the exact stem and serif numbers this method carries.

## Run it locally

The site needs Node and pnpm.

```bash
cd site && pnpm install && pnpm dev
```

It serves at http://localhost:3079. [docs/site.md](docs/site.md) describes the site and the scripts that build its data.

The Python engine writes the test fonts, contact sheets and proofs. It needs Python 3.12 or later and the packages in `requirements.txt`.

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

It reads its sources from `vendor/`, which git ignores. Put each download in its own folder:

- `noto-cjk-sc-vf/`, `noto-cjk-jp-vf/` and `noto-cjk-tc-vf/`: `NotoSansCJKsc-VF.otf`, `NotoSansCJKjp-VF.otf` and `NotoSansCJKtc-VF.otf` from [notofonts/noto-cjk](https://github.com/notofonts/noto-cjk) (`Sans/Variable/OTF`), each with its license.
- `noto-hebrew/`, `noto-arabic/`, `noto-thai/` and `noto-devanagari/`: Noto Sans Hebrew, Arabic, Thai and Devanagari from [google/fonts](https://github.com/google/fonts), for the legibility gate's other scripts.
- `noto-sans/`: `NotoSans[wdth,wght].ttf` from google/fonts, for the Greek and Cyrillic an input lacks.
- `arvo/` and `eb-garamond/`: `Arvo-Regular.ttf` and `EBGaramond[wght].ttf` from google/fonts.
- `hanzi-freq/`: `junda-modern.html`, Jun Da's frequency list from lingua.mtsu.edu. Only its ranking is used.
- `unihan/`: `Unihan.zip` from [unicode.org](https://www.unicode.org/Public/UCD/latest/ucd/). Only its `kJoyoKanji` field is used.

Katagami Sans and Serif come from a checkout of [Katagami](https://github.com/Kevin-Liu-01/Katagami). Set `KATAGAMI_FONTS` to its `fonts` folder, or keep it at `~/repos/Katagami/fonts`.

Trace the medians once, then build a font for an input:

```bash
.venv/bin/python -I -B port/build_font.py medians
```

```bash
.venv/bin/python -I -B port/build_font.py vendor/arvo/Arvo-Regular.ttf Slab
```

Fonts go to `build/fonts/`. `port/sheet.py`, `port/page.py`, `port/running.py` and `port/legible.py --ocr` draw the contact sheets, the test page, running-text proofs and the legibility gate's report into `proofs/`.

## Layout

- `port/` holds the Python engine and its tools.
- `site/` holds the Next.js site. `site/lib/byeonhwa/` is the engine in TypeScript, which runs in Web Workers on CanvasKit, Skia compiled to WebAssembly.
- `docs/` holds the README's pictures and the longer documents.

## License

The code is under the MIT License, in `LICENSE`. Every font Byeonhwa writes is under the SIL Open Font License 1.1, because its strokes come from Noto Sans CJK. Each font carries Noto's copyright and its Reserved Font Name "Source", and no output font may use that name. `site/public/fonts/` holds the license of every font the site serves.

The site's music and sounds were generated with ElevenLabs. The contact sheet colours follow Katagami's `tools/proof.py`, and no Katagami code is copied.
