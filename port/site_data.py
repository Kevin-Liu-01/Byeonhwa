"""Write the site's data and its interface fonts.

    python port/site_data.py      # site/data/port.json, site/public/fonts/ui-*.woff2, the Katagami cuts

port.json holds the site's name, address and copy, and the texts the engine's tests set. The
interface's faces are IBM Plex Sans and Mono, cut to the characters the page sets. Katagami
Sans, one of the converter's samples, and Katagami Serif, which the mark is drawn from, are
cut to Basic Latin. borrowed() names the Latin letters each stroke of 永 borrows from, for the
README's pictures (port/readme_images.py).
"""

from __future__ import annotations

import io
import json
import math
import os
import sys
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
from fontTools import subset  # noqa: E402
from fontTools.ttLib import TTFont  # noqa: E402
from fontTools.varLib import instancer  # noqa: E402

from inputs import KATAGAMI, plain_l  # noqa: E402
from render import CENTER, RISING  # noqa: E402
from skeleton import rdp  # noqa: E402
from testset import ROOT  # noqa: E402
from texts import LATIN, TEXTS  # noqa: E402

NAME = "Byeonhwa"
REPO = "https://github.com/Kevin-Liu-01/Byeonhwa"
URL = "https://byeonhwa.kevinliu.studio"  # the one host; every link, card and feed reads it
# the site's other names, each answering 308 to the same path on URL (site/next.config.ts):
# bianhua, the Chinese reading, and the address the site had as Utsushi
ALIASES = ["bianhua.kevinliu.studio", "utsushi.kevinliu.studio"]
SITE = ROOT / "site"
CHAR = "永"
NAMES = {"KSans": ("ksans", "Katagami Sans"), "KSerif": ("kserif", "Katagami Serif"),
         "Slab": ("arvo", "Arvo"), "Oldstyle": ("garamond", "EB Garamond")}

COPY = {
    "description": f"{NAME} reads a Latin typeface and draws Chinese, Japanese and Korean characters "
                   "with its stems, serifs, terminals and curves.",
    # the about sheet (site/components/About.tsx)
    "why": [
        "Most typefaces are drawn for the Latin alphabet alone. Chinese, Japanese and Korean each need "
        "thousands of characters, and drawing them takes a team of designers years. Few Latin families ever "
        "get a companion in those scripts.",
        "When a product is translated into those languages, its Latin typeface stays and the browser draws "
        "every missing character from a system font such as PingFang, Hiragino Sans or Malgun Gothic. Those "
        "fonts follow their own design, so a line that mixes scripts changes its weight, its stroke endings "
        "and its proportions partway through.",
        f"{NAME} carries the Latin design into the other scripts. It measures the stems, serifs, terminals "
        "and curves of letters such as l, E, o and i, and redraws every stroke of Noto Sans CJK with them. A "
        "vertical stroke ends in the l's serif, a horizontal one in the E's beak, and a dot takes the shape "
        "of the i's dot.",
        "Each run writes a test font of about 8,900 glyphs in the browser, licensed under the SIL Open Font "
        "License 1.1. It shows how a mixed line reads in one design before anyone draws the real thing.",
    ],
    "stages": [
        "Noto Sans CJK draws most strokes of a character as their own overlapping outline.",
        "Each outline is thinned to a line, and each end is marked free or joined to another stroke.",
        "Each stroke takes its width and its ends from the Latin letters set beside it.",
        "Every stroke is drawn again with the shapes measured from those letters.",
    ],
    "fonts": "Each input becomes an installable test font of about 8,900 glyphs. It covers the kana, "
             "the 2,350 common Hangul syllables, the 3,500 most frequent hanzi and the 2,136 jōyō kanji, "
             "with Japanese forms for Japanese text.",
    "footer": f"{NAME} is by Kevin Liu. The test fonts are licensed under the SIL Open Font License 1.1, "
              "and their strokes come from Noto Sans CJK.",
}
# the copy the site sets; the stages and the fonts are for llms.txt (port/llms.py)
SITE_COPY = ("description", "why", "footer")

# IBM Plex, the interface's faces: Sans at its regular width with its weight axis, and Mono
PLEX_SANS = Path(os.environ.get("PLEX_SANS", Path.home() / "repos/Katagami/build/ref/plex/IBMPlexSans[wdth,wght].ttf"))
PLEX_MONO = Path(os.environ.get("PLEX_MONO", Path.home() / "repos/Turboslide/packages/fonts/assets/ibm-plex-mono/ibm-plex-mono-400.woff2"))


