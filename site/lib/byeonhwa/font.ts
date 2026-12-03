// Glyph outlines from a font at wght 400 when it is variable, as Python's Font(path, 400) reads
// it, and at its only instance otherwise: flattened polygons for measuring,
// CanvasKit paths for drawing. Every coordinate is scaled to a 1000-unit em, y up. A port of
// port/glyphs.py's Font on fontkit, which reads TrueType, OpenType (CFF), WOFF and WOFF2.
//
// fontTools draws a TrueType contour from its first on-curve point; fontkit's own path starts
// elsewhere and mishandles a contour that starts and ends off the curve. So TrueType glyphs are
// read from fontkit's decoded points and drawn here the way fontTools' glyf draw() and BasePen
// draw them, which keeps every polygon point for point the same as Python's. CFF glyphs come
// from fontkit's path, which follows the charstring as fontTools does.

import { create, type Font as FKFont, type Glyph as FKGlyph } from "fontkit";
import type { Path } from "canvaskit-wasm";
import { CK } from "./ck";
import type { Poly, Pt } from "./geom";

export const EM = 1000;
/** The weight Python's Font reads a variable font at. */
const READ_AT = 400;

export type Line = [Pt, Pt];

/** The calls fontTools' BasePen makes on its subclasses, in font units. */
interface SegmentPen {
  moveTo(p: Pt): void;
  lineTo(p: Pt): void;
  qCurveToOne(p1: Pt, p2: Pt): void;
  curveToOne(p1: Pt, p2: Pt, p3: Pt): void;
  closePath(): void;
}

/** Polygons, plus the straight segments as drawn (for terminal faces). */
export class Flatten implements SegmentPen {
  polys: Poly[] = [];
  lines: Line[] = [];
  private cur: Pt[] = [];
  private readonly ts: number[];

  constructor(
    private readonly k: number,
    steps = 24,
  ) {
    // np.linspace(0, 1, steps + 1)[1:]: i * (1 / steps), and exactly 1 at the end
    const step = 1 / steps;
    this.ts = [];
    for (let i = 1; i <= steps; i++) this.ts.push(i === steps ? 1 : i * step);
  }

  private p(pt: Pt): Pt {
    return [pt[0] * this.k, pt[1] * this.k];
  }

  moveTo(pt: Pt) {
    this.cur = [this.p(pt)];
  }

  lineTo(pt: Pt) {
    const a = this.cur[this.cur.length - 1];
    const b = this.p(pt);
    this.lines.push([a, b]);
    this.cur.push(b);
  }

  curveToOne(p1: Pt, p2: Pt, p3: Pt) {
    const p0 = this.cur[this.cur.length - 1];
    const q1 = this.p(p1);
    const q2 = this.p(p2);
    const q3 = this.p(p3);
    for (const t of this.ts) {
      const u = 1 - t;
      const c0 = u ** 3;
      const c1 = 3 * u * u * t;
      const c2 = 3 * u * t * t;
      const c3 = t ** 3;
      this.cur.push([
        c0 * p0[0] + c1 * q1[0] + c2 * q2[0] + c3 * q3[0],
        c0 * p0[1] + c1 * q1[1] + c2 * q2[1] + c3 * q3[1],
      ]);
    }
  }

  qCurveToOne(p1: Pt, p2: Pt) {
    const p0 = this.cur[this.cur.length - 1];
    const q1 = this.p(p1);
    const q2 = this.p(p2);
    for (const t of this.ts) {
      const u = 1 - t;
      const c0 = u * u;
      const c1 = 2 * u * t;
      const c2 = t * t;
      this.cur.push([c0 * p0[0] + c1 * q1[0] + c2 * q2[0], c0 * p0[1] + c1 * q1[1] + c2 * q2[1]]);
    }
  }

  closePath() {
    const cur = this.cur;
    if (cur.length > 2) {
      const a = cur[0];
      const b = cur[cur.length - 1];
      if (a[0] !== b[0] || a[1] !== b[1]) this.lines.push([b, a]);
      this.polys.push(cur);
    }
    this.cur = [];
  }
}

/** A CanvasKit path, as port/glyphs.py's _Skia pen draws one. */
class SkiaPen implements SegmentPen {
  readonly path: Path;

  constructor(private readonly k: number) {
    this.path = new (CK().Path)();
  }

