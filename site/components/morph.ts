// The story's strokes in motion. Each stroke is a piece of its glyph's drawn outline
// (port/pieces.py): a median of N points and K outline samples, each tied to a place u
// along the median. A move carries the median from one stroke to the next and every
// sample with it, in the median's own frame, so each frame draws one whole stroke and the
// last frame of a move is the piece itself. Pure functions with no DOM: the page and the
// story build's check (port/check_morph.mjs) run the same code.

export const N = 24;
export const SIDE = 64; // as port/pieces.py's S and C
export const CAP = 24;
export const K = 2 * SIDE + 2 * CAP;

export type Rec = { m: number[]; o: number[]; c: number };
export type Inst = [string, number, number, number];
export type MoveStage = { key: string; inst: Inst[]; off: (number[][] | null)[] | null; link: number[][] | null };
export type StrokeGlyphs = Record<string, { s?: Rec[] }>;

/** A stroke placed on its stage, in stage units: its median, and each sample as the
 * place u on the median with its offsets a (along) and v (across) in the median's frame. */
export type Placed = {
  mx: Float32Array;
  my: Float32Array;
  u: Float32Array;
  a: Float32Array;
  v: Float32Array;
  x: Float32Array; // the samples themselves
  y: Float32Array;
  cx: number;
  cy: number;
  len: Float64Array; // the median's shape: each segment's length,
  turn: Float64Array; // and how far it has turned from the first segment, in radians
};

export const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** The median's direction at each point, read over two points each way, so the frame
 * turns smoothly round a sharp corner and a sample near it does not swing. */
function tangents(mx: Float32Array, my: Float32Array, tx: Float32Array, ty: Float32Array) {
  for (let j = 0; j < N; j++) {
    const a = Math.max(0, j - 2), b = Math.min(N - 1, j + 2);
    let x = mx[b] - mx[a], y = my[b] - my[a];
    const l = Math.hypot(x, y);
    if (l < 1e-9) {
      x = j > 0 ? tx[j - 1] : 1;
      y = j > 0 ? ty[j - 1] : 0;
    } else {
      x /= l;
      y /= l;
    }
    tx[j] = x;
    ty[j] = y;
  }
}

const F = new Float64Array(4);

/** The point at place u on a median and the unit tangent there, into F. */
function frame(mx: Float32Array, my: Float32Array, tx: Float32Array, ty: Float32Array, u: number) {
  const s = clamp(u) * (N - 1);
  const i = Math.min(N - 2, Math.floor(s)), f = s - i;
  F[0] = mx[i] + (mx[i + 1] - mx[i]) * f;
  F[1] = my[i] + (my[i + 1] - my[i]) * f;
  let x = tx[i] + (tx[i + 1] - tx[i]) * f, y = ty[i] + (ty[i + 1] - ty[i]) * f;
  const l = Math.hypot(x, y) || 1;
  F[2] = x / l;
  F[3] = y / l;
}

const TX = new Float32Array(N), TY = new Float32Array(N);

/** A median's own shape, free of where it is and which way it faces. */
function shape(mx: Float32Array, my: Float32Array) {
  const len = new Float64Array(N - 1), turn = new Float64Array(N - 1);
  let prev = 0, acc = 0;
  for (let j = 0; j < N - 1; j++) {
    const dx = mx[j + 1] - mx[j], dy = my[j + 1] - my[j];
    len[j] = Math.hypot(dx, dy);
    const a = len[j] > 1e-6 ? Math.atan2(dy, dx) : prev;
    if (j > 0) {
      let d = a - prev;
      d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
      acc += d;
    }
    turn[j] = acc;
    prev = a;
  }
  return { len, turn };
}

/** Stroke k of instance ii on a stage, in stage units. Reversed, it runs end to start:
 * its samples start SIDE + CAP later and u becomes 1 - u. */
export function place(r: Rec, inst: Inst, off: number[] | null | undefined, rev = false): Placed {
  if (r.m.length !== 2 * N || r.o.length !== 3 * K) throw new Error("a stroke record of another size than morph.ts reads");
  const [, X, Y, k] = inst;
  const ox = off?.[0] ?? 0, oy = off?.[1] ?? 0;
  const mx = new Float32Array(N), my = new Float32Array(N);
  let cx = 0, cy = 0;
  for (let j = 0; j < N; j++) {
    const s = rev ? N - 1 - j : j;
    mx[j] = X + r.m[2 * s] * k + ox;
    my[j] = Y + r.m[2 * s + 1] * k + oy;
    cx += mx[j];
    cy += my[j];
  }
  tangents(mx, my, TX, TY);
  const u = new Float32Array(K), a = new Float32Array(K), v = new Float32Array(K);
  const x = new Float32Array(K), y = new Float32Array(K);
  for (let i = 0; i < K; i++) {
    const s = rev ? (i + SIDE + CAP) % K : i;
    x[i] = X + r.o[3 * s] * k + ox;
    y[i] = Y + r.o[3 * s + 1] * k + oy;
    u[i] = rev ? 1 - r.o[3 * s + 2] / 1000 : r.o[3 * s + 2] / 1000;
    frame(mx, my, TX, TY, u[i]);
    const dx = x[i] - F[0], dy = y[i] - F[1];
    a[i] = dx * F[2] + dy * F[3];
    v[i] = -dx * F[3] + dy * F[2];
  }
  return { mx, my, u, a, v, x, y, cx: cx / N, cy: cy / N, ...shape(mx, my) };
}

