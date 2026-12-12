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
  thin: number; // its thinnest width away from its ends
};

export const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const LANDED = 0.998; // a stroke this far through its move is drawn where it lands: the rest is
// under a pixel, and drawing it would only set straight edges between pixels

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
  return { mx, my, u, a, v, x, y, cx: cx / N, cy: cy / N, ...shape(mx, my), thin: Math.min(...widths(x, y, mx, my)) };
}

/** A stroke's width at each inner point of its median (its first and last fifth are its
 * ends, which change shape on purpose): the distance from the point to the nearest
 * stretch of the left side plus the distance to the nearest stretch of the right side.
 * `sides` gives each side's first and last sample. */
export function widths(px: ArrayLike<number>, py: ArrayLike<number>, mx: ArrayLike<number>, my: ArrayLike<number>,
  sides: [number, number][] = [[0, SIDE - 1], [SIDE + CAP, 2 * SIDE + CAP - 1]]) {
  const out: number[] = [], n = mx.length;
  for (let j = Math.round(n / 5); j <= n - 1 - Math.round(n / 5); j++) out.push(near(px, py, mx[j], my[j], sides[0]) + near(px, py, mx[j], my[j], sides[1]));
  return out;
}

function near(px: ArrayLike<number>, py: ArrayLike<number>, x: number, y: number, [i0, i1]: [number, number]) {
  let best = Infinity;
  for (let i = i0; i < i1; i++) {
    const ax = px[i], ay = py[i], ex = px[i + 1] - ax, ey = py[i + 1] - ay;
    const L2 = ex * ex + ey * ey || 1e-12;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / L2));
    best = Math.min(best, Math.hypot(x - ax - t * ex, y - ay - t * ey));
  }
  return best;
}

/** The narrowest a stroke may be on its way, at tl: the input's thinnest Latin stroke at
 * the stroke's size then, or less where both ends of the move are thinner than that. */
export function floorAt(A: Placed, B: Placed, kA: number, kB: number, thin: number, tl: number) {
  return Math.min(thin * (kA + (kB - kA) * tl), A.thin + (B.thin - A.thin) * tl);
}

const MX = new Float32Array(N), MY = new Float32Array(N);

const QX = new Float64Array(N), QY = new Float64Array(N);

/** A stroke on its way from A to B, at tl from 0 to 1: the polygon into px, py. The
 * median's own shape goes from A's to B's (each segment's length and turn in between),
 * set where the two medians' points in between lie, on a curved path. Each sample keeps to
 * the median's frame, so the stroke keeps its width as it bends. */
export function between(A: Placed, B: Placed, tl: number, px: Float32Array, py: Float32Array, med?: { x: Float32Array; y: Float32Array } | null, floor = 0) {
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
  if (floor > 0) hold(px, py, floor);
}

const NEED = new Float32Array(N);

/** No stroke thins below `floor` on its way: where its two sides come closer than that,
 * each side moves out along the median's normal by half the shortfall, tapering off
 * toward the ends. Uses the median and frame between() just laid out. */
