"""Draw CJK glyphs from stroke medians in the style measured from a Latin font.

The rule for every detail is the same: keep how the CJK source pairs with its own Latin,
and change each detail by the ratio between the target Latin and the source's Latin.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace

import numpy as np
import skia

from glyphs import area, runs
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
    script_square: tuple = (("han", 1.0), ("hangul", 1.0), ("kana", 0.35), ("other", 0.0), ("latin", 1.0))  # share of the curve warp; other scripts keep the source's curves
    ming_ear: float = 1.0  # Ming's head ear past the stem, share of its reach; 0 draws none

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
            # a V sharper than 40 degrees inside keeps its cut: the lines meet far past it
            if t1 * t2 > 0 and abs(t1) > 12 and abs(t2) > 12 and 50 < abs(t1 + t2) <= 140:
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
    # where the source turns on a curve (か's bowl) rather than at a corner its skeleton
    # rounds, the stem's line runs on past the source's outer edge: the corner is held half
    # a source stroke from the median, so the hook's outer corner reaches no farther past
    # the source than half the port's own stroke
    foot = _foot(C, q)
    if math.dist(C, foot) > HOOK_CORNER * SOURCE_STEM:
        C = foot + (C - foot) * (HOOK_CORNER * SOURCE_STEM / math.dist(C, foot))
    return stem_cut(q, C, i, k), C, T, a, "wedge", kind


def _foot(P, line) -> np.ndarray:
    """The point of a polyline nearest to P."""
    best, foot = math.inf, np.asarray(line[0], float)
    for a, b in zip(line[:-1], line[1:]):
        ab = b - a
        t = np.clip(np.dot(P - a, ab) / max(np.dot(ab, ab), 1e-9), 0, 1)
        q = a + ab * t
        if math.dist(P, q) < best:
            best, foot = math.dist(P, q), q
    return foot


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
HOOK_THROAT = 0.5  # how far a hook's throat bows toward the stem's inner corner, from the chord
HOOK_ROOT = 0.9  # strokes: the highest a hook's throat leaves the stem, above its corner
HOOK_CORNER = 0.5  # source strokes: the farthest a hook's corner sits from the median


def _hook(C, T, a, w, s: Style, kind: str = "竖钩") -> np.ndarray:
    """A hook as a wedge: from the stem's outer corner, rounded about C, its underside runs
    to the tip; its top leaves the stem's inner edge up to HOOK_ROOT strokes above C and
    bows into the tip. The tip is cut like the Latin j's tail and as thick as it, scaled."""
    b = _unit(T - C)
    n = _unit(b - np.dot(b, a) * a)  # across the stem, toward the hook
    L = math.dist(C, T)
    h = min(0.9 * w + 0.2 * L, HOOK_ROOT * w)  # a long arm (月's) does not heap its root higher
    inner = C + n * (w / 2) - a * h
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
    ctl = (inner + top) / 2 + HOOK_THROAT * (C + n * (w / 2) - (inner + top) / 2)
    throat = [(1 - u) ** 2 * inner + 2 * (1 - u) * u * ctl + u * u * top for u in np.linspace(0, 1, 12)]
    # the outer corner turns on a quarter circle about C, as the source's does, so the
    # hook's root is as heavy as the source's and no heavier (月's 横折钩)
    arc = [C + (-n * math.cos(f) + a * math.sin(f)) * (w / 2) for f in np.linspace(math.pi / 2, 0, 7)]
    return np.array(throat + [bot] + arc + [edge - a * w])  # up the stem past the rounded corner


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


def _axis(pts: np.ndarray, n: int = 12) -> np.ndarray:
    """A dot is straight, along the line that best fits its median (the principal axis of
    points spaced evenly along it), from where its first end falls on that line to where
    its last does: a line from end to end would follow the median's end curls (心's left
    dot ends in a flick to the left) off the dot's middle."""
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
    if len(pts) < 3 or sl[-1] < 1e-6:
        return np.linspace(pts[0], pts[-1], n)
    q = np.array([_at(pts, sl, x) for x in np.linspace(0, sl[-1], 40)])
    m = q.mean(0)
    d = np.linalg.svd(q - m)[2][0]
    return np.linspace(m + d * np.dot(pts[0] - m, d), m + d * np.dot(pts[-1] - m, d), n)


def _dot(pts: np.ndarray, s: Style, punct: bool = False) -> skia.Path:
    """A dot as a teardrop, drawn straight from end to end: light where the brush lands, as
    the Latin's contrast is (Garamond's taper, Katagami Sans's near even weight), and its
    lower end as heavy as the Latin dot and shaped like it, round or square."""
    if pts[0][1] < pts[-1][1]:
        pts = pts[::-1]  # top first: the heavy end is the lower one
    c = _axis(pts)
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
        # and so does the light end's, so the dot ends where the source's does and does not
        # reach into the stroke above it (幺's dot in 糸)
        r0 = min(s.dot_taper * D / 2, 0.5 * sl[-1])
        c = np.vstack([_at(c, sl, r0), c[sl > r0]])
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
    w = np.interp(sl / max(sl[-1], 1e-9), [0, 0.7, 1], [s.dot_taper * D, D, D])
    path = skia.Path()
    path.setFillType(skia.PathFillType.kWinding)
    _ribbon(path, c, w)
    if rnd:
        path.addCircle(*c[-1], D / 2)
        path.addCircle(*c[0], s.dot_taper * D / 2)
    return skia.Simplify(path) or path


MITER = 0.75  # widths: an acute corner's miter is cut square to its point this far from the corner


def _miter(Ca, ua, wa, Cb, ub, wb) -> np.ndarray:
    """The piece that fills a sharp corner: from the corner to the end of each segment's
    outer edge and out to where those edges meet, or straight across past a miter of
    three widths. An acute corner (幺's foot, where two strokes meet at 25 degrees) would
    run out to a spike two widths long, which the source never draws: its point is cut
    square to the corner's bisector MITER widths from the corner, and half a width for a V
    sharper than 40 degrees inside, as Noto blunts it."""
    left = (ua[0] * ub[1] - ua[1] * ub[0]) < 0  # a right turn puts the outer side on the left
    na = np.array([-ua[1], ua[0]]) * (1 if left else -1)
    nb = np.array([-ub[1], ub[0]]) * (1 if left else -1)
    A, B = Ca + na * wa / 2, Cb + nb * wb / 2
    den = ua[0] * ub[1] - ua[1] * ub[0]
    C = (Ca + Cb) / 2
    if abs(den) > 1e-6:
        s_ = ((B - A)[0] * ub[1] - (B - A)[1] * ub[0]) / den
        M = A + ua * s_
        # a V sharper than 40 degrees inside (会's 厶) is cut half a stroke from its corner
        reach = (MITER if abs(_turn(ua, ub)) < 140 else 0.5) * max(wa, wb)
        if s_ > 0 and math.dist(M, C) < 3 * max(wa, wb):
            if math.dist(M, C) <= reach:
                return np.array([C, A, M, B])
            bis = _unit(M - C)
            depth = lambda q: float(np.dot(q - C, bis))
            if depth(A) < reach and depth(B) < reach:
                A2 = A + (M - A) * (reach - depth(A)) / (depth(M) - depth(A))
                B2 = B + (M - B) * (reach - depth(B)) / (depth(M) - depth(B))
                return np.array([C, A, A2, B2, B])
    return np.array([C, A, B])


SPUR_TIP = 0.25  # source stems: the longest a skeleton's spur into a turn's outer corner runs
SPUR_TURN = 150.0  # degrees: a median turning more than this at one vertex runs back on itself


def _despur(st: Stroke) -> Stroke:
    """Thinning runs a median into the outer corner of a turn and back (子's 横撇, 女's 撇点):
    it reverses there, over SPUR_TURN degrees, beside a segment under SPUR_TIP stems. Read
    as it stands, that corner turns 180 degrees, which no join draws, and the turn's outer
    corner is left open. The spur's tip goes, so the corner turns as the stroke does. A
    short segment at an end is a hook or a flick, and stays."""
    n = len(st.pts)
    if n < 4:
        return st
    pts = [np.asarray(p, float) for p in st.pts]
    short = SPUR_TIP * SOURCE_STEM
    changed = True
    while changed and len(pts) >= 4:
        changed = False
        n = len(pts)
        for i in range(n) if st.closed else range(1, n - 1):
            a, b, c = pts[i - 1], pts[i], pts[(i + 1) % n]
            if abs(_turn(b - a, c - b)) <= SPUR_TURN:
                continue
            ab, bc = math.dist(a, b), math.dist(b, c)
            if not st.closed and (ab < short and i - 1 == 0 or bc < short and i + 1 == n - 1):
                continue
            if min(ab, bc) < short:
                del pts[i]
                changed = True
                break
    return replace(st, pts=np.array(pts)) if len(pts) != len(st.pts) else st


def _straighten(st: Stroke, reach: float, long_joins: bool = False) -> Stroke:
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
        r = reach
        if long_joins and st.ends[k] != "free" and sl[-1] >= 4.5 * 1.6 * reach:
            # a long stroke bends into what it meets over more (你's vertical), where it ran
            # straight before the bend; 目's frame turns a corner within that stretch
            a, b = _at(q, sl, 1.6 * reach), _at(q, sl, 4 * reach)
            run = q[(sl > 1.6 * reach) & (sl < 4 * reach)]
            n = np.array([-(a - b)[1], (a - b)[0]]) / max(np.hypot(*(a - b)), 1e-9)
            if not len(run) or np.abs((run - b) @ n).max() < 2 * WOBBLE:
                r = 1.6 * reach
        a, b = _at(q, sl, r), _at(q, sl, 2.5 * r)
        d = _unit(a - b)
        bend = abs(_turn(d, _unit(q[0] - a)))  # degrees
        if bend < (12 if st.ends[k] == "free" else 1):  # a joined end hides inside what it meets
            continue
        if st.ends[k] == "free" and (k == finish or bend > 60
                                     or abs(_turn(_unit(b - _at(q, sl, 4 * reach)), d)) > 8):
            continue
        q = np.vstack([a + d * r, a, q[sl > r]])
        pts = q if k == 0 else q[::-1]
    return replace(st, pts=pts) if pts is not st.pts else st


FLATTEST = 40.0  # degrees: the least angle a cut end makes with its stroke
ENTRY_SPUR = 33.0  # degrees: a stroke's start turning less is the source's slanted entry cut; more, its own curl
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
            for t_ in np.arange(step, 0.75 * s.stem, step):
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


