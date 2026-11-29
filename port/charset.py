"""The characters a test font covers.

All kana, common CJK punctuation, the 2,350 Hangul syllables of KS X 1001 (exactly the
syllables EUC-KR encodes), the 1,000 most frequent hanzi in Jun Da's Modern Chinese
character frequency list, and every character of the test set and the test page.
"""

from __future__ import annotations

import re
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])  # -I drops the script folder; it holds only our code

from testset import ROOT, TEXT  # noqa: E402
from texts import TEXTS  # noqa: E402

FREQ = ROOT / "vendor/hanzi-freq/junda-modern.html"  # lingua.mtsu.edu, only its ranking is used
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


def hanzi(n: int = 1000) -> list[str]:
    text = FREQ.read_bytes().decode("gb18030", errors="replace")
    return [ch for _, ch in re.findall(r"(?:<pre>|<br>)(\d+)\t(\S)\t", text)][:n]


def is_cjk(ch: str) -> bool:
    cp = ord(ch)
    return (0x3000 <= cp <= 0x30FF or 0x3400 <= cp <= 0x9FFF or 0xAC00 <= cp <= 0xD7A3
            or 0xFF00 <= cp <= 0xFF65)


def charset() -> list[str]:
    seen, out = set(), []
    pools = [TEXT, "".join(TEXTS.values()), kana(), PUNCT, hangul(), hanzi()]
    for pool in pools:
        for ch in pool:
            if is_cjk(ch) and ch not in seen and ch != "　":
                seen.add(ch)
                out.append(ch)
    return out


if __name__ == "__main__":
    cs = charset()
    print(len(cs), "characters:", len(kana()), "kana,", len(hangul()), "Hangul,", len(hanzi()), "hanzi")
