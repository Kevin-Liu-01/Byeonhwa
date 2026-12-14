// The view of the case: a camera circling a point on the case at a yaw, a pitch and a
// distance. Each follows its goal on a critically damped spring, so a move starts and ends at
// rest and a new goal bends the motion without a jump. A person's hands move it on a stiff
// spring, and the page's own moves on softer ones.
//
// A drag slides the case under the pointer, keeping the point grabbed under it, and a drag let
// go while moving glides on. A drag with the right button, or with Shift, Option or Control
// held, turns the view all the way round and tilts it from straight down to the height of the
// type. Two fingers on a trackpad look around, and a pinch or a mouse wheel comes nearer or
// farther toward the point under the pointer. On a screen one finger slides the case, and two
// pinch, twist to turn, and tilt as they move up or down together. The arrow keys move the
// view, with Shift they turn it, and + and - bring it nearer or farther.

export type Pose = { x: number; z: number; yaw: number; pitch: number; dist: number };

type Range = [number, number];
export type Limits = { x: Range; z: Range; yaw: Range; pitch: Range; dist: Range };

const KEYS = ["x", "z", "yaw", "pitch", "dist"] as const;
const clamp = (v: number, [a, b]: Range) => Math.min(b, Math.max(a, v));
/** The spring a person's hands move the view on: it settles in about a third of a second. */
const HANDS = 14;
/** How long a let-go drag takes to lose two thirds of its speed, in seconds. */
const GLIDE = 0.25;
/** The fastest a let-go drag glides, in pixels a second. */
const FLING = 1500;

type Drift = { kind: "turn" | "pan"; vx: number; vy: number; h: number; fov: number };

export class Orbit {
  now: Pose;
  goal: Pose;
  private vel: Pose = { x: 0, z: 0, yaw: 0, pitch: 0, dist: 0 };
  private drift: Drift | null = null;
  /** The spring's natural frequency, per second: a move settles in about 5 / omega seconds. */
  omega = HANDS;
  /** When a person last moved the view, on the performance clock. */
  touched = -1e9;

  constructor(
    pose: Pose,
    public limits: Limits,
  ) {
    this.now = { ...pose };
    this.goal = { ...pose };
  }

  /** Sends the view toward `p` on a spring of `omega`, or puts it there at once. A move the
   * page sets going ends a glide. */
  to(p: Partial<Pose>, how: { now?: boolean; omega?: number } = {}) {
    Object.assign(this.goal, p);
    for (const k of KEYS) this.goal[k] = clamp(this.goal[k], this.limits[k]);
    if (how.omega) {
      this.omega = how.omega;
      this.drift = null;
    }
    if (how.now) {
      this.now = { ...this.goal };
      for (const k of KEYS) this.vel[k] = 0;
    }
  }

  /** The bearing nearest the view's own that faces the same way as `yaw`, so a named view is
   * reached the short way round. */
  near(yaw: number) {
    const turn = Math.PI * 2;
    return yaw + turn * Math.round((this.now.yaw - yaw) / turn);
  }

  /** A person takes the view: a move the page set going stops where it is, on the hands'
   * spring, keeping its speed so it comes to rest instead of halting. */
  grab() {
    if (this.omega >= HANDS) return;
    this.goal = { ...this.now };
    this.omega = HANDS;
  }

  /** Stops a glide, as when a finger comes down again. */
  hold() {
    this.drift = null;
  }

  /** Lets a drag go at (vx, vy) pixels a second, so the view glides on and slows. */
  fling(kind: Drift["kind"], vx: number, vy: number, h: number, fov: number) {
    const v = Math.hypot(vx, vy), k = Math.min(1, FLING / Math.max(v, 1));
    this.drift = v > 60 ? { kind, vx: vx * k, vy: vy * k, h, fov } : null;
  }

