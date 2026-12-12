"""Write the site's data and web fonts from the pipeline itself.

    python port/site_data.py      # site/data/port.json, site/public/fonts/*.woff2, the Katagami cuts

Every drawing on the page comes from here: Noto's outlines of 永, its medians, and for each
input the ported 永 with each stroke's path and the Latin letters it borrows from. The
web fonts are the built test fonts and the Latin inputs, cut to the characters the page sets, and
Katagami Sans, one of the converter's samples, and Katagami Serif, which the mark is drawn from,
are cut to Basic Latin.
Run port/build_font.py for every input first.
"""

from __future__ import annotations

import json
import math
import pickle
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import skia  # noqa: E402
from fontTools import subset  # noqa: E402
from fontTools.ttLib import TTFont  # noqa: E402
from fontTools.varLib import instancer  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import INPUTS, KATAGAMI, plain_l  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import CENTER, RISING  # noqa: E402
from ts_engine import draw_glyph, glyph_parts, input_style  # noqa: E402
from skeleton import rdp  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402
from texts import LATIN, TEXTS  # noqa: E402

NAME = "Byeonhwa"
REPO = "https://github.com/Kevin-Liu-01/Byeonhwa"
URL = "https://byeonhwa.kevinliu.studio"  # the one host; every link, card and feed reads it
# the site's other names, each answering 308 to the same path on URL (site/next.config.ts):
# bianhua, the Chinese reading, and the address the site had as Utsushi
ALIASES = ["bianhua.kevinliu.studio", "utsushi.kevinliu.studio"]
SITE = ROOT / "site"
CHAR = "永"
ROW = "永国学道心のかカ한글"
LETTERS = ["H", "l", "o", "v", "E", "c", "e", "s", "a", "r", "j", "t", "i", "."]
NAMES = {"KSans": ("ksans", "Katagami Sans"), "KSerif": ("kserif", "Katagami Serif"),
         "Slab": ("arvo", "Arvo"), "Oldstyle": ("garamond", "EB Garamond")}

COPY = {
    "description": f"{NAME} reads a Latin typeface and draws Chinese, Japanese and Korean characters "
                   "with its stems, serifs, terminals and curves.",
    "stages": [
        "Noto Sans CJK draws most strokes of a character as their own overlapping outline.",
        "Each outline is thinned to a line, and each end is marked free or joined to another stroke.",
        "Each stroke takes its width and its ends from the Latin letters set beside it.",
        "Every stroke is drawn again with the shapes measured from those letters.",
    ],
    "fonts": "Each input becomes an installable test font of about 4,000 glyphs. It covers the kana, "
             "the 2,350 common Hangul syllables and the 1,000 most frequent hanzi, with Japanese forms "
             "for Japanese text. These paragraphs are set in the test font of the input chosen above.",
    "footer": f"{NAME} is by Kevin Liu. The test fonts are licensed under the SIL Open Font License 1.1, "
              "and their strokes come from Noto Sans CJK.",
}


FONT_LICENSES = """# Fonts

Every font here is licensed under the SIL Open Font License 1.1, and each is cut to the
characters the page sets.

| Files | Source | License |
| --- | --- | --- |
| `port-*.woff2` | the Byeonhwa test fonts, drawn from Noto Sans CJK's strokes | `OFL-Noto-Sans-CJK.txt` (Reserved Font Name "Source") |
| `ui-sans.woff2`, `ui-mono.woff2`, `latin-ksans.woff2`, `latin-kserif.woff2` | Katagami Sans, Mono and Serif | `OFL-Katagami.txt` |
| `latin-arvo.woff2` | Arvo | `OFL-Arvo.txt` (Reserved Font Name "Arvo") |
| `latin-garamond.woff2` | EB Garamond | `OFL-EB-Garamond.txt` |
"""


def svg_d(path: skia.Path) -> str:
    """A skia path as SVG path data with y down, to one decimal."""
    f = lambda q: f"{q.x():.1f} {-q.y():.1f}"
    out = []
    it = skia.Path.Iter(path, True)
    V = skia.Path.Verb
    while True:
        verb, pts = it.next()
        if verb == V.kDone_Verb:
            break
        if verb == V.kMove_Verb:
            out.append("M" + f(pts[0]))
        elif verb == V.kLine_Verb:
            out.append("L" + f(pts[1]))
        elif verb == V.kQuad_Verb:
            out.append("Q" + f(pts[1]) + " " + f(pts[2]))
        elif verb == V.kCubic_Verb:
            out.append("C" + f(pts[1]) + " " + f(pts[2]) + " " + f(pts[3]))
        elif verb == V.kConic_Verb:  # conics become a few quads
            quads = skia.Path.ConvertConicToQuads(pts[0], pts[1], pts[2], it.conicWeight(), 2)
            for i in range(1, len(quads) - 1, 2):
                out.append("Q" + f(quads[i]) + " " + f(quads[i + 1]))
        elif verb == V.kClose_Verb:
            out.append("Z")
    return "".join(out)


