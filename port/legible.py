"""Whether a ported glyph reads as its source at the size the scroll story's finale set it on a phone.

    python port/legible.py [--ocr] [--debug] [--out DIR] [--inputs A,B] [src ...]

A port redraws each source median at the Latin's stroke width and ends. Where a feature of
the source is smaller than the new stroke (a loop, a counter, a short hook, a dense stack of
strokes) it can collapse into a ball, a spur or a clot. The gate compares the port with its
source on a raster at the finale's size on a 390-wide phone, in device pixels at 3x:

  - counters: every counter of the source is open in the port, with an area of at least
    MIN_COUNTER CSS px² and COUNTER_SHARE of the source's, and the port closes none the
    source leaves open. A counter the port keeps open without closing it is reported as a
    leak, not a fault;
  - ink outside: no port ink falls outside the source grown by half the port's stroke;
  - undrawn: no stretch of a source median is left without port ink;
  - gaps: across every gap between two source strokes, the port leaves a run of background
    the eye sees;
  - balls: no ink is thicker than any stroke or dot the input draws where the source is no
    thicker than a stroke;
  - spurs: no ink much thinner than the port's stroke stands a quarter stroke or more
    outside the source, where the source is not thin itself;
  - curled starts: a stroke whose start curls in the source (こ's lower stroke) carries no
    serif or beak there;
  - knots: a knot's outline (Devanagari's न, म, स) has no dent, read at the 1440 page's
    finale crop at 4x;
  - jogs: where strokes meet, the outline runs on without a step, a nick or a spike
    (render.outline_jogs, read on the outline itself, not a raster).

Ink outside, balls, spurs and jogs are read on the port drawn without the input's serifs and
beaks, which the input adds on purpose, and a jog counts only where the port has it too. The
second check reads each finale word with macOS Vision (port/ocr.swift), from the source and
from every port, at five sizes around the phone's, for the scripts Vision reads; the most
common read stands. The rows are the finale's "hello" in every script. This script checks
the rows of every input in about a minute,
prints one line per script and input, and draws the rows into proofs/legible/ with gate.json
beside them.
"""

from __future__ import annotations

import json
import pickle
import math
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field, replace
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import skia  # noqa: E402
import uharfbuzz as hb  # noqa: E402

from glyphs import Font  # noqa: E402
from measure import cjk_widths  # noqa: E402
from render import CENTER, JOIN_REACH, SOURCE_STEM, _knot_regions, _source_polys, _straighten, _turn, _unit, dist_to, face_advance, outline_jogs, script_of, style_from  # noqa: E402
from skeleton import HEAVY_WGHT, heavy_widths, strokes  # noqa: E402
from testset import ROOT, SOURCE, SOURCE_JP  # noqa: E402

# a finale row's em on a 390-wide phone, in CSS px: the row's svg is 72 px high for its
# 1300-unit view box (site/app/site.css, .row-word), measured from the page with Playwright
PHONE_EM = 55.4
DPR = 3  # device pixels per CSS px on the phones the site is read on
MIN_COUNTER = 2.0  # CSS px²: the smallest counter the eye finds at that size
COUNTER_SHARE = 0.2  # of the source counter's area
NEAR_SHUT = 1.0  # CSS px: a source gap narrower than this reads as shut, so a port that shuts it adds no counter
OUTSIDE = 1.0  # CSS px²: ink outside the grown source over this fails
BLOB = 1.0  # CSS px²: a ball over this fails
SPUR = 1.5  # CSS px²: a spur over this fails; a cut end's sharp corner stays under it
THICK = 0.62  # a ball is ink where a disk of this many strokes across fits (a T junction fits 0.625)
SOURCE_THICK = 0.55  # the source is thick where a disk this many of its strokes across fits: a join, a fillet, a knot
THIN = 0.3  # a spur is ink where no disk of this many strokes across fits
CLEAR = 0.6  # CSS px: across a gap between source strokes, the port leaves a run of background twice this
COVER = 0.25  # a source median point is drawn when port ink lies within this many source strokes
CLOSED = 1.0  # CSS px: a source gap closed along more than this fails
GAP = 0.75  # source strokes: a longer stretch of median left undrawn fails
SHORT = 1.5  # source strokes a stroke may be drawn shorter at a free end (a dot keeps a dot's length)
ENTRY = 20.0  # degrees: a stroke start whose median turns this much curls, and takes no serif
SPECK = 0.5  # CSS px²: serif ink at a curled start under this is anti-aliasing, not a serif
CROP_EM = 115.4  # CSS px: a finale row's em on the 1440-wide page, measured from the page
KNOT_EM = 4 * CROP_EM  # device px per em at which a knot's outline is read: that row at 4x
KNOT_NEAR = 0.25  # port strokes: how far past the source's knot the port's knot is looked for
DENT_TURN = 0.4  # port strokes: a concave turn of a knot's outline tighter than this radius is a dent
DENT = 0.05  # port strokes: the deepest a dent may go (a pixel at 4x reads 0.025 to 0.032)


# ---- rasters ------------------------------------------------------------------------------

@dataclass
class Frame:
    """A raster frame in device pixels over a box in font units (y up)."""
    left: float
    top: float
    k: float  # device pixels per unit
    w: int
    h: int

    def draw(self, path: skia.Path) -> np.ndarray:
        surf = skia.Surface(self.w, self.h)
        c = surf.getCanvas()
        c.clear(skia.ColorWHITE)
        c.translate(-self.left * self.k, self.top * self.k)
        c.scale(self.k, -self.k)
        c.drawPath(path, skia.Paint(Color=skia.ColorBLACK, AntiAlias=True))
        return np.array(surf.makeImageSnapshot().toarray())[:, :, 0] < 128  # half covered or more


def frame(paths: list[skia.Path], em_px: float = PHONE_EM * DPR, pad: float = 160.0) -> Frame:
    b = [p.computeTightBounds() for p in paths if not p.isEmpty()]
    L, B = min(r.left() for r in b) - pad, min(r.top() for r in b) - pad
    R, T = max(r.right() for r in b) + pad, max(r.bottom() for r in b) + pad
    k = em_px / 1000
    return Frame(L, T, k, int(math.ceil((R - L) * k)), int(math.ceil((T - B) * k)))