  /** Moves the view `dt` seconds along its spring; returns whether it still moves. */
  step(dt: number) {
    const d = this.drift;
    if (d) {
      if (d.kind === "turn") this.turn(d.vx * dt, d.vy * dt);
      else this.pan(d.vx * dt, d.vy * dt, d.h, d.fov);
      const k = Math.exp(-dt / GLIDE);
      d.vx *= k;
      d.vy *= k;
      if (Math.hypot(d.vx, d.vy) < 12) this.drift = null;
    }
    const w = this.omega, e = Math.exp(-w * dt);
    let moving = this.drift !== null;
    for (const k of KEYS) {
      const x = this.now[k] - this.goal[k], v = this.vel[k];
      // close enough, and slow enough, that the rest of the way is under a pixel
      const eps = k === "yaw" || k === "pitch" ? 4e-4 : 8e-3;
      if (Math.abs(x) < eps && Math.abs(v) < eps * w) {
        this.now[k] = this.goal[k];
        this.vel[k] = 0;
        continue;
      }
      // the exact step of a critically damped spring, so a long frame cannot overshoot
      const c = v + w * x;
      this.now[k] = this.goal[k] + (x + c * dt) * e;
      this.vel[k] = (v - w * c * dt) * e;
      moving = true;
    }
    return moving;
  }

  /** The camera's eye and the point it looks at, for the pose now. */
  eye(): { eye: [number, number, number]; at: [number, number, number] } {
    const { x, z, yaw, pitch, dist } = this.now;
    const c = Math.cos(pitch);
    return {
      eye: [x + Math.sin(yaw) * c * dist, Math.sin(pitch) * dist, z + Math.cos(yaw) * c * dist],
      at: [x, 0, z],
    };
  }

  /** The point of the case's top under (nx, ny) of a view of `aspect` and vertical field of
   * view `fov`, seen from the goal pose, or null when the point looks over the horizon. */
  ground(nx: number, ny: number, aspect: number, fov: number): [number, number] | null {
    const { x, z, yaw, pitch, dist } = this.goal;
    const c = Math.cos(pitch), s = Math.sin(pitch);
    const back = [Math.sin(yaw) * c, s, Math.cos(yaw) * c];
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const up = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
    const t = Math.tan(fov / 2), sx = (nx * 2 - 1) * t * aspect, sy = (1 - ny * 2) * t;
    const d = [0, 1, 2].map((i) => right[i] * sx + up[i] * sy - back[i]);
    if (d[1] > -0.02) return null;
    const ey = s * dist, k = -ey / d[1];
    if (k > dist * 6) return null;
    return [x + back[0] * dist + d[0] * k, z + back[2] * dist + d[2] * k];
  }

  /** Moves the point the camera circles by a drag of (dx, dy) pixels on a view `h` pixels tall
   * with a vertical field of view `fov`. */
  pan(dx: number, dy: number, h: number, fov: number) {
    this.grab();
    const k = (2 * Math.tan(fov / 2) * this.goal.dist) / h;
    const { yaw, pitch } = this.goal;
    // right along the ground, and away along the ground, scaled for the tilt
    const rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const up = k / Math.max(0.35, Math.sin(pitch));
    this.to({ x: this.goal.x - dx * k * rx + dy * up * fx, z: this.goal.z - dx * k * rz + dy * up * fz });
  }

  /** Slides the point the camera circles so the point of the case's top under `a` comes under
   * `b`, both in a view's 0 to 1 coordinates, `w` by `h` pixels. Where either looks over the
   * horizon it pans by the pixels between them instead. */
  slide(a: readonly [number, number], b: readonly [number, number], w: number, h: number, fov: number) {
    this.grab();
    const aspect = w / Math.max(1, h);
    const p = this.ground(a[0], a[1], aspect, fov), q = this.ground(b[0], b[1], aspect, fov);
    if (!p || !q) return this.pan((b[0] - a[0]) * w, (b[1] - a[1]) * h, h, fov);
    // a point near the horizon moves far for a pixel, so one step goes at most this far
    const dx = p[0] - q[0], dz = p[1] - q[1], k = Math.min(1, (this.goal.dist * 0.4) / Math.max(1e-6, Math.hypot(dx, dz)));
    this.to({ x: this.goal.x + dx * k, z: this.goal.z + dz * k });
  }

