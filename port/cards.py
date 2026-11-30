"""Draw the site's share cards from the pipeline itself, 1200 by 630.

    python port/cards.py      # site/public/og.png, site/public/og-convert.png

og.png is the home page's card: for each input, its Latin Ag over the 永 that Byeonhwa
draws from it. og-convert.png is /convert's card: the converter's preview of a font
dropped on it, Arvo's 永 and ten glyphs, signed at the top right with seal B as the
converter signs a finished font. Each card's top left holds the logo (port/logo.py). Nothing stands in the card's bottom left, where X lays the site's
domain over the picture.
"""

from __future__ import annotations

import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import INPUTS, KATAGAMI  # noqa: E402
from logo import lockup as logo  # noqa: E402
from logo import seal  # noqa: E402
from seal import pasted  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from site_data import NAMES  # noqa: E402
from story import Medians, shaped  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

W, H, M = 1200, 630, 72
INK, INK2, CUT = skia.Color(0x11, 0x12, 0x14), skia.Color(0x5D, 0x61, 0x65), skia.Color(0xD9, 0x2D, 0x20)
PAPER, PANEL = skia.Color(0xF1, 0xF2, 0xEF), skia.Color(0xE8, 0xE9, 0xE5)
SANS = KATAGAMI / "sans/KatagamiSans[wght].ttf"
GAP = 4  # the site's gap between solid blocks
FOOT = 522  # the blocks end here, above X's domain label in the bottom left
JP = set("あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんアカナン")


def paint(color):
    return skia.Paint(Color=color, AntiAlias=True)


def word(c, path, text: str, x: float, base: float, em: float, color, wght: float = 400):
    """Latin text set by the font itself, its baseline at `base`."""
    f = Font(path, wght)
    s = em / 1000
    for g, xo, yo, adv in shaped(path, text, None, wght):
        c.save()
        c.translate(x + xo * s, base - yo * s)
        c.scale(s, -s)
        c.drawPath(f.skpath(g), paint(color))
        c.restore()
        x += adv * s


def glyph(c, path: skia.Path, cx: float, cy: float, em: float, color=INK):
    """A drawn glyph with its ink box centred on (cx, cy)."""
    b = path.computeTightBounds()
    s = em / 1000
    c.save()
    c.translate(cx - b.centerX() * s, cy + b.centerY() * s)
    c.scale(s, -s)
    c.drawPath(path, paint(color))
    c.restore()


def lockup(c, x: float, top: float, em: float):
    """The logo at the top left of a card: the seal and the word, the word set at `em`
    with its ascender line at `top`."""
    s, w, (_, y0, _, _) = logo()
    k = em / 1000
    c.save()
    c.translate(x, top - y0 * k)
    c.scale(k, -k)
    c.drawPath(s, paint(CUT))
    c.drawPath(w, paint(INK))
    c.restore()


def stamp(c, key: str, right: float, top: float, height: float):
    """A seal (port/logo.py) as paste on paper (port/seal.py), its top right corner at
    (right, top)."""
    p, sw, sh = seal(key)
    k = height / sh
    w, h = int(sw * k) + 8, int(height) + 8

    def draw(cv):
        cv.translate(4, 4 + height)
        cv.scale(k, -k)
        cv.drawPath(p, paint(CUT))

    c.drawImage(pasted(draw, w, h, 1.0, CUT), right - sw * k - 4, top - 4)


def drawn(M_: Medians, s, ch: str) -> skia.Path:
    return draw_glyph(M_.get("jp" if ch in JP else "sc", None, ch), s, ch)


def card() -> skia.Surface:
    surf = skia.Surface(W, H)
    surf.getCanvas().clear(PAPER)
    lockup(surf.getCanvas(), M, 60, 50)
    return surf


def home(M_: Medians, styles: dict) -> skia.Surface:
    """Four solid blocks, one per input: its Ag, then the 永 Byeonhwa draws from it, then its name."""
    surf = card()
    c = surf.getCanvas()
    top, bottom = 150, FOOT
    pw = (W - 2 * M - 3 * GAP) / 4
    for i, (label, path, _) in enumerate(INPUTS):
        x = M + i * (pw + GAP)
        c.drawRect(skia.Rect.MakeXYWH(x, top, pw, bottom - top), paint(PANEL))
        word(c, path, "Ag", x + 26, top + 112, 120, INK)
        glyph(c, drawn(M_, styles[label], "永"), x + pw / 2, top + 234, 180)
        word(c, SANS, NAMES[label][1], x + 26, bottom - 24, 19, INK2, 500)
    return surf


def convert(M_: Medians, styles: dict) -> skia.Surface:
    """Port a font, then the converter's preview of Arvo: a large 永 and a grid of ten."""
    surf = card()
    c = surf.getCanvas()
    s = styles["Slab"]
    word(c, SANS, "Port a font", M, 210, 64, INK, 600)
    stamp(c, "b", W - M, 56, 160)  # the converter signs a finished font with seal B
    top, bottom = 240, FOOT
    big = bottom - top
    c.drawRect(skia.Rect.MakeXYWH(M, top, big, big), paint(PANEL))
    glyph(c, drawn(M_, s, "永"), M + big / 2, top + big / 2, big * 0.82)
    cols, rows = 5, 2
    gx = M + big + GAP
    cw = (W - M - gx - (cols - 1) * GAP) / cols
    ch = (big - (rows - 1) * GAP) / rows
    for k, char in enumerate("国日山水心あのカ한글"):
        x, y = gx + (k % cols) * (cw + GAP), top + (k // cols) * (ch + GAP)
        c.drawRect(skia.Rect.MakeXYWH(x, y, cw, ch), paint(PANEL))
        glyph(c, drawn(M_, s, char), x + cw / 2, y + ch / 2, min(cw, ch) * 0.62)
    return surf


def main():
    M_ = Medians()
    src = Font(SOURCE, 400)
    src_m, cw = measure(src), cjk_widths(src)
    styles = {label: style_from(measure(Font(path, 400)), src_m, cw) for label, path, _ in INPUTS}
    for name, surf in (("og.png", home(M_, styles)), ("og-convert.png", convert(M_, styles))):
        out = ROOT / "site/public" / name
        surf.makeImageSnapshot().save(str(out), skia.kPNG)
        print(out)


if __name__ == "__main__":
    main()
