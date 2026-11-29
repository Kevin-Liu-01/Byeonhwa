"""Draw the README's pictures from the pipeline itself.

    python port/readme_images.py      # docs/pipeline.png, docs/inputs.png, docs/jp-forms.png, site/public/og.png

pipeline.png shows 永 at each step for Katagami Serif: Noto's outlines, the medians with
their ends, the Latin letter each stroke borrows from, and the redrawn glyph.
inputs.png sets a mixed line in each input with its test font. jp-forms.png sets
Japanese text with and without the fonts' Japanese forms. Build the fonts first.
"""

from __future__ import annotations

import pickle
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import skia  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, glyph_parts, style_from  # noqa: E402
from running import Face, paragraph  # noqa: E402
from sheet import INK, MUTED, PAPER, label, latin_line, put  # noqa: E402
from site_data import CHAR, NAMES, borrowed  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

PANEL = skia.Color(0xE8, 0xE9, 0xE5)
CUT = skia.Color(0xD9, 0x2D, 0x20)
DOCS = ROOT / "docs"
DPR = 2


def em(c, x, y, size):
    """Map the em (ideographic box -120 to 880) into a square at x, y of side size."""
    c.translate(x, y + size * 0.88)
    c.scale(size / 1000, -size / 1000)


def poly_path(pts, close=False) -> skia.Path:
    p = skia.Path()
    p.moveTo(*pts[0])
    for q in pts[1:]:
        p.lineTo(*q)
    if close:
        p.close()
    return p


def pipeline(med, src, src_m, cw):
    label_, path, _ = INPUTS[1]  # Katagami Serif: serifs, hooks and terminals all show
    latin = Font(path, 400)
    s = style_from(measure(latin), src_m, cw)
    parts = glyph_parts(med[CHAR], s, CHAR)
    size, gap, x0, y0 = 500, 28, 40, 40
    W, H = x0 * 2 + 4 * size + 3 * gap, 720
    surf = skia.Surface(W * DPR, H * DPR)
    c = surf.getCanvas()
    c.scale(DPR, DPR)
    c.clear(PAPER)
    ink = skia.Paint(Color=INK, AntiAlias=True)
    captions = ["Noto Sans CJK outlines", "Medians, ends free or joined",
                "The Latin letter each stroke borrows from", f"Redrawn from {latin.family}"]
    for i in range(4):
        x = x0 + i * (size + gap)
        c.drawRect(skia.Rect.MakeXYWH(x, y0, size, size), skia.Paint(Color=PANEL))
        c.save()
        em(c, x + size * 0.08, y0 + size * 0.08, size * 0.84)
        if i == 0:
            for p in src.polys(CHAR, 12):
                pp = poly_path(p, True)
                c.drawPath(pp, skia.Paint(Color=skia.ColorSetARGB(36, 0x11, 0x12, 0x14), AntiAlias=True))
                c.drawPath(pp, skia.Paint(Color=MUTED, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=5))
        elif i == 1:
            line = skia.Paint(Color=INK, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=12,
                              StrokeCap=skia.Paint.kRound_Cap, StrokeJoin=skia.Paint.kRound_Join)
            for st in med[CHAR]:
                c.drawPath(poly_path(st.pts), line)
            for st in med[CHAR]:
                for k, q in ((0, st.pts[0]), (1, st.pts[-1])):
                    if st.ends[k] == "free":
                        c.drawCircle(*q, 22, skia.Paint(Color=PANEL, AntiAlias=True))
                        c.drawCircle(*q, 22, skia.Paint(Color=INK, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=8))
                    else:
                        c.drawCircle(*q, 22, ink)
        elif i == 2:
            line = skia.Paint(Color=MUTED, AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=12,
                              StrokeCap=skia.Paint.kRound_Cap, StrokeJoin=skia.Paint.kRound_Join)
            for pts, _, labels in borrowed(parts, s):
                c.drawPath(poly_path(pts), line)
                for q, letter in labels:
                    g = latin.glyph(letter)
                    if not g:
                        continue
                    lp = latin.skpath(g)
                    b = lp.computeTightBounds()
                    c.save()
                    k = 0.17  # a letter about a stem and a half tall beside the stroke end
                    c.translate(q[0] - (b.centerX()) * k, q[1] - b.centerY() * k)
                    c.scale(k, k)
                    c.drawPath(lp, skia.Paint(Color=CUT, AntiAlias=True))
                    c.restore()
        else:
            c.drawPath(draw_glyph(med[CHAR], s, CHAR), ink)
        c.restore()
        label(c, captions[i], x, y0 + size + 44, 24, MUTED)
    out = DOCS / "pipeline.png"
    surf.makeImageSnapshot().makeSubset(skia.IRect.MakeWH(W * DPR, (y0 + size + 70) * DPR)).save(str(out), skia.kPNG)
    return out


