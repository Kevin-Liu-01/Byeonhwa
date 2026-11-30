"""Draw the site's icons from the logo's seal (port/logo.py).

    python port/icons.py      # site/public/favicon.svg, favicon.ico, apple-touch-icon.png, icon-*.png

favicon.svg is the seal in the light or dark theme's red, with 写 cut through to the tab;
favicon.ico holds it at 16 and 32 pixels. apple-touch-icon.png (180) and the web
manifest's icon-192.png and icon-512.png are the seal to their edges, its 写 in the paper
colour, because a home screen fills no transparency. icon-maskable-512.png is all red with
写 inside the middle 80% that a launcher's mask never cuts.
"""

from __future__ import annotations

import struct
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402

from logo import kanji, seal  # noqa: E402
from site_data import svg_d  # noqa: E402
from testset import ROOT  # noqa: E402

PUBLIC = ROOT / "site/public"
# the site's tokens: light and dark
COLORS = {"cut": ("#d92d20", "#ff5246"), "paper": ("#f1f2ef", "#0e0f10")}
PAPER = COLORS["paper"][0]


def mark() -> list[tuple[skia.Path, str]]:
    """The mark as paths, y up, each with its colour's token name: the seal."""
    return [(seal(), "cut")]


def fit(parts, side: float, fill: float) -> tuple[float, float, float]:
    """Scale and offset that set the mark's ink box in a square of `side`, its longer edge
    `fill` of the side, centred."""
    b = skia.Rect.MakeEmpty()
    for p, _ in parts:
        b.join(p.computeTightBounds())
    k = side * fill / max(b.width(), b.height())
    return k, side / 2 - b.centerX() * k, side / 2 + b.centerY() * k


def svg(parts) -> str:
    """The mark on no ground, in the theme's colours, to the edges of its box."""
    k, tx, ty = fit(parts, 1000, 1)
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
    (PUBLIC / "favicon.ico").write_bytes(ico([(16, png(parts, 16, 1, None)), (32, png(parts, 32, 1, None))]))
    (PUBLIC / "apple-touch-icon.png").write_bytes(png(parts, 180, 1))
    for side in (192, 512):
        (PUBLIC / f"icon-{side}.png").write_bytes(png(parts, side, 1))
    # a launcher's mask keeps a circle of 80% of the side: 写's ink box's diagonal stays inside it
    g = [(kanji(), "paper")]
    b = g[0][0].computeTightBounds()
    diag = (b.width() ** 2 + b.height() ** 2) ** 0.5 / max(b.width(), b.height())
    (PUBLIC / "icon-maskable-512.png").write_bytes(png(g, 512, 0.78 / diag, COLORS["cut"][0]))
    for name in ("favicon.svg", "favicon.ico", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"):
        print(PUBLIC / name, (PUBLIC / name).stat().st_size)


if __name__ == "__main__":
    main()
