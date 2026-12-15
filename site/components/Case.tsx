"use client";

import { useEffect, useRef } from "react";
import { FOV, TypeCase } from "@/lib/case";
import { trays } from "@/lib/trays";
import { hands } from "@/lib/orbit";
import { casting, glyphs, held, mirrored, pressed, view, viewing } from "@/lib/cast";

// The page: a type case holding one sort for every glyph of the font, in three trays. It opens
// looking straight down on raw metal, and a fire spreading from the middle casts every face in
// Byeonhwa's port of the first sample (scripts/case-font.ts) while the view comes down over the
// type. A run casts each sort anew the moment a worker draws its glyph, and the view sets off for
// the first sorts as the run starts and follows the casting. A sort pressed is held up out of the
// case, and a view chosen on the slip at the left puts any held sort back first, as does the
// about sheet, under which the case looks straight down. Without WebGL2 the case stays dark and
// the bench still works.

/** Paints a character white into a square of `size` pixels, centred on its ink, at the size
 * type is set in the atlas. */
function paintText(ctx: CanvasRenderingContext2D, size: number, ch: string) {
  ctx.font = `${Math.round(size * 0.8)}px "Byeonhwa Case"`;
  ctx.fillStyle = "#fff";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const m = ctx.measureText(ch);
  ctx.translate(size / 2, size / 2);
  ctx.fillText(ch, (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
}

/** Paints a glyph's outline (1000 units an em, y up) the same way. */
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
  ctx.scale(k, -k);
  ctx.translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
  ctx.beginPath();
  for (const ring of contours) {
    ring.forEach(([x, y], j) => (j ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  ctx.fill();
}

export default function Case({ order }: { order: string[] }) {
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
    tc.onView = (v) => viewing.send(v);
    let holding: string | null = null;
    const slotOf = new Map(order.map((k, i) => [k, i]));
    // a Japanese form is set from its private-use code point in the case's own font
    const ja = new Map(order.filter((k) => k.startsWith("ja:")).map((k, i) => [k, String.fromCharCode(0xe000 + i)]));
    let gone = false;
    let painted = false;
    const early: { slot: number; contours: number[][][] }[] = []; // glyphs cast before the case's own faces are in

    tc.set(trays(order));
    const fit = () => tc.resize(box.clientWidth, box.clientHeight, Math.min(2, devicePixelRatio || 1));
    fit();
    tc.arrive();
    (async () => {
      let own = false;
      try {
        own = (await document.fonts.load(`64px "Byeonhwa Case"`, "永")).length > 0;
      } catch {}
      if (gone) return;
      // without the case's font a Japanese form is set as its plain character
      await tc.paint(
        order.map((_, i) => i),
        (ctx, slot, size) => paintText(ctx, size, (own && ja.get(order[slot])) || order[slot].replace(/^ja:/, "")),
      );
      if (gone) return;
      painted = true;
      tc.intro();
      for (const e of early.splice(0)) tc.cast(e.slot, (ctx, _, size) => paintOutline(ctx, size, e.contours));
    })();

    const ro = new ResizeObserver(fit);
    ro.observe(box);
    const unHands = hands(cv, tc.orbit, () => FOV, {
      // a press on the held sort, or off the type, puts it back
      tap(nx, ny) {
        const s = tc.slotAt(nx, ny);
        const key = s < 0 ? null : order[s];
        held.send(key === holding ? null : key);
      },
      hover: (nx, ny) => tc.point(nx, ny),
      moved: () => tc.wake(),
    });
    const unGlyphs = glyphs.on(({ key, contours }) => {
      const slot = slotOf.get(key);
      if (slot === undefined) return;
      if (!painted) early.push({ slot, contours });
      else tc.cast(slot, (ctx, _, size) => paintOutline(ctx, size, contours));
    });
    const unCasting = casting.on((on) => {
      tc.follow = on;
      // a new run drops what the last one still had waiting
      if (on) {
        early.length = 0;
        // a run draws the slots in order, each worker a batch, so it casts about these first
        tc.newRun(Array.from({ length: Math.min(96, order.length) }, (_, i) => i));
      } else tc.finish();
    });
    const unHeld = held.on((key) => {
      holding = key;
      tc.hold(key === null ? null : (slotOf.get(key) ?? null));
    });
    const unView = view.on((v) => {
      if (holding) held.send(null);
      tc.choose(v);
    });
    const unMirrored = mirrored.on((on) => tc.mirror(on));
    const unPressed = pressed.on((on) => {
      if (on && holding) held.send(null);
      tc.press(on);
    });
    return () => {
      gone = true;
      ro.disconnect();
      unHands();
      unGlyphs();
      unCasting();
      unHeld();
      unView();
      unMirrored();
      unPressed();
      tc.destroy();
    };
  }, [order]);

  return (
    <section className="case" aria-label={`A type case of ${order.length.toLocaleString("en")} sorts, one for every glyph of the font`}>
      <canvas ref={ref} tabIndex={0} aria-label="The type case. Drag to slide it, drag with the right button or Shift to turn it, pinch or scroll to come nearer, and press a sort to hold it up. The keys 1 to 4 choose a view, and Command K lists every control." />
    </section>
  );
}
