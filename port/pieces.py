"""The story's strokes as pieces of the drawn outline.

Each glyph on a stage of the story is cut into one piece per stroke, and the pieces of a
glyph fill exactly its drawn outline. A piece is held as its stroke's median (N points)
and its outline sampled at K points in a fixed order: the left side, the end cap, the
right side and the start cap, each with the median position (u, 0 to 1) it belongs to.
The page carries a stroke into another by moving the median and each sample in the
median's frame, so every frame draws one continuous stroke, and the last frame of a move
is the piece itself.

Latin letters are cut along their measured strokes: each stem, bar, bowl, diagonal or
tail is one stroke through the junctions it crosses, serifs belong to the stroke they
finish, and a stroke takes the ink of its own width before the shorter strokes that meet
it. A glyph Byeonhwa drew is cut along the strokes it was drawn from.
"""

from __future__ import annotations

import math

import numpy as np
import skia

from measure import _seg_dist
from skeleton import Stroke, strokes

N = 24  # median points
S, C = 64, 24  # outline samples per side and per cap
K = 2 * S + 2 * C
STEP = 2.5  # units between the points a curve is cut into


# ---- paths ---------------------------------------------------------------------------------

def flatten(path: skia.Path, step: float = STEP) -> list[np.ndarray]:
    """Contours as polygons. Lines stay lines, so corners stay points; curves are cut into
    pieces about `step` long."""
    out, cur = [], []
    it = skia.Path.Iter(path, True)
    V = skia.Path.Verb

    def done():
        nonlocal cur
        q = np.array(cur, float)
        if len(q) > 2:
            keep = np.r_[True, np.hypot(*np.diff(q, axis=0).T) > 1e-6]
            q = q[keep]
            if len(q) > 1 and np.hypot(*(q[0] - q[-1])) < 1e-6:
                q = q[:-1]
            if len(q) > 2:
                out.append(q)
        cur = []

    while True:
        verb, pts = it.next()
        if verb == V.kDone_Verb:
            break
        p = [(q.x(), q.y()) for q in pts]
        if verb == V.kMove_Verb:
            done()
            cur = [p[0]]
        elif verb == V.kLine_Verb:
            cur.append(p[1])
        elif verb in (V.kQuad_Verb, V.kConic_Verb, V.kCubic_Verb):
            P = np.array(p, float)
            w = it.conicWeight() if verb == V.kConic_Verb else 1.0
            n = max(2, math.ceil(np.hypot(*np.diff(P, axis=0).T).sum() / step))
            for t in np.linspace(0, 1, n + 1)[1:]:
                if verb == V.kCubic_Verb:
                    u = 1 - t
                    q = u ** 3 * P[0] + 3 * u * u * t * P[1] + 3 * u * t * t * P[2] + t ** 3 * P[3]
                else:
                    a, b, c = (1 - t) ** 2, 2 * w * (1 - t) * t, t * t
                    q = (a * P[0] + b * P[1] + c * P[2]) / (a + b + c)
                cur.append(tuple(q))
        elif verb == V.kClose_Verb:
            done()
    done()
    return out


