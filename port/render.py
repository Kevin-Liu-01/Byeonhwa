"""Draw CJK glyphs from stroke medians in the style measured from a Latin font.

The rule for every detail is the same: keep how the CJK source pairs with its own Latin,
and change each detail by the ratio between the target Latin and the source's Latin.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace

import numpy as np
import skia

from skeleton import Stroke, rdp

CENTER = (500.0, 380.0)  # centre of the ideographic em box (-120 to 880)
STEP = 4.0  # resampling step along a median, em units


# ---- the style ---------------------------------------------------------------------------

@dataclass
class Style:
    name: str
    widths: list[tuple[float, float]]  # (line angle mod 180 in degrees, width), 0 and 180 included
    stem: float  # vertical stroke width: the unit for serifs and beaks
    head: dict | None  # l's head serif, in stems
    foot: dict | None  # l's foot serif, in stems
    beak: float  # E's arm beak, in stems; 0 for none
    corner: float  # radius at sharp corners, em units
    square: float  # tangent warp for curves; 0 keeps the source's curve tension
    dot_round: bool
    sx: float
    sy: float
    curve: tuple[float, float, float] = (0.0, 0.0, 0.0)  # o: width at the top, at the side, stress
    hook_tip: float = 0.26  # a falling hook's tip (竖钩, 横折钩, 弯钩), share of its stroke: j's tail
    hook_cut: float | None = None  # its cut, degrees from horizontal; None: square to the arm
    rise_tip: float = 0.26  # a rising hook's tip (斜钩, 卧钩, 竖弯钩): t's tail
    rise_cut: float | None = None
    dot_width: float = 93.0  # a dot inside a letter (点), heavy end, em units: the i's dot
    dot_round_punct: bool = True  # a punctuation dot (、): the period
    dot_width_punct: float = 93.0
    dot_taper: float = 0.45  # a dot's light end, in dot widths: the Latin's stroke contrast
    terminals: tuple = ()  # (out degrees, cut degrees or None, thickness share, ball or 0, key) per Latin terminal
    script_square: tuple = (("han", 1.0), ("hangul", 1.0), ("kana", 0.35), ("other", 0.35))  # share of the curve warp

    def width(self, angle: float) -> float:
        """Straight strokes: the measured stem, bar and diagonals, by line angle."""
        a = angle % 180.0
        xs, ws = zip(*self.widths)
        return float(np.interp(a, xs, ws))

    def curve_width(self, angle: float) -> float:
        """Curved strokes: the o's smooth change from its top to its side, about its stress."""
        top, side, stress = self.curve
        return top + (side - top) * math.sin(math.radians(angle - stress)) ** 2


def _warp(pts: np.ndarray, a: float, closed: bool = False, smooth: int = 9) -> np.ndarray:
    """Re-integrate a curve with its tangent angles pushed toward the axes (a > 0, squarer)
    or away from them (a < 0, rounder). The tangent angles are smoothed first, which also
    irons out the skeleton's pixel noise; the drift is spread along the curve so its ends
    (or, closed, its centre and size) stay where they were."""
    if len(pts) < 3:
        return pts
    d = np.diff(pts, axis=0)
    ds = np.hypot(d[:, 0], d[:, 1])
    th = np.unwrap(np.arctan2(d[:, 1], d[:, 0]))
    if smooth and len(th) > 2 * smooth:
        k = np.ones(2 * smooth + 1) / (2 * smooth + 1)
        if closed:
            th = np.convolve(np.concatenate([th[-smooth:] - (th[-1] - th[0] + (th[1] - th[0])), th,
                                             th[:smooth] + (th[-1] - th[0] + (th[1] - th[0]))]), k, "valid")
        else:
            pad = np.concatenate([np.full(smooth, th[0]), th, np.full(smooth, th[-1])])
            th = np.convolve(pad, k, "valid")
    g = th - a * np.sin(4 * th) / 4
    new = np.vstack([[0, 0], np.cumsum(np.stack([np.cos(g) * ds, np.sin(g) * ds], 1), 0)])
    share = np.concatenate([[0], np.cumsum(ds)]) / max(ds.sum(), 1e-9)
    if closed:
        new = new - share[:, None] * (new[-1] - new[0])
        c0, c1 = pts.mean(0), new.mean(0)
        r0 = np.sqrt(((pts - c0) ** 2).sum(1).mean()); r1 = np.sqrt(((new - c1) ** 2).sum(1).mean())
        return c0 + (new - c1) * (r0 / r1)
    new = new + pts[0]
    return new + share[:, None] * ((pts[-1] - pts[0]) - (new[-1] - new[0]) + (new[0] - pts[0]))


def _n_of_warp(a: float) -> float:
    t = np.linspace(0, math.pi / 2, 400)
    q = np.stack([np.cos(t), np.sin(t)], 1)
    w = _warp(q, a, smooth=0)
    # where the curve crosses y = x
    s = w[:, 1] - w[:, 0]
    i = int(np.nonzero(np.diff(np.sign(s)))[0][0])
    f = s[i] / (s[i] - s[i + 1])
    p = w[i] + f * (w[i + 1] - w[i])
    return -math.log(2) / math.log(p[0])


CAP_WEIGHT = 0.75  # the face's share taken from cap height; the rest from x-height

_A = np.linspace(-0.8, 0.95, 36)
_N = np.array([_n_of_warp(a) for a in _A])


def warp_for(n: float) -> float:
    return float(np.interp(n, _N, _A))