function hold(px: Float32Array, py: Float32Array, floor: number) {
  const j0 = Math.round(N / 5), j1 = N - 1 - Math.round(N / 5);
  for (let pass = 0; pass < 3; pass++) {
    let any = false;
    NEED.fill(0);
    for (let j = j0; j <= j1; j++) {
      const w = near(px, py, MX[j], MY[j], [0, SIDE - 1]) + near(px, py, MX[j], MY[j], [SIDE + CAP, 2 * SIDE + CAP - 1]);
      if (w < floor) {
        NEED[j] = (floor - w) / 2 + 0.05;
        any = true;
      }
    }
    if (!any) return;
    // a side sample beside the first or last point read takes its push partly from the points
    // past it: they get the same push, or a dip there never closes
    for (let d = 1; d <= 2; d++) {
      if (j0 - d >= 0) NEED[j0 - d] = NEED[j0];
      if (j1 + d <= N - 1) NEED[j1 + d] = NEED[j1];
    }
    for (const [i0, i1] of [[0, SIDE - 1], [SIDE + CAP, 2 * SIDE + CAP - 1]]) {
      for (let i = i0; i <= i1; i++) {
        // where on the median this sample sits (nearest point, between two of its points),
        // so the push changes smoothly along the side, and which side of the median it is on
        let bj = 0, bf = 0, bd = Infinity;
        for (let j = 0; j < N - 1; j++) {
          const ex = MX[j + 1] - MX[j], ey = MY[j + 1] - MY[j];
          const f = Math.max(0, Math.min(1, ((px[i] - MX[j]) * ex + (py[i] - MY[j]) * ey) / (ex * ex + ey * ey || 1e-12)));
          const d = (px[i] - MX[j] - f * ex) ** 2 + (py[i] - MY[j] - f * ey) ** 2;
          if (d < bd) {
            bd = d;
            bj = j;
            bf = f;
          }
        }
        const need = NEED[bj] + (NEED[bj + 1] - NEED[bj]) * bf;
        if (need <= 0) continue;
        let nx = -(TY[bj] + (TY[bj + 1] - TY[bj]) * bf), ny = TX[bj] + (TX[bj + 1] - TX[bj]) * bf;
        const l = Math.hypot(nx, ny) || 1;
        nx /= l;
        ny /= l;
        const side = (px[i] - MX[bj]) * nx + (py[i] - MY[bj]) * ny >= 0 ? 1 : -1;
        px[i] += nx * side * need;
        py[i] += ny * side * need;
      }
    }
  }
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
/** How far (0 to 1) stroke k of letter ii on a stage is lit in the vermilion: the strokes a label names. */
export type Lit = (st: MoveStage, ii: number, k: number) => number;

const PX = new Float32Array(K), PY = new Float32Array(K);

/** Every stroke of a move from stage A to stage B at t (0 to 1), in drawing order: each
 * as its polygon, its opacity, and how far it is in the red the borrowed strokes travel
 * in. Strokes leave left to right; a stroke with nowhere to go shrinks as it fades. A lit
 * stroke is drawn after the rest, so no neighbour covers it. */
export function move(P: Places, A: MoveStage, B: MoveStage, t: number, W: number, emit: Emit, thin = 0, lit?: Lit) {
  const borrow = B.key === "yong";
  for (let pass = 0; pass < (lit ? 2 : 1); pass++)
  for (const [ia, ka, ib, kb, rev] of B.link ?? []) {
    const on = lit ? Math.max(ia >= 0 ? lit(A, ia, ka) : 0, ib >= 0 ? lit(B, ib, kb) : 0) : 0;
    if (on > 0 !== (pass === 1)) continue;
    const a = ia >= 0 ? P.get(A, ia, ka) : null;
    const b = ib >= 0 ? P.get(B, ib, kb, !!rev) : null;
    const lead = (b ?? a)!.cx / W;
    const e = ease(clamp((t - 0.3 * lead) / 0.7));
    const tl = e > LANDED ? 1 : e;
    if (a && b && same(A, B, ia, ka, ib, kb, rev)) {
      slide(a, b, tl, PX, PY); // the same stroke, moved: it keeps its shape
      emit(PX, PY, 1, on);
    } else if (a && b) {
      between(a, b, tl, PX, PY, null, thin ? floorAt(a, b, A.inst[ia][3], B.inst[ib][3], thin, tl) : 0);
      emit(PX, PY, 1, Math.max(on, borrow ? red(tl) : 0));
    } else if (a) {
      shrink(a, 1 - tl, PX, PY);
      emit(PX, PY, 1 - tl, on);
    } else if (b) {
      shrink(b, tl, PX, PY);
      emit(PX, PY, tl, on);
    }
  }
}

/** How red a borrowed stroke is: all red from the moment it leaves, turning to ink only
 * over the last 15% of its own move. */
export function red(tl: number) {
  return tl <= 0 ? 0 : 1 - smooth((tl - 0.85) / 0.15);
}

/** A held stage drawn as its strokes (the measured strokes, pulled apart), the lit ones last. */
export function rest(P: Places, st: MoveStage, glyphs: StrokeGlyphs, emit: Emit, lit?: Lit) {
  for (let pass = 0; pass < (lit ? 2 : 1); pass++)
    st.inst.forEach((_, ii) => {
      const recs = glyphs[st.inst[ii][0]].s ?? [];
      for (let k = 0; k < recs.length; k++) {
        const on = lit ? lit(st, ii, k) : 0;
        if (on > 0 !== (pass === 1)) continue;
        const p = P.get(st, ii, k);
        emit(p.x, p.y, 1, on);
      }
    });
}
