"""Stroke medians from a CJK font that keeps its strokes as overlapping contours.

Noto Sans CJK's variable font draws most strokes as their own contour, so each contour
(with its holes) is thinned to a one-pixel skeleton on its own, the skeleton is split
into paths between ends and junctions, and every end is marked free or joined: joined
when it lies inside another contour's ink.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import skia

from glyphs import Font, area, ray

SCALE = 1.0  # raster pixels per em unit
PAD = 4


@dataclass
class Stroke:
    pts: np.ndarray  # N x 2, em units, y up
    closed: bool = False
    ends: list[str] = field(default_factory=lambda: ["free", "free"])  # free | joined | junction
    heavy: float = 0.0  # source width at mid-length in the heavy master, in heavy stems (heavy_widths)
    kind: str = ""  # set when drawing splits a stroke: "dot", or "roof" (a bar ending in a 横钩 at hook)
    hook: tuple | None = None  # for "roof": the hook's tip in source units, at the stroke's last point


def _pieces(polys):
    """Group contours into pieces: each outer contour with the holes inside it."""
    signs = [np.sign(area(p)) for p in polys]
    outer_sign = signs[int(np.argmax([abs(area(p)) for p in polys]))]
    outers = [i for i, s in enumerate(signs) if s == outer_sign]
    groups = {i: [polys[i]] for i in outers}
    for i, s in enumerate(signs):
        if s == outer_sign:
            continue
        pt = polys[i][0]
        best = None
        for j in outers:
            path = _skpath([polys[j]])
            if path.contains(*pt) and (best is None or abs(area(polys[j])) < abs(area(polys[best]))):
                best = j
        if best is not None:
            groups[best].append(polys[i])
    return list(groups.values())


def _skpath(polys) -> skia.Path:
    p = skia.Path()
    for poly in polys:
        p.moveTo(*poly[0])
        for q in poly[1:]:
            p.lineTo(*q)
        p.close()
    return p


def _raster(polys):
    allp = np.vstack(polys)
    x0, y0 = allp.min(0) - PAD / SCALE
    x1, y1 = allp.max(0) + PAD / SCALE
    w, h = int(math.ceil((x1 - x0) * SCALE)), int(math.ceil((y1 - y0) * SCALE))
    surf = skia.Surface(w, h)
    c = surf.getCanvas()
    c.clear(skia.ColorBLACK)
    c.translate(-x0 * SCALE, y1 * SCALE)
    c.scale(SCALE, -SCALE)
    c.drawPath(_skpath(polys), skia.Paint(Color=skia.ColorWHITE, AntiAlias=False))
    img = surf.makeImageSnapshot().toarray()[:, :, 0] > 127
    to_em = lambda r, col: (x0 + (col + 0.5) / SCALE, y1 - (r + 0.5) / SCALE)
    return img, to_em


def thin(img: np.ndarray) -> np.ndarray:
    """Zhang-Suen thinning."""
    img = img.astype(np.uint8)
    while True:
        changed = False
        for step in (0, 1):
            P = np.pad(img, 1)
            n = [P[:-2, 1:-1], P[:-2, 2:], P[1:-1, 2:], P[2:, 2:], P[2:, 1:-1], P[2:, :-2], P[1:-1, :-2], P[:-2, :-2]]
            B = sum(x.astype(np.int16) for x in n)
            A = sum(((n[i] == 0) & (n[(i + 1) % 8] == 1)).astype(np.int16) for i in range(8))
            p2, p4, p6, p8 = n[0], n[2], n[4], n[6]
            if step == 0:
                c = (p2 * p4 * p6 == 0) & (p4 * p6 * p8 == 0)
            else:
                c = (p2 * p4 * p8 == 0) & (p2 * p6 * p8 == 0)
            m = (img == 1) & (B >= 2) & (B <= 6) & (A == 1) & c
            if m.any():
                img[m] = 0
                changed = True
        if not changed:
            return img.astype(bool)


NB = [(-1, 0), (0, 1), (1, 0), (0, -1), (-1, 1), (1, 1), (1, -1), (-1, -1)]  # 4-neighbours first


def _graph(sk: np.ndarray):
    """Split a skeleton into paths of pixels between nodes (ends and junctions)."""
    on = set(zip(*np.nonzero(sk)))
    nbrs = {p: [(p[0] + d[0], p[1] + d[1]) for d in NB if (p[0] + d[0], p[1] + d[1]) in on] for p in on}
    node_px = {p for p in on if len(nbrs[p]) != 2}
    # cluster adjacent node pixels into one node
    node_of, nodes = {}, []
    for p in node_px:
        if p in node_of:
            continue
        stack, members = [p], []
        node_of[p] = len(nodes)
        while stack:
            q = stack.pop(); members.append(q)
            for r in nbrs[q]:
                if r in node_px and r not in node_of:
                    node_of[r] = len(nodes); stack.append(r)
        nodes.append(members)
    edges, seen = [], set()
    for k, members in enumerate(nodes):
        for p in members:
            for q in nbrs[p]:
                if q in node_px or q in seen:
                    continue
                path, prev, cur = [p, q], p, q
                seen.add(q)
                while cur not in node_px:
                    nxt = [r for r in nbrs[cur] if r != prev and r not in seen or (r in node_px and r != prev)]
                    if not nxt:
                        break
                    nxt.sort(key=lambda r: (r not in node_px, abs(r[0] - cur[0]) + abs(r[1] - cur[1])))
                    prev, cur = cur, nxt[0]
                    path.append(cur)
                    if cur not in node_px:
                        seen.add(cur)
                end = node_of.get(cur)
                edges.append([k, end, path])
    # loops with no node at all
    for p in on - node_px - seen:
        if p in seen:
            continue
        path, prev, cur = [p], None, p
        seen.add(p)
        while True:
            nxt = [r for r in nbrs[cur] if r != prev and r not in seen]
            if not nxt:
                break
            prev, cur = cur, nxt[0]
            seen.add(cur); path.append(cur)
        edges.append([None, None, path + [p]])
    return nodes, edges


def _degree(edges, n):
    return sum((e[0] == n) + (e[1] == n) for e in edges)


def _prune(nodes, edges, spur: float):
    """Drop short spurs that run from a junction to a free end, then join paths through
    nodes left with two paths."""
    for _ in range(3):
        deg = {}
        for e in edges:
            for n in e[:2]:
                if n is not None:
                    deg[n] = deg.get(n, 0) + 1
        keep = []
        for e in edges:
            a, b, path = e
            ends = [deg.get(a, 0), deg.get(b, 0)]
            if len(path) < spur and 1 in ends and max(ends) >= 3:
                continue
            if a is not None and a == b and len(path) < spur:
                continue
            keep.append(e)
        edges = keep
    # merge through degree-2 nodes
    changed = True
    while changed:
        changed = False
        for n in range(len(nodes)):
            touching = [e for e in edges if n in e[:2]]
            if len(touching) == 2 and touching[0] is not touching[1]:
                e1, e2 = touching
                p1 = e1[2] if e1[1] == n else e1[2][::-1]
                p2 = e2[2] if e2[0] == n else e2[2][::-1]
                a = e1[0] if e1[1] == n else e1[1]
                b = e2[1] if e2[0] == n else e2[0]
                edges = [e for e in edges if e is not e1 and e is not e2]
                if a == n and b == n:
                    edges.append([None, None, p1 + p2[1:]])
                else:
                    edges.append([a, b, p1 + p2[1:]])
                changed = True
                break
    return edges


def _smooth(pts: np.ndarray, k: int = 4, closed: bool = False) -> np.ndarray:
    if len(pts) < 2 * k + 2:
        return pts
    if closed:
        ext = np.vstack([pts[-k:], pts, pts[:k]])
        ker = np.ones(2 * k + 1) / (2 * k + 1)
        return np.stack([np.convolve(ext[:, i], ker, "valid") for i in (0, 1)], 1)
    out = pts.copy()
    for i in range(1, len(pts) - 1):
        r = min(k, i, len(pts) - 1 - i)
        out[i] = pts[i - r:i + r + 1].mean(0)
    return out


def rdp(pts: np.ndarray, tol: float) -> np.ndarray:
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    d = b - a
    L = np.hypot(*d)
    if L < 1e-9:
        dist = np.hypot(*(pts - a).T)
    else:
        dist = np.abs(d[0] * (pts[:, 1] - a[1]) - d[1] * (pts[:, 0] - a[0])) / L
    i = int(np.argmax(dist))
    if dist[i] > tol:
        return np.vstack([rdp(pts[:i + 1], tol)[:-1], rdp(pts[i:], tol)])
    return np.array([a, b])


def _ray_exit(path: skia.Path, start, direction, limit: float) -> float:
    """How far from start along direction until the point leaves the path's fill."""
    d = np.asarray(direction) / np.hypot(*direction)
    step = 1.0
    t = 0.0
    while t < limit and path.contains(*(np.asarray(start) + d * (t + step))):
        t += step
    return t


