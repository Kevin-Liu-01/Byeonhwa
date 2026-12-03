// Gray matching: the CJK a style draws should sit as dark beside its Latin as a professional
// family's does. The ink of a calibration set of CJK glyphs, per advance times the em, against
// the ink of the input's a to z measures 1.34 in Noto Sans CJK, Hiragino Sans GB and Apple SD
// Gothic Neo (1.33 to 1.38) and 1.14 in Hiragino Mincho. A stem alone misjudges a Latin whose
// text is denser or lighter than its stem says (Oswald's condensed letters, Playfair Display's
// heavy bowls), so every stroke width is scaled until the ratio meets the target.

import type { Path } from "canvaskit-wasm";
import { CK } from "./ck";
import type { Font } from "./font";
import type { Medians } from "./data";
import { drawGlyph, faceAdvance, mingness, type Style, type Terminal } from "./render";

/** Typical glyphs of each script: two of the calibration glyphs type designers use (愛, 袋),
 * common hanzi of every density, kana and Hangul. */
export const CALIBRATION = "愛袋国的是我你学永字東書あの한글";
const SANS = 1.34, MING = 1.2;
const PX = 0.1; // raster pixels per em unit

/** The share of a run's box, its advances times the em, that its outlines cover. */
export function inkOf(paths: [Path, number][]): number {
  const ck = CK();
  const width = paths.reduce((a, [, adv]) => a + adv, 0);
  if (width <= 0) return 0;
  const W = Math.ceil(width * PX) + 4, H = Math.ceil(1000 * PX) + 4;
  const surface = ck.MakeSurface(W, H);
  if (!surface) return 0;
  const c = surface.getCanvas();
  c.clear(ck.WHITE);
  const paint = new ck.Paint();
  paint.setAntiAlias(true);
  paint.setColor(ck.BLACK);
  let x = 0;
  for (const [p, adv] of paths) {
    c.save();
    c.translate(2 + x * PX, 2 + 880 * PX);
    c.scale(PX, -PX);
    c.drawPath(p, paint);
    c.restore();
    x += adv;
  }
  const img = surface.makeImageSnapshot();
  const px = img.readPixels(0, 0, { width: W, height: H, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Unpremul, colorSpace: ck.ColorSpace.SRGB }) as Uint8Array | null;
  let dark = 0;
  if (px) for (let i = 0; i < px.length; i += 4) dark += 1 - px[i] / 255;
  paint.delete();
  img.delete();
  surface.delete();
  return dark / (width * PX * 1000 * PX);
}

/** The style with every stroke width scaled by f. Shares (hook tips, terminals) stay. */
function scaled(s: Style, f: number): Style {
  return {
    ...s,
    widths: s.widths.map(([a, w]): [number, number] => [a, w * f]),
    stem: s.stem * f,
    curve: [s.curve[0] * f, s.curve[1] * f, s.curve[2]],
    dot_width: s.dot_width * f,
    dot_width_punct: s.dot_width_punct * f,
    terminals: s.terminals.map(([o, c, sh, ball, key]): Terminal => [o, c, sh, ball * f, key]),
  };
}

/** The style whose CJK sits as dark beside the input's Latin as a professional family's,
 * scaled by no less than 0.92 and no more than 1.25. Draws the calibration glyphs once. */
export function matchGray(s: Style, font: Font, med: Medians): Style {
  const latinPaths: [Path, number][] = [];
  for (const ch of "abcdefghijklmnopqrstuvwxyz") if (font.glyph(ch) !== null) latinPaths.push([font.skpath(ch), font.advance(ch)]);
  const cjkPaths: [Path, number][] = [];
  for (const ch of CALIBRATION) {
    const strokes = med.get(ch);
    if (!strokes || !strokes.length) continue;
    cjkPaths.push([drawGlyph(strokes, s, ch, med.adv(ch)), faceAdvance(med.adv(ch), s)]);
  }
  const latin = inkOf(latinPaths), cjk = inkOf(cjkPaths);
  for (const [p] of [...latinPaths, ...cjkPaths]) p.delete();
  if (!(latin > 0 && cjk > 0)) return s;
  const m = mingness(s);
  const target = SANS + (MING - SANS) * m;
  const f = Math.min(1.25, Math.max(0.92, target / (cjk / latin)));
  return Math.abs(f - 1) < 0.01 ? s : scaled(s, f);
}
