// A case of metal type, drawn with WebGL2. Each sort is a block with its glyph cast mirrored on
// the face. The sorts stand on a grid inside a wooden tray, lit by one low lamp, and the view
// has a shallow depth of field. Nothing is drawn while nothing moves. The lamp eases toward the
// pointer, the sort under the pointer lifts, sorts rise or sink to their heights, and a recast
// passes across the case as a wave.

export type Sort = { x: number; z: number; slot: number; top: number; seed: number };
export type Tray = { x0: number; x1: number; z0: number; z1: number };

const SIZE = 0.94; // a sort's face, on a pitch of 1
const DEPTH = 3; // how far a body runs below the case's top
const CELL = 128; // an atlas cell in pixels
const COLS = 16; // atlas cells a row
export const SLOTS = COLS * COLS - 1; // the last cell stays empty, for a quad
export const BLANK = SLOTS;
const RECAST_MS = 900; // a recast's wave across the case
const DIP_MS = 280; // one sort dipping while its face changes
const LIFT = 0.14; // the sort under the pointer lifts this far
// the sorts' spring: its stiffness, and a damping a little under critical, so a sort pushed up
// settles with a slight overshoot
const K = 260;
const C = 26;
const LAMP_K = 0.12; // the lamp's share of the way to the pointer each frame

const VS = `#version 300 es
layout(location=0) in vec3 p;
layout(location=1) in vec3 n;
layout(location=2) in vec4 inst;   // x, z, width, depth
layout(location=3) in vec4 meta;   // slot (-1 for wood), top, seed, recast time
uniform mat4 uVP;
uniform float uDepth, uT, uDip;
out vec3 vN; out vec3 vW; out vec2 vUV; flat out vec4 vMeta; out float vTop;
void main() {
  float d = clamp((uT - meta.w) / uDip, 0.0, 1.0);
  float top = meta.y - 0.2 * sin(3.14159 * d) * step(0.0, meta.x);
  vec3 w = vec3(inst.x + p.x * inst.z, mix(-uDepth, top, p.y), inst.y + p.z * inst.w);
  vN = n; vW = w; vUV = p.xz + 0.5; vMeta = meta; vTop = top;
  gl_Position = uVP * vec4(w, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vW; in vec2 vUV; flat in vec4 vMeta; in float vTop;
uniform sampler2D uOld, uNew;
uniform float uCols, uT, uCell, uDip;
uniform vec3 uLight, uEye, uLamp;
out vec4 o;
float hash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 q) {
  vec2 i = floor(q), f = fract(q); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float face(vec2 a, float bias) {
  return uT > vMeta.w + 0.5 * uDip ? texture(uNew, a, bias).r : texture(uOld, a, bias).r;
}
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uEye - vW);
  vec3 L = normalize(uLight);
  float seed = vMeta.z;
  float grain = noise(vW.xz * 38.0 + seed * 17.0) * 0.55 + noise(vW.xz * 7.0 + seed * 3.0) * 0.45;
  vec3 base; float spec; float shine; float sheen = 0.0;
  if (vMeta.x < 0.0) {
    // the tray: worn wood, its grain running along each wall
    float along = abs(vN.x) > 0.5 ? vW.z : vW.x;
    float g = noise(vec2(along * 0.9, (vW.y + vW.x * 0.07 + vW.z * 0.07) * 24.0));
    float rings = 0.5 + 0.5 * sin(vW.y * 46.0 + g * 7.0 + along * 0.4);
    base = mix(vec3(0.13, 0.08, 0.05), vec3(0.32, 0.21, 0.13), g * 0.55 + rings * 0.3);
    spec = 0.06; shine = 8.0;
  } else if (N.y > 0.5) {
    // the face: the glyph stands polished from printing, its counters hold old ink
    float s = vMeta.x;
    vec2 c = vec2(mod(s, uCols), floor(s / uCols));
    vec2 a = (c + clamp(vUV, 0.02, 0.98)) / uCols;
    float h = face(a, 0.0);
    float e = 1.5 / (uCell * uCols);
    float hx = face(a + vec2(e, 0.0), 1.0) - face(a - vec2(e, 0.0), 1.0);
    float hz = face(a + vec2(0.0, e), 1.0) - face(a - vec2(0.0, e), 1.0);
    N = normalize(vec3(-hx * 1.4, 1.0, -hz * 1.4));
    vec2 d = abs(vUV - 0.5);
    float rim = smoothstep(0.435, 0.5, max(d.x, d.y));
    vec2 side = d.x > d.y ? vec2(sign(vUV.x - 0.5), 0.0) : vec2(0.0, sign(vUV.y - 0.5));
    N = normalize(mix(N, normalize(vec3(side.x, 0.6, side.y)), rim * 0.9));
    float stroke = smoothstep(0.25, 0.75, h);
    vec3 inked = vec3(0.035, 0.034, 0.033) * (0.7 + 0.6 * grain);
    vec3 polished = vec3(0.8, 0.775, 0.735) * (0.86 + 0.24 * seed) * (0.88 + 0.24 * grain);
    base = mix(inked, polished, stroke);
    base = mix(base, vec3(0.3, 0.295, 0.285) * (0.8 + 0.4 * grain), rim * 0.6 * (1.0 - stroke));
    spec = mix(0.08, 1.0, stroke) + rim * 0.5; shine = mix(8.0, 48.0, stroke);
    sheen = 0.3 * stroke;
  } else {
    // the body's sides, darker the deeper they stand between their neighbours
    float lit = smoothstep(-0.9, vTop, vW.y);
    base = vec3(0.21, 0.205, 0.198) * (0.84 + 0.3 * seed) * (0.04 + 0.96 * lit * lit) * (0.8 + 0.4 * grain);
    spec = 0.45 * lit * lit; shine = 24.0;
  }
  float diff = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float nh = max(dot(N, H), 0.0);
  float sp = pow(nh, shine) * spec + pow(nh, 5.0) * sheen;
  vec3 amb = vec3(0.1, 0.105, 0.12) * (0.6 + 0.4 * N.y);
  vec3 col = base * (amb + 1.35 * diff * uLamp) + sp * uLamp * 0.9;
  o = vec4(col, 1.0);
}`;

