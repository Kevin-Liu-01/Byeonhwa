"""Build an installable TrueType font of the ported CJK for one Latin input.

    python port/build_font.py medians             # stroke medians for the whole set, once
    python port/build_font.py FONT LABEL [--wght 400]

The first step writes build/medians-full.pkl; the second draws every character in the
input's measured style and writes build/fonts/ScriptPortTest-LABEL.ttf with the SIL Open
Font License beside it (the strokes come from Noto Sans CJK, which is OFL). PORT_JOBS
sets how many processes draw at once (default 6). The fonts carry CJK only: a page sets
them after the Latin font in its font stack.
"""

from __future__ import annotations

import math
import os
import pickle
import shutil
import sys
import time
from multiprocessing import Pool

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import pathops  # noqa: E402
import skia  # noqa: E402
from fontTools.fontBuilder import FontBuilder  # noqa: E402
from fontTools.pens.roundingPen import RoundingPen  # noqa: E402
from fontTools.pens.ttGlyphPen import TTGlyphPen  # noqa: E402

from charset import charset  # noqa: E402
from glyphs import Font  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, rdp_poly, style_from  # noqa: E402
from skeleton import strokes  # noqa: E402
from testset import ROOT, SOURCE, SOURCE_WGHT  # noqa: E402

JOBS = int(os.environ.get("PORT_JOBS", "6"))
MEDIANS = ROOT / "build/medians-full.pkl"
OUT = ROOT / "build/fonts"
NOTO_LICENSE = ROOT / "vendor/noto-cjk-sc-vf/LICENSE"


# ---- medians -----------------------------------------------------------------------------

def _medians(chunk):
    src = Font(SOURCE, SOURCE_WGHT)
    out = {}
    for ch in chunk:
        try:
            out[ch] = strokes(src, ch, 60) if src.glyph(ch) else None
        except Exception as e:  # noqa: BLE001 - one bad glyph must not stop the set
            out[ch] = None
            print("median failed", ch, repr(e), flush=True)
    return out


def build_medians() -> dict:
    chars = charset()
    chunks = [chars[i::JOBS * 4] for i in range(JOBS * 4)]
    t = time.time()
    med = {}
    with Pool(JOBS) as pool:
        for part in pool.imap_unordered(_medians, chunks):
            med.update(part)
            print(f"medians {len(med)}/{len(chars)} in {time.time() - t:.0f}s", flush=True)
    MEDIANS.parent.mkdir(exist_ok=True)
    MEDIANS.write_bytes(pickle.dumps(med))
    bad = [ch for ch, v in med.items() if not v]
    print(f"timing medians {time.time() - t:.0f}s, {len(med) - len(bad)} drawn, {len(bad)} failed: {''.join(bad)}")
    return med


# ---- glyphs ------------------------------------------------------------------------------

_STYLE = None
_MED = None


def _init(font_path, wght):
    global _STYLE, _MED
    src = Font(SOURCE, 400)
    _STYLE = style_from(measure(Font(font_path, wght)), measure(src), cjk_widths(src))
    _MED = pickle.loads(MEDIANS.read_bytes())


def contours(path: skia.Path, tol: float = 0.6) -> tuple[list[np.ndarray], bool]:
    """A skia path as polygons (lines kept, curves sampled, then thinned to `tol` units) and
    whether it fills even-odd, as skia's boolean operations leave it."""
    out, cur = [], []
    it = skia.Path.Iter(path, True)
    V = skia.Path.Verb
    while True:
        verb, pts = it.next()
        if verb == V.kDone_Verb:
            break
        p = [(q.x(), q.y()) for q in pts]
        if verb == V.kMove_Verb:
            if len(cur) > 2:
                out.append(np.array(cur))
            cur = [p[0]]
        elif verb == V.kLine_Verb:
            cur.append(p[1])
        elif verb in (V.kQuad_Verb, V.kConic_Verb, V.kCubic_Verb):
            w = it.conicWeight() if verb == V.kConic_Verb else 1.0
            P = np.array(p)
            for t in np.linspace(0, 1, 9)[1:]:
                if verb == V.kCubic_Verb:
                    u = 1 - t
                    q = u ** 3 * P[0] + 3 * u * u * t * P[1] + 3 * u * t * t * P[2] + t ** 3 * P[3]
                else:  # a quad is a conic of weight 1
                    a, b, c = (1 - t) ** 2, 2 * w * (1 - t) * t, t * t
                    q = (a * P[0] + b * P[1] + c * P[2]) / (a + b + c)
                cur.append(tuple(q))
        elif verb == V.kClose_Verb:
            if len(cur) > 2:
                out.append(np.array(cur))
            cur = []
    if len(cur) > 2:
        out.append(np.array(cur))
    even_odd = path.getFillType() in (skia.PathFillType.kEvenOdd, skia.PathFillType.kInverseEvenOdd)
    return [rdp_poly(c, tol) for c in out], even_odd