def style_from(m: dict, src: dict, cjk: dict) -> Style:
    """m: the target Latin's measures; src: the CJK source's Latin; cjk: the source's CJK widths."""
    wv = cjk["v"] * m["stem"] / src["stem"]
    wh = cjk["h"] * m["bar"] / src["bar"]
    wdl = cjk["dl"] * m["diag_down_left"] / src["diag_down_left"]
    wdr = cjk["dr"] * m["diag_down_right"] / src["diag_down_right"]
    widths = [(0.0, wh), (m["diag_down_left_angle"], wdl), (90.0, wv), (m["diag_down_right_angle"], wdr), (180.0, wh)]
    n_t = (m["superellipse_upper"] + m["superellipse_lower"]) / 2
    n_s = (src["superellipse_upper"] + src["superellipse_lower"]) / 2
    # the face: Noto pairs its CJK with its Latin; keep that pairing through the cap height
    # and x-height, three parts caps to one part x-height so a short x-height (Garamond's)
    # does not shrink the CJK, and narrow or widen it by the Latin's side bearings (o's)
    sy = CAP_WEIGHT * m["cap"] / src["cap"] + (1 - CAP_WEIGHT) * m["xheight"] / src["xheight"]
    sx = sy * (1 - m["o_sidebearings"]) / (1 - src["o_sidebearings"])
    terms = []
    for key, t in m["terminals"].items():
        ref = src["terminals"][key]
        ball = (t.get("ball") or 0.0) * wv  # a Latin ball, in stems, drawn at the CJK vertical's width
        terms.append((t["out"], t["cut"], min(1.0, max(0.4, t["thick"] / ref["thick"])), ball, key))
    return Style(
        name=m["font"], widths=widths, stem=wv,
        head=m["head"] if m["head"].get("serif") else None,
        foot=m["foot"] if m["foot"].get("serif") else None,
        beak=max(0.0, m.get("beak", 0.0)) if m["foot"].get("serif") else 0.0,
        corner=m["corner_radius"] * m["stem"],
        square=warp_for(n_t) - warp_for(n_s),
        sx=sx, sy=sy,
        curve=(cjk["h"] * m["o_top"] / src["o_top"], cjk["v"] * m["o_side"] / src["o_side"], m["stress_deg"]),
        hook_tip=cjk["hook_tip"] * m["j_tail_thick"] / src["j_tail_thick"],
        hook_cut=m.get("j_tail_angle"),
        rise_tip=cjk["hook_tip"] * m["t_tail_thick"] / src["t_tail_thick"],
        rise_cut=m.get("t_tail_angle"),
        dot_round=m.get("i_dot", m["dot"]) == "round",
        dot_width=cjk["dot_width"] * (m.get("i_dot_size", m["dot_size"]) * m["stem"])
        / (src.get("i_dot_size", src["dot_size"]) * src["stem"]),
        dot_round_punct=m["dot"] == "round",
        dot_width_punct=cjk["dot_width"] * (m["dot_size"] * m["stem"]) / (src["dot_size"] * src["stem"]),
        dot_taper=min(0.9, max(0.45, m["contrast_straight"])),
        terminals=tuple(terms))


# ---- geometry ----------------------------------------------------------------------------

def _turn(a, b) -> float:
    """Signed turn in degrees from direction a to direction b."""
    return math.degrees(math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]))


def _unit(v):
    n = math.hypot(*v)
    return np.asarray(v) / n if n > 1e-9 else np.array([1.0, 0.0])


def _snap(pts: np.ndarray, closed: bool, short: float) -> np.ndarray:
    """A skeleton cuts every corner with a short slanted segment: put the corner back where
    the two strokes' lines meet."""
    pts = [np.asarray(p, float) for p in pts]
    changed = True
    while changed and len(pts) >= 4:
        changed = False
        n = len(pts)
        rng = range(n) if closed else range(1, n - 2)
        for i in rng:
            a, b, c, d = (pts[(i + k) % n] for k in (-1, 0, 1, 2))
            if math.dist(b, c) > short:
                continue
            t1, t2 = _turn(b - a, c - b), _turn(c - b, d - c)
            if t1 * t2 > 0 and abs(t1) > 12 and abs(t2) > 12 and abs(t1 + t2) > 50:
                u, v = b - a, d - c
                den = u[0] * v[1] - u[1] * v[0]
                if abs(den) < 1e-9:
                    continue
                s = ((c[0] - a[0]) * v[1] - (c[1] - a[1]) * v[0]) / den
                x = a + s * u
                if math.dist(x, b) > 3 * short:
                    continue
                j = (i + 1) % n
                pts[i % n] = x
                del pts[j]
                changed = True
                break
    return np.array(pts)


def _split(pts: np.ndarray, closed: bool, corner_deg: float = 38.0, close: float = 30.0):
    """Split a median at its corners. Returns segments and the turn at the end of each."""
    n = len(pts)
    turns = []
    for i in range(n):
        if not closed and (i == 0 or i == n - 1):
            turns.append(0.0)
            continue
        a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
        turns.append(_turn(b - a, c - b))
    corners = [i for i in range(n) if abs(turns[i]) > corner_deg]
    # two corners closer than `close` are one corner: keep the sharper
    merged = []
    for i in corners:
        if merged and math.dist(pts[merged[-1]], pts[i]) < close:
            if abs(turns[i]) > abs(turns[merged[-1]]):
                merged[-1] = i
        else:
            merged.append(i)
    corners = merged
    if closed:
        if not corners:
            return [np.vstack([pts, pts[:1]])], [None], True
        pts = np.roll(pts, -corners[0], axis=0)
        turns = list(np.roll(turns, -corners[0]))
        corners = [c - corners[0] for c in corners] + [n]
        pts = np.vstack([pts, pts[:1]])
    else:
        corners = [0] + corners + [n - 1]
    segs, ends = [], []
    for a, b in zip(corners, corners[1:]):
        segs.append(pts[a:b + 1])
        ends.append(turns[b % n] if (closed or b < n - 1) else None)
    return segs, ends, False


def _catmull(v: np.ndarray, step: float = STEP, closed: bool = False) -> np.ndarray:
    """Centripetal Catmull-Rom through the vertices, resampled about every `step` units.
    Closed: v ends where it starts, and the curve runs through that point without a kink."""
    if len(v) == 2:
        L = math.dist(v[0], v[1])
        k = max(2, int(L / step) + 1)
        return np.linspace(v[0], v[1], k)
    P = np.vstack([v[-2], v, v[1]]) if closed else np.vstack([2 * v[0] - v[1], v, 2 * v[-1] - v[-2]])
    out = [v[0]]
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        t0 = 0.0
        t1 = t0 + max(math.dist(p0, p1), 1e-6) ** 0.5
        t2 = t1 + max(math.dist(p1, p2), 1e-6) ** 0.5
        t3 = t2 + max(math.dist(p2, p3), 1e-6) ** 0.5
        k = max(2, int(math.dist(p1, p2) / step) + 1)
        for t in np.linspace(t1, t2, k)[1:]:
            a1 = (t1 - t) / (t1 - t0) * p0 + (t - t0) / (t1 - t0) * p1
            a2 = (t2 - t) / (t2 - t1) * p1 + (t - t1) / (t2 - t1) * p2
            a3 = (t3 - t) / (t3 - t2) * p2 + (t - t2) / (t3 - t2) * p3
            b1 = (t2 - t) / (t2 - t0) * a1 + (t - t0) / (t2 - t0) * a2
            b2 = (t3 - t) / (t3 - t1) * a2 + (t - t1) / (t3 - t1) * a3
            out.append((t2 - t) / (t2 - t1) * b1 + (t - t1) / (t2 - t1) * b2)
    return np.array(out)


def _total_turn(c: np.ndarray) -> float:
    d = np.diff(c, axis=0)
    th = np.unwrap(np.arctan2(d[:, 1], d[:, 0]))
    return abs(math.degrees(th[-1] - th[0])) if len(th) > 1 else 0.0


def _poly(path: skia.Path, pts) -> None:
    pts = np.asarray(pts)
    x, y = pts[:, 0], pts[:, 1]
    if np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)) < 0:
        pts = pts[::-1]
    path.moveTo(*pts[0])
    for p in pts[1:]:
        path.lineTo(*p)
    path.close()


