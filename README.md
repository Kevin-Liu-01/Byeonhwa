# Script-Port (working name)

Script-Port reads a Latin font's design details and draws CJK glyphs that carry them. It writes a contact sheet per font and an installable test font of the ported CJK. The details it carries are weight, stroke contrast and stress, diagonal widths, curved terminals, head and foot serifs, beaks, hooks, dots, corner radius, curve tension and face size.

## How it works

1. **Stroke source.** Noto Sans CJK SC's variable font (SIL OFL 1.1) draws most strokes as their own overlapping contour.
   - `port/skeleton.py` thins each contour, with its holes, to a one-pixel skeleton. It splits the skeleton into paths between ends and junctions, and marks each end free, joined (it touches another contour) or junction.
   - Where the source cut one stroke into two contours, the two are joined again. Their ends must meet with one on the other's centre line, and turn the way a stroke turns: right into down or down-left, down into right, or straight on. 永 comes out as five strokes, 学 as eight.
2. **Measure the Latin.** `port/measure.py` takes these numbers from the Latin outlines at wght 400:
   - from l and H: the stem;
   - from H: the bar;
   - from o: the curve contrast, the stress and the superellipse exponent;
   - from v: both diagonals;
   - from c, e, s, a and r: each curved terminal's direction, cut angle and thickness;
   - from l: the head and foot serifs (reach, depth, tip, slope);
   - from E: the arm's beak;
   - from j and t: the tails that falling and rising hooks answer to;
   - from i and the period: the two dots;
   - from H, E and l: the corner radius;
   - from x, H and o: cap height, x-height and side bearings.
3. **Map and draw.** `port/render.py` keeps how the CJK source pairs with its own Latin, and changes each detail by the ratio between the target Latin and the source's Latin. For example, a CJK vertical is drawn at the source's CJK vertical × target stem ÷ source stem. Each stroke end maps to a Latin end:

   | CJK stroke end | Latin end it borrows |
   | --- | --- |
   | free top of a vertical | l's head serif |
   | free bottom of a vertical | l's foot serif |
   | free right end of a horizontal | E's beak; it points down in the upper half and up in the lower half, as on E's top and bottom arms |
   | a curved end (撇 tails, kana ends) | the Latin terminal that points its way among c, e, s, a and r: its cut angle, or a round end where the Latin ends in a ball; thinned to that terminal's thickness |
   | 捺 end | cut level, with a foot serif |
   | falling hook (竖钩, 横折钩, 弯钩) | a wedge from the stem's outer corner to a tip cut and thickened like j's tail |
   | rising hook (斜钩, 卧钩, 竖弯钩) | the same from t's tail; a U-turn (斜钩) thins along its own curve |
   | dot inside a letter (点) | a teardrop whose heavy lower end takes the i dot's shape and size |
   | punctuation dot (、) | the same from the period |

   - Straight strokes take the stem, bar and diagonal widths by direction. Curved strokes take o's contrast about its stress.
   - Curves are re-integrated with their tangents pushed toward or away from the axes, until a circle would reach the target o's superellipse exponent. Hanzi and Hangul take all of that. Kana take 0.35 of it, so their brush curves stay curves.
   - The face is Noto's own, scaled by the mean of the target's cap-height and x-height ratios to Noto's Latin, and narrowed or widened by o's side bearings.
4. **Sheet.** `port/sheet.py` sets each sheet in this order:
   - the Latin line;
   - the test set (永, 20 hanzi, 10 kana and 10 Hangul) in round 2 and round 1;
   - Katagami CJK 1.8 for comparison, on Katagami inputs only;
   - 永 large in every version;
   - a mixed line and the measured numbers.
5. **Font.** `port/build_font.py` draws a character set and writes a TrueType font of CJK only, licensed OFL as its Noto source requires. `port/page.py` writes a test page that sets each input's Latin first and its ported CJK after it. `port/running.py` draws the same running text into PNG proofs.

## Run

```bash
~/repos/Katagami/.venv/bin/python -I -B port/sheet.py ~/repos/Katagami/fonts/serif/KatagamiSerif\[wght\].ttf --katagami
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/build_font.py medians
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/build_font.py vendor/arvo/Arvo-Regular.ttf Slab
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/page.py
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/running.py
```

`port/round1.py` renders round 1 (commit f6c4bcb) for the sheets. `port/zoom.py` and `port/debug_medians.py` draw a few glyphs large and the medians over the source.

The commands borrow Katagami's interpreter, which has fontTools, skia-python, pathops, uharfbuzz and numpy. The repository has no environment of its own yet. Git ignores the output folders: sheets go to `proofs/`, and fonts, the test page and cached medians go to `build/`.

