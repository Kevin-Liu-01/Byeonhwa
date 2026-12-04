"""Write the scroll story's data from the pipeline itself.

    python port/story.py      # site/public/story/<input>.json and site/data/story-first.json

Outlines are simplified so they hold no overlaps and fill the same even-odd or not.
Every glyph on a stage is also held as strokes, each a piece of its drawn outline with
the stroke's median (port/pieces.py), so the page can carry one stroke into another and
every frame is drawn from real Byeonhwa strokes. The pieces of a glyph fill exactly its
outline, which the page shows while a stage holds still. port/check_morph.mjs then runs
the page's own motion over every move and fails the build on a stroke that thins to a
neck on its way or a landing that is not the glyph itself.

The stages: the Latin line, the strokes Byeonhwa measures in it, 永 built from them (each
stroke from the letter the pipeline says it borrows from), hanzi, kana, Hangul as jamo and
then as syllables, and Traditional Chinese with Hebrew. Links say which stroke of one stage
becomes which stroke of the next. The finale sets "hello" in every script, each marked
ported or source: a row is ported in an input only where every glyph of it passes
port/legible.py's gate at the size the finale shows on a phone, and otherwise shows its
source. Greek and Cyrillic come with the Latin input; an input without them takes the
letters they share with Latin from its own Latin, and the rest are drawn from Noto Sans's
strokes in its measures. The cloud's glyphs pass the same gate, and one that fails is
left out.
"""

from __future__ import annotations

import json
import math
import pickle
import subprocess
import sys
from dataclasses import replace

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402
import pathops  # noqa: E402
import skia  # noqa: E402
import uharfbuzz as hb  # noqa: E402

from build_font import contours  # noqa: E402
from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from legible import VISION, bare_style, check, finale_glyphs, medians_in_face, plain_style, same, source_in_face, vision, word_parts  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from pieces import drawn_pieces, latin_pieces  # noqa: E402
from render import CENTER, face_advance, script_of, style_from  # noqa: E402
from ts_engine import draw_glyph, glyph_parts, input_style  # noqa: E402
from site_data import NAMES, borrowed, svg_d  # noqa: E402
from skeleton import HEAVY_WGHT, heavy_widths, strokes  # noqa: E402
from testset import ROOT, SOURCE, SOURCE_JP  # noqa: E402

V = ROOT / "vendor"
FONTS = {"sc": SOURCE, "jp": SOURCE_JP, "tc": V / "noto-cjk-tc-vf/NotoSansCJKtc-VF.otf",
         "he": V / "noto-hebrew/NotoSansHebrew[wdth,wght].ttf", "ar": V / "noto-arabic/NotoSansArabic[wdth,wght].ttf",
         "th": V / "noto-thai/NotoSansThai[wdth,wght].ttf", "de": V / "noto-devanagari/NotoSansDevanagari[wdth,wght].ttf",
         "ns": V / "noto-sans/NotoSans[wdth,wght].ttf"}
SOURCE_NAMES = {"sc": "Noto Sans CJK SC", "jp": "Noto Sans CJK JP", "tc": "Noto Sans CJK TC",
                "he": "Noto Sans Hebrew", "ar": "Noto Sans Arabic", "th": "Noto Sans Thai",
                "de": "Noto Sans Devanagari", "ns": "Noto Sans"}
# Greek and Cyrillic letters drawn like Latin ones: an input without them takes these from its own Latin
SHARED = dict(zip("АВЕКМНОРСТХаеорсухΑΒΕΖΗΙΚΜΝΟΡΤΥΧο", "ABEKMHOPCTXaeopcyxABEZHIKMNOPTYXo"))
LATIN_LINE = "Hello, Latin typeface"
OUT = ROOT / "site/public/story"
WIDE, NARROW = (1600, 900), (900, 1600)

CAPTIONS = [
    "Byeonhwa reads a Latin typeface and draws Chinese, Japanese and Korean with its strokes.",
    "It measures each stroke of the Latin: the stem, the bar, the bowl, the diagonal, the terminal, the tail and the dot.",
    "Each stroke of 永 takes its width and its ends from the letter it borrows from.",
]

# the cloud: 永 multiplies into Byeonhwa's own glyphs, one wave of scripts after another.
# Each wave is (key, caption, source, characters, language)
WAVES = [
    ("hanzi", "Hanzi are drawn from the same strokes.", "sc", "你好人大天木水火山文学中国日月心道我和书字生年家时会说爱", None),
    ("kana", "Kana keep their curves.", "jp", "こんにちはあいうえおかきくけさしすのまやらわカタナアイウ", "ja"),
    ("hangul", "Hangul syllables are built from jamo.", "sc", "안녕하세요한국어글사랑우리말나라", "ko"),
]
MARK = {"hanzi": "Hanzi", "kana": "Kana", "hangul": "Hangul"}  # the words a wave's caption sets in the red its glyphs bud in
MORE = [("tc", "哈囉繁體學國語書愛", "zh-Hant"), ("he", "שלום אבגדהכמנרת", None), ("ar", "مرحبا سلام", None),
        ("th", "สวัสดี ขอบคุณ", None), ("de", "नमस्ते धन्यवाद", None)]
MORE_NAMES = {"tc": "Traditional Chinese", "he": "Hebrew", "ar": "Arabic", "th": "Thai", "de": "Devanagari"}
CLOUD_LETTERS = "ΓειάσςΔΛΣΩαβγδλπωПривтБГДЖЛФЯбгджзлпфцшя"  # drawn only for an input without them

# the finale: hello in every script. "latin" rows come with the Latin input itself
FINALE = [("Latin", "latin", "Hello"), ("Greek", "latin", "Γειά σας"), ("Cyrillic", "latin", "Привет"),
          ("Chinese, simplified", "sc", "你好"), ("Chinese, traditional", "tc", "哈囉"), ("Japanese", "jp", "こんにちは"),
          ("Korean", "sc", "안녕하세요"), ("Hebrew", "he", "שלום"), ("Arabic", "ar", "مرحبا"),
          ("Thai", "th", "สวัสดี"), ("Devanagari", "de", "नमस्ते")]
TRY_PORT = ("he", "ar", "th", "de")  # scripts beyond CJK, drawn from their Noto sources' medians