const QUAD_VS = `#version 300 es
layout(location=0) in vec2 p;
out vec2 vUV;
void main() { vUV = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

// the depth of field: sharp along the focus line, softer above and below it, one axis a pass
const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uDir;
uniform float uFocus, uReach, uMax;
out vec4 o;
void main() {
  float r = uMax * smoothstep(0.0, uReach, abs(vUV.y - uFocus));
  vec3 acc = vec3(0.0); float wsum = 0.0;
  for (int i = -6; i <= 6; i++) {
    float t = float(i) / 6.0;
    float w = exp(-t * t * 2.5);
    acc += texture(uSrc, vUV + uDir * t * r).rgb * w;
    wsum += w;
  }
  o = vec4(acc / wsum, 1.0);
}`;

// the last pass: a vignette and a still grain, as a photograph of the case has
const FINISH_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uRes;
out vec4 o;
float hash(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 c = texture(uSrc, vUV).rgb;
  vec2 q = (vUV - 0.5) * vec2(1.0, 1.25);
  c *= 1.0 - 0.6 * dot(q, q);
  c += (hash(floor(vUV * uRes)) - 0.5) * 0.025;
  c = pow(max(c, 0.0), vec3(1.0 / 1.15));
  o = vec4(c, 1.0);
}`;

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** A perspective camera at `eye` looking at `at`, with its basis kept for picking. */
function camera(eye: V3, at: V3, fov: number, aspect: number) {
  const f = 1 / Math.tan(fov / 2), near = 0.5, far = 80, nf = 1 / (near - far);
  const z = norm(sub(eye, at)), x = norm(cross([0, 1, 0], z)), y = cross(z, x);
  const P = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  const Vw = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
  const vp = new Float32Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += P[k * 4 + j] * Vw[i * 4 + k];
      vp[i * 4 + j] = s;
    }
  return { vp, x, y, z, t: Math.tan(fov / 2), aspect };
}

/** Draws the characters into an atlas one to a cell, white and mirrored, as type is cast. */
export function atlas(chars: string[], family: string): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = cv.height = CELL * COLS;
  const ctx = cv.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `${Math.round(CELL * 0.8)}px ${family}`;
  chars.slice(0, SLOTS).forEach((ch, i) => {
    const m = ctx.measureText(ch);
    // centred on its ink, so every face sits square on its body
    const dy = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.save();
    ctx.translate((i % COLS) * CELL + CELL / 2, Math.floor(i / COLS) * CELL + CELL / 2);
    ctx.scale(-1, 1);
    ctx.fillText(ch, 0, dy);
    ctx.restore();
  });
  return cv;
}

export class TypeCase {
  private gl: WebGL2RenderingContext;
  private box: WebGLProgram;
  private blur: WebGLProgram;
  private finish: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private quad: WebGLVertexArrayObject;
  private instBuf: WebGLBuffer;
  private metaBuf: WebGLBuffer;
  private tex: [WebGLTexture, WebGLTexture];
  private fbo: { fb: WebGLFramebuffer; tex: WebGLTexture; depth: WebGLRenderbuffer }[] = [];
  private u = new Map<string, WebGLUniformLocation | null>();
  private sorts: Sort[] = [];
  private count = 0;
  private meta = new Float32Array(0);
  private cur = new Float32Array(0); // each sort's height now
  private vel = new Float32Array(0);
  private goal = new Float32Array(0); // and the height it is going to
  private from = new Float64Array(0); // when it starts going there
  private w = 1;
  private h = 1;
  private eye: V3 = [0, 9, 9];
  private cam = camera([0, 9, 9], [0, 0, 0], 0.5, 1);
  private light: V3 = [-1.4, 1.0, -0.9];
  private aimAt: V3 = [-1.4, 1.0, -0.9];
  private hover = -1;
  private focus = 0.46; // the screen height (0 at the foot) the depth of field is sharp at
  private raf = 0;
  private last = 0;
  private t0 = performance.now();
  private until = 0; // a recast keeps frames coming until this time
  private still: boolean;
  private shown = false;
  private sized = false; // the atlas textures hold a whole atlas
  private due: { at: number; slot: number; face: HTMLCanvasElement }[] = []; // faces cast, waiting for their dip
  visible = true;
  onFirst?: () => void;

  constructor(private canvas: HTMLCanvasElement, still: boolean) {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, depth: true });
    if (!gl) throw new Error("WebGL2 is unavailable");
    this.gl = gl;
    this.still = still;
    this.box = this.program(VS, FS);
    this.blur = this.program(QUAD_VS, BLUR_FS);
    this.finish = this.program(QUAD_VS, FINISH_FS);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.geometry();
    this.instBuf = this.instanced(2);
    this.metaBuf = this.instanced(3);
    this.quad = gl.createVertexArray()!;
    gl.bindVertexArray(this.quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.tex = [this.texture(), this.texture()];
  }

  private program(vs: string, fs: string) {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
    return p;
  }

  private loc(p: WebGLProgram, name: string) {
    const key = `${p === this.box ? "b" : p === this.blur ? "l" : "f"}${name}`;
    if (!this.u.has(key)) this.u.set(key, this.gl.getUniformLocation(p, name));
    return this.u.get(key)!;
  }

  private instanced(at: number) {
    const gl = this.gl;
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(at, 1);
    return b;
  }

  /** A unit block without its foot: the face on top and four sides, y from 0 to 1. */
  private geometry() {
    const gl = this.gl;
    const v: number[] = [], idx: number[] = [];
    const quad = (q: number[][], n: number[]) => {
      const k = v.length / 6;
      for (const c of q) v.push(c[0], c[1], c[2], n[0], n[1], n[2]);
      idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
    };
    const a = -0.5, b = 0.5;
    quad([[a, 1, a], [a, 1, b], [b, 1, b], [b, 1, a]], [0, 1, 0]);
    quad([[a, 0, b], [b, 0, b], [b, 1, b], [a, 1, b]], [0, 0, 1]);
    quad([[b, 0, a], [a, 0, a], [a, 1, a], [b, 1, a]], [0, 0, -1]);
    quad([[a, 0, a], [a, 0, b], [a, 1, b], [a, 1, a]], [-1, 0, 0]);
    quad([[b, 0, b], [b, 0, a], [b, 1, a], [b, 1, b]], [1, 0, 0]);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  }

  private texture() {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return t;
  }

  private upload(t: WebGLTexture, img: HTMLCanvasElement) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.sized = true;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const an = gl.getExtension("EXT_texture_filter_anisotropic");
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  /** The sorts, standing at `heights` (their own tops when left out), and the tray's four walls
   * around them. */
  set(sorts: Sort[], tray: Tray, heights?: number[]) {
    const gl = this.gl;
    this.sorts = sorts;
    const n = sorts.length;
    const mx = (tray.x0 + tray.x1) / 2, mz = (tray.z0 + tray.z1) / 2;
    const walls = [
      [tray.x0 - 0.5, mz, 0.9, tray.z1 - tray.z0 + 1.9],
      [tray.x1 + 0.5, mz, 0.9, tray.z1 - tray.z0 + 1.9],
      [mx, tray.z0 - 0.5, tray.x1 - tray.x0 + 0.1, 0.9],
      [mx, tray.z1 + 0.5, tray.x1 - tray.x0 + 0.1, 0.9],
    ];
    this.count = n + walls.length;
    const inst = new Float32Array(this.count * 4);
    this.meta = new Float32Array(this.count * 4);
    this.cur = new Float32Array(n);
    this.vel = new Float32Array(n);
    this.goal = new Float32Array(n);
    this.from = new Float64Array(n);
    this.hover = -1;
    sorts.forEach((s, i) => {
      const y = heights?.[i] ?? s.top;
      inst.set([s.x, s.z, SIZE, SIZE], i * 4);
      this.meta.set([s.slot, y, s.seed, -1e9], i * 4);
      this.cur[i] = this.goal[i] = y;
    });
    walls.forEach((wl, k) => {
      inst.set(wl, (n + k) * 4);
      this.meta.set([-1, 0.7, 0.5, -1e9], (n + k) * 4);
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.meta, gl.DYNAMIC_DRAW);
    this.wake();
  }

  /** Sends each sort to its own top after `delay` ms; of those that move, each starts `stagger`
   * ms after the one before. */
  settle(stagger = 0, delay = 0) {
    const now = performance.now() + delay;
    let k = 0;
    this.sorts.forEach((s, i) => {
      const top = s.top + (i === this.hover ? LIFT : 0);
      if (this.still) this.cur[i] = top;
      else if (top !== this.goal[i]) this.from[i] = now + k++ * stagger;
      this.goal[i] = top;
    });
    this.wake();
  }

  /** The faces from a new atlas: all at once the first time, then in a wave from the left. */
  recast(img: HTMLCanvasElement, first: boolean) {
    if (first || this.still) {
      this.upload(this.tex[0], img);
      this.upload(this.tex[1], img);
      for (let i = 0; i < this.sorts.length; i++) this.meta[i * 4 + 3] = -1e9;
      this.pushMeta();
      return this.wake();
    }
    // the faces showing become the old ones, and the new ones land sort by sort
    const showing = this.tex[1];
    this.tex[1] = this.tex[0];
    this.tex[0] = showing;
    this.upload(this.tex[1], img);
    const t = performance.now() - this.t0;
    let lo = Infinity, hi = -Infinity;
    for (const s of this.sorts) {
      lo = Math.min(lo, s.x);
      hi = Math.max(hi, s.x);
    }
    this.sorts.forEach((s, i) => (this.meta[i * 4 + 3] = t + ((s.x - lo) / Math.max(1, hi - lo)) * RECAST_MS + s.seed * 140));
    this.pushMeta();
    this.until = performance.now() + RECAST_MS + DIP_MS + 160;
    this.wake();
  }

  /** Casts one character's face anew from `draw`, which paints it white and mirrored into a
   * CELL-pixel square. Every sort holding the character dips, and the new face lands at the
   * bottom of the dip. */
  castSlot(slot: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void) {
    if (!this.sized) return;
    const face = document.createElement("canvas");
    face.width = face.height = CELL;
    draw(face.getContext("2d")!, CELL);
    const now = performance.now();
    if (this.still) {
      this.due.push({ at: now, slot, face });
      return this.wake();
    }
    const t = now - this.t0;
    this.sorts.forEach((s, i) => {
      if (s.slot === slot) this.meta[i * 4 + 3] = t;
    });
    this.pushMeta();
    this.due.push({ at: now + DIP_MS / 2, slot, face });
    this.until = Math.max(this.until, now + DIP_MS + 120);
    this.wake();
  }

  /** The faces whose dip has reached its bottom, into both atlases at once. */
  private land(now: number) {
    if (!this.due.length) return false;
    const gl = this.gl;
    const ready = this.due.filter((d) => d.at <= now);
    if (!ready.length) return true;
    this.due = this.due.filter((d) => d.at > now);
    for (const t of this.tex) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const { slot, face } of ready) gl.texSubImage2D(gl.TEXTURE_2D, 0, (slot % COLS) * CELL, Math.floor(slot / COLS) * CELL, gl.RGBA, gl.UNSIGNED_BYTE, face);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    return this.due.length > 0;
  }

  /** The pointer in the canvas's own 0 to 1 coordinates, or null when it leaves. The lamp swings
   * low over the side of the case the pointer is on, and the sort under it lifts. */
  point(nx: number | null, ny = 0, lift = true) {
    if (nx === null) return this.lift(-1);
    this.aimAt = [(nx - 0.5) * 3.2, 0.85 + 0.4 * ny, (ny - 0.75) * 2.4];
    if (this.still) this.light = [...this.aimAt];
    this.lift(lift ? this.pick(nx, ny) : -1);
    this.wake();
  }

  private lift(i: number) {
    if (i === this.hover) return;
    const was = this.hover;
    this.hover = i;
    const now = performance.now();
    for (const j of [was, i]) {
      if (j < 0) continue;
      this.goal[j] = this.sorts[j].top + (j === i ? LIFT : 0);
      this.from[j] = now;
      if (this.still) this.cur[j] = this.goal[j];
    }
    this.wake();
  }

  /** The sort whose face is under a point of the canvas, found on the plane of the case's top. */
  private pick(nx: number, ny: number) {
    const { x, y, z, t, aspect } = this.cam;
    const sx = (nx * 2 - 1) * t * aspect, sy = (1 - ny * 2) * t;
    const d: V3 = [x[0] * sx + y[0] * sy - z[0], x[1] * sx + y[1] * sy - z[1], x[2] * sx + y[2] * sy - z[2]];
    if (d[1] >= 0) return -1;
    const k = -this.eye[1] / d[1];
    const px = this.eye[0] + d[0] * k, pz = this.eye[2] + d[2] * k;
    let best = -1;
    this.sorts.forEach((s, i) => {
      if (Math.abs(s.x - px) <= 0.5 && Math.abs(s.z - pz) <= 0.5 && s.top >= 0) best = i;
    });
    return best;
  }

  private pushMeta() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.meta);
  }

  resize(w: number, h: number, dpr: number) {
    const gl = this.gl;
    this.w = Math.max(1, Math.round(w * dpr));
    this.h = Math.max(1, Math.round(h * dpr));
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    for (const f of this.fbo) {
      gl.deleteFramebuffer(f.fb);
      gl.deleteTexture(f.tex);
      gl.deleteRenderbuffer(f.depth);
    }
    this.fbo = [0, 1].map(() => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.w, this.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const depth = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.w, this.h);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      return { fb, tex, depth };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // a tall screen looks down more steeply from nearer, so the case still fills it, and a
    // band (the converter's) looks down on a strip of it from higher
    const shape = w < h ? "tall" : w / h > 2.2 ? "band" : "wide";
    this.focus = shape === "tall" ? 0.42 : shape === "band" ? 0.5 : 0.46;
    this.eye = { tall: [0, 10.5, 5.2] as V3, band: [0, 10, 5] as V3, wide: [0, 7.6, 8.4] as V3 }[shape];
    const at: V3 = shape === "tall" ? [0, 0, -0.6] : shape === "band" ? [0, 0, -1.4] : [0, 0, -0.4];
    this.cam = camera(this.eye, at, { tall: 0.72, band: 0.3, wide: 0.48 }[shape], w / h);
    this.wake();
  }

  /** Asks for a frame; frames keep coming until nothing moves. */
  wake() {
    if (this.raf === 0) this.raf = requestAnimationFrame(this.loop);
  }

  private loop = (now: number) => {
    if (this.raf < 0) return;
    this.raf = 0;
    const dt = Math.min(1 / 30, this.last ? (now - this.last) / 1000 : 1 / 60);
    this.last = now;
    let busy = performance.now() < this.until;
    if (this.land(performance.now())) busy = true;
    for (let k = 0; k < 3; k++) {
      const d = this.aimAt[k] - this.light[k];
      if (Math.abs(d) > 1e-3) busy = true;
      this.light[k] += d * LAMP_K;
    }
    let moved = false;
    const t = performance.now();
    for (let i = 0; i < this.sorts.length; i++) {
      if (t < this.from[i]) {
        busy = true;
        continue;
      }
      const x = this.cur[i] - this.goal[i];
      if (Math.abs(x) < 1e-4 && Math.abs(this.vel[i]) < 1e-3) {
        if (this.meta[i * 4 + 1] !== this.goal[i]) {
          this.cur[i] = this.meta[i * 4 + 1] = this.goal[i];
          this.vel[i] = 0;
          moved = true;
        }
        continue;
      }
      this.vel[i] += (-K * x - C * this.vel[i]) * dt;
      this.cur[i] += this.vel[i] * dt;
      this.meta[i * 4 + 1] = this.cur[i];
      moved = busy = true;
    }
    if (moved) this.pushMeta();
    this.frame();
    if (busy && this.visible) this.raf = requestAnimationFrame(this.loop);
    else this.last = 0;
  };

  private frame() {
    if (!this.visible || !this.count) return;
    const gl = this.gl;
    const b = this.box;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo[0].fb);
    gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(0.012, 0.011, 0.01, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.useProgram(b);
    gl.uniformMatrix4fv(this.loc(b, "uVP"), false, this.cam.vp);
    gl.uniform1f(this.loc(b, "uDepth"), DEPTH);
    gl.uniform1f(this.loc(b, "uT"), performance.now() - this.t0);
    gl.uniform1f(this.loc(b, "uDip"), DIP_MS);
    gl.uniform1f(this.loc(b, "uCols"), COLS);
    gl.uniform1f(this.loc(b, "uCell"), CELL);
    gl.uniform3fv(this.loc(b, "uLight"), this.light);
    gl.uniform3fv(this.loc(b, "uEye"), this.eye);
    gl.uniform3fv(this.loc(b, "uLamp"), [1.0, 0.88, 0.72]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[0]);
    gl.uniform1i(this.loc(b, "uOld"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tex[1]);
    gl.uniform1i(this.loc(b, "uNew"), 1);
    gl.bindVertexArray(this.vao);
    gl.drawElementsInstanced(gl.TRIANGLES, 30, gl.UNSIGNED_SHORT, 0, this.count);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.quad);
    const l = this.blur;
    gl.useProgram(l);
    gl.uniform1f(this.loc(l, "uFocus"), this.focus);
    gl.uniform1f(this.loc(l, "uReach"), 0.5);
    gl.uniform1f(this.loc(l, "uMax"), 0.014);
    gl.uniform1i(this.loc(l, "uSrc"), 0);
    gl.activeTexture(gl.TEXTURE0);
    const pass = (src: WebGLTexture, dst: WebGLFramebuffer, dir: number[]) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.uniform2fv(this.loc(l, "uDir"), dir);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    pass(this.fbo[0].tex, this.fbo[1].fb, [this.h / this.w, 0]);
    pass(this.fbo[1].tex, this.fbo[0].fb, [0, 1]);
    const f = this.finish;
    gl.useProgram(f);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.fbo[0].tex);
    gl.uniform1i(this.loc(f, "uSrc"), 0);
    gl.uniform2fv(this.loc(f, "uRes"), [this.w, this.h]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (!this.shown) {
      this.shown = true;
      this.onFirst?.();
    }
  }

  /** Stops drawing. The context stays alive: a canvas has one, and a remount draws on it again. */
  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = -1;
  }
}