def components(mask: np.ndarray) -> tuple[np.ndarray, int]:
    """4-connected labels of a mask (0 is background), and how many."""
    lab = np.zeros(mask.shape, dtype=np.int32)
    n = 0
    h, w = mask.shape
    for sy, sx in np.argwhere(mask):
        if lab[sy, sx]:
            continue
        n += 1
        lab[sy, sx] = n
        stack = [(sy, sx)]
        while stack:
            y, x = stack.pop()
            for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not lab[ny, nx]:
                    lab[ny, nx] = n
                    stack.append((ny, nx))
    return lab, n


def counters(ink: np.ndarray) -> tuple[np.ndarray, int]:
    """The background regions the background around the glyph cannot reach."""
    lab, n = components(~ink)
    edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
    keep = np.zeros(n + 1, dtype=np.int32)
    m = 0
    for i in range(1, n + 1):
        if i not in edge:
            m += 1
            keep[i] = m
    return keep[lab], m


def width(ink: np.ndarray, path: skia.Path, k: float) -> float:
    """A glyph's typical stroke width in units: twice its area over its outline's length,
    as a long stroke of width w has area w L and outline 2 L."""
    polys, _ = _source_polys(skia.Simplify(path) or path)
    length = sum(float(np.hypot(*np.diff(np.vstack([q, q[:1]]), axis=0).T).sum()) for q in polys)
    return 2 * ink.sum() / k / k / max(length, 1e-6)


def opening(ink: np.ndarray, r: float) -> np.ndarray:
    """The ink a disk of radius r pixels can reach while staying inside it."""
    inner = dist_to(~ink) >= r
    return dist_to(inner) <= r if inner.any() else np.zeros_like(ink)


# ---- the gate ----------------------------------------------------------------------------

@dataclass
class Verdict:
    counters: str = ""  # "3/3 open"
    lost: list = field(default_factory=list)  # (source area, port area) in CSS px² per counter not kept
    leaks: int = 0  # source counters the port keeps open but does not close (合's bar, a hair short of its legs)
    extra: int = 0
    outside: float = 0.0  # CSS px², the largest blob
    missing: float = 0.0  # source strokes: the longest stretch of a source median left undrawn
    closed: float = 0.0  # CSS px: the longest stretch of a source gap the port closes
    curled: int = 0  # starts that curl in the source and carry a serif or beak in the port
    dent: float = 0.0  # port strokes: the deepest dent in a knot's outline (Devanagari's न, म, स)
    balls: float = 0.0
    spurs: float = 0.0
    jogs: list = field(default_factory=list)  # (x, y, depth in units) per step, nick or spike where strokes meet

    @property
    def ok(self) -> bool:
        return (not self.lost and not self.extra and self.outside < OUTSIDE and self.missing < GAP
                and self.balls < BLOB and self.spurs < SPUR and self.closed < CLOSED and not self.curled
                and self.dent <= DENT and not self.jogs)

    def faults(self) -> list[str]:
        out = []
        if self.lost:
            out.append("counters " + self.counters)
        if self.extra:
            out.append(f"{self.extra} extra counter{'s' if self.extra > 1 else ''}")
        if self.outside >= OUTSIDE:
            out.append(f"ink outside {self.outside:.1f}px²")
        if self.missing >= GAP:
            out.append(f"{self.missing:.1f} strokes undrawn")
        if self.curled:
            out.append(f"serif on {self.curled} curled start{'s' if self.curled > 1 else ''}")
        if self.closed >= CLOSED:
            out.append(f"gap closed {self.closed:.1f}px")
        if self.dent > DENT:
            out.append(f"knot dented {self.dent:.2f} strokes")
        if self.balls >= BLOB:
            out.append(f"ball {self.balls:.1f}px²")
        if self.spurs >= SPUR:
            out.append(f"spur {self.spurs:.1f}px²")
        if self.jogs:
            worst = max(self.jogs, key=lambda j: j[2])
            out.append(f"{len(self.jogs)} jog{'s' if len(self.jogs) > 1 else ''} where strokes meet, "
                       f"{worst[2]:.1f} units at ({worst[0]:.0f}, {worst[1]:.0f})")
        return out


def stroke_width(s) -> float:
    """The port's widest stroke in units: its stem, bar, diagonals or o's curve."""
    return max(max(w for _, w in s.widths), s.curve[0], s.curve[1])


def mark_width(s) -> float:
    """The widest mark the input draws on purpose: a stroke, the i's dot or a ball terminal."""
    return max(stroke_width(s), s.dot_width, s.dot_width_punct, *[t[3] for t in s.terminals])


def missing(medians, near: np.ndarray, f: Frame, ws: float) -> float:
    """The longest stretch of a source median, in pixels, that the port leaves undrawn: a
    point is drawn when port ink lies within COVER source strokes of it. A stretch inside a
    stroke counts from its length; a stroke cut short at a free end counts only past
    SHORT strokes, as a dot drawn shorter than the source's is meant."""
    worst = 0.0
    for pts, ends in medians:
        q = np.asarray(pts, float) * f.k
        q = np.c_[q[:, 0] - f.left * f.k, f.top * f.k - q[:, 1]]
        seg = np.hypot(*np.diff(q, axis=0).T)
        n = np.maximum(1, np.ceil(seg / 1.0)).astype(int)
        dense = np.vstack([np.linspace(a, b, m, endpoint=False) for a, b, m in zip(q[:-1], q[1:], n)] + [q[-1:]])
        iy = np.clip(dense[:, 1].astype(int), 0, near.shape[0] - 1)
        ix = np.clip(dense[:, 0].astype(int), 0, near.shape[1] - 1)
        off = near[iy, ix] > COVER * ws
        step = np.r_[0, np.hypot(*np.diff(dense, axis=0).T)]
        i = 0
        while i < len(off):
            if not off[i]:
                i += 1
                continue
            j = i
            while j + 1 < len(off) and off[j + 1]:
                j += 1
            run = step[i + 1:j + 1].sum()
            at_free = (i == 0 and ends[0] == "free") or (j == len(off) - 1 and ends[1] == "free")
            worst = max(worst, run - (SHORT * ws if at_free else 0.0))
            i = j + 1
    return max(worst, 0.0)


