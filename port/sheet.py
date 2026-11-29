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
from render import draw_glyph, face_advance, style_from  # noqa: E402
from skeleton import HEAVY_WGHT, heavy_widths, strokes  # noqa: E402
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
    src, heavy = Font(SOURCE, SOURCE_WGHT), Font(SOURCE, HEAVY_WGHT)
    stem = cjk_widths(heavy)["v"]
    out = {ch: heavy_widths(heavy, ch, strokes(src, ch, 60), stem) for ch in TEXT}
    cache.parent.mkdir(exist_ok=True)
    cache.write_bytes(pickle.dumps(out))
    return out


def label(c, text, x, y, size=26, color=MUTED, bold=False) -> float:
    """Draw a label in Helvetica Neue, falling back to PingFang SC per character for the CJK
    stroke names. Neither face has every sign the labels use (PingFang lacks ° and ×), so
    the text is drawn in runs. Returns the x after the text."""
    style = skia.FontStyle.Bold() if bold else skia.FontStyle.Normal()
    faces = [skia.Font(skia.Typeface(f, style), size) for f in ("Helvetica Neue", "PingFang SC")]
    paint = skia.Paint(Color=color, AntiAlias=True)
    run, cur = "", None
    for ch in text + "\0":
        f = None if ch == "\0" else next((g for g in faces if g.getTypeface().unicharToGlyph(ord(ch))), faces[0])
        if f is not cur and run:
            c.drawString(run, x, y, cur, paint)
            x += cur.measureText(run)
            run = ""
        cur, run = f, run + ch if ch != "\0" else run
    return x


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


def cjk_row(c, paths, x, base, size, gap=1.1, advances=None):
    """Glyphs on a grid of `gap` ems, each centred in its cell by its advance."""
    for i, p in enumerate(paths):
        a = advances[i] if advances else 1000
        if p is not None:
            put(c, p, x + i * size * gap + (1000 - a) / 2 * size / 1000, base, size)


def cjk_run(c, paths, advances, x, base, size) -> float:
    """Glyphs set on their advances, as running text sets them; returns the x after them."""
    for p, a in zip(paths, advances):
        if p is not None:
            put(c, p, x, base, size)
        x += a * size / 1000
    return x


def katagami_cjk(ch: str):
    for member in (("KR",) if ch in HANGUL else ("SC", "JP")):
        f = Font(KATAGAMI / f"cjk/KatagamiCJK{member}[wght].ttf", 400)
        if f.glyph(ch):
            return f.skpath(f.glyph(ch))
    return None


def params_text(m: dict, s, hooks: dict) -> list[str]:
    w = dict(s.widths)
    serif = lambda d: ("none" if not d else
                       f"reach {d['reach_left']:.2f}/{d['reach_right']:.2f}, depth {d['depth']:.2f}, tip {d['tip']:.2f}"
                       + (f", slope {d['slope_deg']:.0f}°" if d.get('slope_deg') else ""))
    cut = lambda v: "curved" if v is None else f"{v:.0f}°"
    term = lambda t: (f"{t['cut']:.0f}°" if t["cut"] is not None else
                      f"ball {t['ball']:.2f}" if t.get("ball") else "taper")
    terms = " · ".join(f"{k.replace('_', ' ')} {term(t)}" for k, t in m["terminals"].items())
    return [
        f"stem {m['stem']:.0f} · bar {m['bar']:.0f} · contrast {m['contrast_straight']:.2f} (o {m['contrast_curve']:.2f})"
        f" · diagonals down-right {m['diag_down_right']:.0f}, down-left {m['diag_down_left']:.0f} · stress {m['stress_deg']:.0f}°",
        f"CJK widths: vertical {w[90.0]:.0f} · horizontal {w[0.0]:.0f} · down-right {s.width(m['diag_down_right_angle']):.0f}"
        f" · down-left {s.width(m['diag_down_left_angle']):.0f} · curves {s.curve[0]:.0f} to {s.curve[1]:.0f}  (em units)",
        f"head serif: {serif(s.head)} · foot serif: {serif(s.foot)} · beak {m.get('beak', 0):.2f} stems",
        f"curved terminals (each CJK end takes the one pointing its way): {terms}",
        f"corner radius {m['corner_radius']:.2f} stems · o superellipse {m['superellipse_upper']:.2f}/{m['superellipse_lower']:.2f}"
        f" so curve warp {s.square:+.2f} (kana {dict(s.script_square)['kana']:.2f} of it) · face {s.sx:.3f} × {s.sy:.3f}"
        f" from cap {m['cap']:.0f}, x-height {m['xheight']:.0f}, o side bearings {m['o_sidebearings']:.2f}",
        f"hooks: falling (j tail {m['j_tail_thick']:.2f} stems, cut {cut(m.get('j_tail_angle'))}) tip {s.hook_tip:.2f};"
        f" rising (t tail {m['t_tail_thick']:.2f}, cut {cut(m.get('t_tail_angle'))}) tip {s.rise_tip:.2f} of the stroke · found: "
        + ", ".join(f"{k} {v}" for k, v in hooks.items()),
        f"dots: i dot {m.get('i_dot', '?')} {m.get('i_dot_size', 0):.2f} stems so 点 {s.dot_width:.0f} units;"
        f" period {m['dot']} {m['dot_size']:.2f} stems so 、 {s.dot_width_punct:.0f} units",
    ]


