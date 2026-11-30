"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BUCKETS, buildAtlas, countAt, layout, placeAt, redAt, zoomAt, type Atlas, type CloudData, type Layout } from "./cloud";
import { ease, K, move, Places, rest, warm, type Emit, type Rec } from "./morph";
import { Seal } from "./Seal";

// The scroll story. A Latin line comes apart into its strokes and they become 永; then 永
// multiplies into a cloud of Byeonhwa's own glyphs, wave by wave of scripts, that grows
// until it dissolves into the page. Each glyph on a stage is held as Byeonhwa strokes, each
// a piece of its drawn outline with the stroke's median. Between stages, links carry each
// stroke into the next stage's stroke (./morph); while a stage holds, the glyph's own drawn
// outline shows, and a move starts and ends on exactly that outline. All of it comes from
// port/story.py. Native scroll drives it: nothing is captured.

type Glyph = { d: string; a: number; s?: Rec[] };
type Inst = [string, number, number, number];
type Stage = {
  key: string;
  inst: Inst[];
  off: (number[][] | null)[] | null;
  labels: [string, number, number][];
  link: number[][] | null;
};
type Row = { name: string; status: string; note: string; inst: Inst[]; width: number; rtl: boolean };
type Data = {
  input: string;
  name: string;
  captions: string[];
  stages: { wide: Stage[]; narrow: Stage[] };
  glyphs: Record<string, Glyph>;
  finale: Row[];
  cloud: CloudData;
  thin: number; // the Latin's thinnest stroke, in its em: no stroke of a move gets thinner
  guides: Guides;
};
// the Latin's own guide lines in its em, y up: ascender, x-height and descender
type Guides = { asc: number; x: number; desc: number };
type Input = { id: string; name: string; numbers: string };
// the first input's captions and finale rows, set in the server HTML before the strokes load
export type StoryText = { captions: string[]; finale: Pick<Row, "name" | "note" | "status">[] };

const BOX = { wide: [1600, 900], narrow: [900, 1600] } as const;
const SEED = { wide: 600, narrow: 760 } as const; // 永's em on its stage, in box units
const FIRST_HOLD = 0.3; // screens of scroll
const HOLD = 0.55;
const MOVE = 1.15;
const SEED_HOLD = 0.45; // 永 alone, before it multiplies
const CLOUD = 5.2; // the cloud grows
export const FADE = 1.3; // the cloud dissolves while the finale rises over it

function stagesEnd(n: number) {
  return FIRST_HOLD + (n - 1) * MOVE + (n - 2) * HOLD + SEED_HOLD;
}

export function storyScreens(n: number) {
  return stagesEnd(n) + CLOUD + FADE;
}

function locate(u: number, n: number) {
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const hold = i === 0 ? FIRST_HOLD : i === n - 1 ? SEED_HOLD : HOLD;
    if (u < acc + hold || i === n - 1) return { a: i, b: i, t: 0 };
    acc += hold;
    if (u < acc + MOVE) return { a: i, b: i + 1, t: (u - acc) / MOVE };
    acc += MOVE;
  }
  return { a: n - 1, b: n - 1, t: 0 };
}

/** The cloud's scroll (0 to 1) and its dissolve (0 to 1) at story scroll u, in screens.
 * The dissolve starts as the last glyphs bud and is three quarters done when the finale's
 * heading reaches the middle of the screen, so the heading rises over a thinning cloud. */
function cloudAt(u: number, n: number) {
  const c = u - stagesEnd(n);
  return { v: clamp(c / CLOUD), f: clamp((c - CLOUD + 0.55) / 1.15), on: c >= 0 };
}

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** A stroke's polygon onto the canvas, in the colour between ink and cut its red asks for. */
function painter(ctx: CanvasRenderingContext2D, ink: string, cut: string): Emit {
  const mix = mixer(ctx, ink, cut);
  return (px, py, alpha, red) => {
    if (alpha <= 0.002) return;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = mix(red);
    ctx.beginPath();
    ctx.moveTo(px[0], py[0]);
    for (let i = 1; i < K; i++) ctx.lineTo(px[i], py[i]);
    ctx.closePath();
    ctx.fill();
  };
}