def _corners(strokes: list[Stroke], drawn: list[tuple], s: Style,
             source: skia.Path | None = None) -> dict[int, skia.Path]:
    """Two joined ends that meet (子's 撇 and vertical) make a corner, as a 横折 does inside
    one stroke, and get the same miter: the outer edges run on until they meet. A free end
    is left out, since its own cut does not follow the miter. With the source's outline, the
    miter stops where the source's ink does (Ζ's foot). Returns, per stroke, the piece to
    add to its body."""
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

    widest = max([w for _, w in s.widths] + [s.curve[0], s.curve[1]])

    def width(i, P, u):  # no stroke is wider than the style's widest: a run along a stroke is not its width
        n = np.array([-u[1], u[0]])
        run = lambda v: next((t_ for t_ in np.arange(0, 300, 2.0) if not bodies[i].contains(*(P - u * 2 + v * t_))), 300)
        return min(run(n) + run(-n), widest)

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
            wi, wj = width(i, Pi, ui), width(j, Pj, uj)
            _poly(piece, _miter(Pi, ui, wi, Pj, -uj, wj))
            edges_ = _ink_edge(source, Pi, ui, -uj, max(wi, wj)) if source is not None else []
            if edges_:
                piece = _op(piece, _beyond(Pi, edges_, max(wi, wj)), skia.PathOp.kDifference_PathOp)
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
    moved by a hundredth of a unit, then with a simplified and b moved by a tenth (М's
    point, where a miter meets its own segments), and a is kept as it was if all fail. A
    union that does not cover both its operands' bounds has failed too: skia can return b
    alone where b's edges run along a's (a serif of no reach on its stem's end)."""
    tries = [(a, 0.0, 0.0), (a, 0.013, 0.007), (a, -0.011, 0.017)]

    def covers(out):
        if op != skia.PathOp.kUnion_PathOp:
            return True
        o = out.computeTightBounds()
        return all(o.left() <= r.left() + 0.5 and o.top() <= r.top() + 0.5 and o.right() >= r.right() - 0.5
                   and o.bottom() >= r.bottom() - 0.5 for r in (a.computeTightBounds(), b.computeTightBounds())
                   if not r.isEmpty())
    simple = skia.Simplify(a)
    if simple is not None:
        tries += [(simple, 0.0, 0.0), (simple, 0.13, 0.07), (simple, -0.11, 0.17)]
    for aa, dx, dy in tries:
        bb = skia.Path(b)
        if dx:
            bb.offset(dx, dy)
        try:
            out = skia.Op(aa, bb, op)
        except RuntimeError:
            continue
        if out is not None and covers(out):
            return out
    # last, a rebuilt on an eighth-unit grid, which drops the slivers skia cannot order
    polys, fill = _source_polys(a)
    grid = skia.Path()
    grid.setFillType(fill)
    for q in polys:
        q = np.round(np.asarray(q) * 8) / 8
        q = q[np.r_[True, np.any(np.diff(q, axis=0) != 0, axis=1)]]
        if len(q) < 3:
            continue
        grid.moveTo(*q[0])
        for p in q[1:]:
            grid.lineTo(*p)
        grid.close()
    try:
        out = skia.Op(grid, b, op)
    except RuntimeError:
        out = None
    return out if out is not None and covers(out) else a


def _round_corner(source: skia.Path, P, ua, ub, turn: float) -> bool:
    """Whether the source rounds the corner its median turns at P. A turn under 60 degrees
    is a bend, drawn round. At a sharper turn a squared corner would reach out along the
    outer bisector to the stroke's half width over cos(turn / 2), and a round one only to
    the half width: the source rounds the corner when its ink stops short of halfway."""
    if abs(turn) < 60:
        return True
    side = 1.0 if turn > 0 else -1.0  # a left turn's outside is on the right: (u.y, -u.x)
    na, nb = side * np.array([ua[1], -ua[0]]), side * np.array([ub[1], -ub[0]])
    out = _unit(na + nb)
    P = np.asarray(P, float)

    def reach(d):  # how far the source's ink runs from P along d
        r = 0.0
        while r < 3 * SOURCE_STEM and source.contains(float(P[0] + d[0] * (r + 2)), float(P[1] + d[1] * (r + 2))):
            r += 2
        return r
    h = min(reach(na), reach(nb))
    q = P + out * h * (1 + 1 / max(math.cos(math.radians(abs(turn)) / 2), 0.3)) / 2
    return not source.contains(float(q[0]), float(q[1]))


def _landed(strokes: list[Stroke]) -> list[Stroke]:
    """A free end that stops on a stroke (its own, away from its end, or another's) meets
    that stroke: thinning leaves م's loop open where it closes on itself. Such an end is
    joined, and takes no terminal or serif."""
    out = []
    for i, st in enumerate(strokes):
        ends = list(st.ends)
        for k in (0, 1):
            if st.closed or ends[k] != "free" or len(st.pts) < 2:
                continue
            P = st.pts[0] if k == 0 else st.pts[-1]
            for j, other in enumerate(strokes):
                q = other.pts
                if j == i:
                    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
                    far = sl > 2 * SOURCE_STEM if k == 0 else sl < sl[-1] - 2 * SOURCE_STEM
                    q = q[far]
                if len(q) >= 2 and min(_segdist(P, q[m], q[m + 1]) for m in range(len(q) - 1)) < 0.5 * SOURCE_STEM:
                    ends[k] = "joined"
                    break
        out.append(replace(st, ends=ends) if ends != list(st.ends) else st)
    return out


def _segdist(P, A, B) -> float:
    d = B - A
    t = 0.0 if not d.any() else min(1.0, max(0.0, float(np.dot(P - A, d) / np.dot(d, d))))
    return float(np.hypot(*(A + t * d - P)))


def _corner_serif(s: Style, P, ua, ub, wa, wb, la, lb):
    """F's top left: where a letter's stem turns into a bar, the stem's serif runs on past
    the corner, away from the bar (Γ, П, в). A stem's head serif at a top corner, its foot
    serif at a bottom one; None where the corner is not a stem (2.5 stems long or more)
    meeting a bar (2 stems or more), as α's short tail is not."""
    axis = lambda u: abs(u[0]) < math.sin(math.radians(20))  # vertical
    level = lambda u: abs(u[1]) < math.sin(math.radians(20))
    if axis(ua) and level(ub):
        v, h, wv, wh, lv, lh = -ua, ub, wa, wb, la, lb  # v: from the corner along the stem; h: along the bar
    elif level(ua) and axis(ub):
        v, h, wv, wh, lv, lh = ub, -ua, wb, wa, lb, la
    else:
        return None
    if lv < 2.5 * s.stem or lh < 2 * s.stem:
        return None
    top = v[1] < 0  # the stem runs down from the corner
    spec = s.head if top else s.foot
    if not spec:
        return None
    reach = spec["reach_left"] if top else (spec["reach_left"] if h[0] > 0 else spec["reach_right"])
    left, right = (reach, 0.0) if h[0] > 0 else (0.0, reach)
    edge = np.asarray(P, float) + np.array([0.0, wh / 2 if top else -wh / 2])
    return _to_world(_serif(wv, s.stem, left, right, spec["depth"], spec["tip"]), edge,
                     np.array([0.0, 1.0 if top else -1.0]), np.array([1.0, 0.0]))


def _unbend_tail(pts: np.ndarray, k: int, reach: float) -> np.ndarray:
    """A free end whose last `reach` units bend more than 25 degrees off the stroke's line
    (thinning heads for the corner of А's slanted foot) runs on along that line instead,
    as far as the tail went."""
    q = pts if k == 1 else pts[::-1]
    j, arc = len(q) - 1, 0.0
    while j > 1 and arc + math.dist(q[j], q[j - 1]) <= reach:
        arc += math.dist(q[j], q[j - 1])
        j -= 1
    if j >= len(q) - 1:
        return pts
    d = _unit(q[j] - q[j - 1])
    t = q[-1] - q[j]
    if abs(_turn(d, t)) <= 25:
        return pts
    q = np.vstack([q[:j + 1], q[j] + d * max(float(np.dot(t, d)), 0.0)])
    return q if k == 1 else q[::-1]


def _ink_edge(source: skia.Path, P, ua, ub, w: float) -> list:
    """Where the source's ink stops beyond a sharp corner at P, along the axis nearest the
    corner's outer bisector and, for a corner that points aslant (Σ's foot), along the
    other axis too: [(axis, coordinate, sign)], axis 1 for y, nearest axis first. The
    median's corner can sit just past the ink (thinning runs И's to the baseline), so each
    edge is found from either side. Empty when no ink is near enough to measure."""
    out = _unit(np.asarray(ua, float) - np.asarray(ub, float))
    first = 1 if abs(out[1]) >= abs(out[0]) else 0
    axes = [first] + ([1 - first] if abs(out[1 - first]) > math.sin(math.radians(20)) else [])
    ink = lambda q: source.contains(float(q[0]), float(q[1]))
    found = []
    for axis in axes:
        sign = 1.0 if out[axis] > 0 else -1.0
        step = np.zeros(2)
        step[axis] = sign
        side = np.zeros(2)
        side[1 - axis] = 1.0
        edges = []
        for off in (0.0, -w / 4, w / 4):
            q = np.asarray(P, float) + side * off
            inside = ink(q)
            r = 0.0
            while r < 3 * SOURCE_STEM and ink(q + step * (r + 2) * (1 if inside else -1)) == inside:
                r += 2
            if r < 3 * SOURCE_STEM:
                edges.append(float(q[axis] + sign * (r if inside else -r)))
        if edges:
            found.append((axis, (max(edges) if sign > 0 else min(edges)), sign))
    return found


def _beyond(P, edges: list, w: float, reach=None) -> skia.Path:
    """The region past the source's ink edges (see _ink_edge) around a corner at P, as far
    as a miter of width w can reach. Across each edge it spans only the corner's own reach,
    the points `reach` (its miter) and half a stroke around P, so a stroke of the same
    glyph that passes beyond that edge further along (स's stem above its knot) is kept."""
    R = 4 * w
    pts = np.vstack([np.asarray(reach, float).reshape(-1, 2), np.asarray(P, float) + (w / 2, w / 2),
                     np.asarray(P, float) - (w / 2, w / 2)]) if reach is not None else None
    box = skia.Path()
    for axis, at, sign in edges:
        lo, hi = (P[1 - axis] - R, P[1 - axis] + R) if pts is None else (pts[:, 1 - axis].min() - 2, pts[:, 1 - axis].max() + 2)
        if axis == 1:
            box.addRect(skia.Rect.MakeLTRB(lo, min(at, at + sign * R), hi, max(at, at + sign * R)))
        else:
            box.addRect(skia.Rect.MakeLTRB(min(at, at + sign * R), lo, max(at, at + sign * R), hi))
    return box


def _crotch(Ca, ua, wa, Cb, ub, wb, edge):
    """A sharp corner's block up to where the source's ink stops: N's foot is solid from
    the baseline to where its diagonal leaves the stem. Cutting the two segments at that
    edge would otherwise leave a slit between their inner edges and a notch where a
    leaning end meets the edge. The block runs between the four edges' crossings of the
    ink edge and up to the inner edges' meeting. None where the miter does not reach the
    ink edge or the inner edges do not meet near the corner."""
    axis, at, sign = edge
    ua, ub = np.asarray(ua, float), np.asarray(ub, float)
    if abs(ua[axis]) < 1e-3 or abs(ub[axis]) < 1e-3:
        return None
    left = (ua[0] * ub[1] - ua[1] * ub[0]) < 0
    na = np.array([-ua[1], ua[0]]) * (1 if left else -1)
    nb = np.array([-ub[1], ub[0]]) * (1 if left else -1)
    den = ua[0] * ub[1] - ua[1] * ub[0]
    if abs(den) < 1e-6:
        return None

    def meet(A, B):
        s_ = ((B - A)[0] * ub[1] - (B - A)[1] * ub[0]) / den
        return A + ua * s_

    Ca, Cb = np.asarray(Ca, float), np.asarray(Cb, float)
    ai, ao, bi, bo = Ca - na * wa / 2, Ca + na * wa / 2, Cb - nb * wb / 2, Cb + nb * wb / 2
    inner, outer = meet(ai, bi), meet(ao, bo)
    if (outer[axis] - at) * sign <= 0 or (inner[axis] - at) * sign > 0:
        return None
    if math.dist(inner, Ca) > 4 * max(wa, wb):
        return None
    on = lambda A, u: A + u * ((at - A[axis]) / u[axis])
    pts = np.array([inner, on(ai, ua), on(ao, ua), on(bo, ub), on(bi, ub)])
    if np.abs(pts - Ca).max() > 4 * max(wa, wb):
        return None
    c = pts.mean(axis=0)
    return pts[np.argsort(np.arctan2(pts[:, 1] - c[1], pts[:, 0] - c[0]))]


def _stem_head(s: Style, P, edge, ua, ub, wa, wb, la, lb):
    """N's top left: where a stem meets a diagonal at the top, the stem's head serif runs
    out on the side away from the diagonal (И's top right, M's tops). A bottom corner is
    left flat, as N's and V's are."""
    axis, at, sign = edge
    if axis != 1 or sign < 0:
        return None
    upright = lambda u: abs(u[0]) < math.sin(math.radians(20))
    level = lambda u: abs(u[1]) < math.sin(math.radians(20))
    if upright(ua) and not upright(ub) and not level(ub):
        v, d, wv, lv = -np.asarray(ua), np.asarray(ub), wa, la
    elif upright(ub) and not upright(ua) and not level(ua):
        v, d, wv, lv = np.asarray(ub), -np.asarray(ua), wb, lb
    else:
        return None
    if v[1] > 0 or lv < 2.5 * s.stem or not s.head:
        return None
    reach = s.head["reach_left"]
    left, right = (reach, 0.0) if d[0] > 0 else (0.0, reach)
    return _to_world(_serif(wv, s.stem, left, right, s.head["depth"], s.head["tip"]),
                     np.array([float(P[0]), at]), np.array([0.0, 1.0]), np.array([1.0, 0.0]))


def _serif_reach(s: Style) -> float:
    """The input's longest serif or beak reach, in stems."""
    return max([s.beak] + [spec[k] for spec in (s.head, s.foot) if spec for k in ("reach_left", "reach_right")])


def _ground(others: skia.Path, stem: float, reach: float) -> skia.Path:
    """The ground a serif keeps clear of: other strokes grown by a fifth of a stem, and
    swept level and upright by `reach` (the input's longest serif reach) either way, so a
    serif that reaches past the middle of the gap beside its stroke (ㅔ's stems), or a beak
    past the middle of the gap under its bar (隹's bars), runs into it."""
    band = skia.Path()
    skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=0.4 * stem).getFillPath(others, band)
    out = _op(others, band, skia.PathOp.kUnion_PathOp)
    for d in np.linspace(-reach, reach, 5):
        for dx, dy in ((d, 0.0), (0.0, d)):
            if d:
                moved = skia.Path(others)
                moved.offset(float(dx), float(dy))
                out = _op(out, moved, skia.PathOp.kUnion_PathOp)
    return out