def curled_starts(medians) -> list[tuple[np.ndarray, int]]:
    """The upper ends of medians, where a stroke starts, that turn ENTRY degrees or more
    within their first stretch (under 0.6 of Noto's stem), each with its median's index:
    こ's lower stroke curls up at its start. Such a start takes no entry serif or beak."""
    out = []
    for i, (pts, ends) in enumerate(medians):
        if ends[0] == "closed" or len(pts) < 3:
            continue
        k = 0 if pts[0][1] >= pts[-1][1] else 1
        if ends[k] != "free":
            continue
        e, p1, p2 = (pts[0], pts[1], pts[2]) if k == 0 else (pts[-1], pts[-2], pts[-3])
        if math.dist(e, p1) < 0.6 * SOURCE_STEM and abs(_turn(_unit(p1 - p2), _unit(e - p1))) >= ENTRY:
            out.append((np.asarray(e, float), i))
    return out


def _from_end(pts, e, length: float) -> tuple[np.ndarray, np.ndarray]:
    """A median cut `length` along it from its end at e: the stretch at e, and the rest."""
    p = np.asarray(pts, float)
    if math.dist(p[0], e) > math.dist(p[-1], e):
        p = p[::-1]
    seg = np.hypot(*np.diff(p, axis=0).T)
    run = np.r_[0.0, np.cumsum(seg)]
    if run[-1] <= length:
        return p, p[:0]
    j = int(np.searchsorted(run, length))
    cut = p[j - 1] + (length - run[j - 1]) / seg[j - 1] * (p[j] - p[j - 1])
    return np.vstack([p[:j], cut]), np.vstack([cut, p[j:]])


def trace(pts, f: Frame) -> np.ndarray:
    """A median's pixels: its line sampled every half pixel."""
    out = np.zeros((f.h, f.w), bool)
    for a, b in zip(pts[:-1], pts[1:]):
        n = max(2, int(math.dist(a, b) * f.k * 2) + 1)
        for x, y in np.linspace(a, b, n):
            px, py = int((x - f.left) * f.k), int((f.top - y) * f.k)
            if 0 <= py < f.h and 0 <= px < f.w:
                out[py, px] = True
    return out


def knot_dent(port: skia.Path, source: skia.Path, s, debug: Path | None = None) -> float:
    """The deepest dent in the outline of any knot of the port, in port strokes, read at the
    finale's 1440 crop at 4x. The port's knot is its ink within KNOT_NEAR strokes of the
    source's knot (render._knot_regions). A dent is a concave turn of its outline tighter
    than DENT_TURN strokes across (a cleft, a notch, the scallop between two disks): what a
    closing of that radius fills, as deep as it goes, where the source has no such turn
    within a stroke. Noto's knot meets its strokes in square corners (न, म), and the
    port keeps them; a fillet as wide as DENT_TURN is no dent either."""
    knots = _knot_regions(source, SOURCE_STEM, k=0.25)
    if not knots:
        return 0.0
    f = frame([port, source], KNOT_EM)
    P = f.draw(port)
    wp = stroke_width(s) * f.k
    rho = DENT_TURN * wp
    worst = 0.0
    img = np.where(P, 170, 255).astype(np.uint8)[:, :, None].repeat(3, 2) if debug else None
    S = f.draw(source)
    for region, _ in knots:
        core = f.draw(region)
        near = dist_to(core) <= KNOT_NEAR * wp
        lab, n = components(P & near)
        if not n or not (core & (lab > 0)).any():
            continue
        piece = lab == int(np.bincount(lab[core & (lab > 0)], minlength=n + 1).argmax())
        closed = dist_to(~(dist_to(piece) <= rho)) > rho
        # the source's own concave turns there, grown by a stroke (the port's heavier strokes
        # move them): the port may keep them
        src = S & near
        own = (dist_to(~(dist_to(src) <= rho)) > rho) & ~src & near
        fill = closed & ~piece & near & ~(dist_to(own) <= wp)
        if fill.any():
            worst = max(worst, float(dist_to(piece)[fill].max()) / wp)
        if img is not None:
            img[piece] = (90, 90, 90)
            img[fill] = (230, 30, 30)
    if img is not None:
        sk = skia.Image.fromarray(np.dstack([img, np.full(img.shape[:2], 255, np.uint8)]), colorType=skia.kRGBA_8888_ColorType)
        sk.save(str(debug))
    return worst