function mixer(ctx: CanvasRenderingContext2D, ink: string, cut: string) {
  const rgb = (c: string) => {
    ctx.fillStyle = c;
    const h = String(ctx.fillStyle);
    return h.startsWith("#") ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : null;
  };
  const a = rgb(ink), b = rgb(cut);
  ctx.fillStyle = ink; // a held outline is drawn in ink
  return (t: number) => {
    if (t <= 0.004 || !a || !b) return t > 0.5 ? cut : ink;
    if (t >= 0.996) return cut;
    return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(",")})`;
  };
}

const paths = new Map<string, Path2D>();
function outline(d: string) {
  let p = paths.get(d);
  if (!p) {
    p = new Path2D(d);
    paths.set(d, p);
  }
  return p;
}

// ---- the copybook ground ------------------------------------------------------------------
// The Latin line sits on a band of the panel colour from its baseline to its x-height, as a
// copybook rules it, edge to edge. As 永 forms, the band closes into 永's em box, cut in
// four by the site's gap: the practice square a character is copied into. In the cloud the
// square shrinks with 永 and fades as the first wave buds.

type Box = [number, number, number, number]; // left, top, right, bottom

/** One band per line of the Latin, from its x-height to its baseline. */
function bands(st: Stage, g: Guides, left: number, right: number): Box[] {
  const rows = new Map<number, number>();
  for (const [, , Y, Kk] of st.inst) rows.set(Y, Kk);
  return [...rows].map(([Y, Kk]): Box => [left, Y - g.x * Kk, right, Y]);
}

/** 永's em box: the ideographic box, 880 above the baseline and 120 below. */
function cell(st: Stage): Box {
  const [, X, Y, Kk] = st.inst[0];
  return [X, Y - 880 * Kk, X + 1000 * Kk, Y + 120 * Kk];
}

const lerpBox = (a: Box, b: Box, e: number): Box => [0, 1, 2, 3].map((i) => a[i] + (b[i] - a[i]) * e) as Box;

/** A box filled in quarters, `gap` apart through its middle. */
function quarters(ctx: CanvasRenderingContext2D, [l, t, r, b]: Box, gap: number) {
  if (gap <= 0.01) return ctx.fillRect(l, t, r - l, b - t);
  const mx = (l + r) / 2, my = (t + b) / 2, h = gap / 2;
  ctx.fillRect(l, t, mx - h - l, my - h - t);
  ctx.fillRect(mx + h, t, r - mx - h, my - h - t);
  ctx.fillRect(l, my + h, mx - h - l, b - my - h);
  ctx.fillRect(mx + h, my + h, r - mx - h, b - my - h);
}

function QuarterRects({ box: [l, t, r, b], gap, className }: { box: Box; gap: number; className: string }) {
  const mx = (l + r) / 2, my = (t + b) / 2, h = gap / 2;
  const q: Box[] = [[l, t, mx - h, my - h], [mx + h, t, r, my - h], [l, my + h, mx - h, b], [mx + h, my + h, r, b]];
  return (
    <>
      {q.map(([x0, y0, x1, y1], i) => (
        <rect key={i} className={className} x={x0} y={y0} width={x1 - x0} height={y1 - y0} />
      ))}
    </>
  );
}

function drawRest(ctx: CanvasRenderingContext2D, data: Data, P: Places, st: Stage, paint: Emit) {
  if (st.off) return rest(P, st, data.glyphs, paint); // the measured strokes, pulled apart
  for (const [gid, X, Y, K] of st.inst) {
    ctx.save();
    ctx.translate(X, Y);
    ctx.scale(K, K);
    ctx.fill(outline(data.glyphs[gid].d), "evenodd");
    ctx.restore();
  }
}

type View = { k: number; ox: number; oy: number; dpr: number; cw: number; ch: number };

// the cloud: 永 at the centre as its stage drew it, every other glyph budding from its
// nearest elder; small glyphs come from the sprite atlases, large ones are filled paths
function drawCloud(ctx: CanvasRenderingContext2D, data: Data, L: Layout, atlases: Atlas[], reds: Atlas[], lay: "wide" | "narrow", v: number, f: number, view: View, ink: string, cut: string) {
  const [W, H] = BOX[lay];
  const E = SEED[lay];
  const z = zoomAt(L, v) * (1 + 0.35 * f); // it keeps growing as it dissolves
  const cx = W / 2, cy = H / 2 - f * 0.25 * H; // and drifts up with the page
  const { k, ox, oy, dpr, cw, ch } = view;
  const [, , , a0] = placeAt(L, 0, v, f);
  if (a0 > 0.004) {
    ctx.globalAlpha = a0;
    const seed = data.stages[lay][data.stages[lay].length - 1];
    for (const [gid, X, Y, K] of seed.inst) {
      const sc = dpr * k * z * K;
      ctx.setTransform(sc, 0, 0, sc, dpr * (ox + k * (cx + z * (X - W / 2))), dpr * (oy + k * (cy + z * (Y - H / 2))));
      ctx.fill(outline(data.glyphs[gid].d), "evenodd");
    }
  }
  const em = dpr * k * E * z;
  const right = cw * dpr, bottom = ch * dpr;
  let reset = false;
  for (let i = 1; i < L.n && L.birth[i] < v; i++) {
    const [x, y, s, a] = placeAt(L, i, v, f);
    if (a <= 0.004) continue;
    const id = L.gid[i];
    const g = data.cloud.glyphs[id];
    if (!g) continue;
    const S = em * s;
    const dx = dpr * (ox + k * (cx + E * z * x)), dy = dpr * (oy + k * (cy + E * z * y));
    const half = S * 0.75;
    if (dx < -half || dy < -half || dx > right + half || dy > bottom + half) continue;
    // the glyphs of the wave whose caption shows are red, and settle to ink as the next comes
    const r = redAt(L, i, v);
    const stamp = (set: Atlas[], fill: string, alpha: number) => {
      ctx.globalAlpha = alpha;
      const atlas = S <= 96 ? set.find((A) => A.B >= S) : undefined;
      if (atlas) {
        if (!reset) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          reset = true;
        }
        const at = atlas.at.get(id)!;
        const size = (atlas.cell * S) / atlas.B;
        ctx.drawImage(atlas.canvas, (at % atlas.cols) * atlas.cell, Math.floor(at / atlas.cols) * atlas.cell, atlas.cell, atlas.cell, dx - size / 2, dy - size / 2, size, size);
      } else {
        const sc = S / 1000;
        ctx.setTransform(sc, 0, 0, sc, dx - ((g.b[0] + g.b[2]) / 2) * sc, dy - ((g.b[1] + g.b[3]) / 2) * sc);
        ctx.fillStyle = fill;
        ctx.fill(outline(g.d), "evenodd");
        reset = false;
      }
    };
    if (r < 0.999) stamp(atlases, ink, a);
    if (r > 0.001) stamp(reds, cut, a * r);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = ink;
}

function vis(i: number, at: { a: number; b: number; t: number }) {
  if (at.a === at.b) return at.a === i ? 1 : 0;
  if (at.a === i) return clamp(1 - (at.t - 0.25) / 0.25);
  if (at.b === i) return clamp((at.t - 0.5) / 0.25);
  return 0;
}

type First = { n: number; caption: string; guides: Guides; wide: { inst: Inst[]; glyphs: Record<string, string> }; narrow: { inst: Inst[]; glyphs: Record<string, string> } };

function FirstPaint({ first, lay }: { first: First; lay: "wide" | "narrow" }) {
  const [W, H] = BOX[lay];
  return (
    <svg className={`first ${lay}`} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {bands({ inst: first[lay].inst } as Stage, first.guides, -4 * W, 5 * W).map(([l, tp, r, b], i) => (
        <rect key={`b${i}`} className="band" x={l} y={tp} width={r - l} height={b - tp} />
      ))}
      {first[lay].inst.map(([gid, X, Y, K], i) => (
        <path key={i} d={first[lay].glyphs[gid]} transform={`translate(${X} ${Y}) scale(${K})`} />
      ))}
    </svg>
  );
}

export default function Story({ inputs, first, text }: { inputs: Input[]; first: First; text: StoryText }) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const story = useRef<HTMLElement | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [input, setInput] = useState(inputs[0].id);
  const [reduced, setReduced] = useState(false);
  const cache = useRef(new Map<string, Data>());

  const load = useCallback(async (id: string) => {
    const hit = cache.current.get(id);
    if (hit) return setData(hit);
    const res = await fetch(`/story/${id}.json`);
    const d = (await res.json()) as Data;
    cache.current.set(id, d);
    setData(d);
  }, []);

  useEffect(() => {
    let saved = inputs[0].id;
    try {
      const s = localStorage.getItem("port-input");
      if (s && inputs.some((i) => i.id === s)) saved = s;
    } catch {}
    setInput(saved);
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    // the strokes load once the first screen is painted
    const go = () => load(saved);
    "requestIdleCallback" in window ? (window as unknown as { requestIdleCallback: (f: () => void) => void }).requestIdleCallback(go) : setTimeout(go, 200);
    return () => mq.removeEventListener("change", on);
  }, [inputs, load]);

  const pick = (id: string) => {
    setInput(id);
    document.documentElement.dataset.input = id;
    try {
      localStorage.setItem("port-input", id);
    } catch {}
    load(id);
  };

  // the drawing loop: runs only while the story is on screen, draws only when something moved
  useEffect(() => {
    if (!data || reduced) return;
    const el = stage.current!, cv = canvas.current!;
    story.current = el.parentElement;
    const ctx = cv.getContext("2d")!;
    const places = new Places(data.glyphs);
    let raf = 0, live = false, last = "", ink = "", ink2 = "", cut = "", panel = "";
    // the cloud's sprites are drawn in idle time, smallest first; until one is ready its
    // glyphs are filled paths
    let atlases: Atlas[] = [];
    let reds: Atlas[] = []; // the same sprites in the red a new wave buds in
    let idle = 0;
    const w = window as unknown as { requestIdleCallback?: (f: () => void) => number; cancelIdleCallback?: (h: number) => void };
    const later = (f: () => void) => (w.requestIdleCallback ? w.requestIdleCallback(f) : globalThis.setTimeout(f, 60) as unknown as number);
    const unlater = (h: number) => (w.cancelIdleCallback ? w.cancelIdleCallback(h) : globalThis.clearTimeout(h));
    // every stroke placed in idle time, so the first frame of a move does not wait on it
    const warming = later(() => (["wide", "narrow"] as const).forEach((lay) => warm(places, data.stages[lay], data.glyphs)));
    const sprites = () => {
      unlater(idle);
      atlases = [];
      reds = [];
      const todo = BUCKETS.flatMap((B) => [[B, 0], [B, 1]]);
      const next = () => {
        const job = todo.shift();
        if (!job) return;
        const [B, red] = job;
        if (red) reds = [...reds, buildAtlas(data.cloud, B, cut, outline)].sort((p, q) => p.B - q.B);
        else atlases = [...atlases, buildAtlas(data.cloud, B, ink, outline)].sort((p, q) => p.B - q.B);
        last = "";
        idle = later(next);
      };
      idle = later(next);
    };
    const layouts = new Map<string, Layout>();
    const layoutFor = (lay: "wide" | "narrow", aspect: number) => {
      const key = `${lay}|${aspect.toFixed(2)}`;
      let L = layouts.get(key);
      if (!L) {
        L = layout(data.cloud, lay, aspect);
        layouts.set(key, L);
      }
      return L;
    };
    const theme = () => {
      const cs = getComputedStyle(document.documentElement);
      ink = cs.getPropertyValue("--ink").trim();
      ink2 = cs.getPropertyValue("--ink-2").trim();
      cut = cs.getPropertyValue("--cut").trim();
      panel = cs.getPropertyValue("--panel").trim();
      last = "";
      sprites();
    };
    theme();
    const dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", theme);
    const caps = Array.from(el.querySelectorAll<HTMLElement>(".caption"));
    const latinFont = `"Latin ${data.input}"`;
    document.fonts.load(`80px ${latinFont}`).then(() => (last = ""));

    const frame = () => {
      raf = live ? requestAnimationFrame(frame) : 0;
      const cw = el.clientWidth, ch = el.clientHeight;
      const lay = cw / ch >= 1 ? "wide" : "narrow";
      const [W, H] = BOX[lay];
      const stages = data.stages[lay];
      const rect = story.current!.getBoundingClientRect();
      const u = Math.max(0, -rect.top) / innerHeight;
      const n = stages.length;
      const at = locate(u, n);
      const cl = cloudAt(u, n);
      const L = layoutFor(lay, cw / ch);
      const key = `${cw}x${ch}|${lay}|${ink}|${atlases.length}|${reds.length}|` + (cl.on ? `c${cl.v.toFixed(5)}|${cl.f.toFixed(4)}` : `s${at.a}|${at.b}|${at.t.toFixed(4)}`);
      if (key === last) return;
      last = key;
      const dpr = Math.min(2, devicePixelRatio || 1);
      if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
        cv.width = Math.round(cw * dpr);
        cv.height = Math.round(ch * dpr);
      }
      const k = Math.min(cw / W, ch / H);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (cw - W * k) / 2, dpr * (ch - H * k) / 2);
      const A = stages[at.a], B = stages[at.b];
      // the copybook ground: the Latin's band edge to edge, closing into 永's square
      const ox = (cw - W * k) / 2, oy = (ch - H * k) / 2;
      const left = -ox / k, right = (cw - ox) / k, gap = 4 / k;
      ctx.fillStyle = panel;
      const yong = stages[n - 1];
      if (cl.on) {
        const z = zoomAt(L, cl.v) * (1 + 0.35 * cl.f), cy = H / 2 - cl.f * 0.25 * H;
        const a = (1 - clamp(cl.v / 0.1)) * placeAt(L, 0, cl.v, cl.f)[3];
        if (a > 0.004) {
          const [l, tp, r, b] = cell(yong);
          ctx.globalAlpha = a;
          quarters(ctx, [W / 2 + z * (l - W / 2), cy + z * (tp - H / 2), W / 2 + z * (r - W / 2), cy + z * (b - H / 2)], gap * z);
        }
      } else if (B.key === "yong") {
        const e = at.a === at.b ? 1 : ease(at.t);
        for (const band of bands(A, data.guides, left, right)) quarters(ctx, lerpBox(band, cell(B), e), gap * e);
      } else for (const band of bands(A, data.guides, left, right)) ctx.fillRect(band[0], band[1], band[2] - band[0], band[3] - band[1]);
      ctx.globalAlpha = 1;
      ctx.fillStyle = ink;
      if (cl.on) {
        drawCloud(ctx, data, L, atlases, reds, lay, cl.v, cl.f, { k, ox, oy, dpr, cw, ch }, ink, cut);
        ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (cw - W * k) / 2, dpr * (ch - H * k) / 2);
      } else if (at.a === at.b) drawRest(ctx, data, places, A, painter(ctx, ink, cut));
      else move(places, A, B, at.t, W, painter(ctx, ink, cut), data.thin); // from one outline's strokes exactly onto the next
      ctx.globalAlpha = 1;
      ctx.fillStyle = ink;
      // labels: the measured strokes' names, then the letters 永 borrows from
      stages.forEach((st, i) => {
        const v = cl.on ? (i === n - 1 ? 1 - clamp(cl.v / 0.04) : 0) : vis(i, at);
        if (!v || !st.labels.length) return;
        ctx.globalAlpha = v;
        ctx.fillStyle = st.key === "yong" ? cut : ink2;
        ctx.font = st.key === "yong" ? `${lay === "wide" ? 64 : 80}px ${latinFont}` : `500 ${lay === "wide" ? 30 : 34}px "UI Sans", system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (const [text, lx, ly] of st.labels) ctx.fillText(text, lx, ly);
      });
      ctx.globalAlpha = 1;
      ctx.fillStyle = ink;
      const waves = L.anchors.length - 2; // captions after the stages' follow the cloud's waves
      caps.forEach((c, i) => {
        let o: number;
        if (i < n) o = cl.on ? (i === n - 1 ? 1 - clamp(cl.v / 0.04) : 0) : vis(i, at);
        else if (!cl.on) o = 0;
        else {
          const w = i - n, s0 = L.anchors[w][0], s1 = w === waves - 1 ? 1 : L.anchors[w + 1][0];
          o = clamp((cl.v - s0 - 0.01) / 0.03) * (w === waves - 1 ? 1 - clamp(cl.f / 0.25) : 1 - clamp((cl.v - s1 + 0.02) / 0.03));
        }
        c.style.opacity = String(o);
        c.style.transform = `translate3d(0, ${(1 - o) * 12}px, 0)`;
      });
      el.dataset.live = "1";
    };
    const io = new IntersectionObserver(([e]) => {
      live = e.isIntersecting;
      if (live && !raf) raf = requestAnimationFrame(frame);
    });
    io.observe(story.current!);
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
      unlater(idle);
      unlater(warming);
      dark.removeEventListener("change", theme);
    };
  }, [data, reduced]);

  const caps = data?.captions ?? text.captions;
  const marks = (i: number) => data?.cloud.waves[i - data.stages.wide.length]?.mark;
  const stageKey = (i: number) => (data ? data.stages.wide[i]?.key : STAGE_KEYS[i]);
  return (
    <>
      <section className="story" style={{ ["--screens" as string]: storyScreens(first.n) + 1 }}>
        <div className="stage" ref={stage}>
          <FirstPaint first={first} lay="wide" />
          <FirstPaint first={first} lay="narrow" />
          <canvas ref={canvas} className="ink" aria-hidden="true" />
          <div className="captions">
            {caps.map((c, i) => (
              <p key={i} className="caption" style={{ opacity: i === 0 ? 1 : 0 }}>
                {sealed(marked(c, marks(i)), hangul(marks(i)) ? "c" : stageKey(i) === "yong" ? "d" : null)}
              </p>
            ))}
          </div>
        </div>
      </section>
      {reduced && data ? <Stills data={data} /> : null}
      <Finale data={data} text={text} inputs={inputs} input={input} pick={pick} />
    </>
  );
}

