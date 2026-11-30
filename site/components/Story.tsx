"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BUCKETS, buildAtlas, countAt, layout, placeAt, zoomAt, type Atlas, type CloudData, type Layout } from "./cloud";

// The scroll story. A Latin line comes apart into its strokes and they become 永; then 永
// multiplies into a cloud of Utsushi's own glyphs, wave by wave of scripts, that grows
// until it dissolves into the page. Each glyph on a stage is held as Utsushi strokes: N
// points along a median with the drawn width at each. Between stages, links carry each
// stroke into the next stage's stroke; while a stage holds, the glyph's own drawn outline
// shows. All of it comes from port/story.py. Native scroll drives it: nothing is captured.

type Rec = { p: number[]; c: number };
type Glyph = { d: string; a: number; s: Rec[] };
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
};
type Input = { id: string; name: string; numbers: string };
// the first input's captions and finale rows, set in the server HTML before the strokes load
export type StoryText = { captions: string[]; finale: Pick<Row, "name" | "note" | "status">[] };

const N = 16;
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
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

type Pts = { x: Float32Array; y: Float32Array; w: Float32Array; c: number; cx: number; cy: number };

function strokeAt(data: Data, st: Stage, ii: number, k: number, rev = false): Pts {
  const [gid, X, Y, K] = st.inst[ii];
  const r = data.glyphs[gid].s[k];
  const o = st.off?.[ii]?.[k] ?? [0, 0];
  const x = new Float32Array(N), y = new Float32Array(N), w = new Float32Array(N);
  let cx = 0, cy = 0;
  for (let j = 0; j < N; j++) {
    const s = rev ? N - 1 - j : j;
    x[j] = X + r.p[3 * s] * K + o[0];
    y[j] = Y + r.p[3 * s + 1] * K + o[1];
    w[j] = r.p[3 * s + 2] * K;
    cx += x[j];
    cy += y[j];
  }
  return { x, y, w, c: r.c, cx: cx / N, cy: cy / N };
}

function collapsed(p: Pts): Pts {
  return { x: new Float32Array(N).fill(p.cx), y: new Float32Array(N).fill(p.cy), w: new Float32Array(N), c: p.c, cx: p.cx, cy: p.cy };
}

