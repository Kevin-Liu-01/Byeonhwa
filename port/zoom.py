"""Draw a few ported glyphs large for one Latin input: python port/zoom.py FONT CHARS OUT.png"""
import pickle
import sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
import skia  # noqa: E402
from glyphs import Font  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from sheet import medians, PAPER, INK  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

font, chars, out = sys.argv[1], sys.argv[2], sys.argv[3]
src = Font(SOURCE, 400)
s = style_from(measure(Font(font, 400)), measure(src), cjk_widths(src))
med = medians()
full = ROOT / "build/medians-full.pkl"  # characters outside the test set
if full.exists():
    med = pickle.loads(full.read_bytes()) | med
size = 420
surf = skia.Surface(int(size * 1.05 * len(chars)) + 40, size + 60); c = surf.getCanvas(); c.clear(PAPER)
for i, ch in enumerate(chars):
    c.save(); c.translate(20 + i * size * 1.05, 20 + size * 0.88); c.scale(size / 1000, -size / 1000)
    c.drawRect(skia.Rect(0, -120, 1000, 880), skia.Paint(Color=0xffe8e6df, Style=skia.Paint.kStroke_Style, StrokeWidth=3))
    c.drawPath(draw_glyph(med[ch], s, ch), skia.Paint(Color=INK, AntiAlias=True))
    c.restore()
surf.makeImageSnapshot().save(out, skia.kPNG)