# ---- geometry ------------------------------------------------------------------------------

def holes(path: skia.Path, px: int = 160) -> int:
    """Counters in an outline, read from a raster: the background regions that the
    background around the glyph cannot reach. A counter thinner than a pixel at this
    size does not count, nor one under 4 pixels, which is the raster closing an acute
    crotch (И's stem and diagonal) at some sizes and not others."""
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
        stack, touches, area = [(sy, sx)], False, 0
        seen[sy, sx] = True
        while stack:
            y, x = stack.pop()
            area += 1
            if y in (0, px - 1) or x in (0, px - 1):
                touches = True
            for ny, nx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= ny < px and 0 <= nx < px and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        count += not touches and area >= 4
    return count


def crossings(path: skia.Path, y: float, least: float = 8.0) -> int:
    """How many strokes a level line at y crosses. A run or a gap under `least` units does
    not count."""
    b = path.computeTightBounds()
    xs = np.arange(b.left() - 4, b.right() + 6, 2.0)
    runs, start = [], None
    for x in xs:
        on = path.contains(float(x), y)
        if on and start is None:
            start = x
        elif not on and start is not None:
            if runs and start - runs[-1][1] < least:
                runs[-1] = (runs[-1][0], x)
            else:
                runs.append((start, x))
            start = None
    return sum(1 for a, z in runs if z - a >= least)


def past(port: skia.Path, src: skia.Path) -> float:
    """How far a port's ink runs past its source's on any side, in units: a miter that runs
    on past the source's corner (И's foot below the baseline, Ζ's past its bar)."""
    a, b = port.computeTightBounds(), src.computeTightBounds()
    return max(b.left() - a.left(), a.right() - b.right(), b.top() - a.top(), a.bottom() - b.bottom())


LINES = (0.25, 0.5, 0.75)  # of the x-height or cap height


def stems_match(port: skia.Path, src: skia.Path, height: float) -> list[str]:
    """Where a ported letter's strokes cross a level line a different number of times from
    its source's: И's two stems and diagonal are three at each line, and a miter that runs
    a stem into the diagonal makes two. A bar may sit a little higher or lower than the
    source's (a twelfth of the height), so the source is read at three lines around each."""
    bad = []
    for f in LINES:
        got = crossings(port, f * height)
        near = {crossings(src, (f + d) * height) for d in (-1 / 12, 0.0, 1 / 12)}
        if got not in near:
            bad.append(f"{got} strokes at {f:.2f} for {crossings(src, f * height)}")
    return bad


# ---- glyphs -----------------------------------------------------------------------------------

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


class Glyphs:
    """Every glyph the story sets, as its outline and advance. A glyph on a stage of the
    morph also gets its strokes ("s"), from what drew it."""

    def __init__(self):
        self.table = {}
        self.how = {}

    def latin(self, font: Font, g: str) -> str:
        gid = "L:" + g
        if gid not in self.table:
            path = font.skpath(g)
            self.table[gid] = {"d": svg_d(skia.Simplify(path) or path), "a": round(font.advance(g), 1)}
            self.how[gid] = ("latin", font, g)
        return gid

    def staged(self, gid: str, stem: float) -> None:
        """Cut a glyph on a stage into its strokes. `stem` is the Latin input's stem."""
        if "s" in self.table[gid]:
            return
        how = self.how.get(gid)
        if how is None:
            self.table[gid]["s"] = []
        elif how[0] == "latin":
            _, font, g = how
            self.table[gid]["s"] = latin_pieces(font, g, stem) if font.glyph(g) else []
        else:
            _, drawn, parts = how
            self.table[gid]["s"] = drawn_pieces(drawn, parts)

    def ported(self, key: str, meds, s, rep: str, adv: float, source: skia.Path | None = None,
               light: skia.Path | None = None) -> str:
        """A glyph drawn by Byeonhwa. CJK sits in the face (its advance and size from the
        Latin); other scripts keep the source's scale and advance, and with the source's
        outline keep its counters (and with the light master's, Devanagari's knots)."""
        if key in self.table:
            return key
        native = script_of(rep) in ("other", "latin")
        dx = (1000 - adv) / 2 if abs(adv - 1000) >= 1 and not native else 0.0
        shifted = [replace(st, pts=st.pts + (dx, 0)) for st in meds] if dx else meds
        out = (face_advance(adv, s) - 1000) / 2 if dx else 0.0
        cx, cy = CENTER
        fx, fy = (1.0, 1.0) if native else (s.sx, s.sy)
        drawn = draw_glyph(meds, s, rep, adv, source, light)
        self.table[key] = {"d": svg_d(skia.Simplify(drawn) or drawn),
                           "a": round(adv if native else face_advance(adv, s), 1)}

        def parts():  # each stroke as glyph_parts draws it, moved as draw_glyph moves the glyph
            out_ = []
            for path, _, st in glyph_parts(shifted, s, rep, source):
                path = skia.Path(path)
                path.offset(out, 0)
                pts = np.array([(cx + (x - cx) * fx + out, cy + (y - cy) * fy) for x, y in st.pts])
                out_.append((path, pts, st.closed))
            return out_
        self.how[key] = ("ported", drawn, _Lazy(parts))
        return key

    def source(self, font: Font, g: str, tag: str) -> str:
        gid = f"S:{tag}:{g}"
        if gid not in self.table:
            path = font.skpath(g)
            self.table[gid] = {"d": svg_d(skia.Simplify(path) or path), "a": round(font.advance(g), 1), "s": []}
        return gid


class _Lazy(list):
    """A list made only when first read: most glyphs are never on a stage."""

    def __init__(self, make):
        super().__init__()
        self.make, self.done = make, False

    def __iter__(self):
        if not self.done:
            self.extend(self.make())
            self.done = True
        return super().__iter__()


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


def port_word(G: Glyphs, M: Medians, s, label: str, src: str, text: str, lang=None):
    """A word drawn by Byeonhwa: (gid, x offset, y offset, advance) per glyph."""
    out = []
    reg = M.regular(src)
    for g, xo, yo, adv in shaped(FONTS[src], text, lang):
        ch = next((c for c in text if reg.glyph(c) == g), None)
        meds = M.get(src, g, ch)
        if not meds:
            continue
        rep = ch or text[0]
        other = script_of(rep) == "other"
        source, light = (reg.skpath(g), M.light(src).skpath(g)) if other else (None, None)
        gid = G.ported(f"P:{label}:{src}:{g}", meds, s, rep, reg.advance(g), source, light)
        out.append((gid, xo, yo, G.table[gid]["a"]))  # the drawn glyph sits in its face advance
    return out


