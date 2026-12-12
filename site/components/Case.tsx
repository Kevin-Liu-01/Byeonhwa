"use client";

import { useEffect, useRef } from "react";
import { atlas, BLANK, SLOTS, TypeCase, type Sort, type Tray } from "@/lib/case";
import { onCast } from "@/lib/cast";

// The first screen: a case of metal type, the page's own paragraphs set as a forme in
// Byeonhwa's port of the chosen typeface. The forme is set as vertical type, mirrored as type
// is cast, so its columns run left to right and each column top to bottom. Each paragraph opens
// a new column after one blank quad. The sorts of each paragraph's first claim stand raised.
// Picking another input under the poster recasts the faces in its port. While the converter
// runs, each sort is cast anew from its glyph the moment a worker draws it, and the font the
// converter writes at the end becomes the case's face. Without WebGL2 the case stays dark.

const QUAD = -0.34; // a blank quad stands lower than type, so it never prints
const RAISED = 0.46;
const RISE_DELAY = 360; // ms the claims stand flush once cast, before they rise
const RISE_STAGGER = 55; // ms between one raised sort and the next
// the claim in each paragraph that stands raised
const CLAIMS = ["规则变成形状", "決まりを形に変える", "규칙을 모양으로 바꾸는"];
// the forme's size in sorts; `lead` columns of text stand before the first paragraph's, and
// `dz` moves the forme back, so the claims stand across the middle of the view
const GRID = { wide: { cols: 27, rows: 23, lead: 9, dz: -3 }, tall: { cols: 15, rows: 23, lead: 5, dz: -2 } };

type Cell = { ch: string; raised: boolean };

/** One paragraph in columns of `rows` sorts, opening with a quad; its claim is raised when asked. */
function columns(text: string, rows: number, raise: boolean): Cell[][] {
  const claim = CLAIMS.find((c) => text.includes(c)) ?? "";
  const at = raise && claim ? text.indexOf(claim) : -1;
  const out: Cell[][] = [];
  let col: Cell[] = [{ ch: " ", raised: false }];
  [...text].forEach((ch, i) => {
    col.push({ ch, raised: at >= 0 && i >= at && i < at + claim.length && ch !== " " });
    if (col.length === rows) {
      out.push(col);
      col = [];
    }
  });
  if (col.length) {
    while (col.length < rows) col.push({ ch: " ", raised: false });
    out.push(col);
  }
  return out;
}

/** The forme: the paragraphs in turn, set three times over, cut to `cols` columns that start
 * `lead` columns before the second setting. Only the second setting's claims are raised. */
function forme(paras: string[], cols: number, rows: number, lead: number): Cell[][] {
  const sets = [0, 1, 2].map((k) => paras.flatMap((p) => columns(p, rows, k === 1)));
  const start = Math.max(0, sets[0].length - lead);
  return sets.flat().slice(start, start + cols);
}

/** Every character of the paragraphs, each with its own atlas slot. */
function slots(paras: string[]) {
  const chars = [...new Set([...paras.join("")].filter((c) => c.trim()))].slice(0, SLOTS);
  return { chars, slot: new Map(chars.map((c, i) => [c, i])) };
}

function lay(paras: string[], slot: Map<string, number>, tall: boolean): { sorts: Sort[]; tray: Tray } {
  const { cols, rows, lead, dz } = GRID[tall ? "tall" : "wide"];
  let r = 7;
  const rand = () => (r = (r * 16807) % 2147483647) / 2147483647;
  const sorts: Sort[] = [];
  forme(paras, cols, rows, lead).forEach((col, j) =>
    col.forEach((c, i) => {
      const blank = !c.ch.trim();
      sorts.push({
        x: j - (cols - 1) / 2,
        z: i - (rows - 1) / 2 + dz,
        slot: blank ? BLANK : (slot.get(c.ch) ?? BLANK),
        top: blank ? QUAD : c.raised ? RAISED : 0,
        seed: rand(),
      });
    }),
  );
  return { sorts, tray: { x0: -cols / 2, x1: cols / 2, z0: -rows / 2 + dz, z1: rows / 2 + dz } };
}

const portOf = () => `"Port ${document.documentElement.dataset.input ?? ""}"`;