def _ribbon(path: skia.Path, c: np.ndarray, w: np.ndarray, closed: bool = False) -> None:
    """A stroke of varying width along a dense centre line, as positively wound quads. A
    closed line takes the same tangent on both sides of its seam, so the ring has no nick."""
    t = np.gradient(c, axis=0)
    if closed and len(c) > 2 and np.allclose(c[0], c[-1]):
        t[0] = t[-1] = c[1] - c[-2]
    t /= np.maximum(np.hypot(t[:, 0], t[:, 1]), 1e-9)[:, None]
    nrm = np.stack([-t[:, 1], t[:, 0]], 1)
    L = c + nrm * (w[:, None] / 2)
    R = c - nrm * (w[:, None] / 2)
    for i in range(len(c) - 1):
        _poly(path, [L[i], L[i + 1], R[i + 1], R[i]])


def _serif(w, W, reach_l, reach_r, depth, tip, slope=0.0):
    """A serif in a local frame: a across the stroke (+ right), d into the stroke from its
    end. The outer end is `tip` thick and its edge climbs to `depth` at the stroke in a
    curve (a bracket); a slab has tip = depth and no curve."""
    L, R = w / 2 + reach_l * W, w / 2 + reach_r * W
    D, T = max(depth, tip) * W, tip * W
    def br(p, q, ctl):
        return [(1 - s) ** 2 * np.array(p) + 2 * (1 - s) * s * np.array(ctl) + s * s * np.array(q)
                for s in np.linspace(0, 1, 10)]
    pts = [(-L, 0.0), (R, 0.0)]
    pts += br((R, T), (w / 2, D), (w / 2, T)) if reach_r > 0.02 else [(w / 2, 0.0), (w / 2, D)]
    pts += br((-w / 2, D), (-L, T), (-w / 2, T)) if reach_l > 0.02 else [(-w / 2, D), (-w / 2, 0.0)]
    pts = np.array([np.asarray(p, float) for p in pts])
    if slope:
        pts[:, 1] += -pts[:, 0] * math.tan(math.radians(slope))
    return pts


def _to_world(local, P, u, across):
    return np.array([P + a * across - d * u for a, d in local])


def _cutter(P, u, angle_deg, R):
    """The region beyond a cut line through P at angle_deg, on the side u points to."""
    t = np.array([math.cos(math.radians(angle_deg)), math.sin(math.radians(angle_deg))])
    n = np.array([-t[1], t[0]])
    if np.dot(n, u) < 0:
        n = -n
    return [P - t * R, P + t * R, P + t * R + n * R, P - t * R + n * R]


def rdp_poly(poly: np.ndarray, tol: float) -> np.ndarray:
    """Thin a closed polygon's points to within `tol` units of its outline."""
    if len(poly) < 4:
        return poly
    return rdp(np.vstack([poly, poly[:1]]), tol)[:-1]


# ---- one glyph ---------------------------------------------------------------------------

def _end_kind(u, length, hook) -> str:
    ang = math.degrees(math.atan2(u[1], u[0]))
    if abs(u[1]) < math.sin(math.radians(25)):
        return "h_right" if u[0] > 0 else "h_left"
    if abs(u[0]) < math.sin(math.radians(25)):
        return "v_top" if u[1] > 0 else "v_bottom"
    if u[1] > 0:
        return "diag_top" if abs(ang - 90) < 60 and (u[0] < 0 or ang > 50) else "rise"
    return "tail" if u[0] < 0 else "leg"


def _at(q: np.ndarray, sl: np.ndarray, x: float) -> np.ndarray:
    """The point a length x along a polyline whose running lengths are sl."""
    return np.array([np.interp(x, sl, q[:, 0]), np.interp(x, sl, q[:, 1])])


def _find_hook(pts: np.ndarray, k: int):
    """A hook at end k: the stroke runs straight, then turns 60 degrees or more within its
    last stretch into a short arm. The skeleton rounds the turn off, so the corner is put
    back where the stem's line meets the arm's. Returns (the stem with the arm cut off,
    corner C, tip T, stem direction a toward C, and "wedge" or "taper") or None."""
    q = pts if k == 0 else pts[::-1]  # q[0] is the end
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
    L = sl[-1]
    if L < 450:
        return None
    T = q[0]
    b = _unit(T - _at(q, sl, 40.0))
    far0, far1 = min(320.0, 0.45 * L), min(480.0, 0.7 * L)
    a = _unit(_at(q, sl, far0) - _at(q, sl, far1))  # the stem, pointing toward the end
    total = _turn(a, b)
    # a hook turns back hard (竖钩, 横折钩, 斜钩, 卧钩): its stem runs down or sideways
    # into the turn and its arm points left or up; a 捺's foot or a kana sweep turns less
    if abs(total) < 78 or a[1] > 0.3 or not (b[0] < -0.3 or b[1] > 0.3):
        return None
    # an arm that points up (斜钩, 卧钩, 竖弯钩) leaves the right end of a stem moving right;
    # one that points left (竖钩, 横折钩, 弯钩) leaves a stem coming down, or (横钩) running
    # right. ㄴ's upright is neither.
    if _rising(b):
        if a[0] <= 0.2:
            return None
    elif not (b[0] < -0.5 and (a[1] < -0.5 or a[0] > 0.5)):
        return None
    # where the bend ends: walking in from the tip, the direction is back within a fifth
    # of the turn of the stem's
    xs = np.arange(40.0, far0, 8.0)
    dirs = [_unit(_at(q, sl, x - 8) - _at(q, sl, x + 8)) for x in xs]
    back = next((x for x, d in zip(xs, dirs) if abs(_turn(a, d)) < 0.2 * abs(total)), None)
    if back is None:
        return None
    # the corner sits on the stem's line, as deep as the median goes along it
    p0 = _at(q, sl, back + 30.0)
    i = int(np.searchsorted(sl, back + 30.0))
    depth = max(float(np.dot(x - p0, a)) for x in q[:i + 1])
    C = p0 + a * depth
    arm = math.dist(C, T)
    if arm > 300 or arm > 0.9 * (L - back):
        return None
    bow = abs(_turn(_unit(_at(q, sl, back + 30) - _at(q, sl, back + 130)),
                    _unit(_at(q, sl, back + 230) - _at(q, sl, back + 330))))
    kind = _hook_class(a, _unit(T - C), bow, q[i:])
    if abs(total) >= 140:  # a U-turn (斜钩) may leave a bowed stem; it tapers along its curve
        return (pts, C, T, a, "taper", kind) if bow <= 50 else None
    # a turn under 140 degrees is a hook only when it is abrupt, off a straight stem: the
    # stem resumes within a fifth of the arm's length past the arm (1.04 to 1.13 on the
    # test set's hooks), where a kana's sweep turns over a long stretch (1.31 to 1.71)
    if bow > 22 or back > 1.2 * arm:
        return None
    return stem_cut(q, C, i, k), C, T, a, "wedge", kind