def line_d(pts) -> str:
    return "M" + "L".join(f"{x:.1f} {-y:.1f}" for x, y in pts)


def scaled(pts, s):
    cx, cy = CENTER
    return np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in pts])


def width_letters(pts) -> set[str]:
    """The Latin letters a stroke's widths come from, per straight piece between its
    corners: H's bar for a horizontal, l's stem for a vertical, v for a diagonal, and o
    for a piece that curves."""
    q = rdp(pts, 6.0)
    d = np.diff(q, axis=0)
    th = np.degrees(np.arctan2(d[:, 1], d[:, 0]))
    turn = (np.diff(th) + 180) % 360 - 180 if len(th) > 1 else np.zeros(0)
    cuts = [0] + [i + 1 for i, a in enumerate(turn) if abs(a) >= 38] + [len(q) - 1]
    out = set()
    for a, b in zip(cuts, cuts[1:]):
        piece = q[a:b + 1]
        pd = np.diff(piece, axis=0)
        pth = np.unwrap(np.arctan2(pd[:, 1], pd[:, 0]))
        if len(pth) > 1 and abs(math.degrees(pth[-1] - pth[0])) > 45:
            out.add("o")
            continue
        v = piece[-1] - piece[0]
        ang = abs(math.degrees(math.atan2(v[1], v[0]))) % 180
        ang = min(ang, 180 - ang)
        out.add("H" if ang < 20 else "l" if ang > 70 else "v")
    return out


def end_letter(kind: str, s, punct: bool) -> str | None:
    if kind == "dot":
        return "." if punct else "i"
    if kind.startswith("term:"):
        return kind[5:]
    if kind in RISING:
        return "t"
    if kind in ("竖钩", "弯钩", "横折钩", "横钩"):
        return "j"
    if kind in ("v_top", "v_bottom"):
        return "l"
    if kind == "beak":
        return "E"
    if kind in ("h_left", "h_right"):
        return "H"
    if kind == "leg":
        return "l" if s.foot else "v"
    if kind == "diag_top":
        return "v"
    return None


def borrowed(parts, s) -> list[tuple[np.ndarray, list[str], list[tuple[np.ndarray, str]]]]:
    """For each drawn stroke: its median in the face, the Latin letters it borrows from,
    and a label point beyond each end that borrows one."""
    out = []
    for p, kinds, st in parts:
        pts = scaled(st.pts, s)
        dot = any(kind == "dot" for _, kind in kinds)
        letters = set() if dot else width_letters(pts)
        by_end = {}  # one label per end: a terminal or a beak drawn there wins over the end kind
        for k, kind in kinds:
            letter = end_letter(kind, s, False)
            if letter and (k not in by_end or kind.startswith("term:") or kind == "beak"):
                by_end[k] = letter
        labels = []
        for k, letter in by_end.items():
            letters.add(letter)
            last = k == 1 or (k is None and pts[-1][1] < pts[0][1])  # a dot is labelled at its low end
            at, nb = (pts[-1], pts[-2]) if last else (pts[0], pts[1])
            u = (at - nb) / max(float(np.hypot(*(at - nb))), 1e-9)
            labels.append((at + u * 95, letter))
        out.append((pts, sorted(letters), labels))
    return out


def port_input(label, path, med, src_m, cw) -> dict:
    m = measure(Font(path, 400))
    s = input_style(path)  # as the converter draws this input
    parts = glyph_parts(med[CHAR], s, CHAR)
    strokes, medians, ends = [], [], []
    for (p, _, st), (pts, letters, labels) in zip(parts, borrowed(parts, s)):
        strokes.append({"d": svg_d(p), "letters": letters})
        medians.append({"d": line_d(rdp(pts, 2.0)), "ends": list(st.ends), "letters": letters})
        ends += [{"x": round(float(q[0]), 1), "y": round(float(-q[1]), 1), "letter": l} for q, l in labels]
    feeds = sorted({l for st in strokes for l in st["letters"]})
    face = f"face {s.sx:.2f} × {s.sy:.2f}"
    stress = round(m["stress_deg"]) or 0  # never "-0"
    numbers = (f"stem {m['stem']:.0f} · contrast {m['contrast_straight']:.2f} · stress {stress}° · "
               f"corner {m['corner_radius']:.2f} stems · {face}")
    id_, name = NAMES[label]
    return {"id": id_, "name": name, "latin": f"/fonts/latin-{id_}.woff2", "port": f"/fonts/port-{id_}.woff2",
            "glyph": {"d": svg_d(draw_glyph(med[CHAR], s, CHAR)), "strokes": strokes},
            "medians": medians, "ends": ends, "feeds": feeds, "numbers": numbers}