def _draw(chunk):
    out = {}
    for ch in chunk:
        st = _MED.get(ch)
        if not st:
            out[ch] = None
            continue
        try:
            out[ch] = contours(draw_glyph(st, _STYLE, ch))
        except Exception as e:  # noqa: BLE001
            out[ch] = None
            print("draw failed", ch, repr(e), flush=True)
    return out


def tt_glyph(polys, even_odd: bool = False):
    """Polygons to a TrueType glyph: overlaps removed, outer contours clockwise."""
    pp = pathops.Path(fillType=pathops.FillType.EVEN_ODD if even_odd else pathops.FillType.WINDING)
    pen = pp.getPen()
    for poly in polys:
        if len(poly) < 3:
            continue
        pen.moveTo(tuple(poly[0]))
        for q in poly[1:]:
            pen.lineTo(tuple(q))
        pen.closePath()
    pp.simplify(fix_winding=True, keep_starting_points=False, clockwise=True)
    tt = TTGlyphPen(None)
    pp.draw(RoundingPen(tt))
    return tt.glyph()


def build_font(font_path, label: str, wght: float = 400) -> dict:
    t0 = time.time()
    chars = [ch for ch in charset()]
    chunks = [chars[i::JOBS * 4] for i in range(JOBS * 4)]
    drawn = {}
    with Pool(JOBS, initializer=_init, initargs=(str(font_path), wght)) as pool:
        for part in pool.imap_unordered(_draw, chunks):
            drawn.update(part)
            print(f"{label}: drawn {len(drawn)}/{len(chars)} in {time.time() - t0:.0f}s", flush=True)
    t1 = time.time()
    latin = Font(font_path, wght)
    family = f"ScriptPort Test {label}"
    ps = f"ScriptPortTest-{label}"
    order = [".notdef", "space", "uni3000"]
    cmap = {0x20: "space", 0x3000: "uni3000"}
    glyphs = {".notdef": tt_glyph([np.array([(100, -120), (900, -120), (900, 880), (100, 880)]),
                                   np.array([(160, -60), (160, 820), (840, 820), (840, -60)])]),
              "space": TTGlyphPen(None).glyph(), "uni3000": TTGlyphPen(None).glyph()}
    adv = {".notdef": 1000, "space": 250, "uni3000": 1000}
    failed = []
    for ch in chars:
        got = drawn.get(ch)
        if not got or not got[0]:
            failed.append(ch)
            continue
        polys, even_odd = got
        name = f"uni{ord(ch):04X}"
        order.append(name)
        cmap[ord(ch)] = name
        glyphs[name] = tt_glyph(polys, even_odd)
        adv[name] = 1000
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    glyf = fb.font["glyf"]
    metrics = {}
    for name in order:
        g = glyf[name]
        g.recalcBounds(glyf)
        metrics[name] = (adv[name], getattr(g, "xMin", 0) if g.numberOfContours else 0)
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=1160, descent=-288)
    source = f"styled from measurements of {latin.family}"
    fb.setupNameTable({
        "copyright": "Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'. "
                     f"Strokes traced from Noto Sans CJK SC and redrawn, {source}.",
        "familyName": family, "styleName": "Regular",
        "uniqueFontIdentifier": f"{ps};0.100;test", "fullName": f"{family} Regular",
        "psName": ps, "version": "Version 0.100; test build, working name, not a release",
        "description": f"Script-Port test font: CJK {source}. Working name; not a release.",
        "licenseDescription": "This Font Software is licensed under the SIL Open Font License, Version 1.1. "
                              "This license is available with a FAQ at: https://openfontlicense.org",
        "licenseInfoURL": "https://openfontlicense.org",
    })
    fb.setupOS2(sTypoAscender=880, sTypoDescender=-120, sTypoLineGap=0, usWinAscent=1160, usWinDescent=288,
                usWeightClass=400, fsType=0, achVendID="NONE",
                ulCodePageRange1=(1 << 0) | (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20))
    fb.font["OS/2"].recalcUnicodeRanges(fb.font)
    fb.setupPost(keepGlyphNames=False)
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{ps}.ttf"
    fb.save(str(path))
    shutil.copy(NOTO_LICENSE, OUT / "OFL.txt")
    stats = {"label": label, "glyphs": len(order) - 3, "failed": "".join(failed), "seconds_draw": round(t1 - t0),
             "seconds_write": round(time.time() - t1), "bytes": path.stat().st_size, "path": str(path)}
    print("timing", stats)
    return stats


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[0] == "medians":
        build_medians()
    else:
        wght = 400
        if "--wght" in args:
            i = args.index("--wght"); wght = float(args[i + 1]); del args[i:i + 2]
        build_font(args[0], args[1], wght)
