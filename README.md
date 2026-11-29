# Script-Port (working name)

Script-Port reads a Latin font's design details and draws CJK glyphs that carry them: weight, stroke contrast, diagonal widths, terminal cuts, head and foot serifs, beaks, corner radius, curve tension, dot shape and face proportions. This first version exists so the font's owner can judge, from one contact sheet per font, whether the ported CJK reads as the same family.

## How it works

1. **Stroke source.** Noto Sans CJK SC's variable font (SIL OFL 1.1) draws most strokes as their own overlapping contour. `port/skeleton.py` thins each contour, with its holes, to a one-pixel skeleton. It splits the skeleton into paths between ends and junctions, and marks each end free, joined (it touches another contour) or junction.
2. **Measure the Latin.** `port/measure.py` takes these numbers from the Latin outlines at wght 400:
   - from l and H: the stem;
   - from H: the bar;
   - from o: the curve contrast, the stress and the superellipse exponent;
   - from v: both diagonals;
   - from c: the terminal cut;
   - from l: the head and foot serifs (reach, depth, tip, slope);
   - from E: the arm's beak;
   - from H, E and l: the corner radius;
   - from the period: the dot shape;
   - from j: the tail's thickness and cut, for hooks;
   - from x, H, n and o: the proportions.
3. **Map and draw.** `port/render.py` keeps how the CJK source pairs with its own Latin. It changes each detail by the ratio between the target Latin and the source's Latin. For example, a CJK vertical is drawn at the source's CJK vertical × target stem ÷ source stem. Each end maps to a Latin end:

   | CJK stroke end | Latin end it borrows |
   | --- | --- |
   | free top of a vertical | l's head serif |
   | free bottom of a vertical | l's foot serif |
   | free right end of a horizontal | E's beak; it points down in the upper half and up in the lower half, as on E's top and bottom arms |
   | 撇 tail | cut at c's terminal angle |
   | 捺 end | cut level, with a foot serif |
   | dot (点) | a teardrop whose heavy lower end takes the period's shape and size |
   | hook (钩) | a wedge from the stem's outer corner to a tip cut and thickened like j's tail; a U-turn hook (斜钩) thins along its own curve instead |

   Curved strokes take o's contrast and stress. Straight strokes take the stem, bar and diagonal widths by direction. Curves are re-integrated with their tangents pushed toward or away from the axes until a circle would reach the target o's superellipse exponent. Serifs go on straight strokes only.
4. **Sheet.** `port/sheet.py` sets each sheet in this order:
   - the Latin line;
   - the test set: 永, 20 hanzi, 10 kana and 10 Hangul;
   - Katagami CJK 1.8 for comparison, on Katagami inputs only;
   - a mixed line, the measured parameters, and the source glyphs.

## Run

```bash
~/repos/Katagami/.venv/bin/python -I -B port/sheet.py ~/repos/Katagami/fonts/serif/KatagamiSerif\[wght\].ttf --katagami
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/measure.py vendor/arvo/Arvo-Regular.ttf
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/zoom.py vendor/arvo/Arvo-Regular.ttf 永国の proofs/zoom.png
```

```bash
~/repos/Katagami/.venv/bin/python -I -B port/debug_medians.py proofs/medians.png
```

The commands borrow Katagami's interpreter, which has fontTools, skia-python, uharfbuzz and numpy. The repository has no environment of its own yet. Sheets go to `proofs/` and cached medians to `build/`. Git ignores both, along with `vendor/`.

`vendor/` holds the downloads, each in its own folder:

- `noto-cjk-sc-vf/` holds `NotoSansCJKsc-VF.otf` from github.com/notofonts/noto-cjk, with its LICENSE (OFL 1.1, Reserved Font Name "Source").
- `arvo/` holds `Arvo-Regular.ttf` from github.com/google/fonts, with its OFL.txt (Reserved Font Name "Arvo").

## Why this stroke source

The candidates were measured against an output that must be OFL:

| Source | Strokes | License | Verdict |
| --- | --- | --- | --- |
| Noto Sans CJK VF (= Source Han Sans VF) | overlapping contours, mostly one per stroke: 人 2, 大 3, 天 4, 永 7 | OFL 1.1 | used |
| Katagami CJK 1.8 (IBM Plex / Frex Sans) | merged per component: 人 1, 大 2, 永 4 | OFL 1.1 | needs skeletonizing through junctions |
| Make Me a Hanzi, Hanzi Writer | stroke medians | Arphic Public License (copyleft) | cannot become OFL |
| KanjiVG | stroke paths, Japanese only | CC BY-SA 3.0 | share-alike, cannot become OFL |

Few-shot ML generators (FontDiffuser and the cross-lingual font papers) were checked on paper only, not run. They output small raster images that would need tracing. Their training sets are font collections with no stated OFL-compatible license. They also cannot promise the exact stem and serif numbers this method carries.

## Known failures (first sheet)

- Strokes the source splits into two contours (横折钩 in 永) keep a seam at the join.
- Dots and hooks are found by rule, not read from the source:
  - A dot is a short straight free stroke falling to the right, or a very short slanted one. 心's left dot and 文's near-vertical dot are not caught.
  - A hook turns 78° or more off a straight stem, abruptly. The test set gives hooks at 1.04 to 1.13 on that measure and kana sweeps at 1.31 to 1.71; the cutoff is 1.2. The roof sides of 宀 are not treated as hooks.
- Curved terminals carry only c's cut angle. Katagami Serif's beaked curve terminals and ball terminals are not carried.
- The squareness warp bends every curved segment, 撇 included. Katagami Sans's kana come out boxy.
- Face proportions (cap height, o width) are a first guess. Arvo's wider face crowds its neighbours.
- All three inputs have vertical stress, so the stress term is untested.
- The corner radius is tested only on Katagami Round.

Contact sheet colours follow Katagami `tools/proof.py`. No Katagami code is copied.
