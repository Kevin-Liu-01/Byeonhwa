"""Measure a Latin font's design details from its outlines.

    python port/measure.py FONT [--wght 400]

Every length is in units of a 1000-unit em unless its name says it is a ratio. The
letters measured: l and H for stems, H for the bar, o for curve contrast, stress and
curve tension, v for the two diagonals, c for the terminal cut, l for the head and foot
serifs, E for the beak on an arm, H, E and l for corners, the period for the dot, and
x, H, n and o for proportions and spacing.
"""

from __future__ import annotations

import json
import math
import sys

import numpy as np
import skia

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code
from glyphs import Font, area, bbox, ray, runs  # noqa: E402


def _nearest(rs, x):
    return min(rs, key=lambda r: abs((r[0] + r[1]) / 2 - x))


def _width(rs):
    return rs[1] - rs[0]


def stems(f: Font) -> dict:
    l = f.polys("l")
    x0, y0, x1, y1 = bbox(l)
    stem_l = _width(_nearest(runs(l, (y0 + y1) / 2), (x0 + x1) / 2))
    H = f.polys("H")
    hx0, _, hx1, cap = bbox(H)
    left = runs(H, cap * 0.25)[0]
    stem_H = _width(left)
    bar_runs = runs(H, (hx0 + hx1) / 2, "x")
    bar = _width(_nearest(bar_runs, cap / 2))
    return {"stem": round(stem_l, 1), "stem_cap": round(stem_H, 1), "bar": round(bar, 1),
            "contrast_straight": round(bar / stem_H, 3), "cap": round(cap, 1)}


def bowl(f: Font) -> dict:
    """o: curve contrast, stress and curve tension (superellipse exponent)."""
    o = f.polys("o")
    outer = max(o, key=lambda p: abs(area(p)))
    inner = [p for p in o if p is not outer]
    x0, y0, x1, y1 = bbox([outer])
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    side = np.mean([_width(r) for r in runs(o, cy)])
    tb = runs(o, cx, "x")
    top, bottom = _width(tb[-1]), _width(tb[0])
    # ring thickness along rays from the centre; fit a + b cos 2t + c sin 2t
    th, ts = [], []
    for deg in range(0, 360, 5):
        t = math.radians(deg)
        hits = ray(o, (cx, cy), (math.cos(t), math.sin(t)))
        if len(hits) >= 2:
            th.append(hits[1] - hits[0]); ts.append(t)
    ts, th = np.array(ts), np.array(th)
    A = np.stack([np.ones_like(ts), np.cos(2 * ts), np.sin(2 * ts)], 1)
    a, b, c = np.linalg.lstsq(A, th, rcond=None)[0]
    thick_dir = math.degrees(0.5 * math.atan2(c, b))  # direction of the thickest part
    stress = (thick_dir + 90) % 180 - 90  # thin axis tilt from vertical; + leans left at the top

    def exponent(poly, up):
        px0, py0, px1, py1 = bbox([poly])
        qx, qy = (px0 + px1) / 2, (py0 + py1) / 2
        ax, by = (px1 - px0) / 2, (py1 - py0) / 2
        ns = []
        for sx in (-1, 1):
            d = (sx * ax, (1 if up else -1) * by)
            s = ray([poly], (qx, qy), d)[0] / math.hypot(*d)
            ns.append(-math.log(2) / math.log(s))
        return float(np.mean(ns))

    out = {"o_side": round(side, 1), "o_top": round(top, 1), "o_bottom": round(bottom, 1),
           "contrast_curve": round(top / side, 3), "stress_deg": round(stress, 1),
           "o_width_ratio": round((x1 - x0) / (y1 - y0), 3),
           "superellipse_upper": round(exponent(outer, True), 3),
           "superellipse_lower": round(exponent(outer, False), 3)}
    if inner:
        cnt = max(inner, key=lambda p: abs(area(p)))
        out["counter_superellipse"] = round((exponent(cnt, True) + exponent(cnt, False)) / 2, 3)
    return out