def area(poly: np.ndarray) -> float:
    x, y = poly[:, 0], poly[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


def to_path(polys) -> skia.Path:
    p = skia.Path()
    for q in polys:
        p.moveTo(*q[0])
        for v in q[1:]:
            p.lineTo(*v)
        p.close()
    return p


def op(a: skia.Path, b: skia.Path, how) -> skia.Path:
    """A boolean operation. skia gives up on some near-tangent outlines; then it tries the
    two simplified, and a union falls back to both outlines in one path."""
    for x, y in ((a, b), (skia.Simplify(a) or a, skia.Simplify(b) or b)):
        try:
            out = skia.Op(x, y, how)
            if out is not None:
                return out
        except RuntimeError:
            pass
    if how == skia.PathOp.kUnion_PathOp:
        out = skia.Path(a)
        out.addPath(b)
        out.setFillType(skia.PathFillType.kWinding)
        return out
    return skia.Path(a) if how == skia.PathOp.kDifference_PathOp else skia.Path()


def union(paths) -> skia.Path:
    out = skia.Path()
    for p in paths:
        out = op(out, p, skia.PathOp.kUnion_PathOp) if not out.isEmpty() else (skia.Simplify(p) or p)
    return out


def components(path: skia.Path) -> list[tuple[np.ndarray, list[np.ndarray]]]:
    """Each filled region of the path: its outer contour and the holes inside it, outer
    contours counter-clockwise (y up) and holes clockwise."""
    polys = [q for q in flatten(skia.Simplify(path) or path) if abs(area(q)) > 1.0]
    if not polys:
        return []
    # an outer contour is one that sits inside an even number of others
    paths = [to_path([q]) for q in polys]
    depth = [sum(1 for j, pj in enumerate(paths) if j != i and pj.contains(*_inner_point(q)))
             for i, q in enumerate(polys)]
    outs = [i for i in range(len(polys)) if depth[i] % 2 == 0]
    comps = {i: (polys[i] if area(polys[i]) > 0 else polys[i][::-1], []) for i in outs}
    for i in range(len(polys)):
        if depth[i] % 2 == 1:
            host = min((j for j in outs if paths[j].contains(*_inner_point(polys[i]))),
                       key=lambda j: abs(area(polys[j])), default=None)
            if host is not None:
                comps[host][1].append(polys[i] if area(polys[i]) < 0 else polys[i][::-1])
    return sorted(comps.values(), key=lambda c: -(area(c[0]) + sum(area(h) for h in c[1])))


def _inner_point(q: np.ndarray) -> tuple[float, float]:
    """A point just inside the polygon, beside its longest edge."""
    e = np.roll(q, -1, axis=0) - q
    i = int(np.argmax(np.hypot(*e.T)))
    m = q[i] + e[i] / 2
    n = np.array([-e[i][1], e[i][0]]) / max(np.hypot(*e[i]), 1e-9)
    s = 1.0 if area(q) > 0 else -1.0
    return tuple(m + n * s * 0.05)


def path_area(path: skia.Path) -> float:
    return sum(area(o) + sum(area(h) for h in hs) for o, hs in components(path))


def grow(path: skia.Path, d: float) -> skia.Path:
    """The path with `d` units added all round."""
    edge = skia.Path()
    skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=2 * d, StrokeJoin=skia.Paint.kRound_Join).getFillPath(path, edge)
    return op(path, edge, skia.PathOp.kUnion_PathOp)


def ribbon(c: np.ndarray, h: np.ndarray, chunk: int = 6, closed: bool = False) -> skia.Path:
    """The region within about h[i] of the median: the median in short runs, each stroked at
    the widest h along it and joined round, its two ends cut flat across, so the line where
    one stroke's piece meets the next runs straight across the stroke."""
    out = []
    n = len(c)
    for i in range(0, max(1, n - 1), chunk):
        run = c[i:i + chunk + 1]
        line = skia.Path()
        line.moveTo(*run[0])
        for q in run[1:]:
            line.lineTo(*q)
        if len(run) == 1:
            line.lineTo(run[0][0] + 0.01, run[0][1])
        fill = skia.Path()
        skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=2 * float(h[i:i + chunk + 1].max()),
                   StrokeCap=skia.Paint.kButt_Cap, StrokeJoin=skia.Paint.kRound_Join).getFillPath(line, fill)
        out.append(fill)
        j = min(i + chunk, n - 1)
        if 0 < j < n - 1 or (closed and j == n - 1):  # a round join where two runs meet
            r = float(min(h[max(0, j - 1):j + 2].max(), h[i:i + chunk + 1].max()))
            disc = skia.Path()
            disc.addCircle(float(c[j][0]), float(c[j][1]), r)
            out.append(disc)
    return union(out)


# ---- medians --------------------------------------------------------------------------------

def resample(pts: np.ndarray, n: int, closed: bool = False) -> np.ndarray:
    p = np.vstack([pts, pts[:1]]) if closed else np.asarray(pts, float)
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    if sl[-1] < 1e-6:
        return np.repeat(p[:1], n, axis=0)
    t = np.linspace(0, sl[-1], n + 1 if closed else n)
    q = np.stack([np.interp(t, sl, p[:, 0]), np.interp(t, sl, p[:, 1])], 1)
    return q[:-1] if closed else q


def length(pts: np.ndarray) -> float:
    return float(np.hypot(*np.diff(pts, axis=0).T).sum())


def smooth(pts: np.ndarray, passes: int = 2, closed: bool = False) -> np.ndarray:
    q = np.asarray(pts, float).copy()
    for _ in range(passes):
        if closed:
            q = (np.roll(q, 1, 0) + 2 * q + np.roll(q, -1, 0)) / 4
        else:
            q[1:-1] = (q[:-2] + 2 * q[1:-1] + q[2:]) / 4
    return q


def project(P: np.ndarray, c: np.ndarray):
    """For each point, the arc length along the median polyline of its nearest point, and
    its signed distance (positive to the left of the median's direction, y up)."""
    a, b = c[:-1], c[1:]
    ab = b - a
    L2 = np.maximum((ab ** 2).sum(1), 1e-12)
    seg = np.hypot(*ab.T)
    start = np.concatenate([[0], np.cumsum(seg)])[:-1]
    t = np.clip(((P[:, None, :] - a[None]) * ab[None]).sum(2) / L2[None], 0, 1)
    foot = a[None] + t[..., None] * ab[None]
    d = np.hypot(*(P[:, None, :] - foot).transpose(2, 0, 1))
    k = np.argmin(d, axis=1)
    i = np.arange(len(P))
    s = start[k] + t[i, k] * seg[k]
    cross = ab[k, 0] * (P[:, 1] - a[k, 1]) - ab[k, 1] * (P[:, 0] - a[k, 0])
    return s, np.sign(cross) * d[i, k]


