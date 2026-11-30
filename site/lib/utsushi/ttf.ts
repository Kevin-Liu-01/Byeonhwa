// Writes a TrueType font as bytes, with no font library: the tables port/build_font.py builds
// with fontTools' FontBuilder, with the values it sets and the ones fontTools computes on save.

/** One glyph. Its contours are integer [x, y] points, all on the curve, oriented as TrueType
 * wants (outer contours clockwise in y-up units): what contours.ts ttContours() returns. */
export interface TTFGlyph {
  /** Pairs the glyph in jpSubstitutions. The font keeps no glyph names (post format 3). */
  name: string;
  /** A BMP code point (below U+FFFF), or null for a glyph that only a substitution reaches. */
  codepoint: number | null;
  /** An integer advance width in font units (1000 per em). */
  advance: number;
  contours: number[][][];
}

export interface TTFSpec {
  family: string; // name 1
  style: string; // name 2
  psName: string; // name 6: printable ASCII, no spaces or []{}()<>/%, at most 63 characters
  /** name 5, as "Version 0.100; ...". head.fontRevision takes its number. */
  version: string;
  /** name 4, by default family and style. */
  fullName?: string;
  /** name 3, by default the PostScript name and the version number. */
  uniqueId?: string;
  copyright: string; // name 0
  description: string; // name 10
  license: string; // name 13
  licenseURL: string; // name 14
  /** Every glyph but .notdef, space and uni3000, which the font always carries first. */
  glyphs: TTFGlyph[];
  /** [base glyph name, Japanese form's name]: the locl lookup for Japanese text. */
  jpSubstitutions: [string, string][];
  /** head.created and head.modified, by default now. */
  created?: Date;
}

// The vertical metrics build_font.py sets: the ideographic em box from -120 to 880, and the line
// from Noto Sans CJK's ascender and descender.
const UPM = 1000;
const ASCENT = 1160, DESCENT = -288, TYPO_ASCENDER = 880, TYPO_DESCENDER = -120;
// Code pages: Latin 1, then JIS, simplified Chinese, Korean Wansung and traditional Chinese.
const CODE_PAGES = (1 << 0) | (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20);
const NOTDEF: number[][][] = [
  [[100, -120], [100, 880], [900, 880], [900, -120]],
  [[160, -60], [840, -60], [840, 820], [160, 820]],
];

class Bytes {
  buf = new Uint8Array(1024);
  view = new DataView(this.buf.buffer);
  length = 0;

  private room(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  private check(v: number, lo: number, hi: number, what: string) {
    if (!Number.isInteger(v) || v < lo || v > hi) throw new RangeError(`${what} ${v} is outside ${lo}..${hi}`);
  }

  u8(v: number) {
    this.check(v, 0, 0xff, "uint8");
    this.room(1);
    this.view.setUint8(this.length, v);
    this.length += 1;
    return this;
  }
  u16(v: number) {
    this.check(v, 0, 0xffff, "uint16");
    this.room(2);
    this.view.setUint16(this.length, v);
    this.length += 2;
    return this;
  }
  i16(v: number) {
    this.check(v, -0x8000, 0x7fff, "int16");
    this.room(2);
    this.view.setInt16(this.length, v);
    this.length += 2;
    return this;
  }
  u32(v: number) {
    this.check(v, 0, 0xffffffff, "uint32");
    this.room(4);
    this.view.setUint32(this.length, v);
    this.length += 4;
    return this;
  }
  tag(s: string) {
    for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i));
    return this;
  }
  bytes(b: Uint8Array) {
    this.room(b.length);
    this.buf.set(b, this.length);
    this.length += b.length;
    return this;
  }
  done(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

const otRound = (v: number) => Math.floor(v + 0.5);
const log2 = (n: number) => Math.floor(Math.log2(n));

/** The sum of a table's big-endian uint32 words, zero-padded to a multiple of 4. */
function checksum(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const w = ((data[i] << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0)) >>> 0;
    sum = (sum + w) >>> 0;
  }
  return sum;
}