// a stroke as a filled ribbon: both edges, round ends; a closed stroke as a ring
function ribbon(ctx: CanvasRenderingContext2D, x: ArrayLike<number>, y: ArrayLike<number>, w: ArrayLike<number>, closed: boolean) {
  const n = x.length;
  const nx = new Float32Array(n), ny = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const a = closed ? (j - 1 + n - 1) % (n - 1) : Math.max(0, j - 1);
    const b = closed ? (j + 1) % (n - 1) : Math.min(n - 1, j + 1);
    let tx = x[b] - x[a], ty = y[b] - y[a];
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    nx[j] = -ty;
    ny[j] = tx;
  }
  ctx.beginPath();
  if (closed) {
    for (let j = 0; j < n; j++) {
      const px = x[j] + nx[j] * w[j] / 2, py = y[j] + ny[j] * w[j] / 2;
      j ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.closePath();
    for (let j = n - 1; j >= 0; j--) {
      const px = x[j] - nx[j] * w[j] / 2, py = y[j] - ny[j] * w[j] / 2;
      j === n - 1 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill("evenodd");
    return;
  }
  for (let j = 0; j < n; j++) {
    const px = x[j] + nx[j] * w[j] / 2, py = y[j] + ny[j] * w[j] / 2;
    j ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  const e = n - 1, ae = Math.atan2(ny[e], nx[e]);
  if (w[e] > 0.5) ctx.arc(x[e], y[e], w[e] / 2, ae, ae - Math.PI, true);
  for (let j = n - 1; j >= 0; j--) ctx.lineTo(x[j] - nx[j] * w[j] / 2, y[j] - ny[j] * w[j] / 2);
  const as = Math.atan2(ny[0], nx[0]);
  if (w[0] > 0.5) ctx.arc(x[0], y[0], w[0] / 2, as + Math.PI, as, true);
  ctx.closePath();
  ctx.fill();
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

function drawRest(ctx: CanvasRenderingContext2D, data: Data, st: Stage) {
  if (st.off) {
    st.inst.forEach((_, ii) =>
      data.glyphs[st.inst[ii][0]].s.forEach((_, k) => {
        const p = strokeAt(data, st, ii, k);
        ribbon(ctx, p.x, p.y, p.w, !!p.c);
      }),
    );
    return;
  }
  for (const [gid, X, Y, K] of st.inst) {
    ctx.save();
    ctx.translate(X, Y);
    ctx.scale(K, K);
    ctx.fill(outline(data.glyphs[gid].d), "evenodd");
    ctx.restore();
  }
}

function drawMorph(ctx: CanvasRenderingContext2D, data: Data, A: Stage, B: Stage, t: number, W: number, ink: string, cut: string) {
  const x = new Float32Array(N), y = new Float32Array(N), w = new Float32Array(N);
  const borrow = B.key === "yong"; // the strokes 永 borrows travel in red and settle to ink
  const alpha = ctx.globalAlpha;
  for (const [ia, ka, ib, kb, rev] of B.link ?? []) {
    const a = ia >= 0 ? strokeAt(data, A, ia, ka) : null;
    const b = ib >= 0 ? strokeAt(data, B, ib, kb, !!rev) : null;
    const s = a ?? collapsed(b!), d = b ?? collapsed(a!);
    const lead = (b ?? a)!.cx / W; // strokes leave left to right
    const tl = ease(clamp((t - 0.3 * lead) / 0.7));
    const dx = d.cx - s.cx, dy = d.cy - s.cy;
    const lift = Math.sin(Math.PI * tl) * 0.18; // a curved path, not a straight slide
    for (let j = 0; j < N; j++) {
      x[j] = s.x[j] + (d.x[j] - s.x[j]) * tl - dy * lift;
      y[j] = s.y[j] + (d.y[j] - s.y[j]) * tl + dx * lift;
      w[j] = s.w[j] + (d.w[j] - s.w[j]) * tl;
    }
    ctx.fillStyle = borrow && a && b ? (tl > 0.02 && tl < 0.9 ? cut : ink) : ink;
    ctx.globalAlpha = alpha * (b ? 1 : 1 - tl); // a stroke with nowhere to go fades as it shrinks
    ribbon(ctx, x, y, w, tl < 0.5 ? !!s.c : !!d.c);
  }
  ctx.globalAlpha = alpha;
  ctx.fillStyle = ink;
}

type View = { k: number; ox: number; oy: number; dpr: number; cw: number; ch: number };

// the cloud: 永 at the centre as its stage drew it, every other glyph budding from its
// nearest elder; small glyphs come from the sprite atlases, large ones are filled paths
function drawCloud(ctx: CanvasRenderingContext2D, data: Data, L: Layout, atlases: Atlas[], lay: "wide" | "narrow", v: number, f: number, view: View) {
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
    ctx.globalAlpha = a;
    const atlas = S <= 96 ? atlases.find((A) => A.B >= S) : undefined;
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
      ctx.fill(outline(g.d), "evenodd");
      reset = false;
    }
  }
  ctx.globalAlpha = 1;
}

function vis(i: number, at: { a: number; b: number; t: number }) {
  if (at.a === at.b) return at.a === i ? 1 : 0;
  if (at.a === i) return clamp(1 - (at.t - 0.25) / 0.25);
  if (at.b === i) return clamp((at.t - 0.5) / 0.25);
  return 0;
}

type First = { n: number; caption: string; wide: { inst: Inst[]; glyphs: Record<string, string> }; narrow: { inst: Inst[]; glyphs: Record<string, string> } };

function FirstPaint({ first, lay }: { first: First; lay: "wide" | "narrow" }) {
  const [W, H] = BOX[lay];
  return (
    <svg className={`first ${lay}`} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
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
    let raf = 0, live = false, last = "", ink = "", ink2 = "", cut = "";
    // the cloud's sprites are drawn in idle time, smallest first; until one is ready its
    // glyphs are filled paths
    let atlases: Atlas[] = [];
    let idle = 0;
    const w = window as unknown as { requestIdleCallback?: (f: () => void) => number; cancelIdleCallback?: (h: number) => void };
    const later = (f: () => void) => (w.requestIdleCallback ? w.requestIdleCallback(f) : globalThis.setTimeout(f, 60) as unknown as number);
    const unlater = (h: number) => (w.cancelIdleCallback ? w.cancelIdleCallback(h) : globalThis.clearTimeout(h));
    const sprites = () => {
      unlater(idle);
      atlases = [];
      const todo = [...BUCKETS];
      const next = () => {
        const B = todo.shift();
        if (B === undefined) return;
        atlases = [...atlases, buildAtlas(data.cloud, B, ink, outline)].sort((p, q) => p.B - q.B);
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
      const key = `${cw}x${ch}|${lay}|${ink}|${atlases.length}|` + (cl.on ? `c${cl.v.toFixed(5)}|${cl.f.toFixed(4)}` : `s${at.a}|${at.b}|${at.t.toFixed(4)}`);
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
      ctx.fillStyle = ink;
      const A = stages[at.a], B = stages[at.b];
      if (cl.on) {
        drawCloud(ctx, data, L, atlases, lay, cl.v, cl.f, { k, ox: (cw - W * k) / 2, oy: (ch - H * k) / 2, dpr, cw, ch });
        ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (cw - W * k) / 2, dpr * (ch - H * k) / 2);
      } else if (at.a === at.b) drawRest(ctx, data, A);
      else {
        // the held outline dissolves into strokes as the move starts, and back as it ends
        const fin = at.t < 0.07 && !A.off ? 1 - at.t / 0.07 : 0;
        const fout = at.t > 0.93 && !B.off ? (at.t - 0.93) / 0.07 : 0;
        if (fin) {
          ctx.globalAlpha = fin;
          drawRest(ctx, data, A);
        }
        if (fout) {
          ctx.globalAlpha = fout;
          drawRest(ctx, data, B);
        }
        ctx.globalAlpha = 1 - Math.max(fin, fout);
        drawMorph(ctx, data, A, B, at.t, W, ink, cut);
        ctx.globalAlpha = 1;
      }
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
      dark.removeEventListener("change", theme);
    };
  }, [data, reduced]);

  const caps = data?.captions ?? text.captions;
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
                {c}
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

// ---- reduced motion: a designed still for each stage --------------------------------------

function ribbonD(p: Pts) {
  const n = N, nx: number[] = [], ny: number[] = [];
  for (let j = 0; j < n; j++) {
    const a = Math.max(0, j - 1), b = Math.min(n - 1, j + 1);
    let tx = p.x[b] - p.x[a], ty = p.y[b] - p.y[a];
    const l = Math.hypot(tx, ty) || 1;
    tx /= l;
    ty /= l;
    nx.push(-ty);
    ny.push(tx);
  }
  const L = Array.from({ length: n }, (_, j) => `${(p.x[j] + nx[j] * p.w[j] / 2).toFixed(1)} ${(p.y[j] + ny[j] * p.w[j] / 2).toFixed(1)}`);
  const R = Array.from({ length: n }, (_, j) => `${(p.x[j] - nx[j] * p.w[j] / 2).toFixed(1)} ${(p.y[j] - ny[j] * p.w[j] / 2).toFixed(1)}`).reverse();
  return `M${L.join("L")}L${R.join("L")}Z`;
}

function StageSvg({ data, st, lay }: { data: Data; st: Stage; lay: "wide" | "narrow" }) {
  const [W, H] = BOX[lay];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`still-svg ${lay}`} role="img" aria-label={st.key}>
      {st.off
        ? st.inst.flatMap((_, ii) => data.glyphs[st.inst[ii][0]].s.map((_, k) => <path key={`${ii}-${k}`} d={ribbonD(strokeAt(data, st, ii, k))} />))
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
          <p>{data.captions[i]}</p>
        </li>
      ))}
      <li key="cloud">
        <CloudStill data={data} lay="wide" />
        <CloudStill data={data} lay="narrow" />
        <p>{data.cloud.waves.map((w) => w.caption).join(" ")}</p>
      </li>
    </ol>
  );
}

// ---- the finale: hello in every script ------------------------------------------------------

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
            <span className="row-note">{r.note}</span>
            {data && r.inst?.length && r.width ? (
              <svg viewBox={`${-r.width / 2 - 20} -950 ${r.width + 40} 1300`} className="row-word" role="img" aria-label={r.name}>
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
        <a href="/convert">Port your own font</a>
      </p>
    </section>
  );
}