def inside_run(c: np.ndarray, region: skia.Path, closed: bool) -> np.ndarray | None:
    """The longest stretch of the median inside the region (cyclic for a closed one)."""
    ins = np.array([region.contains(float(x), float(y)) for x, y in c])
    if ins.all():
        return c
    if not ins.any():
        return None
    n = len(c)
    best, best_len = None, 0
    starts = [i for i in range(n) if ins[i] and not ins[i - 1]] if closed else \
        [i for i in range(n) if ins[i] and (i == 0 or not ins[i - 1])]
    for s0 in starts:
        k = s0
        run = []
        while ins[k % n] and len(run) < n:
            run.append(k % n)
            k += 1
            if not closed and k >= n:
                break
        if len(run) > best_len:
            best, best_len = run, len(run)
    return c[best] if best_len >= 2 else None


# ---- sampling ---------------------------------------------------------------------------------

def _turns(q: np.ndarray, closed: bool) -> np.ndarray:
    """The turn at each point of a polyline, in radians."""
    a = q - (np.roll(q, 1, 0) if closed else np.vstack([q[:1], q[:-1]]))
    b = (np.roll(q, -1, 0) if closed else np.vstack([q[1:], q[-1:]])) - q
    ang = np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1))
    ok = (np.hypot(*a.T) > 1e-9) & (np.hypot(*b.T) > 1e-9)
    return np.where(ok, np.abs(ang), 0.0)


def place(chain: np.ndarray, n: int, R: float = 24.0, corner: float = 0.45) -> np.ndarray:
    """n points along an open chain, both ends included: spaced by arc length plus R per
    radian of turn, so round ends get more points than straight sides, and every corner
    sharper than `corner` radians lands on a point."""
    if len(chain) < 2 or n < 2:
        return np.repeat(chain[:1], n, axis=0)
    seg = np.hypot(*np.diff(chain, axis=0).T)
    turn = _turns(chain, False)
    turn[0] = turn[-1] = 0
    lam = np.concatenate([[0], np.cumsum(seg + R * (turn[:-1] + turn[1:]) / 2)])
    if lam[-1] < 1e-9:
        return np.repeat(chain[:1], n, axis=0)
    at = np.interp(lam, np.linspace(0, lam[-1], n), np.arange(n))  # each vertex's sample position
    anchors = {0: 0, n - 1: len(chain) - 1}  # sample index: chain vertex
    for v in sorted(np.flatnonzero(turn > corner), key=lambda v: -turn[v]):
        for j in sorted({int(np.floor(at[v])), int(np.ceil(at[v]))}, key=lambda j: abs(j - at[v])):
            if j in anchors or j <= 0 or j >= n - 1:
                continue
            below = [anchors[k] for k in anchors if k < j]
            above = [anchors[k] for k in anchors if k > j]
            if max(below) < v < min(above):
                anchors[j] = v
                break
    out = np.empty((n, 2))
    keys = sorted(anchors)
    for a, b in zip(keys[:-1], keys[1:]):
        out[a:b + 1] = place_even(chain[anchors[a]:anchors[b] + 1], b - a + 1, R)
    return out


def place_even(chain: np.ndarray, n: int, R: float) -> np.ndarray:
    seg = np.hypot(*np.diff(chain, axis=0).T)
    if len(chain) < 2 or seg.sum() < 1e-9:
        return np.repeat(chain[:1], n, axis=0)
    turn = _turns(chain, False)
    turn[0] = turn[-1] = 0
    lam = np.concatenate([[0], np.cumsum(seg + R * (turn[:-1] + turn[1:]) / 2)])
    want = np.linspace(0, lam[-1], n)
    return np.stack([np.interp(want, lam, chain[:, 0]), np.interp(want, lam, chain[:, 1])], 1)


def _cyc(poly: np.ndarray, i: int, j: int) -> np.ndarray:
    """The points of a closed polygon from index i to index j going forward, both included."""
    n = len(poly)
    return poly[[(i + k) % n for k in range(((j - i) % n) + 1)]]


