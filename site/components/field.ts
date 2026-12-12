// The forme the converter sets: one type body for every glyph the font will hold, a hairline
// apart, drawn on one canvas. A glyph lands on its own body the moment a worker draws it,
// growing into place in vermilion, and eases to ink.

export type Contours = number[][][];

const LAND_MS = 260; // a new glyph grows from LAND_FROM of its size to its square
const LAND_FROM = 0.72;
const FRESH_MS = 700; // then stays vermilion this long after it landed
const SETTLE_MS = 360; // and eases to ink over this long

/** Ease-out that overshoots by 5 % and settles, as the page's --pop does. */
const land = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);

export class Sheet {
  private ctx: CanvasRenderingContext2D;
  private index = new Map<string, number>();
  private paths = new Map<number, Path2D>();
  private shift = new Map<number, number>();
  private fresh = new Map<number, number>();
  private still = false; // reduced motion: glyphs land whole and turn to ink at once
  private whole = new Set<number>(); // new glyphs drawn at their full size, still vermilion
  private raf = 0;
  private cols = 1;
  private cell = 20;
  private gap = 2; // the hairline between two bodies
  private dpr = 1;
  private colors = { paper: "#fff", ink: "#000", body: "#eee", lit: "#a30" };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly keys: string[],
  ) {
    this.ctx = canvas.getContext("2d")!;
    keys.forEach((k, i) => this.index.set(k, i));
    this.still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /** Lays the bodies out across `width` CSS pixels at about `target` pixels a body. */
  layout(width: number, target: number) {
    this.cols = Math.max(8, Math.floor(width / target));
    this.cell = width / this.cols;
    this.gap = Math.max(1, Math.round(this.cell * 0.07));
    const rows = Math.ceil(this.keys.length / this.cols);
    const height = rows * this.cell;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    this.canvas.style.height = `${height}px`;
    this.paint();
  }

  /** Reads the page's colours, so the sheet follows the theme. */
  theme() {
    const cs = getComputedStyle(this.canvas);
    this.colors = {
      paper: cs.getPropertyValue("--paper").trim(),
      ink: cs.getPropertyValue("--ink").trim(),
      body: cs.getPropertyValue("--wash").trim(),
      lit: cs.getPropertyValue("--vermilion").trim(),
    };
    this.paint();
  }

  private origin(i: number): [number, number] {
    return [(i % this.cols) * this.cell, Math.floor(i / this.cols) * this.cell];
  }

  /** Glyph i's body, with the hairline of paper around it. */
  private square(i: number) {
    const c = this.ctx;
    const [x, y] = this.origin(i);
    const g = this.gap / 2;
    c.fillStyle = this.colors.paper;
    c.fillRect(x, y, this.cell, this.cell);
    c.fillStyle = this.colors.body;
    c.fillRect(x + g, y + g, this.cell - this.gap, this.cell - this.gap);
  }

  /** Fills glyph i in `color`, at `size` of its square's measure about the square's centre. */
  private glyph(i: number, color: string, size = 1, alpha = 1) {
    const p = this.paths.get(i);
    if (!p) return;
    const c = this.ctx;
    const [x, y] = this.origin(i);
    const pad = this.cell * 0.12;
    const k = (this.cell - 2 * pad) / 1000;
    c.save();
    c.globalAlpha = alpha;
    c.translate(x + this.cell / 2, y + this.cell / 2);
    c.scale(size, size);
    c.translate(-this.cell / 2 + pad + (this.shift.get(i) ?? 0) * k, -this.cell / 2 + pad + 880 * k);
    c.scale(k, -k);
    c.fillStyle = color;
    c.fill(p);
    c.restore();
  }

  /** Every square and every glyph drawn so far. */
  paint() {
    const c = this.ctx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.fillStyle = this.colors.paper;
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    for (let i = 0; i < this.keys.length; i++) this.square(i);
    for (const i of this.paths.keys()) this.glyph(i, this.fresh.has(i) ? this.colors.lit : this.colors.ink);
  }

  clear() {
    this.paths.clear();
    this.shift.clear();
    this.fresh.clear();
    this.whole.clear();
    this.paint();
  }

  /** Draws a glyph into its square, centred on its advance (Hangul is set on 920 units). */
  put(key: string, contours: Contours, advance = 1000) {
    const i = this.index.get(key);
    if (i === undefined) return;
    const p = new Path2D();
    for (const ring of contours) {
      ring.forEach(([x, y], j) => (j ? p.lineTo(x, y) : p.moveTo(x, y)));
      p.closePath();
    }
    this.paths.set(i, p);
    this.shift.set(i, (1000 - advance) / 2);
    this.fresh.set(i, performance.now());
    this.whole.delete(i);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.square(i);
    this.glyph(i, this.colors.lit, this.still ? 1 : LAND_FROM);
    if (!this.raf) this.raf = requestAnimationFrame(this.settle);
  }

  /** Grows each new glyph into its square, then eases it from vermilion to ink. */
  private settle = () => {
    this.raf = 0;
    const now = performance.now();
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (const [i, t] of this.fresh) {
      const age = now - t;
      if (this.still) {
        if (age < FRESH_MS) continue;
        this.fresh.delete(i);
        this.square(i);
        this.glyph(i, this.colors.ink);
        continue;
      }
      if (age > LAND_MS && age < FRESH_MS) {
        // landed: drawn once more at exactly its size, then nothing moves until it settles
        if (this.whole.has(i)) continue;
        this.whole.add(i);
        this.square(i);
        this.glyph(i, this.colors.lit);
        continue;
      }
      this.square(i);
      if (age <= LAND_MS) {
        this.glyph(i, this.colors.lit, LAND_FROM + (1 - LAND_FROM) * land(age / LAND_MS));
      } else if (age < FRESH_MS + SETTLE_MS) {
        this.glyph(i, this.colors.lit);
        this.glyph(i, this.colors.ink, 1, (age - FRESH_MS) / SETTLE_MS);
      } else {
        this.fresh.delete(i);
        this.whole.delete(i);
        this.glyph(i, this.colors.ink);
      }
    }
    if (this.fresh.size) this.raf = requestAnimationFrame(this.settle);
  };

  /** The key whose body holds the point, in CSS pixels from the canvas's corner. */
  at(x: number, y: number): string | null {
    const col = Math.floor(x / this.cell);
    const row = Math.floor(y / this.cell);
    const i = row * this.cols + col;
    if (col < 0 || col >= this.cols || i < 0 || i >= this.keys.length || !this.paths.has(i)) return null;
    return this.keys[i];
  }

  dispose() {
    cancelAnimationFrame(this.raf);
  }
}