/** The stages before the cloud, in order, for the captions the page draws before its data loads. */
const STAGE_KEYS = ["latin", "parts", "yong"];

/** Whether a wave brings Hangul in: its caption carries seal C, 변화, two syllables built from jamo.
 * The 永 stage's caption carries seal D, 永字八法: 永 holds every kind of stroke. */
const hangul = (marks: string[] | undefined) => !!marks?.includes("Hangul");

/** A caption that ends with a seal: its last word and the seal on one line, so the seal never
 * stands on a line alone. */
function sealed(nodes: ReactNode, id: "c" | "d" | null): ReactNode {
  if (!id) return nodes;
  const list = Array.isArray(nodes) ? [...nodes] : [nodes];
  const tail = list.pop();
  if (typeof tail !== "string") return [...list, tail, <Seal key="seal" id={id} className="caption-seal" />];
  const cut = tail.trimEnd().lastIndexOf(" ") + 1;
  return [
    ...list,
    tail.slice(0, cut),
    <span key="seal" className="keep">
      {tail.slice(cut)}
      <Seal id={id} className="caption-seal" />
    </span>,
  ];
}

/** A caption with the names of its wave's scripts set apart, to show in the red its glyphs bud in. */
function marked(text: string, marks: string[] | undefined): ReactNode {
  if (!marks?.length) return text;
  const out: ReactNode[] = [];
  let rest = text;
  marks.forEach((m, k) => {
    const i = rest.indexOf(m);
    if (i < 0) return;
    out.push(rest.slice(0, i), <span key={k} className="mark">{m}</span>);
    rest = rest.slice(i + m.length);
  });
  out.push(rest);
  return out;
}

