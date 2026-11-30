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
D  A divided seal, 朱白相間: 永字八法, "the eight principles of 永", the old teaching that
   永 holds every kind of stroke, in quarters as the page's copybook squares are, red and
   white text by turns. Katagami Sans strokes. Beside the caption of the stage where 永
   takes its strokes from the Latin.

Every seal path is y up, from (0, 0) to (W, H). port/cards.py and port/icons.py draw from it.
"""

from __future__ import annotations

import json
import sys
from dataclasses import replace
from functools import cache

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import skia  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import KATAGAMI  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from seal import (D, blob, chips_on, compact_d, even_odd, op, oval, pits, ring, rough,  # noqa: E402
                  rrect, union)
import seal as seal_mod  # noqa: E402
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
       "변": ("sc", "ko"), "화": ("sc", "ko"), "永": ("sc", "zh-Hans"), "字": ("sc", "zh-Hans"),
       "八": ("sc", "zh-Hans"), "法": ("sc", "zh-Hans")}
TOP, BOTTOM = 900, 150  # the lockup's box: the em's ascender and descender lines
RUN = 120.0  # how far, in seal units, a free stroke end may run on to meet the border
SQUARE = 0.26  # an end runs out only within 15 degrees of the vertical or the horizontal
SHORT = 150.0  # strokes shorter than this, in em units, are dots and stay as drawn


def length(pts) -> float:
    return float(np.hypot(*np.diff(pts, axis=0).T).sum())
GAP = 230  # between the seal and the name


@cache
def medians() -> Medians:
    return Medians()


@cache
def style(face: str, wght: int):
    src = Font(SOURCE, 400)
    return style_from(measure(Font(FACES[face], wght)), measure(src), cjk_widths(src))


@cache
def strokes(ch: str) -> list:
    """ch's stroke medians from its Noto Sans CJK source, in a 1000 em, y up."""
    src, lang = SRC[ch]
    g = next(g for g, *_ in shaped(FONTS[src], ch, lang))
    return medians().get(src, g, ch)


@cache
def glyph(ch: str, face: str = "sans", wght: int = 600) -> skia.Path:
    """ch drawn by the pipeline from the Katagami face at wght, in a 1000 em, y up."""
    return draw_glyph(strokes(ch), style(face, wght), ch)


def placing(g: skia.Path, cell: tuple[float, float, float, float], stretch: float) -> tuple[float, float, float, float]:
    """The scales and offsets (sx, sy, tx, ty) that seal.fit uses to set g in the cell."""
    b = g.computeTightBounds()
    x0, y0, x1, y1 = cell
    sx, sy = (x1 - x0) / b.width(), (y1 - y0) / b.height()
    sx, sy = min(sx, sy * stretch), min(sy, sx * stretch)
    return sx, sy, (x0 + x1) / 2 - b.centerX() * sx, (y0 + y1) / 2 - b.centerY() * sy


def carved(ch: str, face: str, wght: int, cell, stretch: float, inside: skia.Path, others: list, reach: float) -> skia.Path:
    """ch set in its cell, each free stroke end that points at the seal's border within
    `reach` carried on until it meets the border, as a carver runs strokes out to fill the
    stone. An end whose way passes through another character's cell stays where it is.
    `inside` is the area within the border's inner edge; `others` the other cells."""
    sx, sy, tx, ty = placing(glyph(ch, face, wght), cell, stretch)
    to_seal = lambda q: np.array([q[0] * sx + tx, q[1] * sy + ty])
    to_em = lambda q: np.array([(q[0] - tx) / sx, (q[1] - ty) / sy])
    blocked = lambda q: any(c[0] <= q[0] <= c[2] and c[1] <= q[1] <= c[3] for c in others)
    out = []
    for st in strokes(ch):
        pts = st.pts
        if st.closed or len(pts) < 2:
            out.append(st)
            continue
        for k in (0, 1):
            if st.ends[k] != "free":
                continue
            end, prev = (pts[0], pts[1]) if k == 0 else (pts[-1], pts[-2])
            a, b = to_seal(end), to_seal(prev)
            d = a - b
            n = float(np.hypot(*d))
            if n < 1e-6:
                continue
            d /= n
            # straight at the border only: a bar's end runs out sideways and a stem's up or
            # down; a slanted end, a hook or a dot stays as drawn
            if min(abs(d[0]), abs(d[1])) > SQUARE or length(st.pts) < SHORT:
                continue
            hit = None
            for t in np.arange(2.0, reach, 2.0):
                q = a + d * t
                if blocked(q):
                    break
                if not inside.contains(*q):
                    hit = q + d * 6.0  # into the border, so the stroke joins it
                    break
            if hit is None:
                continue
            new = to_em(hit)
            pts = np.vstack([new, pts]) if k == 0 else np.vstack([pts, new])
        out.append(replace(st, pts=pts))
    g = draw_glyph(out, style(face, wght), ch)
    q = skia.Path(g)
    q.transform(skia.Matrix.MakeAll(sx, 0, tx, 0, sy, ty, 0, 0, 1))
    return q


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
    f0, fl = 40.0, 11.0  # the carved frame line: its inset and width
    inside = rrect(f0 + fl, f0 + fl, W - f0 - fl, H - f0 - fl, 6)
    chars = union([carved(c, "sans", wght[c], cells[c], 1.25, inside, [v for k, v in cells.items() if k != c], RUN)
                   for c in cells])
    carved_ = rough(chars, 23, 0.6, 90)
    frame = rough(ring(rrect(f0, f0, W - f0, H - f0, 10), rrect(f0 + fl, f0 + fl, W - f0 - fl, H - f0 - fl, 6)), 27, 0.8, 90)
    frame = op(frame, blob(f0 + 4, H * 0.22, 26, 71, 7), D)  # where the line broke off
    red = op(op(field, carved_, D), frame, D)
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
    inside = rrect(i0 + fine, i0 + fine, W - i0 - fine, H - i0 - fine, 2)
    chars = union([carved(c, "serif", wght[c], cells[c], 1.3, inside, [v for k, v in cells.items() if k != c], RUN)
                   for c in cells])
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
    t2, fl = t + 20.0, 10.0  # the fine ring: its inset and width
    inside = oval(t2 + fl, t2 + fl, W - t2 - fl, H - t2 - fl)
    chars = union([carved(c, "sans", 700, cells[c], 1.3, inside, [v for k, v in cells.items() if k != c], RUN)
                   for c in cells])
    chars = rough(chars, 61, 0.6, 90)
    fine = rough(ring(oval(t2, t2, W - t2, H - t2), oval(t2 + fl, t2 + fl, W - t2 - fl, H - t2 - fl)), 57, 0.7, 100)
    red = union([ring_, fine, chars])
    red = op(red, chips_on(outer, 10, (5, 22), 25), D)
    red = op(red, blob(W * 0.86, H * 0.18, 30, 93, 7), D)  # the break in the ring
    red = op(red, pits(red, 14, (2.5, 6), 29), D)
    return even_odd(red), W, H