def diagonals(f: Font, xh: float) -> dict:
    """v: perpendicular thickness of the down-right (left) and down-left (right) strokes."""
    v = f.polys("v")
    ya, yb = xh * 0.4, xh * 0.62
    ra, rb = runs(v, ya), runs(v, yb)
    if len(ra) != 2 or len(rb) != 2:
        return {}
    out = {}
    for i, key in ((0, "diag_down_right"), (1, "diag_down_left")):
        ca, cb = sum(ra[i]) / 2, sum(rb[i]) / 2
        ang = math.atan2(yb - ya, cb - ca)
        w = (_width(ra[i]) + _width(rb[i])) / 2 * abs(math.sin(ang))
        out[key] = round(w, 1)
        out[key + "_angle"] = round(math.degrees(ang), 1)
    return out


def terminal(f: Font, stem: float) -> dict:
    """c: the angle of the straight face that cuts its upper terminal, from horizontal."""
    pen = f.outline("c")
    x0, y0, x1, y1 = bbox(pen.polys)
    cx = (x0 + x1) / 2
    faces = []
    for a, b in pen.lines:
        mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        if mx > cx and math.dist(a, b) > 0.3 * stem and my > (y0 + y1) / 2:
            faces.append((my, a, b))
    if not faces:
        return {"terminal": "curved"}
    _, a, b = max(faces)
    ang = math.degrees(math.atan2(b[1] - a[1], b[0] - a[0]))
    ang = (ang + 90) % 180 - 90
    # thickness of the terminal: the face length projected across the stroke
    return {"terminal": "cut", "terminal_angle": round(ang, 1),
            "terminal_face": round(math.dist(a, b), 1)}


def _profile(polys, y_from, y_to, n=60):
    ys = np.linspace(y_from, y_to, n)
    return ys, [runs(polys, y) for y in ys]


def serifs(f: Font, stem: float, xh: float) -> dict:
    """l: the foot and head serifs as reach (stems past each side), depth and tip (stems)."""
    l = f.polys("l")
    x0, y0, x1, y1 = bbox(l)
    mid = _nearest(runs(l, (y0 + y1) / 2), (x0 + x1) / 2)
    out = {}
    for end, (ya, yb) in (("foot", (y0 + 1, y0 + 0.35 * xh)), ("head", (y1 - 1, y1 - 0.35 * xh))):
        ys, rs = _profile(l, ya, yb)
        near = [(_nearest(r, sum(mid) / 2) if r else None) for r in rs]
        widths = [(_width(n) if n else 0) for n in near]
        top = [n for n in near[:30] if n]
        first = (min(n[0] for n in top), max(n[1] for n in top))
        reach_l = (mid[0] - first[0]) / stem
        reach_r = (first[1] - mid[1]) / stem
        # a foot serif reaches both ways (an l's tail reaches one); a head serif may reach one
        if (min if end == "foot" else max)(reach_l, reach_r) < 0.2:
            out[end] = {"serif": False}
            continue
        imax = int(np.argmax(widths))
        depth = next((abs(y - ys[0]) for y, w in zip(ys[imax:], widths[imax:]) if w <= _width(mid) * 1.04),
                     abs(yb - ya))
        flat = next((abs(y - ys[0]) for y, w in zip(ys[imax:], widths[imax:]) if w < widths[imax] * 0.97), 0)
        # tip: height of the serif just inside its outer end, on the wider side
        if reach_l >= reach_r:
            tx = first[0] + 0.06 * (mid[0] - first[0])
        else:
            tx = first[1] - 0.06 * (first[1] - mid[1])
        tr = runs(l, tx, "x")
        tip_run = min(tr, key=lambda r: abs(r[0] - y0) if end == "foot" else abs(r[1] - y1)) if tr else (0, 0)
        tip = _width(tip_run)
        # slope of the serif's outer edge across the stem (a sloped head reads as a wedge)
        sa = runs(l, mid[0] + 0.1 * stem, "x"); sb = runs(l, mid[1] - 0.1 * stem, "x")
        if end == "head" and sa and sb:
            slope = math.degrees(math.atan2(max(r[1] for r in sb) - max(r[1] for r in sa), _width(mid) * 0.8))
        else:
            slope = 0.0
        out[end] = {"serif": True, "reach_left": round(reach_l, 3), "reach_right": round(reach_r, 3),
                    "depth": round(depth / stem, 3), "tip": round(tip / stem, 3),
                    "flat": round(flat / stem, 3), "slope_deg": round(slope, 1)}
    # the top of a sans l: its cut angle
    sa = runs(l, mid[0] + 0.1 * stem, "x"); sb = runs(l, mid[1] - 0.1 * stem, "x")
    if sa and sb:
        out["stem_top_deg"] = round(math.degrees(math.atan2(max(r[1] for r in sb) - max(r[1] for r in sa),
                                                             _width(mid) * 0.8)), 1)
    return out


