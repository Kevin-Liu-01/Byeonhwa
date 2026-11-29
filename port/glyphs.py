"""Glyph outlines from a font at one weight: flattened polygons for measuring, skia paths
for drawing. Every coordinate is scaled to a 1000-unit em, y up."""

from __future__ import annotations

import numpy as np
import skia
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont

EM = 1000.0


class _Flatten(BasePen):
    """Polygons, plus the straight segments as drawn (for terminal faces)."""

    def __init__(self, gs, k: float, steps: int = 24):
        super().__init__(gs)
        self.k, self.steps = k, steps
        self.polys: list[np.ndarray] = []
        self.lines: list[tuple[tuple, tuple]] = []
        self.cur: list[tuple] = []

    def _p(self, pt):
        return (pt[0] * self.k, pt[1] * self.k)

    def _moveTo(self, pt):
        self.cur = [self._p(pt)]

    def _lineTo(self, pt):
        a, b = self.cur[-1], self._p(pt)
        self.lines.append((a, b))
        self.cur.append(b)

    def _curveToOne(self, p1, p2, p3):
        p0 = np.array(self.cur[-1]); p1, p2, p3 = (np.array(self._p(p)) for p in (p1, p2, p3))
        for t in np.linspace(0, 1, self.steps + 1)[1:]:
            u = 1 - t
            self.cur.append(tuple(u**3 * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t**3 * p3))

    def _qCurveToOne(self, p1, p2):
        p0 = np.array(self.cur[-1]); p1, p2 = np.array(self._p(p1)), np.array(self._p(p2))
        for t in np.linspace(0, 1, self.steps + 1)[1:]:
            u = 1 - t
            self.cur.append(tuple(u * u * p0 + 2 * u * t * p1 + t * t * p2))

    def _closePath(self):
        if len(self.cur) > 2:
            if self.cur[0] != self.cur[-1]:
                self.lines.append((self.cur[-1], self.cur[0]))
            self.polys.append(np.array(self.cur))
        self.cur = []

    _endPath = _closePath


class _Skia(BasePen):
    def __init__(self, gs, k: float):
        super().__init__(gs)
        self.k, self.path = k, skia.Path()

    def _moveTo(self, p):
        self.path.moveTo(p[0] * self.k, p[1] * self.k)

    def _lineTo(self, p):
        self.path.lineTo(p[0] * self.k, p[1] * self.k)

    def _curveToOne(self, a, b, c):
        k = self.k
        self.path.cubicTo(a[0] * k, a[1] * k, b[0] * k, b[1] * k, c[0] * k, c[1] * k)

    def _qCurveToOne(self, a, b):
        k = self.k
        self.path.quadTo(a[0] * k, a[1] * k, b[0] * k, b[1] * k)

    def _closePath(self):
        self.path.close()

    _endPath = _closePath


class Font:
    def __init__(self, path, wght: float = 400):
        self.path = str(path)
        self.tt = TTFont(self.path)
        self.k = EM / self.tt["head"].unitsPerEm
        self.variable = "fvar" in self.tt
        self.wght = wght if self.variable else None
        self.gs = self.tt.getGlyphSet(location={"wght": wght}) if self.variable else self.tt.getGlyphSet()
        self.cmap = self.tt.getBestCmap()
        names = self.tt["name"]
        self.family = names.getDebugName(16) or names.getDebugName(1)

    def glyph(self, ch: str) -> str | None:
        """The glyph for a character, or a glyph name given as is (shaped scripts)."""
        if len(ch) != 1:
            return ch if ch in self.gs else None
        return self.cmap.get(ord(ch))

    def advance(self, name: str) -> float:
        return self.gs[name].width * self.k

    def outline(self, ch: str, steps: int = 24) -> _Flatten:
        pen = _Flatten(self.gs, self.k, steps)
        self.gs[self.glyph(ch)].draw(pen)
        return pen

    def polys(self, ch: str, steps: int = 24) -> list[np.ndarray]:
        return self.outline(ch, steps).polys

    def skpath(self, name: str) -> skia.Path:
        pen = _Skia(self.gs, self.k)
        self.gs[name].draw(pen)
        return pen.path


def runs(polys, value: float, axis: str = "y") -> list[tuple[float, float]]:
    """Ink intervals (nonzero winding) along the line y=value (axis 'y') or x=value ('x')."""
    a, b = (1, 0) if axis == "y" else (0, 1)
    hits = []
    for p in polys:
        q = np.roll(p, -1, axis=0)
        pa, qa = p[:, a], q[:, a]
        up = (pa <= value) & (qa > value)
        down = (qa <= value) & (pa > value)
        for m, w in ((up, 1), (down, -1)):
            idx = np.nonzero(m)[0]
            if len(idx):
                t = (value - pa[idx]) / (qa[idx] - pa[idx])
                xs = p[idx, b] + t * (q[idx, b] - p[idx, b])
                hits += [(x, w) for x in xs]
    hits.sort()
    out, wind, start = [], 0, None
    for x, w in hits:
        before = wind
        wind += w
        if before == 0 and wind != 0:
            start = x
        elif before != 0 and wind == 0:
            out.append((start, x))
    return out


def ray(polys, origin, direction) -> list[float]:
    """Distances along a ray from origin at which it crosses the outline."""
    o, d = np.asarray(origin, float), np.asarray(direction, float)
    d = d / np.hypot(*d)
    out = []
    for p in polys:
        q = np.roll(p, -1, axis=0)
        e = q - p
        den = e[:, 0] * d[1] - e[:, 1] * d[0]
        ok = np.abs(den) > 1e-12
        w = p - o
        t = (e[:, 0] * w[:, 1] - e[:, 1] * w[:, 0]) / np.where(ok, den, 1)
        s = (d[0] * w[:, 1] - d[1] * w[:, 0]) / np.where(ok, den, 1)
        m = ok & (t > 0) & (s >= 0) & (s < 1)
        out += list(t[m])
    return sorted(out)


def bbox(polys) -> tuple[float, float, float, float]:
    allp = np.vstack(polys)
    return allp[:, 0].min(), allp[:, 1].min(), allp[:, 0].max(), allp[:, 1].max()


def area(p) -> float:
    x, y = p[:, 0], p[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))