def check(port: skia.Path, plain: skia.Path, source: skia.Path, s, medians=None,
          em_px: float = PHONE_EM * DPR, debug: Path | None = None, bare=None, knots: bool = False) -> Verdict:
    """The gate for one glyph. `port` is the glyph as drawn in style `s`, `plain` the same
    without the input's serifs and beaks, `source` the source's outline and `medians` its
    medians as (points, ends), both in the port's frame. `bare`, called only where a start
    curls, draws the port in bare_style. With `knots` (Devanagari), the knots are read for
    dents."""
    f = frame([port, plain, source], em_px)
    css = (DPR * em_px / (PHONE_EM * DPR)) ** 2  # device pixels per CSS px², at this size
    P, Q, S = f.draw(port), f.draw(plain), f.draw(source)
    v = Verdict()
    # counters: each source counter is matched by the port counter that covers most of it
    sl, sn = counters(S)
    pl, pn = counters(P)
    # a counter the source closes only where two strokes touch, closer than NEAR_SHUT CSS px
    # (合's bar to its legs), is not one the port must close: the source's ink thinned by
    # half that leaves it open
    ol, _ = counters(dist_to(~S) > NEAR_SHUT * DPR / 2)
    matched = set()
    kept = 0
    for i in range(1, sn + 1):
        area = (sl == i).sum() / css
        if area < 0.5:  # a speck of anti-aliasing, not a counter the source draws
            continue
        if not (ol[sl == i] > 0).any():
            continue
        over = pl[(sl == i) & (pl > 0)]
        if len(over):
            j = int(np.bincount(over).argmax())
            matched.add(j)
            got = (pl == j).sum() / css
        else:  # the port does not close it: what stays open of it is the background over it
            got = ((sl == i) & ~P).sum() / css
            v.leaks += 1
        if got >= max(MIN_COUNTER, COUNTER_SHARE * area):
            kept += 1
        else:
            v.lost.append((round(area, 1), round(got, 1)))
    want = kept + len(v.lost)
    v.counters = f"{kept}/{want} open"
    # a counter the port closes is extra where the source leaves it open by a gap the eye
    # sees: the source's own gaps under NEAR_SHUT CSS px count as shut
    shut_s = dist_to(~(dist_to(S) <= NEAR_SHUT * DPR / 2)) > NEAR_SHUT * DPR / 2
    cl, cn = counters(shut_s)
    for i in range(1, cn + 1):
        over = pl[(cl == i) & (pl > 0)]
        if len(over):
            matched.add(int(np.bincount(over).argmax()))
    extra = [j for j in range(1, pn + 1) if j not in matched and (pl == j).sum() / css >= MIN_COUNTER]
    v.extra = len(extra)
    # stroke widths, in pixels
    ws = width(S, source, f.k) * f.k
    wp = stroke_width(s) * f.k
    wm = mark_width(s) * f.k
    near_s = dist_to(S)
    out = Q & (near_s > wp / 2 + 1.0)
    v.outside = _largest(out) / css
    near_p = dist_to(P)
    # gaps: across the middle of every gap between source strokes (up to two source strokes
    # wide, and at least 1.5 times what the eye sees), the port leaves a run of background
    # the eye sees, twice CLEAR
    ridge = (near_s > 0) & (near_s <= ws) & _ridge(near_s) & (near_s >= 3 * CLEAR * DPR)
    ridge, shut = _channel(ridge, near_s, S, P, 2 * CLEAR * DPR)
    v.closed = _largest(_grow(shut, 2)) / DPR / 2.0 if shut.any() else 0.0
    if medians:
        v.missing = missing(medians, near_p, f, ws) / f.k / max(ws / f.k, 1e-6)
        # a serif's reach or a beak (ink the port has and its bare drawing lacks) at a
        # curled start. Each piece of serif ink belongs to the line nearest where it grows
        # out of the bare drawing, and a curled median's stretch of one stroke at its curled
        # end is a line of its own: a neighbour's serif (母's stem head beside its dot, 布's
        # foot under 巾's hook) and the serif at the median's other end (丽's 冂 runs from its
        # left foot to its hook) are not on the curled start
        curls = curled_starts(medians)
        B = f.draw(bare()) if curls and bare is not None else None
        lab, n = components(P & ~B) if B is not None else (None, 0)
        if n:
            lines = [(pts, i) for i, (pts, _) in enumerate(medians)]
            for e, i in curls:
                head, rest = _from_end(medians[i][0], e, stroke_width(s))
                lines[i] = (rest, i) if len(rest) > 1 else (head, -1 - i)
                lines.append((head, -1 - i))
            tags = np.array([tag for _, tag in lines])
            own = tags[np.argmin(np.stack([dist_to(trace(pts, f)) for pts, _ in lines]), axis=0)]
            root = dist_to(B) <= 1.5
            owner = np.zeros(n + 1, int)  # a curled end's tag is negative
            for c in range(1, n + 1):
                piece = lab == c
                vals, cnt = np.unique(own[piece & root] if (piece & root).any() else own[piece], return_counts=True)
                owner[c] = vals[cnt.argmax()]
            yy, xx = np.mgrid[0:f.h, 0:f.w]
            for e, i in curls:
                px, py = (e[0] - f.left) * f.k, (f.top - e[1]) * f.k
                near_e = (owner[lab] == -1 - i) & (np.hypot(xx - px, yy - py) <= 1.25 * wp)
                if near_e.sum() / css >= SPECK:
                    v.curled += 1
    v.dent = knot_dent(port, source, s) if knots else 0.0
    # a jog counts where the port has one too, within half a stroke: a step the plain
    # drawing leaves where the port's serif stands (線's 糸) is not drawn
    pj = [(x, y) for x, y, _ in outline_jogs(port)]
    v.jogs = [j for j in outline_jogs(plain) if any(math.dist(j[:2], q) <= stroke_width(s) / 2 for q in pj)]
    thick_p = opening(Q, THICK * wm)
    thick_s = opening(S, SOURCE_THICK * ws)
    v.balls = _largest(thick_p & (dist_to(thick_s) > wp / 2)) / css if thick_p.any() else 0.0
    thin_p = Q & ~opening(Q, THIN * wp)
    thin_s = S & ~opening(S, THIN * ws)
    spur = thin_p & (dist_to(thin_s) > wp / 2) & (near_s > wp / 4) if thin_p.any() else np.zeros_like(Q)
    v.spurs = _largest(spur) / css
    if debug is not None:
        ball = thick_p & (dist_to(thick_s) > wp / 2)
        img = np.full(Q.shape + (3,), 255, np.uint8)
        img[S] = (205, 205, 205)
        img[P & ~Q] = (120, 80, 40)
        img[Q] = (60, 60, 60)
        img[Q & S] = (0, 0, 0)
        img[out] = (230, 30, 30)
        for pts, _ in medians or []:
            for x, y in pts:
                px, py = int((x - f.left) * f.k), int((f.top - y) * f.k)
                if 0 <= py < f.h and 0 <= px < f.w:
                    img[py, px] = (240, 160, 0) if near_p[py, px] > COVER * ws else (0, 160, 240)
        img[ball] = (30, 90, 230)
        img[spur] = (20, 170, 60)
        img[ridge] = (180, 120, 230)
        img[shut] = (255, 0, 200)
        for j in extra:
            img[pl == j] = (255, 220, 0)
        for a, _ in v.lost:
            pass
        img = img.repeat(3, 0).repeat(3, 1)
        sk = skia.Image.fromarray(np.dstack([img, np.full(img.shape[:2], 255, np.uint8)]), colorType=skia.kRGBA_8888_ColorType)
        sk.save(str(debug))
    return v