FONT_LICENSES = """# Fonts

Every font here is licensed under the SIL Open Font License 1.1.

| Files | Source | License |
| --- | --- | --- |
| `case.woff2` | the type case's font, drawn by `site/scripts/case-font.ts` from Noto Sans CJK's strokes | `OFL-Noto-Sans-CJK.txt` (Reserved Font Name "Source") |
| `ui-sans.woff2`, `ui-mono.woff2` | IBM Plex Sans at width 100 and IBM Plex Mono Regular, cut to the characters the page sets and named Byeonhwa UI Sans and Mono, since a cut of Plex may not carry its Reserved Font Name | `OFL-IBM-Plex.txt` (Reserved Font Name "Plex") |
"""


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


# the layout features the interface sets: kerning, ligatures, contextual forms, tabular figures
# for the counts, and capital-height punctuation
UI_FEATURES = ["kern", "liga", "calt", "tnum", "case"]


def renamed(font: TTFont, family: str) -> None:
    """Names a cut font `family`, for a source whose Reserved Font Name a modified font may not
    carry (OFL 1.1, condition 3). Its copyright and license records stay."""
    was, was_ps = font["name"].getDebugName(1), font["name"].getDebugName(6).split("-")[0]
    for r in font["name"].names:
        if r.nameID in (1, 16, 21):
            r.string = family
        elif r.nameID in (3, 4, 6, 17, 18, 22, 25) or r.nameID > 255:
            r.string = r.toUnicode().replace(was, family).replace(was_ps, family.replace(" ", ""))


def cut_font(src_path, out, text: str, wght=None, features="*", axes=None, family=None):
    font = TTFont(str(src_path), recalcTimestamp=False)  # the same font cuts to the same bytes
    if wght is not None and "fvar" in font:
        font = instancer.instantiateVariableFont(font, {"wght": wght})
    if axes and "fvar" in font:
        # Plex's tables subset cleanly only once the instance is written out and read again
        buf = io.BytesIO()
        instancer.instantiateVariableFont(font, axes).save(buf)
        font = TTFont(io.BytesIO(buf.getvalue()), recalcTimestamp=False)
    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = [features] if features == "*" else features
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(text=text)
    sub.subset(font)
    if family:
        renamed(font, family)
    font.flavor = "woff2"
    font.save(str(out))
    return out.stat().st_size


def main():
    fonts = SITE / "public/fonts"
    fonts.mkdir(parents=True, exist_ok=True)
    basic = "".join(chr(c) for c in range(0x20, 0x7F))
    sizes = {}
    # the interface's faces keep their weight axis and cover Latin-1 and the page's marks
    ui = basic + "°×·’“”…" + "".join(chr(c) for c in range(0xA0, 0x100)) + "‘’“”…·×←↑→↓−•"
    sizes["ui-sans"] = cut_font(PLEX_SANS, fonts / "ui-sans.woff2", ui, features=UI_FEATURES, axes={"wdth": 100},
                                family="Byeonhwa UI Sans")
    sizes["ui-mono"] = cut_font(PLEX_MONO, fonts / "ui-mono.woff2", ui, features=UI_FEATURES, family="Byeonhwa UI Mono")
    # Katagami Sans, a sample, and Katagami Serif, the mark's source (scripts/identity.ts), keep their
    # weight axis and kerning, with the l the inputs read
    for member, folder in (("sans/KatagamiSans", "public/samples"), ("serif/KatagamiSerif", "data")):
        name = "katagami-" + member.split("/")[0]
        sizes[name] = cut_font(plain_l(KATAGAMI / f"{member}[wght].ttf"), SITE / f"{folder}/{name}.woff2", basic,
                               features=["kern"])
    # every font the page serves is OFL; its license goes beside it
    for src, name in ((ROOT / "vendor/noto-cjk-sc-vf/LICENSE", "OFL-Noto-Sans-CJK.txt"),
                      (PLEX_SANS.parent / "OFL.txt", "OFL-IBM-Plex.txt")):
        (fonts / name).write_bytes(src.read_bytes())
    (fonts / "README.md").write_text(FONT_LICENSES)
    data = {"name": NAME, "repo": REPO, "url": URL, "aliases": ALIASES, **{k: COPY[k] for k in SITE_COPY},
            "texts": {"latin": LATIN, "zh": TEXTS["zh"], "ja": TEXTS["ja"], "ko": TEXTS["ko"]}}
    (SITE / "data").mkdir(exist_ok=True)
    (SITE / "data/port.json").write_text(json.dumps(data, ensure_ascii=False, indent=1))
    print(json.dumps({k: f"{v / 1024:.0f} KB" for k, v in sizes.items()}))


if __name__ == "__main__":
    main()