def _rising(b) -> bool:
    """The arm points up rather than back to the left."""
    return b[0] >= -0.5 and b[1] > 0.5


def _hook_class(a, b, bow, rest) -> str:
    """Name the hook by its stem and arm: the arm rises (斜钩, 卧钩, 竖弯钩) or falls back
    left (竖钩, 弯钩, 横折钩)."""
    ang = math.degrees(math.atan2(a[1], a[0]))
    if _rising(b):
        if -75 <= ang <= -20:
            return "斜钩"
        return "卧钩" if bow > 10 else "竖弯钩"
    d = np.diff(rest, axis=0)
    th = np.unwrap(np.arctan2(d[:, 1], d[:, 0])) if len(d) > 1 else np.zeros(1)
    if np.max(np.abs(np.degrees(np.diff(th)))) > 60 if len(th) > 1 else False:
        return "横折钩"
    return "弯钩" if bow > 8 else "竖钩"


def stem_cut(q, C, i, k):
    """The median with its hook replaced by the corner, back in its own order."""
    stem = np.vstack([C, q[i:]])
    return stem[::-1] if k == 1 else stem


RISING = ("斜钩", "卧钩", "竖弯钩")


def _hook(C, T, a, w, s: Style, kind: str = "竖钩") -> np.ndarray:
    """A hook as a wedge: from the stem's outer corner (half a stroke past C) its underside
    runs to the tip; its top leaves the stem's inner edge a stroke above C and curves into
    the tip. The tip is cut like the Latin j's tail and as thick as it, scaled."""
    b = _unit(T - C)
    n = _unit(b - np.dot(b, a) * a)  # across the stem, toward the hook
    L = math.dist(C, T)
    h = 0.9 * w + 0.2 * L
    inner = C + n * (w / 2) - a * h
    outer = C + a * (w / 2) - n * (w / 2)
    edge = C - n * (w / 2)
    tip_share, tip_cut = (s.rise_tip, s.rise_cut) if kind in RISING else (s.hook_tip, s.hook_cut)
    tip = max(1.0, tip_share * w)
    cut = np.array([-b[1], b[0]])
    if tip_cut is not None:
        c = np.array([math.cos(math.radians(tip_cut)), math.sin(math.radians(tip_cut))])
        if abs(c[0] * b[1] - c[1] * b[0]) > math.sin(math.radians(35)):
            cut = c / abs(c[0] * b[1] - c[1] * b[0])
    t1, t2 = T + cut * tip / 2, T - cut * tip / 2
    top, bot = (t1, t2) if np.dot(t1 - T, -a) > np.dot(t2 - T, -a) else (t2, t1)
    ctl = (inner + top) / 2 + 0.25 * (C + n * (w / 2) - (inner + top) / 2)  # a shallow throat
    throat = [(1 - u) ** 2 * inner + 2 * (1 - u) * u * ctl + u * u * top for u in np.linspace(0, 1, 12)]
    return np.array(throat + [bot, outer, edge, edge - a * w])  # up the stem past a rounded corner


def _is_dot(st: Stroke, pts: np.ndarray, script: str = "han") -> bool:
    """A dot (点): a short straight stroke, touching at most one other. It falls to the right
    like 永's first stroke, or is too short to be anything else, or is 心's left dot: a steep
    hanzi stroke standing alone that falls left, too short for a 撇 and as wide as a stem in
    Noto's heavy master. Straight means the chord is at least 0.9 of the length, since
    thinning can curl a dot's ends."""
    ends = st.ends
    L = np.hypot(*np.diff(pts, axis=0).T).sum()
    if "junction" in ends or ends.count("joined") > 1 or L > 460 or (ends.count("joined") and L > 250):
        return False
    if L < 60:  # a lone dot (．・：)
        return True
    if np.hypot(*(pts[-1] - pts[0])) < 0.9 * L:
        return False
    top, low = (pts[0], pts[-1]) if pts[0][1] > pts[-1][1] else (pts[-1], pts[0])
    v = low - top
    slant = math.degrees(math.atan2(-v[1], abs(v[0])))  # below horizontal, 0 to 90
    if not 10 <= slant <= 80:
        return False
    if v[0] > 0 or L < 240:
        return True
    # falls left: 心's left dot, which Noto's heavy master keeps a stem wide (a 撇 thins to half)
    return script == "han" and slant >= 60 and ends == ["free", "free"] and L < 420 and st.heavy >= 0.6


DOT_LEN = 2.4  # the longest a dot is drawn, in dot widths (the Latin i dot's, scaled)


def _dot(pts: np.ndarray, s: Style, punct: bool = False) -> skia.Path:
    """A dot as a teardrop, drawn straight from end to end: light where the brush lands, as
    the Latin's contrast is (Garamond's taper, Katagami Sans's near even weight), and its
    lower end as heavy as the Latin dot and shaped like it, round or square."""
    if pts[0][1] < pts[-1][1]:
        pts = pts[::-1]  # top first: the heavy end is the lower one
    c = np.linspace(pts[0], pts[-1], 12)  # a dot is straight; the median's end curls are not
    D, rnd = (s.dot_width_punct, s.dot_round_punct) if punct else (s.dot_width, s.dot_round)
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
    L = sl[-1]
    if L > DOT_LEN * D:  # a long 点 (永's first stroke in SC) keeps a dot's length, centred
        keep = np.abs(sl - L / 2) <= DOT_LEN * D / 2
        c = np.vstack([_at(c, sl, L / 2 - DOT_LEN * D / 2), c[keep], _at(c, sl, L / 2 + DOT_LEN * D / 2)])
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
        L = sl[-1]
    u = _unit(c[-1] - c[-2])
    if rnd:  # the round end's centre sits half a dot inside the end
        keep = sl <= max(L - D / 2, L * 0.4)
        if keep.sum() < 2:  # a dot shorter than itself (．) is its round end alone
            path = skia.Path()
            path.addCircle(*((c[0] + c[-1]) / 2), D / 2)
            return path
        c = c[keep]; sl = sl[keep]
    w = np.interp(sl / max(sl[-1], 1e-9), [0, 0.7, 1], [s.dot_taper * D, D, D])
    path = skia.Path()
    path.setFillType(skia.PathFillType.kWinding)
    _ribbon(path, c, w)
    if rnd:
        path.addCircle(*c[-1], D / 2)
        path.addCircle(*c[0], s.dot_taper * D / 2)
    return skia.Simplify(path) or path


