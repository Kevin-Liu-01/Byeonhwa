"""The four Latin inputs of round 2: (label, path, whether Katagami CJK exists to compare)."""

from pathlib import Path

from testset import ROOT

KATAGAMI = Path.home() / "repos/Katagami/fonts"

INPUTS = [
    ("KSans", KATAGAMI / "sans/KatagamiSans[wght].ttf", True),
    ("KSerif", KATAGAMI / "serif/KatagamiSerif[wght].ttf", True),
    ("Slab", ROOT / "vendor/arvo/Arvo-Regular.ttf", False),  # Arvo, SIL OFL 1.1
    ("Oldstyle", ROOT / "vendor/eb-garamond/EBGaramond[wght].ttf", False),  # EB Garamond, SIL OFL 1.1
]
