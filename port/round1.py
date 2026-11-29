"""Round 1's glyphs, for the round-2 sheets to set beside round 2's.

    python port/round1.py FONT OUT.pkl

Takes port/ as it was at round 1 (commit f6c4bcb) into build/round1/port and runs it in
a child process, which writes each test glyph as polygons.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROUND1 = "f6c4bcb"
HERE = ROOT / "build/round1/port"

CHILD = r'''
import pickle, sys
sys.path.insert(0, sys.argv[1])
import skia
from glyphs import Font
from measure import cjk_widths, measure
from render import draw_glyph, style_from
from sheet import medians
from testset import SOURCE, TEXT

def polys(path):
    out, pm = [], skia.PathMeasure(path, True)
    while True:
        n = pm.getLength()
        if n > 0:
            pts = [tuple(pm.getPosTan(d)[0]) for d in [i * 2.0 for i in range(int(n / 2.0) + 1)]]
            out.append(pts)
        if not pm.nextContour():
            break
    return out

src = Font(SOURCE, 400)
s = style_from(measure(Font(sys.argv[2], 400)), measure(src), cjk_widths(src))
med = medians()
pickle.dump({ch: polys(draw_glyph(med[ch], s)) for ch in TEXT}, open(sys.argv[3], "wb"))
'''


def main(font: str, out: str) -> None:
    HERE.mkdir(parents=True, exist_ok=True)
    vendor = HERE.parent / "vendor"  # round 1 finds its source font beside its own port/
    if not vendor.exists():
        vendor.symlink_to(ROOT / "vendor")
    for name in ("glyphs", "measure", "render", "sheet", "skeleton", "testset"):
        code = subprocess.run(["git", "-C", str(ROOT), "show", f"{ROUND1}:port/{name}.py"],
                              check=True, capture_output=True, text=True).stdout
        (HERE / f"{name}.py").write_text(code)
    subprocess.run([sys.executable, "-I", "-B", "-c", CHILD, str(HERE), font, out], check=True)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