`vendor/` holds the downloads, each in its own folder:

- `noto-cjk-sc-vf/`: `NotoSansCJKsc-VF.otf` from github.com/notofonts/noto-cjk, with its LICENSE (OFL 1.1, Reserved Font Name "Source").
- `arvo/`: `Arvo-Regular.ttf` from github.com/google/fonts, with its OFL.txt (Reserved Font Name "Arvo").
- `eb-garamond/`: `EBGaramond[wght].ttf` from github.com/google/fonts, with its OFL.txt.
- `hanzi-freq/`: Jun Da's Modern Chinese character frequency list (lingua.mtsu.edu). Only its ranking is used, to choose the 1,000 hanzi.

## Test fonts

`port/build_font.py` writes one font per input into `build/fonts/` (not committed). Each covers 3,574 characters:

- all 183 kana;
- the 2,350 Hangul syllables of KS X 1001;
- the 1,000 most frequent hanzi in Jun Da's Modern Chinese list;
- common CJK punctuation;
- every character of the test page.

The set was sized by build time. Medians for the whole set take 224 s once, on 6 processes. Each font then takes 35 to 76 s to draw and 3 s to write. All four built with no failed glyph:

| Input | Font (working name) | Size |
| --- | --- | --- |
| Katagami Sans | ScriptPort Test KSans | 0.96 MB |
| Katagami Serif | ScriptPort Test KSerif | 1.36 MB |
| Arvo | ScriptPort Test Slab | 1.02 MB |
| EB Garamond | ScriptPort Test Oldstyle | 1.90 MB |

- The fonts are OFL, carrying Noto's copyright and Reserved Font Name ("Source") in the name table and in `OFL.txt` beside them.
- The names avoid every Reserved Font Name ("Source", "Arvo").
- Outlines are lines at 0.6-unit tolerance, with no hinting, no kerning and no vertical metrics.

## Why this stroke source

The candidates were measured against an output that must be OFL:

| Source | Strokes | License | Verdict |
| --- | --- | --- | --- |
| Noto Sans CJK VF (= Source Han Sans VF) | overlapping contours, mostly one per stroke: 人 2, 大 3, 天 4, 永 7 | OFL 1.1 | used |
| Katagami CJK 1.8 (IBM Plex / Frex Sans) | merged per component: 人 1, 大 2, 永 4 | OFL 1.1 | needs skeletonizing through junctions |
| Make Me a Hanzi, Hanzi Writer | stroke medians | Arphic Public License (copyleft) | cannot become OFL |
| KanjiVG | stroke paths, Japanese only | CC BY-SA 3.0 | share-alike, cannot become OFL |

Few-shot ML generators (FontDiffuser and the cross-lingual font papers) were checked on paper only, not run. They output small raster images that would need tracing. Their training sets are font collections with no stated OFL-compatible license. They also cannot promise the exact stem and serif numbers this method carries.

## Known failures

- **Face size for small x-heights.** The face rule averages the cap-height and x-height ratios to Noto's Latin. Arvo no longer crowds (0.99 × 0.97). EB Garamond's x-height of 405 against Noto's 543 shrinks its face to 0.85 × 0.82, so its CJK reads small and loose.
- **Hangul spacing.** Hangul sits small in its full-width box in every font, so Korean running text reads loose.
- **Dots and hooks are found by rule, not read from the source.** Noto's dots are not teardrops at light weight, so shape cannot pick them out.
  - A dot is a short straight free stroke falling to the right, or any very short slanted one. 心's left dot and 文's near-vertical dot are drawn as strokes.
  - A hook turns 78° or more, off a straight stem, abruptly. The test set gives hooks 1.04 to 1.13 on the arm measure and kana sweeps 1.31 to 1.71; the cutoff is 1.2.
  - The classes are named from stem and arm direction. Only falling against rising changes the drawing (j's tail against t's). 永's 横折钩 is labelled 竖钩.
- **Ball terminals.** A Latin ball (Garamond) becomes a round end, not a ball. Its thickness comes from a ray through the letter, which is rough.
- **Corner rounding** applies to every vertex, hook tips and serif points included. On Garamond (radius 17 units) that softens points the Latin keeps sharp.
- **Kana squareness** takes 0.35 of the Latin's curve warp. 0.35 is chosen by eye, not measured.
- **Regional forms.** Japanese kanji are drawn from Noto's SC forms, so a few differ from Japanese forms.
- **Seams the joins miss.** Two contours are joined only when their ends meet end to end. A stroke the source splits at a T stays split.
- **Untested hook class.** The 宀 roof sides are not treated as hooks.

Contact sheet colours follow Katagami `tools/proof.py`. No Katagami code is copied.