def strokes(font: Font, ch: str, stroke_w: float) -> list[Stroke]:
    polys = font.polys(ch, 16)
    pieces = _pieces(polys)
    skpaths = [_skpath(p) for p in pieces]
    out = []
    for i, piece in enumerate(pieces):
        before = len(out)
        img, to_em = _raster(piece)
        sk = thin(img)
        nodes, edges = _graph(sk)
        edges = _prune(nodes, edges, spur=0.9 * stroke_w * SCALE)
        deg = {}
        for e in edges:
            for n in e[:2]:
                if n is not None:
                    deg[n] = deg.get(n, 0) + 1
        others = skia.Path()
        for j, sp in enumerate(skpaths):
            if j != i:
                others.addPath(sp)
        for a, b, path in edges:
            # a ring traced from a node back to itself is closed when nothing else meets there
            closed = (a is None and b is None) or (a == b and deg.get(a, 0) == 2)
            pts = np.array([to_em(r, c) for r, c in path], float)
            if len(pts) < 3:
                continue
            pts = _smooth(pts, 5, closed)
            if closed:
                pts = rdp(np.vstack([pts, pts[:1]]), 2.0)[:-1]
                out.append(Stroke(pts, True, ["closed", "closed"]))
                continue
            pts = rdp(pts, 2.0)
            ends = []
            for k, node in ((0, a), (-1, b)):
                if node is not None and deg.get(node, 0) >= 3:
                    ends.append("junction")
                    continue
                # a free end of the skeleton stops about half a stroke short: extend it
                tip = pts[k]
                back = pts[1] if k == 0 else pts[-2]
                d = tip - back
                ext = _ray_exit(skpaths[i], tip, d, 2 * stroke_w)
                new = tip + d / np.hypot(*d) * ext
                if k == 0:
                    pts = np.vstack([new, pts[1:]]) if np.hypot(*(back - tip)) > ext else np.vstack([new, pts])
                else:
                    pts = np.vstack([pts[:-1], new]) if np.hypot(*(back - tip)) > ext else np.vstack([pts, new])
                # joined when the end touches another contour: within a few units of its ink
                probe = [tip, (tip + new) / 2, new] + [new + 14 * np.array([math.cos(t), math.sin(t)])
                                                      for t in np.linspace(0, 2 * math.pi, 12, endpoint=False)]
                inside = any(others.contains(*q) for q in probe)
                ends.append("joined" if inside else "free")
            out.append(Stroke(pts, False, ends))
        if len(out) == before:  # a round dot thins to almost nothing: give it a tiny median
            c = np.vstack(piece).mean(0)
            out.append(Stroke(np.array([c - (4.0, 0.0), c + (4.0, 0.0)]), False, ["free", "free"]))
    return join_split(out)