def round1_path(polys) -> skia.Path:
    p = skia.Path()
    p.setFillType(skia.PathFillType.kEvenOdd)
    for poly in polys:
        if len(poly) > 2:
            p.moveTo(*poly[0])
            for q in poly[1:]:
                p.lineTo(*q)
            p.close()
    return p


def hook_census(med) -> dict:
    from render import _find_hook
    out = {}
    for sts in med.values():
        for st in sts:
            for k in (0, 1):
                if not st.closed and st.ends[k] == "free":
                    h = _find_hook(st.pts, k)
                    if h:
                        out[h[5]] = out.get(h[5], 0) + 1
    return out


def sheet(font_path, out, katagami=False):
    target = Font(font_path, 400)
    src400 = Font(SOURCE, 400)
    m = measure(target)
    src_m = measure(src400)
    s = style_from(m, src_m, cjk_widths(src400))
    med = medians()
    src_adv = {ch: src400.advance(src400.glyph(ch)) for ch in TEXT}
    ported = {ch: draw_glyph(med[ch], s, ch, src_adv[ch]) for ch in TEXT}
    adv = {ch: face_advance(src_adv[ch], s) for ch in TEXT}
    r1file = ROOT / "build/round1" / (out.stem.replace("-cjk", "") + ".pkl")
    round1 = {ch: round1_path(p) for ch, p in pickle.loads(r1file.read_bytes()).items()} if r1file.exists() else {}
    W, H = 3000, 4200
    size, gap = 116, 1.1
    surf = skia.Surface(W, H)
    c = surf.getCanvas()
    c.clear(PAPER)
    rule = lambda yy: c.drawLine(x0, yy, W - x0, yy, skia.Paint(Color=RULE, StrokeWidth=2))
    x0, y = 80, 70
    label(c, f"{m['font']} to CJK, round 2", x0, y, 40, INK, True)
    label(c, f"Latin at {('wght ' + format(target.wght, 'g')) if target.wght else 'Regular'}; CJK drawn from Noto Sans CJK SC stroke medians in its measured style",
          x0 + 1000, y, 26)
    y += 290
    latin_line(c, target, LATIN, x0, y - 20, 250)
    blocks = [("round 2", ported)]
    if round1:
        blocks.append(("round 1 (commit f6c4bcb)", round1))
    if katagami:
        blocks.append(("Katagami CJK 1.8 today (IBM Plex Sans JP / KR and Frex Sans GB outlines)",
                       {ch: katagami_cjk(ch) for ch in TEXT}))
    for title, glyphs in blocks:
        y += 60
        rule(y - 40)
        label(c, title, x0, y - 6, 24)
        for row in (HANZI, KANA + HANGUL):
            y += 160
            cjk_row(c, [glyphs.get(ch) for ch in row], x0, y, size, gap,
                    [adv[ch] for ch in row] if glyphs is ported else None)
    # 永 large: every version side by side
    y += 70
    rule(y - 40)
    big = 400
    y += big * 0.95
    versions = [("round 1", round1.get("永")), ("round 2", ported["永"])]
    if katagami:
        versions.append(("Katagami CJK today", katagami_cjk("永")))
    versions.append(("Noto Sans CJK SC (the source)", src400.skpath(src400.glyph("永"))))
    for i, (name, p) in enumerate(versions):
        xx = x0 + i * (big * 1.12)
        if p is not None:
            put(c, p, xx, y, big)
        label(c, name, xx, y + big * 0.12 + 40, 24)
    y += big * 0.12 + 80
    rule(y)
    label(c, "mixed line, round 2", x0, y + 36, 24)
    y += 190
    end = latin_line(c, target, LATIN + " ", x0, y, 130)
    cjk_run(c, [ported.get(ch) for ch in MIXED_CJK], [adv[ch] for ch in MIXED_CJK], end, y, 130)
    y += 70
    rule(y - 20)
    for line in params_text(m, s, hook_census(med)):
        y += 40
        label(c, line, x0, y, 25, INK)
    img = surf.makeImageSnapshot().makeSubset(skia.IRect.MakeWH(W, min(H, int(y + 60))))
    img.save(str(out), skia.kPNG)
    (ROOT / "proofs" / (out.stem + ".json")).write_text(json.dumps(
        {"measured": m, "source_latin": src_m,
         "style": {k: v for k, v in s.__dict__.items() if k != "widths"} | {"widths": s.widths}},
        default=lambda v: float(v) if hasattr(v, "__float__") else str(v), ensure_ascii=False, indent=1))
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