  moveTo(p: Pt) {
    this.path.moveTo(p[0] * this.k, p[1] * this.k);
  }

  lineTo(p: Pt) {
    this.path.lineTo(p[0] * this.k, p[1] * this.k);
  }

  curveToOne(a: Pt, b: Pt, c: Pt) {
    const k = this.k;
    this.path.cubicTo(a[0] * k, a[1] * k, b[0] * k, b[1] * k, c[0] * k, c[1] * k);
  }

  qCurveToOne(a: Pt, b: Pt) {
    const k = this.k;
    this.path.quadTo(a[0] * k, a[1] * k, b[0] * k, b[1] * k);
  }

  closePath() {
    this.path.close();
  }
}

// fontkit's decoded TrueType glyph (TTFGlyph._decode, WOFF2Glyph._decode): internal to fontkit 2.0.4
interface TTPoint {
  x: number;
  y: number;
  onCurve: boolean;
  endContour: boolean;
}
interface TTComponent {
  glyphID: number;
  dx: number;
  dy: number;
  scaleX: number;
  scaleY: number;
  scale01: number;
  scale10: number;
}
interface TTDecoded {
  numberOfContours: number;
  xMin: number;
  points?: TTPoint[];
  components?: TTComponent[];
}
interface TTGlyph extends FKGlyph {
  type?: string;
  _decode?: () => TTDecoded | null;
  _getMetrics?: () => { leftBearing: number };
}

// fontTools' Transform: x' = xx x + yx y + dx, y' = xy x + yy y + dy
type Xf = [number, number, number, number, number, number];

/** A point as fontkit's gvar processor moves it: x and y, and a copy() for its untouched
 * originals. */
function gvPoint(x: number, y: number, onCurve = true, endContour = false) {
  const p = { x, y, onCurve, endContour, copy: () => gvPoint(p.x, p.y, p.onCurve, p.endContour) };
  return p;
}

/** A WOFF2 glyph moved to the font's variation coordinates, as fontkit's TrueType decoder
 * moves the glyphs it reads: the points, or a composite's component offsets, with four
 * phantom points after them. The phantoms only carry the advance, which hmtx and HVAR give. */
function varied(fk: FKFont, gid: number, d: TTDecoded): TTDecoded {
  const vp = (fk as unknown as { _variationProcessor?: { transformPoints(gid: number, pts: ReturnType<typeof gvPoint>[]): void } })._variationProcessor;
  if (!vp) return d;
  const phantoms = () => [0, 1, 2, 3].map(() => gvPoint(0, 0, false, true)); // each its own contour, as fontkit makes them
  if (d.numberOfContours < 0) {
    const comps = d.components ?? [];
    const pts = [...comps.map((c) => gvPoint(c.dx, c.dy)), ...phantoms()];
    vp.transformPoints(gid, pts);
    return { ...d, components: comps.map((c, i) => ({ ...c, dx: pts[i].x, dy: pts[i].y })) };
  }
  const own = d.points ?? [];
  const pts = [...own.map((p) => gvPoint(p.x, p.y, p.onCurve, p.endContour)), ...phantoms()];
  vp.transformPoints(gid, pts);
  return { ...d, points: pts.slice(0, own.length) };
}

/** outer.transform(inner), as TransformPen.addComponent combines nested components. */
function compose(outer: Xf, inner: Xf): Xf {
  const [xx1, xy1, yx1, yy1, dx1, dy1] = inner;
  const [xx2, xy2, yx2, yy2, dx2, dy2] = outer;
  return [
    xx1 * xx2 + xy1 * yx2,
    xx1 * xy2 + xy1 * yy2,
    yx1 * xx2 + yy1 * yx2,
    yx1 * xy2 + yy1 * yy2,
    xx2 * dx1 + yx2 * dy1 + dx2,
    xy2 * dx1 + yy2 * dy1 + dy2,
  ];
}

/** BasePen.qCurveTo for a string of off-curve points that ends on the curve. */
function qCurveTo(pen: SegmentPen, points: Pt[]) {
  const n = points.length - 1;
  if (n === 0) {
    pen.lineTo(points[0]);
    return;
  }
  // between two off-curve points there is an implied on-curve point exactly in the middle
  for (let i = 0; i < n - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    pen.qCurveToOne(points[i], [0.5 * (x + nx), 0.5 * (y + ny)]);
  }
  pen.qCurveToOne(points[n - 1], points[n]);
}