def _ray_hit(poly: np.ndarray, o: np.ndarray, d: np.ndarray) -> int:
    """The polygon point nearest to where a ray from o along d last leaves the polygon."""
    a, b = poly, np.roll(poly, -1, 0)
    e = b - a
    den = d[0] * e[:, 1] - d[1] * e[:, 0]
    with np.errstate(divide="ignore", invalid="ignore"):
        t = ((a[:, 0] - o[0]) * e[:, 1] - (a[:, 1] - o[1]) * e[:, 0]) / den
        s = ((a[:, 0] - o[0]) * d[1] - (a[:, 1] - o[1]) * d[0]) / den
    ok = (np.abs(den) > 1e-12) & (t >= 0) & (s >= 0) & (s <= 1)
    if not ok.any():
        return int(np.argmin(np.hypot(*(poly - o).T)))
    k = np.flatnonzero(ok)[np.argmin(t[ok])]  # the first crossing: where the stroke ends
    hit = o + d * t[k]
    return int(np.argmin(np.hypot(*(poly - hit).T)))


def _ray_first(poly: np.ndarray, o: np.ndarray, d: np.ndarray):
    """Where a ray from o along d first crosses the polygon, and the polygon point nearest it."""
    a, b = poly, np.roll(poly, -1, 0)
    e = b - a
    den = d[0] * e[:, 1] - d[1] * e[:, 0]
    with np.errstate(divide="ignore", invalid="ignore"):
        t = ((a[:, 0] - o[0]) * e[:, 1] - (a[:, 1] - o[1]) * e[:, 0]) / den
        s = ((a[:, 0] - o[0]) * d[1] - (a[:, 1] - o[1]) * d[0]) / den
    ok = (np.abs(den) > 1e-12) & (t > 1e-6) & (s >= 0) & (s <= 1)
    if not ok.any():
        return None
    k = np.flatnonzero(ok)[np.argmin(t[ok])]
    hit = o + d * t[k]
    return float(t[k]), int(np.argmin(np.hypot(*(poly - hit).T)))


def _cut(outer: np.ndarray, hole: np.ndarray, c: np.ndarray) -> np.ndarray:
    """One contour from an outer contour and a hole inside it, joined by a slit: across
    one of the median's ends where that crosses the ink from the hole to the outside, as
    where an e's bar meets its bowl, else wherever the two contours come nearest."""
    best = None
    for k in (0, -1):
        o = c[k]
        t = c[1] - c[0] if k == 0 else c[-1] - c[-2]
        n = np.array([-t[1], t[0]]) / max(np.hypot(*t), 1e-9)
        for sgn in (1.0, -1.0):
            h, w = _ray_first(hole, o, n * sgn), _ray_first(outer, o, -n * sgn)
            if h and w and (best is None or h[0] + w[0] < best[0]):
                best = (h[0] + w[0], w[1], h[1])
    dd = np.hypot(*(outer[:, None, :] - hole[None]).transpose(2, 0, 1))
    io2, ih2 = np.unravel_index(np.argmin(dd), dd.shape)
    if best is None or best[0] > 2.5 * dd[io2, ih2] + 20:
        best = (dd[io2, ih2], int(io2), int(ih2))
    _, io, ih = best
    h = np.roll(hole, -ih, axis=0)
    return np.vstack([outer[:io + 1], h, h[:1], outer[io:]])


def sample(piece: skia.Path, med: np.ndarray, closed: bool, digits: int = 1) -> dict | None:
    """A piece as its median (N points) and K outline samples with the median position
    each belongs to. Coordinates y up, as the piece's."""
    comps = components(piece)
    if not comps:
        return None
    outer, holes = comps[0]
    c = smooth(resample(med, max(8, int(length(med) / 3) + 2), closed), 3, closed)
    if closed and holes:  # a ring: a bowl round its counter
        hole = max(holes, key=lambda h: abs(area(h)))
        poly = outer
        for h in holes:
            if h is not hole:
                poly = _cut(poly, h, c)
        return _sample_ring(poly, hole, c, digits)
    run = inside_run(c, piece, closed)  # the median within the piece: a bar ends at the stems
    if run is not None and len(run) >= 3:
        c = smooth(resample(run, max(8, int(length(run) / 3) + 2)), 2)
    else:
        c = c[:1] if run is None else run[:1]
    poly = outer
    for h in holes:
        poly = _cut(poly, h, c)
    if len(c) < 2 or length(c) < 6:  # a dot: its median along its longest reach
        q = poly
        d = np.hypot(*(q[:, None, :] - q[None]).transpose(2, 0, 1))
        i, j = np.unravel_index(np.argmax(d), d.shape)
        mid = q.mean(0)
        ax = (q[j] - q[i]) / max(d[i, j], 1e-9)
        c = np.array([mid - ax * d[i, j] * 0.25, mid + ax * d[i, j] * 0.25])
        if med is not None and np.dot(med[-1] - med[0], ax) < 0:
            c = c[::-1]
        c = resample(c, 8)
    side_l, cap_e, side_r, cap_s = _split4(poly, c) or _split_tips(poly, c)
    pts = np.vstack([place(side_l, S + 1)[:-1], place(cap_e, C + 1)[:-1],
                     place(side_r, S + 1)[:-1], place(cap_s, C + 1)[:-1]])
    return _record(pts, c, False, digits=digits)


