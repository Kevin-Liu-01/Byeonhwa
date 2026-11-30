"""Write the data the in-browser porter needs, and the Python references its port is checked
against.

    python port/web_data.py      # site/public/port/*, build/web/*

site/public/port/ (served):
  medians.json   the keys (characters, and "ja:" for Japanese forms), each key's source
                 advance, and each stroke's closed flag, end kinds, heavy width and points
  medians.bin    every stroke's points as little-endian int16 in sixteenths of a unit
  source.json    the measures of Noto Sans CJK's own Latin, its CJK widths, and the
                 license text and copyright line every output font carries

build/web/ (for parity, not served):
  measure-<label>.json   measure() of each input, as Python returns it
  style-<label>.json     style_from() of each input
  ref-<label>.json       draw_glyph() of the test set for each input, from the medians as
                         medians.bin stores them, as contours, and of
                         the finale's CJK (PARITY); one the porter has no medians for (囉)
                         carries its strokes
"""

from __future__ import annotations

import json
import pickle
import sys
from dataclasses import asdict, replace

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

import numpy as np  # noqa: E402

from build_font import MEDIANS, contours, keys  # noqa: E402
from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from measure import cjk_widths, measure  # noqa: E402
from render import draw_glyph, style_from  # noqa: E402
from testset import ROOT, SOURCE, SOURCE_JP, TEXT  # noqa: E402

OUT = ROOT / "site/public/port"
BUILD = ROOT / "build/web"
ENDS = {"free": 0, "joined": 1, "junction": 2, "closed": 3}
Q = 16  # points are stored in sixteenths of a unit: quarters moved rules that test a threshold
PARITY = "你好哈囉こんにちは안녕하세요"  # the finale's CJK, where the legibility rules act (port/legible.py)


def plain(v):
    """JSON for numpy values and nested containers."""
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [plain(x) for x in v]
    if isinstance(v, np.ndarray):
        return v.tolist()
    if isinstance(v, (np.floating, np.integer)):
        return v.item()
    return v


def tc_medians(tc: Font, ch: str):
    """Medians traced from Noto Sans CJK TC, as port/story.py traces them."""
    from skeleton import HEAVY_WGHT, heavy_widths, strokes  # noqa: PLC0415

    stem = cjk_widths(Font(SOURCE, HEAVY_WGHT))["v"]
    light, heavy = Font(tc.path, 250), Font(tc.path, HEAVY_WGHT)
    return heavy_widths(heavy, ch, strokes(light, ch, 60), stem)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    BUILD.mkdir(parents=True, exist_ok=True)
    med = pickle.loads(MEDIANS.read_bytes())
    sc, jp = Font(SOURCE, 400), Font(SOURCE_JP, 400)
    tc = Font(ROOT / "vendor/noto-cjk-tc-vf/NotoSansCJKtc-VF.otf", 400)
    order = [k for k in keys() if med.get(k)]
    index = {"q": Q, "keys": [], "adv": [], "first": [], "count": [], "closed": [], "ends": [], "heavy": [], "npts": []}
    pts = []
    for k in order:
        lang, ch = ("ja", k[3:]) if k.startswith("ja:") else ("", k)
        src = jp if lang else sc
        index["keys"].append(k)
        index["adv"].append(round(src.advance(src.glyph(ch)), 2))
        index["first"].append(len(index["closed"]))
        index["count"].append(len(med[k]))
        for st in med[k]:
            index["closed"].append(int(st.closed))
            index["ends"].append([ENDS[e] for e in st.ends])
            index["heavy"].append(round(float(st.heavy), 4))
            index["npts"].append(len(st.pts))
            pts.append(np.round(np.asarray(st.pts) * Q).astype("<i2"))
    flat = np.concatenate(pts).ravel()
    (OUT / "medians.bin").write_bytes(flat.tobytes())
    (OUT / "medians.json").write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))
    noto = Font(SOURCE, 400)
    src_m, cw = measure(noto), cjk_widths(noto)
    license_text = (ROOT / "vendor/noto-cjk-sc-vf/LICENSE").read_text()
    (OUT / "source.json").write_text(json.dumps({
        "measure": plain(src_m), "cjk": plain(cw),
        "copyright": "Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.",
        "license": license_text}, ensure_ascii=False))
    print(f"{len(order)} glyphs, {len(index['closed'])} strokes, medians.bin {flat.nbytes / 1024:.0f} KB, "
          f"medians.json {(OUT / 'medians.json').stat().st_size / 1024:.0f} KB")
    for label, path, _ in INPUTS:
        m = measure(Font(path, 400))
        s = style_from(m, src_m, cw)
        (BUILD / f"measure-{label}.json").write_text(json.dumps(plain(m), ensure_ascii=False, indent=1))
        (BUILD / f"style-{label}.json").write_text(json.dumps(plain(asdict(s)), ensure_ascii=False, indent=1))
        ref = {}
        for ch in dict.fromkeys(TEXT + PARITY):
            font = sc if sc.glyph(ch) else tc
            strokes = [replace(st, pts=np.round(np.asarray(st.pts) * Q) / Q) for st in med.get(ch) or tc_medians(tc, ch)]
            adv = font.advance(font.glyph(ch))
            # drawn from the medians as medians.bin stores them, so parity reads the port alone
            polys, eo = contours(draw_glyph(strokes, s, ch, adv))
            ref[ch] = {"eo": eo, "polys": [np.round(p, 2).tolist() for p in polys]}
            if ch not in med:  # the porter has no medians for it: they come with the reference
                ref[ch]["adv"] = adv
                ref[ch]["strokes"] = [{"pts": np.asarray(st.pts).tolist(), "closed": bool(st.closed),
                                       "ends": list(st.ends), "heavy": round(float(st.heavy), 4)} for st in strokes]
        (BUILD / f"ref-{label}.json").write_text(json.dumps(ref, ensure_ascii=False))
        print(label, "references written")


if __name__ == "__main__":
    main()
