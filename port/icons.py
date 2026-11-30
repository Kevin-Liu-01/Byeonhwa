"""Draw the site's icons from the logo, seal A (port/logo.py).

    python port/icons.py      # site/public/favicon.svg, favicon.ico, apple-touch-icon.png, icon-*.png

favicon.svg is the seal in the light or dark theme's red, its carving cut through to the tab;
favicon.ico holds it at 16 and 32 pixels. apple-touch-icon.png (180) and the web manifest's
icon-192.png and icon-512.png are the seal to their edges on the paper colour, because a
home screen fills no transparency. icon-maskable-512.png is the seal on paper inside the
middle 80% that a launcher's mask never cuts.
"""

from __future__ import annotations

import struct
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402

from logo import seal  # noqa: E402
from seal import compact_d, pasted  # noqa: E402
from testset import ROOT  # noqa: E402

PUBLIC = ROOT / "site/public"
# the site's tokens: light and dark
COLORS = {"cut": ("#d92d20", "#ff5246"), "paper": ("#f1f2ef", "#0e0f10")}
PAPER = COLORS["paper"][0]


def mark() -> list[tuple[skia.Path, str]]:
    """The mark as paths, y up, each with its colour's token name: seal A, even-odd."""
    return [(seal("a")[0], "cut")]


def fit(parts, side: float, fill: float) -> tuple[float, float, float]:
    """Scale and offset that set the mark's ink box in a square of `side`, its longer edge
    `fill` of the side, centred."""
    b = skia.Rect.MakeEmpty()
    for p, _ in parts:
        b.join(p.computeTightBounds())
    k = side * fill / max(b.width(), b.height())
    return k, side / 2 - b.centerX() * k, side / 2 + b.centerY() * k


def svg(parts) -> str:
    """The mark on no ground, in the theme's colours, to the edges of the seal's box, in
    the compact data the page draws (half units)."""
    _, W, H = seal("a")
    style = "".join(f".{n}{{fill:{c[0]}}}" for n, c in COLORS.items())
    dark = "".join(f".{n}{{fill:{c[1]}}}" for n, c in COLORS.items())
    paths = "".join(f'<path class="{role}" fill-rule="evenodd" d="{compact_d(p)}"/>' for p, role in parts)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {-2 * H:g} {2 * W:g} {2 * H:g}">'
            f"<style>{style}@media (prefers-color-scheme:dark){{{dark}}}</style>{paths}</svg>")


def png(parts, side: int, fill: float, ground: str | None = PAPER) -> bytes:
    """The mark in the light theme's colours, on the paper colour or on no ground. A seal
    drawn at 100 pixels or more is paste on paper (port/seal.py), as the page draws it large."""
    surf = skia.Surface(side, side)
    c = surf.getCanvas()
    c.clear(skia.Color(*bytes.fromhex(ground[1:])) if ground else skia.ColorTRANSPARENT)
    k, tx, ty = fit(parts, side, fill)

    def draw(cv):
        cv.translate(tx, ty)
        cv.scale(k, -k)
        for p, role in parts:
            cv.drawPath(p, skia.Paint(Color=skia.Color(*bytes.fromhex(COLORS[role][0][1:])), AntiAlias=True))

    if side * fill >= 100:
        color = skia.Color(*bytes.fromhex(COLORS[parts[0][1]][0][1:]))
        c.drawImage(pasted(draw, side, side, side / 180, color), 0, 0)
    else:
        draw(c)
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
    # a launcher's mask keeps a circle of 80% of the side: the seal's square stays inside it
    (PUBLIC / "icon-maskable-512.png").write_bytes(png(parts, 512, 0.8 / 2**0.5))
    for name in ("favicon.svg", "favicon.ico", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png"):
        print(PUBLIC / name, (PUBLIC / name).stat().st_size)


if __name__ == "__main__":
    main()