def beak(f: Font, stem: float) -> dict:
    """E: how far the end of the top arm runs past the arm's thickness, in stems."""
    E = f.polys("E")
    x0, y0, x1, y1 = bbox(E)
    end = runs(E, x1 - 0.12 * stem, "x")
    mid = runs(E, x0 + 1.6 * stem + 0.3 * (x1 - x0 - 1.6 * stem), "x")
    if not end or not mid:
        return {}
    arm_end, arm = max(end, key=lambda r: r[1]), max(mid, key=lambda r: r[1])
    return {"arm": round(_width(arm), 1), "beak": round((_width(arm_end) - _width(arm)) / stem, 3)}


def corners(f: Font, stem: float) -> dict:
    """Radius at outer corners (H bottom left, E top left, l top right), in stems."""
    rs = []
    for ch, corner in (("H", (0, 0)), ("E", (0, 1)), ("l", (1, 1)), ("H", (1, 1))):
        ps = f.polys(ch, 48)
        b = bbox(ps)
        pt = np.array([b[2] if corner[0] else b[0], b[3] if corner[1] else b[1]])
        d = min(np.min(np.hypot(*(p - pt).T)) for p in ps)
        rs.append(d / (math.sqrt(2) - 1) / stem)
    # the smallest: a sloped head or a serif's tip can only make a corner look softer
    return {"corner_radius": round(float(min(rs)), 3), "corners_each": [round(r, 3) for r in rs]}


def dot(f: Font, stem: float) -> dict:
    ps = f.polys(".", 48)
    x0, y0, x1, y1 = bbox(ps)
    fill = abs(sum(area(p) for p in ps)) / ((x1 - x0) * (y1 - y0))
    return {"dot_fill": round(fill, 3), "dot_size": round((x1 - x0) / stem, 3),
            "dot": "square" if fill > 0.9 else "round"}


def proportions(f: Font, stem: float) -> dict:
    xh = bbox(f.polys("x"))[3]
    cap = bbox(f.polys("H"))[3]
    n = f.polys("n")
    nx0, _, nx1, _ = bbox(n)
    nr = runs(n, xh * 0.45)
    counter = nr[1][0] - nr[0][1] if len(nr) >= 2 else float("nan")
    adv_n = f.advance(f.glyph("n"))
    adv_o = f.advance(f.glyph("o"))
    o = bbox(f.polys("o"))
    lower = "abcdefghijklmnopqrstuvwxyz"
    mean_adv = np.mean([f.advance(f.glyph(c)) for c in lower])
    return {"xheight": round(xh, 1), "xheight_ratio": round(xh / cap, 3),
            "n_width_ratio": round((nx1 - nx0) / xh, 3),
            "n_sidebearings": round((adv_n - (nx1 - nx0)) / adv_n, 3),
            "o_sidebearings": round((adv_o - (o[2] - o[0])) / adv_o, 3),
            "counter_ratio": round(counter / stem, 3),
            "mean_lower_advance": round(float(mean_adv), 1)}


def measure(f: Font) -> dict:
    s = stems(f)
    p = proportions(f, s["stem"])
    out = {"font": f.family, "wght": f.wght}
    out.update(s)
    out.update(bowl(f))
    out.update(diagonals(f, p["xheight"]))
    out.update(terminal(f, s["stem"]))
    out.update(serifs(f, s["stem"], p["xheight"]))
    out.update(beak(f, s["stem_cap"]))
    out.update(corners(f, s["stem"]))
    out.update(dot(f, s["stem"]))
    out.update(j_tail(f, s["stem"]))
    out.update(t_tail(f, s["stem"]))
    out.update(i_dot(f, s["stem"]))
    out["terminals"] = terminals(f, s["stem"], out["o_top"])
    out.update(p)
    return out


