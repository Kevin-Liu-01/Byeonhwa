"use client";

import { useEffect, useRef } from "react";

// The page is written on 원고지. The CSS prints the green squares from the first paint, and this
// canvas writes the page's own paragraphs into them, one character a square, in Byeonhwa's port
// of the chosen typeface. When the face changes (an input picked under the story, or the font the
// converter has just written) the sheet is written again square by square, the pen's squares
// green, then settling.
//
// Exploration round of 2026-12-11: html[data-look] (?look=) picks how the ground presents them.
// sheet: every square printed and written pale, as a copybook's model.
// lamp: plain paper; the squares and their characters show in a light that follows the pointer.
// column: larger squares written top to bottom and right to left; the column under the pointer inks.
// monument: one character as tall as the page in its own square, drifting with the scroll.
// loupe: the port set small as a specimen; a lens under the pointer shows it at three times.

const REWRITE_MS = 1400;
const PEN = 0.06; // the share of the squares behind the pen that are still green
const STOPS = "、。，．,.";
const TURN = "ー「」『』（）〜…"; // characters vertical type turns a quarter
const DONE = 2; // a pen past every square, so none is green
const GLOW_MS = 180; // a column inking or fading under the pointer
const LENS_R = 120; // the loupe's radius in pixels
const LENS_X = 3; // and how many times it magnifies

type Look = "sheet" | "lamp" | "column" | "monument" | "loupe";
type Placed = [string, number, number]; // character, place along its line, line
type Cell = { ch: string; x: number; y: number; line: number; turn: boolean };

/** The paragraphs laid out as 원고지 is written: a paragraph opens on a new line after one
 * empty square, a space takes a square except at a line's start, and a stop that would open a
 * line hangs past the line's end instead. The paragraphs repeat until the lines are full. */
function compose(paras: string[], per: number, lines: number): Placed[] {
  const out: Placed[] = [];
  let r = 0;
  for (let p = 0; r < lines && p < 400; p++) {
    let c = 1;
    for (const ch of paras[p % paras.length]) {
      if (ch === " ") {
        if (c > 0 && c < per) c++;
        continue;
      }
      if (c >= per) {
        if (c === per && STOPS.includes(ch)) {
          out.push([ch, c++, r]);
          continue;
        }
        if (++r >= lines) return out;
        c = 0;
      }
      out.push([ch, c++, r]);
    }
    r++;
  }
  return out;
}

const px = (cs: CSSStyleDeclaration, name: string) => parseFloat(cs.getPropertyValue(name)) || 0;
const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

