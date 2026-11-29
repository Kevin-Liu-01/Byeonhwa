"""Draw CJK glyphs from stroke medians in the style measured from a Latin font.

The rule for every detail is the same: keep how the CJK source pairs with its own Latin,
and change each detail by the ratio between the target Latin and the source's Latin.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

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
    terminals: tuple = ()  # (out degrees, cut degrees or None, thickness share) per Latin terminal
    script_square: tuple = (("han", 1.0), ("hangul", 1.0), ("kana", 0.35))  # share of the curve warp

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
        terms.append((t["out"], t["cut"], min(1.0, max(0.4, t["thick"] / ref["thick"]))))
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


def _ribbon(path: skia.Path, c: np.ndarray, w: np.ndarray) -> None:
    """A stroke of varying width along a dense centre line, as positively wound quads."""
    t = np.gradient(c, axis=0)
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
    return np.array(throat + [bot, outer, edge])


def _is_dot(st: Stroke, pts: np.ndarray) -> bool:
    """A dot (点): a short straight stroke, touching at most one other, that falls to the
    right like 永's first stroke, or any slanted stroke too short to be anything else."""
    ends = st.ends
    L = np.hypot(*np.diff(pts, axis=0).T).sum()
    if "junction" in ends or ends.count("joined") > 1 or L > 460 or (ends.count("joined") and L > 250):
        return False
    d = np.diff(pts, axis=0)
    th = np.unwrap(np.arctan2(d[:, 1], d[:, 0]))
    if len(th) > 1 and abs(math.degrees(th[-1] - th[0])) > 70:
        return False
    if L < 60:  # a lone dot (．・：)
        return True
    top, low = (pts[0], pts[-1]) if pts[0][1] > pts[-1][1] else (pts[-1], pts[0])
    v = low - top
    slant = math.degrees(math.atan2(-v[1], abs(v[0])))  # below horizontal, 0 to 90
    if not 10 <= slant <= 80:
        return False
    return v[0] > 0 or L < 240


def _dot(pts: np.ndarray, s: Style, punct: bool = False) -> skia.Path:
    """A dot as a teardrop: thin where the brush lands, its lower end as heavy as the Latin
    period and shaped like it, round or square."""
    if pts[0][1] < pts[-1][1]:
        pts = pts[::-1]  # top first: the heavy end is the lower one
    c = _catmull(pts)
    if len(c) < 3:
        c = np.linspace(pts[0], pts[-1], 8)
    D, rnd = (s.dot_width_punct, s.dot_round_punct) if punct else (s.dot_width, s.dot_round)
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
    L = sl[-1]
    u = _unit(c[-1] - c[-2])
    if rnd:  # the round end's centre sits half a dot inside the end
        keep = sl <= max(L - D / 2, L * 0.4)
        c = c[keep]; sl = sl[keep]
    w = np.interp(sl / max(sl[-1], 1e-9), [0, 0.7, 1], [0.45 * D, D, D])
    path = skia.Path()
    path.setFillType(skia.PathFillType.kWinding)
    _ribbon(path, c, w)
    if rnd:
        path.addCircle(*c[-1], D / 2)
        path.addCircle(*c[0], 0.45 * D / 2)
    return skia.Simplify(path) or path


def _terminal(s: Style, u) -> tuple:
    """The Latin curved terminal that points the way this stroke end does."""
    ang = math.degrees(math.atan2(u[1], u[0]))
    return min(s.terminals, key=lambda t: abs((t[0] - ang + 180) % 360 - 180))