def source_stages(med) -> dict:
    src = Font(SOURCE, 400)
    contours = [line_d(p) + "Z" for p in src.polys(CHAR, 12)]
    medians = [{"d": line_d(rdp(st.pts, 2.0)), "ends": list(st.ends),
                "pts": [[round(float(x), 1), round(float(-y), 1)] for x, y in (st.pts[0], st.pts[-1])]}
               for st in med[CHAR]]
    return {"contours": contours, "medians": medians}


# the layout features the interface sets: kerning, ligatures, contextual forms, tabular figures
# for the counts, and capital-height punctuation
UI_FEATURES = ["kern", "liga", "calt", "tnum", "case"]


def cut_font(src_path, out, text: str, wght=None, features="*"):
    font = TTFont(str(src_path), recalcTimestamp=False)  # the same font cuts to the same bytes
    if wght is not None and "fvar" in font:
        font = instancer.instantiateVariableFont(font, {"wght": wght})
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = [features] if features == "*" else features
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(text=text)
    sub.subset(font)
    font.flavor = "woff2"
    font.save(str(out))
    return out.stat().st_size


def main():
    med = pickle.loads((ROOT / "build/medians-full.pkl").read_bytes())
    src = Font(SOURCE, 400)
    src_m, cw = measure(src), cjk_widths(src)
    inputs = [port_input(label, path, med, src_m, cw) for label, path, _ in INPUTS]
    fonts = SITE / "public/fonts"
    fonts.mkdir(parents=True, exist_ok=True)
    basic = "".join(chr(c) for c in range(0x20, 0x7F))
    ascii_ = basic + "°×·’“”…"
    cjk = "".join(sorted(set(TEXTS["zh"] + TEXTS["ja"] + TEXTS["ko"] + ROW + CHAR) - set(ascii_)))
    sizes = {}
    # the interface's faces keep their weight axis and cover Latin-1 and the page's marks
    ui = ascii_ + "".join(chr(c) for c in range(0xA0, 0x100)) + "‘’“”…·×←↑→↓−•"
    for name, member in (("ui-sans", "sans/KatagamiSans"), ("ui-mono", "mono/KatagamiMono")):
        sizes[name] = cut_font(KATAGAMI / f"{member}[wght].ttf", fonts / f"{name}.woff2", ui, features=UI_FEATURES)
    # Katagami Sans, a sample, and Katagami Serif, the mark's source (scripts/identity.ts), keep their
    # weight axis and kerning, with the l the inputs read
    for member, folder in (("sans/KatagamiSans", "public/samples"), ("serif/KatagamiSerif", "data")):
        name = "katagami-" + member.split("/")[0]
        sizes[name] = cut_font(plain_l(KATAGAMI / f"{member}[wght].ttf"), SITE / f"{folder}/{name}.woff2", basic,
                               features=["kern"])
    for (label, path, _), i in zip(INPUTS, inputs):
        names = "".join(x["name"] for x in inputs)
        sizes[f"latin-{i['id']}"] = cut_font(path, fonts / f"latin-{i['id']}.woff2", ascii_ + LATIN + names, wght=400)
        sizes[f"port-{i['id']}"] = cut_font(ROOT / f"build/fonts/ByeonhwaTest-{label}.ttf",
                                            fonts / f"port-{i['id']}.woff2", cjk)
    # every font the page serves is OFL; its license goes beside it
    for src, name in ((ROOT / "vendor/noto-cjk-sc-vf/LICENSE", "OFL-Noto-Sans-CJK.txt"),
                      (KATAGAMI.parent / "OFL.txt", "OFL-Katagami.txt"),
                      (ROOT / "vendor/arvo/OFL.txt", "OFL-Arvo.txt"),
                      (ROOT / "vendor/eb-garamond/OFL.txt", "OFL-EB-Garamond.txt")):
        (fonts / name).write_bytes(src.read_bytes())
    (fonts / "README.md").write_text(FONT_LICENSES)
    data = {"name": NAME, "repo": REPO, "url": URL, "aliases": ALIASES, **COPY, "letters": LETTERS, "row": ROW,
            "source": source_stages(med), "inputs": inputs,
            "texts": {"latin": LATIN, "zh": TEXTS["zh"], "ja": TEXTS["ja"], "ko": TEXTS["ko"]}}
    (SITE / "data").mkdir(exist_ok=True)
    (SITE / "data/port.json").write_text(json.dumps(data, ensure_ascii=False, indent=1))
    print(json.dumps({k: f"{v / 1024:.0f} KB" for k, v in sizes.items()}))
    print("feeds", {i["id"]: "".join(i["feeds"]) for i in inputs})


if __name__ == "__main__":
    main()
