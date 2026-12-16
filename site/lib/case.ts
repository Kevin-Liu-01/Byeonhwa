// A type case drawn with WebGL2: one sort of type metal for every glyph of the font, standing in
// the trays of a wooden case on a bench, under one lamp. Each sort's glyph is cast on its face,
// reading the right way round or turned over to read mirrored as real type does, polished where
// it prints and inked in its counters. The lamp casts shadows, the polished metal reflects the
// room, and the lens is focused where the view circles. A cast sends a sort up out of the case
// molten, throwing sparks and embers: the metal churns, then a dark skin closes
// over it and the last heat shows in its cracks, ahead of the glyph, so the glyph shows written in
// fire before it sets. The sort drops back under its own weight while its heat flickers on the
// sorts around it and the air above it shimmers. The view opens straight down on the case and comes
// down over the type to read it, and a person may choose a view: across the rows, straight down,
// low among the type, or the whole case. The lens pulls focus to the sort the pointer rests
// on. Nothing is drawn while nothing moves.

import { Orbit, type Pose } from "./orbit";
import type { View } from "./cast";

export type Sort = { x: number; z: number; slot: number; seed: number; quad?: boolean };
export type Wall = { x: number; z: number; w: number; d: number; top: number };
export type Bounds = { x0: number; x1: number; z0: number; z1: number };
export type Layout = { sorts: Sort[]; walls: Wall[]; bounds: Bounds };
/** Paints one face white on black into a square `size` pixels across at the context's origin. */
export type Paint = (ctx: CanvasRenderingContext2D, slot: number, size: number) => void;

export const COLS = 95; // atlas cells a row: 9,025 cells, one for each of the 8,926 glyphs and the blank
export const BLANK = COLS * COLS - 1; // the last cell stays empty, for a quad
const SIZE = 0.94; // a sort's face, on a pitch of 1
const FLOOR = 1.4; // how far below the type the bench is
const QUAD = -0.3; // a quad stands lower than type, so it never prints
const LIFT = 0.12; // the sort under the pointer lifts this far
const PICKED = 1.25; // and a picked sort this far
const HOLD_PITCH = 1.38; // a sort held up is seen from nearly straight above, where its glyph reads best
// a sort's spring: its stiffness, and a damping a little under critical; a sort picked up or
// put back moves on a softer one, so it is lifted rather than flicked
const K = 230;
const C = 24;
const K_HELD = 60;
const C_HELD = 13;
const LAMP_K = 0.08;
export const FOV = 0.5;
const CAST_MS = 2600; // a cast's whole motion, from rising molten to its glyph's last smoulder
const FACE_AT = 140; // ms into a cast when its new face lands, the metal at its hottest
const SPARKS = 2048; // sparks and embers alive at once, at most
// the springs of the page's own moves (orbit.ts): the opening tilt, the casting followed, the
// whole case, a sort held up and the way back from it, and the turn to look down under the
// about sheet
const W_OPEN = 1.15;
const W_PRESS = 3.2;
const W_FOLLOW = 1.6;
const LEAD = 2 / W_FOLLOW; // a spring this stiff trails a steady sweep by this many seconds of it
const W_WHOLE = 1.4;
const W_SORT = 2.6;
const W_BACK = 2.2;
const W_CHOSEN = 2.0; // a view a person chose
const BEARING = -0.6; // the views looking across the case turn this far, so its rows run off at a slant
const FOCUS_K = 5; // how quickly the lens pulls focus, per second
const LENS_LEVELS = 4; // the smaller copies of the picture the lens blurs from
const SHADOW = 2048;
const MIP_MS = 160; // the atlas's smaller levels catch up with new faces this often
const POUR_MS = 4; // a frame starts casts for at most this long, after its first
const PIXELS = 3.4e6; // the most pixels a frame is drawn at
const TURN_MS = 420; // how long a face takes to turn over to read mirrored or back
const TURN_SPREAD = 9; // ms a face turns after its neighbour one unit nearer where the view is

// a cast's heat over its age a in ms: white at once, held while the metal is poured, then
// cooling; and what glows, the heat with a last smoulder that dies slowly after it
const HEAT = `
float heat(float a) {
  if (a < 0.0) return 0.0;
  return smoothstep(0.0, 90.0, a) * exp(-max(a - 220.0, 0.0) / 420.0);
}
float burn(float a) {
  if (a < 0.0) return 0.0;
  return heat(a) + 0.18 * smoothstep(220.0, 600.0, a) * exp(-max(a - 600.0, 0.0) / 1200.0);
}`;

const VS = `#version 300 es
layout(location=0) in vec3 p;
layout(location=1) in vec3 n;
layout(location=2) in vec4 inst;   // x, z, width, depth
layout(location=3) in vec4 meta;   // slot (-1 wood, -2 the bench), top, seed, cast time
layout(location=4) in float power; // a cast's heat; below 0 the face is blank until it is cast
uniform mat4 uVP, uLVP;
uniform float uDepth, uT;
uniform vec4 uTurn; // whether the faces read mirrored, when they turned (ms), and where from
out vec3 vN; out vec3 vW; out vec2 vUV; flat out vec4 vMeta; out float vTop; out float vAge; out float vPow; out float vForm; out vec4 vLS; flat out float vTurn;
// a cast: the sort rises out of the case, holds while its face sets, then drops under its own
// weight and settles with a small rebound
float rise(float a) {
  if (a < 0.0) return 0.0;
  float up = 1.0 - pow(1.0 - clamp(a / 260.0, 0.0, 1.0), 3.0);
  float fall = clamp((a - 600.0) / 300.0, 0.0, 1.0);
  float b = clamp((a - 900.0) / 480.0, 0.0, 1.0);
  return 0.9 * up * (1.0 - fall * fall) - 0.06 * sin(b * 6.28318) * (1.0 - b) * (1.0 - b);
}
${HEAT}
void main() {
  float a = uT - meta.w;
  float top = meta.y;
  float pw = 0.0, form = 1.0;
  if (meta.x >= 0.0) {
    pw = abs(power);
    top += rise(a) * pw;
    // the new face takes its form as its glyph cools; the old face is gone the moment the
    // metal pours
    form = a < 0.0 ? step(0.0, power) : a >= ${FACE_AT}.0 ? 1.0 - smoothstep(0.15, 0.55, heat(a * 0.7)) : 0.0;
  }
  float bottom = meta.x < -1.5 ? top - 1.0 : -uDepth;
  vec3 w = vec3(inst.x + p.x * inst.z, mix(bottom, top, p.y), inst.y + p.z * inst.w);
  vN = n; vW = w; vUV = p.xz + 0.5; vMeta = meta; vTop = top; vAge = a; vPow = pw; vForm = form;
  // a face turns over in a wave out from where the view was: its glyph narrows to a line and
  // widens the other way round. 1 reads the right way round, -1 mirrored.
  float tp = smoothstep(0.0, 1.0, clamp((uT - uTurn.y - distance(inst.xy, uTurn.zw) * ${TURN_SPREAD}.0) / ${TURN_MS}.0, 0.0, 1.0));
  vTurn = (uTurn.x > 0.5 ? 1.0 : -1.0) * cos(3.14159265 * tp);
  vLS = uLVP * vec4(w, 1.0);
  gl_Position = uVP * vec4(w, 1.0);
}`;

const DEPTH_FS = `#version 300 es
precision mediump float;
void main() {}`;