// ---- reduced motion: a designed still for each stage --------------------------------------

function polyD(px: Float32Array, py: Float32Array) {
  let d = `M${px[0].toFixed(1)} ${py[0].toFixed(1)}`;
  for (let i = 1; i < K; i++) d += `L${px[i].toFixed(1)} ${py[i].toFixed(1)}`;
  return d + "Z";
}

function stageStrokes(data: Data, st: Stage) {
  const out: string[] = [];
  rest(new Places(data.glyphs), st, data.glyphs, (px, py) => out.push(polyD(px, py)));
  return out;
}

function StageSvg({ data, st, lay }: { data: Data; st: Stage; lay: "wide" | "narrow" }) {
  const [W, H] = BOX[lay];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`still-svg ${lay}`} role="img" aria-label={st.key}>
      {st.key === "yong" ? (
        <QuarterRects box={cell(st)} gap={8} className="band" />
      ) : (
        bands(st, data.guides, 0, W).map(([l, tp, r, b], i) => <rect key={`b${i}`} className="band" x={l} y={tp} width={r - l} height={b - tp} />)
      )}
      {st.off
        ? stageStrokes(data, st).map((d, i) => <path key={i} d={d} />)
        : st.inst.map(([gid, X, Y, K], i) => <path key={i} d={data.glyphs[gid].d} transform={`translate(${X} ${Y}) scale(${K})`} />)}
      {st.labels.map(([t, x, y], i) => (
        <text key={i} x={x} y={y} className={st.key === "yong" ? "still-letter" : "still-label"}>
          {t}
        </text>
      ))}
    </svg>
  );
}