def _with_own(clear: skia.Path | None, curves: list, widths: list, k: int, P, stem: float,
              reach: float) -> skia.Path | None:
    """`clear` with the stroke's own body where it comes back near end k (ด's bowl, which
    ends beside its own stem's foot): the body more than three widths along the stroke
    from that end, where it lies nearer to the end than half its way along, as _ground
    reads it. Unchanged when there is no serif reach to keep clear."""
    if reach <= 0:
        return clear
    c, w = np.vstack(curves), np.concatenate(widths)
    if k == 1:
        c, w = c[::-1], w[::-1]
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
    far = (sl > 3 * w[0]) & (np.hypot(*(c - P).T) < 0.5 * sl)
    if far.sum() < 2 or (np.hypot(*(c[far] - P).T) - w[far] / 2).min() > w[0] + 2 * reach:
        return clear
    body = skia.Path()
    body.setFillType(skia.PathFillType.kWinding)
    _ribbon(body, c[far], w[far])
    own = _ground(skia.Simplify(body) or body, stem, reach)
    return own if clear is None or clear.isEmpty() else _op(clear, own, skia.PathOp.kUnion_PathOp)


def _clear_reach(clear: skia.Path | None, make, left: float, right: float) -> tuple[float, float]:
    """A serif's reach on each side, with a side dropped where it would run into `clear`:
    `make(left, right)` draws the serif with those reaches. A side is read alone, the serif
    with no reach taken away, so the stroke's own end does not count."""
    if clear is None or clear.isEmpty():
        return left, right
    bare = skia.Path()
    _poly(bare, make(0.0, 0.0))
    out = []
    for side in ((left, 0.0), (0.0, right)):
        if max(side) <= 0.02:
            out.append(0.0)
            continue
        half = skia.Path()
        _poly(half, make(*side))
        half = _op(half, bare, skia.PathOp.kDifference_PathOp)
        out.append(0.0 if not _op(half, clear, skia.PathOp.kIntersect_PathOp).isEmpty() else max(side))
    return out[0], out[1]


def _terminal(s: Style, u) -> tuple:
    """The Latin curved terminal that points the way this stroke end does."""
    ang = math.degrees(math.atan2(u[1], u[0]))
    return min(s.terminals, key=lambda t: abs((t[0] - ang + 180) % 360 - 180))


def draw_stroke(st: Stroke, s: Style, glyph_mid_y: float, script: str = "han",
                punct: bool = False, taper: dict | None = None,
                edge: dict | None = None, source: skia.Path | None = None,
                clear: skia.Path | None = None) -> tuple[skia.Path, skia.Path, list[tuple], skia.Path]:
    """One stroke: its body (with any round end or ball), its sharp parts (serifs, beaks
    and hook wedges, which corner rounding leaves alone), what its ends became, and its
    serifs and beaks alone (the Latin's own shapes, which closing jogs leaves alone). `taper`
    maps a joined end to the share of its width it starts at (see _joins); `edge` maps an
    end that joins the next letter to the x of the source's edge it meets (see _join_edges).
    With the source's outline, a corner the source rounds is rounded (other scripts). With
    `clear`, the ground the other strokes keep (see _drawn), each side of a serif that would
    reach into it goes, and so does a beak."""
    edge = edge or {}
    cx, cy = CENTER
    pts = np.array([(cx + (x - cx) * s.sx, cy + (y - cy) * s.sy) for x, y in st.pts])
    if st.kind == "dot" or (not st.closed and _is_dot(st, pts, script)):
        return _dot(pts, s, punct), skia.Path(), [(None, "dot")], skia.Path()
    square = s.square * dict(s.script_square).get(script, 1.0)
    hooks = {}
    if st.kind == "roof":  # 宀's 横钩: the bar's right end turns down-left into a wedge
        T = np.array([cx + (st.hook[0] - cx) * s.sx, cy + (st.hook[1] - cy) * s.sy])
        hooks[1] = (pts[-1], T, _unit(pts[-1] - pts[-2]), "wedge", "横钩")
    elif not st.closed and script not in ("other", "latin"):  # hooks are CJK strokes (竖钩, 斜钩); letters keep their curves
        for k in (0, 1):
            if st.ends[k] == "free":
                found = _find_hook(pts, k)
                if found:
                    pts = found[0]
                    hooks[k] = found[1:]
    # a stroke whose start (its upper end) turns as it starts, from 20 degrees within its first
    # stretch, curls there in the source (こ's lower stroke) or carries the spur of a slanted
    # entry cut: that start takes no entry serif or beak, in any script
    turned = set()
    if not st.closed and len(pts) >= 3:
        k = 0 if pts[0][1] >= pts[-1][1] else 1
        e, p1, p2 = (pts[0], pts[1], pts[2]) if k == 0 else (pts[-1], pts[-2], pts[-3])
        if (st.ends[k] == "free" and k not in hooks and math.dist(e, p1) < 0.6 * SOURCE_STEM
                and 20 <= abs(_turn(_unit(p1 - p2), _unit(e - p1))) < 75):
            turned.add(k)
    if not st.closed and script not in ("other", "latin"):
        # the same spur on a CJK stroke that sweeps down to the left (好's 撇, ん's foot, 세's
        # ㅅ): a last segment under 0.6 of a stem that turns 30 to 75 degrees further left,
        # toward the lower corner of the source's slanted cut. It is dropped, so the stroke
        # ends on its own line. A 捺's flat foot turns right and stays; a hook is found first.
        # A stroke's upper end, where the brush lands, turns too: under ENTRY_SPUR degrees it is
        # the same spur from the source's slanted entry (に's rising tick, cut aslant at its
        # top), and it runs on along its line instead, as far as the spur went; from there it
        # is the stroke's own curl (こ's lower stroke), which stays
        upper = 0 if pts[0][1] >= pts[-1][1] else 1
        for k in (0, 1):
            if st.ends[k] == "free" and k not in hooks and len(pts) >= 3:
                e, p1, p2 = (pts[0], pts[1], pts[2]) if k == 0 else (pts[-1], pts[-2], pts[-3])
                d, sp = _unit(p1 - p2), _unit(e - p1)
                short, turn = math.dist(e, p1) < 0.6 * SOURCE_STEM, abs(_turn(d, sp))
                if short and 30 < turn < 75 and d[0] < -0.2 and d[1] < -0.2 and sp[0] < 0 and abs(sp[1]) < abs(d[1]):
                    pts = pts[1:] if k == 0 else pts[:-1]
                elif short and k == upper and 20 < turn < ENTRY_SPUR:  # runs on along its line as far as the spur went
                    end = p1 + d * max(float(np.dot(e - p1, d)), 0.0)
                    pts = np.vstack([end, pts[1:]]) if k == 0 else np.vstack([pts[:-1], end])
    if not st.closed and script in ("other", "latin"):
        # thinning bends a slanted end cut (ส's tail) into a short spur: the stroke ends where
        # its line does, and the port's own terminal finishes it
        for k in (0, 1):
            if st.ends[k] == "free" and k not in edge and len(pts) >= 3:
                e, p1, p2 = (pts[0], pts[1], pts[2]) if k == 0 else (pts[-1], pts[-2], pts[-3])
                if math.dist(e, p1) < 0.9 * SOURCE_STEM and abs(_turn(p1 - p2, e - p1)) > 35:
                    pts = pts[1:] if k == 0 else pts[:-1]
                elif len(pts) >= 4:
                    pts = _unbend_tail(pts, k, 0.45 * SOURCE_STEM)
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
    # corners: the outer edges run on until they meet, in a miter, at any turn (横折, 横撇, a
    # 捺's foot). A square corner, each segment run on half the other's width, meets cleanly
    # only at 90 degrees: under it the two ends leave a notch on the outer side, and over it
    # one end stands out past the other's edge in a step
    miters, rounds, corner_serifs, flats, mitered = [], [], [], [], []
    for i in range(len(curves) - 1):
        a, b = curves[i], curves[i + 1]
        ua, ub = _unit(a[-1] - a[-2]), _unit(b[1] - b[0])
        wa, wb = widths[i][-1], widths[i + 1][0]
        if script == "latin" and 60 < abs(turns[i]) < 120:
            la, lb = (np.hypot(*np.diff(v, axis=0).T).sum() for v in (a, b))
            corner_serifs.append(_corner_serif(s, a[-1], ua, ub, wa, wb, la, lb))
        if abs(turns[i]) < 100 and source is not None and _round_corner(source, a[-1], ua, ub, turns[i]):
            rounds.append((a[-1], max(wa, wb) / 2))  # ا's foot: the source turns it on a curve
        elif abs(turns[i]) < 100:
            miters.append(_miter(a[-1], ua, wa, b[0], ub, wb))
            mitered.append(i)
        elif abs(turns[i]) < 170:
            miters.append(_miter(a[-1], ua, wa, b[0], ub, wb))
            mitered.append(i)
            edges_ = _ink_edge(source, a[-1], ua, ub, max(wa, wb)) if source is not None else []
            if edges_:
                flats.append((a[-1], edges_, max(wa, wb), miters[-1]))
                crotch = _crotch(a[-1], ua, wa, b[0], ub, wb, edges_[0])
                if crotch is not None:
                    miters.append(crotch)
                    mitered.append(i)
                if script == "latin":
                    la, lb = (np.hypot(*np.diff(v, axis=0).T).sum() for v in (a, b))
                    corner_serifs.append(_stem_head(s, a[-1], edges_[0], ua, ub, wa, wb, la, lb))
    if loop is False and st.closed and len(curves) > 1:  # a closed stroke's seam is a corner too
        a, b = curves[-1], curves[0]
        ua, ub = _unit(a[-1] - a[-2]), _unit(b[1] - b[0])
        if abs(_turn(ua, ub)) < 170:
            miters.append(_miter(a[-1], ua, widths[-1][-1], b[0], ub, widths[0][0]))
            mitered.append(len(curves) - 1)
        else:
            curves[-1] = np.vstack([a, a[-1] + ua * widths[0][0] / 2]); widths[-1] = np.append(widths[-1], widths[-1][-1])
            curves[0] = np.vstack([b[0] - ub * widths[-1][-1] / 2, b]); widths[0] = np.insert(widths[0], 0, widths[0][0])
    # free ends. A Latin terminal finishes a stroke, so only the end a stroke finishes at
    # takes one: the lower end (the right one when both sit level), or the upper end of a
    # short straight stroke rising to the right (提), which is written upward
    cuts, extras = [], []
    finish = None
    reach_ = _serif_reach(s)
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
            clear_k = _with_own(clear, curves, widths, k, P, s.stem, reach_ * s.stem)
            if k in edge:
                # an end that joins the next letter runs on to the source's edge and is cut
                # upright there, so the two letters meet in one line as the source's do
                X = edge[k]
                if (X - P[0]) * u[0] > 0:
                    run = np.linspace(P, (X + np.sign(u[0]), P[1]), max(2, int(abs(X - P[0]) / STEP) + 2))[1:]
                    if k == 0:
                        curves[0] = np.vstack([run[::-1], curves[0]]); widths[0] = np.concatenate([np.full(len(run), w), widths[0]])
                    else:
                        curves[-1] = np.vstack([curves[-1], run]); widths[-1] = np.concatenate([widths[-1], np.full(len(run), w)])
                cuts.append((k, _cutter(np.array([X, P[1]]), np.array([np.sign(u[0]), 0.0]), 90.0, 3 * w), 3 * w))
                kinds.append((k, "join"))
                continue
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
            plain = _total_turn(near) > 12 or length < 3 * s.stem or k in turned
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
                    rl, rr = _clear_reach(clear_k, lambda a, b: _to_world(
                        _serif(w, s.stem, a, b, spec["depth"], spec["tip"], slope if kind == "v_top" else 0.0), P, uu, across_w),
                        spec["reach_left"], spec["reach_right"])
                    serif = _to_world(_serif(w, s.stem, rl, rr, spec["depth"], spec["tip"],
                                             slope if kind == "v_top" else 0.0), P, uu, across_w)
            elif kind in ("h_right", "h_left"):
                angle = 90.0
                # E's beak ends its arm; a letter's every arm and bar end takes one (Γ, т), as T's do
                if s.beak and not plain and ((kind == "h_right" and k == finish) or script == "latin"):
                    down = P[1] > glyph_mid_y  # E: the top arm's beak points down, the bottom's up
                    acr = np.array([0.0, -1.0 if down else 1.0])
                    uu = np.array([1.0 if kind == "h_right" else -1.0, 0.0])
                    serif = _to_world(_serif(w, s.stem, 0.0, s.beak, s.foot["depth"], s.foot["tip"]), P, uu, acr)
                    if _clear_reach(clear_k, lambda a, b: _to_world(_serif(w, s.stem, a, b, s.foot["depth"], s.foot["tip"]), P, uu, acr),
                                    0.0, s.beak)[1] == 0.0:
                        serif = None
                    else:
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
                    rl, rr = _clear_reach(clear_k, lambda a, b: _to_world(
                        _serif(wl, s.stem, a, b, s.foot["depth"], s.foot["tip"]), P, np.array([0.0, -1.0]), np.array([1.0, 0.0])),
                        s.foot["reach_left"], s.foot["reach_right"])
                    serif = _to_world(_serif(wl, s.stem, rl, rr, s.foot["depth"], s.foot["tip"]), P,
                                      np.array([0.0, -1.0]), np.array([1.0, 0.0]))
            if angle is not None:
                t = np.array([math.cos(math.radians(angle)), math.sin(math.radians(angle))])
                sin_ = abs(t[0] * u[1] - t[1] * u[0])
                if sin_ < math.sin(math.radians(25)):
                    angle = None
                else:
                    if sin_ < math.sin(math.radians(FLATTEST)):
                        # a cut nearly along its stroke (Katagami Sans's level cut on ر's
                        # tail, which runs out 25 degrees below level) would chop a sliver
                        # a stroke long past the end: it turns to FLATTEST degrees from it
                        n_ = np.array([-u[1], u[0]])
                        a_, b_ = float(np.dot(t, u)), float(np.dot(t, n_))
                        t = math.copysign(math.cos(math.radians(FLATTEST)), a_) * u + \
                            math.copysign(math.sin(math.radians(FLATTEST)), b_) * n_
                        angle = math.degrees(math.atan2(t[1], t[0]))
                        sin_ = math.sin(math.radians(FLATTEST))
                    ext = w / 2 * abs(np.dot(t, u)) / sin_ + 2
                    if k == 0:
                        curves[0] = np.vstack([P + u * ext, curves[0]]); widths[0] = np.insert(widths[0], 0, w)
                    else:
                        curves[-1] = np.vstack([curves[-1], P + u * ext]); widths[-1] = np.append(widths[-1], w)
                    cuts.append((k, _cutter(P, u, angle, 3 * w), ext + 1.5 * w))
            if serif is not None:
                extras.append(("serif", serif))
    # a cut squares off its own end only. A short curved stroke (ส's bowl, る's loop) passes
    # back within the cutter's reach, and a stroke's two ends can sit close (ด's bowl and
    # foot): so each end piece is drawn apart and cut by its own cutter, and the rest of the
    # stroke is left whole
    # The reach runs back across segments: a stroke whose last segment is shorter than the
    # reach (好's 撇 after its tip) has the segment before it cut too, or that segment's
    # squared corner would stand out past the cut
    radius = {k: r for k, _, r in cuts}
    lens = [float(np.hypot(*np.diff(c, axis=0).T).sum()) for c in curves]
    if len(radius) == 2:
        radius = {k: min(r, sum(lens) / 2) for k, r in radius.items()}
    reach = {}
    for k in radius:
        reach[k] = skia.Path()
        reach[k].setFillType(skia.PathFillType.kWinding)
    pieces = []
    for i, (c, w) in enumerate(zip(curves, widths)):
        s0 = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
        d = {0: s0 + sum(lens[:i]), 1: s0[-1] - s0 + sum(lens[i + 1:])}
        keep = np.ones(len(c), bool)
        for k, r in radius.items():
            keep &= d[k] > r
        pieces.append((c[keep], w[keep]))
        for k, r in radius.items():
            near = d[k] <= r + 3 * STEP
            if i == (0 if k == 0 else len(curves) - 1):
                near[[0] if k == 0 else [-1]] = True
            if near.sum() >= 2:
                _ribbon(reach[k], c[near], w[near], closed=False)
    # a sharp corner stops where the source's ink does: И's stems meet its diagonal on the
    # baseline and the x-height, as N's do, where a miter would run on past them in a spike.
    # Each piece is cut on its own, as skia cannot always order the joined outline
    beyond = None
    if flats:
        beyond = skia.Path()
        for P, edge_, w, spike in flats:
            beyond.addPath(_beyond(P, edge_, w, spike))

    def trim(p: skia.Path) -> skia.Path:
        return _op(p, beyond, skia.PathOp.kDifference_PathOp) if beyond is not None else p

    cut_pieces = []  # pieces cut at an ink edge come back from skia wound either way: unioned
    for c, w in pieces:
        if len(c) >= 2:
            if beyond is None:
                _ribbon(path, c, w, closed=loop)
            else:
                rib = skia.Path()
                rib.setFillType(skia.PathFillType.kWinding)
                _ribbon(rib, c, w, closed=loop)
                cut_pieces.append(trim(skia.Simplify(rib) or rib))
    # a miter fills a corner the source has ink in: past that ink (б's near U-turn, where
    # the outer edges meet far off) it is cut back to the source grown by a quarter stem
    held = None
    if source is not None and miters:
        rim = skia.Path()
        skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=0.5 * s.stem,
                   StrokeJoin=skia.Paint.kRound_Join).getFillPath(source, rim)
        held = _op(source, rim, skia.PathOp.kUnion_PathOp)
    for m, i in zip(miters, mitered):
        # a corner within a cut's reach of the end (好's 撇, its tip a short last segment) is
        # cut with the end, or its miter would stand out past the cut
        at = sum(lens[:i + 1])
        near = [k for k, r in radius.items() if (at if k == 0 else sum(lens) - at) <= r]
        if near and held is None:
            _poly(reach[near[0]], m)
        elif near:
            mp = skia.Path()
            _poly(mp, m)
            reach[near[0]] = _op(reach[near[0]], _op(mp, held, skia.PathOp.kIntersect_PathOp), skia.PathOp.kUnion_PathOp)
        elif beyond is None and held is None:
            _poly(path, m)
        else:
            mp = skia.Path()
            _poly(mp, m)
            if held is not None:
                mp = _op(mp, held, skia.PathOp.kIntersect_PathOp)
            cut_pieces.append(trim(mp))
    for P, r in rounds:
        path.addCircle(P[0], P[1], r)
    path = skia.Simplify(path) or path
    for piece in cut_pieces:
        if not piece.isEmpty():
            path = _op(path, piece, skia.PathOp.kUnion_PathOp) if not path.isEmpty() else piece
    for k, cut, _ in cuts:
        cp = skia.Path()
        _poly(cp, cut)
        piece = skia.Simplify(reach[k]) or reach[k]
        if not piece.isEmpty():
            piece = trim(_op(piece, cp, skia.PathOp.kDifference_PathOp))
            path = _op(path, piece, skia.PathOp.kUnion_PathOp) if not path.isEmpty() else piece
    extras += [("serif", q) for q in corner_serifs if q is not None]
    sharp, serifs = skia.Path(), skia.Path()
    for e in extras:
        ep = skia.Path()
        if e[0] == "circle":
            ep.addCircle(e[1][0], e[1][1], e[2])
            path = _op(path, ep, skia.PathOp.kUnion_PathOp)
        else:
            _poly(ep, e[1])
            sharp = _op(sharp, ep, skia.PathOp.kUnion_PathOp)
            if e[0] == "serif":
                serifs = _op(serifs, ep, skia.PathOp.kUnion_PathOp)
    return path, sharp, kinds, serifs