// ---- glyf ----------------------------------------------------------------------------------

type Box = [number, number, number, number];

/** A simple glyph with no instructions, every point on the curve; empty for no contours. */
function glyphData(contours: number[][][]): Uint8Array {
  if (!contours.length) return new Uint8Array(0);
  const b = new Bytes();
  const box = bounds(contours)!;
  b.i16(contours.length).i16(box[0]).i16(box[1]).i16(box[2]).i16(box[3]);
  let end = -1;
  for (const c of contours) {
    if (!c.length) throw new Error("a glyph contour has no points");
    end += c.length;
    b.u16(end);
  }
  b.u16(0); // instructionLength
  // flags: 1 on curve, 2 x is one byte, 4 y is one byte, 8 repeat, 16 x same or positive byte,
  // 32 y same or positive byte
  const flags: number[] = [];
  const xs = new Bytes(), ys = new Bytes();
  let px = 0, py = 0;
  for (const c of contours) {
    for (const [x, y] of c) {
      const dx = x - px, dy = y - py;
      px = x;
      py = y;
      let f = 1;
      if (dx === 0) {
        f |= 16;
      } else if (Math.abs(dx) < 256) {
        f |= 2 | (dx > 0 ? 16 : 0);
        xs.u8(Math.abs(dx));
      } else {
        xs.i16(dx);
      }
      if (dy === 0) {
        f |= 32;
      } else if (Math.abs(dy) < 256) {
        f |= 4 | (dy > 0 ? 32 : 0);
        ys.u8(Math.abs(dy));
      } else {
        ys.i16(dy);
      }
      flags.push(f);
    }
  }
  for (let i = 0; i < flags.length; ) {
    let r = 0;
    while (r < 255 && i + r + 1 < flags.length && flags[i + r + 1] === flags[i]) r++;
    if (r) b.u8(flags[i] | 8).u8(r);
    else b.u8(flags[i]);
    i += r + 1;
  }
  return b.bytes(xs.done()).bytes(ys.done()).done();
}

function bounds(contours: number[][][]): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of contours) {
    for (const p of c) {
      const [x, y] = p;
      if (p.length !== 2 || !Number.isInteger(x) || !Number.isInteger(y)) throw new Error(`glyph point ${p} is not two integers`);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return x0 === Infinity ? null : [x0, y0, x1, y1];
}

// ---- cmap ----------------------------------------------------------------------------------

/** A format 4 subtable: one segment per run of consecutive code points, with a delta when the
 * run's glyph ids run along with it and a glyph id array when they do not. */
function cmap4(map: Map<number, number>): Uint8Array {
  const codes = [...map.keys()].sort((a, b) => a - b);
  const segs: { start: number; end: number; delta: number; ids: number[] | null }[] = [];
  for (let i = 0; i < codes.length; ) {
    let j = i;
    while (j + 1 < codes.length && codes[j + 1] === codes[j] + 1) j++;
    const run = codes.slice(i, j + 1);
    const d = map.get(run[0])! - run[0];
    const same = run.every((c) => map.get(c)! - c === d);
    segs.push({ start: run[0], end: run[run.length - 1], delta: same ? d : 0, ids: same ? null : run.map((c) => map.get(c)!) });
    i = j + 1;
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1, ids: null });
  const n = segs.length;
  const ids = segs.reduce((s, g) => s + (g.ids?.length ?? 0), 0);
  const length = 16 + 8 * n + 2 * ids;
  if (length > 0xffff) throw new RangeError(`the cmap format 4 subtable needs ${length} bytes, over its 65,535`);
  const range = 2 * 2 ** log2(n);
  const b = new Bytes().u16(4).u16(length).u16(0).u16(2 * n).u16(range).u16(log2(n)).u16(2 * n - range);
  for (const s of segs) b.u16(s.end);
  b.u16(0);
  for (const s of segs) b.u16(s.start);
  for (const s of segs) b.u16(s.delta & 0xffff);
  let at = 0;
  segs.forEach((s, i) => {
    b.u16(s.ids ? 2 * (n - i) + 2 * at : 0);
    at += s.ids?.length ?? 0;
  });
  for (const s of segs) for (const id of s.ids ?? []) b.u16(id);
  return b.done();
}