/** Paints a glyph's outline (1000 units an em, y up) white and mirrored into a square of
 * `size` pixels, centred on its ink and at the size the atlas sets its characters. */
function paintOutline(ctx: CanvasRenderingContext2D, size: number, contours: number[][][]) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const ring of contours)
    for (const [x, y] of ring) {
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  if (!isFinite(x0)) return;
  const k = (size * 0.8) / 1000;
  ctx.fillStyle = "#fff";
  ctx.translate(size / 2, size / 2);
  ctx.scale(-k, -k);
  ctx.translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  ctx.beginPath();
  for (const ring of contours) {
    ring.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  ctx.fill();
}

export default function Case({ paras }: { paras: string[] }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current!;
    const box = cv.parentElement!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let tc: TypeCase;
    try {
      tc = new TypeCase(cv, reduced);
    } catch {
      return;
    }
    tc.onFirst = () => box.setAttribute("data-ready", "");
    const { chars, slot } = slots(paras);
    let tall = box.clientWidth < box.clientHeight;
    let family = "";
    let cast = false;
    let gone = false;
    let poured = 0; // sorts cast from a run's glyphs since the converter last wrote a font

    // the raised sorts stand flush until the first cast, then rise
    const first = lay(paras, slot, tall);
    tc.set(first.sorts, first.tray, first.sorts.map((s) => Math.min(0, s.top)));

    /** Casts the faces in `fam` once it has loaded; the first cast raises the claims. A
     * `quiet` face lands without a wave, as the font a run has already cast sort by sort. */
    const castIn = async (fam: string, quiet = false) => {
      if (fam === family) return;
      family = fam;
      try {
        await document.fonts.load(`64px ${fam}`, chars.join(""));
      } catch {}
      if (gone || family !== fam) return;
      tc.recast(atlas(chars, fam), !cast || quiet);
      if (!cast) tc.settle(RISE_STAGGER, RISE_DELAY);
      cast = true;
    };

    const fit = () => {
      const now = box.clientWidth < box.clientHeight;
      tc.resize(box.clientWidth, box.clientHeight, Math.min(2, devicePixelRatio || 1));
      if (now === tall) return;
      tall = now;
      const next = lay(paras, slot, tall);
      tc.set(next.sorts, next.tray, cast ? undefined : next.sorts.map((s) => Math.min(0, s.top)));
    };
    fit();
    castIn(portOf());

    const ro = new ResizeObserver(fit);
    ro.observe(box);
    const io = new IntersectionObserver(([e]) => {
      tc.visible = e.isIntersecting;
      if (e.isIntersecting) tc.wake();
    });
    io.observe(box);
    const move = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      tc.point((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.pointerType === "mouse");
    };
    const leave = () => tc.point(null);
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerleave", leave);
    // an input picked under the poster sets data-input, and with it the port to cast in
    const mo = new MutationObserver(() => castIn(portOf()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-input"] });
    // the converter names the font it has just written; any character it lacks falls back to
    // the input's port
    const mine = (e: Event) => {
      const fam = (e as CustomEvent<string>).detail;
      if (fam) castIn(`"${fam}", ${portOf()}`, poured > 0);
      poured = 0;
    };
    addEventListener("byeonhwa:face", mine);
    // a run's glyphs, each cast into its sorts as it is drawn; a Japanese form keys as "ja:"
    // and the case sets the shared form
    const unCast = onCast(({ key, contours }) => {
      const at = key.startsWith("ja:") ? undefined : slot.get(key);
      if (at === undefined) return;
      tc.castSlot(at, (ctx, size) => paintOutline(ctx, size, contours));
      poured++;
    });
    return () => {
      unCast();
      gone = true;
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
      removeEventListener("byeonhwa:face", mine);
      tc.destroy();
    };
  }, [paras]);

  return (
    <section className="case" aria-label="A case of metal type, set with the page's paragraphs">
      <canvas ref={ref} aria-hidden="true" />
      <div className="unseen">
        {paras.map((p, i) => (
          <p key={i} lang={["zh-Hans", "ja", "ko"][i]}>
            {p}
          </p>
        ))}
      </div>
    </section>
  );
}