def script_of(ch: str) -> str:
    cp = ord(ch)
    if 0x3040 <= cp <= 0x30FF or 0x31F0 <= cp <= 0x31FF:
        return "kana"
    if 0xAC00 <= cp <= 0xD7A3 or 0x1100 <= cp <= 0x11FF or 0x3130 <= cp <= 0x318F:
        return "hangul"
    if 0x0590 <= cp <= 0x0DFF or 0x0E00 <= cp <= 0x0E7F or 0x0600 <= cp <= 0x06FF or 0xFB1D <= cp <= 0xFEFF:
        return "other"  # Hebrew, Arabic, Indic and Thai: curves kept as kana keep theirs, no roofs
    if 0x0370 <= cp <= 0x03FF or 0x1F00 <= cp <= 0x1FFF or 0x0400 <= cp <= 0x04FF:
        return "latin"  # Greek and Cyrillic, drawn alongside the Latin input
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


def _scripted(s: Style, ch: str) -> Style:
    """The face size is a CJK measure: other scripts draw at the source's own scale, so their
    advances, joins (Arabic) and mark anchors stay where the source put them."""
    return replace(s, sx=1.0, sy=1.0) if script_of(ch) in ("other", "latin") else s


def _arabic(ch: str) -> bool:
    cp = ord(ch)
    return 0x0600 <= cp <= 0x06FF or 0x0750 <= cp <= 0x077F or 0xFB50 <= cp <= 0xFDFF or 0xFE70 <= cp <= 0xFEFF


def _join_edges(strokes: list[Stroke], source: skia.Path) -> dict[int, dict[int, float]]:
    """The free ends that join the next letter: they leave the source's ink at its left or
    right edge, heading outward within 50 degrees of level (م's tail comes down into its
    join), at the height of the baseline stroke Arabic letters join on."""
    L, _, R, _ = source.computeTightBounds()
    out = {}
    for i, st in enumerate(strokes):
        if st.closed or len(st.pts) < 2:
            continue
        for k in (0, 1):
            if st.ends[k] != "free":
                continue
            P, Q = (st.pts[0], st.pts[1]) if k == 0 else (st.pts[-1], st.pts[-2])
            u = _unit(P - Q)
            if abs(u[1]) > math.sin(math.radians(50)) or not -60 < P[1] < 200:
                continue
            if u[0] < 0 and P[0] - L < 0.75 * SOURCE_STEM:
                out.setdefault(i, {})[k] = L
            elif u[0] > 0 and R - P[0] < 0.75 * SOURCE_STEM:
                out.setdefault(i, {})[k] = R
    return out


def _devanagari(ch: str) -> bool:
    return 0x0900 <= ord(ch) <= 0x097F


HEADLINE = 600.0  # the median of Noto Sans Devanagari's shirorekha, in the light master the medians come from


def _hung(strokes: list[Stroke]) -> list[Stroke]:
    """A Devanagari mark above the letters (े's stroke) comes down onto the headline and
    stops on it. A free end that heads down onto the headline, from within a stroke above
    its middle, is run on to its middle and joined, so it meets the headline flush with no
    serif or terminal standing on it."""
    out = []
    for st in strokes:
        if st.closed or len(st.pts) < 2:
            out.append(st)
            continue
        pts, ends = st.pts, list(st.ends)
        for k in (0, 1):
            P, Q = (pts[0], pts[1]) if k == 0 else (pts[-1], pts[-2])
            u = _unit(P - Q)
            if ends[k] != "free" or u[1] > -0.5 or not HEADLINE - 0.25 * SOURCE_STEM < P[1] < HEADLINE + SOURCE_STEM:
                continue
            E = P + u * ((HEADLINE - P[1]) / u[1])
            pts = np.vstack([E, pts]) if k == 0 else np.vstack([pts, E])
            ends[k] = "joined"
        out.append(replace(st, pts=pts, ends=ends) if ends != list(st.ends) else st)
    return out


