"use client";

import { useEffect, useRef } from "react";

// The proof under everything. The CSS prints the squares a sort's body stands on, in rows with
// a band between them, from the first paint. This canvas prints the page's own paragraphs into
// them pale, one character a square, in Byeonhwa's port of the chosen typeface. When the face
// changes (an input picked under the poster, or the font the converter has just written) the
// sheet is printed again square by square, the squares under the pen vermilion as the
// converter's sheet has them, then settling to the pale print.

const REWRITE_MS = 1400;
const PEN = 0.06; // the share of the squares behind the pen that are still vermilion
const STOPS = "、。，．,.";
const DONE = 2; // a pen past every square, so none is vermilion

type Placed = [string, number, number]; // character, column, row

/** The paragraphs laid out as CJK type is set: a paragraph opens on a new row after one
 * empty square, a space takes a square except at a row's start, and a stop that would open a
 * row hangs past the row's end instead. The paragraphs repeat until the rows are full. */
function compose(paras: string[], cols: number, rows: number): Placed[] {
  const out: Placed[] = [];
  let r = 0;
  for (let p = 0; r < rows && p < 400; p++) {
    let c = 1;
    for (const ch of paras[p % paras.length]) {
      if (ch === " ") {
        if (c > 0 && c < cols) c++;
        continue;
      }
      if (c >= cols) {
        if (c === cols && STOPS.includes(ch)) {
          out.push([ch, c++, r]);
          continue;
        }
        if (++r >= rows) return out;
        c = 0;
      }
      out.push([ch, c++, r]);
    }
    r++;
  }
  return out;
}

const px = (cs: CSSStyleDeclaration, name: string) => parseFloat(cs.getPropertyValue(name)) || 0;

export default function Ground({ paras }: { paras: string[] }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current!;
    const box = cv.parentElement!;
    const ctx = cv.getContext("2d")!;
    const html = document.documentElement;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let cells: Placed[] = [];
    let geo = { sq: 30, band: 8, left: 0, font: 22, dpr: 1 };
    let colors = { model: "#000", alpha: 0.08, pen: "#080" };
    let face = ""; // the face the sheet is written in
    let from = ""; // the face being written over, during a rewrite
    let t0 = 0;
    let raf = 0;
    let own = ""; // a font the converter wrote, which the sheet keeps until an input is picked

    const portOf = () => getComputedStyle(html).getPropertyValue("--port").trim();
    const fontOf = (f: string) => `${geo.font}px ${f}`;

    const layout = () => {
      const cs = getComputedStyle(box);
      const w = box.clientWidth, h = box.clientHeight;
      const sq = px(cs, "--sq"), band = px(cs, "--band");
      // the columns are centred as the CSS centres its squares
      const left = (((w / 2 - sq / 2) % sq) + sq) % sq;
      const cols = Math.max(1, Math.floor((w - left) / sq));
      const rows = Math.ceil(h / (sq + band));
      const dpr = Math.min(2, devicePixelRatio || 1);
      geo = { sq, band, left, font: Math.round(sq * 0.72), dpr };
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cells = compose(paras, cols, rows);
      colors = {
        model: cs.getPropertyValue("--model").trim(),
        alpha: parseFloat(cs.getPropertyValue("--model-alpha")) || 0.08,
        pen: cs.getPropertyValue("--vermilion").trim(),
      };
    };

    /** Every square, in the new face up to the pen (a share of the squares) and the old face after it. */
    const paint = (pen: number) => {
      const { sq, band, left, dpr } = geo;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const n = cells.length, at = pen * n, lit = PEN * n;
      // the em box's middle is 380 units above the baseline
      const drop = geo.font * 0.38;
      let font = "";
      for (let i = 0; i < n; i++) {
        const [ch, c, r] = cells[i];
        const f = i < at ? face : from;
        if (!f) continue;
        const behind = at - i;
        const vermilion = behind > 0 && behind < lit ? 1 - behind / lit : 0;
        const want = fontOf(f);
        if (want !== font) ctx.font = font = want;
        ctx.fillStyle = vermilion ? colors.pen : colors.model;
        ctx.globalAlpha = vermilion ? colors.alpha + (0.85 - colors.alpha) * vermilion : colors.alpha;
        ctx.fillText(ch, left + c * sq + sq / 2, r * (sq + band) + band + sq / 2 + drop);
      }
      ctx.globalAlpha = 1;
    };

    const step = () => {
      raf = 0;
      const t = (performance.now() - t0) / REWRITE_MS;
      if (t >= 1) {
        from = "";
        return paint(DONE);
      }
      paint(t + PEN * t); // the pen runs a little past the end so the last squares settle
      raf = requestAnimationFrame(step);
    };

    /** Writes the sheet in `next`, once its font has loaded: at once the first time, and
     * square by square after that unless motion is reduced. */
    const write = (next: string) => {
      if (!next || next === face) return;
      document.fonts.load(fontOf(next), paras.join("")).then(() => {
        if (next === face) return;
        const first = !face;
        from = face;
        face = next;
        cancelAnimationFrame(raf);
        raf = 0;
        if (first || reduced.matches) {
          from = "";
          paint(DONE);
          cv.classList.add("ready");
          return;
        }
        t0 = performance.now();
        raf = requestAnimationFrame(step);
      }, () => undefined);
    };

    let pending = 0;
    const refit = () => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        layout();
        if (!raf) paint(DONE);
      });
    };

    layout();
    write(portOf());
    const ro = new ResizeObserver(refit);
    ro.observe(box);
    const dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", refit);
    // an input picked under the story sets data-input, and with it --port
    const mo = new MutationObserver(() => {
      if (own) own = "";
      write(portOf());
      refit();
    });
    mo.observe(html, { attributes: true, attributeFilter: ["data-input", "data-theme"] });
    // the converter names the font it has just written; any character it lacks falls back to
    // the input's port
    const mine = (e: Event) => {
      const fam = (e as CustomEvent<string>).detail;
      if (!fam) return;
      own = `"${fam}", ${portOf()}`;
      write(own);
    };
    addEventListener("byeonhwa:face", mine);
    return () => {
      ro.disconnect();
      mo.disconnect();
      dark.removeEventListener("change", refit);
      removeEventListener("byeonhwa:face", mine);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(pending);
    };
  }, [paras]);

  return (
    <div className="ground" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