def legible(M: Medians, s, src: str, g: str, ch: str | None, rep: str, label: str) -> list[str]:
    """The gate's faults for one ported glyph (port/legible.py), or none."""
    reg = M.regular(src)
    meds = M.get(src, g, ch)
    other = script_of(rep) == "other"
    sp, adv = reg.skpath(g), reg.advance(g)
    src_, light = (sp, M.light(src).skpath(g)) if other else (None, None)
    drawn = draw_glyph(meds, s, rep, adv, src_, light)
    plain = draw_glyph(meds, plain_style(s), rep, adv, src_, light)
    v = check(drawn, plain, source_in_face(sp, s, rep, adv), s, medians_in_face(meds, s, rep, adv),
              bare=lambda: draw_glyph(meds, bare_style(s), rep, adv, src_, light), knots=src == "de")
    return v.faults()


def word_faults(M: Medians, s, label: str, src: str, text: str, lang=None) -> list[str]:
    """Every glyph of a finale word that fails the gate, as "glyph: faults"."""
    reg = M.regular(src)
    out = []
    for g, *_ in shaped(FONTS[src], text, lang):
        ch = next((c for c in text if reg.glyph(c) == g), None)
        if not M.get(src, g, ch):
            continue
        bad = legible(M, s, src, g, ch, ch or text[0], label)
        if bad:
            out.append(f"{g}: " + ", ".join(bad))
    return out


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


def letter_faults(meds, s, ch: str, advance: float, src: skia.Path, height: float) -> list[str]:
    """What keeps a ported letter out of the page: a counter lost or added, a stroke lost
    or merged at a level line, or ink past the source's outline by more than 0.7 stems.
    Strokes and extent are read without serifs and beaks, which the input adds on purpose."""
    bad = []
    got, want = holes(draw_glyph(meds, s, ch, advance, src)), holes(src)
    if got != want:
        bad.append(f"{got} counters for {want}")
    plain = draw_glyph(meds, replace(s, head=None, foot=None, beak=0.0), ch, advance, src)
    bad += stems_match(plain, src, height)
    over = past(plain, src)
    if over > 0.7 * s.stem:
        bad.append(f"ink {over / s.stem:.2f} stems past the source")
    bad += check(draw_glyph(meds, s, ch, advance, src), plain, src, s, medians_in_face(meds, s, ch, advance),
                 bare=lambda: draw_glyph(meds, bare_style(s), ch, advance, src)).faults()
    return bad


def letters_word(G: Glyphs, M: Medians, latin: Font, m: dict, label: str, text: str):
    """Greek or Cyrillic for an input that has none. A letter the script shares with Latin
    is the input's own (Р is its P); every other letter is drawn from Noto Sans's strokes in
    the input's measures. None when a letter loses a counter of its source."""
    ns = M.regular("ns")
    m_ns = measure(ns)
    s = letters_style(m, m_ns)
    out = []
    for ch in text:
        if ch in SHARED or ch == " ":
            g = latin.glyph(SHARED.get(ch, ch))
            out.append((G.latin(latin, g), 0.0, 0.0, latin.advance(g)))
            continue
        g = ns.glyph(ch)
        sx, sy = letter_scale(latin, m, ns, m_ns, ch)
        meds = [replace(st, pts=st.pts * (sx, sy)) for st in M.get("ns", g)]
        src = skia.Path(ns.skpath(g))
        src.transform(skia.Matrix.Scale(sx, sy))
        bad = letter_faults(meds, s, ch, ns.advance(g) * sx, src, m["cap"] if ch.isupper() else m["xheight"])
        if bad:
            print(f"  {label} {ch}: " + "; ".join(bad))
            return None
        gid = G.ported(f"P:{label}:ns:{g}", meds, s, ch, ns.advance(g) * sx, src)
        out.append((gid, 0.0, 0.0, G.table[gid]["a"]))
    return out


def source_word(G: Glyphs, M: Medians, src: str, text: str, lang=None):
    reg = M.regular(src)
    return [(G.source(reg, g, src), xo, yo, adv) for g, xo, yo, adv in shaped(FONTS[src], text, lang)]


def latin_word(G: Glyphs, font: Font, path, text: str):
    return [(G.latin(font, g), xo, yo, adv) for g, xo, yo, adv in shaped(path, text)]


# ---- layout -------------------------------------------------------------------------------------

def line(word, size: float, cx: float, base: float):
    """Instances [gid, x, y, scale] for a word centred on cx with its baseline at base."""
    k = size / 1000
    total = sum(a for *_, a in word) * k
    x, out = cx - total / 2, []
    for gid, xo, yo, adv in word:
        out.append([gid, round(x + xo * k, 1), round(base - yo * k, 1), round(k, 4)])
        x += adv * k
    return out


def cjk_base(size: float, cy: float) -> float:
    return cy + 0.38 * size  # the ideographic box's centre sits 380 units above the baseline


def guides(font: Font) -> dict:
    """The Latin's own guide lines in its em, y up: the ascender (the top of h), the x-height,
    the baseline at 0 and the descender (the foot of p), as a copybook rules them."""
    top = lambda c: font.skpath(font.glyph(c)).computeTightBounds()
    return {"asc": round(top("h").bottom(), 1), "x": round(top("x").bottom(), 1), "desc": round(top("p").top(), 1)}


def split(word, *counts):
    out, i = [], 0
    for c in counts:
        out.append(word[i:i + c])
        i += c
    return out


# ---- links between stages ---------------------------------------------------------------------

def med(r: dict) -> np.ndarray:
    """A stroke's median, y down."""
    return np.array(r["m"]).reshape(-1, 2)


def world(G: Glyphs, inst, off=None):
    """Every stroke of a stage in world units: (instance, stroke, points, length, closed)."""
    out = []
    for ii, (gid, x, y, k) in enumerate(inst):
        for si, r in enumerate(G.table[gid]["s"]):
            p = med(r) * k + (x, y)
            if off and off[ii]:
                p = p + off[ii][si]
            out.append((ii, si, p, float(np.hypot(*np.diff(p, axis=0).T).sum()), r["c"]))
    return out