def _miter(Ca, ua, wa, Cb, ub, wb) -> np.ndarray:
    """The piece that fills a sharp corner: from the corner to the end of each segment's
    outer edge and out to where those edges meet, or straight across past a miter of
    three widths."""
    left = (ua[0] * ub[1] - ua[1] * ub[0]) < 0  # a right turn puts the outer side on the left
    na = np.array([-ua[1], ua[0]]) * (1 if left else -1)
    nb = np.array([-ub[1], ub[0]]) * (1 if left else -1)
    A, B = Ca + na * wa / 2, Cb + nb * wb / 2
    den = ua[0] * ub[1] - ua[1] * ub[0]
    C = (Ca + Cb) / 2
    if abs(den) > 1e-6:
        s_ = ((B - A)[0] * ub[1] - (B - A)[1] * ub[0]) / den
        M = A + ua * s_
        if s_ > 0 and math.dist(M, C) < 3 * max(wa, wb):
            return np.array([C, A, M, B])
    return np.array([C, A, B])


def _straighten(st: Stroke, reach: float) -> Stroke:
    """A median bends over its last stretch: into a junction toward the junction's centre,
    and at a free end toward one corner of the source's slanted cut. A joined end would then
    be cut across the stroke it meets, and a free end would be classed by the bend. Each end
    is put back on the line its stroke runs along before it. A free end is straightened only
    at a stroke's start, where that stroke ran straight and the bend is under 60 degrees:
    a finish keeps its tail (a 捺's flat foot), and hooks and kana curves keep their bends."""
    if st.closed or len(st.pts) < 3:
        return st
    pts = st.pts
    e0, e1 = pts[0], pts[-1]
    finish = 1 if e1[1] < e0[1] - 0.2 * reach else 0 if e0[1] < e1[1] - 0.2 * reach else (1 if e1[0] > e0[0] else 0)
    for k in (0, 1):
        q = pts if k == 0 else pts[::-1]
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
        if sl[-1] < 4.5 * reach:
            continue
        a, b = _at(q, sl, reach), _at(q, sl, 2.5 * reach)
        d = _unit(a - b)
        bend = abs(_turn(d, _unit(q[0] - a)))  # degrees
        if bend < (12 if st.ends[k] == "free" else 1):  # a joined end hides inside what it meets
            continue
        if st.ends[k] == "free" and (k == finish or bend > 60
                                     or abs(_turn(_unit(b - _at(q, sl, 4 * reach)), d)) > 8):
            continue
        q = np.vstack([a + d * reach, a, q[sl > reach]])
        pts = q if k == 0 else q[::-1]
    return replace(st, pts=pts) if pts is not st.pts else st


WOBBLE = 4.5  # face units: a segment whose median strays less than this from its chord is straight
JOIN_REACH = 45.0  # source units: about half of Noto's stem, past which a median's end bends


def _nearest_heading(P, medians) -> np.ndarray:
    """The direction of the median segment nearest to P."""
    best, head = math.inf, np.array([1.0, 0.0])
    for m in medians:
        for a, b in zip(m[:-1], m[1:]):
            ab = b - a
            t = np.clip(np.dot(P - a, ab) / max(np.dot(ab, ab), 1e-9), 0, 1)
            d = math.dist(P, a + ab * t)
            if d < best and np.hypot(*ab) > 1e-6:
                best, head = d, _unit(ab)
    return head


def _reach(strokes: list[Stroke], drawn: list[tuple], s: Style) -> dict[int, Stroke]:
    """Joined ends that stop short of the stroke they meet (a ring smoothed away from the
    stem that touched it), each run on along its line until it overlaps that stroke by a
    third of a stem. Returns the strokes that changed."""
    cx, cy = CENTER
    bodies = [d[0] for d in drawn]
    out = {}
    for i, st in enumerate(strokes):
        if st.closed or len(st.pts) < 2:
            continue
        pts = st.pts
        for k in (0, 1):
            if st.ends[k] == "free":
                continue
            P, nb = (pts[0], pts[1]) if k == 0 else (pts[-1], pts[-2])
            u = _unit(P - nb)
            face = lambda q: (cx + (q[0] - cx) * s.sx, cy + (q[1] - cy) * s.sy)
            others = [b for j, b in enumerate(bodies) if j != i]
            if any(b.contains(*face(P)) for b in others):
                continue
            step, gap = 2.0, None
            for t_ in np.arange(step, 1.5 * s.stem, step):
                if any(b.contains(*face(P + u * t_)) for b in others):
                    gap = t_
                    break
            if gap is None:
                continue
            E = P + u * (gap + s.stem / 3)
            pts = np.vstack([E, pts]) if k == 0 else np.vstack([pts, E])
        if pts is not st.pts:
            out[i] = replace(st, pts=pts)
    return out


def _corners(strokes: list[Stroke], drawn: list[tuple], s: Style) -> dict[int, skia.Path]:
    """Two joined ends that meet (子's 撇 and vertical) make a corner, as a 横折 does inside
    one stroke, and get the same miter: the outer edges run on until they meet. A free end
    is left out, since its own cut does not follow the miter. Returns, per stroke, the piece
    to add to its body."""
    cx, cy = CENTER
    bodies = [d[0] for d in drawn]
    ends = []
    for i, st in enumerate(strokes):
        if st.closed or len(st.pts) < 2:
            continue
        pts = np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in st.pts])
        for k in (0, 1):
            P, nb = (pts[0], pts[1]) if k == 0 else (pts[-1], pts[-2])
            ends.append((i, P, _unit(P - nb), st.ends[k] != "free"))  # u points out at the end

    def width(i, P, u):
        n = np.array([-u[1], u[0]])
        run = lambda v: next((t_ for t_ in np.arange(0, 300, 2.0) if not bodies[i].contains(*(P - u * 2 + v * t_))), 300)
        return run(n) + run(-n)

    out = {}
    for a in range(len(ends)):
        for b in range(a + 1, len(ends)):
            (i, Pi, ui, ji), (j, Pj, uj, jj) = ends[a], ends[b]
            if i == j or not (ji and jj) or math.dist(Pi, Pj) > 0.6 * s.stem:  # a free end's cap would spike
                continue
            turn = abs(_turn(ui, -uj))  # arriving along stroke i, leaving along stroke j
            if not 25 <= turn < 170:
                continue
            piece = skia.Path()
            _poly(piece, _miter(Pi, ui, width(i, Pi, ui), Pj, -uj, width(j, Pj, uj)))
            out[i] = _op(out[i], piece, skia.PathOp.kUnion_PathOp) if i in out else piece
    return out


