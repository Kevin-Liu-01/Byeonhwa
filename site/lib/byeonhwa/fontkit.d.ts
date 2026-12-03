// The part of fontkit 2.0.4 that font.ts uses. fontkit ships no types of its own.

declare module "fontkit" {
  export interface PathCommand {
    command: "moveTo" | "lineTo" | "quadraticCurveTo" | "bezierCurveTo" | "closePath";
    args: number[];
  }

  export interface Path {
    commands: PathCommand[];
  }

  export interface Glyph {
    id: number;
    codePoints: number[];
    path: Path;
    advanceWidth: number;
  }

  export interface VariationAxis {
    name: string;
    min: number;
    default: number;
    max: number;
  }

  export interface Font {
    type: string;
    unitsPerEm: number;
    numGlyphs: number;
    italicAngle: number;
    variationAxes: Record<string, VariationAxis>;
    directory: { tables: Record<string, unknown> };
    head: { unitsPerEm: number; macStyle?: { italic?: boolean } };
    "OS/2"?: { fsSelection?: { italic?: boolean } };
    cmap?: { tables: { platformID: number; encodingID: number }[] };
    getName(key: string, lang?: string): string | null;
    glyphForCodePoint(codePoint: number): Glyph;
    getGlyph(id: number): Glyph;
    fvar?: { axis: { axisTag: string; minValue: number; defaultValue: number; maxValue: number }[] };
    /** User-space axis values, in fvar's axis order; read when the variation processor is built. */
    variationCoords?: number[] | null;
  }

  export interface FontCollection {
    type: "TTC" | "DFont";
    fonts: Font[];
  }

  export function create(buffer: Uint8Array, postscriptName?: string): Font | FontCollection;
}