// OS/2 Unicode ranges of the BMP (fontTools OS2_UNICODE_RANGES, OpenType 1.7), sorted by start:
// start, end, bit.
// prettier-ignore
const RANGES = [
  0x0,0x7F,0, 0x80,0xFF,1, 0x100,0x17F,2, 0x180,0x24F,3, 0x250,0x2AF,4, 0x2B0,0x2FF,5,
  0x300,0x36F,6, 0x370,0x3FF,7, 0x400,0x4FF,9, 0x500,0x52F,9, 0x530,0x58F,10, 0x590,0x5FF,11,
  0x600,0x6FF,13, 0x700,0x74F,71, 0x750,0x77F,13, 0x780,0x7BF,72, 0x7C0,0x7FF,14, 0x900,0x97F,15,
  0x980,0x9FF,16, 0xA00,0xA7F,17, 0xA80,0xAFF,18, 0xB00,0xB7F,19, 0xB80,0xBFF,20, 0xC00,0xC7F,21,
  0xC80,0xCFF,22, 0xD00,0xD7F,23, 0xD80,0xDFF,73, 0xE00,0xE7F,24, 0xE80,0xEFF,25, 0xF00,0xFFF,70,
  0x1000,0x109F,74, 0x10A0,0x10FF,26, 0x1100,0x11FF,28, 0x1200,0x137F,75, 0x1380,0x139F,75,
  0x13A0,0x13FF,76, 0x1400,0x167F,77, 0x1680,0x169F,78, 0x16A0,0x16FF,79, 0x1700,0x171F,84,
  0x1720,0x173F,84, 0x1740,0x175F,84, 0x1760,0x177F,84, 0x1780,0x17FF,80, 0x1800,0x18AF,81,
  0x1900,0x194F,93, 0x1950,0x197F,94, 0x1980,0x19DF,95, 0x19E0,0x19FF,80, 0x1A00,0x1A1F,96,
  0x1B00,0x1B7F,27, 0x1B80,0x1BBF,112, 0x1C00,0x1C4F,113, 0x1C50,0x1C7F,114, 0x1D00,0x1D7F,4,
  0x1D80,0x1DBF,4, 0x1DC0,0x1DFF,6, 0x1E00,0x1EFF,29, 0x1F00,0x1FFF,30, 0x2000,0x206F,31,
  0x2070,0x209F,32, 0x20A0,0x20CF,33, 0x20D0,0x20FF,34, 0x2100,0x214F,35, 0x2150,0x218F,36,
  0x2190,0x21FF,37, 0x2200,0x22FF,38, 0x2300,0x23FF,39, 0x2400,0x243F,40, 0x2440,0x245F,41,
  0x2460,0x24FF,42, 0x2500,0x257F,43, 0x2580,0x259F,44, 0x25A0,0x25FF,45, 0x2600,0x26FF,46,
  0x2700,0x27BF,47, 0x27C0,0x27EF,38, 0x27F0,0x27FF,37, 0x2800,0x28FF,82, 0x2900,0x297F,37,
  0x2980,0x29FF,38, 0x2A00,0x2AFF,38, 0x2B00,0x2BFF,37, 0x2C00,0x2C5F,97, 0x2C60,0x2C7F,29,
  0x2C80,0x2CFF,8, 0x2D00,0x2D2F,26, 0x2D30,0x2D7F,98, 0x2D80,0x2DDF,75, 0x2DE0,0x2DFF,9,
  0x2E00,0x2E7F,31, 0x2E80,0x2EFF,59, 0x2F00,0x2FDF,59, 0x2FF0,0x2FFF,59, 0x3000,0x303F,48,
  0x3040,0x309F,49, 0x30A0,0x30FF,50, 0x3100,0x312F,51, 0x3130,0x318F,52, 0x3190,0x319F,59,
  0x31A0,0x31BF,51, 0x31C0,0x31EF,61, 0x31F0,0x31FF,50, 0x3200,0x32FF,54, 0x3300,0x33FF,55,
  0x3400,0x4DBF,59, 0x4DC0,0x4DFF,99, 0x4E00,0x9FFF,59, 0xA000,0xA48F,83, 0xA490,0xA4CF,83,
  0xA500,0xA63F,12, 0xA640,0xA69F,9, 0xA700,0xA71F,5, 0xA720,0xA7FF,29, 0xA800,0xA82F,100,
  0xA840,0xA87F,53, 0xA880,0xA8DF,115, 0xA900,0xA92F,116, 0xA930,0xA95F,117, 0xAA00,0xAA5F,118,
  0xAC00,0xD7AF,56, 0xD800,0xDFFF,57, 0xE000,0xF8FF,60, 0xF900,0xFAFF,61, 0xFB00,0xFB4F,62,
  0xFB50,0xFDFF,63, 0xFE00,0xFE0F,91, 0xFE10,0xFE1F,65, 0xFE20,0xFE2F,64, 0xFE30,0xFE4F,65,
  0xFE50,0xFE6F,66, 0xFE70,0xFEFF,67, 0xFF00,0xFFEF,68, 0xFFF0,0xFFFF,69,
];