def _joins(strokes: list[Stroke], drawn: list[tuple], s: Style) -> dict[int, dict]:
    """For each stroke, the joined ends where it leaves another stroke alongside it (within
    40 degrees, as 永's 捺 leaves the vertical) and sticks out of it, and the share of its
    width at which it must start to stay inside. A stroke that meets another across it
    keeps its width."""
    cx, cy = CENTER
    bodies = [d[0] for d in drawn]
    medians = [np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in st.pts]) for st in strokes]
    out = {}
    for i, st in enumerate(strokes):
        if st.closed or len(st.pts) < 2:
            continue
        pts = np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in st.pts])
        for k in (0, 1):
            if st.ends[k] == "free":
                continue
            P, nb = (pts[0], pts[1]) if k == 0 else (pts[-1], pts[-2])
            u = _unit(P - nb)
            P = P - u * 2  # just inside the stroke's own end
            hit = [j for j, b in enumerate(bodies) if j != i and b.contains(*P)]
            if not hit:
                continue
            tj = _nearest_heading(P, [medians[j] for j in hit])
            if abs(np.dot(u, tj)) < math.cos(math.radians(40)):
                continue  # it meets that stroke across it
            others = [bodies[j] for j in hit]
            n = np.array([-u[1], u[0]])

            def run(test, v):
                t = 0.0
                while t < 400 and test(P + v * t):
                    t += 2.0
                return t

            own = bodies[i].contains
            inside = lambda x: any(b.contains(*x) for b in others)
            r = min(1.0, *[(run(inside, v) + 2) / max(run(lambda x: own(*x), v), 1.0) for v in (n, -n)])
            if r < 0.95:
                out.setdefault(i, {})[k] = max(0.3, r)
    return out


def _op(a: skia.Path, b: skia.Path, op) -> skia.Path:
    """skia's boolean op. It can fail on near-degenerate input, so it is tried again with b
    moved by a hundredth of a unit, and a is kept as it was if that fails too."""
    for dx, dy in ((0.0, 0.0), (0.013, 0.007), (-0.011, 0.017)):
        bb = skia.Path(b)
        if dx:
            bb.offset(dx, dy)
        try:
            out = skia.Op(a, bb, op)
        except RuntimeError:
            continue
        if out is not None:
            return out
    return a


def _terminal(s: Style, u) -> tuple:
    """The Latin curved terminal that points the way this stroke end does."""
    ang = math.degrees(math.atan2(u[1], u[0]))
    return min(s.terminals, key=lambda t: abs((t[0] - ang + 180) % 360 - 180))


