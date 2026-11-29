"""Draw the source glyphs in grey with their extracted medians on top (red free ends,
blue joined ends, green junctions). python port/debug_medians.py OUT.png"""
import sys
sys.path.insert(0, __file__.rsplit("/", 1)[0])
import skia  # noqa: E402
from glyphs import Font  # noqa: E402
from skeleton import strokes  # noqa: E402
from testset import TEXT, SOURCE, SOURCE_WGHT  # noqa: E402

f = Font(SOURCE, SOURCE_WGHT)
cell, per, s = 300, 11, 0.27
rows = (len(TEXT) + per - 1) // per
surf = skia.Surface(cell * per, cell * rows); c = surf.getCanvas(); c.clear(skia.ColorWHITE)
for i, ch in enumerate(TEXT):
    c.save(); c.translate((i % per) * cell + 15, (i // per) * cell + 15 + 880 * s); c.scale(s, -s)
    c.drawPath(f.skpath(f.glyph(ch)), skia.Paint(Color=0xffdddddd, AntiAlias=True))
    for st in strokes(f, ch, 60):
        p = skia.Path(); p.moveTo(*st.pts[0])
        for q in st.pts[1:]: p.lineTo(*q)
        if st.closed: p.close()
        c.drawPath(p, skia.Paint(Color=0xff222222, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=5))
        for q in st.pts: c.drawCircle(*q, 7, skia.Paint(Color=0xff888888, AntiAlias=True))
        for k, e in ((0, st.ends[0]), (-1, st.ends[1])):
            col = {"free": 0xffd62728, "joined": 0xff1f77b4, "junction": 0xff2ca02c}.get(e)
            if col: c.drawCircle(*st.pts[k], 16, skia.Paint(Color=col, AntiAlias=True))
    c.restore()
surf.makeImageSnapshot().save(sys.argv[1], skia.kPNG)