/** ulUnicodeRange1-4 for the code points (fontTools recalcUnicodeRanges): a bit is set when a
 * code point falls in the block that starts last at or before it. */
function unicodeRanges(codes: number[]): number[] {
  const ul = [0, 0, 0, 0];
  for (const code of codes) {
    let lo = 0, hi = RANGES.length / 3; // the first row whose start is above code
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (RANGES[mid * 3] <= code) lo = mid + 1;
      else hi = mid;
    }
    const row = (lo - 1) * 3;
    if (code <= RANGES[row + 1]) {
      const bit = RANGES[row + 2];
      ul[bit >> 5] = (ul[bit >> 5] | (1 << (bit & 31))) >>> 0;
    }
  }
  return ul;
}

// ---- name ----------------------------------------------------------------------------------

function nameTable(names: [number, string][]): Uint8Array {
  // Windows Unicode BMP (UTF-16BE, US English) for every string, and Mac Roman (English) for
  // the ASCII ones, as FontBuilder adds both.
  const records: { platform: number; encoding: number; language: number; id: number; data: Uint8Array }[] = [];
  for (const [id, s] of names) {
    if (!s) continue;
    if (/^[\x00-\x7f]*$/.test(s)) records.push({ platform: 1, encoding: 0, language: 0, id, data: Uint8Array.from(s, (ch) => ch.charCodeAt(0)) });
    const w = new Bytes();
    for (let i = 0; i < s.length; i++) w.u16(s.charCodeAt(i));
    records.push({ platform: 3, encoding: 1, language: 0x409, id, data: w.done() });
  }
  records.sort((a, b) => a.platform - b.platform || a.encoding - b.encoding || a.language - b.language || a.id - b.id);
  const b = new Bytes().u16(0).u16(records.length).u16(6 + 12 * records.length);
  const store = new Bytes();
  const done = new Map<string, number>(); // identical strings share their bytes
  for (const r of records) {
    const key = r.data.join(",");
    let at = done.get(key);
    if (at === undefined) {
      at = store.length;
      if (at + r.data.length > 0xffff) throw new RangeError("the name table's strings are over 64 KB");
      done.set(key, at);
      store.bytes(r.data);
    }
    b.u16(r.platform).u16(r.encoding).u16(r.language).u16(r.id).u16(r.data.length).u16(at);
  }
  return b.bytes(store.done()).done();
}

// ---- GSUB ----------------------------------------------------------------------------------