def _split4(poly: np.ndarray, c: np.ndarray):
    """The outline cut where the lines across the median's two ends meet it: the left side
    from the start's line to the end's, the end cap, the right side back, the start cap.
    Left is where the normal (-dy, dx) of the median's direction points."""
    hits = []  # (edge index, place along the edge, which)
    # each line crosses the median a little inside its end, so a flat end the median
    # reaches is not the line itself
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(c, axis=0).T))])
    d = min(6.0, 0.05 * sl[-1])
    at_ = lambda x: np.array([np.interp(x, sl, c[:, 0]), np.interp(x, sl, c[:, 1])])  # noqa: E731
    o0, o1 = at_(d), at_(sl[-1] - d)
    for k, o, t in ((0, o0, at_(d + 1) - o0), (1, o1, o1 - at_(sl[-1] - d - 1))):
        n = np.array([-t[1], t[0]]) / max(np.hypot(*t), 1e-9)
        a, b = poly, np.roll(poly, -1, 0)
        e = b - a
        den = n[0] * e[:, 1] - n[1] * e[:, 0]
        with np.errstate(divide="ignore", invalid="ignore"):
            tt = ((a[:, 0] - o[0]) * e[:, 1] - (a[:, 1] - o[1]) * e[:, 0]) / den
            ss = ((a[:, 0] - o[0]) * n[1] - (a[:, 1] - o[1]) * n[0]) / den
        ok = (np.abs(den) > 1e-12) & (ss >= 0) & (ss < 1)
        for side, sel in (("l", ok & (tt >= 0)), ("r", ok & (tt < 0))):
            if not sel.any():
                return None
            i = np.flatnonzero(sel)[np.argmin(np.abs(tt[sel]))]
            hits.append((int(i), float(ss[i]), side + str(k)))
    # the outline with the four points put in, and where each is
    pts, at = [], {}
    for i in range(len(poly)):
        pts.append(poly[i])
        for _, sv, name in sorted((h for h in hits if h[0] == i), key=lambda h: h[1]):
            q = poly[i] + (poly[(i + 1) % len(poly)] - poly[i]) * sv
            at[name] = len(pts)
            pts.append(q)
    q = np.array(pts)
    order = sorted(at, key=lambda nm: at[nm])
    i0 = order.index("l0")
    cyc = order[i0:] + order[:i0]
    if cyc == ["l0", "r0", "r1", "l1"]:  # it runs the other way round
        q = q[::-1]
        at = {nm: len(q) - 1 - v for nm, v in at.items()}
    elif cyc != ["l0", "l1", "r1", "r0"]:
        return None
    seg = lambda x, y: _cyc(q, at[x], at[y])  # noqa: E731
    # left side l0 to l1, end cap l1 to r1, right side r1 to r0, start cap r0 to l0
    return seg("l0", "l1"), seg("l1", "r1"), seg("r1", "r0"), seg("r0", "l0")