const FS = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vN; in vec3 vW; in vec2 vUV; flat in vec4 vMeta; in float vTop; in float vAge; in float vPow; in float vForm; in vec4 vLS; flat in float vTurn;
uniform sampler2D uFaces;
uniform sampler2DShadow uShadow;
uniform float uCols, uCell, uFocus, uAperture, uFogNear, uFogFar, uHeatPow, uTexel, uT;
uniform vec3 uLight, uEye, uLamp, uHeatPos, uBack, uPool;
uniform vec4 uHold; // the held sort's face, and how strongly it burns
uniform float uHoldSlot;
out vec4 o;
float hash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 q) {
  vec2 i = floor(q), f = fract(q); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float faceAt(vec2 a, float bias) { return texture(uFaces, a, bias).r; }
float shadowAt(vec3 N, vec3 L) {
  vec3 q = vLS.xyz / vLS.w * 0.5 + 0.5;
  if (q.x <= 0.0 || q.x >= 1.0 || q.y <= 0.0 || q.y >= 1.0 || q.z >= 1.0) return 1.0;
  float bias = 0.0006 + 0.0016 * (1.0 - max(dot(N, L), 0.0));
  float s = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 off = (vec2(float(i & 1), float(i >> 1)) - 0.5) * 1.6 * uTexel;
    s += texture(uShadow, vec3(q.xy + off, q.z - bias));
  }
  return s * 0.25;
}
// a dark workshop, and the lamp's shade over the bench as the one bright thing metal reflects
vec3 room(vec3 R, vec3 L) {
  vec3 c = mix(vec3(0.006, 0.0055, 0.005), vec3(0.04, 0.036, 0.032), smoothstep(-0.2, 1.0, R.y));
  float shade = smoothstep(0.88, 0.99, dot(R, normalize(L + vec3(0.0, 0.5, 0.0))));
  return c + uLamp * shade * 2.4;
}
// molten type metal by its heat: gold, then amber, orange, and a dull blood red that lingers
// as it dies. Even at its hottest it stays gold, so the churn of the metal still shows.
vec3 glow(float h) {
  vec3 c = mix(vec3(0.22, 0.008, 0.004), vec3(0.85, 0.12, 0.02), smoothstep(0.0, 0.35, h));
  c = mix(c, vec3(1.0, 0.34, 0.05), smoothstep(0.3, 0.65, h));
  c = mix(c, vec3(1.0, 0.52, 0.14), smoothstep(0.6, 0.88, h));
  c = mix(c, vec3(1.0, 0.58, 0.22), smoothstep(0.88, 1.1, h));
  return c * h * (0.3 + 1.0 * h);
}
// how hot a point of metal burns at heat h, q its place in world units. Liquid metal churns;
// as it cools a dark skin closes over it, as much as \`crust\` lets, so the last of its heat
// shows in the skin's cracks. Each sort's fire flickers on its own.
float lava(vec2 q, float h, float seed, float crust) {
  if (h < 0.002) return 0.0;
  vec2 w = q * 2.6 + vec2(noise(q * 1.3 + uT * 0.0005), noise(q * 1.3 - uT * 0.0004 + 7.3)) * 1.4;
  float churn = noise(w) * 0.6 + noise(w * 2.1 + 3.1) * 0.4;
  float crack = pow(1.0 - abs(2.0 * noise(w * 1.6 + 11.0) - 1.0), 5.0);
  float skin = (1.0 - smoothstep(0.35, 0.95, h)) * crust;
  float flick = 0.84 + 0.3 * noise(vec2(seed * 53.0, uT * 0.007));
  return h * flick * mix(0.7 + 0.6 * churn, 0.12 + 1.25 * crack, skin);
}
${HEAT}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(uEye - vW);
  vec3 L = normalize(uLight);
  float seed = vMeta.z;
  float grain = noise(vW.xz * 38.0 + seed * 17.0) * 0.55 + noise(vW.xz * 7.0 + seed * 3.0) * 0.45;
  vec3 albedo, F0;
  float shine, refl, ao = 1.0;
  vec3 fire = vec3(0.0); // the light of the metal's own heat
  // the fire reaches each point of the metal a little before or after its sort's own time, so
  // it creeps across the faces
  bool hot = vPow > 0.0 && vAge > -500.0 && vAge < ${CAST_MS + 2000}.0;
  float age = hot ? vAge + (noise(vW.xz * 0.9 + 4.0) - 0.5) * 320.0 + (noise(vW.xz * 3.1) - 0.5) * 140.0 : vAge;
  bool held = uHold.w > 0.0 && abs(vMeta.x - uHoldSlot) < 0.5;
  if (vMeta.x < -1.5) {
    // the bench: dark oiled wood, its grain running across
    float g = noise(vec2(vW.x * 0.22, vW.z * 5.0)) * 0.6 + noise(vec2(vW.x * 1.1, vW.z * 19.0)) * 0.4;
    albedo = mix(vec3(0.011, 0.0085, 0.007), vec3(0.04, 0.029, 0.021), g);
    F0 = vec3(0.03); shine = 40.0; refl = 0.3;
  } else if (vMeta.x < 0.0) {
    // the case's wood, its grain running along each wall
    float along = abs(vN.x) > 0.5 ? vW.z : vW.x;
    float g = noise(vec2(along * 0.9, (vW.y + vW.x * 0.07 + vW.z * 0.07) * 24.0));
    float rings = 0.5 + 0.5 * sin(vW.y * 46.0 + g * 7.0 + along * 0.4);
    albedo = mix(vec3(0.026, 0.018, 0.013), vec3(0.085, 0.058, 0.04), g * 0.55 + rings * 0.3);
    F0 = vec3(0.03); shine = 18.0; refl = 0.1;
  } else if (N.y > 0.5) {
    // the face: the glyph stands polished from printing, its counters hold old ink, and a
    // face still blank or molten is plain bright metal
    float s = vMeta.x;
    vec2 c = vec2(mod(s, uCols), floor(s / uCols));
    float turn = vTurn < 0.0 ? -1.0 : 1.0;
    float u = 0.5 + (vUV.x - 0.5) * turn / max(abs(vTurn), 0.001);
    float inside = step(abs(u - 0.5), 0.47);
    vec2 a = (c + clamp(vec2(u, vUV.y), 0.03, 0.97)) / uCols;
    float f = vForm;
    float mask = faceAt(a, 0.0) * inside;
    float h = mask * f;
    // once the new face is in, its field cools first and crusts over, and its glyph last, so
    // the glyph burns on alone in fire, hottest down the middle of its strokes
    if (hot) {
      bool landed = vAge >= ${FACE_AT}.0;
      float field = burn(landed ? age * 2.2 : age) * vPow;
      float glyph = burn(landed ? age * 0.7 : age) * vPow * (0.8 + 0.45 * faceAt(a, 3.0));
      fire = glow(mix(lava(vW.xz, field, seed, 1.0), lava(vW.xz, glyph, seed, 0.35), smoothstep(0.3, 0.7, mask)));
    }
    // a sort held up burns on as an ember, breathing: its glyph glows gold and its face glows
    // in the cracks of a dark skin
    if (held) {
      float g = smoothstep(0.3, 0.7, mask);
      float k = uHold.w * (0.8 + 0.2 * sin(uT * 0.0021 + seed * 6.0));
      fire += glow(lava(vW.xz, k * mix(0.3, 0.72 * (0.8 + 0.45 * faceAt(a, 3.0)), g), seed, mix(1.0, 0.4, g)));
    }
    float e = 1.0 / (uCell * uCols);
    float hx = (faceAt(a + vec2(e, 0.0), 0.6) - faceAt(a - vec2(e, 0.0), 0.6)) * f * inside * turn;
    float hz = (faceAt(a + vec2(0.0, e), 0.6) - faceAt(a - vec2(0.0, e), 0.6)) * f * inside;
    N = normalize(vec3(-hx * 1.8, 1.0, -hz * 1.8));
    vec2 d = abs(vUV - 0.5);
    float rim = smoothstep(0.44, 0.5, max(d.x, d.y));
    vec2 side = d.x > d.y ? vec2(sign(vUV.x - 0.5), 0.0) : vec2(0.0, sign(vUV.y - 0.5));
    N = normalize(mix(N, normalize(vec3(side.x, 0.7, side.y)), rim * 0.85));
    float stroke = smoothstep(0.3, 0.7, h);
    vec3 metal = vec3(0.66, 0.64, 0.6) * (0.88 + 0.22 * seed) * (0.9 + 0.2 * grain);
    vec3 ink = vec3(0.01, 0.0095, 0.009) * (0.7 + 0.6 * grain);
    albedo = mix(ink, metal * 0.5, stroke);
    albedo = mix(albedo, vec3(0.1, 0.098, 0.094), rim * 0.6 * (1.0 - stroke));
    F0 = mix(vec3(0.035), metal, stroke);
    shine = mix(12.0, 110.0, stroke);
    refl = mix(0.04, 1.0, stroke);
    // a face not yet cast is the dark, dull grey of metal straight from the mould
    float raw = 1.0 - f;
    albedo = mix(albedo, metal * 0.03 * (0.6 + 0.8 * grain), raw);
    F0 = mix(F0, metal * 0.06, raw);
    shine = mix(shine, 10.0, raw);
    refl = mix(refl, 0.04, raw);
    // a sort held up dulls under its heat, so its fire shows
    if (held) {
      albedo *= 1.0 - 0.7 * uHold.w;
      F0 *= 1.0 - 0.75 * uHold.w;
      refl *= 1.0 - 0.8 * uHold.w;
    }
  } else {
    // the body's sides, darker the deeper they stand among their neighbours, with the nick a
    // founder cuts across the front of a sort
    float lit = smoothstep(-1.0, vTop, vW.y);
    ao = 0.04 + 0.96 * lit * lit;
    float nick = vN.z > 0.5 ? 1.0 - smoothstep(0.015, 0.04, abs(vW.y - (vTop - 0.5))) : 0.0;
    vec3 metal = vec3(0.4, 0.39, 0.37) * (0.84 + 0.3 * seed) * (0.8 + 0.4 * grain);
    albedo = metal * 0.45 * (1.0 - nick * 0.7);
    F0 = metal * 0.6; shine = 30.0; refl = 0.35 * (1.0 - nick);
    // the sides run cooler than the face, so each sort keeps its form
    float sideHeat = (hot ? burn(age) * vPow : 0.0) + (held ? uHold.w * 0.45 : 0.0);
    fire = glow(lava(vec2(vW.x + vW.z, vW.y * 1.5), sideHeat, seed, 1.0)) * 0.32 * mix(0.4, 1.0, smoothstep(vTop - 1.0, vTop, vW.y));
  }
  float sh = shadowAt(N, L);
  float diff = max(dot(N, L), 0.0) * sh;
  vec3 H = normalize(L + V);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  vec3 spec = F * pow(max(dot(N, H), 0.0), shine) * (shine + 8.0) / 25.0 * diff;
  vec3 Fv = F0 + (1.0 - F0) * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  vec3 amb = mix(vec3(0.01, 0.01, 0.012), vec3(0.045, 0.043, 0.046), N.y * 0.5 + 0.5);
  // the lamp's pool of light, falling away into the dark of the room
  vec2 dp = vW.xz - uPool.xy;
  float pool = 0.04 + 0.96 * exp(-dot(dp, dp) / (uPool.z * uPool.z));
  // a faint cool fill from where the person stands, so no face is wholly black
  float fill = max(dot(N, normalize(vec3(V.x, 0.7, V.z))), 0.0);
  vec3 col = albedo * (amb * ao + fill * vec3(0.05, 0.056, 0.066) * ao + diff * uLamp * 2.4 * pool) + spec * uLamp * 2.0 * pool + room(reflect(-V, N), L) * Fv * refl * mix(ao, 1.0, sh * 0.3) * pool;
  // the sorts being cast light the case around them, flickering as a fire does
  vec3 dh = uHeatPos - vW;
  float dd = dot(dh, dh);
  float flame = 0.78 + 0.34 * noise(vec2(uT * 0.008, 3.7)) + 0.12 * noise(vec2(uT * 0.031, 9.1));
  col += (albedo + F0 * 0.6) * vec3(1.0, 0.34, 0.07) * uHeatPow * flame * max(dot(N, dh * inversesqrt(dd)), 0.0) / (1.0 + dd * 0.3) * ao;
  // and a sort held up lights the type under it
  if (uHold.w > 0.0 && !held) {
    vec3 dk = uHold.xyz - vW;
    float dk2 = dot(dk, dk);
    col += (albedo + F0 * 0.6) * vec3(1.0, 0.3, 0.06) * uHold.w * 0.7 * flame * max(dot(N, dk * inversesqrt(dk2)), 0.0) / (1.0 + dk2 * 0.9) * ao;
  }
  col += fire;
  float dist = length(uEye - vW);
  col = mix(col, uBack, smoothstep(uFogNear, uFogFar, dist));
  col = pow(aces(col * 1.25), vec3(1.0 / 2.2));
  // the blur a point takes, nothing within the lens's depth of field
  o = vec4(col, clamp(uAperture * abs(1.0 - uFocus / dist) - 0.025, 0.0, 1.0));
}`;

// sparks thrown from a cast: each flies from where it was born under the workshop's gravity,
// white to orange to a last red as it falls and dims. An ember, its life given as negative,
// rises slowly on the heat instead, wandering and flickering until it goes out.
const SPARK_VS = `#version 300 es
layout(location=0) in vec4 a; // x, y, z, the time it is born (ms)
layout(location=1) in vec4 b; // its velocity, and how long it lives (ms), negative for an ember
uniform mat4 uVP;
uniform float uT, uH, uTan;
out float vAge; out float vEmber; out float vSeed;
void main() {
  float t = (uT - a.w) / 1000.0, life = abs(b.w) / 1000.0;
  vAge = t / max(life, 1e-3);
  vEmber = step(b.w, 0.0);
  vSeed = fract(sin(dot(a.xz, vec2(12.9898, 78.233))) * 43758.5453);
  if (t < 0.0 || t > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  vec3 q;
  if (b.w < 0.0) {
    float up = (1.0 - exp(-0.7 * t)) / 0.7;
    q = a.xyz + b.xyz * up + vec3(sin(t * (1.1 + vSeed) + vSeed * 6.28), 0.0, cos(t * (0.9 + vSeed) + vSeed * 9.0)) * 0.35 * t;
  } else {
    // the air slows it, and it falls
    float s = (1.0 - exp(-1.6 * t)) / 1.6;
    q = a.xyz + b.xyz * s + vec3(0.0, -7.5, 0.0) * t * t * 0.5;
  }
  vec4 c = uVP * vec4(q, 1.0);
  gl_Position = c;
  gl_PointSize = b.w < 0.0 ? clamp(uH * 0.08 / (uTan * c.w) * (0.7 + 0.6 * vSeed), 4.0, uH * 0.022) : clamp(uH * 0.034 / (uTan * c.w) * (1.0 - vAge * 0.5), 1.5, uH * 0.009);
}`;

const SPARK_FS = `#version 300 es
precision highp float;
in float vAge; in float vEmber; in float vSeed;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  if (vEmber > 0.5) {
    // a hot core in a soft halo
    float r2 = dot(d, d);
    float k = (exp(-r2 * 22.0) + 0.4 * exp(-r2 * 6.0)) * smoothstep(0.0, 0.06, vAge) * (1.0 - smoothstep(0.55, 1.0, vAge));
    float fl = 0.65 + 0.35 * sin(vAge * 47.0 + vSeed * 31.0) * sin(vAge * 23.0 + vSeed * 17.0);
    vec3 c = mix(vec3(1.0, 0.72, 0.36), vec3(1.0, 0.36, 0.06), smoothstep(0.05, 0.5, vAge));
    c = mix(c, vec3(0.7, 0.08, 0.02), smoothstep(0.5, 1.0, vAge));
    o = vec4(c * k * fl * 4.5, 0.0);
    return;
  }
  float k = exp(-dot(d, d) * 14.0) * (1.0 - smoothstep(0.45, 1.0, vAge));
  vec3 c = mix(vec3(1.0, 0.86, 0.6), vec3(1.0, 0.38, 0.06), smoothstep(0.0, 0.45, vAge));
  c = mix(c, vec3(0.55, 0.07, 0.01), smoothstep(0.45, 1.0, vAge));
  o = vec4(c * k * 2.2, 0.0);
}`;

const QUAD_VS = `#version 300 es
layout(location=0) in vec2 p;
out vec2 vUV;
void main() { vUV = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

// the bright parts at a quarter of the size, for the glow of molten metal and polished glints
const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uTexel;
out vec4 o;
void main() {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 4; i++) c += texture(uSrc, vUV + (vec2(float(i & 1), float(i >> 1)) - 0.5) * 2.0 * uTexel).rgb;
  c *= 0.25;
  float l = max(c.r, max(c.g, c.b));
  o = vec4(c * smoothstep(0.62, 0.95, l), 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uDir;
out vec4 o;
void main() {
  vec3 acc = vec3(0.0); float ws = 0.0;
  for (int i = -6; i <= 6; i++) {
    float w = exp(-float(i * i) / 14.0);
    acc += texture(uSrc, vUV + uDir * float(i)).rgb * w;
    ws += w;
  }
  o = vec4(acc / ws, 1.0);
}`;

// the depth of field, one axis a pass: each pixel spreads by its own blur, and a sharp
// neighbour lends little to a blurred one, so what is in focus does not bleed. Each tap reads
// the level of the picture already smoothed over the gap between taps, so a wide blur is a
// smooth wash with no copies of the type in it.
const DOF_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uSrc;
uniform vec2 uDir;
uniform float uMax;
out vec4 o;
void main() {
  vec4 c0 = textureLod(uSrc, vUV, 0.0);
  float r = c0.a * uMax;
  float lod = log2(max(r / 6.0, 1.0));
  vec3 acc = textureLod(uSrc, vUV, lod).rgb; float ws = 1.0;
  for (int i = -6; i <= 6; i++) {
    if (i == 0) continue;
    float t = float(i) / 6.0;
    vec4 s = textureLod(uSrc, vUV + uDir * t * r, lod);
    float w = exp(-t * t * 2.0) * clamp(s.a * 2.0 + 0.1, 0.0, 1.0);
    acc += s.rgb * w; ws += w;
  }
  o = vec4(acc / ws, c0.a);
}`;

// the last pass: the air over hot metal shimmers, then the glow added, a vignette and a still
// grain, as a photograph of the case has
const FINISH_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uSrc, uBloom;
uniform vec2 uRes;
uniform float uBloomK, uT, uHaze;
out vec4 o;
float hash(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(vec2 q) {
  vec2 i = floor(q), f = fract(q); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec2 uv = vUV;
  if (uHaze > 0.001) {
    // the heat rises, so the air shimmers most just above what glows
    vec3 hb = texture(uBloom, vUV - vec2(0.0, 0.025)).rgb;
    float hot = min(1.0, dot(hb, vec3(0.5, 0.35, 0.15)) * 2.0) * uHaze;
    vec2 p = vUV * vec2(uRes.x / uRes.y, 1.0) * 26.0 + vec2(0.0, -uT * 0.0016);
    uv += (vec2(noise(p), noise(p + 17.3)) - 0.5) * hot * 0.007;
  }
  vec3 c = textureLod(uSrc, uv, 0.0).rgb;
  vec3 b = texture(uBloom, vUV).rgb;
  c = 1.0 - (1.0 - c) * (1.0 - b * uBloomK);
  vec2 q = (vUV - 0.5) * vec2(1.0, 1.15);
  c *= 1.0 - 0.7 * dot(q, q);
  c += (hash(floor(vUV * uRes)) - 0.5) * 0.018;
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

/** a × b for column-major 4 × 4 matrices. */
function mul(a: ArrayLike<number>, b: ArrayLike<number>) {
  const m = new Float32Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k];
      m[i * 4 + j] = s;
    }
  return m;
}

/** The view matrix of an eye looking along -z, with its basis. `right` is the eye's right,
 * which a view straight down needs; without it the right is level with the ground. */
function view(eye: V3, z: V3, right?: V3) {
  const x = right ?? norm(cross(Math.abs(z[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0], z)), y = cross(z, x);
  return { V: [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1], x, y };
}

/** A perspective camera at `eye` looking at `at` from a bearing of `yaw`, with its basis kept
 * for picking. The right comes from the yaw, so a view straight down keeps the case upright. */
function camera(eye: V3, at: V3, yaw: number, fov: number, aspect: number, near: number, far: number) {
  const f = 1 / Math.tan(fov / 2), nf = 1 / (near - far);
  const z = norm(sub(eye, at));
  const { V, x, y } = view(eye, z, [Math.cos(yaw), 0, -Math.sin(yaw)]);
  const P = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
  return { vp: mul(P, V), x, y, z, t: Math.tan(fov / 2), aspect };
}

/** Smooth value noise in 0 to 1 over the plane, on a lattice of 1. */
function noise2(x: number, z: number) {
  const h = (i: number, j: number) => {
    const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const i = Math.floor(x), j = Math.floor(z);
  let fx = x - i, fz = z - j;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = h(i, j) + (h(i + 1, j) - h(i, j)) * fx, b = h(i, j + 1) + (h(i + 1, j + 1) - h(i, j + 1)) * fx;
  return a + (b - a) * fz;
}

type Target = { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number };

export class TypeCase {
  private gl: WebGL2RenderingContext;
  private box: WebGLProgram;
  private depthProg: WebGLProgram;
  private post: Record<"bright" | "blur" | "dof" | "finish", WebGLProgram>;
  private vao: WebGLVertexArrayObject;
  private quad: WebGLVertexArrayObject;
  private instBuf: WebGLBuffer;
  private metaBuf: WebGLBuffer;
  private powBuf: WebGLBuffer;
  private faces: WebGLTexture;
  readonly cell: number; // an atlas cell in pixels
  private strip: HTMLCanvasElement;
  private shadow: { fb: WebGLFramebuffer; tex: WebGLTexture };
  private msaa: { fb: WebGLFramebuffer; color: WebGLRenderbuffer; depth: WebGLRenderbuffer } | null = null;
  private targets: { scene: Target; dof: Target; bloomA: Target; bloomB: Target } | null = null;
  private samples: number;
  private u = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private layout: Layout = { sorts: [], walls: [], bounds: { x0: -1, x1: 1, z0: -1, z1: 1 } };
  private count = 0;
  private bySlot = new Map<number, number>();
  private meta = new Float32Array(0);
  private power = new Float32Array(0);
  private cur = new Float32Array(0); // each sort's height now
  private vel = new Float32Array(0);
  private goal = new Float32Array(0); // and the height it is going to
  private moving = new Set<number>();
  private heavy = new Set<number>(); // sorts on the softer spring until they rest
  private w = 1;
  private h = 1;
  private cssW = 1;
  private cssH = 1;
  private cam = camera([0, 9, 9], [0, 0, 0], 0, FOV, 1, 0.5, 80);
  private eye: V3 = [0, 9, 9];
  private light: V3 = [-1.0, 1.15, 0.2];
  private aimAt: V3 = [-1.0, 1.15, 0.2];
  private hover = -1;
  private picked = -1;
  private raf = 0;
  private inLoop = false;
  private last = 0;
  private t0 = performance.now();
  private until = 0; // casts keep frames coming until this time
  private casts: { i: number; at: number }[] = []; // recent casts, for the heat they give off
  private heat = { x: 0, z: 0, pow: 0 };
  private haze = 0; // how much the air shimmers, while anything is cast
  private glowing = { slot: -1, pow: 0, embers: 0 }; // the sort held up, burning as an ember
  private pour: { slot: number; paint: Paint }[] = []; // glyphs waiting to be cast, a few a frame
  private credit = 0; // casts the pour may start, carried between frames so the stream stays even
  private pen: CanvasRenderingContext2D; // where a face is painted on its way into the atlas
  private sparkProg: WebGLProgram;
  private sparkVao: WebGLVertexArrayObject;
  private sparkBuf: WebGLBuffer;
  private sparks = new Float32Array(SPARKS * 8);
  private sparkNext = 0;
  private sparkDirty = false;
  private sparkUntil = 0; // the last spark is out by this time
  // whether the faces read mirrored, as type is cast, when they turned (ms since t0), where from,
  // and when the last of them is over
  private turned = { on: false, at: -1e9, x: 0, z: 0, until: 0 };
  private later: { at: number; fn: () => void }[] = []; // moves the page has planned
  private pointer: [number, number] | null = null; // the mouse over the case
  private arrived = 0; // when the view opened
  // the named view the camera was last sent to, and when; a person's hands since then leave
  // the view free
  private mode: View = "top";
  private modeAt = 0;
  private chosen: View | null = null; // the view a person last chose; until then the page's own, top
  private opening = false; // the view is straight down over the whole case and waiting to come down
  private shownView: View | null | undefined = undefined;
  // where the view goes when a held sort is put back: a named view, framed for the screen as
  // it is then, or the pose it left
  private back: { name?: View; pose: Pose } | null = null;
  // where the view was when the about sheet was laid on the case, while it lies there
  private pressed: { pose: Pose; mode: View; kept: boolean; opening: boolean } | null = null;
  private focus = 0; // where the lens is focused, as a distance from the eye
  // where the casting is headed: its heat, and how fast that moves while it sweeps a tray
  private aim = { x: 0, z: 0, vx: 0, vz: 0, calm: 0, on: false };
  private due: { at: number; slot: number; face: Uint8Array }[] = []; // faces cast, waiting for their heat
  private mipAt = 0;
  private mipDirty = false;
  private still: boolean;
  private shown = false;
  readonly orbit: Orbit;
  /** Follow the heat of the sorts being cast, unless a person moved the view lately. */
  follow = false;
  onFirst?: () => void;
  /** The named view the case shows now, or null while a person has turned it or holds a sort. */
  onView?: (v: View | null) => void;

  constructor(
    private canvas: HTMLCanvasElement,
    still: boolean,
  ) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is unavailable");
    this.gl = gl;
    this.still = still;
    this.box = this.program(VS, FS);
    this.depthProg = this.program(VS, DEPTH_FS);
    this.post = {
      bright: this.program(QUAD_VS, BRIGHT_FS),
      blur: this.program(QUAD_VS, BLUR_FS),
      dof: this.program(QUAD_VS, DOF_FS),
      finish: this.program(QUAD_VS, FINISH_FS),
    };
    this.samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.geometry();
    this.instBuf = this.instanced(2, 4);
    this.metaBuf = this.instanced(3, 4);
    this.powBuf = this.instanced(4, 1);
    this.quad = gl.createVertexArray()!;
    gl.bindVertexArray(this.quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    // the atlas: one 8-bit channel, COLS cells a row, 64 pixels a cell where the device allows
    this.cell = (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) >= COLS * 64 ? 64 : 32;
    this.faces = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.faces);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(this.cell * COLS)) + 1, gl.R8, this.cell * COLS, this.cell * COLS);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const an = gl.getExtension("EXT_texture_filter_anisotropic");
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.strip = document.createElement("canvas");
    this.strip.width = this.cell * COLS;
    this.strip.height = this.cell;
    const pen = document.createElement("canvas");
    pen.width = pen.height = this.cell;
    this.pen = pen.getContext("2d", { willReadFrequently: true })!;
    this.shadow = this.shadowMap();
    this.sparkProg = this.program(SPARK_VS, SPARK_FS);
    this.sparkVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.sparkVao);
    this.sparkBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sparkBuf);
    // every spark starts long dead
    for (let k = 0; k < SPARKS; k++) this.sparks[k * 8 + 3] = -1e9;
    gl.bufferData(gl.ARRAY_BUFFER, this.sparks, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    gl.bindVertexArray(null);
    this.orbit = new Orbit({ x: 0, z: 0, yaw: 0, pitch: 1, dist: 40 }, { x: [-1, 1], z: [-1, 1], yaw: [-Infinity, Infinity], pitch: [0.06, Math.PI / 2], dist: [4, 200] });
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
    let m = this.u.get(p);
    if (!m) this.u.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private instanced(at: number, size: number) {
    const gl = this.gl;
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, size, gl.FLOAT, false, size * 4, 0);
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

  private shadowMap() {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW, SHADOW);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex };
  }

  /** A picture to draw into; `levels` above 1 keeps smaller copies of it for the lens. */
  private target(w: number, h: number, levels = 1): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fb, tex, w, h };
  }

  /** The sorts and the case's walls. Every face starts as raw metal, waiting for its cast. */
  set(layout: Layout) {
    const gl = this.gl;
    this.layout = layout;
    const { sorts, walls, bounds } = layout;
    const n = sorts.length;
    this.count = n + walls.length + 1;
    const inst = new Float32Array(this.count * 4);
    this.meta = new Float32Array(this.count * 4);
    this.power = new Float32Array(this.count);
    this.cur = new Float32Array(n);
    this.vel = new Float32Array(n);
    this.goal = new Float32Array(n);
    this.bySlot = new Map();
    this.hover = this.picked = -1;
    this.moving.clear();
    this.heavy.clear();
    sorts.forEach((s, i) => {
      const top = s.quad ? QUAD : 0;
      inst.set([s.x, s.z, SIZE, SIZE], i * 4);
      // a sort is cast in the far future, so its face stays raw until intro() or cast() sets a time
      this.meta.set([s.slot, top, s.seed, s.quad ? -1e9 : 1e12], i * 4);
      if (!s.quad) this.power[i] = -1;
      this.cur[i] = this.goal[i] = top;
      if (!s.quad) this.bySlot.set(s.slot, i);
    });
    walls.forEach((wl, k) => {
      inst.set([wl.x, wl.z, wl.w, wl.d], (n + k) * 4);
      this.meta.set([-1, wl.top, 0.5, -1e9], (n + k) * 4);
    });
    // the bench, far wider than the case, so its edge is never in view
    inst.set([(bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2, 600, 600], (this.count - 1) * 4);
    this.meta.set([-2, -FLOOR, 0.5, -1e9], (this.count - 1) * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, inst, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.meta, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.powBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.power, gl.DYNAMIC_DRAW);
    const pad = 2;
    this.orbit.limits.x = [bounds.x0 - pad, bounds.x1 + pad];
    this.orbit.limits.z = [bounds.z0 - pad, bounds.z1 + pad];
    this.orbit.limits.dist = [4, this.fit(0.95, BEARING) * 1.5];
    this.wake();
  }

  /** Paints `slots`' faces with `paint`, an atlas row at a time, yielding a frame every few
   * rows, then fills in the atlas's smaller levels. */
  async paint(slots: number[], paint: Paint) {
    const gl = this.gl;
    const rows = new Map<number, number[]>();
    for (const s of slots) {
      const r = Math.floor(s / COLS);
      rows.set(r, [...(rows.get(r) ?? []), s]);
    }
    const ctx = this.strip.getContext("2d")!;
    let k = 0;
    for (const [r, row] of rows) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, this.strip.width, this.strip.height);
      for (const s of row) {
        ctx.save();
        ctx.translate((s % COLS) * this.cell, 0);
        paint(ctx, s, this.cell);
        ctx.restore();
      }
      gl.bindTexture(gl.TEXTURE_2D, this.faces);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, r * this.cell, this.strip.width, this.cell, gl.RED, gl.UNSIGNED_BYTE, this.strip);
      if (++k % 6 === 0) await new Promise(requestAnimationFrame);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.faces);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.wake();
  }

  /** Casts every sort in a fire that spreads from the middle of the case along a ragged front,
   * lifting embers: each face shows as its sort cools. As the fire nears the edges the view
   * comes down over the type, still looking straight down. A sort a run has already cast
   * keeps its face. */
  intro(ms = 2400) {
    const sorts = this.layout.sorts;
    if (this.still) {
      sorts.forEach((s, i) => {
        if (s.quad || this.meta[i * 4 + 3] < 1e11) return;
        this.meta[i * 4 + 3] = -1e9;
        this.power[i] = 0;
      });
      this.push();
      return this.wake();
    }
    const { x0, x1, z0, z1 } = this.layout.bounds;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, r = Math.hypot((x1 - x0) / 2, (z1 - z0) / 2);
    const t = performance.now() - this.t0 + 120;
    const embers = Math.min(SPARKS * 0.6, sorts.length / 3) / sorts.length;
    sorts.forEach((s, i) => {
      if (s.quad || this.meta[i * 4 + 3] < 1e11) return;
      const d = Math.hypot(s.x - cx, s.z - cz) / r;
      const ragged = noise2(s.x * 0.08, s.z * 0.08) * 0.65 + noise2(s.x * 0.25 + 5, s.z * 0.25) * 0.35 - 0.5;
      const at = t + Math.pow(d, 0.8) * ms + ragged * 900 * Math.min(1, d * 3) + s.seed * 40;
      this.meta[i * 4 + 3] = at;
      this.power[i] = -0.65;
      if (Math.random() < embers) this.ember(s.x, s.z, at + 120 + Math.random() * 400);
    });
    this.push();
    this.until = performance.now() + ms + 280 + CAST_MS;
    // the view comes down while the fire is still crossing it, unless someone has the view
    this.plan(1300, () => {
      const go = this.opening && this.orbit.touched < this.arrived;
      this.opening = false;
      if (go) this.look("top", this.rest(), { omega: W_OPEN });
    });
    this.wake();
  }

  /** Runs `fn` `ms` from now, from the frame loop. */
  private plan(ms: number, fn: () => void) {
    this.later.push({ at: performance.now() + ms, fn });
    this.wake();
  }

  /** A new run: the casts the last one still had waiting are dropped, and the view sets off at
   * once for the slots in `first`, the sorts the run casts first. Sorts already rising finish
   * their casts. */
  newRun(first: number[]) {
    this.pour = [];
    this.credit = 0;
    let x = 0, z = 0, n = 0;
    for (const slot of first) {
      const i = this.bySlot.get(slot);
      if (i === undefined) continue;
      x += this.layout.sorts[i].x;
      z += this.layout.sorts[i].z;
      n++;
    }
    if (!n) return;
    this.heat.x = x / n;
    this.heat.z = z / n;
    this.toward(x / n, z / n, W_CHOSEN);
  }

  /** Casts one glyph's sort anew from `paint`, in its turn: it rises molten, its new face lands
   * at its hottest and shows as it cools, and it drops back. */
  cast(slot: number, paint: Paint) {
    if (!this.bySlot.has(slot)) return;
    this.pour.push({ slot, paint });
    this.wake();
  }

  /** Starts the casts waiting, as an even stream: the line drains in about half a second and
   * never slower than 40 a second, and a frame starts no more than fit POUR_MS. */
  private pourSome(now: number, dt: number) {
    if (!this.pour.length) {
      this.credit = 0;
      return false;
    }
    this.credit = Math.min(48, this.credit + Math.max(40 * dt, (this.pour.length * dt) / 0.45));
    const ctx = this.pen, n = this.cell;
    for (let k = 0; this.pour.length && this.credit >= 1 && (k === 0 || performance.now() - now < POUR_MS); k++) {
      this.credit--;
      const { slot, paint } = this.pour.shift()!;
      const i = this.bySlot.get(slot)!;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, n, n);
      ctx.save();
      paint(ctx, slot, n);
      ctx.restore();
      const rgba = ctx.getImageData(0, 0, n, n).data;
      const face = new Uint8Array(n * n);
      for (let q = 0; q < face.length; q++) face[q] = rgba[q * 4];
      if (this.still) {
        this.due.push({ at: now, slot, face });
        continue;
      }
      this.meta[i * 4 + 3] = now - this.t0;
      this.power[i] = 1;
      this.casts.push({ i, at: now });
      this.due.push({ at: now + FACE_AT, slot, face });
      this.until = Math.max(this.until, now + CAST_MS);
      this.throwSparks(i, now);
    }
    if (!this.still) this.push();
    return this.pour.length > 0;
  }

  /** Sparks from sort `i` as it rises: a handful from a lone cast, and fewer each when many
   * pour at once, so a run throws about the same sparks every second. Now and then an ember
   * lifts off it too. */
  private throwSparks(i: number, now: number) {
    const s = this.layout.sorts[i];
    const want = Math.min(6, 220 / Math.max(1, this.casts.length / 0.9));
    let n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0);
    const T = now - this.t0;
    for (; n > 0; n--) {
      const o = this.sparkNext * 8, a = Math.random() * Math.PI * 2, sp = 0.5 + Math.random() * 1.7;
      const life = 420 + Math.random() * 620;
      this.sparks.set([s.x + (Math.random() - 0.5) * 0.7, 0.95, s.z + (Math.random() - 0.5) * 0.7, T + 60 + Math.random() * 200,
        Math.cos(a) * sp, 2.4 + Math.random() * 3.4, Math.sin(a) * sp, life], o);
      this.sparkNext = (this.sparkNext + 1) % SPARKS;
      this.sparkUntil = Math.max(this.sparkUntil, now + 260 + life);
      this.sparkDirty = true;
    }
    for (let e = want / 2; e > 0; e--) if (Math.random() < e) this.ember(s.x, s.z, T + 300 + Math.random() * 500);
  }

  /** An ember lifted off hot metal near (x, y, z), born at `T` on the case's clock: it rises
   * slowly on the heat, wandering, and goes out. */
  private ember(x: number, z: number, T: number, y = 0.95, spread = 0.8) {
    const o = this.sparkNext * 8, a = Math.random() * Math.PI * 2, sp = 0.05 + Math.random() * 0.25;
    const life = 2200 + Math.random() * 2400;
    this.sparks.set([x + (Math.random() - 0.5) * spread, y, z + (Math.random() - 0.5) * spread, T,
      Math.cos(a) * sp, 1.2 + Math.random() * 1.8, Math.sin(a) * sp, -life], o);
    this.sparkNext = (this.sparkNext + 1) % SPARKS;
    this.sparkUntil = Math.max(this.sparkUntil, this.t0 + T + life);
    this.sparkDirty = true;
  }

  /** The faces whose heat has peaked, into the atlas. */
  private land(now: number) {
    if (!this.due.length && !this.mipDirty) return false;
    const gl = this.gl;
    const ready = this.due.filter((d) => d.at <= now);
    if (ready.length) {
      this.due = this.due.filter((d) => d.at > now);
      gl.bindTexture(gl.TEXTURE_2D, this.faces);
      for (const { slot, face } of ready) gl.texSubImage2D(gl.TEXTURE_2D, 0, (slot % COLS) * this.cell, Math.floor(slot / COLS) * this.cell, this.cell, this.cell, gl.RED, gl.UNSIGNED_BYTE, face);
      this.mipDirty = true;
    }
    if (this.mipDirty && (now - this.mipAt > MIP_MS || !this.due.length)) {
      gl.bindTexture(gl.TEXTURE_2D, this.faces);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.mipAt = now;
      this.mipDirty = false;
    }
    return this.due.length > 0 || this.mipDirty;
  }

  /** The distance at which the whole case fits the view at `pitch`, seen from a bearing of `yaw`. */
  private fit(pitch: number, yaw = 0) {
    const { x0, x1, z0, z1 } = this.layout.bounds;
    const t = Math.tan(FOV / 2), aspect = this.cssW / this.cssH;
    const w = (x1 - x0) / 2 + 1.5, d = (z1 - z0) / 2 + 1.5;
    const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
    const halfW = w * c + d * s;
    const halfD = (w * s + d * c) * Math.sin(pitch) + 1.5 * Math.cos(pitch);
    return Math.max(halfW / (t * aspect), halfD / t) * 1.04;
  }

  /** The views. Along looks down across the rows at a slant from over the hanzi, high enough to
   * read the glyphs, top looks straight down from where the glyphs read, square to the case,
   * over `at` or else where the view is, low stands among the type where the view is, and
   * whole shows the whole case; along, low and whole turn to BEARING. Cast follows the casting
   * in the view chosen, and sort looks down on a sort held up. While a sort is held a named view is
   * kept for when it is put back. */
  look(name: View | "cast" | "sort", at?: { x: number; z: number }, how: { now?: boolean; omega?: number } = {}) {
    const { x0, x1, z0, z1 } = this.layout.bounds;
    const tall = this.cssW < this.cssH;
    const g = this.orbit.goal;
    const square = this.orbit.near(0), slant = this.orbit.near(BEARING);
    // how far the view aims right of a held sort, and toward the eye, in the view's own bearing
    const side = tall ? 0 : 0.8, near = (tall ? 1.2 : 0) - PICKED / Math.tan(HOLD_PITCH);
    // the casting seen the way the chosen view sees the case, from high enough to read the glyphs
    // as they are cast, unless the person chose to stand low
    const chase: Record<View, { pitch: number; dist: number }> = {
      along: { pitch: 0.95, dist: tall ? 30 : 26 },
      top: { pitch: Math.PI / 2, dist: tall ? 44 : 34 },
      low: { pitch: 0.16, dist: tall ? 20 : 16 },
      whole: { pitch: 0.95, dist: tall ? 30 : 26 },
    };
    const poses: Record<typeof name, Pose> = {
      along: tall ? { x: x0 + 15, z: z1 - 14, yaw: slant, pitch: 0.8, dist: 24 } : { x: x0 + 17.6, z: z1 - 16, yaw: slant, pitch: 0.8, dist: 20 },
      // the opening fills the view past the case's edges, so it reads as a sheet of type with
      // no end; a person's top looks straight down where the view already is
      top: this.opening
        ? { x: (x0 + x1) / 2, z: (z0 + z1) / 2, yaw: 0, pitch: Math.PI / 2, dist: this.fit(Math.PI / 2) * (tall ? 0.5 : 0.74) }
        : { x: at?.x ?? g.x, z: at?.z ?? g.z, yaw: square, pitch: Math.PI / 2, dist: tall ? 30 : 26 },
      // the eye at the height of a few sorts, the rows running off into the dark
      low: { x: g.x, z: g.z, yaw: slant, pitch: tall ? 0.2 : 0.17, dist: tall ? 18 : 16 },
      // the header and the console take the top and the foot of the screen, so the case sits a
      // little farther off and a little higher
      whole: { x: (x0 + x1) / 2 + Math.sin(BEARING) * 4, z: (z0 + z1) / 2 + Math.cos(BEARING) * 4, yaw: slant, pitch: 0.95, dist: this.fit(0.95, BEARING) * 1.02 },
      cast: { x: at?.x ?? g.x, z: at?.z ?? g.z, yaw: g.yaw, ...chase[this.chosen ?? "top"] },
      // the held sort's face sits clear of the proof: left of it on a wide screen, above it on a
      // tall one
      sort: { x: (at?.x ?? 0) + Math.cos(g.yaw) * side + Math.sin(g.yaw) * near, z: (at?.z ?? 0) - Math.sin(g.yaw) * side + Math.cos(g.yaw) * near, yaw: g.yaw, pitch: HOLD_PITCH, dist: tall ? 10.5 : 8.5 },
    };
    const omega = how.omega ?? { top: W_CHOSEN, along: W_BACK, low: W_CHOSEN, whole: W_WHOLE, cast: W_FOLLOW, sort: W_SORT }[name];
    if (name !== "sort" && this.picked >= 0) {
      if (name !== "cast") this.back = { name, pose: poses[name] };
      return;
    }
    if (name !== "cast" && name !== "sort") {
      this.mode = name;
      this.modeAt = performance.now();
    }
    this.orbit.to(poses[name], { now: how.now || this.still, omega });
    this.wake();
  }

  /** A view a person chose: it takes the view as a hand would, so the opening tilt and the
   * casting followed wait. */
  choose(name: View) {
    this.orbit.touched = performance.now();
    this.opening = false;
    this.chosen = name;
    this.look(name);
  }

  /** The view when a run ends: back where the page rests, straight down over the hanzi, unless a
   * person chose another view or has the view in hand. */
  finish() {
    if (this.pressed) return;
    const free = this.orbit.touched > this.modeAt;
    if (free && performance.now() - this.orbit.touched < 3500) return;
    if (!free && this.chosen && this.chosen !== "top") this.look(this.chosen);
    else this.look("top", this.rest());
  }

  /** Turns the faces over to read mirrored, as type is cast and as it stands in the case, or
   * back to read the right way round, as it prints. They turn in a wave out from where the view
   * is, or at once when motion is reduced. */
  mirror(on: boolean) {
    if (on === this.turned.on) return;
    const t = performance.now(), { x, z } = this.orbit.goal, { x0, x1, z0, z1 } = this.layout.bounds;
    const far = Math.hypot(Math.max(x - x0, x1 - x), Math.max(z - z0, z1 - z));
    this.turned = { on, at: this.still ? -1e9 : t - this.t0, x, z, until: this.still ? 0 : t + TURN_MS + far * TURN_SPREAD };
    this.wake();
  }

  /** Lays the about sheet on the case, or lifts it. The view turns to look straight down where
   * it is and the casting is not followed. When the sheet lifts the view goes back where it
   * was, and an opening cut short goes on to the view it was headed for. */
  press(on: boolean) {
    if (on === (this.pressed !== null)) return;
    if (on) {
      this.pressed = { pose: { ...this.orbit.goal }, mode: this.mode, kept: this.kept, opening: this.opening };
      this.opening = false;
      this.look("top", undefined, { omega: W_PRESS });
    } else {
      const p = this.pressed!;
      this.pressed = null;
      if (p.opening) this.look("top", this.rest(), { omega: W_OPEN });
      else if (p.kept) this.look(p.mode, undefined, { omega: W_BACK });
      else {
        this.orbit.to(p.pose, { omega: W_BACK, now: this.still });
        this.mode = p.mode;
        this.orbit.touched = performance.now();
      }
    }
    this.wake();
  }

  /** Whether the view rests where the page last sent it, untouched since. */
  private get kept() {
    return this.orbit.touched <= this.modeAt;
  }

  /** Opens straight down on the whole case; intro() brings it down over the type. */
  arrive() {
    this.arrived = performance.now();
    this.opening = !this.still;
    this.look("top", this.rest(), { now: true });
  }

  /** Where the view rests when the page has it: over the hanzi. */
  private rest() {
    const { x0, z1 } = this.layout.bounds;
    return this.cssW < this.cssH ? { x: x0 + 15, z: z1 - 14 } : { x: x0 + 17.6, z: z1 - 16 };
  }

  /** The pointer in the canvas's own 0 to 1 coordinates, or null when it leaves. The lamp
   * leans toward the side of the case the pointer is on, and the sort under it lifts. */
  point(nx: number | null, ny = 0) {
    this.pointer = nx === null ? null : [nx, ny];
    if (nx === null) return this.hoverOn(-1);
    this.aimAt = [-1.0 + (nx - 0.5) * 0.9, 1.15, 0.2 + (ny - 0.5) * 0.6];
    if (this.still) this.light = [...this.aimAt];
    this.hoverOn(this.pick(nx, ny));
    this.wake();
  }

  /** The glyph slot under a point of the canvas, or -1. */
  slotAt(nx: number, ny: number) {
    if (!this.shown) return -1;
    const i = this.pick(nx, ny);
    return i < 0 ? -1 : this.layout.sorts[i].slot;
  }

  /** Lifts the sort holding `slot` out of the case, where it burns as an ember, and brings the
   * view over it to look down on its glyph; or sets it back. */
  hold(slot: number | null) {
    const i = slot === null ? -1 : (this.bySlot.get(slot) ?? -1);
    if (i === this.picked) return;
    const was = this.picked;
    this.picked = i;
    for (const j of [was, i])
      if (j >= 0) {
        this.heavy.add(j);
        this.lift(j);
      }
    if (i >= 0) {
      if (was < 0) this.back = { name: this.kept ? this.mode : undefined, pose: { ...this.orbit.goal } };
      this.opening = false;
      this.look("sort", this.layout.sorts[i]);
    } else if (this.back) {
      const b = this.back;
      this.back = null;
      if (b.name) this.look(b.name, undefined, { omega: W_BACK });
      else this.orbit.to(b.pose, { omega: W_BACK });
    }
    this.wake();
  }

  private hoverOn(i: number) {
    if (i === this.hover) return;
    const was = this.hover;
    this.hover = i;
    for (const j of [was, i]) if (j >= 0) this.lift(j);
    this.wake();
  }

  private lift(j: number) {
    const base = this.layout.sorts[j].quad ? QUAD : 0;
    this.goal[j] = base + (j === this.picked ? PICKED : j === this.hover ? LIFT : 0);
    if (this.still) {
      this.cur[j] = this.goal[j];
      this.meta[j * 4 + 1] = this.goal[j];
      this.push();
    } else this.moving.add(j);
  }

  /** The sort under a point of the canvas: the held sort where any of it stands out of the
   * case there, else the sort whose face meets the plane of the case's top. */
  private pick(nx: number, ny: number) {
    const { x, y, z, t, aspect } = this.cam;
    const sx = (nx * 2 - 1) * t * aspect, sy = (1 - ny * 2) * t;
    const d: V3 = [x[0] * sx + y[0] * sy - z[0], x[1] * sx + y[1] * sy - z[1], x[2] * sx + y[2] * sy - z[2]];
    if (this.picked >= 0 && this.standsAt(this.picked, d)) return this.picked;
    if (d[1] >= 0) return -1;
    const k = -this.eye[1] / d[1];
    const px = this.eye[0] + d[0] * k, pz = this.eye[2] + d[2] * k;
    const sorts = this.layout.sorts;
    for (let i = 0; i < sorts.length; i++) {
      const s = sorts[i];
      if (!s.quad && Math.abs(s.x - px) <= 0.5 && Math.abs(s.z - pz) <= 0.5) return i;
    }
    return -1;
  }

  /** Whether a ray from the eye along `d` meets the part of sort `i` above the case's top. */
  private standsAt(i: number, d: V3) {
    const s = this.layout.sorts[i], e = this.eye;
    const lo = [s.x - 0.5, 0, s.z - 0.5], hi = [s.x + 0.5, this.cur[i], s.z + 0.5];
    let near = 0, far = Infinity;
    for (let a = 0; a < 3; a++) {
      if (Math.abs(d[a]) < 1e-9) {
        if (e[a] < lo[a] || e[a] > hi[a]) return false;
        continue;
      }
      const ta = (lo[a] - e[a]) / d[a], tb = (hi[a] - e[a]) / d[a];
      near = Math.max(near, Math.min(ta, tb));
      far = Math.min(far, Math.max(ta, tb));
      if (near > far) return false;
    }
    return true;
  }

  private push() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.metaBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.meta);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.powBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.power);
  }

  resize(w: number, h: number, dpr: number) {
    const gl = this.gl;
    this.cssW = Math.max(1, w);
    this.cssH = Math.max(1, h);
    const scale = Math.min(dpr, 2, Math.sqrt(PIXELS / (this.cssW * this.cssH)));
    this.w = Math.max(1, Math.round(w * scale));
    this.h = Math.max(1, Math.round(h * scale));
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    if (this.msaa) {
      gl.deleteFramebuffer(this.msaa.fb);
      gl.deleteRenderbuffer(this.msaa.color);
      gl.deleteRenderbuffer(this.msaa.depth);
    }
    if (this.targets)
      for (const t of Object.values(this.targets)) {
        gl.deleteFramebuffer(t.fb);
        gl.deleteTexture(t.tex);
      }
    const color = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, this.w, this.h);
    const depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH_COMPONENT24, this.w, this.h);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    this.msaa = { fb, color, depth };
    const qw = Math.max(1, Math.round(this.w / 4)), qh = Math.max(1, Math.round(this.h / 4));
    // the lens reads blurs of up to 28 pixels from levels at most a sixth of that across
    this.targets = { scene: this.target(this.w, this.h, LENS_LEVELS), dof: this.target(this.w, this.h, LENS_LEVELS), bloomA: this.target(qw, qh), bloomB: this.target(qw, qh) };
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.orbit.limits.dist = [4, this.fit(0.95, BEARING) * 1.5];
    if (this.kept && this.picked < 0) this.look(this.mode, undefined, { omega: 4 });
    this.wake();
  }

  /** Asks for a frame; frames keep coming until nothing moves. */
  wake() {
    if (this.raf === 0 && !this.inLoop) this.raf = requestAnimationFrame(this.loop);
  }

  private loop = (now: number) => {
    if (this.raf < 0) return;
    this.raf = 0;
    // a wake() from inside the frame asks for nothing: the frame decides at its end
    this.inLoop = true;
    const dt = Math.min(1 / 30, this.last ? (now - this.last) / 1000 : 1 / 60);
    this.last = now;
    const t = performance.now();
    let busy = t < this.until || t < this.sparkUntil || t < this.turned.until;
    if (this.later.length) {
      const due = this.later.filter((l) => l.at <= t);
      this.later = this.later.filter((l) => l.at > t);
      for (const l of due) l.fn();
      if (this.later.length) busy = true;
    }
    if (this.pourSome(t, dt)) busy = true;
    if (this.land(t)) busy = true;
    for (let k = 0; k < 3; k++) {
      const d = this.aimAt[k] - this.light[k];
      if (Math.abs(d) > 1e-3) busy = true;
      this.light[k] += d * LAMP_K;
    }
    // the heat of the casts of the last moment, gathered where most of it is
    this.casts = this.casts.filter((c) => t - c.at < 900);
    let hx = 0, hz = 0, hp = 0;
    for (const c of this.casts) {
      const a = t - c.at;
      const w = a < 70 ? a / 70 : Math.exp(-(a - 70) / 360);
      const s = this.layout.sorts[c.i];
      hx += s.x * w;
      hz += s.z * w;
      hp += w;
    }
    if (hp > 0) {
      const k = this.heat.pow > 0.01 ? 0.12 : 1;
      this.heat.x += (hx / hp - this.heat.x) * k;
      this.heat.z += (hz / hp - this.heat.z) * k;
    }
    this.heat.pow += (Math.min(1.6, hp * 0.12) - this.heat.pow) * 0.15;
    if (this.heat.pow > 0.005) busy = true;
    this.haze += ((t < this.until ? 1 : 0) - this.haze) * 0.04;
    if (this.haze > 0.01) busy = true;
    else this.haze = 0;
    // a sort held up catches and burns as an ember, lifting embers of its own, and dies down
    // when it is put back
    const g = this.glowing, holding = this.picked >= 0 && !this.still;
    if (holding) g.slot = this.layout.sorts[this.picked].slot;
    g.pow += ((holding ? 1 : 0) - g.pow) * (holding ? 0.05 : 0.08);
    if (g.pow > 0.005) busy = true;
    else g.pow = 0;
    if (holding && g.pow > 0.3) {
      const s = this.layout.sorts[this.picked];
      for (g.embers += dt * 9; g.embers >= 1; g.embers--) this.ember(s.x, s.z, t - this.t0, this.cur[this.picked] + 0.1, 0.7);
    }
    if (this.follow && hp > 0) this.chase(t, dt);
    else this.aim.on = false;
    let moved = false;
    for (const i of this.moving) {
      const x = this.cur[i] - this.goal[i];
      if (Math.abs(x) < 1e-4 && Math.abs(this.vel[i]) < 1e-3) {
        this.cur[i] = this.meta[i * 4 + 1] = this.goal[i];
        this.vel[i] = 0;
        this.moving.delete(i);
        this.heavy.delete(i);
        moved = true;
        continue;
      }
      const soft = this.heavy.has(i);
      this.vel[i] += (-(soft ? K_HELD : K) * x - (soft ? C_HELD : C) * this.vel[i]) * dt;
      this.cur[i] += this.vel[i] * dt;
      this.meta[i * 4 + 1] = this.cur[i];
      moved = true;
    }
    if (this.moving.size) busy = true;
    if (moved) this.push();
    if (this.orbit.step(dt)) {
      busy = true;
      // the view moved under a still mouse, so the sort under it changes
      if (this.pointer && !this.still) this.hoverOn(this.pick(this.pointer[0], this.pointer[1]));
    }
    const shown = this.picked >= 0 || !this.kept ? null : this.mode;
    if (shown !== this.shownView) {
      this.shownView = shown;
      this.onView?.(shown);
    }
    if (this.pull(t, dt)) busy = true;
    this.frame();
    this.inLoop = false;
    if (busy) this.raf = requestAnimationFrame(this.loop);
    else this.last = 0;
  };

  /** Eases the lens toward the sort held up, or else the sort the pointer rests on, or else
   * the point the view circles; returns whether it still moves. While the casting is followed
   * the lens stays on it. */
  private pull(t: number, dt: number) {
    const dist = this.orbit.now.dist;
    let goal = dist;
    const chasing = this.follow && this.heat.pow > 0.05 && t - this.orbit.touched > 3500;
    const i = this.picked >= 0 ? this.picked : this.pointer && !chasing && !this.still ? this.hover : -1;
    if (i >= 0) {
      const s = this.layout.sorts[i], e = this.eye;
      goal = Math.hypot(s.x - e[0], this.cur[i] - e[1], s.z - e[2]);
    }
    if (!this.focus || this.still) this.focus = goal;
    const d = goal - this.focus;
    if (Math.abs(d) < goal * 0.004) {
      this.focus = goal;
      return false;
    }
    this.focus += d * (1 - Math.exp(-dt * FOCUS_K));
    return true;
  }

  /** Keeps the casting in view: the view aims ahead of the heat by as far as it trails a
   * steady sweep, and aims at the heat itself for a moment after the casting jumps to another
   * tray, so it glides there once. */
  private chase(t: number, dt: number) {
    const a = this.aim, hx = this.heat.x, hz = this.heat.z;
    if (!a.on) Object.assign(a, { x: hx, z: hz, vx: 0, vz: 0, calm: 0, on: true });
    const dx = hx - a.x, dz = hz - a.z;
    a.x = hx;
    a.z = hz;
    if (Math.hypot(dx, dz) > 1.5) {
      a.vx = a.vz = 0;
      a.calm = t + 700;
    } else if (t > a.calm && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.4);
      a.vx += (dx / dt - a.vx) * k;
      a.vz += (dz / dt - a.vz) * k;
    }
    let lx = a.vx * LEAD, lz = a.vz * LEAD;
    const m = Math.hypot(lx, lz);
    if (m > 12) {
      lx *= 12 / m;
      lz *= 12 / m;
    }
    this.toward(hx + lx, hz + lz, W_FOLLOW);
  }

  /** Moves the view over (x, z) on a spring of `omega`, to follow the casting. The view rests
   * while someone turns it or holds a sort, while the about sheet lies on it, and when a person
   * chose the whole case. */
  private toward(x: number, z: number, omega: number) {
    if (performance.now() - this.orbit.touched < 3500 || this.picked >= 0 || this.pressed || (this.kept && this.chosen === "whole")) return;
    // a view a person turned keeps its bearing, tilt and distance, and only moves over the case
    if (this.kept) this.look("cast", { x, z }, { omega });
    else this.orbit.to({ x, z }, { omega });
  }

  /** The lamp's view of the case, an orthographic box around it, for the shadows. */
  private lightView() {
    const { x0, x1, z0, z1 } = this.layout.bounds;
    const L = norm(this.light);
    const c: V3 = [(x0 + x1) / 2, 0, (z0 + z1) / 2];
    const eye: V3 = [c[0] + L[0] * 80, c[1] + L[1] * 80, c[2] + L[2] * 80];
    const { V, x, y } = view(eye, L);
    let l = Infinity, r = -Infinity, b = Infinity, tp = -Infinity, n = Infinity, f = -Infinity;
    for (const px of [x0 - 2, x1 + 2])
      for (const py of [-FLOOR - 0.2, PICKED + 1])
        for (const pz of [z0 - 2, z1 + 2]) {
          const p = sub([px, py, pz], eye);
          const vx = dot(x, p), vy = dot(y, p), vz = -dot(L, p);
          l = Math.min(l, vx);
          r = Math.max(r, vx);
          b = Math.min(b, vy);
          tp = Math.max(tp, vy);
          n = Math.min(n, vz);
          f = Math.max(f, vz);
        }
    n -= 1;
    f += 1;
    const P = [2 / (r - l), 0, 0, 0, 0, 2 / (tp - b), 0, 0, 0, 0, -2 / (f - n), 0, -(r + l) / (r - l), -(tp + b) / (tp - b), -(f + n) / (f - n), 1];
    return mul(P, V);
  }

  private frame() {
    if (!this.count || !this.msaa || !this.targets) return;
    const gl = this.gl;
    const { eye, at } = this.orbit.eye();
    this.eye = eye;
    const dist = this.orbit.now.dist;
    this.cam = camera(eye, at, this.orbit.now.yaw, FOV, this.cssW / this.cssH, Math.max(0.3, dist * 0.05), dist * 3 + 120);
    const lvp = this.lightView();
    const T = performance.now() - this.t0;

    gl.bindVertexArray(this.vao);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);

    // the lamp's depth, for the shadows
    const d = this.depthProg;
    gl.useProgram(d);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadow.fb);
    gl.viewport(0, 0, SHADOW, SHADOW);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 3);
    gl.uniformMatrix4fv(this.loc(d, "uVP"), false, lvp);
    gl.uniformMatrix4fv(this.loc(d, "uLVP"), false, lvp);
    gl.uniform1f(this.loc(d, "uDepth"), FLOOR);
    gl.uniform1f(this.loc(d, "uT"), T);
    gl.drawElementsInstanced(gl.TRIANGLES, 30, gl.UNSIGNED_SHORT, 0, this.count);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // the case
    const b = this.box;
    gl.useProgram(b);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msaa.fb);
    gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(0.03, 0.028, 0.026, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(this.loc(b, "uVP"), false, this.cam.vp);
    gl.uniformMatrix4fv(this.loc(b, "uLVP"), false, lvp);
    gl.uniform1f(this.loc(b, "uDepth"), FLOOR);
    gl.uniform1f(this.loc(b, "uT"), T);
    gl.uniform1f(this.loc(b, "uCols"), COLS);
    gl.uniform1f(this.loc(b, "uCell"), this.cell);
    gl.uniform1f(this.loc(b, "uFocus"), this.focus || dist);
    // the lens stops down as the view comes low, so the rows near the eye stay legible, and
    // across the rows a band of them several sorts deep stays sharp
    const p = this.orbit.now.pitch;
    gl.uniform1f(this.loc(b, "uAperture"), 0.55 + 0.6 * Math.min(1, Math.max(0, (p - 0.12) / 0.3)));
    gl.uniform1f(this.loc(b, "uFogNear"), dist * 1.2 + 10);
    gl.uniform1f(this.loc(b, "uFogFar"), dist * 2.6 + 40);
    gl.uniform1f(this.loc(b, "uTexel"), 1 / SHADOW);
    gl.uniform1f(this.loc(b, "uHeatPow"), this.heat.pow);
    gl.uniform3fv(this.loc(b, "uHeatPos"), [this.heat.x, 0.9, this.heat.z]);
    const gi = this.bySlot.get(this.glowing.slot), gs = gi === undefined ? null : this.layout.sorts[gi];
    gl.uniform4fv(this.loc(b, "uHold"), gs ? [gs.x, this.cur[gi!] + 0.2, gs.z, this.glowing.pow] : [0, 0, 0, 0]);
    gl.uniform1f(this.loc(b, "uHoldSlot"), this.glowing.slot);
    const tu = this.turned;
    gl.uniform4f(this.loc(b, "uTurn"), tu.on ? 1 : 0, tu.at, tu.x, tu.z);
    gl.uniform3fv(this.loc(b, "uLight"), this.light);
    gl.uniform3fv(this.loc(b, "uEye"), eye);
    gl.uniform3fv(this.loc(b, "uLamp"), [1.0, 0.9, 0.78]);
    gl.uniform3fv(this.loc(b, "uPool"), [this.orbit.now.x, this.orbit.now.z, Math.max(12, dist * 1.1)]);
    gl.uniform3fv(this.loc(b, "uBack"), [0.004, 0.0035, 0.003]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.faces);
    gl.uniform1i(this.loc(b, "uFaces"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadow.tex);
    gl.uniform1i(this.loc(b, "uShadow"), 1);
    gl.drawElementsInstanced(gl.TRIANGLES, 30, gl.UNSIGNED_SHORT, 0, this.count);
    gl.disable(gl.CULL_FACE);

    // the sparks, added over the case and hidden behind it; the scene's alpha is the lens's
    // blur, so they leave it as it is
    if (performance.now() < this.sparkUntil) {
      const sp = this.sparkProg;
      gl.useProgram(sp);
      gl.bindVertexArray(this.sparkVao);
      if (this.sparkDirty) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.sparkBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.sparks);
        this.sparkDirty = false;
      }
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      gl.uniformMatrix4fv(this.loc(sp, "uVP"), false, this.cam.vp);
      gl.uniform1f(this.loc(sp, "uT"), T);
      gl.uniform1f(this.loc(sp, "uH"), this.h);
      gl.uniform1f(this.loc(sp, "uTan"), Math.tan(FOV / 2));
      gl.drawArrays(gl.POINTS, 0, SPARKS);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
    gl.disable(gl.DEPTH_TEST);

    const { scene, dof, bloomA, bloomB } = this.targets;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msaa.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scene.fb);
    gl.blitFramebuffer(0, 0, this.w, this.h, 0, 0, this.w, this.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    const smaller = (t: Target) => {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    };
    smaller(scene);

    gl.bindVertexArray(this.quad);
    const pass = (p: WebGLProgram, src: WebGLTexture, dst: Target | null, set: (p: WebGLProgram) => void) => {
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
      gl.viewport(0, 0, dst ? dst.w : this.w, dst ? dst.h : this.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.uniform1i(this.loc(p, "uSrc"), 0);
      set(p);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    // the glow
    pass(this.post.bright, scene.tex, bloomA, (p) => gl.uniform2fv(this.loc(p, "uTexel"), [1 / this.w, 1 / this.h]));
    pass(this.post.blur, bloomA.tex, bloomB, (p) => gl.uniform2fv(this.loc(p, "uDir"), [1.6 / bloomA.w, 0]));
    pass(this.post.blur, bloomB.tex, bloomA, (p) => gl.uniform2fv(this.loc(p, "uDir"), [0, 1.6 / bloomA.h]));
    // and again wider, so the fire's light hangs in the air around it
    pass(this.post.blur, bloomA.tex, bloomB, (p) => gl.uniform2fv(this.loc(p, "uDir"), [4 / bloomA.w, 0]));
    pass(this.post.blur, bloomB.tex, bloomA, (p) => gl.uniform2fv(this.loc(p, "uDir"), [0, 4 / bloomA.h]));
    // the depth of field, its reach in pixels set by the screen's size
    const reach = Math.min(this.w, this.h) * 0.016;
    pass(this.post.dof, scene.tex, dof, (p) => {
      gl.uniform2fv(this.loc(p, "uDir"), [1 / this.w, 0]);
      gl.uniform1f(this.loc(p, "uMax"), reach);
    });
    smaller(dof);
    pass(this.post.dof, dof.tex, scene, (p) => {
      gl.uniform2fv(this.loc(p, "uDir"), [0, 1 / this.h]);
      gl.uniform1f(this.loc(p, "uMax"), reach);
    });
    pass(this.post.finish, scene.tex, null, (p) => {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, bloomA.tex);
      gl.uniform1i(this.loc(p, "uBloom"), 1);
      gl.uniform2fv(this.loc(p, "uRes"), [this.w, this.h]);
      gl.uniform1f(this.loc(p, "uBloomK"), 0.9);
      gl.uniform1f(this.loc(p, "uT"), T);
      gl.uniform1f(this.loc(p, "uHaze"), this.haze);
    });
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
