"""Mixed lines per input under the old face rule (caps and x-height 1:1) and the new (3:1).

    python port/face_compare.py      # proofs/face-compare.png
"""
import sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402

import render  # noqa: E402
from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from sheet import INK, MUTED, PAPER, RULE, cjk_run, label, latin_line, medians  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

TEXT = "永国字のする한글"
src = Font(SOURCE, 400)
src_m, cw = measure(src), cjk_widths(src)
med = medians()
W = 2640
surf = skia.Surface(W, 2300)
c = surf.getCanvas()
c.clear(PAPER)
x0, y = 60, 40
for lab, path, _ in INPUTS:
    t = Font(path, 400)
    m = measure(t)
    y += 30
    c.drawLine(x0, y - 20, W - x0, y - 20, skia.Paint(Color=RULE, StrokeWidth=2))
    label(c, m["font"], x0, y + 14, 26, INK, True)
    for w, name in ((0.5, "before: caps 1 : x-height 1"), (0.75, "after: caps 3 : x-height 1")):
        render.CAP_WEIGHT = w
        s = render.style_from(m, src_m, cw)
        y += 150
        end = latin_line(c, t, "Hamburgefonstiv ", x0, y, 110)
        adv = [src.advance(src.glyph(ch)) for ch in TEXT]
        end = cjk_run(c, [render.draw_glyph(med[ch], s, ch, a) for ch, a in zip(TEXT, adv)],
                      [render.face_advance(a, s) for a in adv], end, y, 110)
        label(c, f"{name} · face {s.sx:.3f} × {s.sy:.3f}", end + 40, y - 30, 22, MUTED)
    y += 50
img = surf.makeImageSnapshot().makeSubset(skia.IRect.MakeWH(W, int(y + 20)))
out = ROOT / "proofs/face-compare.png"
img.save(str(out), skia.kPNG)
print(out)