def _split_tips(poly: np.ndarray, c: np.ndarray):
    """The same four parts where the lines across the ends do not cut the outline cleanly
    (an end in a junction, a hook): the outline split at the tips the median points to,
    and each cap the stretch whose nearest median point is an end."""
    L = length(c)
    t0 = (c[1] - c[0]) / max(np.hypot(*(c[1] - c[0])), 1e-9)
    t1 = (c[-1] - c[-2]) / max(np.hypot(*(c[-1] - c[-2])), 1e-9)
    i0 = _ray_hit(poly, c[0], -t0)
    i1 = _ray_hit(poly, c[-1], t1)
    if i0 == i1:
        i1 = (i0 + len(poly) // 2) % len(poly)
    A, B = _cyc(poly, i0, i1), _cyc(poly, i1, i0)  # A runs from the start's tip to the end's
    _, vA = project(A, c)
    left, right = (A, B) if np.mean(vA) > 0 else (B[::-1], A[::-1])
    sl, _ = project(left, c)
    sr, _ = project(right, c)
    eps = 1e-6 * max(L, 1)
    l0 = int(np.argmax(sl > eps)) if (sl > eps).any() else 0
    l1 = len(sl) - 1 - int(np.argmax(sl[::-1] < L - eps)) if (sl < L - eps).any() else len(sl) - 1
    r0 = int(np.argmax(sr < L - eps)) if (sr < L - eps).any() else 0
    r1 = len(sr) - 1 - int(np.argmax(sr[::-1] > eps)) if (sr > eps).any() else len(sr) - 1
    l0, l1 = min(l0, l1), max(l0, l1)
    r0, r1 = min(r0, r1), max(r0, r1)
    side_l = left[l0:l1 + 1] if l1 > l0 else left[l0:l0 + 2]
    side_r = right[r0:r1 + 1] if r1 > r0 else right[r0:r0 + 2]
    return side_l, np.vstack([left[l1:], right[1:r0 + 1]]), side_r, np.vstack([right[r1:], left[1:l0 + 1]])


def _sample_ring(outer: np.ndarray, hole: np.ndarray, c: np.ndarray, digits: int = 1) -> dict:
    """A ring: the outer contour is the left side and the counter the right, and both caps
    lie on one cut across the ring where it is thinnest. The median starts at the cut and
    runs the way the outer contour does."""
    dd = np.hypot(*(outer[:, None, :] - hole[None]).transpose(2, 0, 1))
    io, ih = (int(v) for v in np.unravel_index(np.argmin(dd), dd.shape))
    mid = (outer[io] + hole[ih]) / 2
    c = np.roll(c, -int(np.argmin(np.hypot(*(c - mid).T))), axis=0)
    lq = np.vstack([np.roll(outer, -io, axis=0), outer[io:io + 1]])  # counter-clockwise, y up
    rq = np.vstack([np.roll(hole, -ih, axis=0), hole[ih:ih + 1]])  # clockwise
    cc = np.vstack([c, c[:1]])
    s, _ = project(lq[1:len(lq) // 4], cc)
    if np.median(s) > length(cc) / 2:  # the median runs the other way round
        c = np.vstack([c[:1], c[1:][::-1]])
        cc = np.vstack([c, c[:1]])
    pts = np.vstack([place(lq, S + 1)[:-1], place(np.array([lq[-1], rq[0]]), C + 1)[:-1],
                     place(rq, S + 1)[:-1], place(np.array([rq[-1], lq[0]]), C + 1)[:-1]])
    L = length(cc)
    u = np.empty(K)
    for a, b, flip in ((0, S, False), (S + C, 2 * S + C, True)):
        sl, _ = project(pts[a:b], cc)
        q = len(sl) // 4
        sl[:q] = np.where(sl[:q] > 0.75 * L, 0.0, sl[:q])  # just behind the cut
        sl[-q:] = np.where(sl[-q:] < 0.25 * L, L, sl[-q:])
        sl = sl[::-1] if flip else sl
        sl = np.maximum.accumulate(sl)
        u[a:b] = (sl[::-1] if flip else sl) / L
    u[S:S + C] = 1.0
    u[2 * S + C:] = 0.0
    return _record(pts, cc, True, u, digits)


def _record(pts: np.ndarray, c: np.ndarray, ring: bool, u: np.ndarray | None = None, digits: int = 1) -> dict:
    """Median and samples, y down for the page, each sample with u from its projection on
    the median, kept in order along each side."""
    m = resample(c, N)
    if u is None:
        s, _ = project(pts, m)
        u = np.clip(s / max(length(m), 1e-9), 0, 1)
        for a, b, sgn in ((0, S, 1), (S + C, 2 * S + C, -1)):
            u[a:b] = np.maximum.accumulate(u[a:b] * sgn) * sgn
    out = np.empty((K, 3))
    out[:, 0] = pts[:, 0]
    out[:, 1] = -pts[:, 1]
    out[:, 2] = np.round(u * 1000)
    mm = np.column_stack([m[:, 0], -m[:, 1]])
    num = (lambda v: int(round(float(v)))) if digits == 0 else (lambda v: round(float(v), digits))
    return {"m": [round(float(v), 1) for v in mm.ravel()],
            "o": [num(v) if i % 3 < 2 else int(v) for i, v in enumerate(out.ravel())],
            "c": int(ring)}


# ---- cutting a glyph into pieces --------------------------------------------------------------

def partition(ink: skia.Path, regions: list[skia.Path], exclusive: bool) -> list[skia.Path]:
    """Each region's share of the ink. Exclusive: a region takes only what the regions
    before it left. Ink no region took goes to the piece it touches most, and a piece in
    several parts keeps its largest and gives the rest away the same way."""
    ink = skia.Simplify(ink) or ink
    pieces, taken = [], skia.Path()
    for r in regions:
        p = op(ink, r, skia.PathOp.kIntersect_PathOp)
        if exclusive and not taken.isEmpty():
            p = op(p, taken, skia.PathOp.kDifference_PathOp)
        pieces.append(p)
        taken = op(taken, p, skia.PathOp.kUnion_PathOp) if not taken.isEmpty() else p
    for _ in range(4):
        rest = op(ink, union(pieces), skia.PathOp.kDifference_PathOp)
        loose = [to_path([o] + hs) for o, hs in components(rest) if abs(area(o)) > 0.5]
        for i, p in enumerate(pieces):
            comps = components(p)
            if len(comps) > 1:
                pieces[i] = to_path([comps[0][0]] + comps[0][1])
                loose += [to_path([o] + hs) for o, hs in comps[1:]]
        if not loose:
            break
        for bit in loose:
            near = grow(bit, 3.0)
            share = [path_area(op(near, p, skia.PathOp.kIntersect_PathOp)) if not p.isEmpty() else 0 for p in pieces]
            if max(share, default=0) <= 0:
                continue
            k = int(np.argmax(share))
            pieces[k] = union([pieces[k], bit])
    if exclusive:
        pieces = unsliver(pieces)
    return pieces


def shrink(path: skia.Path, d: float) -> skia.Path:
    """The path with `d` units taken off all round."""
    edge = skia.Path()
    skia.Paint(Style=skia.Paint.kStroke_Style, StrokeWidth=2 * d, StrokeJoin=skia.Paint.kRound_Join).getFillPath(path, edge)
    return op(path, edge, skia.PathOp.kDifference_PathOp)


def unsliver(pieces: list[skia.Path], d: float = 4.0) -> list[skia.Path]:
    """A cut along a stroke's edge leaves a sliver on the next piece, which shows as a spike
    when the pieces move apart. A part of a piece narrower than 2d that another piece
    touches goes to that piece; the letter's own sharp corners touch no other piece and stay."""
    pieces = list(pieces)
    for i in range(len(pieces)):
        p = pieces[i]
        if p.isEmpty():
            continue
        body = op(grow(shrink(p, d), d), p, skia.PathOp.kIntersect_PathOp)
        thin = op(p, body, skia.PathOp.kDifference_PathOp)
        for o, hs in components(thin):
            if abs(area(o)) < 0.5:
                continue
            bit = to_path([o] + hs)
            near = grow(bit, 1.5)
            share = [path_area(op(near, q, skia.PathOp.kIntersect_PathOp)) if j != i and not q.isEmpty() else 0
                     for j, q in enumerate(pieces)]
            if max(share, default=0) <= 0.5:
                continue
            k = int(np.argmax(share))
            rest = op(pieces[i], bit, skia.PathOp.kDifference_PathOp)
            if len(components(rest)) != 1:  # it would cut the piece in two
                continue
            pieces[i] = rest
            pieces[k] = union([pieces[k], bit])
    return pieces


def merged(sts: list[Stroke], stem: float) -> list[Stroke]:
    """Thinning splits a stroke where another meets it: an H's stems are four halves.
    Ends that meet at one junction and run on within 35 degrees are one stroke again,
    the straightest pairs first."""
    def heading(st, k):  # out of the stroke at end k
        q = st.pts if k == 1 else st.pts[::-1]
        sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q[::-1], axis=0).T))])
        d = min(0.8 * stem, sl[-1])
        rq = q[::-1]
        back = np.array([np.interp(d, sl, rq[:, 0]), np.interp(d, sl, rq[:, 1])])
        v = q[-1] - back
        return v / max(np.hypot(*v), 1e-9)

    sts = list(sts)
    while True:
        ends = [(i, k) for i, st in enumerate(sts) for k in (0, 1) if not st.closed and st.ends[k] == "junction"]
        best = None
        for x in range(len(ends)):
            for y in range(x + 1, len(ends)):
                (i, ki), (j, kj) = ends[x], ends[y]
                if i == j:
                    continue
                Pi = sts[i].pts[0 if ki == 0 else -1]
                Pj = sts[j].pts[0 if kj == 0 else -1]
                if math.dist(Pi, Pj) > 0.6 * stem:
                    continue
                qa = sts[i].pts[::-1] if ki == 0 else sts[i].pts
                qb = sts[j].pts if kj == 0 else sts[j].pts[::-1]
                if math.dist(qa[0], qb[-1]) < 0.6 * stem:  # it would close on itself, round a counter
                    continue
                hi, hj = heading(sts[i], ki), -heading(sts[j], kj)
                turn = math.degrees(math.acos(max(-1.0, min(1.0, float(np.dot(hi, hj))))))
                if turn <= 35 and (best is None or turn < best[0]):
                    best = (turn, i, ki, j, kj)
        if best is None:
            return sts
        _, i, ki, j, kj = best
        a, b = sts[i], sts[j]
        qa = a.pts if ki == 1 else a.pts[::-1]
        qb = b.pts if kj == 0 else b.pts[::-1]
        mid = (qa[-1] + qb[0]) / 2
        st = Stroke(np.vstack([qa[:-1], mid, qb[1:]]), False, [a.ends[1 - ki], b.ends[1 - kj]])
        sts = [s for n, s in enumerate(sts) if n not in (i, j)] + [st]