def _ridge(d: np.ndarray) -> np.ndarray:
    """Pixels where a distance field peaks across at least one axis: a gap's middle."""
    p = np.pad(d, 1, mode="edge")
    c = p[1:-1, 1:-1]
    across = lambda a, b: (c >= a) & (c >= b) & ((c > a) | (c > b))
    return (across(p[1:-1, :-2], p[1:-1, 2:]) | across(p[:-2, 1:-1], p[2:, 1:-1])
            | across(p[:-2, :-2], p[2:, 2:]) | across(p[:-2, 2:], p[2:, :-2]))


DIRS = [(0, 1), (1, 0), (1, 1), (1, -1)]


def _channel(cand: np.ndarray, d: np.ndarray, ink: np.ndarray, port: np.ndarray, least: float):
    """Of the candidates, those that lie in a channel between two source strokes (source ink
    on both sides along one of four axes, each within 1.25 of the nearest ink's distance; a
    ridge that runs from a corner along its bisector has ink on one side only), and of
    those, the ones where the port leaves no background run of `least` pixels across the
    channel on any such axis: the channel is shut there."""
    ys, xs = np.nonzero(cand)
    chan, shut = np.zeros_like(cand), np.zeros_like(cand)
    if not len(ys):
        return chan, shut
    h, w = ink.shape
    reach = 1.25 * d[ys, xs]
    K = int(reach.max()) + 2
    inchan = np.zeros(len(ys), bool)
    open_ = np.zeros(len(ys), bool)
    for dy, dx in DIRS:
        unit = math.hypot(dy, dx)
        ks = np.arange(-K, K + 1)
        yy, xx = ys[:, None] + dy * ks[None], xs[:, None] + dx * ks[None]
        inside = (yy >= 0) & (yy < h) & (xx >= 0) & (xx < w)
        yc, xc = np.clip(yy, 0, h - 1), np.clip(xx, 0, w - 1)
        src = ink[yc, xc] & inside
        far = np.abs(ks)[None] * unit > reach[:, None]
        src_near = src & ~far
        mid = K
        # the first source ink on each side
        right = np.where(src_near[:, mid + 1:].any(1), src_near[:, mid + 1:].argmax(1) + 1, 0)
        left = np.where(src_near[:, :mid][:, ::-1].any(1), src_near[:, :mid][:, ::-1].argmax(1) + 1, 0)
        both = (right > 0) & (left > 0)
        inchan |= both
        # the longest port background run between them
        bg = ~(port[yc, xc] & inside)
        span = (ks[None] > -left[:, None]) & (ks[None] < right[:, None])
        run = np.zeros(len(ys)); best = np.zeros(len(ys))
        for j in range(len(ks)):
            on = bg[:, j] & span[:, j]
            run = np.where(on, run + unit, 0.0)
            best = np.maximum(best, run)
        open_ |= both & (best >= least)
    chan[ys[inchan], xs[inchan]] = True
    shut[ys[inchan & ~open_], xs[inchan & ~open_]] = True
    return chan, shut


def _grow(mask: np.ndarray, r: int) -> np.ndarray:
    """A mask grown by r pixels in each axis, so a dotted ridge counts as one stretch."""
    out = mask.copy()
    for _ in range(r):
        p = np.pad(out, 1)
        out = out | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
    return out


def _largest(mask: np.ndarray) -> float:
    if not mask.any():
        return 0.0
    lab, n = components(mask)
    return float(np.bincount(lab.ravel())[1:].max())


# ---- the source in the port's frame -----------------------------------------------------

def source_in_face(path: skia.Path, s, ch: str, advance: float) -> skia.Path:
    """A CJK source outline moved as draw_glyph moves its medians: centred in the em, scaled
    about the em's centre by the face, then moved into the face's advance. Other scripts
    keep the source's own place."""
    out = skia.Path(path)
    if script_of(ch) in ("other", "latin"):
        return out
    cx, cy = CENTER
    dx = (1000 - advance) / 2 if abs(advance - 1000) >= 1 else 0.0
    m = skia.Matrix()
    m.setTranslate((face_advance(advance, s) - 1000) / 2 if dx else 0.0, 0)
    m.preTranslate(cx, cy)
    m.preScale(s.sx, s.sy)
    m.preTranslate(-cx + dx, -cy)
    out.transform(m)
    return out


def medians_in_face(meds, s, ch: str, advance: float) -> list:
    """Source medians moved as source_in_face moves the outline, as (points, ends), with
    the bends thinning adds at joins and straight starts put back on their lines as the
    port puts them (render._straighten), so a turn left at a start is the stroke's own."""
    cx, cy = CENTER
    out = []
    cjk = script_of(ch) not in ("other", "latin")
    for st in meds:
        p = np.asarray(_straighten(st, JOIN_REACH, long_joins=cjk).pts, float)
        if script_of(ch) not in ("other", "latin"):
            dx = (1000 - advance) / 2 if abs(advance - 1000) >= 1 else 0.0
            sh = (face_advance(advance, s) - 1000) / 2 if dx else 0.0
            p = np.c_[cx + (p[:, 0] + dx - cx) * s.sx + sh, cy + (p[:, 1] - cy) * s.sy]
        if st.closed:
            p = np.vstack([p, p[:1]])
        out.append((p, ["closed", "closed"] if st.closed else list(st.ends)))
    return out


def plain_style(s):
    """The style without the input's serifs and beaks. A Ming head keeps its cut and loses
    its ear, as Ming's head serif."""
    return replace(s, head=None, foot=None, beak=0.0, ming_ear=0.0)


def bare_style(s):
    """The style whose serifs reach nowhere and which draws no beak: the port drawn in it
    differs from the port only by its serifs' reach and its beaks, since a serif input still
    splits its roofs (宀) and blocks its legs."""
    bare = lambda spec: dict(spec, reach_left=0.0, reach_right=0.0) if spec else spec
    return replace(s, head=bare(s.head), foot=bare(s.foot), beak=0.0, ming_ear=0.0)