def cjk_widths(f: Font) -> dict:
    """The CJK source's own stroke widths by direction: 王's stem and bars, 人's two strokes."""
    wang = f.polys("王")
    x0, _, x1, _ = bbox(wang)
    v = _width(_nearest(runs(wang, 300), (x0 + x1) / 2))
    h = float(np.mean([_width(r) for r in runs(wang, 0.3 * x0 + 0.7 * x1, "x")]))
    ren = f.polys("人")
    ya, yb = 120, 260
    ra, rb = runs(ren, ya), runs(ren, yb)
    out = {"v": round(v, 1), "h": round(h, 1)}
    # 亅 is a vertical hook alone: the thickness just inside its tip, in stems
    hook = f.polys("亅")
    hx0 = bbox(hook)[0]
    out["hook_tip"] = round(min(_width(r) for r in runs(hook, hx0 + 0.12 * v, "x")) / v, 3)
    # 丶 is a dot alone: its widest cut across its own axis, in em units
    dotp = f.polys("丶", 32)
    P = np.vstack(dotp)
    c = P.mean(0)
    axis = np.linalg.svd(P - c)[2]
    q = [(p - c) @ axis.T for p in dotp]
    out["dot_width"] = round(max(max((_width(r) for r in runs(q, t, "x")), default=0)
                                 for t in np.linspace(-300, 300, 241)), 1)
    for i, key in ((0, "dl"), (1, "dr")):
        ca, cb = sum(ra[i]) / 2, sum(rb[i]) / 2
        ang = math.atan2(yb - ya, cb - ca)
        out[key] = round((_width(ra[i]) + _width(rb[i])) / 2 * abs(math.sin(ang)), 1)
    return out


def j_tail(f: Font, stem: float) -> dict:
    """j: its tail is the Latin stroke a CJK vertical hook (竖钩) answers to. The thickness
    just inside the tail's end (stems) and, when the end is a straight cut, its angle."""
    pen = f.outline("j")
    polys = pen.polys
    x0, y0, x1, y1 = bbox(polys)
    tr = runs(polys, x0 + 0.12 * stem, "x")
    thick = min((_width(r) for r in tr), default=float("nan"))
    faces = [(min(a[0], b[0]), a, b) for a, b in pen.lines
             if max(a[1], b[1]) < 0.3 * (y1 + abs(y0)) + y0 and math.dist(a, b) > 0.3 * stem
             and min(a[0], b[0]) < x0 + 0.5 * stem]
    out = {"j_tail_thick": round(thick / stem, 3)}
    if faces:
        _, a, b = min(faces)
        ang = (math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) + 90) % 180 - 90
        out["j_tail_angle"] = round(ang, 1)
    return out


def t_tail(f: Font, stem: float) -> dict:
    """t: its foot turns right and up; the Latin stroke a rising CJK hook (斜钩, 卧钩)
    answers to. Thickness just inside the tail's end (stems) and its cut angle."""
    pen = f.outline("t")
    polys = pen.polys
    x0, y0, x1, y1 = bbox(polys)
    tr = runs(polys, x1 - 0.12 * stem, "x")
    low = min(tr, key=lambda r: r[0]) if tr else (0, 0)
    faces = [(max(a[0], b[0]), a, b) for a, b in pen.lines
             if max(a[0], b[0]) > x1 - 0.5 * stem and min(a[1], b[1]) < 0.35 * (y1 - y0) + y0
             and math.dist(a, b) > 0.3 * stem]
    out = {"t_tail_thick": round(_width(low) / stem, 3)}
    if faces:
        _, a, b = max(faces)
        out["t_tail_angle"] = round((math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])) + 90) % 180 - 90, 1)
    return out


def i_dot(f: Font, stem: float) -> dict:
    """i: its dot, the other Latin dot beside the period."""
    pen = f.outline("i", 48)
    xh = bbox(f.polys("x"))[3]
    dots = [p for p in pen.polys if p[:, 1].min() > 1.02 * xh]  # above the x-height: not a head serif
    if not dots:
        return {}
    x0, y0, x1, y1 = bbox(dots)
    fill = abs(sum(area(p) for p in dots)) / ((x1 - x0) * (y1 - y0))
    return {"i_dot_size": round((x1 - x0) / stem, 3), "i_dot_fill": round(fill, 3),
            "i_dot": "square" if fill > 0.9 else "round"}


# the curved terminals a CJK stroke end can borrow, each found near a corner of its letter's
# box: (letter, x share, y share)
TERMINALS = {"c_top": ("c", 1.0, 0.8), "c_bottom": ("c", 1.0, 0.2), "e_bottom": ("e", 1.0, 0.2),
             "s_top": ("s", 1.0, 0.8), "s_bottom": ("s", 0.0, 0.2), "a_top": ("a", 0.0, 0.85),
             "r_arm": ("r", 1.0, 0.85)}