def latin_strokes(font, g: str, stem: float) -> list[Stroke]:
    """The strokes Byeonhwa measures in a Latin letter, whole: thinning's spurs shorter than
    2 stems (serifs, the nubs of a junction) are pruned, and halves are joined."""
    try:
        sts = strokes(font, g, 2.0 * stem / 0.9)
    except Exception:  # noqa: BLE001 - a space or a glyph the thinning cannot read
        return []
    sts = merged(sts, stem)
    # a serif belongs to the stroke it finishes: thinning keeps it as a short bar across
    # that stroke's end, or as a short spur off the end at more than 60 degrees
    keep = []
    for i, st in enumerate(sts):
        L = length(st.pts)
        if st.closed or L >= 4 * stem:
            keep.append(st)
            continue
        mid = resample(st.pts, 3)[1]
        serif = False
        for j, o in enumerate(sts):
            if j == i or o.closed or length(o.pts) < 1.5 * L:
                continue
            for k in (0, -1):
                e = o.pts[k]
                if math.dist(mid, e) < 0.6 * stem:
                    serif = True
                for kk in (0, -1):
                    if st.ends[kk] == "junction" and st.ends[-1 - kk] != "junction" and L < 2.4 * stem \
                            and math.dist(st.pts[kk], e) < 0.6 * stem:
                        d1 = resample(st.pts if kk == 0 else st.pts[::-1], 3)
                        d2 = resample(o.pts if k == -1 else o.pts[::-1], 3)
                        u1, u2 = d1[-1] - d1[0], d2[-1] - d2[1]
                        cos = np.dot(u1, u2) / max(np.hypot(*u1) * np.hypot(*u2), 1e-9)
                        if cos < 0.5:
                            serif = True
        if not serif:
            keep.append(st)
    return keep


