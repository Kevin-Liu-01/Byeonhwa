"""Write the site's plain text for language models and answer engines.

    python port/llms.py      # site/public/llms.txt, site/public/llms-full.txt

llms.txt is the short summary with links. llms-full.txt is every word the site shows, with the
converter's steps, limits and messages. Both answer "How do I make a CJK version of my font?".
Run port/site_data.py first.
"""

from __future__ import annotations

import json
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

from site_data import COPY, NAME, REPO, URL  # noqa: E402
from testset import ROOT  # noqa: E402

SITE = ROOT / "site"
CONVERT = URL
SAMPLES = json.loads((SITE / "data/samples.json").read_text())
SORTS = len(json.loads((SITE / "public/port/medians.json").read_text())["keys"])

HOWTO = {
    "question": "How do I make a CJK version of my font?",
    "steps": [
        "Open byeonhwa.kevinliu.studio and pick a sample font, or drop a .ttf, .otf, .woff or .woff2 file of up to "
        "30 MB anywhere on the page.",
        "Byeonhwa measures the stems, serifs, terminals and curves of the font's H, E, the letters a to z and the period.",
        "Web Workers on your device draw about 8,900 glyphs in that style. They cover the kana, the 2,350 common "
        "Hangul syllables, the 3,500 most frequent hanzi and the 2,136 jōyō kanji, with Japanese forms for "
        "Japanese text.",
        "You download a TTF. Your font never leaves your device.",
    ],
    "limits": [
        "The font must be an upright Latin font with those letters. Byeonhwa refuses italic fonts, symbol fonts "
        "and files over 30 MB. It measures a variable .ttf, .otf or .woff2 font at weight 400 and a variable .woff "
        "font at its default weight.",
        "The strokes come from Noto Sans CJK, so every font Byeonhwa writes is licensed under the SIL Open Font "
        "License 1.1. You need the right to make fonts from the font you drop, which many commercial licenses forbid.",
    ],
}

# The converter's failure messages, as site/lib/byeonhwa/PORTING.md lists them.
FAILURES = [
    ("a file over 30 MB", "This file is 31 MB. Byeonhwa reads Latin fonts up to 30 MB, and a font this large is usually a CJK font already."),
    ("a file it cannot read", "not-a-font.ttf is not a font Byeonhwa can read. It reads .ttf, .otf, .woff and .woff2 files."),
    ("an italic", "Katagami Sans is italic. Byeonhwa measures upright letters, so drop the upright style of this family."),
    ("a symbol font", "Webdings is a symbol font: it draws pictures where the letters would be, so it has no Latin to measure."),
    ("fewer than 20 of A to Z and a to z", "The font has no Latin letters to measure, so it may be a symbol font. Byeonhwa measures H, E, the letters a to z and the period."),
    ("a font missing a letter it measures", "Arvo has no j and x, which Byeonhwa measures."),
    ("a font it cannot measure", "The font cannot be measured: its v does not show two strokes at 40% and 62% of the x-height."),
]

LICENSE = ("The code is licensed under the MIT License. Every font Byeonhwa writes, on the site or in the "
           "browser, is licensed under the SIL Open Font License 1.1, because its strokes come from Noto Sans CJK.")
FONTS = COPY["fonts"]


def howto_text() -> str:
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(HOWTO["steps"], 1))
    return f"{steps}\n\n" + "\n\n".join(HOWTO["limits"])


def live_text() -> str:
    names = ", ".join(s["name"] for s in SAMPLES[:-1]) + " and " + SAMPLES[-1]["name"]
    return (f"The page is a case of metal type drawn with WebGL2. It holds one sort for each of the {SORTS:,} glyphs "
            "Byeonhwa draws, in three trays: hanzi with the Japanese forms, kana with punctuation, and Hangul. The case "
            f"opens cast in Byeonhwa's port of {SAMPLES[0]['name']}. The sample fonts are {names}, all licensed under "
            "the SIL Open Font License 1.1. A run casts each sort again the moment a worker draws its glyph, and 永 is "
            "taken apart beside the case into its medians, with the Latin letter each stroke end borrows. A sort "
            "pressed is held up beside the case with its code point.")


def short() -> str:
    return "\n".join([
        f"# {NAME}",
        "",
        f"> {COPY['description']}",
        "",
        "## Why Byeonhwa exists",
        "",
        *[line for p in COPY["why"] for line in (p, "")],
        "## How Byeonhwa draws",
        "",
        *[f"- {s}" for s in COPY["stages"]],
        "",
        FONTS,
        "",
        "## Port a font",
        "",
        f"{CONVERT} draws a CJK version of a Latin font in the browser. Nothing is uploaded.",
        "",
        live_text(),
        "",
        howto_text(),
        "",
        "It stops with one message for a file over 30 MB, a file it cannot read, an italic, a symbol font, "
        "a font with fewer than 20 Latin letters, a font missing a letter it measures, and a font it cannot measure.",
        "",
        "## Links",
        "",
        f"- [Byeonhwa]({URL}): the type case and the converter, with sample fonts",
        f"- [Full text]({URL}/llms-full.txt): every word on the site, with the converter's messages",
        f"- [Source and README]({REPO})",
        "",
        "## License",
        "",
        LICENSE,
        "",
    ])


def full() -> str:
    data = json.loads((SITE / "data/port.json").read_text())
    return "\n".join([
        f"# {NAME}",
        "",
        f"> {COPY['description']}",
        "",
        f"Site: {URL}",
        f"Source and README: {REPO}",
        "",
        "## Why Byeonhwa exists",
        "",
        *[line for p in COPY["why"] for line in (p, "")],
        "## How Byeonhwa draws",
        "",
        *[f"- {s}" for s in COPY["stages"]],
        "",
        "## Test fonts",
        "",
        FONTS,
        "",
        "## Port a font",
        "",
        f"{CONVERT} runs Byeonhwa in the browser. A measuring worker reads the font, drawing workers redraw "
        "the strokes, and the page writes the font file. Nothing is uploaded.",
        "",
        live_text(),
        "",
        f"### {HOWTO['question']}",
        "",
        howto_text(),
        "",
        "### Messages",
        "",
        "Every failure ends the run with one message. These are the messages, for the example fonts named in them:",
        "",
        *[f"- For {what}: \"{msg}\"" for what, msg in FAILURES],
        "",
        "## License",
        "",
        LICENSE,
        "",
        data["footer"],
        "",
    ])


def main():
    (SITE / "public/llms.txt").write_text(short())
    (SITE / "public/llms-full.txt").write_text(full())
    for name in ("public/llms.txt", "public/llms-full.txt"):
        print(SITE / name, (SITE / name).stat().st_size)


if __name__ == "__main__":
    main()