# ---- Vision ------------------------------------------------------------------------------

OCR = Path(__file__).with_name("ocr.swift")
# the languages macOS Vision reads (VNRecognizeTextRequest, revision 3, macOS 26), per source
VISION = {"sc": "zh-Hans", "tc": "zh-Hant", "jp": "ja-JP", "ko": "ko-KR", "ar": "ar-SA", "th": "th-TH",
          "cyrillic": "ru-RU", "latin": "en-US"}


def word_png(paths: list[tuple[skia.Path, float, float]], out: Path, em_px: float = PHONE_EM * DPR) -> None:
    """A word as black on white, each glyph (path, x, baseline y down) in units, at the
    finale's size on a phone in device pixels. Vision's read of a dense glyph (囉) can turn
    on a few pixels of size, so the size is the one the page shows."""
    b = []
    for p, x, y in paths:
        r = p.computeTightBounds()
        b.append((r.left() + x, -r.bottom() + y, r.right() + x, -r.top() + y))
    L, T = min(q[0] for q in b) - 300, min(q[1] for q in b) - 300
    R, B = max(q[2] for q in b) + 300, max(q[3] for q in b) + 300
    k = em_px / 1000
    surf = skia.Surface(int((R - L) * k), int((B - T) * k))
    c = surf.getCanvas()
    c.clear(skia.ColorWHITE)
    for p, x, y in paths:
        c.save()
        c.scale(k, k)
        c.translate(x - L, y - T)
        c.scale(1, -1)
        c.drawPath(p, skia.Paint(Color=skia.ColorBLACK, AntiAlias=True))
        c.restore()
    surf.makeImageSnapshot().save(str(out))


def read(images: list[tuple[Path, str]]) -> list[str]:
    """What Vision reads in each image, given the language to read it in."""
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
        json.dump([{"png": str(p), "lang": lang} for p, lang in images], fh)
    res = subprocess.run(["/usr/bin/swift", str(OCR), fh.name], capture_output=True, text=True, check=True)
    return json.loads(res.stdout)


def same(a: str, b: str) -> bool:
    norm = lambda t: "".join(t.split())
    return norm(a) == norm(b) and norm(a) != ""




# ---- the fast loop: the finale rows -----------------------------------------------------

@dataclass
class Drawn:
    """One glyph of a finale word: its name, the port as drawn and without serifs and beaks,
    the source in the port's frame, the advance, the shaper's offsets and the style."""
    g: str
    drawn: skia.Path | None
    plain: skia.Path | None
    source: skia.Path | None
    a: float
    xo: float
    yo: float
    s: object = None
    medians: list | None = None
    bare: object = None  # draws the port in bare_style, for check


# ---- the rows ------------------------------------------------------------------------------

V = ROOT / "vendor"
FONTS = {"sc": SOURCE, "jp": SOURCE_JP, "tc": V / "noto-cjk-tc-vf/NotoSansCJKtc-VF.otf",
         "he": V / "noto-hebrew/NotoSansHebrew[wdth,wght].ttf", "ar": V / "noto-arabic/NotoSansArabic[wdth,wght].ttf",
         "th": V / "noto-thai/NotoSansThai[wdth,wght].ttf", "de": V / "noto-devanagari/NotoSansDevanagari[wdth,wght].ttf",
         "ns": V / "noto-sans/NotoSans[wdth,wght].ttf"}
# Greek and Cyrillic letters drawn like Latin ones: an input without them takes these from its own Latin
SHARED = dict(zip("АВЕКМНОРСТХаеорсухΑΒΕΖΗΙΚΜΝΟΡΤΥΧο", "ABEKMHOPCTXaeopcyxABEZHIKMNOPTYXo"))
FINALE = [("Latin", "latin", "Hello"), ("Greek", "latin", "Γειά σας"), ("Cyrillic", "latin", "Привет"),
          ("Chinese, simplified", "sc", "你好"), ("Chinese, traditional", "tc", "哈囉"), ("Japanese", "jp", "こんにちは"),
          ("Korean", "sc", "안녕하세요"), ("Hebrew", "he", "שלום"), ("Arabic", "ar", "مرحبا"),
          ("Thai", "th", "สวัสดี"), ("Devanagari", "de", "नमस्ते")]


def shaped(path, text: str, lang: str | None = None, wght: float = 400):
    """(glyph name, x offset, y offset, advance) per glyph, in em units, in visual order."""
    f = hb.Font(hb.Face(hb.Blob.from_file_path(str(path))))
    tt = Font(path, wght)
    if tt.variable:
        f.set_variations({"wght": wght})
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    if lang:
        buf.language = lang
    hb.shape(f, buf, {})
    return [(tt.tt.getGlyphName(i.codepoint), p.x_offset * tt.k, p.y_offset * tt.k, p.x_advance * tt.k)
            for i, p in zip(buf.glyph_infos, buf.glyph_positions)]


class Medians:
    """Stroke medians per source and glyph: the cached CJK set, or traced on demand."""

    def __init__(self):
        self.cache = pickle.loads((ROOT / "build/medians-full.pkl").read_bytes())
        self.fonts = {}
        self.stem = cjk_widths(Font(SOURCE, HEAVY_WGHT))["v"]

    def get(self, src: str, g: str, ch: str | None = None):
        if src in ("sc", "jp") and ch is not None:
            key = ("ja:" + ch) if src == "jp" and ("ja:" + ch) in self.cache else ch
            if self.cache.get(key):
                return self.cache[key]
        if src not in self.fonts:
            self.fonts[src] = (Font(FONTS[src], 250), Font(FONTS[src], HEAVY_WGHT), Font(FONTS[src], 400))
        light, heavy, _ = self.fonts[src]
        if not light.glyph(g):
            return []
        return heavy_widths(heavy, g, strokes(light, g, 60), self.stem)

    def regular(self, src: str) -> Font:
        if src not in self.fonts:
            self.fonts[src] = (Font(FONTS[src], 250), Font(FONTS[src], HEAVY_WGHT), Font(FONTS[src], 400))
        return self.fonts[src][2]

    def light(self, src: str) -> Font:
        """The light master the medians are traced from (Devanagari's knots are drawn from it)."""
        self.regular(src)
        return self.fonts[src][0]