def _next_letter(strokes: list[Stroke], source: skia.Path, advance: float) -> dict[int, dict[int, float]]:
    """The free ends of a Devanagari half form that run into the next letter (स्'s arm into
    त): ends past the glyph's advance, heading right within 50 degrees of level. Each is cut
    upright at the source's edge, as an Arabic join is, so the two letters meet as the
    source's do, with no beak or terminal between them."""
    R = source.computeTightBounds().right()
    out = {}
    if advance <= 0:  # a mark sits over the letter before it
        return out
    for i, st in enumerate(strokes):
        if st.closed or len(st.pts) < 2:
            continue
        for k in (0, 1):
            P, Q = (st.pts[0], st.pts[1]) if k == 0 else (st.pts[-1], st.pts[-2])
            if st.ends[k] == "free" and _unit(P - Q)[0] > math.cos(math.radians(50)) and P[0] > advance - 0.25 * SOURCE_STEM:
                out.setdefault(i, {})[k] = R
    return out


def _headline(strokes: list[Stroke], source: skia.Path) -> list[Stroke]:
    """Devanagari hangs its letters from one bar, the shirorekha. The glyph's topmost long
    horizontal is that bar: its ends run to the end of the source's ink they lie in at that
    height and are cut plain (joined), so the bars of neighbouring letters meet as one. A
    gap in that ink stays open: ध's bar stops short of its loop, as the source's does."""
    best, top = None, -math.inf
    for i, st in enumerate(strokes):
        if st.closed or len(st.pts) < 2:
            continue
        v = st.pts[-1] - st.pts[0]
        if np.hypot(*v) > 120 and abs(v[1]) < 0.2 * abs(v[0]) and st.pts[:, 1].mean() > top:
            best, top = i, st.pts[:, 1].mean()
    if best is None:
        return strokes
    st = strokes[best]
    polys, _ = _source_polys(source)
    spans = runs(polys, float(top), "y")
    if not spans:
        return strokes
    pts = st.pts if st.pts[0][0] < st.pts[-1][0] else st.pts[::-1]
    # the run of ink each end lies in, or the nearest one
    near = lambda x: min(spans, key=lambda ab: 0.0 if ab[0] <= x <= ab[1] else min(abs(x - ab[0]), abs(x - ab[1])))
    x0, x1 = near(pts[0][0])[0], near(pts[-1][0])[1]
    pts = np.vstack([[x0, pts[0][1]], pts, [x1, pts[-1][1]]])
    out = list(strokes)
    out[best] = replace(st, pts=pts, ends=["joined", "joined"])
    return out


def _source_polys(source: skia.Path):
    """A source outline as polygons, curves sampled."""
    out, cur = [], []
    it = skia.Path.Iter(source, True)
    V = skia.Path.Verb
    while True:
        verb, pts = it.next()
        if verb == V.kDone_Verb:
            break
        p = [(q.x(), q.y()) for q in pts]
        if verb == V.kMove_Verb:
            if len(cur) > 2:
                out.append(np.array(cur))
            cur = [p[0]]
        elif verb == V.kLine_Verb:
            cur.append(p[1])
        elif verb in (V.kQuad_Verb, V.kConic_Verb, V.kCubic_Verb):
            P = np.array(p)
            for t in np.linspace(0, 1, 9)[1:]:
                if verb == V.kCubic_Verb:
                    u = 1 - t
                    cur.append(tuple(u ** 3 * P[0] + 3 * u * u * t * P[1] + 3 * u * t * t * P[2] + t ** 3 * P[3]))
                else:
                    w = it.conicWeight() if verb == V.kConic_Verb else 1.0
                    a, b, c = (1 - t) ** 2, 2 * w * (1 - t) * t, t * t
                    cur.append(tuple((a * P[0] + b * P[1] + c * P[2]) / (a + b + c)))
        elif verb == V.kClose_Verb:
            if len(cur) > 2:
                out.append(np.array(cur))
            cur = []
    if len(cur) > 2:
        out.append(np.array(cur))
    return out, source.getFillType()


def _holes(path: skia.Path, least: float = 30.0) -> list[np.ndarray]:
    """The counters of an outline: contours that an odd number of other contours enclose,
    once overlaps are gone."""
    simple = skia.Simplify(path) or path
    polys, _ = _source_polys(simple)
    out = []
    for i, p in enumerate(polys):
        q = p[0]  # a point on the contour: a ring's centre would sit in its own hole
        inside = sum(1 for j, o in enumerate(polys) if j != i and _inside(q, o))
        if inside % 2 == 1 and abs(area(p)) > least:
            out.append(p)
    return out


def _interior(poly) -> np.ndarray:
    """A point inside a polygon: its centre if that is inside, else the middle of the
    widest span across it."""
    c = poly.mean(0)
    if _inside(c, poly):
        return c
    best, pt = 0.0, c
    for y in np.linspace(poly[:, 1].min(), poly[:, 1].max(), 12)[1:-1]:
        for a, b in runs([poly], float(y), "y"):
            if b - a > best:
                best, pt = b - a, np.array([(a + b) / 2, y])
    return pt


def _inside(q, poly) -> bool:
    x, y = q
    c = False
    for (x0, y0), (x1, y1) in zip(poly, np.roll(poly, -1, axis=0)):
        if (y0 > y) != (y1 > y) and x < x0 + (y - y0) * (x1 - x0) / (y1 - y0):
            c = not c
    return c


def _extras(out: skia.Path, src: list, marks: list) -> list[np.ndarray]:
    """The port's counters that match no source counter."""
    return [h for h in _holes(out, least=0.0)
            if not any(_inside(m, h) for m in marks) and not any(_inside(_interior(h), sh) for sh in src)]


def _slivers(path: skia.Path, least: float) -> skia.Path:
    """The path without the small separate pieces a cut can leave."""
    simple = skia.Simplify(path) or path
    polys, _ = _source_polys(simple)
    keep = skia.Path()
    keep.setFillType(skia.PathFillType.kEvenOdd)
    for i, p in enumerate(polys):
        depth = sum(1 for j, o in enumerate(polys) if j != i and _inside(p[0], o))
        if depth % 2 == 0 and abs(area(p)) < least:
            continue
        _poly(keep, p)
    return keep