/** One TrueType contour, as fontTools' Glyph.draw hands it to a pen. */
function drawContour(pen: SegmentPen, pts: Pt[], on: boolean[]) {
  if (!on.includes(true)) {
    // no on-curve point at all: BasePen starts at the point implied between the last and first
    const [x, y] = pts[pts.length - 1];
    const [nx, ny] = pts[0];
    const start: Pt = [0.5 * (x + nx), 0.5 * (y + ny)];
    pen.moveTo(start);
    qCurveTo(pen, [...pts, start]);
  } else {
    // rotate the contour so that it ends in its first on-curve point, which starts it
    const first = on.indexOf(true) + 1;
    let c = pts.slice(first).concat(pts.slice(0, first));
    let f = on.slice(first).concat(on.slice(0, first));
    pen.moveTo(c[c.length - 1]);
    while (c.length) {
      const next = f.indexOf(true) + 1;
      if (next === 1) {
        // the final lineTo is implied by closePath
        if (c.length > 1) pen.lineTo(c[0]);
      } else {
        qCurveTo(pen, c.slice(0, next));
      }
      c = c.slice(next);
      f = f.slice(next);
    }
  }
  pen.closePath();
}

const LATIN = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export class Font {
  readonly fk: FKFont;
  readonly k: number;
  readonly variable: boolean;
  /** The weight a variable font is read at: 400, or the nearest its wght axis reaches. */
  readonly wght: number | null;
  readonly family: string;
  readonly italic: boolean;
  /** How many of A–Z and a–z the font has glyphs for. */
  readonly latinCount: number;
  /** Whether its only character map is the Windows symbol encoding (3, 0): Webdings and
   * Wingdings put pictures where the letters would be. */
  readonly symbol: boolean;

  constructor(fk: FKFont) {
    this.fk = fk;
    this.k = EM / fk.unitsPerEm;
    this.variable = Boolean(fk.directory.tables.fvar);
    const axis = fk.variationAxes.wght;
    const set = fk.fvar?.axis.findIndex((a) => a.axisTag.trim() === "wght") ?? -1;
    this.wght = !this.variable || !axis ? null : fk.variationCoords && set >= 0 ? fk.variationCoords[set] : axis.default;
    this.family = fk.getName("preferredFamily") || fk.getName("fontFamily") || "";
    this.italic = Boolean(fk["OS/2"]?.fsSelection?.italic || fk.head.macStyle?.italic);
    let n = 0;
    for (const ch of LATIN) if (this.glyph(ch) !== null) n++;
    this.latinCount = n;
    const maps = fk.cmap?.tables ?? [];
    this.symbol = maps.some((t) => t.platformID === 3 && t.encodingID === 0) &&
      !maps.some((t) => t.platformID === 0 || (t.platformID === 3 && (t.encodingID === 1 || t.encodingID === 10)));
  }

  /** Reads a .ttf, .otf, .woff or .woff2 file (the first font of a collection), a variable
   * one at wght 400 unless told another. fontkit applies gvar to the points it decodes, so the outlines drawn
   * below are the instance's. Its getVariation() re-reads the file as plain TrueType and
   * fails on WOFF and WOFF2, so the coordinates are set on the font it opened, before its
   * variation processor is first built and cached.
   * - WOFF2 decodes its whole glyf table at once through a path that breaks with variations
   *   set, so the table is decoded first, with no processor, and drawTT applies the deltas.
   * - WOFF reads gvar from its compressed stream, so a variable WOFF is read at its default
   *   instance, and `wght` says so. */
  static fromBytes(bytes: Uint8Array, wght = READ_AT): Font {
    const got = create(bytes);
    const fk = "fonts" in got ? got.fonts[0] : got;
    if (!fk) throw new Error("the file holds no font");
    if (fk.directory.tables.fvar && fk.fvar && fk.type !== "WOFF") {
      if (fk.type === "WOFF2") {
        // fontkit caches the processor on first read, so it reads null under this shadow
        Object.defineProperty(fk, "_variationProcessor", { value: null, configurable: true, writable: true });
        fk.getGlyph(0);
        delete (fk as { _variationProcessor?: unknown })._variationProcessor;
      }
      fk.variationCoords = fk.fvar.axis.map((a) =>
        a.axisTag.trim() === "wght" ? Math.min(Math.max(wght, a.minValue), a.maxValue) : a.defaultValue,
      );
    }
    return new Font(fk);
  }

  /** The glyph id for a character, or null when the cmap has none (or maps it to .notdef). */
  glyph(ch: string): number | null {
    const cp = ch.codePointAt(0);
    if (cp === undefined || ch.length !== String.fromCodePoint(cp).length) return null;
    const id = this.fk.glyphForCodePoint(cp).id;
    return id ? id : null;
  }

  private id(ch: string | number): number {
    if (typeof ch === "number") {
      if (!Number.isInteger(ch) || ch < 0 || ch >= this.fk.numGlyphs) throw new Error(`no glyph ${ch} in ${this.family}`);
      return ch;
    }
    const id = this.glyph(ch);
    if (id === null) throw new Error(`${this.family} has no glyph for "${ch}"`);
    return id;
  }

  /** The advance of a glyph (an id, or a character), in em units. */
  advance(g: number | string): number {
    return this.fk.getGlyph(this.id(g)).advanceWidth * this.k;
  }

  outline(ch: string | number, steps = 24): Flatten {
    const pen = new Flatten(this.k, steps);
    this.draw(this.id(ch), pen);
    return pen;
  }

  polys(ch: string | number, steps = 24): Poly[] {
    return this.outline(ch, steps).polys;
  }

  /** The glyph as a CanvasKit path in em units; the caller deletes it. */
  skpath(ch: string | number): Path {
    const pen = new SkiaPen(this.k);
    this.draw(this.id(ch), pen);
    return pen.path;
  }

  private draw(id: number, pen: SegmentPen) {
    const g = this.fk.getGlyph(id) as TTGlyph;
    if (typeof g._decode === "function") this.drawTT(g, pen, null, 0);
    else this.drawPath(g, pen);
  }

  /** A CFF glyph: fontkit's path follows the charstring as fontTools' T2 pen calls do. */
  private drawPath(g: FKGlyph, pen: SegmentPen) {
    for (const { command, args: a } of g.path.commands) {
      if (command === "moveTo") pen.moveTo([a[0], a[1]]);
      else if (command === "lineTo") pen.lineTo([a[0], a[1]]);
      else if (command === "quadraticCurveTo") pen.qCurveToOne([a[0], a[1]], [a[2], a[3]]);
      else if (command === "bezierCurveTo") pen.curveToOne([a[0], a[1]], [a[2], a[3]], [a[4], a[5]]);
      else pen.closePath();
    }
  }

  /** A TrueType glyph as fontTools draws it: components through a TransformPen, the glyph
   * itself shifted by hmtx's left side bearing less its xMin at the top level. */
  private drawTT(g: TTGlyph, pen: SegmentPen, xf: Xf | null, depth: number) {
    let d = g._decode!();
    if (!d) return;
    if (g.type === "WOFF2" && this.fk.variationCoords) d = varied(this.fk, g.id, d);
    if (d.numberOfContours < 0) {
      for (const c of d.components ?? []) {
        // fontTools' component transform: [[xscale, scale01], [scale10, yscale]]
        const own: Xf = [c.scaleX, c.scale01, c.scale10, c.scaleY, c.dx, c.dy];
        this.drawTT(this.fk.getGlyph(c.glyphID) as TTGlyph, pen, xf ? compose(xf, own) : own, depth + 1);
      }
      return;
    }
    const points = d.points ?? [];
    const offset = depth === 0 && g._getMetrics ? g._getMetrics().leftBearing - d.xMin : 0;
    let pts: Pt[] = [];
    let on: boolean[] = [];
    for (const p of points) {
      let pt: Pt;
      if (xf) {
        const [xx, xy, yx, yy, dx, dy] = xf;
        pt = [xx * p.x + yx * p.y + dx, xy * p.x + yy * p.y + dy];
      } else {
        pt = [offset ? p.x + offset : p.x, p.y];
      }
      pts.push(pt);
      on.push(p.onCurve);
      if (p.endContour) {
        drawContour(pen, pts, on);
        pts = [];
        on = [];
      }
    }
  }
}
