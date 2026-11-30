"""Utsushi's logo: a seal and the name.

    python port/logo.py      # site/data/logo.json, which the page's header draws

An utsushi is a copy made after a master's work, and its maker stamps it with a seal. The
seal carries 写, read utsushi, drawn by Utsushi from Katagami Sans SemiBold and cut out of
a square of the site's red. The name beside it is Katagami Sans SemiBold, the face and
weight of the header. port/cards.py and port/icons.py draw from the same paths.

Every path here is in a 1000 em, y up, with the word's baseline at 0.
"""

from __future__ import annotations

import json
import sys
from functools import cache

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import KATAGAMI  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from site_data import svg_d  # noqa: E402
from story import Medians, shaped  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

SANS = KATAGAMI / "sans/KatagamiSans[wght].ttf"
WGHT = 600  # SemiBold, as the header's name
INSET = 0.12  # the glyph keeps this share of the seal's side as its border
OVER = 20  # the seal reaches this far below the baseline and past the word's ascender
GAP = 260  # between the seal and the word
TOP, BOTTOM = 900, 150  # the lockup's box: the em's ascender and descender lines


def moved(p: skia.Path, sx: float, tx: float = 0.0, ty: float = 0.0) -> skia.Path:
    q = skia.Path(p)
    q.transform(skia.Matrix.MakeAll(sx, 0, tx, 0, sx, ty, 0, 0, 1))
    return q


@cache
def kanji() -> skia.Path:
    """写 as Utsushi draws it from Katagami Sans SemiBold."""
    src = Font(SOURCE, 400)
    s = style_from(measure(Font(SANS, WGHT)), measure(src), cjk_widths(src))
    return draw_glyph(Medians().get("jp", None, "写"), s, "写")


def seal(side: float = 1000.0) -> skia.Path:
    """The square from (0, 0) to (side, side) with 写 cut out of it."""
    cut = skia.Op(skia.Path.Rect(skia.Rect.MakeWH(side, side)), glyph_in(side), skia.PathOp.kDifference_PathOp)
    return skia.AsWinding(cut)  # nonzero, the default of SVG and canvas


def glyph_in(side: float = 1000.0) -> skia.Path:
    """写 where the seal cuts it: centred, its ink box inside the border."""
    g = kanji()
    b = g.computeTightBounds()
    k = side * (1 - 2 * INSET) / max(b.width(), b.height())
    return moved(g, k, side / 2 - b.centerX() * k, side / 2 - b.centerY() * k)


@cache
def word() -> skia.Path:
    """Utsushi in Katagami Sans SemiBold, its origin at 0."""
    f = Font(SANS, WGHT)
    out, x = skia.Path(), 0.0
    for g, xo, yo, adv in shaped(SANS, "Utsushi", None, WGHT):
        out.addPath(f.skpath(g), x + xo, yo)
        x += adv
    return out


def lockup() -> tuple[skia.Path, skia.Path, tuple[float, float, float, float]]:
    """The seal and the word on the word's baseline, and the box they stand in as an SVG
    view box (y down): from the ascender line to the descender line, so the word sets at
    the size of the text beside it."""
    w = word()
    b = w.computeTightBounds()
    side = b.bottom() + 2 * OVER  # from OVER under the baseline to OVER past the ascender
    s = moved(seal(side), 1, 0, -OVER)
    x0 = side + GAP
    w = moved(w, 1, x0)
    return s, w, (0.0, -TOP, round(x0 + b.right() + 10, 1), TOP + BOTTOM)


def main():
    s, w, box = lockup()
    out = ROOT / "site/data/logo.json"
    out.write_text(json.dumps({"viewBox": box, "seal": svg_d(s), "word": svg_d(w)}, separators=(",", ":")) + "\n")
    print(out, out.stat().st_size, "box", box)


if __name__ == "__main__":
    main()