def _keep_counters(out: skia.Path, source: skia.Path, s: Style, body: skia.Path | None = None,
                   sharp: list | None = None, knotted=None) -> skia.Path:
    """The port keeps the source's counters, no more and no fewer. Each source counter is
    cut back into the port (shrunk where the port is heavier, never below half its size);
    where the port's strokes do not close around it, a rim of the port's stroke width is
    drawn first. A counter the port closes that matches no source counter is filled where
    the source has ink there; where the source leaves it open (त's bowl), the serifs that
    close it go, and if that is not enough the port is opened where the source has no ink.
    So a script whose counters are small for its strokes (م, ف, Thai heads) keeps them,
    and none appears that the source does not have."""
    # a crack or slit under 6 units where two strokes or a serif almost meet is closed first:
    # grown by 3 units, then shrunk by 3 (a morphological closing), so the weight stays
    def band(path, w):
        thin = skia.Path()
        skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=w, StrokeJoin=skia.Paint.kRound_Join,
                   StrokeCap=skia.Paint.kRound_Cap).getFillPath(path, thin)
        return thin

    def seal(path):
        grown = _op(path, band(path, 6.0), skia.PathOp.kUnion_PathOp)
        return _op(grown, band(grown, 6.0), skia.PathOp.kDifference_PathOp)

    src = _holes(source)
    marks = [_interior(h) for h in src]

    # the source's ink, grown to the port's weight: what lies in a counter's outline but is
    # ink in the source (Θ's bar, an island) is not cut away with the counter
    grow = max(0.0, s.stem - SOURCE_STEM) / 2 + 3
    held = _op(source, band(source, 2 * grow), skia.PathOp.kUnion_PathOp)

    def cut(path, h, c, f):
        p = skia.Path()
        _poly(p, c + (h - c) * f)
        return _op(path, _op(p, held, skia.PathOp.kDifference_PathOp), skia.PathOp.kDifference_PathOp)

    def carve(path, sealed=True):
        if sealed:
            path = seal(path)
        for h, c in zip(src, marks):
            size = max(1.0, min(np.ptp(h[:, 0]), np.ptp(h[:, 1])))
            f = min(1.0, max(0.5, 1 - max(0.0, s.stem - SOURCE_STEM) / size))
            path = cut(path, h, c, f)
            if not any(_inside(c, ph) for ph in _holes(path)):  # the strokes left it open: close it
                rim = skia.Path()
                _poly(rim, c + (h - c) * (f + 2 * s.stem / size))
                path = cut(_op(path, rim, skia.PathOp.kUnion_PathOp), h, c, f)
        return path

    want = raster_holes(source)
    miss = lambda path: abs(raster_holes(path) - want)

    def better(old, new):  # a repair stays only where it brings the counters closer to the source's
        return new if miss(new) < miss(old) else old

    raw = out
    if miss(raw) == 0:  # the strokes already keep them: a carve would only shave the strokes
        return raw
    out = carve(out, sealed=False)
    if miss(out) > miss(raw):
        out = raw
    if miss(out) == 0:
        return out
    out = better(out, carve(out))
    if miss(out) == 0:
        return out
    open_ = [h for h in _extras(out, src, marks) if not source.contains(*_interior(h))]
    if open_ and body is not None and sharp:  # serifs that bridge an opening of the source go
        def touches(sp):
            return any(sp.contains(*q) for h in open_ for q in h[::max(1, len(h) // 24)])
        kept = [sp for sp in sharp if not touches(sp)]
        if len(kept) < len(sharp):
            rebuilt = _union([body] + kept)
            out = better(out, carve(knotted(rebuilt) if knotted else rebuilt))
    if miss(out) == 0:
        return out
    for h in _extras(out, src, marks):
        before = out
        shape = skia.Path()
        _poly(shape, h)
        if source.contains(*_interior(h)):  # the source has ink there: fill it
            out = _op(out, shape, skia.PathOp.kUnion_PathOp)
        else:  # open it where the source has no ink, and clear what the cut leaves behind
            c = _interior(h)
            size = max(1.0, min(np.ptp(h[:, 0]), np.ptp(h[:, 1])))
            wide = skia.Path()
            _poly(wide, c + (h - c) * (1 + 2.5 * s.stem / size))
            out = _op(out, _op(wide, source, skia.PathOp.kDifference_PathOp), skia.PathOp.kDifference_PathOp)
            out = _slivers(out, 0.5 * s.stem ** 2)
        out = better(before, out)
    return out


def raster_holes(path: skia.Path, px: int = 160) -> int:
    """Counters as the eye finds them at text size: background regions, on a raster, that
    the background around the glyph cannot reach."""
    b = path.computeTightBounds()
    k = (px - 8) / max(b.width(), b.height(), 1)
    surf = skia.Surface(px, px)
    c = surf.getCanvas()
    c.clear(skia.ColorWHITE)
    c.translate(4 - b.left() * k, 4 + b.bottom() * k)
    c.scale(k, -k)
    c.drawPath(path, skia.Paint(Color=skia.ColorBLACK, AntiAlias=False))
    ink = np.array(surf.makeImageSnapshot().toarray())[:, :, 0] < 128
    seen = ink.copy()
    count = 0
    for sy, sx in [(0, 0)] + [tuple(q) for q in np.argwhere(~ink)]:
        if seen[sy, sx]:
            continue
        stack, touches = [(sy, sx)], False
        seen[sy, sx] = True
        while stack:
            y, x = stack.pop()
            if y in (0, px - 1) or x in (0, px - 1):
                touches = True
            for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= ny < px and 0 <= nx < px and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        count += not touches
    return count


def dist_to(target: np.ndarray) -> np.ndarray:
    """Euclidean distance in pixels from every pixel to the nearest True pixel of target:
    columns by two scans, then each row exactly, as the least over the row."""
    h, w = target.shape
    g = np.where(target, 0.0, float(h + w))
    for y in range(1, h):
        g[y] = np.minimum(g[y], g[y - 1] + 1)
    for y in range(h - 2, -1, -1):
        g[y] = np.minimum(g[y], g[y + 1] + 1)
    xs = np.arange(w, dtype=float)
    dx2 = (xs[:, None] - xs[None, :]) ** 2
    out = np.empty((h, w))
    for y in range(h):
        out[y] = np.sqrt((dx2 + (g[y] ** 2)[None, :]).min(axis=1))
    return out


def _knot_regions(light: skia.Path, stem: float | None = None, k: float = 1.0) -> list[tuple[skia.Path, np.ndarray]]:
    """Devanagari draws some letters with a solid knot (न, म, स's teardrop): ink far thicker
    than any stroke, which thinning reduces to a short line. A knot is where a disk half
    again as wide as a stroke fits inside the ink, with the ink that tapers from it toward
    the stroke it hangs from. Each knot is returned as Noto's own outline there, in the
    light master the medians are traced from: that outline cut to the disks that fit
    inside it along the knot's middle line, with its centre, where the widest disk fits.
    `stem` is the outline's stem (LIGHT_STEM by default); k is the raster's pixels per unit."""
    stem = stem or LIGHT_STEM
    b = light.computeTightBounds()
    W, H = int(b.width() * k) + 6, int(b.height() * k) + 6
    surf = skia.Surface(W, H)
    c = surf.getCanvas()
    c.clear(skia.ColorWHITE)
    c.translate(3 - b.left() * k, 3 + b.bottom() * k)
    c.scale(k, -k)
    c.drawPath(light, skia.Paint(Color=skia.ColorBLACK, AntiAlias=False))
    ink = np.array(surf.makeImageSnapshot().toarray())[:, :, 0] < 128
    d = dist_to(~ink) / k  # units from each ink pixel to the background
    core = d >= 0.75 * stem  # half again as wide as a stroke
    if not core.any():
        return []
    taper = d >= KNOT_NECK * stem
    lab = np.zeros(d.shape, np.int32)
    n = 0
    for sy, sx in np.argwhere(core):
        if lab[sy, sx]:
            continue
        n += 1
        lab[sy, sx] = n
        stack = [(sy, sx)]
        while stack:
            y, x = stack.pop()
            for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= ny < H and 0 <= nx < W and taper[ny, nx] and not lab[ny, nx]:
                    lab[ny, nx] = n
                    stack.append((ny, nx))
    p = np.pad(d, 1, mode="edge")
    mid = p[1:-1, 1:-1]
    peak = np.zeros_like(core)
    for a, z in ((p[1:-1, :-2], p[1:-1, 2:]), (p[:-2, 1:-1], p[2:, 1:-1]), (p[:-2, :-2], p[2:, 2:]), (p[:-2, 2:], p[2:, :-2])):
        peak |= (mid >= a) & (mid >= z)
    out = []
    for m in range(1, n + 1):
        disks = []
        for y, x in np.argwhere(peak & (lab == m))[::2]:
            disk = skia.Path()
            disk.addCircle((x - 3) / k + b.left(), b.bottom() - (y - 3) / k, d[y, x] + 2.0)
            disks.append(disk)
        region = _op(light, _union(disks), skia.PathOp.kIntersect_PathOp)
        if not region.isEmpty():
            y, x = np.unravel_index(np.argmax(np.where(lab == m, d, -1.0)), d.shape)
            out.append((region, np.array([(x - 3) / k + b.left(), b.bottom() - (y - 3) / k])))
    return out


def _knot_ends(strokes: list[Stroke], knots: list) -> list[Stroke]:
    """A stroke's free end inside a knot (न's bar, run on to the knot's far side) stops at
    the knot's centre, so its square end stays inside the knot."""
    out = []
    for st in strokes:
        pts = st.pts
        for region, C in knots:
            for k in (0, 1):
                if st.closed or st.ends[k] != "free" or len(pts) < 2 or not region.contains(*pts[0 if k == 0 else -1]):
                    continue
                q = pts if k == 0 else pts[::-1]
                sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
                xs = np.linspace(0, sl[-1], 200)
                at = np.array([_at(q, sl, x) for x in xs])
                x = xs[int(np.argmin(np.hypot(*(at - C).T)))]
                if 0 < x < sl[-1]:
                    q = np.vstack([_at(q, sl, x), q[sl > x]])
                    pts = q if k == 0 else q[::-1]
        out.append(replace(st, pts=pts) if pts is not st.pts else st)
    return out


def _offset(path: skia.Path, by: float) -> skia.Path:
    """The outline moved out by `by` units (in, where negative), round at its corners."""
    if abs(by) < 0.05:
        return path
    band = skia.Path()
    skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=2 * abs(by), StrokeJoin=skia.Paint.kRound_Join).getFillPath(path, band)
    return _op(path, band, skia.PathOp.kUnion_PathOp if by > 0 else skia.PathOp.kDifference_PathOp)


def _knotted(port: skia.Path, knots: list, light: skia.Path, s: Style) -> skia.Path:
    """The port with Noto's knots at its weight. Each knot is the light master's outline
    there moved out by half the difference between the port's stem and that master's, so it
    keeps Noto's curve and sits on the medians. Within KNOT_FILLET stems of a knot, port ink
    past Noto's outline at the port's weight goes (स's start, cut flat where the regular
    master's knot is flat), and every corner the knot makes with the strokes it meets is
    filled to a radius of KNOT_FILLET stems (the fillet where न's knot narrows into its
    bar), so the knot is one smooth teardrop. A crotch between two strokes leaving the
    knot (स's arm and leg) is rounded only near it."""
    if not knots:
        return port
    by = (s.stem - LIGHT_STEM) / 2
    shapes = _union([_offset(region, by) for region, _ in knots])
    r = KNOT_FILLET * s.stem
    past = _op(_offset(shapes, r), _offset(light, by + KNOT_EDGE), skia.PathOp.kDifference_PathOp)
    both = _op(_op(port, past, skia.PathOp.kDifference_PathOp), shapes, skia.PathOp.kUnion_PathOp)
    # the corners are filled by a closing (grown by r, shrunk back) on a raster of KNOT_PX
    # pixels to the unit, which skia's boolean ops on stroked outlines are not steady enough
    # for, and only within KNOT_REACH fillet radii of the knot: a crotch between two strokes
    # leaving it is rounded there and no deeper. The fill is traced from the raster's
    # distances, so its arcs are smooth, and drawn a little wider than itself, so it
    # overlaps the port instead of sharing its edges
    k = KNOT_PX
    b = _offset(shapes, KNOT_REACH * r).computeTightBounds()
    x0, y0 = b.left() - 2 * r, b.top() - 2 * r
    W, H = int((b.width() + 4 * r) * k) + 2, int((b.height() + 4 * r) * k) + 2

    def mask(path, stroke=0.0):
        surf = skia.Surface(W, H)
        c = surf.getCanvas()
        c.clear(skia.ColorWHITE)
        c.scale(k, -k)
        c.translate(-x0, -(y0 + H / k))
        paint = skia.Paint(Color=skia.ColorBLACK, AntiAlias=False)
        c.drawPath(path, paint)
        if stroke:
            c.drawPath(path, skia.Paint(Color=skia.ColorBLACK, AntiAlias=False, Style=skia.Paint.kStroke_Style,
                                        StrokeWidth=2 * stroke, StrokeJoin=skia.Paint.kRound_Join))
        return np.array(surf.makeImageSnapshot().toarray())[:, :, 0] < 128

    closing = dist_to(~mask(both, r)) / k - r  # positive inside the closing
    clear = dist_to(mask(both)) / k - 0.6  # positive more than 0.6 units off the port
    reach = KNOT_REACH * r - dist_to(mask(shapes)) / k  # positive near the knot
    field = np.minimum(np.minimum(closing, clear), reach)
    if not (field > 0).any():
        return both
    fill = skia.Path()
    for loop in _contours(field):
        q = np.array([(x0 + (x + 0.5) / k, y0 + H / k - (y + 0.5) / k) for x, y in loop])
        if len(q) >= 3:
            _poly(fill, rdp_poly(q, 0.1))
    fill = _offset(fill, 0.8)
    out = _op(both, fill, skia.PathOp.kUnion_PathOp)
    return _specks(out if _covers(out, both) else both)


def _specks(path: skia.Path, least: float = 2.0) -> skia.Path:
    """The path without the contours under `least` square units the boolean ops leave
    where outlines all but meet: slivers of ink and pinholes alike."""
    try:
        simple = skia.Simplify(path) or path
    except RuntimeError:
        return path
    polys, _ = _source_polys(simple)
    if all(abs(area(q)) >= least for q in polys):
        return simple
    out = skia.Path()
    out.setFillType(skia.PathFillType.kEvenOdd)
    for q in polys:
        if abs(area(q)) >= least:
            _poly(out, q)
    return out


def _contours(field: np.ndarray) -> list[np.ndarray]:
    """The loops (x, y in pixels) where a field crosses zero, by marching squares with
    linear interpolation, each wound with the positive side on its left."""
    f = np.pad(field, 1, constant_values=-1.0)
    h, w = f.shape
    segs = {}
    def cut(a, b, pa, pb):
        t = a / (a - b)
        return (pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1]))
    for y in range(h - 1):
        row0, row1 = f[y], f[y + 1]
        cells = np.flatnonzero(((row0[:-1] > 0) != (row0[1:] > 0)) | ((row1[:-1] > 0) != (row1[1:] > 0))
                               | ((row0[:-1] > 0) != (row1[:-1] > 0)))
        for x in cells:
            v = [f[y, x], f[y, x + 1], f[y + 1, x + 1], f[y + 1, x]]  # corners clockwise from top left
            pts = [(x, y), (x + 1, y), (x + 1, y + 1), (x, y + 1)]
            crossings = []
            for e in range(4):
                a, b = v[e], v[(e + 1) % 4]
                if (a > 0) != (b > 0):
                    crossings.append((e, cut(a, b, pts[e], pts[(e + 1) % 4])))
            # pair each edge where the field goes inside-to-outside (walking clockwise) with
            # the next one going outside-to-inside, so the positive side stays on the left
            outs = [c for c in crossings if v[c[0]] > 0]
            ins = [c for c in crossings if v[c[0]] <= 0]
            for e_out, p_out in outs:
                e_in, p_in = min(ins, key=lambda c: (c[0] - e_out) % 4)
                segs[(round(p_in[0], 6), round(p_in[1], 6))] = (round(p_out[0], 6), round(p_out[1], 6))
    loops = []
    while segs:
        start, nxt = segs.popitem()
        loop = [start, nxt]
        while nxt in segs:
            nxt = segs.pop(nxt)
            loop.append(nxt)
        loops.append(np.array(loop[:-1] if loop[-1] == loop[0] else loop) - 1.0)
    return loops


def _covers(out: skia.Path, part: skia.Path, k: float = 0.25) -> bool:
    """Whether `out` holds all of `part` but a few raster pixels (k per unit)."""
    b = part.computeTightBounds()
    W, H = int(b.width() * k) + 4, int(b.height() * k) + 4
    masks = []
    for p in (part, out):
        surf = skia.Surface(W, H)
        c = surf.getCanvas()
        c.clear(skia.ColorWHITE)
        c.translate(2 - b.left() * k, 2 + b.bottom() * k)
        c.scale(k, -k)
        c.drawPath(p, skia.Paint(Color=skia.ColorBLACK, AntiAlias=False))
        masks.append(np.array(surf.makeImageSnapshot().toarray())[:, :, 0] < 128)
    return (masks[0] & ~masks[1]).sum() <= 4


KNOT_NECK = 0.62  # stems: the radius of the disks that fit a knot's taper, joined to its core (0.75)
KNOT_FILLET = 0.12  # stems: the radius of the fillet where a knot meets its strokes (Noto meets them square), and how far from it Noto's outline holds
KNOT_EDGE = 3.0  # units: how far past Noto's outline at the port's weight the port may reach near a knot
KNOT_REACH = 1.5  # fillet radii: how far from a knot its corners are filled
KNOT_PX = 2.0  # raster pixels per unit for a knot's fillets
LIGHT_STEM = 45.0  # Noto Sans Devanagari's stem at wght 250, the master the medians are traced from
SOURCE_STEM = 78.4  # Noto Sans CJK's vertical at wght 400, the width the source strokes are drawn at


