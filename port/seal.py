"""The geometry of a cut stone seal, and compact SVG data for it.

A seal here is one red shape, y up. Its outlines wander slowly along their normals (rough),
its border loses chips (chips_on, blob), and its red has a few pits (pits). skia's path ops
return even-odd paths, and skia.AsWinding misreads regions that touching strokes close off,
so every seal stays even-odd and its SVG says fill-rule="evenodd".

compact_d writes a seal's outline flattened, thinned to within a tolerance of the drawn
curve, as whole units of a finer grid in relative moves: about a twentieth of svg_d's data,
with no pixel that moves visibly at twice the largest size the site draws a seal.
"""

from __future__ import annotations

import math
import random

import numpy as np
import skia

U = skia.PathOp.kUnion_PathOp
D = skia.PathOp.kDifference_PathOp


def moved(p: skia.Path, sx: float, sy: float, tx: float, ty: float) -> skia.Path:
    q = skia.Path(p)
    q.transform(skia.Matrix.MakeAll(sx, 0, tx, 0, sy, ty, 0, 0, 1))
    return q


def op(a: skia.Path, b: skia.Path, o) -> skia.Path:
    """skia's path op; when it fails on near-coincident edges, again on simplified inputs,
    then with b nudged by a hundredth of a unit."""
    for x, y in ((a, b), (skia.Simplify(a) or a, skia.Simplify(b) or b), (a, moved(b, 1, 1, 0.013, 0.007))):
        try:
            r = skia.Op(x, y, o)
        except RuntimeError:
            continue
        if r is not None:
            return r
    raise RuntimeError("path op failed")


def union(paths: list[skia.Path]) -> skia.Path:
    out = skia.Path()
    for p in paths:
        out = op(out, p, U)
    return out


def fit(g: skia.Path, cell: tuple[float, float, float, float], stretch: float = 1.3) -> skia.Path:
    """g's ink scaled to fill the cell (x0, y0, x1, y1), y up, the two scales at most
    `stretch` apart, centred."""
    b = g.computeTightBounds()
    x0, y0, x1, y1 = cell
    sx, sy = (x1 - x0) / b.width(), (y1 - y0) / b.height()
    if sx > sy * stretch:
        sx = sy * stretch
    if sy > sx * stretch:
        sy = sx * stretch
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    return moved(g, sx, sy, cx - b.centerX() * sx, cy - b.centerY() * sy)


class Noise:
    """Smooth 1D noise, a few sines with fixed random phases, plus a finer grit."""

    def __init__(self, seed: int, wave: float, amp: float, grit: float = 0.0):
        r = random.Random(seed)
        self.parts = [(amp * a, 2 * math.pi / (wave * f), r.uniform(0, 2 * math.pi)) for a, f in ((0.6, 1.0), (0.3, 0.47), (0.25, 2.3))]
        self.parts += [(grit * a, 2 * math.pi / (wave * f), r.uniform(0, 2 * math.pi)) for a, f in ((0.6, 0.3), (0.4, 0.2))]

    def __call__(self, t: float) -> float:
        return sum(a * math.sin(w * t + p) for a, w, p in self.parts)


def smooth_closed(pts: list[tuple[float, float]]) -> skia.Path:
    """A closed curve through the midpoints of pts, each point a quad's control."""
    p = skia.Path()
    n = len(pts)
    mid = lambda i: ((pts[i][0] + pts[(i + 1) % n][0]) / 2, (pts[i][1] + pts[(i + 1) % n][1]) / 2)
    p.moveTo(*mid(n - 1))
    for i in range(n):
        p.quadTo(pts[i][0], pts[i][1], *mid(i))
    p.close()
    return p


def rough(path: skia.Path, seed: int, amp: float, wave: float, grit: float = 0.0, step: float = 5.0) -> skia.Path:
    """Every contour of path walked and moved along its normal by noise: a cut edge."""
    out = skia.Path()
    if path.isEmpty():
        return out
    pm = skia.PathMeasure(path, True, 1.0)
    k = 0
    while True:
        n = Noise(seed * 101 + k, wave, amp, grit)
        k += 1
        L = pm.getLength()
        m = max(8, int(L / step))
        pts = []
        for i in range(m):
            d = L * i / m
            pos, tan = pm.getPosTan(d)
            off = n(d)
            pts.append((pos.x() - tan.y() * off, pos.y() + tan.x() * off))
        out.addPath(smooth_closed(pts))
        if not pm.nextContour():
            break
    out.setFillType(path.getFillType())  # holes keep their rule (skia's ops return even-odd)
    try:
        return skia.Simplify(out) or out  # the walk can cross itself at tight corners
    except RuntimeError:
        return out


def blob(cx: float, cy: float, r: float, seed: int, sides: int = 7) -> skia.Path:
    """An irregular chip: a smooth closed curve through corners at random radii."""
    rr = random.Random(seed)
    a0 = rr.uniform(0, 2 * math.pi)
    pts = []
    for i in range(sides):
        a = a0 + 2 * math.pi * i / sides + rr.uniform(-0.25, 0.25)
        q = r * rr.uniform(0.55, 1.1)
        pts.append((cx + q * math.cos(a), cy + q * math.sin(a)))
    return smooth_closed(pts)


def chips_on(outline: skia.Path, n: int, r: tuple[float, float], seed: int) -> skia.Path:
    """n chips centred on the outline at random points."""
    pm = skia.PathMeasure(outline, True, 1.0)
    rr = random.Random(seed)
    out = []
    for i in range(n):
        pos, _ = pm.getPosTan(rr.uniform(0, pm.getLength()))
        out.append(blob(pos.x(), pos.y(), rr.uniform(*r), seed * 7 + i))
    return union(out)