def letters_style(m: dict, m_ns: dict):
    """The input's own Latin measures, for letters drawn from Noto Sans: style_from keeps
    how a source pairs with its own Latin, and Noto Sans's Greek and Cyrillic are its Latin."""
    s = style_from(m, m_ns, {"v": m_ns["stem"], "h": m_ns["bar"], "dl": m_ns["diag_down_left"],
                             "dr": m_ns["diag_down_right"], "hook_tip": m_ns["j_tail_thick"],
                             "dot_width": m_ns.get("i_dot_size", m_ns["dot_size"]) * m_ns["stem"]})
    return replace(s, curve=(m["o_top"], m["o_side"], m["stress_deg"]))


def letter_scale(latin: Font, m: dict, ns: Font, m_ns: dict, ch: str) -> tuple[float, float]:
    """Noto Sans to the input: capitals by cap height and H's width, the rest by x-height
    and n's width, about the baseline."""
    up = ch.isupper()
    sy = m["cap"] / m_ns["cap"] if up else m["xheight"] / m_ns["xheight"]
    ref = "H" if up else "n"
    return latin.advance(latin.glyph(ref)) / ns.advance(ns.glyph(ref)), sy


def finale_glyphs(M, s, src: str, text: str, latin=None, m=None) -> list[Drawn]:
    """Each glyph of a finale word. Greek and Cyrillic ("ns") are drawn from Noto Sans's
    strokes in the input's measures."""
    from ts_engine import draw_glyph  # noqa: PLC0415
    from measure import measure  # noqa: PLC0415

    out = []
    if src == "ns":
        ns = M.regular("ns")
        m_ns = measure(ns)
        ls = letters_style(m, m_ns)

        for ch in text:
            if ch == " ":
                out.append(Drawn(" ", None, None, None, latin.advance(latin.glyph(" ")), 0.0, 0.0))
                continue
            if ch in SHARED:  # the input's own Latin letter, which the gate does not read
                g = latin.glyph(SHARED[ch])
                out.append(Drawn(ch, latin.skpath(g), None, None, latin.advance(g), 0.0, 0.0))
                continue
            g = ns.glyph(ch)
            sx, sy = letter_scale(latin, m, ns, m_ns, ch)
            meds = [replace(st, pts=st.pts * (sx, sy)) for st in M.get("ns", g)]
            sp = skia.Path(ns.skpath(g))
            sp.transform(skia.Matrix.Scale(sx, sy))
            adv = ns.advance(g) * sx
            out.append(Drawn(ch, draw_glyph(meds, ls, ch, adv, sp), draw_glyph(meds, plain_style(ls), ch, adv, sp), sp, adv,
                             0.0, 0.0, ls, medians_in_face(meds, ls, ch, adv),
                             lambda meds=meds, ch=ch, adv=adv, sp=sp: draw_glyph(meds, bare_style(ls), ch, adv, sp)))
        return out
    reg = M.regular(src)
    lang = {"jp": "ja", "tc": "zh-Hant"}.get(src)
    for g, xo, yo, adv in shaped(FONTS[src], text, lang):
        ch = next((c for c in text if reg.glyph(c) == g), None)
        meds = M.get(src, g, ch)
        if not meds:
            continue
        rep = ch or text[0]
        other = script_of(rep) == "other"
        sp = reg.skpath(g)
        a = reg.advance(g)
        src_, light = (sp, M.light(src).skpath(g)) if other else (None, None)
        drawn = draw_glyph(meds, s, rep, a, src_, light)
        plain = draw_glyph(meds, plain_style(s), rep, a, src_, light)
        out.append(Drawn(g, drawn, plain, source_in_face(sp, s, rep, a), a if other else face_advance(a, s), xo, yo, s,
                         medians_in_face(meds, s, rep, a),
                         lambda meds=meds, rep=rep, a=a, src_=src_, light=light: draw_glyph(meds, bare_style(s), rep, a, src_, light)))
    return out


def main():
    import argparse  # noqa: PLC0415

    from glyphs import Font  # noqa: PLC0415
    from inputs import INPUTS  # noqa: PLC0415
    from measure import cjk_widths, measure  # noqa: PLC0415
    from ts_engine import input_style  # noqa: PLC0415
    from testset import ROOT, SOURCE  # noqa: PLC0415

    ap = argparse.ArgumentParser()
    ap.add_argument("src", nargs="*", help="sources to run (sc tc jp he ar th de ns); all by default")
    ap.add_argument("--ocr", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "proofs/legible"))
    ap.add_argument("--inputs", default="")
    ap.add_argument("--debug", action="store_true", help="draw each glyph's gate: outside red, balls blue, spurs green")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    M = Medians()
    noto = Font(SOURCE, 400)
    src_m, cw = measure(noto), cjk_widths(noto)
    rows = []
    for name, src, text in FINALE:
        if src == "latin" and name in ("Greek", "Cyrillic"):
            rows.append((name, "ns", text))
        elif src != "latin":
            rows.append((name, "ko" if name == "Korean" else src, text))
    if args.src:
        rows = [r for r in rows if r[1] in args.src]
    inputs = [i for i in INPUTS if not args.inputs or i[0] in args.inputs.split(",")]
    table, words = [], {}
    for label, path, _ in inputs:
        latin = Font(path, 400)
        m = measure(latin)
        s = input_style(path)  # as the converter draws this input
        for name, key, text in rows:
            if key == "ns" and all(latin.glyph(c) for c in text if c != " "):
                continue  # the input draws these letters itself
            src = "sc" if key == "ko" else key
            gl = finale_glyphs(M, s, src, text, latin, m)
            if (name, "source") not in words:  # the source's own glyphs, drawn first in grey
                words[(name, "source")] = [Drawn(d.g, d.source if d.source is not None else d.drawn, None, None, d.a, d.xo, d.yo)
                                           for d in gl]
            faults, vs = [], []
            for d in gl:
                if d.drawn is None or d.plain is None:
                    continue
                v = check(d.drawn, d.plain, d.source, d.s, d.medians, debug=out / f"gate-{label}-{src}-{d.g}.png" if args.debug else None,
                          bare=d.bare, knots=src == "de")
                vs.append(v)
                if not v.ok:
                    faults.append(f"{d.g}: " + ", ".join(v.faults()))
            row = summary(vs)
            row.update(script=name, input=label, ok=not faults, faults=faults)
            table.append(row)
            words[(name, label)] = gl
            print(f"{name:22} {label:9} {'pass' if not faults else 'FAIL  ' + '; '.join(faults)}", flush=True)
    sheet(words, rows, ["source"] + [i[0] for i in inputs], out / "finale.png")
    print(out / "finale.png")
    reads = ocr(M, words, rows, [i[0] for i in inputs], out) if args.ocr else {}
    for row in table:
        row["ocr_source"] = reads.get((row["script"], "source"))
        row["ocr_port"] = reads.get((row["script"], row["input"]))
    (out / "gate.json").write_text(json.dumps(table, ensure_ascii=False, indent=1))
    print(out / "gate.json")