def draw_stroke(st: Stroke, s: Style, glyph_mid_y: float, script: str = "han",
                punct: bool = False) -> tuple[skia.Path, list[str]]:
    cx, cy = CENTER
    pts = np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in st.pts])
    if not st.closed and _is_dot(st, pts):
        return _dot(pts, s, punct), ["dot"]
    square = s.square * dict(s.script_square).get(script, 1.0)
    hooks = {}
    if not st.closed:
        for k in (0, 1):
            if st.ends[k] == "free":
                found = _find_hook(pts, k)
                if found:
                    pts = found[0]
                    hooks[k] = found[1:]
    pts = _snap(pts, st.closed, short=0.75 * s.stem)
    segs, turns, loop = _split(pts, st.closed, close=0.45 * s.stem)
    curves, bends = [], []
    for v in segs:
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
    # corners: each segment runs half the other's width past the corner, squaring it
    for i in range(len(curves) - 1):
        a, b = curves[i], curves[i + 1]
        ua, ub = _unit(a[-1] - a[-2]), _unit(b[1] - b[0])
        wa, wb = widths[i][-1], widths[i + 1][0]
        if abs(turns[i]) < 100:
            curves[i] = np.vstack([a, a[-1] + ua * wb / 2])
            widths[i] = np.append(widths[i], wa)
            curves[i + 1] = np.vstack([b[0] - ub * wa / 2, b])
            widths[i + 1] = np.insert(widths[i + 1], 0, wb)
    if loop is False and st.closed and len(curves) > 1:
        a, b = curves[-1], curves[0]
        ua, ub = _unit(a[-1] - a[-2]), _unit(b[1] - b[0])
        curves[-1] = np.vstack([a, a[-1] + ua * widths[0][0] / 2]); widths[-1] = np.append(widths[-1], widths[-1][-1])
        curves[0] = np.vstack([b[0] - ub * widths[-1][-1] / 2, b]); widths[0] = np.insert(widths[0], 0, widths[0][0])
    # free ends
    cuts, extras = [], []
    if not st.closed:
        for k, which in ((0, 0), (1, -1)):
            if st.ends[k] != "free":
                continue
            c = curves[0] if k == 0 else curves[-1]
            w = (widths[0][0] if k == 0 else widths[-1][-1])
            P = c[0] if k == 0 else c[-1]
            u = _unit(c[0] - c[min(3, len(c) - 1)]) if k == 0 else _unit(c[-1] - c[max(-4, -len(c))])
            if k in hooks:
                C, T, a, mode, hk = hooks[k]
                kinds.append(hk)
                if mode == "wedge":
                    extras.append(("poly", _hook(C, T, a, w, s, hk)))
                continue
            kind = _end_kind(u, length, False)
            kinds.append(kind)
            # serifs and beaks go on straight strokes only, as Latin puts them on stems and
            # arms and leaves curves to their terminals; a stroke under three stems long
            # (a tick) gets none either
            near = c[: max(3, int(1.5 * s.stem / STEP))] if k == 0 else c[-max(3, int(1.5 * s.stem / STEP)):]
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
                if s.beak and kind == "h_right" and not plain:
                    down = P[1] > glyph_mid_y  # E: the top arm's beak points down, the bottom's up
                    acr = np.array([0.0, -1.0 if down else 1.0])
                    uu = np.array([1.0, 0.0])
                    serif = _to_world(_serif(w, s.stem, 0.0, s.beak, s.foot["depth"], s.foot["tip"]), P, uu, acr)
            elif kind == "diag_top":
                angle = 0.0
            if kind in ("tail", "rise") or (plain and kind not in ("v_top", "v_bottom", "h_left", "h_right")
                                             and _total_turn(near) > 12):
                # a curved end takes the Latin terminal pointing its way: thinned to that
                # terminal's share of the source's, and cut at its angle or rounded off
                out_deg, cut, share = _terminal(s, u)
                ci = 0 if k == 0 else len(curves) - 1
                cc = curves[ci] if k == 0 else curves[ci][::-1]
                sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(cc, axis=0).T))])
                ramp = np.interp(sl, [0, 1.5 * s.stem], [share, 1.0])
                widths[ci] = widths[ci] * (ramp if k == 0 else ramp[::-1])
                w = w * share
                serif = None
                if cut is None:
                    angle = None
                    extras.append(("circle", P, w / 2))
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
        _ribbon(path, c, w)
    path = skia.Simplify(path) or path
    for cut in cuts:
        cp = skia.Path()
        _poly(cp, cut)
        path = skia.Op(path, cp, skia.PathOp.kDifference_PathOp) or path
    for e in extras:
        ep = skia.Path()
        if e[0] == "circle":
            ep.addCircle(e[1][0], e[1][1], e[2])
        else:
            _poly(ep, e[1])
        path = skia.Op(path, ep, skia.PathOp.kUnion_PathOp) or path
    return path, kinds


def script_of(ch: str) -> str:
    cp = ord(ch)
    if 0x3040 <= cp <= 0x30FF or 0x31F0 <= cp <= 0x31FF:
        return "kana"
    if 0xAC00 <= cp <= 0xD7A3 or 0x1100 <= cp <= 0x11FF or 0x3130 <= cp <= 0x318F:
        return "hangul"
    return "han"


def is_punct(ch: str) -> bool:
    cp = ord(ch)
    return 0x3000 <= cp <= 0x303F or 0xFF00 <= cp <= 0xFF65


def draw_glyph(strokes: list[Stroke], s: Style, ch: str = "永") -> skia.Path:
    ys = np.vstack([st.pts for st in strokes])[:, 1]
    mid = CENTER[1] + ((ys.min() + ys.max()) / 2 - CENTER[1]) * s.sy
    ops = skia.OpBuilder()
    script, punct = script_of(ch), is_punct(ch)
    for st in strokes:
        p, _ = draw_stroke(st, s, mid, script, punct)
        ops.add(skia.Simplify(p) or p, skia.PathOp.kUnion_PathOp)
    out = ops.resolve()
    if s.corner > 0.5:  # round every sharp vertex, as Katagami Round's corner_radius does
        rounded = skia.Path()
        skia.CornerPathEffect.Make(s.corner).filterPath(rounded, out, skia.StrokeRec(skia.StrokeRec.kFill_InitStyle),
                                                        out.computeTightBounds())
        rounded.setFillType(out.getFillType())
        out = rounded
    return out
