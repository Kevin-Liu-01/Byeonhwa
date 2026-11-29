"""One contact sheet per Latin input: its Latin line, the CJK test set drawn in its style,
and, for a Katagami member, Katagami CJK 1.8 as it is today.

    python port/sheet.py FONT [--katagami] [--out proofs/NAME.png]
"""

from __future__ import annotations

import json
import pickle
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import skia  # noqa: E402
import uharfbuzz as hb  # noqa: E402

from glyphs import Font  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from skeleton import strokes  # noqa: E402
from testset import HANGUL, HANZI, KANA, ROOT, SOURCE, SOURCE_WGHT, TEXT  # noqa: E402

KATAGAMI = ROOT.parent / "Katagami/fonts"
INK, PAPER, MUTED, RULE = 0xff121214, 0xfff7f6f2, 0xff8c8c8c, 0xffdcdad3
LATIN = "Hamburgefonstiv"
MIXED_CJK = "永国字のする한글"


def medians() -> dict:
    cache = ROOT / "build/medians.pkl"
    if cache.exists() and cache.stat().st_mtime > max(p.stat().st_mtime for p in (ROOT / "port").glob("*.py")
                                                         if p.name in ("skeleton.py", "testset.py")):
        return pickle.loads(cache.read_bytes())
    src = Font(SOURCE, SOURCE_WGHT)
    out = {ch: strokes(src, ch, 60) for ch in TEXT}
    cache.parent.mkdir(exist_ok=True)
    cache.write_bytes(pickle.dumps(out))
    return out


def label(c, text, x, y, size=26, color=MUTED, bold=False):
    tf = skia.Typeface("Helvetica Neue", skia.FontStyle.Bold() if bold else skia.FontStyle.Normal())
    c.drawString(text, x, y, skia.Font(tf, size), skia.Paint(Color=color, AntiAlias=True))


def shaped(font: Font, text: str):
    face = hb.Face(hb.Blob.from_file_path(font.path))
    hf = hb.Font(face)
    if font.variable:
        hf.set_variations({"wght": font.wght})
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(hf, buf, {})
    x = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        yield font.tt.getGlyphName(info.codepoint), x + pos.x_offset * font.k
        x += pos.x_advance * font.k


def put(c, path, x, base, size):
    c.save()
    c.translate(x, base)
    c.scale(size / 1000, -size / 1000)
    c.drawPath(path, skia.Paint(Color=INK, AntiAlias=True))
    c.restore()


def latin_line(c, font, text, x, base, size) -> float:
    end = x
    for name, gx in shaped(font, text):
        put(c, font.skpath(name), x + gx * size / 1000, base, size)
        end = x + (gx + font.advance(name)) * size / 1000
    return end


def cjk_row(c, paths, x, base, size, gap=1.1):
    for i, p in enumerate(paths):
        if p is not None:
            put(c, p, x + i * size * gap, base, size)


def katagami_cjk(ch: str):
    for member in (("KR",) if ch in HANGUL else ("SC", "JP")):
        f = Font(KATAGAMI / f"cjk/KatagamiCJK{member}[wght].ttf", 400)
        if f.glyph(ch):
            return f.skpath(f.glyph(ch))
    return None


def params_text(m: dict, s) -> list[str]:
    w = dict(s.widths)
    serif = lambda d: ("none" if not d else
                       f"reach {d['reach_left']:.2f}/{d['reach_right']:.2f}, depth {d['depth']:.2f}, tip {d['tip']:.2f}"
                       + (f", slope {d['slope_deg']:.0f}°" if d.get('slope_deg') else ""))
    return [
        f"stem {m['stem']:.0f} · bar {m['bar']:.0f} · contrast {m['contrast_straight']:.2f} (o {m['contrast_curve']:.2f})"
        f" · diagonals down-right {m['diag_down_right']:.0f}, down-left {m['diag_down_left']:.0f} · stress {m['stress_deg']:.0f}°",
        f"CJK widths: vertical {w[90.0]:.0f} · horizontal {w[0.0]:.0f} · down-right {s.width(m['diag_down_right_angle']):.0f}"
        f" · down-left {s.width(m['diag_down_left_angle']):.0f} · curves {s.curve[0]:.0f} to {s.curve[1]:.0f}  (em units)",
        f"terminal: c cut at {m.get('terminal_angle', 0):.0f}° · head serif: {serif(s.head)} · foot serif: {serif(s.foot)}"
        f" · beak {m.get('beak', 0):.2f} stems",
        f"corner radius {m['corner_radius']:.2f} stems · o superellipse {m['superellipse_upper']:.2f}/{m['superellipse_lower']:.2f}"
        f" so curve warp {s.square:+.2f} · dot {m['dot']} · face {s.sx:.3f} × {s.sy:.3f}"
        f" · x-height/cap {m['xheight_ratio']:.2f} · o w/h {m['o_width_ratio']:.2f}",
        f"hooks: j tail {m['j_tail_thick']:.2f} stems, cut {m.get('j_tail_angle', 0):.0f}° so tip {s.hook_tip:.2f} of the stroke"
        f" · dots: period {m['dot_size']:.2f} stems, {m['dot']}, so a teardrop {s.dot_width:.0f} units at its heavy end",
    ]


