// The view of the case: a camera circling a point on the case at a yaw, a pitch and a
// distance. Each follows its goal on a critically damped spring, so a move starts and ends at
// rest and a new goal bends the motion without a jump. A person's hands move it on a stiff
// spring, and the page's own moves on softer ones. A drag turns it, a wheel or a pinch brings
// it nearer or farther, and a drag with two fingers, the right button or Shift held moves the
// point. The arrow keys turn it, and + and - bring it nearer or farther.

export type Pose = { x: number; z: number; yaw: number; pitch: number; dist: number };

type Range = [number, number];
export type Limits = { x: Range; z: Range; yaw: Range; pitch: Range; dist: Range };

const KEYS = ["x", "z", "yaw", "pitch", "dist"] as const;
const clamp = (v: number, [a, b]: Range) => Math.min(b, Math.max(a, v));
/** The spring a person's hands move the view on: it settles in about a third of a second. */
const HANDS = 14;

export class Orbit {
  now: Pose;
  goal: Pose;
  private vel: Pose = { x: 0, z: 0, yaw: 0, pitch: 0, dist: 0 };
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

  /** Sends the view toward `p` on a spring of `omega`, or puts it there at once. */
  to(p: Partial<Pose>, how: { now?: boolean; omega?: number } = {}) {
    Object.assign(this.goal, p);
    for (const k of KEYS) this.goal[k] = clamp(this.goal[k], this.limits[k]);
    if (how.omega) this.omega = how.omega;
    if (how.now) {
      this.now = { ...this.goal };
      for (const k of KEYS) this.vel[k] = 0;
    }
  }

  /** A person takes the view: a move the page set going stops where it is, on the hands'
   * spring, keeping its speed so it comes to rest instead of halting. */
  grab() {
    if (this.omega >= HANDS) return;
    this.goal = { ...this.now };
    this.omega = HANDS;
  }

  /** Moves the view `dt` seconds along its spring; returns whether it still moves. */
  step(dt: number) {
    const w = this.omega, e = Math.exp(-w * dt);
    let moving = false;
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

  turn(dx: number, dy: number) {
    this.grab();
    this.to({ yaw: this.goal.yaw - dx * 0.0055, pitch: this.goal.pitch + dy * 0.004 });
  }

  zoom(factor: number) {
    this.grab();
    this.to({ dist: this.goal.dist * factor });
  }
}

export type Hands = {
  /** A press that did not move, at (nx, ny) in the element's 0 to 1 coordinates. */
  tap(nx: number, ny: number): void;
  /** A mouse over the element, or null when it leaves. */
  hover(nx: number | null, ny: number): void;
  /** The view moved. */
  moved(): void;
  /** Escape. */
  escape(): void;
};

/** Wires the pointer, the wheel and the keys on `el` to `orbit`. Returns the cleanup. */
export function hands(el: HTMLElement, orbit: Orbit, fov: () => number, on: Hands) {
  const down = new Map<number, { x: number; y: number }>();
  let start: { x: number; y: number; id: number } | null = null;
  let travelled = 0;
  let panning = false;
  const norm = (e: PointerEvent | MouseEvent) => {
    const r = el.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const;
  };
  const touch = () => {
    orbit.touched = performance.now();
    on.moved();
  };

  const pointerdown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 2) return;
    el.setPointerCapture(e.pointerId);
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (down.size === 1) {
      start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      travelled = 0;
      panning = e.button === 2 || e.shiftKey;
    } else start = null;
  };
  const pointermove = (e: PointerEvent) => {
    const was = down.get(e.pointerId);
    if (!was) {
      if (e.pointerType === "mouse") {
        const [nx, ny] = norm(e);
        on.hover(nx, ny);
      }
      return;
    }
    const dx = e.clientX - was.x, dy = e.clientY - was.y;
    travelled += Math.abs(dx) + Math.abs(dy);
    if (down.size === 2) {
      // two fingers: the change in their spread zooms, and their midpoint pans
      const [a, b] = [...down.entries()].map(([id, p]) => (id === e.pointerId ? { x: e.clientX, y: e.clientY } : p));
      const [pa, pb] = [...down.values()];
      const before = Math.hypot(pa.x - pb.x, pa.y - pb.y), after = Math.hypot(a.x - b.x, a.y - b.y);
      if (before > 10 && after > 10) orbit.zoom(before / after);
      orbit.pan(dx / 2, dy / 2, el.clientHeight, fov());
    } else if (travelled > 4) {
      if (panning) orbit.pan(dx, dy, el.clientHeight, fov());
      else orbit.turn(dx, dy);
    }
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (travelled > 4) {
      el.dataset.dragging = "";
      touch();
    }
  };
  const pointerup = (e: PointerEvent) => {
    if (!down.has(e.pointerId)) return;
    down.delete(e.pointerId);
    delete el.dataset.dragging;
    if (start && start.id === e.pointerId && travelled <= 4) {
      const [nx, ny] = norm(e);
      on.tap(nx, ny);
    }
    start = null;
  };
  const leave = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && !down.size) on.hover(null, 0);
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    // a trackpad's pinch comes as a wheel with Control held, in smaller steps
    const step = e.ctrlKey ? e.deltaY * 0.01 : e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0012);
    orbit.zoom(Math.exp(Math.max(-0.5, Math.min(0.5, step))));
    touch();
  };
  const key = (e: KeyboardEvent) => {
    const k = e.key;
    if (k === "Escape") return on.escape();
    const moves: Record<string, () => void> = {
      ArrowLeft: () => orbit.turn(-40, 0),
      ArrowRight: () => orbit.turn(40, 0),
      ArrowUp: () => orbit.turn(0, 30),
      ArrowDown: () => orbit.turn(0, -30),
      "+": () => orbit.zoom(0.85),
      "=": () => orbit.zoom(0.85),
      "-": () => orbit.zoom(1 / 0.85),
    };
    const m = moves[k];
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