def match(A, B, diag: float):
    """Pair strokes of two stages by position, direction and length; the rest appear or go."""
    cost = []
    for a, (_, _, pa, la, _) in enumerate(A):
        ca, da = pa.mean(0), pa[-1] - pa[0]
        for b, (_, _, pb, lb, _) in enumerate(B):
            cb, db = pb.mean(0), pb[-1] - pb[0]
            cos = abs(np.dot(da, db)) / max(np.hypot(*da) * np.hypot(*db), 1e-6)
            c = math.dist(ca, cb) / diag + 0.35 * (1 - cos) + 0.25 * abs(la - lb) / max(la, lb, 1)
            cost.append((c, a, b))
    cost.sort()
    used_a, used_b, links = set(), set(), []
    for c, a, b in cost:
        if a in used_a or b in used_b or c > 0.75:
            continue
        used_a.add(a), used_b.add(b)
        pa, pb = A[a][2], B[b][2]
        rev = int(math.dist(pa[0], pb[-1]) + math.dist(pa[-1], pb[0]) < math.dist(pa[0], pb[0]) + math.dist(pa[-1], pb[-1]))
        links.append([A[a][0], A[a][1], B[b][0], B[b][1], rev])
    links += [[A[a][0], A[a][1], -1, -1, 0] for a in range(len(A)) if a not in used_a]
    links += [[-1, -1, B[b][0], B[b][1], 0] for b in range(len(B)) if b not in used_b]
    return links


def facing(pa, la, pb, lb) -> int:
    """1 when stroke b runs the other way to stroke a: their ends' directions disagree, so a
    j's hook goes to a hook and its top to the top. A stroke that nearly closes on itself
    has no direction to read, and then the nearer ends pair."""
    ca, cb = pa[-1] - pa[0], pb[-1] - pb[0]
    if np.hypot(*ca) > 0.3 * la and np.hypot(*cb) > 0.3 * lb:
        return int(np.dot(ca, cb) < 0)
    return int(math.dist(pa[0], pb[-1]) + math.dist(pa[-1], pb[0]) < math.dist(pa[0], pb[0]) + math.dist(pa[-1], pb[-1]))


def identity(G: Glyphs, inst):
    return [[i, k, i, k, 0] for i, (gid, *_) in enumerate(inst) for k in range(len(G.table[gid]["s"]))]


PRIORITY = "jticaesrEovlH"  # a 永 stroke takes the letter it borrows its most telling part from
STAND_IN = {"v": "y", "j": "y"}  # a line with no v or j borrows from y: its arm, its descender


def stand_in_stroke(pts: list, letter: str) -> int:
    """The stroke of y that stands in for a letter: for j's tail, the stroke that reaches
    lowest (y down); for v's diagonal, the longest of the others that leans between 20 and
    70 degrees, or the longest of the others. A piece under a quarter of y's longest stroke
    (a serif, a fragment) stands in for neither."""
    low = int(np.argmax([q[:, 1].max() for q in pts]))
    if letter == "j":
        return low
    length = [float(np.hypot(*np.diff(q, axis=0).T).sum()) for q in pts]
    lean = lambda q: abs(math.degrees(math.atan2(q[-1, 1] - q[0, 1], q[-1, 0] - q[0, 0]))) % 180
    others = [i for i in range(len(pts)) if i != low and length[i] >= 0.25 * max(length)] or [low]
    slanted = [i for i in others if 20 <= min(lean(pts[i]), 180 - lean(pts[i])) <= 70]
    return max(slanted or others, key=lambda i: length[i])


def borrow_links(G: Glyphs, latin_inst, latin_word_glyphs, yong_inst, yong_borrow, off):
    """Each stroke of 永 from a stroke of the letter it borrows from; other strokes go."""
    letters = {}
    for ii, (gid, *_) in enumerate(latin_inst):
        letters.setdefault(latin_word_glyphs[ii], []).append(ii)
    A = world(G, latin_inst, off)
    B = world(G, yong_inst)
    used, links = set(), []
    for b, (bi, bk, pb, lb, closed) in enumerate(B):
        # the first letter in PRIORITY that this stroke borrows from and that still has a free
        # stroke in the line: its own, or the stand-in's one stroke that shows the wanted part.
        # An open stroke never takes a closed one (o's bowl): a ring cannot open into a bent
        # stroke without thinning on the way.
        fits = lambda a: a not in used and (closed or not A[a][4])
        want, cands = None, []
        for ch in PRIORITY:
            if ch not in yong_borrow[bk]:
                continue
            if ch in letters:
                cands = [a for a, (ai, *_) in enumerate(A) if ai in letters[ch] and fits(a)]
                if ch == "H" and cands:  # H lends its bar, as the parts stage names it
                    cands = [max(cands, key=lambda a: abs(A[a][2][-1, 0] - A[a][2][0, 0]) - abs(A[a][2][-1, 1] - A[a][2][0, 1]))]
            elif STAND_IN.get(ch) in letters:
                for ai in letters[STAND_IN[ch]]:
                    strokes = [a for a, (aj, *_) in enumerate(A) if aj == ai]
                    pick = strokes[stand_in_stroke([A[a][2] for a in strokes], ch)]
                    cands = [pick] if fits(pick) else []
                    if cands:
                        break
            if cands:
                want = ch
                break
        if not cands:
            cands = [a for a in range(len(A)) if a not in used]
        db = pb[-1] - pb[0]

        def fit(a):
            pa = A[a][2]
            da = pa[-1] - pa[0]
            cos = abs(np.dot(da, db)) / max(np.hypot(*da) * np.hypot(*db), 1e-6)
            short = want == "i" or want == "."
            return (A[a][3] if short else -A[a][3] * cos)  # the dot: the shortest; others: long and aligned

        a = min(cands, key=fit)
        used.add(a)
        links.append([A[a][0], A[a][1], bi, bk, facing(A[a][2], A[a][3], pb, lb)])
    links += [[A[a][0], A[a][1], -1, -1, 0] for a in range(len(A)) if a not in used]
    return links


