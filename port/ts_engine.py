"""Byeonhwa's engine as the converter runs it (site/lib/byeonhwa), for the site's data.

Chinese, Japanese and Korean glyphs and each input's style come from site/scripts/engine.ts,
one Node process this module starts and talks to a line at a time. Other scripts (Greek,
Cyrillic, Hebrew, Devanagari, Arabic) keep render.py, which draws them against their source
outlines. The style keeps render.Style's fields, so story.py and legible.py read it as before.
"""

from __future__ import annotations

import atexit
import json
import subprocess
from dataclasses import asdict

import numpy as np
import skia

import render
from render import Style, script_of
from skeleton import Stroke
from testset import ROOT

SITE = ROOT / "site"
CJK = ("han", "kana", "hangul")
_proc: subprocess.Popen | None = None


def _call(req: dict) -> dict:
    global _proc
    if _proc is None:
        _proc = subprocess.Popen([str(SITE / "node_modules/.bin/tsx"), "scripts/engine.ts"], cwd=SITE,
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        atexit.register(_proc.terminate)
    _proc.stdin.write(json.dumps(req, default=float) + "\n")
    _proc.stdin.flush()
    out = json.loads(_proc.stdout.readline())
    if "error" in out:
        raise RuntimeError(out["error"])
    return out


def _style_json(s: Style) -> dict:
    return asdict(s)


def _stroke_json(st: Stroke) -> dict:
    return {"pts": np.asarray(st.pts, dtype=float).tolist(), "closed": bool(st.closed), "ends": list(st.ends),
            "heavy": float(st.heavy), "kind": st.kind, "hook": list(st.hook) if st.hook is not None else None}


def _path(contours: list[list[list[float]]]) -> skia.Path:
    """TrueType contours (polygons, nonzero fill) as a skia path."""
    p = skia.Path()
    p.setFillType(skia.PathFillType.kWinding)
    for c in contours:
        p.moveTo(*c[0])
        for x, y in c[1:]:
            p.lineTo(x, y)
        p.close()
    return p


def input_style(path, wght: float = 400) -> Style:
    """The style the converter draws an input with: measured, styled and matched to gray."""
    d = _call({"op": "style", "font": str(path), "wght": wght})["style"]
    d["widths"] = [tuple(w) for w in d["widths"]]
    d["curve"] = tuple(d["curve"])
    d["terminals"] = tuple(tuple(t) for t in d["terminals"])
    d["script_square"] = tuple(tuple(x) for x in d["script_square"])
    return Style(**{k: d[k] for k in Style.__dataclass_fields__ if k in d})


def draw_glyph(strokes: list[Stroke], s: Style, ch: str = "永", advance: float = 1000.0,
               source: skia.Path | None = None, light: skia.Path | None = None) -> skia.Path:
    """render.draw_glyph, with Chinese, Japanese and Korean drawn by the converter's engine."""
    if script_of(ch) not in CJK:
        return render.draw_glyph(strokes, s, ch, advance, source, light)
    out = _call({"op": "draw", "strokes": [_stroke_json(st) for st in strokes], "style": _style_json(s), "ch": ch, "adv": advance})
    return _path(out["contours"])


def glyph_parts(strokes: list[Stroke], s: Style, ch: str = "永", source: skia.Path | None = None,
                advance: float | None = None) -> list[tuple[skia.Path, list[tuple], Stroke]]:
    """render.glyph_parts, with Chinese, Japanese and Korean drawn by the converter's engine."""
    if script_of(ch) not in CJK:
        return render.glyph_parts(strokes, s, ch, source, advance)
    out = _call({"op": "parts", "strokes": [_stroke_json(st) for st in strokes], "style": _style_json(s), "ch": ch})
    return [(_path(p["contours"]), [tuple(k) for k in p["kinds"]],
             Stroke(np.array(p["stroke"]["pts"], dtype=float), p["stroke"]["closed"], list(p["stroke"]["ends"]),
                    p["stroke"]["heavy"], p["stroke"]["kind"], tuple(p["stroke"]["hook"]) if p["stroke"]["hook"] else None))
            for p in out["parts"]]