def inputs_line(med, src, src_m, cw):
    text = "永国字のする한글"
    W, size = 1900, 96
    surf = skia.Surface(W * DPR, (len(INPUTS) * 150 + 40) * DPR)
    c = surf.getCanvas()
    c.scale(DPR, DPR)
    c.clear(PAPER)
    y = 20
    for lab, path, _ in INPUTS:
        latin = Font(path, 400)
        s = style_from(measure(latin), src_m, cw)
        y += 150
        end = latin_line(c, latin, "Hamburgefonstiv ", 40, y - 20, size)
        for ch in text:
            adv = src.advance(src.glyph(ch))
            put(c, draw_glyph(med[ch], s, ch, adv), end, y - 20, size)
            end += (1000 if abs(adv - 1000) < 1 else adv * s.sx) * size / 1000
        label(c, NAMES[lab][1], end + 36, y - 40, 22, MUTED)
    out = DOCS / "inputs.png"
    surf.makeImageSnapshot().save(str(out), skia.kPNG)
    return out


def jp_forms():
    label_, path, _ = INPUTS[0]
    latin = Face(path)
    cjk = Face(ROOT / f"build/fonts/UtsushiTest-{label_}.ttf", None)
    text = "漢字の画と海と直線を角に写す。"
    W = 1300
    surf = skia.Surface(W * DPR, 330 * DPR)
    c = surf.getCanvas()
    c.scale(DPR, DPR)
    c.clear(PAPER)
    label(c, 'lang="zh"', 40, 50, 22, MUTED)
    paragraph(c, text, latin, cjk, 40, 50, 64, 1240, 1.4, "zh")
    label(c, "lang=\"ja\"", 40, 200, 22, MUTED)
    paragraph(c, text, latin, cjk, 40, 200, 64, 1240, 1.4, "ja")
    out = DOCS / "jp-forms.png"
    surf.makeImageSnapshot().save(str(out), skia.kPNG)
    return out


def share_card(strip):
    """The site's share image: the four inputs' mixed lines on paper, 1200 by 630."""
    img = skia.Image.open(str(strip))
    W, H = 1200, 630
    surf = skia.Surface(W, H)
    c = surf.getCanvas()
    c.clear(PAPER)
    k = (W - 80) / img.width()
    h = img.height() * k
    c.drawImageRect(img, skia.Rect.MakeXYWH(40, (H - h) / 2, W - 80, h), skia.SamplingOptions(skia.FilterMode.kLinear))
    out = ROOT / "site/public/og.png"
    surf.makeImageSnapshot().save(str(out), skia.kPNG)
    return out


def main():
    DOCS.mkdir(exist_ok=True)
    med = pickle.loads((ROOT / "build/medians-full.pkl").read_bytes())
    src = Font(SOURCE, 400)
    src_m, cw = measure(src), cjk_widths(src)
    strip = inputs_line(med, src, src_m, cw)
    for out in (pipeline(med, src, src_m, cw), strip, jp_forms(), share_card(strip)):
        print(out)


if __name__ == "__main__":
    main()
