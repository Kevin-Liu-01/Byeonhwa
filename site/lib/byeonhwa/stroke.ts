// A stroke median, as port/skeleton.py's Stroke, and its rdp().

export type Pt = [number, number];

export type EndKind = "free" | "joined" | "junction" | "closed";

export interface Stroke {
  pts: Pt[]; // N points, em units, y up
  closed: boolean;
  ends: EndKind[]; // free | joined | junction (closed strokes: closed)
  heavy: number; // source width at mid-length in the heavy master, in heavy stems (heavy_widths)
  kind: string; // set when drawing splits a stroke: "dot", or "roof" (a bar ending in a 横钩 at hook)
  hook: Pt | null; // for "roof": the hook's tip in source units, at the stroke's last point
  via?: Pt[]; // where through() ran the stroke on through a junction, in source units
}

export function makeStroke(pts: Pt[], closed = false, ends: EndKind[] = ["free", "free"], heavy = 0, kind = "", hook: Pt | null = null): Stroke {
  return { pts, closed, ends, heavy, kind, hook };
}

/** Ramer-Douglas-Peucker: thin a polyline to within `tol` units of itself. */
export function rdp(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy);
  let i = 0, best = -Infinity;
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j];
    const dist = L < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / L;
    if (dist > best) {
      best = dist;
      i = j;
    }
  }
  if (best > tol) return [...rdp(pts.slice(0, i + 1), tol).slice(0, -1), ...rdp(pts.slice(i), tol)];
  return [a, b];
}