  turn(dx: number, dy: number) {
    this.grab();
    this.to({ yaw: this.goal.yaw - dx * 0.0055, pitch: this.goal.pitch + dy * 0.004 });
  }

  /** Brings the view nearer by `factor` (under 1) or farther, keeping the point `at` of the
   * case's top where it is on the screen. */
  zoom(factor: number, at?: [number, number] | null) {
    this.grab();
    const dist = clamp(this.goal.dist * factor, this.limits.dist), f = dist / this.goal.dist;
    if (!at) return this.to({ dist });
    this.to({ dist, x: at[0] + (this.goal.x - at[0]) * f, z: at[1] + (this.goal.z - at[1]) * f });
  }
}

export type Hands = {
  /** A press that did not move, at (nx, ny) in the element's 0 to 1 coordinates. */
  tap(nx: number, ny: number): void;
  /** A mouse over the element, or null when it leaves. */
  hover(nx: number | null, ny: number): void;
  /** The view moved. */
  moved(): void;
};

/** Wires the pointer, the wheel and the keys on `el` to `orbit`. Returns the cleanup. */
export function hands(el: HTMLElement, orbit: Orbit, fov: () => number, on: Hands) {
  const down = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number; id: number } | null = null;
  let travelled = 0;
  let turning = false;
  // the last moments of a one-finger drag, so a drag let go while moving glides on
  let trail: { t: number; dx: number; dy: number }[] = [];
  // a trackpad's two-finger swipe looks around, and a mouse wheel zooms; a burst of wheel
  // events keeps the reading of its first
  let wheelKind: "look" | "zoom" = "zoom";
  let wheelAt = 0;
  const norm = (x: number, y: number) => {
    const r = el.getBoundingClientRect();
    return [(x - r.left) / r.width, (y - r.top) / r.height] as const;
  };
  const groundAt = (x: number, y: number) => {
    const [nx, ny] = norm(x, y);
    return orbit.ground(nx, ny, el.clientWidth / Math.max(1, el.clientHeight), fov());
  };
  const touch = () => {
    orbit.touched = performance.now();
    on.moved();
  };

  const pointerdown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 2) return;
    el.setPointerCapture(e.pointerId);
    orbit.hold();
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    trail = [];
    if (down.size === 1) {
      start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      travelled = 0;
      turning = e.button === 2 || e.shiftKey || e.altKey || e.ctrlKey;
    } else start = null;
  };
  const pointermove = (e: PointerEvent) => {
    const was = down.get(e.pointerId);
    if (!was) {
      if (e.pointerType === "mouse") {
        const [nx, ny] = norm(e.clientX, e.clientY);
        on.hover(nx, ny);
      }
      return;
    }
    const dx = e.clientX - was.x, dy = e.clientY - was.y;
    travelled += Math.abs(dx) + Math.abs(dy);
    if (down.size === 2) {
      // two fingers: their spread zooms toward their midpoint, their twist turns, and moving
      // together up or down tilts
      const [a, b] = [...down.entries()].map(([id, p]) => (id === e.pointerId ? { x: e.clientX, y: e.clientY } : p));
      const [pa, pb] = [...down.values()];
      const before = Math.hypot(pa.x - pb.x, pa.y - pb.y), after = Math.hypot(a.x - b.x, a.y - b.y);
      if (before > 10 && after > 10) {
        orbit.grab();
        orbit.zoom(before / after, groundAt((a.x + b.x) / 2, (a.y + b.y) / 2));
        let twist = Math.atan2(a.y - b.y, a.x - b.x) - Math.atan2(pa.y - pb.y, pa.x - pb.x);
        twist = Math.atan2(Math.sin(twist), Math.cos(twist));
        orbit.to({ yaw: orbit.goal.yaw + twist });
      }
      orbit.turn(0, dy / 2);
    } else if (travelled > 4) {
      if (turning) orbit.turn(dx, dy);
      else orbit.slide(norm(was.x, was.y), norm(e.clientX, e.clientY), el.clientWidth, el.clientHeight, fov());
      trail.push({ t: e.timeStamp, dx, dy });
      while (trail.length && e.timeStamp - trail[0].t > 90) trail.shift();
    }
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (travelled > 4) {
      el.dataset.dragging = "";
      touch();
    }
  };
  const pointerup = (e: PointerEvent) => {
    if (!down.has(e.pointerId)) return;
    const one = down.size === 1;
    down.delete(e.pointerId);
    delete el.dataset.dragging;
    if (start && start.id === e.pointerId && travelled <= 4) {
      const [nx, ny] = norm(e.clientX, e.clientY);
      on.tap(nx, ny);
    } else if (one && e.type === "pointerup" && trail.length > 1 && e.timeStamp - trail[trail.length - 1].t < 50) {
      // a drag let go while it moves glides on at its speed
      const span = Math.max(16, e.timeStamp - trail[0].t) / 1000;
      const sx = trail.reduce((s, p) => s + p.dx, 0) / span, sy = trail.reduce((s, p) => s + p.dy, 0) / span;
      orbit.fling(turning ? "turn" : "pan", sx, sy, el.clientHeight, fov());
      on.moved();
    }
    trail = [];
    start = null;
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && !down.size) on.hover(null, 0);
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    orbit.hold();
    orbit.grab();
    if (e.timeStamp - wheelAt > 250) {
      // a trackpad scrolls sideways too, and reports its scroll three times finer in the old
      // wheelDelta than in deltaY; a mouse's notch does neither
      const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
      const pad = e.deltaX !== 0 || (legacy ? legacy === -3 * e.deltaY : e.deltaMode === 0 && Math.abs(e.deltaY) < 50);
      wheelKind = pad && !e.ctrlKey ? "look" : "zoom";
    }
    wheelAt = e.timeStamp;
    if (e.ctrlKey) wheelKind = "zoom";
    if (wheelKind === "look") orbit.turn(-e.deltaX * 0.9, -e.deltaY * 0.9);
    else {
      // a trackpad's pinch comes as a wheel with Control held, in smaller steps
      const step = e.ctrlKey ? e.deltaY * 0.01 : e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0012);
      orbit.zoom(Math.exp(Math.max(-0.5, Math.min(0.5, step))), groundAt(e.clientX, e.clientY));
    }
    touch();
  };
  const key = (e: KeyboardEvent) => {
    const h = el.clientHeight, f = fov(), turn = e.shiftKey;
    const moves: Record<string, () => void> = {
      ArrowLeft: () => (turn ? orbit.turn(-40, 0) : orbit.pan(80, 0, h, f)),
      ArrowRight: () => (turn ? orbit.turn(40, 0) : orbit.pan(-80, 0, h, f)),
      ArrowUp: () => (turn ? orbit.turn(0, 30) : orbit.pan(0, 80, h, f)),
      ArrowDown: () => (turn ? orbit.turn(0, -30) : orbit.pan(0, -80, h, f)),
      "+": () => orbit.zoom(0.85),
      "=": () => orbit.zoom(0.85),
      "-": () => orbit.zoom(1 / 0.85),
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    m();
    touch();
  };
  const menu = (e: Event) => e.preventDefault();
  el.addEventListener("pointerdown", pointerdown);
  el.addEventListener("pointermove", pointermove);
  el.addEventListener("pointerup", pointerup);
  el.addEventListener("pointercancel", pointerup);
  el.addEventListener("pointerleave", leave);
  el.addEventListener("wheel", wheel, { passive: false });
  el.addEventListener("keydown", key);
  el.addEventListener("contextmenu", menu);
  return () => {
    el.removeEventListener("pointerdown", pointerdown);
    el.removeEventListener("pointermove", pointermove);
    el.removeEventListener("pointerup", pointerup);
    el.removeEventListener("pointercancel", pointerup);
    el.removeEventListener("pointerleave", leave);
    el.removeEventListener("wheel", wheel);
    el.removeEventListener("keydown", key);
    el.removeEventListener("contextmenu", menu);
  };
}