// the cloud as it stands when every wave has joined: 永 at its centre, fading out at the edges
function CloudStill({ data, lay }: { data: Data; lay: "wide" | "narrow" }) {
  const [W, H] = BOX[lay];
  const E = SEED[lay];
  const L = useMemo(() => layout(data.cloud, lay, W / H), [data, lay, W, H]);
  const v = 0.84;
  const z = zoomAt(L, v);
  const ids = Object.keys(data.cloud.glyphs);
  const seed = data.stages[lay][data.stages[lay].length - 1];
  const uses = [];
  for (let i = 1; i < L.n && L.birth[i] < v - 0.04; i++) {
    const [x, y, s] = placeAt(L, i, v, 0);
    const g = data.cloud.glyphs[L.gid[i]];
    if (!g) continue;
    const sc = (E * z * s) / 1000;
    const px = W / 2 + E * z * x, py = H / 2 + E * z * y;
    if (px < -E * z || px > W + E * z || py < -E * z || py > H + E * z) continue;
    uses.push(
      <use key={i} href={`#cl-${lay}-${ids.indexOf(L.gid[i])}`} transform={`translate(${(px - ((g.b[0] + g.b[2]) / 2) * sc).toFixed(1)} ${(py - ((g.b[1] + g.b[3]) / 2) * sc).toFixed(1)}) scale(${sc.toFixed(4)})`} />,
    );
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`still-svg still-cloud ${lay}`} role="img" aria-label={data.cloud.waves.map((w) => w.key).join(", ")}>
      <defs>
        {ids.map((id, k) => (
          <path key={id} id={`cl-${lay}-${k}`} d={data.cloud.glyphs[id].d} />
        ))}
      </defs>
      {uses}
      {seed.inst.map(([gid, X, Y, K], i) => (
        <path key={`s${i}`} d={data.glyphs[gid].d} transform={`translate(${W / 2 + z * (X - W / 2)} ${H / 2 + z * (Y - H / 2)}) scale(${z * K})`} />
      ))}
    </svg>
  );
}

