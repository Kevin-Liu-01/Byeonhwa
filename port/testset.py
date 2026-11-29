"""The fixed test set and the stroke source."""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HANZI = "永一人大天中国日月山水火木心文字学书道我和"
KANA = "あいのするかアカナン"
HANGUL = "한글가나다랑서울의를"
TEXT = HANZI + KANA + HANGUL
SOURCE = ROOT / "vendor/noto-cjk-sc-vf/NotoSansCJKsc-VF.otf"  # SIL OFL 1.1, Adobe and Google
SOURCE_JP = ROOT / "vendor/noto-cjk-jp-vf/NotoSansCJKjp-VF.otf"  # its Japanese forms, same license
SOURCE_WGHT = 250  # light: thin strokes give clean skeletons; the medians barely move with weight