def _seg_dist(P: np.ndarray, polys) -> np.ndarray:
    """Distance from each point to the nearest outline edge."""
    best = np.full(len(P), np.inf)
    for p in polys:
        ab = np.roll(p, -1, axis=0) - p
        L2 = np.maximum((ab ** 2).sum(1), 1e-12)
        t = np.clip(((P[:, None, :] - p[None]) * ab[None]).sum(2) / L2[None], 0, 1)
        d = P[:, None, :] - (p[None] + t[..., None] * ab[None])
        best = np.minimum(best, np.hypot(d[..., 0], d[..., 1]).min(1))
    return best


def _end_circle(polys, target, out_dir, stem: float) -> float:
    """The diameter of the largest circle inside the letter that reaches the terminal's tip:
    a ball's size, or the stroke's own width where it ends in a taper or a cut."""
    pts = np.vstack(polys)
    near = pts[np.hypot(*(pts - target).T) < 1.6 * stem]
    if not len(near):
        return 0.0
    tip = near[np.argmax(near @ out_dir)]
    path = skia.Path()
    for poly in polys:
        path.moveTo(*poly[0])
        for q in poly[1:]:
            path.lineTo(*q)
        path.close()
    g = np.mgrid[-stem:stem:3, -stem:stem:3].reshape(2, -1).T + tip
    g = g[np.hypot(*(g - tip).T) <= 0.8 * stem]
    g = g[[path.contains(*q) for q in g]]
    if not len(g):
        return 0.0
    r = _seg_dist(g, polys)
    reach = np.hypot(*(g - tip).T) <= r + 0.12 * stem
    return float(2 * np.max(np.where(reach, r, 0.0)))


BALL = 1.6  # a curved end this many hairlines wide (o's top) and at least 0.7 stems is a ball


def terminals(f: Font, stem: float, hairline: float) -> dict:
    """For each curved terminal: the direction it points out of its letter, the angle of
    its cut (None when it ends in a curve: a ball or a teardrop), its thickness in stems,
    and for a curved end, the ball's diameter in stems (None when it tapers instead)."""
    out = {}
    for key, (ch, sx, sy) in TERMINALS.items():
        pen = f.outline(ch)
        x0, y0, x1, y1 = bbox(pen.polys)
        target = np.array([x0 + sx * (x1 - x0), y0 + sy * (y1 - y0)])
        path = skia.Path()
        for poly in pen.polys:
            path.moveTo(*poly[0])
            for q in poly[1:]:
                path.lineTo(*q)
            path.close()
        faces = [(math.dist((np.array(a) + b) / 2, target), a, b) for a, b in pen.lines
                 if math.dist(a, b) > 0.3 * stem and math.dist((np.array(a) + b) / 2, target) < 1.6 * stem]
        if faces:
            _, a, b = min(faces)
            a, b = np.array(a), np.array(b)
            mid, t = (a + b) / 2, (b - a) / math.dist(a, b)
            n = np.array([-t[1], t[0]])
            if path.contains(*(mid + n * 3)):
                n = -n
            ang = (math.degrees(math.atan2(t[1], t[0])) + 90) % 180 - 90
            out[key] = {"out": round(math.degrees(math.atan2(n[1], n[0])), 1), "cut": round(ang, 1),
                        "thick": round(math.dist(a, b) / stem, 3)}
        else:
            # a curved end: point out from the letter's centre, thickness across the stroke there
            c = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
            n = (target - c) / max(np.hypot(*(target - c)), 1e-9)
            hits = ray(pen.polys, c, n)
            thick = (hits[-1] - hits[-2]) if len(hits) >= 2 else stem
            D = _end_circle(pen.polys, target, n, stem)
            ball = D / stem if D >= BALL * hairline and D >= 0.7 * stem else None
            out[key] = {"out": round(math.degrees(math.atan2(n[1], n[0])), 1), "cut": None,
                        "thick": round(thick / stem, 3), "ball": round(ball, 3) if ball else None}
    return out


if __name__ == "__main__":
    args = sys.argv[1:]
    wght = 400
    if "--wght" in args:
        i = args.index("--wght"); wght = float(args[i + 1]); del args[i:i + 2]
    for path in args:
        print(json.dumps(measure(Font(path, wght)), ensure_ascii=False, indent=1))
