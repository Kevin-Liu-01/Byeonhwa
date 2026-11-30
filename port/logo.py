"""Byeonhwa's seals: the logo, and the two seals the page carries.

    python port/logo.py      # site/data/seals.json, which the header and the page draw

Byeonhwa is 변화, the Korean reading of 變化 (Chinese biànhuà): change. Each seal keeps
a seal's conventions: one red shape, read top to bottom and from the right, with the cut
edge of a stone (port/seal.py). Every character in them is drawn by the pipeline from a
Katagami face, as the site draws its CJK.

A  The logo. 白文 (white text): 變化之印, "the seal of Byeonhwa", carved out of a red
   square with a carved inner frame, read in columns from the right: 變 化, then 之 印.
   Katagami Sans strokes. The header, the icons, the share cards, and the stamp on each
   finale row that Byeonhwa ports.
B  朱文 (red text): 變 above 化 in a tall seal, a heavy outer rule and a fine inner rule
   that the strokes meet. Katagami Serif strokes. Stamped on the converter's finished font.
C  朱文: 변화, the name as it is read, top to bottom in an oval with a heavy ring and a
   fine ring, as a Korean seal carries a Hangul name. Katagami Sans Bold strokes. Beside the
   cloud's Hangul.

Every seal path is y up, from (0, 0) to (W, H). port/cards.py and port/icons.py draw from it.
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
from seal import (D, blob, chips_on, compact_d, even_odd, fit, op, oval, pits, ring, rough,  # noqa: E402
                  rrect, union)
from site_data import svg_d  # noqa: E402
from story import FONTS, Medians, shaped  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

FACES = {"sans": KATAGAMI / "sans/KatagamiSans[wght].ttf", "serif": KATAGAMI / "serif/KatagamiSerif[wght].ttf"}
SANS = FACES["sans"]
NAME = "Byeonhwa"
WGHT = 600  # SemiBold, as the header's name
# each character's source and language: Noto Sans CJK TC for the traditional forms, SC's
# Hangul for 변화
SRC = {"變": ("tc", "zh-Hant"), "化": ("tc", "zh-Hant"), "之": ("tc", "zh-Hant"), "印": ("tc", "zh-Hant"),
       "변": ("sc", "ko"), "화": ("sc", "ko")}
TOP, BOTTOM = 900, 150  # the lockup's box: the em's ascender and descender lines
GAP = 230  # between the seal and the name


@cache
def medians() -> Medians:
    return Medians()


@cache
def style(face: str, wght: int):
    src = Font(SOURCE, 400)
    return style_from(measure(Font(FACES[face], wght)), measure(src), cjk_widths(src))


@cache
def glyph(ch: str, face: str = "sans", wght: int = 600) -> skia.Path:
    """ch drawn by the pipeline from the Katagami face at wght, in a 1000 em, y up."""
    src, lang = SRC[ch]
    g = next(g for g, *_ in shaped(FONTS[src], ch, lang))
    return draw_glyph(medians().get(src, g, ch), style(face, wght), ch)


def seal_a() -> tuple[skia.Path, float, float]:
    """白文 square: 變化之印 carved out of the red."""
    W = H = 1000.0
    m, gut = 86.0, 30.0
    field = rough(rrect(0, 0, W, H, 22), 11, 3.5, 140, 0.5)
    half = (W - 2 * m - gut) / 2
    cells = {  # columns from the right: 變 over 化, then 之 over 印
        "變": (W - m - half, m + half + gut, W - m, H - m),
        "化": (W - m - half, m, W - m, m + half),
        "之": (m, m + half + gut, m + half, H - m),
        "印": (m, m, m + half, m + half),
    }
    wght = {"變": 560, "化": 640, "之": 680, "印": 640}
    chars = union([fit(glyph(c, "sans", wght[c]), cells[c], 1.25) for c in cells])
    carved = rough(chars, 23, 0.6, 90)
    f0, fl = 40.0, 11.0  # the carved frame line: its inset and width
    frame = rough(ring(rrect(f0, f0, W - f0, H - f0, 10), rrect(f0 + fl, f0 + fl, W - f0 - fl, H - f0 - fl, 6)), 27, 0.8, 90)
    frame = op(frame, blob(f0 + 4, H * 0.22, 26, 71, 7), D)  # where the line broke off
    red = op(op(field, carved, D), frame, D)
    red = op(red, chips_on(rrect(0, 0, W, H, 22), 11, (6, 24), 5), D)
    red = op(red, blob(W - 8, 12, 46, 77, 8), D)  # a worn corner
    red = op(red, pits(red, 16, (2.5, 7), 9), D)
    return even_odd(red), W, H


def seal_b() -> tuple[skia.Path, float, float]:
    """朱文 column: 變 over 化 inside a heavy outer rule and a fine inner rule."""
    W, H = 640.0, 1000.0
    o, gap, fine = 46.0, 26.0, 14.0
    outer = rrect(0, 0, W, H, 16)
    rule = ring(rough(outer, 31, 3.0, 140, 0.4), rough(rrect(o, o, W - o, H - o, 6), 33, 1.2, 90))
    i0 = o + gap
    inner = ring(rrect(i0, i0, W - i0, H - i0, 3), rrect(i0 + fine, i0 + fine, W - i0 - fine, H - i0 - fine, 2))
    inner = rough(inner, 37, 0.9, 80)
    c0 = i0 + fine - 4  # the cells reach just past the fine rule, so strokes meet it
    mid = H / 2
    cells = {"變": (c0, mid + 10, W - c0, H - c0), "化": (c0, c0, W - c0, mid - 10)}
    wght = {"變": 560, "化": 620}
    chars = union([fit(glyph(c, "serif", wght[c]), cells[c], 1.3) for c in cells])
    chars = rough(chars, 41, 0.6, 90)
    red = union([rule, inner, chars])
    red = op(red, chips_on(outer, 9, (5, 20), 15), D)
    red = op(red, blob(0, H * 0.34, 34, 91, 7), D)  # the break in the rule, on the left
    red = op(red, pits(red, 14, (2.5, 6), 19), D)
    return even_odd(red), W, H


def seal_c() -> tuple[skia.Path, float, float]:
    """朱文 oval: 변 over 화 in a heavy ring and a fine ring."""
    W, H = 780.0, 1000.0
    t = 56.0
    outer = oval(0, 0, W, H)
    ring_ = ring(rough(outer, 51, 3.2, 150, 0.4), rough(oval(t, t, W - t, H - t), 53, 1.4, 110))
    cx, hw = W / 2, 0.30 * W
    cells = {"변": (cx - hw, H / 2 + 16, cx + hw, H - t - 104), "화": (cx - hw, t + 104, cx + hw, H / 2 - 16)}
    chars = union([fit(glyph(c, "sans", 700), cells[c], 1.3) for c in cells])
    chars = rough(chars, 61, 0.6, 90)
    t2, fl = t + 20.0, 10.0  # the fine ring: its inset and width
    fine = rough(ring(oval(t2, t2, W - t2, H - t2), oval(t2 + fl, t2 + fl, W - t2 - fl, H - t2 - fl)), 57, 0.7, 100)
    red = union([ring_, fine, chars])
    red = op(red, chips_on(outer, 10, (5, 22), 25), D)
    red = op(red, blob(W * 0.86, H * 0.18, 30, 93, 7), D)  # the break in the ring
    red = op(red, pits(red, 14, (2.5, 6), 29), D)
    return even_odd(red), W, H


SEALS = {"a": seal_a, "b": seal_b, "c": seal_c}


@cache
def seal(key: str = "a") -> tuple[skia.Path, float, float]:
    return SEALS[key]()


@cache
def word() -> tuple[skia.Path, float]:
    """The name in Katagami Sans SemiBold, its origin at 0, y up, and its advance."""
    f = Font(SANS, WGHT)
    out, x = skia.Path(), 0.0
    for g, xo, yo, adv in shaped(SANS, NAME, None, WGHT):
        out.addPath(f.skpath(g), x + xo, yo)
        x += adv
    return out, x


def lockup() -> tuple[skia.Path, skia.Path, tuple[float, float, float, float]]:
    """Seal A from the descender line to the ascender line, then the name on the baseline,
    and the box they stand in as an SVG view box (y down), in the name's em."""
    s, W, H = seal("a")
    k = (TOP + BOTTOM) / H
    sp = skia.Path(s)
    sp.transform(skia.Matrix.MakeAll(k, 0, 0, 0, k, -BOTTOM, 0, 0, 1))
    sp.setFillType(skia.PathFillType.kEvenOdd)
    w, adv = word()
    x0 = W * k + GAP
    wp = skia.Path(w)
    wp.offset(x0, 0)
    return sp, wp, (0.0, -TOP, round(x0 + adv, 1), TOP + BOTTOM)


def main():
    out = {}
    for key in SEALS:
        p, W, H = seal(key)
        out[key] = {"viewBox": [0, -2 * H, 2 * W, 2 * H], "d": compact_d(p)}  # half units
    _, wp, box = lockup()
    s, W, H = seal("a")
    out["lockup"] = {"viewBox": box, "scale": (TOP + BOTTOM) / (2 * H), "shift": BOTTOM,
                     "word": svg_d(wp)}
    path = ROOT / "site/data/seals.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(path, f"{path.stat().st_size / 1024:.1f} KB", {k: f"{len(v['d']) / 1024:.1f} KB" for k, v in out.items() if "d" in v})


if __name__ == "__main__":
    main()