def draw_stroke(st: Stroke, s: Style, glyph_mid_y: float, script: str = "han",
                punct: bool = False, taper: dict | None = None) -> tuple[skia.Path, skia.Path, list[tuple]]:
    """One stroke: its body (with any round end or ball), its sharp parts (serifs, beaks
    and hook wedges, which corner rounding leaves alone) and what its ends became. `taper`
    maps a joined end to the share of its width it starts at (see _joins)."""
    cx, cy = CENTER
    pts = np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in st.pts])
    if st.kind == "dot" or (not st.closed and _is_dot(st, pts, script)):
        return _dot(pts, s, punct), skia.Path(), [(None, "dot")]
    square = s.square * dict(s.script_square).get(script, 1.0)
    hooks = {}
    if st.kind == "roof":  # 宀's 横钩: the bar's right end turns down-left into a wedge
        T = np.array([cx + (st.hook[0] - cx) * s.sx, cy + (st.hook[1] - cy) * s.sy])
        hooks[1] = (pts[-1], T, _unit(pts[-1] - pts[-2]), "wedge", "横钩")
    elif not st.closed:
        for k in (0, 1):
            if st.ends[k] == "free":
                found = _find_hook(pts, k)
                if found:
                    pts = found[0]
                    hooks[k] = found[1:]
    pts = _snap(pts, st.closed, short=0.75 * s.stem)
    segs, turns, loop = _split(pts, st.closed, close=0.45 * s.stem)
    if st.closed and not loop and len(segs) == 1:  # a ring (ㅇ, ゜) has no corner: close it smoothly
        v = segs[0]
        segs, turns, loop = [v if np.allclose(v[0], v[-1]) else np.vstack([v, v[:1]])], [None], True
    curves, bends = [], []
    for v in segs:
        if not loop and len(v) > 2:  # thinning leaves a straight stroke wobbling a few units
            ch = v[-1] - v[0]
            run = np.hypot(*np.diff(v, axis=0).T).sum()
            off = np.abs((v[:, 0] - v[0][0]) * ch[1] - (v[:, 1] - v[0][1]) * ch[0]) / max(np.hypot(*ch), 1e-9)
            if np.hypot(*ch) > 0.9 * run and off.max() < WOBBLE:  # a ring's chord is nothing
                v = np.linspace(v[0], v[-1], len(v))
        c = _catmull(v, closed=loop)
        bent = _total_turn(c) > 30 or loop
        if bent:
            c = _warp(c, square, closed=loop)
        curves.append(c)
        bends.append(_total_turn(c) > 60 or loop)
    length = sum(np.hypot(*np.diff(c, axis=0).T).sum() for c in curves)
    widths = []
    for c, bent in zip(curves, bends):
        d = np.gradient(c, axis=0)
        fn = s.curve_width if bent else s.width
        widths.append(np.array([fn(math.degrees(math.atan2(y, x))) for x, y in d]))
    kinds = []
    path = skia.Path()
    path.setFillType(skia.PathFillType.kWinding)
    # a U-turn hook thins along its own curve to the Latin j's tip
    for k, (C, T, a, mode, hk) in hooks.items():
        if mode != "taper":
            continue
        i = 0 if k == 0 else len(curves) - 1
        c = curves[i] if k == 0 else curves[i][::-1]
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
        ramp = np.interp(sl, [0, math.dist(C, T)], [s.rise_tip if hk in RISING else s.hook_tip, 1.0])
        widths[i] = widths[i] * (ramp if k == 0 else ramp[::-1])
    # a stroke that leaves another sideways (永's 捺 from the vertical) starts narrow enough
    # to stay inside it, and widens to full width over a stroke and a half
    for k, r in (taper or {}).items():
        i = 0 if k == 0 else len(curves) - 1
        c = curves[i] if k == 0 else curves[i][::-1]
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
        ramp = np.interp(sl, [0, 1.5 * s.stem], [r, 1.0])
        widths[i] = widths[i] * (ramp if k == 0 else ramp[::-1])
    # corners: each segment runs half the other's width past the corner, squaring it. A turn
    # past 100 degrees (横撇) gets a miter instead: the outer edges run on until they meet
    miters = []
    for i in range(len(curves) - 1):
        a, b = curves[i], curves[i + 1]
        ua, ub = _unit(a[-1] - a[-2]), _unit(b[1] - b[0])
        wa, wb = widths[i][-1], widths[i + 1][0]
        if abs(turns[i]) < 100:
            curves[i] = np.vstack([a, a[-1] + ua * wb / 2])
            widths[i] = np.append(widths[i], wa)
            curves[i + 1] = np.vstack([b[0] - ub * wa / 2, b])
            widths[i + 1] = np.insert(widths[i + 1], 0, wb)
        elif abs(turns[i]) < 170:
            miters.append(_miter(a[-1], ua, wa, b[0], ub, wb))
    if loop is False and st.closed and len(curves) > 1:
        a, b = curves[-1], curves[0]
        ua, ub = _unit(a[-1] - a[-2]), _unit(b[1] - b[0])
        curves[-1] = np.vstack([a, a[-1] + ua * widths[0][0] / 2]); widths[-1] = np.append(widths[-1], widths[-1][-1])
        curves[0] = np.vstack([b[0] - ub * widths[-1][-1] / 2, b]); widths[0] = np.insert(widths[0], 0, widths[0][0])
    # free ends. A Latin terminal finishes a stroke, so only the end a stroke finishes at
    # takes one: the lower end (the right one when both sit level), or the upper end of a
    # short straight stroke rising to the right (提), which is written upward
    cuts, extras = [], []
    finish = None
    if not st.closed:
        e0, e1 = curves[0][0], curves[-1][-1]
        chord = e1 - e0 if e1[0] >= e0[0] else e0 - e1  # left to right
        rise = math.degrees(math.atan2(chord[1], chord[0]))
        if length < 350 and 15 <= rise <= 60 and sum(_total_turn(c) for c in curves) < 15:
            finish = 1 if e1[1] > e0[1] else 0
        elif abs(e0[1] - e1[1]) < 0.2 * length:
            finish = 1 if e1[0] > e0[0] else 0
        else:
            finish = 1 if e1[1] < e0[1] else 0
        for k, which in ((0, 0), (1, -1)):
            if st.ends[k] != "free":
                continue
            c = curves[0] if k == 0 else curves[-1]
            w = (widths[0][0] if k == 0 else widths[-1][-1])
            P = c[0] if k == 0 else c[-1]
            u = _unit(c[0] - c[min(3, len(c) - 1)]) if k == 0 else _unit(c[-1] - c[max(-4, -len(c))])
            if k in hooks:
                C, T, a, mode, hk = hooks[k]
                kinds.append((k, hk))
                if mode == "wedge":
                    extras.append(("poly", _hook(C, T, a, w, s, hk)))
                continue
            near = c[: max(3, int(1.5 * s.stem / STEP))] if k == 0 else c[-max(3, int(1.5 * s.stem / STEP)):]
            kind = _end_kind(u, length, False)
            heading = u
            if kind in ("h_left", "h_right") and _total_turn(c) > 30:
                # a curve that flattens into its end (a 撇's tail, a 捺's foot) is classed by
                # where its whole last segment heads, not by its last few points
                heading = _unit(c[0] - c[-1]) if k == 0 else _unit(c[-1] - c[0])
                kind = _end_kind(heading, length, False)
            kinds.append((k, kind))
            # serifs and beaks go on straight strokes only, as Latin puts them on stems and
            # arms and leaves curves to their terminals; a stroke under three stems long
            # (a tick) gets none either
            plain = _total_turn(near) > 12 or length < 3 * s.stem
            angle = None  # cut line, degrees from horizontal; None keeps the square end
            serif = None
            across = np.array([u[1], -u[0]])
            if across[0] < -1e-6 or (abs(across[0]) <= 1e-6 and across[1] > 0):
                across = -across
            if kind in ("v_top", "v_bottom"):
                angle = 0.0
                spec = s.head if kind == "v_top" else s.foot
                if spec and not plain:
                    slope = spec.get("slope_deg", 0.0) if kind == "v_top" else 0.0
                    angle = slope
                    across_w = np.array([1.0, 0.0])
                    uu = np.array([0.0, 1.0 if kind == "v_top" else -1.0])
                    serif = _to_world(_serif(w, s.stem, spec["reach_left"], spec["reach_right"],
                                             spec["depth"], spec["tip"], slope if kind == "v_top" else 0.0),
                                      P, uu, across_w)
            elif kind in ("h_right", "h_left"):
                angle = 90.0
                if s.beak and kind == "h_right" and not plain and k == finish:  # E's beak ends its arm
                    down = P[1] > glyph_mid_y  # E: the top arm's beak points down, the bottom's up
                    acr = np.array([0.0, -1.0 if down else 1.0])
                    uu = np.array([1.0, 0.0])
                    serif = _to_world(_serif(w, s.stem, 0.0, s.beak, s.foot["depth"], s.foot["tip"]), P, uu, acr)
                    kinds.append((k, "beak"))
            elif kind == "diag_top":
                angle = 0.0
            if k == finish and (kind in ("tail", "rise") or (plain and kind not in ("v_top", "v_bottom", "h_left", "h_right")
                                                             and _total_turn(near) > 12)):
                # a curved end takes the Latin terminal pointing its way: thinned to that
                # terminal's share of the source's, and cut at its angle or rounded off
                out_deg, cut, share, ball, key = _terminal(s, heading)
                kinds.append((k, "term:" + key[0]))
                ci = 0 if k == 0 else len(curves) - 1
                cc = curves[ci] if k == 0 else curves[ci][::-1]
                sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(cc, axis=0).T))])
                ramp = np.interp(sl, [0, 1.5 * s.stem], [share, 1.0])
                widths[ci] = widths[ci] * (ramp if k == 0 else ramp[::-1])
                w = w * share
                serif = None
                if cut is None:  # a round end, or a ball whose far edge sits where the end's would
                    angle = None
                    r = max(w / 2, ball / 2)
                    extras.append(("circle", P + u * (w / 2 - r), r))
                else:
                    angle = cut
            elif kind == "leg":
                angle = 0.0
                steep = abs(math.degrees(math.atan2(u[1], u[0]))) > 120 or abs(u[1]) > math.sin(math.radians(30))
                if s.foot and steep and not plain:
                    wl = w / max(abs(u[1]), 0.3)
                    serif = _to_world(_serif(wl, s.stem, s.foot["reach_left"], s.foot["reach_right"],
                                             s.foot["depth"], s.foot["tip"]), P, np.array([0.0, -1.0]),
                                      np.array([1.0, 0.0]))
            if angle is not None:
                t = np.array([math.cos(math.radians(angle)), math.sin(math.radians(angle))])
                sin_ = abs(t[0] * u[1] - t[1] * u[0])
                if sin_ < math.sin(math.radians(25)):
                    angle = None
                else:
                    ext = w / 2 * abs(np.dot(t, u)) / sin_ + 2
                    if k == 0:
                        curves[0] = np.vstack([P + u * ext, curves[0]]); widths[0] = np.insert(widths[0], 0, w)
                    else:
                        curves[-1] = np.vstack([curves[-1], P + u * ext]); widths[-1] = np.append(widths[-1], w)
                    cuts.append(_cutter(P, u, angle, 3 * w))
            if serif is not None:
                extras.append(("poly", serif))
    for c, w in zip(curves, widths):
        _ribbon(path, c, w, closed=loop)
    for m in miters:
        _poly(path, m)
    path = skia.Simplify(path) or path
    for cut in cuts:
        cp = skia.Path()
        _poly(cp, cut)
        path = _op(path, cp, skia.PathOp.kDifference_PathOp)
    sharp = skia.Path()
    for e in extras:
        ep = skia.Path()
        if e[0] == "circle":
            ep.addCircle(e[1][0], e[1][1], e[2])
            path = _op(path, ep, skia.PathOp.kUnion_PathOp)
        else:
            _poly(ep, e[1])
            sharp = _op(sharp, ep, skia.PathOp.kUnion_PathOp)
    return path, sharp, kinds


