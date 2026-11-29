"""Write the test page: running Chinese, Japanese and Korean under each input's Latin, at
16 px and 32 px, set in the built test fonts.

    python port/page.py     # build/fonts/index.html, with the Latin fonts copied beside it
"""

from __future__ import annotations

import html
import shutil
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

from glyphs import Font  # noqa: E402
from inputs import INPUTS  # noqa: E402
from texts import LATIN, TEXTS  # noqa: E402
from testset import ROOT  # noqa: E402

OUT = ROOT / "build/fonts"
LANGS = (("zh", "zh-Hans", "Chinese"), ("ja", "ja", "Japanese"), ("ko", "ko", "Korean"))


def main() -> None:
    (OUT / "latin").mkdir(parents=True, exist_ok=True)
    faces, sections = [], []
    for label, path, _ in INPUTS:
        latin = Font(path, 400)
        local = f"latin/{label}.ttf"
        shutil.copy(path, OUT / local)
        weight = "font-weight: 100 900;" if latin.variable else ""
        faces.append(f'@font-face {{ font-family: "Latin {label}"; src: url("{local}"); {weight} }}')
        faces.append(f'@font-face {{ font-family: "Port {label}"; src: url("ScriptPortTest-{label}.ttf"); }}')
        rows = [f'<p class="latin">{html.escape(LATIN)}</p>']
        for size in (16, 32):
            for key, lang, name in LANGS:
                rows.append(f'<p class="s{size}" lang="{lang}"><span class="tag">{name}, {size} px</span>'
                            f'{html.escape(TEXTS[key])}</p>')
        sections.append(f'<section style="font-family: \'Latin {label}\', \'Port {label}\';">'
                        f'<h2>{html.escape(latin.family)} <span>to CJK</span></h2>' + "".join(rows) + "</section>")
    page = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Script-Port test page</title>
<style>
{chr(10).join(faces)}
:root {{ --paper: #f7f6f2; --ink: #121214; --muted: #8c8c8c; --rule: #dcdad3; }}
@media (prefers-color-scheme: dark) {{ :root {{ --paper: #121214; --ink: #ecebe6; --muted: #8c8c8c; --rule: #2c2c2f; }} }}
* {{ box-sizing: border-box; }}
body {{ margin: 0; background: var(--paper); color: var(--ink); }}
header {{ padding: 40px 16px 8px; max-width: 72rem; margin: 0 auto; font: 14px/1.5 system-ui, sans-serif; color: var(--muted); }}
section {{ max-width: 72rem; margin: 0 auto; padding: 40px 16px; border-top: 1px solid var(--rule); }}
h2 {{ font-size: 28px; font-weight: 400; margin: 0 0 24px; }}
h2 span {{ color: var(--muted); }}
.latin {{ font-size: 32px; line-height: 1.3; margin: 0 0 28px; }}
.s16 {{ font-size: 16px; line-height: 1.8; max-width: 40em; }}
.s32 {{ font-size: 32px; line-height: 1.6; }}
.tag {{ display: block; font: 12px/1.4 system-ui, sans-serif; color: var(--muted); margin-bottom: 4px; }}
</style>
</head>
<body>
<header>Script-Port test fonts (working name, not a release). Each section sets the Latin input first and its ported CJK after it in the font stack.</header>
{chr(10).join(sections)}
</body>
</html>
"""
    (OUT / "index.html").write_text(page)
    print(OUT / "index.html")


if __name__ == "__main__":
    main()