export default function Ground({ paras }: { paras: string[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const lensRef = useRef<HTMLCanvasElement>(null);
  const bigRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const cv = ref.current!;
    const box = cv.parentElement!;
    const ctx = cv.getContext("2d")!;
    const html = document.documentElement;
    const look = (html.dataset.look ?? "sheet") as Look;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let cells: Cell[] = [];
    let geo = { sq: 30, band: 8, left: 0, font: 22, dpr: 1, w: 0, h: 0, per: 1, lines: 1 };
    let colors = { model: "#000", alpha: 0.08, pen: "#080", paper: "#fff", grid: "#ccc", ink: "#000" };
    let face = ""; // the face the sheet is written in
    let from = ""; // the face being written over, during a rewrite
    let t0 = 0;
    let raf = 0;
    let own = ""; // a font the converter wrote, which the sheet keeps until an input is picked
    // column: the column the pointer is over, and the one it left, each with when it changed
    let hot = -1, cold = -1, hotAt = 0, glowRaf = 0;

    const portOf = () => getComputedStyle(html).getPropertyValue("--port").trim();
    const fontOf = (f: string, size = geo.font) => `${size}px ${f}`;

    const layout = () => {
      const cs = getComputedStyle(box);
      const w = box.clientWidth, h = box.clientHeight;
      const sq = px(cs, "--sq"), band = px(cs, "--band");
      const dpr = Math.min(2, devicePixelRatio || 1);
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      colors = {
        model: cs.getPropertyValue("--model").trim(),
        alpha: parseFloat(cs.getPropertyValue("--model-alpha")) || 0.08,
        pen: cs.getPropertyValue("--green").trim(),
        paper: cs.getPropertyValue("--paper").trim(),
        grid: cs.getPropertyValue("--grid").trim(),
        ink: cs.getPropertyValue("--ink").trim(),
      };
      if (look === "column") {
        // columns from the right edge, each a band then a square, as the CSS prints them
        const t = sq + band;
        const per = Math.max(1, Math.floor(h / sq));
        const lines = Math.ceil(w / t) + 1;
        geo = { sq, band, left: 0, font: Math.round(sq * 0.72), dpr, w, h, per, lines };
        cells = compose(paras, per, lines).map(([ch, j, k]) => {
          const stop = STOPS.includes(ch);
          return {
            ch,
            x: w - (k + 1) * t + band + sq / 2 + (stop ? sq * 0.3 : 0),
            y: j * sq + sq / 2 - (stop ? sq * 0.3 : 0),
            line: k,
            turn: TURN.includes(ch),
          };
        });
        return;
      }
      // rows centred as the CSS centres its squares
      const left = (((w / 2 - sq / 2) % sq) + sq) % sq;
      const per = Math.max(1, Math.floor((w - left) / sq));
      const lines = Math.ceil(h / (sq + band));
      geo = { sq, band, left, font: Math.round(sq * 0.72), dpr, w, h, per, lines };
      cells = compose(paras, per, lines).map(([ch, c, r]) => ({
        ch,
        x: left + c * sq + sq / 2,
        y: r * (sq + band) + band + sq / 2,
        line: r,
        turn: false,
      }));
    };

    const glyph = (c: Cell, drop: number) => {
      if (!c.turn) return ctx.fillText(c.ch, c.x, c.y + drop);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(Math.PI / 2);
      ctx.fillText(c.ch, 0, drop);
      ctx.restore();
    };

    /** How much a column's characters ink under the pointer, from 0 to 1. */
    const glow = (line: number, now: number) => {
      if (look !== "column") return 0;
      const t = ease((now - hotAt) / GLOW_MS);
      if (line === hot) return t;
      if (line === cold) return 1 - t;
      return 0;
    };

    /** Every square, in the new face up to the pen (a share of the squares) and the old face after it. */
    const paint = (pen: number) => {
      const { dpr } = geo;
      const now = performance.now();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const n = cells.length, at = pen * n, lit = PEN * n;
      // the em box's middle is 380 units above the baseline
      const drop = geo.font * 0.38;
      let font = "";
      for (let i = 0; i < n; i++) {
        const c = cells[i];
        const f = i < at ? face : from;
        if (!f) continue;
        const behind = at - i;
        const green = behind > 0 && behind < lit ? 1 - behind / lit : 0;
        const want = fontOf(f);
        if (want !== font) ctx.font = font = want;
        const g = glow(c.line, now);
        ctx.fillStyle = green ? colors.pen : colors.model;
        const base = colors.alpha + (0.42 - colors.alpha) * g;
        ctx.globalAlpha = green ? base + (0.85 - base) * green : base;
        glyph(c, drop);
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

    // ---- what the pointer does on each look ----

    const off: (() => void)[] = [];
    const listen = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
      addEventListener(type, fn, { passive: true });
      off.push(() => removeEventListener(type, fn));
    };

    if (look === "lamp") {
      // the light eases toward the pointer and rests where it stopped; a finger moves it too
      let x = innerWidth * 0.5, y = innerHeight * 0.4, tx = x, ty = y, lampRaf = 0;
      const set = () => {
        box.style.setProperty("--lx", `${x}px`);
        box.style.setProperty("--ly", `${y}px`);
      };
      const follow = () => {
        lampRaf = 0;
        const k = reduced.matches ? 1 : 0.16;
        x += (tx - x) * k;
        y += (ty - y) * k;
        if (Math.abs(tx - x) < 0.5 && Math.abs(ty - y) < 0.5) (x = tx), (y = ty);
        set();
        if (x !== tx || y !== ty) lampRaf = requestAnimationFrame(follow);
      };
      set();
      listen("pointermove", (e) => {
        tx = e.clientX;
        ty = e.clientY;
        if (!lampRaf) lampRaf = requestAnimationFrame(follow);
      });
      off.push(() => cancelAnimationFrame(lampRaf));
    }

    if (look === "column") {
      const animate = () => {
        glowRaf = 0;
        if (!raf) paint(DONE);
        if (performance.now() - hotAt < GLOW_MS) glowRaf = requestAnimationFrame(animate);
      };
      listen("pointermove", (e) => {
        if (e.pointerType !== "mouse") return;
        const k = Math.floor((geo.w - e.clientX) / (geo.sq + geo.band));
        if (k === hot) return;
        cold = hot;
        hot = k;
        hotAt = reduced.matches ? -GLOW_MS : performance.now();
        if (!glowRaf) glowRaf = requestAnimationFrame(animate);
      });
      listen("pointerout", (e) => {
        if (e.relatedTarget || hot < 0) return;
        cold = hot;
        hot = -1;
        hotAt = performance.now();
        if (!glowRaf) glowRaf = requestAnimationFrame(animate);
      });
      off.push(() => cancelAnimationFrame(glowRaf));
    }

    if (look === "loupe") {
      const lens = lensRef.current!;
      const lx = lens.getContext("2d")!;
      const R = LENS_R, M = LENS_X;
      const size = () => {
        lens.width = lens.height = Math.round(2 * R * geo.dpr);
      };
      /** The ground around (px, py) at M times: its squares in green and its characters in ink. */
      const draw = (px0: number, py0: number) => {
        const { sq, band, left, dpr } = geo;
        if (lens.width !== Math.round(2 * R * dpr)) size();
        lx.setTransform(dpr, 0, 0, dpr, 0, 0);
        lx.clearRect(0, 0, 2 * R, 2 * R);
        lx.fillStyle = colors.paper;
        lx.fillRect(0, 0, 2 * R, 2 * R);
        const at = (bx: number, by: number) => [(bx - px0) * M + R, (by - py0) * M + R] as const;
        const reach = R / M + sq;
        const row = sq + band;
        const c0 = Math.floor((px0 - reach - left) / sq), c1 = Math.ceil((px0 + reach - left) / sq);
        const r0 = Math.floor((py0 - reach) / row), r1 = Math.ceil((py0 + reach) / row);
        lx.strokeStyle = colors.grid;
        lx.lineWidth = 1.5;
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const [x, y] = at(left + c * sq, r * row + band);
            lx.strokeRect(x, y, sq * M, sq * M);
          }
        }
        if (!face) return;
        lx.font = fontOf(face, geo.font * M);
        lx.textAlign = "center";
        lx.fillStyle = colors.ink;
        const drop = geo.font * M * 0.38;
        for (const c of cells) {
          if (Math.abs(c.x - px0) > reach || Math.abs(c.y - py0) > reach) continue;
          const [x, y] = at(c.x, c.y);
          lx.fillText(c.ch, x, y + drop);
        }
      };
      let lensRaf = 0, qx = 0, qy = 0;
      size();
      listen("pointermove", (e) => {
        if (e.pointerType !== "mouse") return;
        qx = e.clientX;
        qy = e.clientY;
        if (lensRaf) return;
        lensRaf = requestAnimationFrame(() => {
          lensRaf = 0;
          lens.style.translate = `${qx - R}px ${qy - R}px`;
          lens.dataset.on = "true";
          draw(qx, qy);
        });
      });
      listen("pointerout", (e) => {
        if (!e.relatedTarget) delete lens.dataset.on;
      });
      listen("resize", size);
      off.push(() => cancelAnimationFrame(lensRaf));
    }

    if (look === "monument") {
      // the one character is set by the CSS in the input's port; a font the converter wrote takes it over
      const big = bigRef.current!;
      const mine = (e: Event) => {
        const fam = (e as CustomEvent<string>).detail;
        if (fam) big.style.fontFamily = `"${fam}", var(--port)`;
      };
      addEventListener("byeonhwa:face", mine);
      off.push(() => removeEventListener("byeonhwa:face", mine));
      const mo = new MutationObserver(() => (big.style.fontFamily = ""));
      mo.observe(html, { attributes: true, attributeFilter: ["data-input"] });
      off.push(() => mo.disconnect());
      return () => off.forEach((f) => f());
    }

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
      off.forEach((f) => f());
    };
  }, [paras]);

  return (
    <div className="ground" aria-hidden="true">
      <canvas ref={ref} />
      <canvas ref={lensRef} className="lens" />
      <div className="monument">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
          <path d="M50 0V100M0 50H100M0 0L100 100M100 0L0 100" />
        </svg>
        <span ref={bigRef}>变</span>
      </div>
    </div>
  );
}