def script_of(ch: str) -> str:
    cp = ord(ch)
    if 0x3040 <= cp <= 0x30FF or 0x31F0 <= cp <= 0x31FF:
        return "kana"
    if 0xAC00 <= cp <= 0xD7A3 or 0x1100 <= cp <= 0x11FF or 0x3130 <= cp <= 0x318F:
        return "hangul"
    if 0x0590 <= cp <= 0x0DFF or 0x0E00 <= cp <= 0x0E7F or 0x0600 <= cp <= 0x06FF or 0xFB1D <= cp <= 0xFEFF:
        return "other"  # Hebrew, Arabic, Indic and Thai: curves kept as kana keep theirs, no roofs
    return "han"


def is_punct(ch: str) -> bool:
    cp = ord(ch)
    return 0x3000 <= cp <= 0x303F or 0xFF00 <= cp <= 0xFF65


def _roofs(strokes: list[Stroke]) -> list[Stroke]:
    """Split 冖 and 宀's roof the way serif CJK draws it. Noto's sans roof is one stroke: a
    short leg up, the bar, a short leg down. A serif roof is a dot on the left and a bar
    whose right end turns down-left into a hook (横钩), as long as the leg it replaces."""
    out = []
    for st in strokes:
        p = rdp(st.pts, 8.0) if not st.closed and st.ends == ["free", "free"] else None
        if p is None or len(p) != 4:
            out.append(st)
            continue
        if p[0][0] > p[-1][0]:
            p = p[::-1]  # left leg first
        leg1, bar, leg2 = p[1] - p[0], p[2] - p[1], p[3] - p[2]
        legs = (abs(leg1[1]), abs(leg2[1]))
        if not (leg1[1] > 0 > leg2[1] and bar[0] > 2 * max(legs) and 60 <= min(legs) and max(legs) <= 300
                and abs(bar[1]) < 0.1 * bar[0] and abs(leg1[0]) < 0.3 * legs[0] and abs(leg2[0]) < 0.3 * legs[1]):
            out.append(st)
            continue
        out.append(Stroke(np.array([p[1], p[0]]), False, ["joined", "free"], kind="dot"))
        tip = p[3] - np.array([0.35 * legs[1], 0.0])
        out.append(Stroke(np.array([p[1], p[2]]), False, ["free", "free"], kind="roof", hook=tuple(tip)))
    return out


def face_advance(advance: float, s: Style) -> float:
    """A glyph's advance in the port. Full-width glyphs keep the em. Narrower ones (Noto sets
    Hangul at 920) keep their pairing of ink to advance through the face's width."""
    return 1000.0 if abs(advance - 1000) < 1 else advance * s.sx


def _drawn(strokes: list[Stroke], s: Style, ch: str) -> list[tuple[Stroke, tuple]]:
    """Each stroke with draw_stroke's (body, sharp parts, end kinds), its joined ends put
    back on their lines and, where one sticks out of the stroke it meets, tapered into it."""
    strokes = [_straighten(st, JOIN_REACH) for st in strokes]
    if s.foot and script_of(ch) == "han":
        strokes = _roofs(strokes)
    ys = np.vstack([st.pts for st in strokes])[:, 1]
    mid = CENTER[1] + ((ys.min() + ys.max()) / 2 - CENTER[1]) * s.sy
    script, punct = script_of(ch), is_punct(ch)
    drawn = [draw_stroke(st, s, mid, script, punct) for st in strokes]
    for i, st in _reach(strokes, drawn, s).items():
        strokes[i] = st
        drawn[i] = draw_stroke(st, s, mid, script, punct)
    for i, taper in _joins(strokes, drawn, s).items():
        drawn[i] = draw_stroke(strokes[i], s, mid, script, punct, taper)
    for i, piece in _corners(strokes, drawn, s).items():
        drawn[i] = (_op(drawn[i][0], piece, skia.PathOp.kUnion_PathOp),) + tuple(drawn[i][1:])
    return list(zip(strokes, drawn))


def glyph_parts(strokes: list[Stroke], s: Style, ch: str = "永") -> list[tuple[skia.Path, list[tuple], Stroke]]:
    """Each stroke of the glyph drawn on its own, in the em: its path, what its ends became
    as (end index, kind) pairs, and the stroke it was drawn from. A kind is an end kind, a
    hook class, "dot" (index None) or "term:" and the Latin letter a curved end takes."""
    return [(_op(body, sharp, skia.PathOp.kUnion_PathOp) if not sharp.isEmpty() else body, kinds, st)
            for st, (body, sharp, kinds) in _drawn(strokes, s, ch)]


def _union(paths: list[skia.Path]) -> skia.Path:
    """The union of the paths, one boolean op at a time. skia's OpBuilder takes a fast path
    for an all-union build that trusts each contour's direction, and on even-odd outlines
    (a simplified ring) it left an overlap empty, so it is not used."""
    out = skia.Path()
    for p in paths:
        out = _op(out, p, skia.PathOp.kUnion_PathOp) if not out.isEmpty() else (skia.Simplify(p) or p)
    return out


def draw_glyph(strokes: list[Stroke], s: Style, ch: str = "永", advance: float = 1000.0) -> skia.Path:
    """The ported glyph, placed in face_advance(advance, s); `advance` is the source's."""
    if abs(advance - 1000) >= 1:  # centre in the em, draw, then move into the narrower advance
        dx = (1000 - advance) / 2
        strokes = [replace(st, pts=st.pts + (dx, 0)) for st in strokes]
        out = draw_glyph(strokes, s, ch)
        out.offset((face_advance(advance, s) - 1000) / 2, 0)
        return out
    drawn = [d for _, d in _drawn(strokes, s, ch)]
    out = _union([body for body, _, _ in drawn])
    if s.corner > 0.5:  # round the bodies' corners, as Katagami Round's corner_radius does
        rounded = skia.Path()
        skia.CornerPathEffect.Make(s.corner).filterPath(rounded, out, skia.StrokeRec(skia.StrokeRec.kFill_InitStyle),
                                                        out.computeTightBounds())
        rounded.setFillType(out.getFillType())
        out = rounded
    sharp = [sp for _, sp, _ in drawn if not sp.isEmpty()]
    if sharp:  # serifs, beaks and hook tips stay as sharp as the Latin draws them
        out = _union([out] + sharp)
    return out