def sheet(font_path, out, katagami=False):
    target = Font(font_path, 400)
    src400 = Font(SOURCE, 400)
    m = measure(target)
    src_m = measure(src400)
    s = style_from(m, src_m, cjk_widths(src400))
    med = medians()
    ported = {ch: draw_glyph(med[ch], s) for ch in TEXT}
    W = 3000
    size, gap = 116, 1.1
    rows_h = [70, 300, 170, 170] + ([80, 170, 170] if katagami else []) + [200] + ([200] if katagami else []) + [90, 230]
    H = sum(rows_h) + 800
    surf = skia.Surface(W, H)
    c = surf.getCanvas()
    c.clear(PAPER)
    x0, y = 80, 70
    label(c, f"{m['font']} to CJK", x0, y, 40, INK, True)
    label(c, f"Latin at {('wght ' + format(target.wght, 'g')) if target.wght else 'Regular'}; CJK drawn from Noto Sans CJK SC stroke medians in its measured style",
          x0 + 900, y, 26)
    y += 290
    latin_line(c, target, LATIN, x0, y - 20, 250)
    y += 60
    label(c, "ported", x0, y - 12, 24)
    for row in (HANZI, KANA + HANGUL):
        y += 160
        cjk_row(c, [ported[ch] for ch in row], x0, y, size, gap)
    if katagami:
        y += 80
        c.drawLine(x0, y - 50, W - x0, y - 50, skia.Paint(Color=RULE, StrokeWidth=2))
        label(c, "Katagami CJK 1.8 today (IBM Plex Sans JP / KR and Frex Sans GB outlines)", x0, y - 12, 24)
        for row in (HANZI, KANA + HANGUL):
            y += 160
            cjk_row(c, [katagami_cjk(ch) for ch in row], x0, y, size, gap)
    y += 60
    c.drawLine(x0, y - 20, W - x0, y - 20, skia.Paint(Color=RULE, StrokeWidth=2))
    label(c, "mixed line, ported", x0, y + 16, 24)
    y += 170
    end = latin_line(c, target, LATIN + " ", x0, y, 130)
    cjk_row(c, [ported.get(ch) for ch in MIXED_CJK], end, y, 130, 1.0)
    if katagami:
        y += 30
        label(c, "mixed line, Katagami CJK 1.8 today", x0, y + 16, 24)
        y += 170
        end = latin_line(c, target, LATIN + " ", x0, y, 130)
        cjk_row(c, [katagami_cjk(ch) if ch.strip() else None for ch in MIXED_CJK], end, y, 130, 1.0)
    y += 70
    c.drawLine(x0, y - 20, W - x0, y - 20, skia.Paint(Color=RULE, StrokeWidth=2))
    for line in params_text(m, s):
        y += 40
        label(c, line, x0, y, 25, INK)
    y += 60
    label(c, "source medians (Noto Sans CJK SC, wght 400, for reference)", x0, y, 22)
    y += 90
    cjk_row(c, [src400.skpath(src400.glyph(ch)) for ch in TEXT], x0, y, 64, 1.08)
    img = surf.makeImageSnapshot().makeSubset(skia.IRect.MakeWH(W, min(H, int(y + 60))))
    img.save(str(out), skia.kPNG)
    (ROOT / "proofs" / (out.stem + ".json")).write_text(json.dumps(
        {"measured": m, "source_latin": src_m,
         "style": {k: v for k, v in s.__dict__.items() if k != "widths"} | {"widths": s.widths}},
        default=float, ensure_ascii=False, indent=1))
    return m, s


if __name__ == "__main__":
    args = sys.argv[1:]
    kat = "--katagami" in args
    args = [a for a in args if a != "--katagami"]
    out = None
    if "--out" in args:
        i = args.index("--out"); out = args[i + 1]; del args[i:i + 2]
    from pathlib import Path
    font = Path(args[0])
    out = Path(out) if out else ROOT / "proofs" / (font.name.split("[")[0].split(".")[0] + "-cjk.png")
    sheet(font, out, kat)
    print(out)