def _through(strokes: list[Stroke]) -> list[Stroke]:
    """Thinning splits a stroke where another leaves it: に's left stem is two strokes
    meeting where its hook turns off. Two junction ends that meet (within 0.45 of a stem)
    and run on in one line (within 25 degrees) are one stroke again, so it is drawn
    through the junction without a notch. The straightest pairs join first."""
    def heading(st, k):  # out of the stroke at end k, over its last stretch
        q = st.pts if k == 1 else st.pts[::-1]
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q[::-1], axis=0).T))])
        back = _at(q[::-1], sl, min(1.5 * JOIN_REACH, sl[-1]))
        return _unit(q[-1] - back)

    ends = [(i, k) for i, st in enumerate(strokes) if not st.closed and len(st.pts) >= 2
            for k in (0, 1) if st.ends[k] == "junction"]
    pairs = []
    for x in range(len(ends)):
        for y in range(x + 1, len(ends)):
            (i, ki), (j, kj) = ends[x], ends[y]
            if i == j:
                continue
            Pi = strokes[i].pts[0 if ki == 0 else -1]
            Pj = strokes[j].pts[0 if kj == 0 else -1]
            if math.dist(Pi, Pj) > 0.45 * SOURCE_STEM:
                continue
            turn = abs(_turn(heading(strokes[i], ki), -heading(strokes[j], kj)))
            if turn <= 25:
                pairs.append((turn, i, ki, j, kj))
    used, merged, gone = set(), [], set()
    for turn, i, ki, j, kj in sorted(pairs):
        if i in used or j in used:
            continue
        used |= {i, j}
        a, b = strokes[i], strokes[j]
        qa = a.pts if ki == 1 else a.pts[::-1]  # runs into the junction
        qb = b.pts if kj == 0 else b.pts[::-1]  # runs out of it
        mid = (qa[-1] + qb[0]) / 2
        la = np.hypot(*np.diff(qa, axis=0).T).sum()
        lb = np.hypot(*np.diff(qb, axis=0).T).sum()
        merged.append(Stroke(np.vstack([qa[:-1], mid, qb[1:]]), False,
                             [a.ends[1 - ki], b.ends[1 - kj]], a.heavy if la >= lb else b.heavy))
        gone |= {i, j}
    if not merged:
        return strokes
    return [st for n, st in enumerate(strokes) if n not in gone] + merged


DENSE_INK = 0.40  # share of the em a glyph's medians cover at the source's stem, past which its strokes thin
THINNEST = 0.65  # the thinnest a dense glyph's strokes are drawn, as a share of the style's
HAIRLINE = 0.4  # source stems: thinning takes no stroke below this (31 units, 1.7 CSS px at the finale's phone size)


def _thinned(s: Style, strokes: list[Stroke], ch: str) -> Style:
    """A dense CJK glyph (囉, 鬱) has more stroke than its em can hold at the style's widths,
    and they clot. Noto thins such a glyph's strokes to keep its gaps; the port thins them by
    the same measure: the length of the glyph's medians times the source's stem is the ink
    it would lay down, and past DENSE_INK of the em (the densest twentieth of the set) every
    width, dot and serif is scaled so the ink stays at DENSE_INK, but no thinner than
    THINNEST, and no stroke below HAIRLINE: a serif input's hairlines are already as thin
    as the eye follows (Katagami Serif's 撇, 33 units)."""
    if script_of(ch) in ("other", "latin"):
        return s
    length = sum(float(np.hypot(*np.diff(np.vstack([st.pts, st.pts[:1]]) if st.closed else st.pts, axis=0).T).sum())
                 for st in strokes if len(st.pts) >= 2)
    ink = length * SOURCE_STEM / 1e6
    f = min(1.0, max(THINNEST, DENSE_INK / ink)) if ink > 0 else 1.0
    if f >= 1.0:
        return s
    thin = lambda w: max(w * f, min(w, HAIRLINE * SOURCE_STEM))
    return replace(s, widths=[(a, thin(w)) for a, w in s.widths], stem=s.stem * f,
                   curve=(thin(s.curve[0]), thin(s.curve[1]), s.curve[2]), corner=s.corner * f,
                   dot_width=s.dot_width * f, dot_width_punct=s.dot_width_punct * f,
                   terminals=tuple((o, c, sh, ball * f, key) for o, c, sh, ball, key in s.terminals))


def _crossings(strokes: list[Stroke]) -> list[Stroke]:
    """Where two strokes of one contour cross (は's loop over its stem), thinning leaves two
    junctions joined by a stroke shorter than half a stem. It is no stroke of the source:
    it goes, and the strokes on either side meet across it."""
    out = []
    for st in strokes:
        if (not st.closed and st.ends == ["junction", "junction"] and len(st.pts) >= 2
                and float(np.hypot(*np.diff(st.pts, axis=0).T).sum()) < 0.5 * SOURCE_STEM):
            continue
        out.append(st)
    return out if out else strokes


def _drawn(strokes: list[Stroke], s: Style, ch: str, source: skia.Path | None = None,
           advance: float | None = None) -> list[tuple[Stroke, tuple]]:
    """Each stroke with draw_stroke's (body, sharp parts, end kinds), its joined ends put
    back on their lines and, where one sticks out of the stroke it meets, tapered into it."""
    s = _thinned(s, strokes, ch)
    strokes = _crossings([_despur(st) for st in strokes])
    cjk = script_of(ch) not in ("other", "latin")
    strokes = [_straighten(st, JOIN_REACH, long_joins=cjk) for st in strokes]
    if cjk:  # letters keep the strokes thinning gives
        strokes = _through(strokes)
    if source is not None and script_of(ch) in ("other", "latin"):
        strokes = _landed(strokes)
    if source is not None and _devanagari(ch):
        strokes = _hung(_headline(strokes, source))
    if s.foot and script_of(ch) == "han":
        strokes = _roofs(strokes)
    ys = np.vstack([st.pts for st in strokes])[:, 1]
    mid = CENTER[1] + ((ys.min() + ys.max()) / 2 - CENTER[1]) * s.sy
    script, punct = script_of(ch), is_punct(ch)
    edges = _join_edges(strokes, source) if source is not None and _arabic(ch) else {}
    if source is not None and _devanagari(ch) and advance is not None:
        edges = _next_letter(strokes, source, advance)
    src = source if script in ("other", "latin") else None
    drawn = [draw_stroke(st, s, mid, script, punct, edge=edges.get(i), source=src) for i, st in enumerate(strokes)]
    for i, st in _reach(strokes, drawn, s).items():
        strokes[i] = st
        drawn[i] = draw_stroke(st, s, mid, script, punct, edge=edges.get(i), source=src)
    tapers = _joins(strokes, drawn, s)
    for i, taper in tapers.items():
        drawn[i] = draw_stroke(strokes[i], s, mid, script, punct, taper, edge=edges.get(i), source=src)
    # a serif or a beak that runs within a fifth of a stem of another stroke (隹's bars under
    # Arvo's beak, 口's feet under its bottom bar), or reaches past the middle of the ground
    # beside it (ㅔ's two stems), all but closes that ground: that side of the serif goes,
    # and the beak goes (see _ground)
    reach = _serif_reach(s)
    for i, (body, sharp, kinds, _) in enumerate(drawn):
        if sharp.isEmpty() or reach <= 0:
            continue
        r = sharp.computeTightBounds()
        r = skia.Rect.MakeLTRB(r.left() - s.stem, r.top() - s.stem, r.right() + s.stem, r.bottom() + s.stem)
        near = [p for j, d in enumerate(drawn) if j != i for p in d[:2]
                if not p.isEmpty() and skia.Rect.Intersects(r, p.computeTightBounds())]
        if not near:
            continue
        clear = _ground(_union(near), s.stem, reach * s.stem)
        if not _op(sharp, clear, skia.PathOp.kIntersect_PathOp).isEmpty():
            redo = draw_stroke(strokes[i], s, mid, script, punct, tapers.get(i), edge=edges.get(i), source=src, clear=clear)
            drawn[i] = (body, redo[1], redo[2], redo[3])
    for i, piece in _corners(strokes, drawn, s, src).items():
        drawn[i] = (_op(drawn[i][0], piece, skia.PathOp.kUnion_PathOp),) + tuple(drawn[i][1:])
    return list(zip(strokes, drawn))


def glyph_parts(strokes: list[Stroke], s: Style, ch: str = "永", source: skia.Path | None = None,
                advance: float | None = None) -> list[tuple[skia.Path, list[tuple], Stroke]]:
    """Each stroke of the glyph drawn on its own, in the em: its path, what its ends became
    as (end index, kind) pairs, and the stroke it was drawn from. A kind is an end kind, a
    hook class, "dot" (index None) or "term:" and the Latin letter a curved end takes."""
    s = _scripted(s, ch)
    return [(_op(body, sharp, skia.PathOp.kUnion_PathOp) if not sharp.isEmpty() else body, kinds, st)
            for st, (body, sharp, kinds, _) in _drawn(strokes, s, ch, source, advance)]


def _union(paths: list[skia.Path]) -> skia.Path:
    """The union of the paths, one boolean op at a time. skia's OpBuilder takes a fast path
    for an all-union build that trusts each contour's direction, and on even-odd outlines
    (a simplified ring) it left an overlap empty, so it is not used."""
    out = skia.Path()
    for p in paths:
        out = _op(out, p, skia.PathOp.kUnion_PathOp) if not out.isEmpty() else (skia.Simplify(p) or p)
    return out


# ---- jogs ---------------------------------------------------------------------------------
# Each stroke is drawn on its own and the glyph is their union, so where two pieces meet
# (a joined end in the stroke it meets, a bar's end at a 撇's start, two segments of different
# widths, a ribbon folding on the inside of a tight curve) their edges can miss by a few
# units. The union's outline then jogs aside for a short stretch and goes on: a step, a nick
# or a spike, which reads as a cut at the finale's size. A jog is a run of outline no longer
# than JOG between two edges at least JOG_EDGE long that head within JOG_NET degrees of each
# other, which turns at least JOG_WIGGLE degrees more than that on the way and strays
# JOG_DEPTH or more from the line it came in on. The outline is read with its curves sampled
# and thinned to JOG_TOL. port/legible.py fails a glyph that keeps one.
JOG = 22.0  # units
JOG_EDGE = 6.0  # units
JOG_DEPTH = 1.5  # units: 0.65 device px at the size of the finale's card on a 2x screen
JOG_NET = 75.0  # degrees: a step at a corner (你's 亻, where a 撇's level-cut tail rises into its edge) turns that far
JOG_WIGGLE = 60.0  # degrees
JOG_TOL = 0.5  # units
JOG_RAMP = 2.5  # a step between parallel edges ramps over this many times its depth, each side


def _wrap(a: float) -> float:
    return (a + 180.0) % 360.0 - 180.0


def _thin_ring(P: np.ndarray, tol: float) -> list[int]:
    """The vertices of a closed polygon that thinning to `tol` keeps (Ramer-Douglas-Peucker),
    as indices, in order."""
    n = len(P)
    if n < 4:
        return list(range(n))
    far = int(np.argmax(np.hypot(*(P - P[0]).T)))
    keep = np.zeros(n + 1, bool)
    keep[[0, far, n]] = True
    Q = np.vstack([P, P[:1]])
    todo = [(0, far), (far, n)]
    while todo:
        lo, hi = todo.pop()
        if hi - lo < 2:
            continue
        a, b = Q[lo], Q[hi]
        ab = b - a
        L = math.hypot(*ab)
        seg = Q[lo + 1:hi]
        d = (np.abs((seg[:, 0] - a[0]) * ab[1] - (seg[:, 1] - a[1]) * ab[0]) / L) if L > 1e-9 else np.hypot(*(seg - a).T)
        k = int(np.argmax(d))
        if d[k] > tol:
            keep[lo + 1 + k] = True
            todo += [(lo, lo + 1 + k), (lo + 1 + k, hi)]
    return [k for k in range(n) if keep[k]]


def jogs(Q: np.ndarray) -> list[tuple[int, int]]:
    """The jogs of a closed polygon, thinned: (i, j) per jog, where the run leaves its in-edge
    (Q[i-1] to Q[i]) at Q[i] and joins its out-edge (Q[j] to Q[j+1]) at Q[j]."""
    n = len(Q)
    out: list[tuple[int, int]] = []
    if n < 4:
        return out
    E = np.roll(Q, -1, 0) - Q
    L = np.hypot(E[:, 0], E[:, 1])
    H = np.degrees(np.arctan2(E[:, 1], E[:, 0]))
    T = [_wrap(H[k] - H[k - 1]) for k in range(n)]
    used: set[int] = set()
    for i in range(n):
        if L[i - 1] < JOG_EDGE or i in used:
            continue
        u = E[i - 1] / L[i - 1]
        run, wig = 0.0, abs(T[i])
        for m in range(1, 8):
            run += L[(i + m - 1) % n]
            if run > JOG:
                break
            j = (i + m) % n
            wig += abs(T[j])
            if L[j] < JOG_EDGE:
                continue
            net = _wrap(H[j] - H[i - 1])
            if abs(net) > JOG_NET or wig < abs(net) + JOG_WIGGLE:
                continue
            ks = [(i + q) % n for q in range(1, m + 1)]
            dev = max(abs(u[0] * (Q[k][1] - Q[i][1]) - u[1] * (Q[k][0] - Q[i][0])) for k in ks)
            if dev < JOG_DEPTH or any(k in used for k in [i] + ks):
                continue
            used.update([i] + ks)
            out.append((i, j))
            break
    return out