def pits(area: skia.Path, n: int, r: tuple[float, float], seed: int) -> skia.Path:
    """n small pits at random points inside area: the stone's grain in the red."""
    b = area.computeTightBounds()
    rr = random.Random(seed)
    out, tries = [], 0
    while len(out) < n and tries < n * 50:
        tries += 1
        x, y = rr.uniform(b.left(), b.right()), rr.uniform(b.top(), b.bottom())
        if area.contains(x, y):
            out.append(blob(x, y, rr.uniform(*r), seed * 13 + len(out), 6))
    return union(out)


def ring(outer: skia.Path, inner: skia.Path) -> skia.Path:
    return op(outer, inner, D)


def rrect(x0, y0, x1, y1, r) -> skia.Path:
    return skia.Path.RRect(skia.RRect.MakeRectXY(skia.Rect.MakeLTRB(x0, y0, x1, y1), r, r))


def oval(x0, y0, x1, y1) -> skia.Path:
    return skia.Path.Oval(skia.Rect.MakeLTRB(x0, y0, x1, y1))


def even_odd(p: skia.Path) -> skia.Path:
    q = skia.Simplify(p) or p
    q.setFillType(skia.PathFillType.kEvenOdd)
    return q


# ---- compact SVG data -------------------------------------------------------------------


def contours(path: skia.Path, per_curve: int = 10) -> list[np.ndarray]:
    """Each contour of path as a closed polyline, curves sampled finely."""
    out, cur = [], []
    it = skia.Path.Iter(path, True)
    V = skia.Path.Verb
    while True:
        verb, pts = it.next()
        if verb == V.kDone_Verb:
            break
        if verb == V.kMove_Verb:
            if len(cur) > 2:
                out.append(np.array(cur))
            cur = [(pts[0].x(), pts[0].y())]
        elif verb == V.kLine_Verb:
            cur.append((pts[1].x(), pts[1].y()))
        elif verb in (V.kQuad_Verb, V.kConic_Verb):
            if verb == V.kConic_Verb:
                q = skia.Path.ConvertConicToQuads(pts[0], pts[1], pts[2], it.conicWeight(), 2)
                segs = [(q[i], q[i + 1], q[i + 2]) for i in range(0, len(q) - 2, 2)]
            else:
                segs = [(pts[0], pts[1], pts[2])]
            for a, b, c in segs:
                for t in np.linspace(0, 1, per_curve + 1)[1:]:
                    cur.append(((1 - t) ** 2 * a.x() + 2 * (1 - t) * t * b.x() + t * t * c.x(),
                                (1 - t) ** 2 * a.y() + 2 * (1 - t) * t * b.y() + t * t * c.y()))
        elif verb == V.kCubic_Verb:
            a, b, c, d = pts
            for t in np.linspace(0, 1, per_curve + 1)[1:]:
                u = 1 - t
                cur.append((u**3 * a.x() + 3 * u * u * t * b.x() + 3 * u * t * t * c.x() + t**3 * d.x(),
                            u**3 * a.y() + 3 * u * u * t * b.y() + 3 * u * t * t * c.y() + t**3 * d.y()))
        elif verb == V.kClose_Verb:
            if len(cur) > 2:
                out.append(np.array(cur))
            cur = []
    if len(cur) > 2:
        out.append(np.array(cur))
    return out


def rdp(p: np.ndarray, tol: float) -> np.ndarray:
    """Ramer-Douglas-Peucker on an open polyline."""
    if len(p) < 3:
        return p
    a, b = p[0], p[-1]
    d = b - a
    n = float(np.hypot(*d))
    r = p - a
    dist = np.abs(d[0] * r[:, 1] - d[1] * r[:, 0]) / n if n > 1e-9 else np.hypot(*r.T)
    i = int(np.argmax(dist))
    if dist[i] <= tol:
        return np.array([a, b])
    return np.vstack([rdp(p[: i + 1], tol)[:-1], rdp(p[i:], tol)])


def thin(c: np.ndarray, tol: float) -> np.ndarray:
    """A closed polyline thinned: split at the point farthest from the start, both halves thinned."""
    far = int(np.argmax(np.hypot(*(c - c[0]).T)))
    a = rdp(c[: far + 1], tol)
    b = rdp(np.vstack([c[far:], c[:1]]), tol)
    return np.vstack([a[:-1], b[:-1]])


def compact_d(path: skia.Path, tol: float = 0.35, grid: float = 2.0) -> str:
    """SVG path data, y down, in units of 1/grid: M x y l dx dy ... z per contour."""
    parts, last = [], None
    for c in contours(path):
        q = np.round(thin(c, tol) * [grid, -grid]).astype(int)
        keep = [q[0]] + [q[i] for i in range(1, len(q)) if (q[i] != q[i - 1]).any()]
        if len(keep) < 3:
            continue
        q = np.array(keep)
        head = f"M{q[0][0]} {q[0][1]}" if last is None else f"m{q[0][0] - last[0]} {q[0][1] - last[1]}"
        body = "".join(f"{'' if dx < 0 else ' '}{dx}{'' if dy < 0 else ' '}{dy}" for dx, dy in np.diff(q, axis=0))
        parts.append(head + "l" + body.lstrip() + "z")
        last = q[0]
    return "".join(parts)
