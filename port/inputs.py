"""The four Latin inputs: (label, path, whether Katagami CJK exists to compare).

Katagami Sans and Serif come from a checkout of github.com/Kevin-Liu-01/Katagami. Set
KATAGAMI_FONTS to its fonts folder; without it, ~/repos/Katagami/fonts is used.

From Katagami 1.9 the default l of Sans, Serif and Round has a tail, and cv05 selects the plain l.
measure.py takes the head and foot serifs from l and reads a tail as no foot serif, so a Katagami
input is read through a copy whose l is cv05's.
"""

import hashlib
import os
from pathlib import Path

from fontTools.ttLib import TTFont

from testset import ROOT

KATAGAMI = Path(os.environ.get("KATAGAMI_FONTS", Path.home() / "repos/Katagami/fonts"))


def plain_l(path: Path) -> Path:
    """A copy of a Katagami font in build/katagami/ whose cmap maps l to the glyph cv05 substitutes
    for it, or the font itself before 1.9. The copy's folder is named by the font's hash."""
    data = path.read_bytes()
    out = ROOT / "build/katagami" / hashlib.sha1(data).hexdigest()[:12] / path.name
    if out.exists():
        return out
    font = TTFont(path, recalcTimestamp=False)  # the same font copies to the same bytes
    if font["head"].fontRevision < 1.9:
        return path
    gsub = font["GSUB"].table
    alt = next(sub.mapping["l"] for rec in gsub.FeatureList.FeatureRecord if rec.FeatureTag == "cv05"
               for i in rec.Feature.LookupListIndex for st in gsub.LookupList.Lookup[i].SubTable
               for sub in [getattr(st, "ExtSubTable", st)] if "l" in getattr(sub, "mapping", {}))
    for table in font["cmap"].tables:
        if ord("l") in table.cmap:
            table.cmap[ord("l")] = alt
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.name}.{os.getpid()}")
    font.save(tmp)
    tmp.replace(out)  # processes that import this at once each write the same bytes
    return out


INPUTS = [
    ("KSans", plain_l(KATAGAMI / "sans/KatagamiSans[wght].ttf"), True),
    ("KSerif", plain_l(KATAGAMI / "serif/KatagamiSerif[wght].ttf"), True),
    ("Slab", ROOT / "vendor/arvo/Arvo-Regular.ttf", False),  # Arvo, SIL OFL 1.1
    ("Oldstyle", ROOT / "vendor/eb-garamond/EBGaramond[wght].ttf", False),  # EB Garamond, SIL OFL 1.1
]