def _segments(path: skia.Path) -> list[tuple[np.ndarray, list[tuple]]]:
    """Per contour: its start and its segments as (verb, control points, end, conic weight),
    verb "L", "Q", "K" (conic) or "C"."""
    out, cur, start = [], None, None
    it = skia.Path.Iter(path, False)
    V = skia.Path.Verb
    while True:
        verb, pts = it.next()
        if verb == V.kDone_Verb:
            break
        p = [np.array((q.x(), q.y())) for q in pts]
        if verb == V.kMove_Verb:
            if cur:
                out.append((start, cur))
            start, cur = p[0], []
        elif verb == V.kLine_Verb:
            cur.append(("L", [], p[1], 1.0))
        elif verb == V.kQuad_Verb:
            cur.append(("Q", [p[1]], p[2], 1.0))
        elif verb == V.kConic_Verb:
            cur.append(("K", [p[1]], p[2], it.conicWeight()))
        elif verb == V.kCubic_Verb:
            cur.append(("C", [p[1], p[2]], p[3], 1.0))
        elif verb == V.kClose_Verb:
            if cur:
                out.append((start, cur))
            cur = []
    if cur:
        out.append((start, cur))
    return out


def _flat(start: np.ndarray, segs: list[tuple]) -> tuple[np.ndarray, list[int], list[bool]]:
    """A contour as points: each segment's end, and a curve's samples between. Returns the
    points, the segment each belongs to (-1 for the start) and whether it ends a line. A
    curve shorter than a jog (a knot disk's sliver, a small rounded corner) reads as the
    lines through its samples, which stray from it by a hundredth of a unit."""
    F, tag, line = [start], [-1], [True]
    for k, (verb, ctrl, end, w) in enumerate(segs):
        short = False
        if verb != "L":
            P0 = F[-1]
            short = math.dist(P0, end) + sum(math.dist(a, b) for a, b in zip([P0] + ctrl, ctrl + [end])) < 2 * JOG
            for t in np.linspace(0, 1, 9)[1:-1]:
                if verb == "C":
                    u = 1 - t
                    q = u ** 3 * P0 + 3 * u * u * t * ctrl[0] + 3 * u * t * t * ctrl[1] + t ** 3 * end
                else:  # a quad is a conic of weight 1
                    a, b, c = (1 - t) ** 2, 2 * w * (1 - t) * t, t * t
                    q = (a * P0 + b * ctrl[0] + c * end) / (a + b + c)
                F.append(q)
                tag.append(k)
                line.append(short)
        F.append(end)
        tag.append(k)
        line.append(verb == "L" or short)
    if len(F) > 2 and math.dist(F[0], F[-1]) < 1e-6:
        F.pop()
        tag.pop()
        line.pop()
    return np.array(F), tag, line


def outline_jogs(path: skia.Path) -> list[tuple[float, float, float]]:
    """Every jog of an outline's straight runs, as (x, y, depth in units). A jog that runs
    into a longer curve (a ball or a dot on its stroke, a loop) is that round shape's own
    and is not read."""
    out = []
    for start, segs in _segments(path):
        P, _, line = _flat(start, segs)
        idx = _thin_ring(P, JOG_TOL)
        Q = P[idx]
        n, nf = len(Q), len(P)
        for i, j in jogs(Q):
            a0, b1 = idx[(i - 1) % n], idx[(j + 1) % n]
            if not all(line[(a0 + 1 + q) % nf] for q in range((b1 - a0 - 1) % nf + 1)):
                continue
            u = _unit(Q[i] - Q[i - 1])
            run = [Q[(i + q) % n] for q in range((j - i) % n + 1)]
            dev = max(abs(u[0] * (q[1] - Q[i][1]) - u[1] * (q[0] - Q[i][0])) for q in run)
            c = np.mean(run, axis=0)
            out.append((float(c[0]), float(c[1]), float(dev)))
    return out


JOG_ROUNDS = 3  # a jog whose run overlaps another's edit waits for the next round


def _dejog(path: skia.Path, keep: skia.Path | None = None) -> skia.Path:
    """The outline with its straight jogs closed. A jog between edges on one line (a nick, a
    spike) becomes that line. A step between edges that meet near it becomes their corner,
    and one between parallel edges a ramp JOG_RAMP times its depth along each. A jog whose
    run or new edges would move a curve stays as it is, and so does one with a point on
    `keep` (the input's serifs and beaks, whose brackets and notches are its design). Two
    jogs whose edits overlap close in turn, over up to JOG_ROUNDS rounds."""
    for _ in range(JOG_ROUNDS):
        path, edited = _dejog_once(path, keep)
        if not edited:
            break
    return path


def _dejog_once(path: skia.Path, keep: skia.Path | None) -> tuple[skia.Path, int]:
    """One round of _dejog: the outline, and how many jogs it closed."""
    out = skia.Path()
    edited = 0
    out.setFillType(path.getFillType())
    for start, segs in _segments(path):
        P, tag, line = _flat(start, segs)
        n = len(P)
        idx = _thin_ring(P, JOG_TOL)
        Q = P[idx]
        ni = len(Q)
        free = [line[k] and line[(k + 1) % n] for k in range(n)]  # a line runs in and out of it
        span = lambda a, b: [(a + q) % n for q in range((b - a) % n + 1)]
        edits, taken = {}, set()
        for i, j in jogs(Q):
            a0, a1, b0, b1 = idx[(i - 1) % ni], idx[i], idx[j], idx[(j + 1) % ni]
            if keep is not None and any(_on(keep, P[k]) for k in span(a1, b0)):
                continue
            u, v = _unit(Q[i] - Q[i - 1]), _unit(Q[(j + 1) % ni] - Q[j])
            Lin, Lout = math.dist(Q[i], Q[i - 1]), math.dist(Q[(j + 1) % ni], Q[j])
            off = lambda q: u[0] * (q[1] - Q[i][1]) - u[1] * (q[0] - Q[i][0])
            if abs(off(Q[j])) < JOG_DEPTH:  # the edges run on one line: the run goes
                if (b0 - a1) % n < 2:
                    continue
                first, last, new = (a1 + 1) % n, (b0 - 1) % n, []
            else:
                den = u[0] * v[1] - u[1] * v[0]
                X, t1, t2 = None, 0.0, 0.0
                if abs(den) > 1e-6:
                    t1 = ((Q[j] - Q[i])[0] * v[1] - (Q[j] - Q[i])[1] * v[0]) / den
                    X = Q[i] + u * t1
                    t2 = float(np.dot(Q[j] - X, v))
                    if not (-0.8 * Lin < t1 < JOG and -0.8 * Lout < t2 < JOG):
                        X = None
                if X is not None:  # the edges meet: at their corner
                    back, on, new = max(0.0, -t1), max(0.0, -t2), [X]
                else:  # they run side by side: a ramp from one to the other
                    d = abs(off(Q[j]))
                    back, on = min(JOG_RAMP * d, 0.8 * Lin), min(JOG_RAMP * d, 0.8 * Lout)
                    new = [Q[i] - u * back, Q[j] + v * on]
                first = a1
                while first != a0 and math.dist(P[(first - 1) % n], Q[i]) < back - 1e-6:
                    first = (first - 1) % n
                last = b0
                while last != b1 and math.dist(P[(last + 1) % n], Q[j]) < on - 1e-6:
                    last = (last + 1) % n
            gone = span(first, last)
            if not all(free[k] for k in gone) or taken & set(gone):
                continue
            taken.update(gone)
            edits[first] = (last, new)
        edited += len(edits)
        if not edits:
            out.addPath(_contour_path(start, segs))
            continue
        # start at a point no edit drops, reached by a line, so the contour closes on a line
        k = next((q for q in range(n) if line[q] and q not in taken), 0)
        pts, steps = [], 0
        while steps < n:
            if k in edits:
                last, new = edits[k]
                pts += [("new", q) for q in new]
                d = (last - k) % n + 1
                k, steps = (last + 1) % n, steps + d
                continue
            pts.append(("old", k))
            k, steps = (k + 1) % n, steps + 1
        first = True
        for kind, item in pts:
            if kind == "new":
                (out.moveTo if first else out.lineTo)(*item)
                first = False
                continue
            k = item
            if not line[k] and k + 1 < n and tag[k + 1] == tag[k]:
                continue  # a curve's sample: the curve is drawn at its end
            if first:
                out.moveTo(*P[k])
                first = False
            elif line[k] or tag[k] < 0:
                out.lineTo(*P[k])
            else:
                verb, ctrl, end, w = segs[tag[k]]
                if verb == "Q":
                    out.quadTo(*ctrl[0], *end)
                elif verb == "K":
                    out.conicTo(*ctrl[0], *end, w)
                else:
                    out.cubicTo(*ctrl[0], *ctrl[1], *end)
        out.close()
    return out, edited


def _on(path: skia.Path, q, r: float = 1.0) -> bool:
    """Whether q lies in `path` or within r of it, read at four points around it."""
    return any(path.contains(q[0] + dx, q[1] + dy) for dx, dy in ((0, 0), (r, 0), (-r, 0), (0, r), (0, -r)))


def _contour_path(start: np.ndarray, segs: list[tuple]) -> skia.Path:
    p = skia.Path()
    p.moveTo(*start)
    for verb, ctrl, end, w in segs:
        if verb == "L":
            p.lineTo(*end)
        elif verb == "Q":
            p.quadTo(*ctrl[0], *end)
        elif verb == "K":
            p.conicTo(*ctrl[0], *end, w)
        else:
            p.cubicTo(*ctrl[0], *ctrl[1], *end)
    p.close()
    return p


def draw_glyph(strokes: list[Stroke], s: Style, ch: str = "永", advance: float = 1000.0,
               source: skia.Path | None = None, light: skia.Path | None = None) -> skia.Path:
    """The ported glyph, placed in face_advance(advance, s); `advance` is the source's. With
    the source's outline (other scripts), the port keeps the source's counters; with the
    outline of the light master the medians are traced from, Devanagari keeps its knots."""
    s = _scripted(s, ch)
    if abs(advance - 1000) >= 1 and script_of(ch) not in ("other", "latin"):  # centre in the em, then move into the narrower advance
        dx = (1000 - advance) / 2
        strokes = [replace(st, pts=st.pts + (dx, 0)) for st in strokes]
        out = draw_glyph(strokes, s, ch)
        out.offset((face_advance(advance, s) - 1000) / 2, 0)
        return out
    knots = _knot_regions(light) if light is not None and _devanagari(ch) else []
    if knots:
        strokes = _knot_ends(strokes, knots)
    drawn = [d for _, d in _drawn(strokes, s, ch, source, advance)]
    out = _dejog(_union([body for body, *_ in drawn]))
    if s.corner > 0.5:  # round the bodies' corners, as Katagami Round's corner_radius does
        rounded = skia.Path()
        skia.CornerPathEffect.Make(s.corner).filterPath(rounded, out, skia.StrokeRec(skia.StrokeRec.kFill_InitStyle),
                                                        out.computeTightBounds())
        rounded.setFillType(out.getFillType())
        out = rounded
    sharp = [sp for _, sp, *_ in drawn if not sp.isEmpty()]
    body = out
    if sharp:  # serifs, beaks and hook tips stay as sharp as the Latin draws them
        out = _union([out] + sharp)
    if source is not None:
        knotted = (lambda p: _knotted(p, knots, light, s)) if knots else None
        if knotted:
            out = knotted(out)
        out = _keep_counters(out, source, s, body, sharp, knotted)
    # what came after the bodies' union can jog too: a hook's wedge off a slanted stem (き),
    # a knot's fillet (म), a counter kept open. The input's serifs and beaks keep theirs
    serifs = [d[3] for d in drawn if not d[3].isEmpty()]
    return _dejog(out, _union(serifs) if serifs else None)