const MX = new Float32Array(N), MY = new Float32Array(N);

const QX = new Float64Array(N), QY = new Float64Array(N);

/** A stroke on its way from A to B, at tl from 0 to 1: the polygon into px, py. The
 * median's own shape goes from A's to B's (each segment's length and turn in between),
 * set where the two medians' points in between lie, on a curved path. Each sample keeps to
 * the median's frame, so the stroke keeps its width as it bends. */
export function between(A: Placed, B: Placed, tl: number, px: Float32Array, py: Float32Array, med?: { x: Float32Array; y: Float32Array }) {
  if (tl <= 0 || tl >= 1) {
    const E = tl <= 0 ? A : B;
    copy(E, px, py);
    if (med) {
      med.x.set(E.mx);
      med.y.set(E.my);
    }
    return;
  }
  const dx = B.cx - A.cx, dy = B.cy - A.cy;
  const lift = Math.sin(Math.PI * tl) * 0.18;
  // where the median's points go: straight between A's and B's, lifted onto a curve
  let tx = 0, ty = 0;
  for (let j = 0; j < N; j++) {
    MX[j] = A.mx[j] + (B.mx[j] - A.mx[j]) * tl - dy * lift;
    MY[j] = A.my[j] + (B.my[j] - A.my[j]) * tl + dx * lift;
    tx += MX[j];
    ty += MY[j];
  }
  tx /= N;
  ty /= N;
  // its shape in between, laid out from its first point, then turned and moved onto them
  let ang = 0, qx = 0, qy = 0;
  QX[0] = QY[0] = 0;
  for (let j = 0; j < N - 1; j++) {
    ang = A.turn[j] + (B.turn[j] - A.turn[j]) * tl;
    const l = A.len[j] + (B.len[j] - A.len[j]) * tl;
    QX[j + 1] = QX[j] + Math.cos(ang) * l;
    QY[j + 1] = QY[j] + Math.sin(ang) * l;
  }
  for (let j = 0; j < N; j++) {
    qx += QX[j];
    qy += QY[j];
  }
  qx /= N;
  qy /= N;
  let sc = 0, cc = 0;
  for (let j = 0; j < N; j++) {
    const ax = QX[j] - qx, ay = QY[j] - qy, bx = MX[j] - tx, by = MY[j] - ty;
    cc += ax * bx + ay * by;
    sc += ax * by - ay * bx;
  }
  const r = Math.hypot(sc, cc);
  const co = r > 1e-9 ? cc / r : 1, si = r > 1e-9 ? sc / r : 0;
  for (let j = 0; j < N; j++) {
    const ax = QX[j] - qx, ay = QY[j] - qy;
    MX[j] = tx + ax * co - ay * si;
    MY[j] = ty + ax * si + ay * co;
  }
  if (med) {
    med.x.set(MX);
    med.y.set(MY);
  }
  tangents(MX, MY, TX, TY);
  for (let i = 0; i < K; i++) {
    const u = A.u[i] + (B.u[i] - A.u[i]) * tl;
    const a = A.a[i] + (B.a[i] - A.a[i]) * tl;
    const v = A.v[i] + (B.v[i] - A.v[i]) * tl;
    frame(MX, MY, TX, TY, u);
    px[i] = F[0] + a * F[2] - v * F[3];
    py[i] = F[1] + a * F[3] + v * F[2];
  }
  soften(px, py, Math.sin(Math.PI * tl) ** 2);
}

const SX = new Float32Array(K), SY = new Float32Array(K);

/** In flight a stroke loses the small corners of the pieces it comes from and goes to
 * (a serif's step, where a junction cut it), so its edges run clean: the outline is
 * smoothed along itself, by `f` (0 none, 1 most), most halfway and not at all at the ends. */
function soften(px: Float32Array, py: Float32Array, f: number) {
  if (f < 0.01) return;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < K; i++) {
      const a = (i + K - 2) % K, b = (i + K - 1) % K, c = (i + 1) % K, d = (i + 2) % K;
      SX[i] = (px[a] + 4 * px[b] + 6 * px[i] + 4 * px[c] + px[d]) / 16;
      SY[i] = (py[a] + 4 * py[b] + 6 * py[i] + 4 * py[c] + py[d]) / 16;
    }
    for (let i = 0; i < K; i++) {
      px[i] += (SX[i] - px[i]) * f;
      py[i] += (SY[i] - py[i]) * f;
    }
  }
}