def seal_d() -> tuple[skia.Path, float, float]:
    """A divided seal, 朱白相間: 永字八法, "the eight principles of 永", in a square cut into
    quarters by cross rules, as the page's copybook squares are. Read from the right: 永 字,
    then 八 法. 永 and 法 are carved white out of red, 字 and 八 stand in red on the paper."""
    W = H = 1000.0
    o, bar = 44.0, 24.0  # the outer rule and the cross rules
    outer = rrect(0, 0, W, H, 18)
    rule = ring(rough(outer, 71, 3.0, 140, 0.4), rough(rrect(o, o, W - o, H - o, 6), 73, 1.0, 90))
    h = bar / 2
    cross = union([rough(rrect(W / 2 - h, o - 4, W / 2 + h, H - o + 4, 2), 75, 0.8, 90),
                   rough(rrect(o - 4, H / 2 - h, W - o + 4, H / 2 + h, 2), 77, 0.8, 90)])
    cell = {"永": (W / 2 + h, H / 2 + h, W - o, H - o), "字": (W / 2 + h, o, W - o, H / 2 - h),
            "八": (o, H / 2 + h, W / 2 - h, H - o), "法": (o, o, W / 2 - h, H / 2 - h)}
    pad = 34.0
    inner = lambda c: (c[0] + pad, c[1] + pad, c[2] - pad, c[3] - pad)
    wght = {"永": 640, "字": 620, "八": 680, "法": 600}
    others = lambda k: [v for j, v in cell.items() if j != k]
    red = union([rule, cross])
    for ch in ("字", "八"):  # 朱文: red strokes that run out to meet the rules
        x0, y0, x1, y1 = cell[ch]
        g = carved(ch, "sans", wght[ch], inner(cell[ch]), 1.25, rrect(x0, y0, x1, y1, 2), others(ch), RUN)
        red = union([red, rough(g, 79, 0.6, 90)])
    for ch in ("永", "法"):  # 白文: the cell is red and the character is carved out of it
        x0, y0, x1, y1 = cell[ch]
        block = rrect(x0 - 2, y0 - 2, x1 + 2, y1 + 2, 2)
        g = carved(ch, "sans", wght[ch], inner(cell[ch]), 1.25, rrect(x0 + 16, y0 + 16, x1 - 16, y1 - 16, 2), others(ch), RUN)
        red = union([red, op(block, rough(g, 81, 0.6, 90), D)])
    red = op(red, chips_on(outer, 10, (5, 20), 35), D)
    red = op(red, blob(W * 0.12, H, 32, 95, 7), D)  # the break in the rule, at the top left
    red = op(red, pits(red, 14, (2.5, 6), 39), D)
    return even_odd(red), W, H


SEALS = {"a": seal_a, "b": seal_b, "c": seal_c, "d": seal_d}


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
    # the paste's rule (port/seal.py), which the page's filter draws in screen pixels
    out["paste"] = {"fine": seal_mod.FINE, "broad": seal_mod.BROAD, "threshold": seal_mod.THRESHOLD,
                    "slope": seal_mod.SLOPE, "soft": seal_mod.SOFT,
                    "fineFreq": round(1 / seal_mod.FINE_WAVE, 3), "broadFreq": round(1 / seal_mod.BROAD_WAVE, 3)}
    path = ROOT / "site/data/seals.json"
    path.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(path, f"{path.stat().st_size / 1024:.1f} KB", {k: f"{len(v['d']) / 1024:.1f} KB" for k, v in out.items() if "d" in v})


if __name__ == "__main__":
    main()