function Stills({ data }: { data: Data }) {
  return (
    <ol className="stills">
      {data.stages.wide.map((st, i) => (
        <li key={st.key}>
          <StageSvg data={data} st={st} lay="wide" />
          <StageSvg data={data} st={data.stages.narrow[i]} lay="narrow" />
          <p>{sealed(data.captions[i], st.key === "yong" ? "d" : null)}</p>
        </li>
      ))}
      <li key="cloud">
        <CloudStill data={data} lay="wide" />
        <CloudStill data={data} lay="narrow" />
        <p>
          {data.cloud.waves.map((w, k) => (
            <span key={k}>
              {k ? " " : ""}
              {sealed(w.caption, hangul(w.mark) ? "c" : null)}
            </span>
          ))}
        </p>
      </li>
    </ol>
  );
}

// ---- the finale: hello in every script ------------------------------------------------------

const CJK = /^P:[^:]+:(sc|tc|jp):/;
const LATIN = /^(L:|P:[^:]+:ns:)/; // the Latin's own letters, and Greek or Cyrillic drawn in its measures

/** A finale row's ruling: a square for each Chinese, Japanese or Korean glyph, in quarters,
 * as manuscript paper has; for a row in the Latin's own letters its x-height band, edge to
 * edge. Other scripts keep their own lines and get none. */