def _deg(v) -> float:
    return math.degrees(math.atan2(v[1], v[0]))


def _near(a: float, b: float, tol: float) -> bool:
    return abs((a - b + 180) % 360 - 180) <= tol


def join_split(strokes: list[Stroke], gap: float = 35.0) -> list[Stroke]:
    """Join contours the source split out of one stroke (永's 横折钩 is a bar and a hooked
    stem): two joined ends within `gap` of each other, one on the other's centre line, that
    turn the way a stroke turns (right into down or down-left, down into right) or run on
    straight."""
    strokes = list(strokes)
    changed = True
    while changed:
        changed = False
        for i, A in enumerate(strokes):
            for j, B in enumerate(strokes):
                if i == j or A.closed or B.closed:
                    continue
                for ka in (0, 1):
                    for kb in (0, 1):
                        if A.ends[ka] != "joined" or B.ends[kb] != "joined":
                            continue
                        a = A.pts if ka == 1 else A.pts[::-1]  # a runs into the meeting
                        b = B.pts if kb == 0 else B.pts[::-1]  # b runs out of it
                        if math.dist(a[-1], b[0]) > gap:
                            continue
                        din, dout = a[-1] - a[-2], b[1] - b[0]
                        na = np.array([-din[1], din[0]]) / np.hypot(*din)
                        nb = np.array([-dout[1], dout[0]]) / np.hypot(*dout)
                        past = sorted([abs(np.dot(b[0] - a[-1], na)), abs(np.dot(a[-1] - b[0], nb))])
                        i_ang, o_ang = _deg(din), _deg(dout)
                        straight = _near(i_ang, o_ang, 30)
                        turns = (_near(i_ang, 0, 30) and (_near(o_ang, -90, 35) or -165 <= o_ang <= -90)) or \
                                (_near(i_ang, -90, 30) and _near(o_ang, 0, 30))
                        if not (straight or (turns and past[0] <= 10 and past[1] <= 30)):
                            continue
                        if straight:
                            corner = (a[-1] + b[0]) / 2
                        else:  # where the two lines meet
                            u, v = din / np.hypot(*din), dout / np.hypot(*dout)
                            den = u[0] * v[1] - u[1] * v[0]
                            t = ((b[0][0] - a[-1][0]) * v[1] - (b[0][1] - a[-1][1]) * v[0]) / den
                            corner = a[-1] + u * t
                        pts = np.vstack([a[:-1], corner, b[1:]])
                        ends = [A.ends[1 - ka], B.ends[1 - kb]]
                        strokes = [st for k, st in enumerate(strokes) if k not in (i, j)] + [Stroke(pts, False, ends)]
                        changed = True
                        break
                    if changed:
                        break
                if changed:
                    break
            if changed:
                break
    return strokes



