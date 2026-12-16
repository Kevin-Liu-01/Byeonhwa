"""The characters a test font covers.

All kana, common CJK punctuation, the 2,350 Hangul syllables of KS X 1001 (exactly the
syllables EUC-KR encodes), the 3,500 most frequent hanzi in Jun Da's Modern Chinese
character frequency list (99.5% of running Chinese text), the 2,136 jōyō kanji of Japan's 2010
list with the common forms of four of them, and every character of the test set and the test page.
"""

from __future__ import annotations

import re
import sys
import zipfile

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

from testset import ROOT, TEXT  # noqa: E402
from texts import TEXTS  # noqa: E402

FREQ = ROOT / "vendor/hanzi-freq/junda-modern.html"  # lingua.mtsu.edu, only its ranking is used
UNIHAN = ROOT / "vendor/unihan/Unihan.zip"  # unicode.org, only its kJoyoKanji field is used
PUNCT = "、。〈〉《》「」『』【】〔〕〜・！（），．：；？"


def kana() -> list[str]:
    spans = [(0x3041, 0x3096), (0x309B, 0x309E), (0x30A1, 0x30FA), (0x30FC, 0x30FE)]
    return [chr(c) for a, b in spans for c in range(a, b + 1)]


def hangul() -> list[str]:
    out = []
    for c in range(0xAC00, 0xD7A4):
        try:  # a KS X 1001 syllable is one two-byte code; the rest encode as 8-byte jamo runs
            if len(chr(c).encode("euc-kr")) == 2:
                out.append(chr(c))
        except UnicodeEncodeError:
            pass
    return out


def hanzi(n: int = 3500) -> list[str]:
    text = FREQ.read_bytes().decode("gb18030", errors="replace")
    return [ch for _, ch in re.findall(r"(?:<pre>|<br>)(\d+)\t(\S)\t", text)][:n]


def joyo() -> list[str]:
    """The jōyō kanji in code point order. Unihan marks each of the 2,136 with the list's year,
    2010, and four common forms (剥, 叱, 填, 頬) with the list's own form, which they stand for.
    The list's 𠮟 lies outside the planes is_cjk keeps, so 叱 stands for it."""
    rows = zipfile.ZipFile(UNIHAN).read("Unihan_OtherMappings.txt").decode("utf-8").splitlines()
    return [chr(int(r.split("\t")[0][2:], 16)) for r in rows if "\tkJoyoKanji\t" in r]


def is_cjk(ch: str) -> bool:
    cp = ord(ch)
    return (0x3000 <= cp <= 0x30FF or 0x3400 <= cp <= 0x9FFF or 0xAC00 <= cp <= 0xD7A3
            or 0xFF00 <= cp <= 0xFF65)


def charset() -> list[str]:
    seen, out = set(), []
    pools = [TEXT, "".join(TEXTS.values()), kana(), PUNCT, hangul(), hanzi(), joyo()]
    for pool in pools:
        for ch in pool:
            if is_cjk(ch) and ch not in seen and ch != "　":
                seen.add(ch)
                out.append(ch)
    return out


def jp_forms(chars: list[str]) -> list[str]:
    """The characters Noto draws differently in its Japanese font (画, 海, 直, the centred
    ！ and ？): the test fonts carry these as a second glyph that Japanese text selects."""
    from glyphs import Font
    from testset import SOURCE, SOURCE_JP

    sc, jp = Font(SOURCE, 400), Font(SOURCE_JP, 400)

    def shape(f, ch):
        return sorted((len(q), round(float(q[:, 0].sum())), round(float(q[:, 1].sum()))) for q in f.polys(ch, 8))

    return [ch for ch in chars if 0xAC00 > ord(ch) or ord(ch) > 0xD7A3
            if sc.glyph(ch) and jp.glyph(ch) and shape(sc, ch) != shape(jp, ch)]


if __name__ == "__main__":
    cs = charset()
    print(len(cs), "characters:", len(kana()), "kana,", len(hangul()), "Hangul,", len(hanzi()), "hanzi")