/** One single substitution lookup, selected by locl for the JAN language system of the DFLT,
 * hani and kana scripts, as feaLib builds build_font.py's locl(). `pairs` are glyph ids sorted
 * by the first. */
function gsub(pairs: [number, number][]): Uint8Array {
  // ScriptList: three records sharing one Script with only a JAN LangSys (no default LangSys),
  // whose one feature is feature 0.
  const scripts = new Bytes().u16(3);
  for (const tag of ["DFLT", "hani", "kana"]) scripts.tag(tag).u16(20);
  scripts.u16(0).u16(1).tag("JAN ").u16(10); // Script: no default LangSys, one LangSys at 10
  scripts.u16(0).u16(0xffff).u16(1).u16(0); // LangSys: no required feature, feature 0
  const features = new Bytes().u16(1).tag("locl").u16(8).u16(0).u16(1).u16(0);
  // LookupList: one lookup of type 1 with one subtable.
  const lookups = new Bytes().u16(1).u16(4).u16(1).u16(0).u16(1).u16(8);
  const base = pairs.map((p) => p[0]);
  const delta = pairs[0][1] - pairs[0][0];
  if (pairs.every(([a, b]) => b - a === delta)) {
    lookups.u16(1).u16(6).u16(delta & 0xffff);
  } else {
    lookups.u16(2).u16(6 + 2 * pairs.length).u16(pairs.length);
    for (const [, b] of pairs) lookups.u16(b);
  }
  // Coverage: a glyph list, or ranges when three words a range take less (as fontTools picks).
  const ranges: [number, number, number][] = [];
  base.forEach((g, i) => {
    const last = ranges[ranges.length - 1];
    if (last && g === last[1] + 1) last[1] = g;
    else ranges.push([g, g, i]);
  });
  if (ranges.length * 3 < base.length) {
    lookups.u16(2).u16(ranges.length);
    for (const [s, e, i] of ranges) lookups.u16(s).u16(e).u16(i);
  } else {
    lookups.u16(1).u16(base.length);
    for (const g of base) lookups.u16(g);
  }
  const s = scripts.done(), f = features.done(), l = lookups.done();
  return new Bytes().u32(0x00010000).u16(10).u16(10 + s.length).u16(10 + s.length + f.length).bytes(s).bytes(f).bytes(l).done();
}

// ---- the font ------------------------------------------------------------------------------