def explode(G: Glyphs, inst, amount: float):
    """Per instance and stroke, an offset that pulls each stroke away from its glyph's middle."""
    out = []
    for gid, x, y, k in inst:
        recs = G.table[gid]["s"]
        if not recs:
            out.append(None)
            continue
        cents = [med(r).mean(0) * k for r in recs]
        mid = np.mean(cents, axis=0)
        offs = []
        for c in cents:
            v = c - mid
            n = np.hypot(*v)
            offs.append((v / n * amount * k * 1000 * 0.22 + v * 0.35).round(1).tolist() if n > 1e-6 else [0.0, -amount * k * 220])
        out.append(offs)
    return out


# ---- the story -------------------------------------------------------------------------------

def build(label: str, path, G: Glyphs, M: Medians, src_m, cw, holds: dict) -> dict:
    latin = Font(path, 400)
    s = input_style(path)  # as the converter draws this input
    lw = latin_word(G, latin, path, LATIN_LINE)
    chars = [c for c in LATIN_LINE]
    lw_chars = chars[:len(lw)] if len(lw) == len(chars) else [""] * len(lw)
    yong = port_word(G, M, s, label, "sc", "永")
    m = measure(latin)
    for gid, *_ in lw + yong:
        G.staged(gid, m["stem"])

    stages = {"wide": [], "narrow": []}
    for lay, (W, H) in (("wide", WIDE), ("narrow", NARROW)):
        cx, cy = W / 2, H / 2
        if lay == "wide":
            L = line(lw, 150, cx, cy + 52)
            Y = line(yong, 600, cx, cjk_base(600, cy))
            L_chars = lw_chars
        else:
            a, b = split(lw, 6, len(lw) - 6)
            b = b[1:]  # the space that started the second line
            L = line(a, 120, cx, cy - 40) + line(b, 120, cx, cy + 120)
            L_chars = lw_chars[:6] + lw_chars[7:]
            Y = line(yong, 760, cx, cjk_base(760, cy))
        parts_off = explode(G, L, 1.0)
        labels = part_labels(G, L, L_chars, parts_off, lay)
        yong_borrow = [st["letters"] for st in yong_letters(s, M)]
        seq = [("latin", L, None, []), ("parts", L, parts_off, labels), ("yong", Y, None, yong_labels(s, M, Y))]
        for i, (key, inst, off, lab) in enumerate(seq):
            link = None
            if key == "parts":
                link = identity(G, inst)
            elif key == "yong":
                link = borrow_links(G, seq[i - 1][1], L_chars, inst, yong_borrow, seq[i - 1][2])
            stages[lay].append({"key": key, "inst": inst, "off": off, "labels": lab, "link": link})

    finale = []
    for name, src, text in FINALE:
        if src == "latin" and all(latin.glyph(c) for c in text if c != " "):
            word = latin_word(G, latin, path, text)
            status, note = "source", f"From {NAMES[label][1]}"
        elif src == "latin":
            word = letters_word(G, M, latin, measure(latin), label, text)
            status, note = "ported", "Ported by Byeonhwa"
            if not word:  # a letter fails: the row shows Noto Sans's own
                word = source_word(G, M, "ns", text)
                status, note = "source", f"From {SOURCE_NAMES['ns']}: Byeonhwa's port does not hold at this size"
        else:
            lang = {"jp": "ja", "tc": "zh-Hant"}.get(src)
            bad = word_faults(M, s, label, src, text, lang)
            holds["ko" if name == "Korean" else src] = not bad
            if bad:
                print(f"  {label} {name}: " + "; ".join(bad))
                word = source_word(G, M, src, text, lang)
                status, note = "source", f"From {SOURCE_NAMES[src]}: Byeonhwa's port does not hold at this size"
            else:
                word = port_word(G, M, s, label, src, text, lang)
                status, note = "ported", "Ported by Byeonhwa"
        if word:
            row = line(word, 1000, 0, 0)
            finale.append({"name": name, "status": status, "note": note, "inst": row,
                           "width": round(sum(a for *_, a in word), 1), "rtl": src in ("he", "ar")})
        else:
            finale.append({"name": name, "status": status, "note": note, "inst": [], "width": 0, "rtl": False})
    read_rows(G, M, s, label, latin, finale, holds)
    cl = cloud(label, latin, s, M, holds)
    captions = CAPTIONS + [w["caption"] for w in cl["waves"]]
    # the thinnest stroke of the Latin, which no stroke of the morph may thin below
    thin = min(m[k] for k in ("stem", "bar", "o_top", "o_bottom", "o_side"))
    return {"input": NAMES[label][0], "name": NAMES[label][1], "captions": captions, "guides": guides(latin),
            "stages": stages, "finale": finale, "cloud": cl, "thin": round(float(thin), 1)}


def read_rows(G: Glyphs, M: Medians, s, label: str, latin: Font, finale: list, holds: dict) -> None:
    """The second check: macOS Vision reads each ported row of a script it reads, from the
    source and from the port, at the finale's phone size (port/legible.py). A row whose port
    Vision reads otherwise shows its source."""
    m = measure(latin)
    jobs, rows = {}, {}
    for i, (name, src, text) in enumerate(FINALE):
        if finale[i]["status"] != "ported":
            continue
        key = "ns" if src == "latin" else src
        lang = VISION.get("cyrillic" if name == "Cyrillic" else "ko" if name == "Korean" else key)
        if lang is None or name == "Greek":
            continue
        gl = finale_glyphs(M, s, key, text, latin, m)
        jobs[(name, "source")] = (word_parts(gl, source=True), lang)
        jobs[(name, "port")] = (word_parts(gl), lang)
        rows[name] = (i, key, text)
    got = vision(jobs, ROOT / f"proofs/legible/ocr-{label}")
    for name, (i, key, text) in rows.items():
        want, (read_, reads) = got[(name, "source")][0], got[(name, "port")]
        if same(read_, want):
            continue
        print(f"  {label} {name}: Vision reads {reads} for {want!r}")
        holds["ko" if name == "Korean" else key] = False
        lang = {"jp": "ja", "tc": "zh-Hant"}.get(key)
        word = source_word(G, M, key, text, lang)
        finale[i] = {"name": name, "status": "source", "note": f"From {SOURCE_NAMES[key]}: Byeonhwa's port does not hold at this size",
                     "inst": line(word, 1000, 0, 0), "width": round(sum(a for *_, a in word), 1), "rtl": key in ("he", "ar")}