def summary(vs: list[Verdict]) -> dict:
    """A row's verdicts summed over its glyphs: counters kept of the source's, and the worst
    of each measure."""
    kept = sum(int(v.counters.split("/")[0]) for v in vs)
    want = sum(int(v.counters.split("/")[1].split()[0]) for v in vs)
    worst = lambda f: round(max([f(v) for v in vs] or [0.0]), 1)
    return {"counters": f"{kept}/{want}", "leaks": sum(v.leaks for v in vs), "extra": sum(v.extra for v in vs),
            "outside": worst(lambda v: v.outside), "balls": worst(lambda v: v.balls), "spurs": worst(lambda v: v.spurs),
            "closed": worst(lambda v: v.closed), "undrawn": worst(lambda v: v.missing),
            "curled": sum(v.curled for v in vs), "dent": round(max([v.dent for v in vs] or [0.0]), 3)}


def sheet(words, rows, labels, path: Path, em: float = 110.0):
    """The rows as drawn: one line per script, the source first in grey."""
    k = em / 1000
    widths = [sum(d.a for d in gl) for gl in words.values()]
    colw = (max(widths) if widths else 2000) * k + em * 0.6
    names = [r[0] for r in rows]
    surf = skia.Surface(int(colw * len(labels)), int(len(names) * em * 1.5 + em * 0.3))
    c = surf.getCanvas()
    c.clear(skia.ColorWHITE)
    for ri, name in enumerate(names):
        for ci, label in enumerate(labels):
            gl = words.get((name, label))
            if not gl:
                continue
            total = sum(d.a for d in gl)
            x = (ci + 0.5) * colw - total * k / 2
            y = (ri + 1) * em * 1.5 - em * 0.25
            for d in gl:
                if d.drawn is not None:
                    c.save()
                    c.translate(x + d.xo * k, y - d.yo * k)
                    c.scale(k, -k)
                    c.drawPath(d.drawn, skia.Paint(Color=skia.Color(150, 150, 150) if label == "source" else skia.ColorBLACK, AntiAlias=True))
                    c.restore()
                x += d.a * k
    surf.makeImageSnapshot().save(str(path))


SIZES = (0.8, 0.9, 1.0, 1.1, 1.2)  # of the phone size: Vision reads each word at five sizes and the most common read stands


def word_parts(gl: list[Drawn], source: bool = False) -> list[tuple[skia.Path, float, float]]:
    """A finale word's glyphs as (path, x, baseline y down), the port's or the source's."""
    x, parts = 0.0, []
    for d in gl:
        p = d.source if source and d.source is not None else d.drawn
        if p is not None:
            parts.append((p, x + d.xo, -d.yo))
        x += d.a
    return parts


def vision(words: dict, out: Path) -> dict:
    """Vision's read of each word, {key: (parts, language)}: each is drawn at SIZES of the
    phone size and read once at each, and the most common read stands (the first on a tie).
    Returns {key: (read, [reads])}."""
    jobs, keys = [], []
    out.mkdir(parents=True, exist_ok=True)
    for key, (parts, lang) in words.items():
        for i, f in enumerate(SIZES):
            png = out / ("ocr-" + "-".join(str(k) for k in key).replace(" ", "_").replace(",", "") + f"-{i}.png")
            word_png(parts, png, PHONE_EM * DPR * f)
            jobs.append((png, lang))
            keys.append(key)
    reads = read(jobs) if jobs else []
    got = {}
    for key, r in zip(keys, reads):
        got.setdefault(key, []).append(r)
    return {k: (max(v, key=lambda r: (sum(same(r, x) or r == x for x in v), -v.index(r))), v) for k, v in got.items()}


def ocr(M, words, rows, labels, out: Path):
    """Vision's read of each finale word: the source's, then each input's port."""
    jobs = {}
    for name, key, text in rows:
        lang = VISION.get("cyrillic" if name == "Cyrillic" else key)
        if lang is None or key == "ns" and name != "Cyrillic":
            continue
        any_ = next((words[(name, l)] for l in labels if (name, l) in words), None)
        if any_ is None:
            continue
        jobs[(name, "source")] = (word_parts(any_, source=True), lang)
        for label in labels:
            if (name, label) in words:
                jobs[(name, label)] = (word_parts(words[(name, label)]), lang)
    got = vision(jobs, out)
    for name, key, text in rows:
        if (name, "source") not in got:
            print(f"{name:22} Vision does not read this script")
            continue
        src_read = got[(name, "source")][0]
        line = [f"source {src_read!r}"] + [f"{l} {got[(name, l)][0]!r} {'=' if same(got[(name, l)][0], src_read) else '≠'}"
                                           for l in labels if (name, l) in got]
        print(f"{name:22} " + "  ".join(line))
    (out / "ocr.json").write_text(json.dumps({f"{k[0]}|{k[1]}": v for k, v in got.items()}, ensure_ascii=False, indent=1))
    return {k: v[0] for k, v in got.items()}


if __name__ == "__main__":
    main()