export function writeTTF(spec: TTFSpec): Uint8Array {
  const glyphs: TTFGlyph[] = [
    { name: ".notdef", codepoint: null, advance: 1000, contours: NOTDEF },
    { name: "space", codepoint: 0x20, advance: 250, contours: [] },
    { name: "uni3000", codepoint: 0x3000, advance: 1000, contours: [] },
    ...spec.glyphs,
  ];
  if (glyphs.length > 0xffff) throw new RangeError(`${glyphs.length} glyphs is over TrueType's 65,535`);
  if (!/^[!-~]{1,63}$/.test(spec.psName) || /[[\](){}<>/%]/.test(spec.psName)) {
    throw new Error(`"${spec.psName}" is not a PostScript name: printable ASCII with no spaces or []{}()<>/%, at most 63 characters`);
  }
  const gid = new Map<string, number>();
  const cmap = new Map<number, number>();
  glyphs.forEach((g, i) => {
    if (gid.has(g.name)) throw new Error(`two glyphs are named ${g.name}`);
    gid.set(g.name, i);
    if (g.codepoint === null) return;
    if (!Number.isInteger(g.codepoint) || g.codepoint < 0 || g.codepoint >= 0xffff) {
      throw new RangeError(`${g.name}: the cmap holds BMP code points below U+FFFF only, not ${g.codepoint}`);
    }
    if (cmap.has(g.codepoint)) throw new Error(`two glyphs map U+${g.codepoint.toString(16).toUpperCase()}`);
    cmap.set(g.codepoint, i);
  });

  // glyf and loca: fontTools leaves glyphs unpadded, and pads odd lengths to even only when that
  // lets loca take short offsets (glyf under 128 KB).
  const data = glyphs.map((g) => glyphData(g.contours));
  const boxes = glyphs.map((g) => bounds(g.contours));
  const total = data.reduce((s, d) => s + d.length, 0);
  const odd = data.filter((d) => d.length % 2).length;
  const short = total + odd < 0x20000;
  if (short) for (let i = 0; i < data.length; i++) if (data[i].length % 2) data[i] = Uint8Array.from([...data[i], 0]);
  const glyf = new Bytes(), loca = new Bytes();
  const locate = () => (short ? loca.u16(glyf.length / 2) : loca.u32(glyf.length));
  for (const d of data) {
    locate();
    glyf.bytes(d);
  }
  locate();

  // hmtx: a glyph's left side bearing is its xMin. Trailing glyphs that share the last advance
  // keep only their side bearings.
  const metrics = glyphs.map((g, i): [number, number] => {
    if (!Number.isInteger(g.advance) || g.advance < 0 || g.advance > 0xffff) throw new RangeError(`${g.name}: advance ${g.advance} is not an integer in 0..65535`);
    return [g.advance, boxes[i]?.[0] ?? 0];
  });
  let longMetrics = metrics.length;
  while (longMetrics > 1 && metrics[longMetrics - 2][0] === metrics[metrics.length - 1][0]) longMetrics--;
  const hmtx = new Bytes();
  metrics.forEach(([adv, lsb], i) => (i < longMetrics ? hmtx.u16(adv).i16(lsb) : hmtx.i16(lsb)));

  // The font's bounds and the side bearing extremes, over the glyphs with outlines.
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  let minLsb = Infinity, minRsb = Infinity, maxExtent = -Infinity, maxPoints = 0, maxContours = 0;
  glyphs.forEach((g, i) => {
    const b = boxes[i];
    if (!b) return;
    const [adv, lsb] = metrics[i];
    const width = b[2] - b[0];
    box[0] = Math.min(box[0], b[0]);
    box[1] = Math.min(box[1], b[1]);
    box[2] = Math.max(box[2], b[2]);
    box[3] = Math.max(box[3], b[3]);
    minLsb = Math.min(minLsb, lsb);
    minRsb = Math.min(minRsb, adv - lsb - width);
    maxExtent = Math.max(maxExtent, lsb + width);
    maxPoints = Math.max(maxPoints, g.contours.reduce((s, c) => s + c.length, 0));
    maxContours = Math.max(maxContours, g.contours.length);
  });
  if (!maxContours) [box[0], box[1], box[2], box[3], minLsb, minRsb, maxExtent] = [0, 0, 0, 0, 0, 0, 0];

  const versionNumber = /^Version (\d+(?:\.\d+)?)/.exec(spec.version)?.[1];
  const revision = otRound((versionNumber ? parseFloat(versionNumber) : 1) * 0x10000);
  const secs = Math.floor((spec.created ?? new Date()).getTime() / 1000) + 2082844800; // since 1904
  const head = new Bytes().u32(0x00010000).u32(revision).u32(0).u32(0x5f0f3cf5).u16(3).u16(UPM);
  for (let k = 0; k < 2; k++) head.u32(Math.floor(secs / 2 ** 32)).u32(secs % 2 ** 32); // created, modified
  head.i16(box[0]).i16(box[1]).i16(box[2]).i16(box[3]).u16(0).u16(3).i16(2).i16(short ? 0 : 1).i16(0);

  const hhea = new Bytes().u32(0x00010000).i16(ASCENT).i16(DESCENT).i16(0);
  hhea.u16(metrics.reduce((m, [adv]) => Math.max(m, adv), 0)).i16(minLsb).i16(minRsb).i16(maxExtent);
  hhea.i16(1).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).u16(longMetrics);

  const maxp = new Bytes().u32(0x00010000).u16(glyphs.length).u16(maxPoints).u16(maxContours).u16(0).u16(0).u16(2);
  for (let k = 0; k < 8; k++) maxp.u16(0);

  // GSUB: the pairs whose glyphs both exist, one per base glyph.
  const pairs = new Map<number, number>();
  for (const [a, b] of spec.jpSubstitutions) {
    const ga = gid.get(a), gb = gid.get(b);
    if (ga !== undefined && gb !== undefined && !pairs.has(ga)) pairs.set(ga, gb);
  }

  const codes = [...cmap.keys()];
  const widths = metrics.map((m) => m[0]).filter((w) => w > 0);
  const os2 = new Bytes().u16(4).i16(otRound(widths.reduce((s, w) => s + w, 0) / widths.length));
  os2.u16(400).u16(5).u16(0); // usWeightClass, usWidthClass, fsType: installable
  for (let k = 0; k < 11; k++) os2.i16(0); // sub- and superscript, strikeout, sFamilyClass
  for (let k = 0; k < 10; k++) os2.u8(0); // panose
  for (const ul of unicodeRanges(codes)) os2.u32(ul);
  os2.tag("NONE").u16(spec.style === "Regular" ? 0x40 : 0); // fsSelection REGULAR
  os2.u16(codes.reduce((a, b) => Math.min(a, b))).u16(codes.reduce((a, b) => Math.max(a, b)));
  os2.i16(TYPO_ASCENDER).i16(TYPO_DESCENDER).i16(0).u16(ASCENT).u16(-DESCENT);
  os2.u32(CODE_PAGES).u32(0).i16(0).i16(0); // sxHeight, sCapHeight
  os2.u16(0).u16(0x20).u16(pairs.size ? 1 : 0); // usDefaultChar, usBreakChar, usMaxContext

  const sub = cmap4(cmap);
  const cmapTable = new Bytes().u16(0).u16(2).u16(0).u16(3).u32(20).u16(3).u16(1).u32(20).bytes(sub);

  const name = nameTable([
    [0, spec.copyright],
    [1, spec.family],
    [2, spec.style],
    [3, spec.uniqueId ?? `${spec.psName};${versionNumber ?? "1.000"}`],
    [4, spec.fullName ?? `${spec.family} ${spec.style}`],
    [5, spec.version],
    [6, spec.psName],
    [10, spec.description],
    [13, spec.license],
    [14, spec.licenseURL],
  ]);

  const post = new Bytes().u32(0x00030000).u32(0).i16(0).i16(0);
  for (let k = 0; k < 5; k++) post.u32(0);

  // Tables in fontTools' order in the file; the directory lists them by tag.
  const tables: [string, Uint8Array][] = [
    ["head", head.done()],
    ["hhea", hhea.done()],
    ["maxp", maxp.done()],
    ["OS/2", os2.done()],
    ["hmtx", hmtx.done()],
    ["cmap", cmapTable.done()],
    ["loca", loca.done()],
    ["glyf", glyf.done()],
    ["name", name],
    ["post", post.done()],
  ];
  if (pairs.size) tables.push(["GSUB", gsub([...pairs].sort((a, b) => a[0] - b[0]))]);

  const n = tables.length;
  const offsets = new Map<string, number>();
  let at = 12 + 16 * n;
  for (const [tag, d] of tables) {
    offsets.set(tag, at);
    at += (d.length + 3) & ~3;
  }
  const font = new Bytes().u32(0x00010000).u16(n).u16(16 * 2 ** log2(n)).u16(log2(n)).u16(16 * n - 16 * 2 ** log2(n));
  for (const [tag, d] of [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1))) font.tag(tag).u32(checksum(d)).u32(offsets.get(tag)!).u32(d.length);
  for (const [, d] of tables) {
    font.bytes(d);
    while (font.length % 4) font.u8(0);
  }
  const out = font.done();
  // head.checkSumAdjustment makes the whole file sum to 0xB1B0AFBA.
  new DataView(out.buffer).setUint32(offsets.get("head")! + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}