# ---- the cloud ------------------------------------------------------------------------------

def compact_d(path: skia.Path) -> tuple[str, list[int]]:
    """An outline as SVG path data for the cloud, where glyphs are drawn small: polygons
    thinned to a unit, on whole units, each point relative to the last, y down. Also its
    bounds as [left, top, right, bottom]."""
    polys, _ = contours(skia.Simplify(path) or path, 1.0)
    out, xs, ys = [], [], []
    for poly in polys:
        q = np.round(np.asarray(poly) * (1, -1)).astype(int)
        q = q[np.r_[True, np.any(np.diff(q, axis=0) != 0, axis=1)]]
        if len(q) < 3:
            continue
        xs += list(q[:, 0])
        ys += list(q[:, 1])
        steps = "".join(f"l{dx} {dy}" for dx, dy in np.diff(q, axis=0))
        out.append(f"M{q[0][0]} {q[0][1]}{steps}z")
    d = "".join(out).replace(" -", "-")
    return d, [int(min(xs)), int(min(ys)), int(max(xs)), int(max(ys))] if xs else [0, 0, 0, 0]


def cloud(label: str, latin: Font, s, M: Medians, holds: dict) -> dict:
    """The glyphs 永 multiplies into, wave by wave, as compact outlines in this input's
    style. Every glyph is Byeonhwa's and passes the finale's gate (port/legible.py); one that
    fails is left out and counted. The other scripts come only where their finale row holds
    in this input, Greek and Cyrillic only for an input without them, each passing
    letter_faults. Seeds and layout are the page's."""
    glyphs, waves, left = {}, [], []

    def keep(gid, path):
        d, b = compact_d(path)
        if d:
            glyphs[gid] = {"d": d, "b": b}
            return gid
        return None

    def passes(src, g, ch, rep):
        bad = legible(M, s, src, g, ch, rep, label)
        if bad:
            left.append(f"{src}:{ch or g}")
            print(f"  cloud {label} {src} {ch or g}: " + ", ".join(bad) + ", left out")
        return not bad

    for key, caption, src, chars, _lang in WAVES:
        reg = M.regular(src)
        gids = []
        for ch in chars:
            g = reg.glyph(ch)
            meds = M.get(src, g, ch) if g else None
            if meds and passes(src, g, ch, ch):
                gids.append(keep(f"C:{src}:{g}", draw_glyph(meds, s, ch, reg.advance(g))))
        waves.append({"key": key, "caption": caption, "mark": [MARK[key]], "gids": [g for g in gids if g]})

    more, named = [], []
    for src, text, lang in MORE:
        if src != "tc" and not holds.get(src):
            continue
        reg = M.regular(src)
        got = 0
        for word in text.split():
            for g, *_ in shaped(FONTS[src], word, lang):
                if f"C:{src}:{g}" in glyphs:
                    continue
                ch = next((c for c in word if reg.glyph(c) == g), None)
                meds = M.get(src, g, ch)
                if not meds:
                    continue
                if src == "tc":
                    path = draw_glyph(meds, s, ch or word[0], reg.advance(g))
                else:
                    sp = reg.skpath(g)
                    b = sp.computeTightBounds()
                    if b.height() < 250 or reg.advance(g) < 150:  # marks and joiners are not glyphs of their own
                        continue
                    path = draw_glyph(meds, s, word[0], reg.advance(g), sp, M.light(src).skpath(g))
                if not passes(src, g, ch, ch or word[0]):
                    continue
                gid = keep(f"C:{src}:{g}", path)
                if gid:
                    more.append(gid)
                    got += 1
        if got:
            named.append(MORE_NAMES[src])
    if not all(latin.glyph(c) for c in CLOUD_LETTERS):
        ns = M.regular("ns")
        m, m_ns = measure(latin), measure(ns)
        ls = letters_style(m, m_ns)
        got = 0
        for ch in CLOUD_LETTERS:
            if ch in SHARED:
                continue
            g = ns.glyph(ch)
            sx, sy = letter_scale(latin, m, ns, m_ns, ch)
            meds = [replace(st, pts=st.pts * (sx, sy)) for st in M.get("ns", g)]
            sp = skia.Path(ns.skpath(g))
            sp.transform(skia.Matrix.Scale(sx, sy))
            bad = letter_faults(meds, ls, ch, ns.advance(g) * sx, sp, m["cap"] if ch.isupper() else m["xheight"])
            if bad:
                left.append(f"ns:{ch}")
                print(f"  cloud {label} {ch}: " + "; ".join(bad) + ", left out")
                continue
            gid = keep(f"C:ns:{g}", draw_glyph(meds, ls, ch, ns.advance(g) * sx, sp))
            if gid:
                more.append(gid)
                got += 1
        if got:
            named[1:1] = ["Greek", "Cyrillic"]
    if more:
        list_ = ", ".join(named[:-1]) + " and " + named[-1] if len(named) > 1 else named[0]
        waves.append({"key": "more", "caption": f"{list_} {'port' if len(named) > 1 else 'ports'} the same way.", "mark": named, "gids": more})
    return {"waves": waves, "glyphs": glyphs, "left": len(left)}


def yong_letters(s, M: Medians):
    meds = M.get("sc", None, "永")
    parts = glyph_parts(meds, s, "永")
    return [{"letters": letters} for _, letters, _ in borrowed(parts, s)]


def yong_labels(s, M: Medians, inst):
    """The Latin letter beside each borrowed end of 永, in world units."""
    meds = M.get("sc", None, "永")
    gid, x, y, k = inst[0]
    out = []
    for _, _, labels in borrowed(glyph_parts(meds, s, "永"), s):
        for q, letter in labels:
            out.append([letter, round(x + q[0] * k, 1), round(y - q[1] * k, 1)])
    return out


# the seven kinds of stroke Byeonhwa measures, each with the letters that show it, best first
KINDS = {"bar": "H", "stem": "l", "bowl": "o", "diagonal": "vy", "terminal": "c", "tail": "jy", "dot": "i"}


