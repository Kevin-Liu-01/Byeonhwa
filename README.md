# Byeonhwa

Byeonhwa reads a Latin typeface and draws Chinese, Japanese and Korean characters with its stems, serifs, terminals and curves. It writes an installable test font of about 4,000 CJK glyphs for each Latin input, and a contact sheet of the measurements. The name is 변화 (byeonhwa), the Korean reading of 變化, which Chinese reads biànhuà: change, the change from one writing system's strokes into another's.

The site is at [byeonhwa.kevinliu.studio](https://byeonhwa.kevinliu.studio).

![A mixed line in Katagami Sans, Katagami Serif, Arvo and EB Garamond, each followed by the CJK the tool drew from it](docs/inputs.png)

## How it works

![永 at each step for Katagami Serif: Noto's outlines, the medians, the Latin letter each stroke borrows from, and the redrawn glyph](docs/pipeline.png)

1. **Stroke source.** Noto Sans CJK SC's variable font (SIL OFL 1.1) draws most strokes as their own overlapping contour.
   - `port/skeleton.py` thins each contour, with its holes, to a one-pixel skeleton. It splits the skeleton into paths between ends and junctions, and marks each end free, joined (it touches another contour) or junction.
   - Where the source cut one stroke into two contours, the two are joined again. Their ends must meet with one on the other's centre line, and turn the way a stroke turns: right into down or down-left, down into right, or straight on. 永 comes out as five strokes, 学 as eight.
   - Each stroke also records how wide Noto's heavy master (wght 600) draws it at mid-length. Light masters draw dots and short 撇 alike as lines. At wght 600, Noto's dots stay 0.7 to 1.1 stems wide and its short 撇 thin to about 0.45.
2. **Measure the Latin.** `port/measure.py` takes these numbers from the Latin outlines at wght 400:
   - from l and H: the stem;
   - from H: the bar;
   - from o: the curve contrast, the stress and the superellipse exponent;
   - from v: both diagonals;
   - from c, e, s, a and r: each curved terminal's direction, cut angle and thickness, and the diameter of a ball where one ends in a ball;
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
   | free right end of a horizontal | E's beak. It points down in the upper half and up in the lower half, as on E's top and bottom arms. |
   | the end a curved stroke finishes at (撇 tails, kana ends) | the Latin terminal among c, e, s, a and r that points the way the stroke's last segment heads. The end takes its cut angle, its ball or a round end, at that terminal's thickness. |
   | 捺 end | cut level, with a foot serif |
   | falling hook (竖钩, 横折钩, 弯钩) | a wedge from the stem's outer corner, rounded on a quarter circle as Noto's is, to a tip cut and thickened like j's tail. Its throat leaves the stem no more than 0.9 of a stroke above the corner, however long the arm (月). Where the source turns on a curve rather than at a corner (か's bowl), the corner sits no farther than half a Noto stem from the median, so it stays inside the source's bend. On a falling stem that leans the way its arm runs (力, 马), the corner sits no lower than the median goes, so the heel lies level with the arm's underside. |
   | rising hook (斜钩, 卧钩, 竖弯钩) | the same from t's tail. A U-turn (斜钩) thins along its own curve. |
   | dot inside a letter (点) | a straight teardrop, along the line that best fits its median so the median's end flicks do not tip it (心's left dot), whose heavy lower end takes the i dot's shape and size. It tapers as much as the Latin's stroke contrast, so Katagami Sans's dots are nearly even and Garamond's taper. A dot is at most 2.4 dot widths long, centred on its stroke. One that another stroke crosses or meets in its middle (厶's 点) keeps its whole length. A heavy end that lands on a stroke at least half the dot's width (善's 丷 on its bar) keeps its place and runs into that stroke, cut, and where a corner of the cut would come out of the stroke's far side the dot is cut along the stroke's centre line. A light end joined to a stroke (欧's ⺈) runs into it the same way. |
   | punctuation dot (、) | the same from the period |
   | 冖 and 宀's roof, for a serif input | a dot on the left, and a bar whose right end turns down into a 横钩 like j's tail |

   - Straight strokes take the stem, bar and diagonal widths by direction. Curved strokes take o's contrast about its stress.
   - Where strokes meet, they meet cleanly.
     - A median bends over its last stretch, into a junction or toward one corner of the source's slanted cut. Each joined end, and each free end a stroke starts at, is put back on the line the stroke runs along before it. A finish keeps its tail, such as a 捺's flat foot.
     - Thinning runs a median into the outer corner of a turn and back (子's 横撇, 女's 撇点). Where a median reverses, by over 150 degrees beside a segment under a quarter stem, that spur goes, so the corner turns as the stroke does. A short segment at an end is a hook or a flick, and stays.
     - Every turn inside one stroke (横折, 横撇, a 捺's foot) gets a miter, so the outer edges meet in a point. A square corner meets cleanly only at 90 degrees, and at any other angle it leaves a notch on the outer side or a step past the other edge. An acute corner (幺's foot) has its point cut square three quarters of a stroke from the corner, and a V sharper than 40 degrees inside (会's 厶) half a stroke from it, as Noto blunts them. The skeleton's short cut across such a V stays, since the two lines meet far past it.
     - A stroke that leaves another alongside it, within 40 degrees, starts narrow enough to stay inside it and widens over a stroke and a half.
     - A joined end that stops short of the stroke it meets, by up to three quarters of a stem, is run on along its line until it overlaps it.
     - Two joined ends that meet (子's 撇 and vertical) make a corner and get the same miter.
     - Thinning rounds a written turn over several short segments (女's 撇点, 辶's bend). The turn is put back at the point where the lines into and out of it cross. A turn of 90 degrees or more on a radius of 0.4 Noto stems or more is the source's own curve (乙's foot, 戈's hook) and stays round, since a miter there reaches past the source's bend.
     - Two joined ends that meet at an acute corner (比's and 讠's 竖提) are one stroke again, turning where their lines cross. Two legs that both run up into their joint start there (ㅅ's head). The left leg keeps the upright head, and the right leg starts on its side where the two part.
     - A short stroke's free end within half a stem of another stroke's joined end meets that stroke there (欧's ⺈). So does a dot's at any length: a dot that ends where another stroke starts is the leg of a turning stroke (写's 与, 廴's 折 in 健), drawn whole into the turn.
     - A free end inside its own stroke, within 0.4 Noto stems of its median and two stems or more back from the end, lands there and takes no cap, so す's loop closes on its upright. An end inside another stroke stays free: joined there, it thickened the joint (音's 撇 under its bar) or closed a counter the source leaves open (额's 夂).
     - A ring (ㅇ, ゜) closes without a seam, and strokes are united one boolean operation at a time, so overlaps never cancel out.
     - A segment whose median strays less than 4.5 units from its chord is drawn straight.
     - Each stroke is drawn on its own and the glyph is their union, so where two pieces meet their edges can miss by a few units. These include a joined end in the stroke it meets, a bar's end at a 撇's start, two segments of different widths, and a ribbon folding inside a tight curve. The outline then jogs: a step, a nick or a spike, which reads as a cut at the finale's size. A run of straight outline under 22 units, between edges at least 6 units long that head within 75 degrees of each other, that turns 60 degrees more than that on the way and strays 1.5 units or more aside, is closed:
       - between edges on one line, into that line;
       - between edges that meet near it, into their corner;
       - between parallel edges, into a ramp two and a half times its depth along each.
     - The closing runs on the bodies' union before their corners are rounded, and again on the finished glyph, after hook wedges, knots and kept counters. There the input's serifs and beaks keep their own brackets and notches. A curve shorter than a jog (a knot disk's sliver, a small rounded corner) reads as straight; a longer one (a ball, a dot, a loop) is left as it is.
     - Where two strokes of one contour cross (は's loop over its stem), the short stroke thinning leaves between the two junctions goes.
   - Where a feature of the source is smaller than the new stroke, it would collapse into a ball, a spur or a clot. The port keeps such features the source's size:
     - A dense glyph (囉, 鬱) thins its strokes, as Noto does. The length of its medians times Noto's stem is the ink it would lay down; past 0.4 of the em, every width, dot and serif is scaled so the ink stays at 0.4, but to no less than 0.65 of the style's, and no stroke below 31 units, the thinnest the phone's finale still shows (a serif input's hairlines stay as they are).
     - A serif side that runs within a fifth of a stem of another stroke, or past the middle of the gap beside it (ㅔ's stems, 口's feet under its bottom bar), goes, and so does a beak that does the same (隹's bars). A stroke that curls back beside its own foot (ด) counts as another.
     - A dot ends where the source's does: both its round ends sit inside its median.
     - A free end that heads for another stroke and stops short of it in the source stops short of it in the port (内's 捺 inside 冂, 夕's 点 under its 撇, 冖's hook over 巾). Its ink within 0.3 Noto stems of that stroke goes, so the end is cut along that stroke's edge. A stroke that only runs beside another keeps its side, and an end that passes beyond the other stroke's end keeps its shape (ビ's ゛ over its ヒ).
     - The skeleton bends a stroke's upper end, where the brush lands, toward a corner of the source's slanted cut (に's tick). Under 33 degrees that end runs on along its line instead. From 33 degrees the turn is the stroke's own curl (こ's lower stroke) and stays.
     - A stroke start that turns 20 degrees or more within its first stretch takes no entry serif or beak, in any script, so こ, ん, ち and は keep their curls clean.
     - A cut end turns to meet its stroke at 40 degrees at least, so Katagami Sans's level cut does not chop ر's tail a stroke long.
   - A Latin terminal finishes a stroke, so only the end a stroke is written toward takes one. That is the lower end, or the right end when both sit level, or the upper end of a short straight stroke rising to the right (提).
   - Curves are re-integrated with their tangents pushed toward or away from the axes, until a circle would reach the target o's superellipse exponent. Hanzi and Hangul take all of that. Kana take 0.35 of it, so their brush curves stay curves.
   - The face is Noto's own. It is scaled by three parts the target's cap-height ratio to Noto's Latin and one part its x-height ratio, and narrowed or widened by o's side bearings. Noto sets Hangul on a 920-unit advance, and the port keeps that advance through the face's width.
4. **Sheet.** `port/sheet.py` sets each sheet in this order:
   - the Latin line;
   - the test set (永, 20 hanzi, 10 kana and 10 Hangul) in this version and in round 1;
   - Katagami CJK 1.8 for comparison, on Katagami inputs only;
   - 永 large in every version;
   - a mixed line and the measured numbers.
5. **Font.** `port/build_font.py` draws a character set and writes a TrueType font of CJK only, licensed OFL as its Noto source requires. `port/page.py` writes a test page that sets each input's Latin first and its ported CJK after it. `port/running.py` draws the same running text into PNG proofs.

## Japanese forms

![The same Japanese line set with lang zh and with lang ja: 画, 海, 直, 角 and 写 change to their Japanese forms](docs/jp-forms.png)

Noto draws 422 of the set's characters differently in its Japanese font. The JP glyphs of 画, 海, 直, 角 and 写 differ, and so do the centred ！ and ？. Each test font carries these as a second glyph, traced from Noto Sans CJK JP, and a `locl` lookup for the Japanese language selects them. Text marked `lang="ja"` takes the Japanese forms, and other text keeps the SC forms.

## Run

Byeonhwa needs Python 3.12 or later and the packages in `requirements.txt`.

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

It reads its sources from `vendor/`, which git ignores. Put each download in its own folder there:

- `noto-cjk-sc-vf/`: `NotoSansCJKsc-VF.otf` from [notofonts/noto-cjk](https://github.com/notofonts/noto-cjk) (`Sans/Variable/OTF`), with its LICENSE (OFL 1.1, Reserved Font Name "Source").
- `noto-cjk-jp-vf/`: `NotoSansCJKjp-VF.otf` from the same folder, under the same license.
- `noto-cjk-tc-vf/`: `NotoSansCJKtc-VF.otf` from the same folder, under the same license.
- `noto-hebrew/`, `noto-arabic/`, `noto-thai/`, `noto-devanagari/`: Noto Sans Hebrew, Arabic, Thai and Devanagari from google/fonts (`ofl/notosans…`), each with its OFL.txt, for the site's other scripts.
- `noto-sans/`: `NotoSans[wdth,wght].ttf` from google/fonts (`ofl/notosans`), with its OFL.txt, for the Greek and Cyrillic an input lacks.
- `arvo/`: `Arvo-Regular.ttf` from [google/fonts](https://github.com/google/fonts) (`ofl/arvo`), with its OFL.txt (Reserved Font Name "Arvo").
- `eb-garamond/`: `EBGaramond[wght].ttf` from google/fonts (`ofl/ebgaramond`), with its OFL.txt.
- `hanzi-freq/`: `junda-modern.html`, Jun Da's Modern Chinese character frequency list (lingua.mtsu.edu). Only its ranking is used, to choose the 1,000 hanzi.

Katagami Sans and Serif come from a checkout of [Katagami](https://github.com/Kevin-Liu-01/Katagami). Set `KATAGAMI_FONTS` to its `fonts` folder. Without it, `~/repos/Katagami/fonts` is used. The site is drawn from Katagami 2.0. From Katagami 1.9 the default l of Sans, Serif and Round has a tail, which Byeonhwa reads as a stem with no foot serif, so `port/inputs.py` reads each Katagami input through a copy in `build/katagami/` whose l is the plain l that cv05 selects.

Trace the medians once, then build a font for each input:

```bash
.venv/bin/python -I -B port/build_font.py medians
```

```bash
.venv/bin/python -I -B port/build_font.py vendor/arvo/Arvo-Regular.ttf Slab
```

Draw a contact sheet, the test page, the running-text proofs and the README's pictures:

```bash
.venv/bin/python -I -B port/sheet.py "$KATAGAMI_FONTS/serif/KatagamiSerif[wght].ttf" --katagami
```

```bash
.venv/bin/python -I -B port/page.py
```

```bash
.venv/bin/python -I -B port/running.py
```

```bash
.venv/bin/python -I -B port/readme_images.py
```

- `port/round1.py` renders round 1 (commit f6c4bcb) for the sheets.
- `port/face_compare.py` sets each input's mixed line under the old and new face rules.
- `port/zoom.py` and `port/debug_medians.py` draw a few glyphs large and the medians over the source.

Git ignores the output folders. Sheets go to `proofs/`, and fonts, the test page and cached medians go to `build/`. The README's pictures in `docs/` are committed.

## Test fonts

`port/build_font.py` writes one font per input into `build/fonts/` (not committed). Each covers 3,574 characters in 3,996 glyphs:

- all 183 kana;
- the 2,350 Hangul syllables of KS X 1001;
- the 1,000 most frequent hanzi in Jun Da's Modern Chinese list;
- common CJK punctuation;
- every character of the test page;
- the 422 Japanese forms.

The set was sized by build time. Medians for the whole set take about 4 minutes once, on 6 processes. Each font then takes about a minute to draw and a few seconds to write.

| Input | Test font |
| --- | --- |
| Katagami Sans | Byeonhwa Test KSans |
| Katagami Serif | Byeonhwa Test KSerif |
| Arvo | Byeonhwa Test Slab |
| EB Garamond | Byeonhwa Test Oldstyle |

- The fonts are OFL, carrying Noto's copyright and Reserved Font Name ("Source") in the name table and in `OFL.txt` beside them.
- The names avoid every Reserved Font Name ("Source", "Arvo").
- Outlines are lines at 0.6-unit tolerance, with no hinting, no kerning and no vertical metrics.

## Site

`site/` is the Next.js site at byeonhwa.kevinliu.studio, one page set as movable type is printed: a case of metal sorts, and under it the proof, warm paper with ink and the proofreader's vermilion. It opens on the case, then hello in every script, then a scroll story, and ends on the converter. Convert, at the top right, opens the converter as its own screen at `/#port`, and Story or Back returns to the place in the story it was left. In the converter, pick one of eight sample fonts or drop a .ttf, .otf, .woff or .woff2 file anywhere on the page, and each step of the port shows as it happens.

The first screen is a case of metal type drawn with WebGL2 (`site/lib/case.ts`, `site/components/Case.tsx`). It holds the page's own Chinese, Japanese and Korean paragraphs set as a mirrored vertical forme in Byeonhwa's port of the chosen input, with each paragraph's first claim raised. A lamp follows the pointer, and picking an input under the poster recasts the faces in a wave. On the converter's screen the case is a band, and a run casts each of its sorts anew the moment a worker draws that glyph. The paper under the page carries the same paragraphs printed pale (`site/components/Ground.tsx`), and a finished port prints them again in the font it wrote. With reduced motion asked for, the case and the paper change at once.

![Byeonhwa's home page card: Katagami Serif's letters on the copybook lines with a mark where each number was taken, 永 taken apart in a manuscript square, and a row of glyphs Byeonhwa drew from it](site/public/og.png)

- The font's letters stand on the four lines, with a vermilion mark where each number was taken (`site/lib/byeonhwa/probes.ts`).
- 永 is taken apart on its large type body with its 米字 guide: its medians, then the Latin letter each stroke end borrows in a ring beyond it, then its strokes (`site/lib/byeonhwa/anatomy.ts`, a port of the story's `borrowed()`).
- A forme of 3,996 type bodies, one for each glyph of the new font, fills as the workers draw. Each glyph lands vermilion and settles to ink. Pointing at a drawn body takes that glyph apart on the large one.
- The run ends on the font to download and a box to type in, where the dropped font sets the Latin and the new font sets the rest.

The first sample plays a preview of 41 glyphs when the converter scrolls into view, and Draw All draws the rest. A pool of Web Workers stays booted between runs, so a second font starts at once (`site/lib/porter.ts`). `site/lib/byeonhwa/PORTING.md` describes the porter.

The first screen is "hello" in eleven scripts, all in one input, each line of words set to the width of the page and the lines scaled together to fit the screen (`site/components/Hero.tsx`). The words the input already has stand drawn. Every glyph it lacks starts as tofu, the empty box a font shows for a character it does not have, and Byeonhwa writes it in: a green pen traces its outline, the ink fills it, and a Chinese, Japanese or Korean glyph keeps the box as the square it was written in. The four inputs sit under the poster; picking one sets the whole page in it and writes the poster again. The CSS runs the writing from the first paint, and with reduced motion the poster shows its end.

The story follows. As the page scrolls, a Latin line comes apart into the strokes Byeonhwa measures, and those strokes become 永. Then 永 multiplies into a cloud of Byeonhwa's own glyphs that keeps growing, one wave of scripts after another: hanzi, kana, Hangul, then Traditional Chinese and every other script that ports. The cloud dissolves as the converter rises over it.

Each wave buds in the site's green, with the scripts' names green in its caption, and settles to ink as the next wave comes. The Latin line sits on a band at its own x-height, and the band closes into 永's em box cut in four as 永 forms.

- `port/story.py` writes the story's data into `site/public/story/`, one file per input.
  - Chinese, Japanese and Korean glyphs, and each input's style, come from the engine the converter runs: `port/ts_engine.py` starts `site/scripts/engine.ts` in Node and sends it each glyph's strokes, so `site/` needs `pnpm install` first. `port/story.py`, `port/legible.py` and `port/site_data.py` draw through it. Other scripts are drawn by `port/render.py` against their source outlines.
  - Every glyph on a stage is cut into its strokes, and the pieces of a glyph fill exactly its drawn outline (`port/pieces.py`). A Latin letter is cut along the strokes Byeonhwa measures: each stem, bar or bowl is one piece through the junctions it crosses, and its serifs belong to it. 永 is cut along the strokes Byeonhwa drew it from. Each piece is held as its median, 24 points, and 176 points on its outline in a fixed order, each tied to a place on the median.
  - Links say which stroke of one stage becomes which stroke of the next.
  - Each stroke of 永 comes from the Latin letter the pipeline says it borrows from, and runs the same way. Other links pair strokes by position, direction and length.
  - A move carries each median's shape and place from one stroke to the next, and each outline point keeps to its median's frame, so every frame draws each stroke as one continuous line (`site/components/morph.ts`). A move starts on the outline it leaves and ends on the outline it lands on. While a stage holds, the glyph's own drawn outline shows.
  - While the measured strokes hold apart, each stroke a label names is drawn in green, over its neighbours, and a green hairline joins the label to it. Labels sit on a line above or below their row of letters. No leader crosses another stroke, and the placement in `port/story.py` scores leaders that run alongside other strokes or through a row of letters against ones that stand clear. Where every spot on the line scores worse than one in open space just above or below the stroke, the label sits there, between rows if it must.
  - `port/check_morph.mjs` runs the page's own motion over every move, and the build fails on a stroke that thins to a neck on its way, a stroke thinner than the Latin's thinnest stroke, or a landing that is not the glyph itself.
  - The cloud's glyphs are outlines only, on whole units, thinned to a unit. Every one passes the same gate as the finale, and one that fails is left out and counted: the other scripts come only where their finale row holds, Greek and Cyrillic only for an input without them. `site/components/cloud.ts` lays them out and buds each from its nearest elder; small glyphs are drawn from sprite atlases.
- A finale row shows Byeonhwa's port in an input only where every glyph of it passes the legibility gate, `port/legible.py`; otherwise it shows its Noto source, marked as source. The gate compares each port with its source at the size the finale sets them on a 390-wide phone (55.4 CSS px to the em, measured from the page), on a raster in device pixels at 3×:
  - every counter of the source stays open, with at least 2 CSS px² and a fifth of the source's area, and the port closes none the source leaves open;
  - no ink falls outside the source grown by half the port's stroke;
  - no stretch of a source median goes undrawn (a stroke may end up to 1.5 strokes short at a free end, as a dot does);
  - across every gap between source strokes, the port leaves a run of background 1.2 CSS px wide;
  - no ink is thicker than a stroke or a dot of the input where the source is no thicker than a stroke (a ball), and none much thinner than a stroke stands outside the source where the source is not thin (a spur);
  - no serif or beak sits on a stroke start that curls (こ's lower stroke): ink the port has and the same port drawn with serifs of no reach and no beak lacks, within 1.25 strokes of a curled start and nearest that start's own median;
  - no knot (न, म, स) has a dent: read on the 1440 page's finale crop at 4×, a closing of 0.4 strokes' radius fills nothing deeper than 0.05 strokes into the port's knot where Noto's knot has no corner within a stroke, so a cleft, a notch or the scallop between two disks fails, and the square corners where Noto's knot meets its strokes do not;
  - no jog where strokes meet: read on the outline itself, not a raster, any run of straight outline that jogs as the closing above defines fails (`render.outline_jogs`). A ball or a dot on its stroke is a round shape's own and is not read.

  Ink outside, balls, spurs and jogs are read without the input's serifs and beaks. `python port/legible.py --ocr` runs the gate over the finale rows of every input in about a minute, draws them into `proofs/legible/`, and reads each word with macOS Vision (`port/ocr.swift`), from the source and from each port, at the same size. Vision reads Chinese, Japanese, Korean, Arabic, Thai and Cyrillic; it does not read Hebrew, Devanagari or Greek.
  - Hebrew, Arabic, Thai and Devanagari pass. Byeonhwa draws them from their Noto sources' medians in the input's measures, at the source's own scale and advances, and keeps every counter of the source outline.
  - Arabic letters join at the source's edges. Devanagari keeps its headline as one bar, run out to the ends of the source's ink at its height, and a gap in that ink stays open (ध's bar stops short of its loop). A knot (न, म, स) is Noto's own outline there, taken from the light master the medians are traced from and moved out by half the difference between the port's stem and that master's, so it keeps Noto's curve at the port's weight. A stroke's free end inside a knot stops at its centre. Within 0.12 of a stem of a knot the port keeps to Noto's outline at the same weight, and the knot meets its strokes in Noto's square corners, filled only to 0.12 of a stem: a wider fillet melted न's and म's knots into their strokes. A half form's arm runs into the next letter (स्त), and a mark above the headline (े) comes down onto it flush, with no serif or terminal between.
  - Greek and Cyrillic come with the Latin input. An input without them takes the letters they share with Latin from its own Latin, and Byeonhwa draws the rest from Noto Sans's strokes in its measures. Arvo is that input.
  - A drawn letter is used only where it keeps the source's counters, crosses as many strokes as the source at a quarter, half and three quarters of its height, keeps its ink within 0.7 stems of the source's outline, and passes the gate. Strokes and extent are read without the input's serifs and beaks. A letter that fails is reported, and its row shows Noto Sans.
- `port/site_data.py` writes the rest of the page's data and cuts the web fonts.
- The cloud's later waves send heralds: from the Kana wave on, a wave's first glyphs bud from 永 into the middle at the Hanzi wave's size, hold in the green while its caption shows, then settle to their places, while the earlier waves step back to grey (`site/components/cloud.ts`). `port/check_waves.mjs`, run by `port/story.py` after `check_morph.mjs`, measures each wave's lit ink on the screen at its caption's hold, at 1440 and 390, and fails a wave whose lit ink is under the Hanzi wave's.
- `site/scripts/identity.ts` draws Byeonhwa's identity with Byeonhwa. The mark is 변 and 화 drawn from the converter's Katagami Serif sample, each in a square of manuscript paper, and every icon is 변 in one square.
- `site/scripts/samples.ts` lists the sample fonts in `site/data/samples.json`, with each name drawn from its own outlines, so the page loads no sample until it is picked. The files in `site/public/samples/` are cut to Basic Latin, except Arvo and Playfair Display: their Reserved Font Names ask for the files unmodified. `port/site_data.py` cuts the three Katagami samples from the same copies the inputs read, so they carry cv05's l. Oswald is a .woff and Arvo a .ttf, so every format the converter reads has a sample.
- `site/scripts/cards.ts` draws the share cards from what the converter draws: a sample's letters on the copybook lines, 永 taken apart, and a row of squares. `og.png` is Katagami Serif, 1200 by 630.
- `port/llms.py` writes `llms.txt`, and `llms-full.txt` with every word the site shows and the steps for porting a font.
- Next.js writes `robots.txt`, `sitemap.xml` and `manifest.webmanifest` from `site/app/`. Each page has its own canonical link, card and JSON-LD.

```bash
.venv/bin/python -I -B port/story.py
```

```bash
cd site && pnpm exec tsx scripts/identity.ts && pnpm exec tsx scripts/samples.ts && pnpm exec tsx scripts/cards.ts
```

```bash
.venv/bin/python -I -B port/llms.py
```

```bash
cd site && pnpm install && pnpm dev
```

The site serves at http://localhost:3079. With reduced motion asked for, the story shows one still per stage, and the converter shows each step without its motion.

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

- **Light Garamond.** The face now grows to 0.88 × 0.85 for EB Garamond. Its CJK still reads light, because its horizontals are 35 units, taken from its 38-unit bar.
- **Dots, hooks and starts are found by rule.**
  - A dot is short and straight. It falls to the right, or is too short to be anything else, or is a steep stroke falling left that Noto's heavy master keeps a stem wide (心's left dot, 忄).
  - The rising tick of 氵 passes that last test and is drawn as a teardrop, heavy at its start.
  - A hook turns 78° or more, off a straight stem, abruptly. The classes are named from stem and arm direction, and only falling against rising changes the drawing (j's tail against t's).
  - Which end a stroke finishes at is read from its shape, not from stroke order.
- **The serif roof** is split into a dot and a 横钩 only when the roof is one contour with two short legs.
- **Corner rounding** softens the stroke bodies only, and serifs, beaks and hook tips stay sharp. Where the rounding misreads a contour, the glyph keeps square corners. It misreads one when it takes away a piece longer than three radii (Garamond's 글) or adds ink the plain outline lacks (Garamond's 欢, where it filled 人 between its legs).
- **Kana squareness** takes 0.35 of the Latin's curve warp. 0.35 is chosen by eye, not measured.
- **Japanese forms** cover the 422 characters of the set whose Japanese form differs. Kanji outside the 1,000 hanzi are not in the fonts.
- **Garamond's Devanagari knots** keep small horns where a fillet meets its stroke. EB Garamond's measured corner radius (17 units) rounds them into curves longer than a jog, which the closing leaves as they are.
- **Vision's read of a dense glyph is fickle.** Vision reads Noto's 囉 as 囉 at every size, but a port of it as 囉, 囃, 囖 or 𡃈 by turns as its size moves a few pixels. The gate reads each word at five sizes around the phone's, and the most common read stands. Katagami Sans's 哈囉 reads as 哈𡃈 at three of them, so its traditional Chinese finale row shows Noto's.
- **Six cloud glyphs fail the gate and are left out.**
  - ณ in Katagami Sans, whose ink grows a ball of 14 px² where its source is no thicker than a stroke.
  - 學 in Katagami Serif, for a jog of 16 units where its strokes meet.
  - Ω and ф in Arvo, which are drawn from Noto Sans's strokes. Noto Sans's skeleton leaves Ω's feet apart from its bowl, and it runs ф's median through the counters instead of round the ring. The port leaves source strokes undrawn, and ф's ring fills into a ball.
  - 學 and the initial س in EB Garamond. 學 has a jog of 17 units where its strokes meet, and the initial س leaves 6.5 strokes of its median undrawn.
- **Seams the joins miss.** Two contours are joined only when their ends meet end to end. A stroke the source splits at a T stays split.

## License

- The code is licensed under the MIT License, in `LICENSE`.
- Every font Byeonhwa outputs is licensed under the SIL Open Font License 1.1, because its strokes come from Noto Sans CJK. Each test font carries Noto's copyright and its Reserved Font Name "Source" in its name table and in the `OFL.txt` written beside it, and no output font may use the name "Source". `site/public/fonts/` holds the license of every font the site serves.

Contact sheet colours follow Katagami `tools/proof.py`. No Katagami code is copied.