function Ruling({ inst, glyphs, guides }: { inst: Inst[]; glyphs: Record<string, Glyph>; guides: Guides }) {
  if (inst.every(([gid]) => CJK.test(gid))) {
    return (
      <>
        {inst.map(([gid, X, Y, Kk], i) => {
          const a = glyphs[gid].a * Kk, side = Math.min(a, 1000 * Kk) - 60, cx = X + a / 2, cy = Y - 380 * Kk;
          return <QuarterRects key={i} box={[cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2]} gap={40} className="band" />;
        })}
      </>
    );
  }
  if (!inst.every(([gid]) => LATIN.test(gid))) return null;
  const Y = inst[0][2];
  return <rect className="band" x={-50000} y={Y - guides.x} width={100000} height={guides.x} />;
}

function Finale({ data, text, inputs, input, pick }: { data: Data | null; text: StoryText; inputs: Input[]; input: string; pick: (id: string) => void }) {
  const rows: (Pick<Row, "name" | "note" | "status"> & Partial<Row>)[] = data?.finale ?? text.finale;
  return (
    <section className="finale" aria-label="Hello in every script" style={{ ["--fade" as string]: FADE }}>
      <h2>Hello in every script</h2>
      <div className="inputs" role="radiogroup" aria-label="Latin input">
        {inputs.map((i) => (
          <button
            key={i.id}
            type="button"
            role="radio"
            aria-checked={i.id === input}
            className="input"
            style={{ fontFamily: `"Latin ${i.id}", var(--sans)` }}
            onClick={() => pick(i.id)}
          >
            {i.name}
          </button>
        ))}
      </div>
      <p className="numbers mono">{inputs.find((i) => i.id === input)?.numbers}</p>
      <ul className="rows">
        {rows.map((r, i) => (
          <li key={i} className={`row ${r.status}`}>
            <span className="row-name">{r.name}</span>
            <span className="row-note">
              {r.status === "ported" ? <Seal id="a" className="stamp" /> : null}
              {r.note}
            </span>
            {data && r.inst?.length && r.width ? (
              <svg viewBox={`${-r.width / 2 - 20} -950 ${r.width + 40} 1300`} className="row-word" role="img" aria-label={r.name}>
                <Ruling inst={r.inst} glyphs={data.glyphs} guides={data.guides} />
                {r.inst.map(([gid, X, Y, K], j) => (
                  <path key={j} d={data.glyphs[gid].d} transform={`translate(${X} ${Y}) scale(${K})`} />
                ))}
              </svg>
            ) : (
              <span className="row-word" />
            )}
          </li>
        ))}
      </ul>
      <p className="more">
        <a className="cta" href="/convert">Port a Font</a>
      </p>
    </section>
  );
}