LABEL = {"wide": 30.0, "narrow": 34.0}  # the labels' font size on each stage (Story.tsx)
LEAD_PAD, LEAD_MIN = 7.0, 8.0  # Story.tsx: a leader stops this far short of each end; a shorter one is left out


def leader(poly: np.ndarray, x: float, y: float, w: float, h: float):
    """The hairline Story.tsx draws from a label's box (w by h about x, y) to the point of
    its stroke's outline nearest the label, or None where the label already touches it."""
    d = poly - (x, y)
    e = poly[int(np.argmin((d ** 2).sum(1)))]
    dx, dy = e[0] - x, e[1] - y
    n = float(np.hypot(dx, dy))
    if not n:
        return None
    out = min(w / 2 / abs(dx) if dx else np.inf, h / 2 / abs(dy) if dy else np.inf) * n + LEAD_PAD
    if n - LEAD_PAD - out < LEAD_MIN:
        return None
    u = np.array([dx, dy]) / n
    return np.array([x, y]) + u * out, e - u * LEAD_PAD


def inside(pts: np.ndarray, poly: np.ndarray) -> np.ndarray:
    """Which points lie inside a closed outline (even-odd)."""
    x, y = pts[:, :1], pts[:, 1:]
    x0, y0 = poly[:, 0], poly[:, 1]
    x1, y1 = np.roll(x0, -1), np.roll(y0, -1)
    span = (y0 > y) != (y1 > y)
    xi = x0 + (y - y0) * (x1 - x0) / np.where(y1 == y0, 1e-9, y1 - y0)
    return (span & (x < xi)).sum(1) % 2 == 1