def halves(st: Stroke) -> list[Stroke]:
    q = st.pts
    sl = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))])
    k = int(np.clip(np.searchsorted(sl, sl[-1] / 2), 1, len(q) - 1))
    mid = q[k - 1] + (q[k] - q[k - 1]) * ((sl[-1] / 2 - sl[k - 1]) / max(sl[k] - sl[k - 1], 1e-9))
    return [Stroke(np.vstack([q[:k], mid]), False, [st.ends[0], "junction"]),
            Stroke(np.vstack([mid, q[k:]]), False, ["junction", st.ends[1]])]


def latin_pieces(font, g: str, stem: float) -> list[dict]:
    """A Latin letter cut into its strokes, as records for the page."""
    path = font.skpath(g)
    if path.isEmpty():
        return []
    polys = font.polys(g, 16)
    sts = latin_strokes(font, g, stem)
    if not sts:
        return []
    for _ in range(3):
        meds = []
        for st in sts:
            c = resample(st.pts, max(8, int(length(st.pts) / 4) + 2), st.closed)
            h = _seg_dist(c, polys)
            h = np.minimum(h, 1.2 * np.percentile(h, 75)) + 2.5  # not far into the strokes it crosses
            meds.append((st, c, h))
        # a stroke takes the ink of its own width before the strokes that end on it, and
        # before shorter ones
        meds.sort(key=lambda m: (sum(e == "junction" for e in m[0].ends), -length(m[1])))
        regions = [ribbon(np.vstack([c, c[:1]]), np.r_[h, h[:1]], closed=True) if st.closed else ribbon(c, h)
                   for st, c, h in meds]
        cut = partition(path, regions, exclusive=True)
        # an open stroke that closes round a counter (an e drawn in one line) is two strokes
        whole = [m[0] for m, p in zip(meds, cut) if m[0].closed or not any(hs for _, hs in components(p))]
        parts = [h for m, p in zip(meds, cut) if not m[0].closed and any(hs for _, hs in components(p))
                 for h in halves(m[0])]
        if not parts:
            break
        sts = whole + parts
    out = []
    for (st, c, h), p in zip(meds, cut):
        if p.isEmpty() or path_area(p) < 4.0:
            continue
        r = sample(p, st.pts, st.closed, digits=0)  # a letter is set small: whole units are fine
        if r:
            out.append(r)
    return out


def drawn_pieces(drawn: skia.Path, parts: list[tuple[skia.Path, np.ndarray, bool]]) -> list[dict]:
    """A glyph Byeonhwa drew, cut along the strokes it was drawn from: each stroke's own
    drawing clipped to the glyph's outline. Strokes overlap where they cross."""
    regions = [grow(p, 1.5) for p, _, _ in parts]
    pieces = partition(drawn, regions, exclusive=False)
    out = []
    for (_, med, closed), p in zip(parts, pieces):
        r = sample(p, med, closed) if not p.isEmpty() else None
        if r:
            out.append(r)
    return out
