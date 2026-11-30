"""Draw the site's icons from one mark.

    python port/icons.py      # site/public/favicon.svg, favicon.ico, apple-touch-icon.png, icon-*.png

`mark` is the logo's mark. Every icon is drawn from it: favicon.svg follows the light or
dark theme, favicon.ico holds 16 and 32 pixel images, apple-touch-icon.png is 180 on the
paper colour, icon-192.png and icon-512.png are the web manifest's icons, and
icon-maskable-512.png keeps the mark inside the middle 80% that a launcher's mask never
cuts.
"""

from __future__ import annotations

import pickle
import struct
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from site_data import CHAR, svg_d  # noqa: E402
from testset import ROOT, SOURCE  # noqa: E402

PUBLIC = ROOT / "site/public"
# the site's tokens: light and dark
COLORS = {"ink": ("#111214", "#ebece9"), "cut": ("#d92d20", "#ff5246")}
PAPER = "#f1f2ef"


def mark() -> list[tuple[skia.Path, str]]:
    """The mark as paths in a font's em, y up, each with its colour's token name. Until a
    logo is picked it is the favicon the site has had: 永 drawn by Utsushi from Katagami Sans."""
    med = pickle.loads((ROOT / "build/medians-full.pkl").read_bytes())
    src = Font(SOURCE, 400)
    s = style_from(measure(Font(INPUTS[0][1], 400)), measure(src), cjk_widths(src))
    return [(draw_glyph(med[CHAR], s, CHAR), "ink")]


def fit(parts, side: float, fill: float) -> tuple[float, float, float]:
    """Scale and offset that set the mark's ink box in a square of `side`, its longer edge
    `fill` of the side, centred."""
    b = skia.Rect.MakeEmpty()
    for p, _ in parts:
        b.join(p.computeTightBounds())
    k = side * fill / max(b.width(), b.height())
    return k, side / 2 - b.centerX() * k, side / 2 + b.centerY() * k


def svg(parts) -> str:
    """The mark on no ground, in the theme's ink."""
    k, tx, ty = fit(parts, 1000, 0.94)
    style = "".join(f".{n}{{fill:{c[0]}}}" for n, c in COLORS.items())
    dark = "".join(f".{n}{{fill:{c[1]}}}" for n, c in COLORS.items())
    paths = "".join(f'<path class="{role}" d="{svg_d(p)}"/>' for p, role in parts)
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">'
            f"<style>{style}@media (prefers-color-scheme:dark){{{dark}}}</style>"
            f'<g transform="matrix({k:.4f} 0 0 {k:.4f} {tx:.1f} {ty:.1f})">{paths}</g></svg>')


def png(parts, side: int, fill: float, ground: str | None = PAPER) -> bytes:
    """The mark in the light theme's colours, on the paper colour or on no ground."""
    surf = skia.Surface(side, side)
    c = surf.getCanvas()
    c.clear(skia.Color(*bytes.fromhex(ground[1:])) if ground else skia.ColorTRANSPARENT)
    k, tx, ty = fit(parts, side, fill)
    c.translate(tx, ty)
    c.scale(k, -k)
    for p, role in parts:
        c.drawPath(p, skia.Paint(Color=skia.Color(*bytes.fromhex(COLORS[role][0][1:])), AntiAlias=True))
    return bytes(surf.makeImageSnapshot().encodeToData())


def ico(images: list[tuple[int, bytes]]) -> bytes:
    """An ICO file that holds PNG images, which every browser since 2008 reads."""
    head = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries, body = b"", b""
    for side, data in images:
        entries += struct.pack("<BBBBHHII", side % 256, side % 256, 0, 0, 1, 32, len(data), offset + len(body))
        body += data
    return head + entries + body


def main():
    parts = mark()
    PUBLIC.mkdir(parents=True, exist_ok=True)
    (PUBLIC / "favicon.svg").write_text(svg(parts))
    (PUBLIC / "favicon.ico").write_bytes(ico([(16, png(parts, 16, 0.94)), (32, png(parts, 32, 0.94))]))
    (PUBLIC / "apple-touch-icon.png").write_bytes(png(parts, 180, 0.72))
    for side in (192, 512):
        (PUBLIC / f"icon-{side}.png").write_bytes(png(parts, side, 0.78))
    # a launcher's mask keeps a circle of 80% of the side: the ink box's diagonal stays inside it
    b = skia.Rect.MakeEmpty()
    for p, _ in parts:
        b.join(p.computeTightBounds())
    diag = (b.width() ** 2 + b.height() ** 2) ** 0.5 / max(b.width(), b.height())
    (PUBLIC / "icon-maskable-512.png").write_bytes(png(parts, 512, 0.78 / diag))
    for name in ("favicon.svg", "favicon.ico", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"):
        print(PUBLIC / name, (PUBLIC / name).stat().st_size)


if __name__ == "__main__":
    main()
