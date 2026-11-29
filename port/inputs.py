"""The four Latin inputs: (label, path, whether Katagami CJK exists to compare).

Katagami Sans and Serif come from a checkout of github.com/Kevin-Liu-01/Katagami. Set
KATAGAMI_FONTS to its fonts folder; without it, ~/repos/Katagami/fonts is used.
"""

import os
from pathlib import Path

from testset import ROOT

KATAGAMI = Path(os.environ.get("KATAGAMI_FONTS", Path.home() / "repos/Katagami/fonts"))

INPUTS = [
    ("KSans", KATAGAMI / "sans/KatagamiSans[wght].ttf", True),
    ("KSerif", KATAGAMI / "serif/KatagamiSerif[wght].ttf", True),
    ("Slab", ROOT / "vendor/arvo/Arvo-Regular.ttf", False),  # Arvo, SIL OFL 1.1
    ("Oldstyle", ROOT / "vendor/eb-garamond/EBGaramond[wght].ttf", False),  # EB Garamond, SIL OFL 1.1
]