def part_labels(G: Glyphs, inst, chars, off, lay: str = "wide"):
    """Names for the strokes Byeonhwa measures, each for the first letter in the line that
    shows it, as [name, x, y, letter, stroke]: the letter's place in the line and the stroke
    the page lights with the label and joins to it with a leader. A label sits on a line
    above or below its row of letters, clear of other labels and leaders. Its preferred side
    is the dot's above, the tail's below, otherwise above a row with another row below it and
    below the last row, and a lone row takes turns. Of the clear spots it takes the one whose
    leader is most upright, shortest, and runs least alongside other strokes or through rows
    of letters, on its preferred side and nearest its stroke. Where open space just above or
    below its own stroke, clear of all ink, scores better, it sits there, between rows if it
    must. A leader crosses no other stroke, where it would read as naming that one, unless no
    spot is left without; a label whose leader crosses is placed again first. Labels stay on
    the stage."""
    found = []
    for order, (kind, letters) in enumerate(KINDS.items()):
        hits = [(ii, c) for c in letters for ii in range(len(inst)) if ii < len(chars) and chars[ii] == c and G.table[inst[ii][0]]["s"]]
        if not hits:
            continue
        ii, ch = min(hits, key=lambda h: (letters.index(h[1]), h[0]))
        recs = G.table[inst[ii][0]]["s"]
        pts = [med(r) for r in recs]
        length = [np.hypot(*np.diff(q, axis=0).T).sum() for q in pts]
        if ch == "i":
            pick = int(np.argmin(length))  # the dot
        elif ch == "H":
            pick = int(np.argmax([abs(q[-1, 0] - q[0, 0]) - abs(q[-1, 1] - q[0, 1]) for q in pts]))  # the bar
        elif ch == "y":
            pick = stand_in_stroke(pts, "j" if kind == "tail" else "v")
        else:
            pick = int(np.argmax(length))
        found.append((ii, order, kind, pick))
    # the rows of letters and the band of ink each spans, with each stroke's half width
    world = lambda ii, si: med(G.table[inst[ii][0]]["s"][si]) * inst[ii][3] + inst[ii][1:3] + (off[ii][si] if off and off[ii] else 0)
    rows = {}
    for ii, (gid, x, y, k) in enumerate(inst):
        for si in range(len(G.table[gid]["s"])):
            q = world(ii, si)
            lo, hi = rows.get(round(y), (np.inf, -np.inf))
            rows[round(y)] = (min(lo, q[:, 1].min() - 60 * k), max(hi, q[:, 1].max() + 60 * k))
    order = sorted(rows)
    ink_rows = [(lo + 60 * inst[0][3], hi - 60 * inst[0][3]) for lo, hi in rows.values()]
    fs = LABEL[lay]
    W = WIDE[0] if lay == "wide" else NARROW[0]
    gap = 0.5 * fs + 10  # from a row's band to a label's middle
    placed, leads = [], []  # the label boxes placed (x0, y0, x1, y1), and their leaders as points
    outlines = {(ii, si): np.array(r["o"]).reshape(-1, 3)[:, :2] * inst[ii][3] + inst[ii][1:3] + (off[ii][si] if off and off[ii] else 0)
                for ii, (gid, *_) in enumerate(inst) for si, r in enumerate(G.table[gid]["s"])}

    def near(pts, b, m):
        return bool(((pts[:, 0] > b[0] - m) & (pts[:, 0] < b[2] + m) & (pts[:, 1] > b[1] - m) & (pts[:, 1] < b[3] + m)).any())

    def taken(b):
        """Whether a box meets a label or a leader already placed."""
        return any(b[0] < c[2] + 14 and b[2] > c[0] - 14 and b[1] < c[3] + 6 and b[3] > c[1] - 6 for c in placed) or any(near(p, b, 6) for p in leads)

    def on_ink(b, own, m=10):
        """Whether a box comes within m of any stroke but its own, which it keeps its gap from."""
        mid = np.array([[(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]])
        return any(near(o, b, m) or inside(mid, o).any() for key, o in outlines.items() if key != own)

    def clean(pts, own):
        """Whether a leader keeps 5 units clear of every stroke but its own, and clear of
        every label and leader placed."""
        a, b = pts[0], pts[-1]
        n = np.array([a[1] - b[1], b[0] - a[0]]) / max(float(np.hypot(*(b - a))), 1e-9)
        wide = np.concatenate([pts, pts + 5 * n, pts - 5 * n])
        if any(inside(wide, o).any() for key, o in outlines.items() if key != own):
            return False
        if any(near(pts, c, 4) for c in placed):
            return False
        return not any(np.min(np.hypot(*(pts[:, None, :] - p[None, :, :]).transpose(2, 0, 1))) < 10 for p in leads)

    cell = 8.0  # units: the strokes near each cell of the stage, for crowd()
    grid = {}
    for key, o in outlines.items():
        for c in set(map(tuple, np.floor(o / cell).astype(int).tolist())):
            grid.setdefault(c, set()).add(key)

    def crowd(pts, own):
        """How much of a leader, in units, runs within about two cells of a stroke but its own:
        a leader that runs alongside a stroke reads as naming it. Its last 18 units, where it
        reaches its own stroke among its neighbours, are not counted."""
        near_other = lambda cx, cy: any(k != own for dx in (-1, 0, 1) for dy in (-1, 0, 1) for k in grid.get((cx + dx, cy + dy), ()))
        return 3.0 * sum(near_other(cx, cy) for cx, cy in np.floor(pts[:-6] / cell).astype(int).tolist())

    def threads(pts):
        """How much of a leader, in units, runs through a row of letters' ink."""
        y = pts[:, 1]
        return 3.0 * int(sum(((y > lo) & (y < hi)).sum() for lo, hi in ink_rows))

    def arrange(seq):
        """Places the labels in this order: [(score, label)], each score 1e4 or more where its leader crosses."""
        placed.clear()
        leads.clear()
        out = []
        for n, ii, kind, pick in seq:
            q = world(ii, pick)
            o = outlines[ii, pick]
            row = round(inst[ii][2])
            lo, hi = rows[row]
            w = 0.56 * fs * len(kind)
            if kind in ("dot", "tail"):  # the dot sits above its letter, the tail hangs below
                sides = ["top", "bottom"] if kind == "dot" else ["bottom", "top"]
            elif len(order) > 1:
                sides = ["top", "bottom"] if row != order[-1] else ["bottom", "top"]
            else:
                sides = ["top", "bottom"] if n % 2 == 0 else ["bottom", "top"]
            cx = float(np.clip(q[:, 0].mean(), w / 2 + 12, W - w / 2 - 12))
            # every spot: above or below the row, or in open space above or below its own stroke;
            # scored by its leader's slant and length, how much of it runs close to other
            # strokes or through a row of letters, its side, how far it moved along, and
            # whether it left the row's line
            best = None
            for own, ys, shifts in ((False, (lo - gap, hi + gap), range(-6, 7)), (True, (o[:, 1].min() - gap, o[:, 1].max() + gap), range(-2, 3))):
                for side, y in zip(("top", "bottom"), ys):
                    for shift in shifts:
                        x = float(np.clip(cx + shift * (w / 2 + 16), w / 2 + 12, W - w / 2 - 12))
                        box = (x - w / 2, y - fs / 2, x + w / 2, y + fs / 2)
                        if taken(box) or (on_ink(box, (ii, pick)) if own else any(box[1] < h and box[3] > l for l, h in rows.values())):
                            continue
                        seg = leader(o, x, y, w, 0.8 * fs)
                        pts, length, slant = None, 0.0, 0.0
                        if seg is not None:
                            a, e = seg
                            length = float(np.hypot(*(e - a)))
                            pts = a + (e - a) * np.linspace(0, 1, max(2, int(length / 3) + 1))[:, None]
                            slant = abs(e[0] - a[0]) / max(abs(e[1] - a[1]), 1.0)
                        score = length * (0.2 + 2 * max(0.0, slant - 0.4)) + 25 * (side != sides[0]) + 150 * own + 4 * abs(shift)
                        if pts is not None:
                            score += crowd(pts, (ii, pick)) + 0.5 * threads(pts)
                            if not clean(pts, (ii, pick)):
                                score += 1e4  # a leader that crosses: only where nothing else will do
                        if best is None or score < best[0]:
                            best = (score, x, y, box, pts)
            if best is None:  # nowhere clear: its first side, where it is
                y = lo - gap if sides[0] == "top" else hi + gap
                best = (0, cx, y, (cx - w / 2, y - fs / 2, cx + w / 2, y + fs / 2), None)
            _, x, y, box, pts = best
            placed.append(box)
            if pts is not None:
                leads.append(pts)
            out.append((best[0], [kind, round(x, 1), round(y, 1), int(ii), int(pick)]))
        return out

    # left to right; where a leader crosses, again with the crossing labels placed first
    seq = [(n, ii, kind, pick) for n, (ii, _, kind, pick) in enumerate(sorted(found))]
    best = arrange(seq)
    bad = [i for i, (score, _) in enumerate(best) if score >= 1e4]
    if bad:
        trial = arrange([seq[i] for i in bad] + [q for i, q in enumerate(seq) if i not in bad])
        if sum(score >= 1e4 for score, _ in trial) < len(bad):
            at = {kind: i for i, (_, _, kind, _) in enumerate(seq)}
            best = sorted(trial, key=lambda r: at[r[1][0]])
    return [label for _, label in best]


def main():
    M = Medians()
    src = Font(SOURCE, 400)
    src_m, cw = measure(src), cjk_widths(src)
    OUT.mkdir(parents=True, exist_ok=True)
    first = None
    for label, path, _ in INPUTS:
        G = Glyphs()
        holds = {}  # per script, whether its finale row passes the gate in this input
        data = build(label, path, G, M, src_m, cw, holds)
        data["glyphs"] = G.table
        data["holds"] = holds
        print(label, "holds", holds, "cloud left out", data["cloud"].pop("left"))
        (OUT / f"{data['input']}.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
        print(label, f"{(OUT / (data['input'] + '.json')).stat().st_size / 1024:.0f} KB")
        if first is None:  # the first paint: the Latin line of the default input, no strokes
            first = {lay: {"inst": data["stages"][lay][0]["inst"],
                           "glyphs": {gid: G.table[gid]["d"] for gid, *_ in data["stages"][lay][0]["inst"]}}
                     for lay in ("wide", "narrow")}
            first["n"] = len(data["stages"]["wide"])
            first["caption"] = data["captions"][0]
            first["guides"] = data["guides"]
    (ROOT / "site/data/story-first.json").write_text(json.dumps(first, ensure_ascii=False, separators=(",", ":")))
    subprocess.run(["node", str(ROOT / "port/check_morph.mjs")], check=True)
    subprocess.run(["node", str(ROOT / "port/check_waves.mjs")], check=True)


if __name__ == "__main__":
    main()