/** Whether a link carries a stroke to itself in another place (the measured strokes
 * pulling apart), so it moves without changing shape. */
export function same(A: MoveStage, B: MoveStage, ia: number, ka: number, ib: number, kb: number, rev: number) {
  return ia === ib && ka === kb && !rev && A.inst[ia][0] === B.inst[ib][0] && A.inst[ia][3] === B.inst[ib][3];
}

/** One stroke moved from where A has it to where B has it, on the same curved path. */
export function slide(A: Placed, B: Placed, tl: number, px: Float32Array, py: Float32Array) {
  const dx = B.cx - A.cx, dy = B.cy - A.cy;
  const lift = Math.sin(Math.PI * tl) * 0.18;
  for (let i = 0; i < K; i++) {
    px[i] = A.x[i] + (B.x[i] - A.x[i]) * tl - dy * lift;
    py[i] = A.y[i] + (B.y[i] - A.y[i]) * tl + dx * lift;
  }
}

function copy(A: Placed, px: Float32Array, py: Float32Array) {
  px.set(A.x);
  py.set(A.y);
}

/** A stroke with nowhere to go, f of its size about its middle (1 whole, 0 gone). */
export function shrink(A: Placed, f: number, px: Float32Array, py: Float32Array) {
  for (let i = 0; i < K; i++) {
    px[i] = A.cx + (A.x[i] - A.cx) * f;
    py[i] = A.cy + (A.y[i] - A.cy) * f;
  }
}

/** Placements for the strokes of each stage, made once and kept. */
export class Places {
  private m = new WeakMap<MoveStage, Map<string, Placed>>();
  private glyphs: StrokeGlyphs;
  constructor(glyphs: StrokeGlyphs) {
    this.glyphs = glyphs;
  }
  get(st: MoveStage, ii: number, k: number, rev = false): Placed {
    let m = this.m.get(st);
    if (!m) {
      m = new Map();
      this.m.set(st, m);
    }
    const key = `${ii}|${k}|${rev ? 1 : 0}`;
    let p = m.get(key);
    if (!p) {
      p = place(this.glyphs[st.inst[ii][0]].s![k], st.inst[ii], st.off?.[ii]?.[k], rev);
      m.set(key, p);
    }
    return p;
  }
}

/** Place every stroke of a set of stages, the way their moves will ask for them. */
export function warm(P: Places, stages: MoveStage[], glyphs: StrokeGlyphs) {
  for (const st of stages) {
    st.inst.forEach(([gid], ii) => (glyphs[gid].s ?? []).forEach((_, k) => P.get(st, ii, k)));
    for (const [, , ib, kb, rev] of st.link ?? []) if (ib >= 0 && rev) P.get(st, ib, kb, true);
  }
}

export type Emit = (px: Float32Array, py: Float32Array, alpha: number, red: number) => void;

const PX = new Float32Array(K), PY = new Float32Array(K);

/** Every stroke of a move from stage A to stage B at t (0 to 1), in drawing order: each
 * as its polygon, its opacity, and how far it is in the red the borrowed strokes travel
 * in. Strokes leave left to right; a stroke with nowhere to go shrinks as it fades. */
export function move(P: Places, A: MoveStage, B: MoveStage, t: number, W: number, emit: Emit) {
  const borrow = B.key === "yong";
  for (const [ia, ka, ib, kb, rev] of B.link ?? []) {
    const a = ia >= 0 ? P.get(A, ia, ka) : null;
    const b = ib >= 0 ? P.get(B, ib, kb, !!rev) : null;
    const lead = (b ?? a)!.cx / W;
    const tl = ease(clamp((t - 0.3 * lead) / 0.7));
    if (a && b && same(A, B, ia, ka, ib, kb, rev)) {
      slide(a, b, tl, PX, PY); // the same stroke, moved: it keeps its shape
      emit(PX, PY, 1, 0);
    } else if (a && b) {
      between(a, b, tl, PX, PY);
      emit(PX, PY, 1, borrow ? smooth(tl / 0.12) * (1 - smooth((tl - 0.72) / 0.23)) : 0);
    } else if (a) {
      shrink(a, 1 - tl, PX, PY);
      emit(PX, PY, 1 - tl, 0);
    } else if (b) {
      shrink(b, tl, PX, PY);
      emit(PX, PY, tl, 0);
    }
  }
}

/** A held stage drawn as its strokes (the measured strokes, pulled apart). */
export function rest(P: Places, st: MoveStage, glyphs: StrokeGlyphs, emit: Emit) {
  st.inst.forEach((_, ii) => {
    const recs = glyphs[st.inst[ii][0]].s ?? [];
    for (let k = 0; k < recs.length; k++) {
      const p = P.get(st, ii, k);
      emit(p.x, p.y, 1, 0);
    }
  });
}
