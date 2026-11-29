"""Running-text proofs from the built test fonts: the Latin sentence, then a paragraph of
Chinese, Japanese and Korean at 16 px and 32 px, drawn at twice the pixel density.

    python port/running.py      # proofs/LABEL-running.png for each input
"""

from __future__ import annotations

import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import skia  # noqa: E402
import uharfbuzz as hb  # noqa: E402

from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from sheet import INK, MUTED, PAPER, RULE, label  # noqa: E402
from testset import ROOT  # noqa: E402
from texts import LATIN, TEXTS  # noqa: E402

DPR = 2  # device pixels per CSS pixel
NO_LINE_START = set("、。，．！？」』）〉》】〕・ー")


class Face:
    def __init__(self, path, wght=400):
        self.font = Font(path, wght)
        self.hb = hb.Font(hb.Face(hb.Blob.from_file_path(str(path))))
        if self.font.variable:
            self.hb.set_variations({"wght": wght})
        self.paths = {}

    def covers(self, ch):
        return self.font.glyph(ch) is not None

    def shape(self, text, lang=None):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        if lang:  # Japanese text takes the fonts' Japanese forms through locl
            buf.language = lang
        hb.shape(self.hb, buf, {})
        k = self.font.k
        return [(self.font.tt.getGlyphName(i.codepoint), p.x_advance * k) for i, p in zip(buf.glyph_infos, buf.glyph_positions)]

    def path(self, name):
        if name not in self.paths:
            self.paths[name] = self.font.skpath(name)
        return self.paths[name]


def items(text, latin: Face, cjk: Face, lang=None):
    """(face, glyph, advance, may break before) for each character, shaped in runs."""
    runs, cur, face = [], "", None
    for ch in text:
        f = cjk if cjk.covers(ch) else latin
        if f is not face and cur:
            runs.append((face, cur)); cur = ""
        face, cur = f, cur + ch
    if cur:
        runs.append((face, cur))
    out = []
    for face, run in runs:
        glyphs = face.shape(run, lang)
        for ch, (g, adv) in zip(run, glyphs) if len(glyphs) == len(run) else zip(run, glyphs):
            brk = (face is cjk and ch not in NO_LINE_START) or ch == " "
            out.append((face, g, adv, brk, ch))
    return out


def paragraph(c, text, latin, cjk, x, y, size, width, lead, lang=None) -> float:
    """Set a paragraph; returns the y below it. Korean breaks at spaces, CJK anywhere."""
    seq = items(text, latin, cjk, lang)
    lines, line, w, last_break = [], [], 0.0, 0
    for it in seq:
        adv = it[2] * size / 1000
        if line and w + adv > width:
            cut = last_break if last_break > 0 else len(line)
            lines.append(line[:cut]); line = line[cut:]
            while line and line[0][4] == " ":
                line = line[1:]
            w = sum(i[2] * size / 1000 for i in line); last_break = 0
        if it[3] and line:
            last_break = len(line)
        line.append(it); w += adv
    lines.append(line)
    paint = skia.Paint(Color=INK, AntiAlias=True)
    for ln in lines:
        y += size * lead
        xx = x
        for face, g, adv, _, ch in ln:
            c.save(); c.translate(xx, y); c.scale(size / 1000, -size / 1000)
            c.drawPath(face.path(g), paint); c.restore()
            xx += adv * size / 1000
    return y


def main():
    for label_, path, _ in INPUTS:
        latin = Face(path)
        cjk = Face(ROOT / f"build/fonts/ScriptPortTest-{label_}.ttf", None)
        W, H = 1500 * DPR, 2600 * DPR
        surf = skia.Surface(W, H)
        c = surf.getCanvas()
        c.clear(PAPER)
        c.scale(DPR, DPR)
        x, y = 40, 30
        label(c, f"{latin.font.family} to CJK: running text in the built test font (ScriptPort Test {label_})", x, y + 10, 15, MUTED)
        y = paragraph(c, LATIN, latin, cjk, x, y + 10, 32, 1400, 1.4)
        for size, width in ((16, 680), (32, 1400)):
            for key, name in (("zh", "Chinese"), ("ja", "Japanese"), ("ko", "Korean")):  # key is the language
                y += 34
                c.drawLine(x, y - 18, x + 1420, y - 18, skia.Paint(Color=RULE, StrokeWidth=1))
                label(c, f"{name}, {size} px", x, y, 12, MUTED)
                y = paragraph(c, TEXTS[key], latin, cjk, x, y, size, width, 1.75 if size == 16 else 1.55, key)
        img = surf.makeImageSnapshot().makeSubset(skia.IRect.MakeWH(W, int((y + 40) * DPR)))
        out = ROOT / "proofs" / f"{label_}-running.png"
        img.save(str(out), skia.kPNG)
        print(out)


if __name__ == "__main__":
    main()