HEAVY_WGHT = 600  # Noto's dots stay a stem wide at this weight; its short 撇 thin to half


def heavy_widths(heavy: Font, ch: str, out: list[Stroke], stem: float) -> list[Stroke]:
    """Mark each open stroke with the heavy master's ink width across its median at mid-length,
    over the heavy master's vertical stem. Light masters draw dots and 撇 alike as lines;
    the heavy master tells them apart."""
    polys = heavy.polys(ch, 16)
    for st in out:
        p = st.pts
        if st.closed or len(p) < 2:
            continue
        d = np.diff(p, axis=0)
        seg = np.hypot(*d.T)
        if seg.sum() < 1e-6:
            continue
        cum = np.r_[0, np.cumsum(seg)]
        i = int(np.clip(np.searchsorted(cum, cum[-1] / 2) - 1, 0, len(d) - 1))
        while seg[i] < 1e-6 and i > 0:
            i -= 1
        q = p[i] + d[i] * (cum[-1] / 2 - cum[i]) / max(seg[i], 1e-6)
        n = np.array([-d[i][1], d[i][0]]) / max(seg[i], 1e-6)
        a, b = ray(polys, q, n), ray(polys, q, -n)
        st.heavy = ((a[0] if a else 0.0) + (b[0] if b else 0.0)) / stem
    return out
