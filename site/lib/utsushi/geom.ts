// Polygon helpers for measuring outlines: runs, ray, bbox and area from port/glyphs.py, and
// segDist (_seg_dist) from port/measure.py. A polygon is a closed list of points; its last
// edge runs from the last point back to the first, as np.roll(p, -1) makes it in Python.

export type Pt = [number, number];
export type Poly = Pt[];
export type Run = [number, number];

/** Ink intervals (nonzero winding) along the line y=value (axis 'y') or x=value ('x'). */
export function runs(polys: readonly Poly[], value: number, axis: "x" | "y" = "y"): Run[] {
  const a = axis === "y" ? 1 : 0;
  const b = 1 - a;
  const hits: [number, number][] = [];
  for (const p of polys) {
    const n = p.length;
    for (let i = 0; i < n; i++) {
      const P = p[i];
      const Q = p[i + 1 === n ? 0 : i + 1];
      const pa = P[a];
      const qa = Q[a];
      let w = 0;
      if (pa <= value && qa > value) w = 1;
      else if (qa <= value && pa > value) w = -1;
      if (w) {
        const t = (value - pa) / (qa - pa);
        hits.push([P[b] + t * (Q[b] - P[b]), w]);
      }
    }
  }
  // Python sorts the (x, winding) tuples: by x, then by winding
  hits.sort((h, k) => h[0] - k[0] || h[1] - k[1]);
  const out: Run[] = [];
  let wind = 0;
  let start = 0;
  for (const [x, w] of hits) {
    const before = wind;
    wind += w;
    if (before === 0 && wind !== 0) start = x;
    else if (before !== 0 && wind === 0) out.push([start, x]);
  }
  return out;
}

/** Distances along a ray from origin at which it crosses the outline. */
export function ray(polys: readonly Poly[], origin: Pt, direction: Pt): number[] {
  const h = Math.hypot(direction[0], direction[1]);
  const d0 = direction[0] / h;
  const d1 = direction[1] / h;
  const [o0, o1] = origin;
  const out: number[] = [];
  for (const p of polys) {
    const n = p.length;
    for (let i = 0; i < n; i++) {
      const P = p[i];
      const Q = p[i + 1 === n ? 0 : i + 1];
      const e0 = Q[0] - P[0];
      const e1 = Q[1] - P[1];
      const den = e0 * d1 - e1 * d0;
      const ok = Math.abs(den) > 1e-12;
      const w0 = P[0] - o0;
      const w1 = P[1] - o1;
      const dv = ok ? den : 1;
      const t = (e0 * w1 - e1 * w0) / dv;
      const s = (d0 * w1 - d1 * w0) / dv;
      if (ok && t > 0 && s >= 0 && s < 1) out.push(t);
    }
  }
  return out.sort((x, y) => x - y);
}

/** [xmin, ymin, xmax, ymax] of every point. */
export function bbox(polys: readonly Poly[]): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let any = false;
  for (const p of polys) {
    for (const [x, y] of p) {
      any = true;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  // np.vstack of nothing raises; so does this
  if (!any) throw new Error("bbox of no points");
  return [x0, y0, x1, y1];
}

/** Signed area (shoelace): positive when the polygon runs counter-clockwise. */
export function area(p: Poly): number {
  const n = p.length;
  let xy = 0;
  let yx = 0;
  for (let i = 0; i < n; i++) {
    const P = p[i];
    const Q = p[i + 1 === n ? 0 : i + 1];
    xy += P[0] * Q[1];
    yx += P[1] * Q[0];
  }
  return 0.5 * (xy - yx);
}

/** Distance from each point to the nearest outline edge. */
export function segDist(P: readonly Pt[], polys: readonly Poly[]): Float64Array {
  const best = new Float64Array(P.length).fill(Infinity);
  for (const p of polys) {
    const n = p.length;
    for (let i = 0; i < n; i++) {
      const A = p[i];
      const B = p[i + 1 === n ? 0 : i + 1];
      const ab0 = B[0] - A[0];
      const ab1 = B[1] - A[1];
      const L2 = Math.max(ab0 * ab0 + ab1 * ab1, 1e-12);
      for (let j = 0; j < P.length; j++) {
        const q = P[j];
        let t = ((q[0] - A[0]) * ab0 + (q[1] - A[1]) * ab1) / L2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(q[0] - (A[0] + t * ab0), q[1] - (A[1] + t * ab1));
        if (d < best[j]) best[j] = d;
      }
    }
  }
  return best;
}
