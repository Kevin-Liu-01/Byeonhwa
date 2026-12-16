// The case's sound (public/sound/): music under the case, the pour and the sparks while a run
// casts, a tick when a sort is held up, a click when one is put back or a run begins, the metal
// cooling when a run ends, and a ripple when the faces turn. Nothing loads or plays until a
// person first presses or types, as browsers require, and a person who turns the sound off
// keeps it off on their next visit.

import { casting, held, mirrored, sounding } from "./cast";

const STORE = "byeonhwa-sound";
const MUSIC = 0.4, POUR = 0.55, SPARKS = 0.6, CUE = 0.55; // the level each plays at
// where each cue sits in sprite.mp3, as its start and length in seconds
const CUES = {
  lift: [0, 0.45],
  click0: [0.7, 0.3],
  click1: [1.25, 0.3],
  click2: [1.8, 0.3],
  click3: [2.35, 0.3],
  cool: [2.9, 0.85],
  turn: [4.0, 2.48],
} as const;
type Cue = keyof typeof CUES;
const CLICKS: Cue[] = ["click0", "click1", "click2", "click3"];

/** A buffer that loops without a seam: its last `fade` seconds are laid over its start. */
function seamless(ctx: BaseAudioContext, b: AudioBuffer, fade: number) {
  const n = Math.floor(fade * b.sampleRate), len = b.length - n;
  const out = ctx.createBuffer(b.numberOfChannels, len, b.sampleRate);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const src = b.getChannelData(c), dst = out.getChannelData(c);
    dst.set(src.subarray(0, len));
    for (let i = 0; i < n; i++) {
      const t = (i / n) * (Math.PI / 2);
      dst[i] = src[i] * Math.sin(t) + src[len + i] * Math.cos(t);
    }
  }
  return out;
}

/** Starts listening; returns the stop. */
export function startSound() {
  let on = localStorage.getItem(STORE) !== "off";
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let beds: { pour: GainNode; sparks: GainNode } | null = null;
  let sprite: AudioBuffer | null = null;
  let hot = false, holding: string | null = null, turned = false; // faces start the right way round
  let lastCue = 0, nextClick = 0;

  const ramp = (g: GainNode, to: number, s: number) => {
    const t = g.context.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.linearRampToValueAtTime(to, t + s);
  };

  const cue = (name: Cue) => {
    if (!ctx || !master || !sprite || ctx.state !== "running") return;
    const now = performance.now();
    if (now - lastCue < 90) return; // a put back and a run's start come together: one click
    lastCue = now;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = sprite;
    src.playbackRate.value = 0.94 + Math.random() * 0.12; // no two sorts ring alike
    g.gain.value = CUE;
    src.connect(g).connect(master);
    src.start(0, CUES[name][0], CUES[name][1]);
  };
  const click = () => cue(CLICKS[nextClick++ % CLICKS.length]);

  const bedsTo = (up: boolean) => {
    if (!beds) return;
    ramp(beds.pour, up ? POUR : 0, up ? 0.6 : 1.6);
    ramp(beds.sparks, up ? SPARKS : 0, up ? 1.2 : 3.5);
  };

  async function load(c: AudioContext, out: GainNode) {
    const get = async (f: string) => c.decodeAudioData(await (await fetch(`/sound/${f}`)).arrayBuffer());
    const [music, pour, sparks, cues] = await Promise.all(["music.mp3", "pour.mp3", "sparks.mp3", "sprite.mp3"].map(get));
    const loop = (b: AudioBuffer, level: number) => {
      const src = c.createBufferSource(), g = c.createGain();
      src.buffer = b;
      src.loop = true;
      g.gain.value = level;
      src.connect(g).connect(out);
      src.start();
      return g;
    };
    const m = loop(seamless(c, music, 4), 0);
    ramp(m, MUSIC, 4);
    beds = { pour: loop(seamless(c, pour, 1), 0), sparks: loop(seamless(c, sparks, 1), 0) };
    sprite = cues;
    if (hot) bedsTo(true);
  }

  /** Makes the sound once a person has pressed or typed: the browser lets a page play then. */
  const wake = () => {
    if (!on) return;
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.connect(ctx.destination);
      load(ctx, master).catch(() => {});
    }
    if (ctx.state === "suspended" && !document.hidden) ctx.resume().catch(() => {});
  };
  const gestures = ["pointerdown", "pointerup", "touchend", "keydown"] as const;
  for (const e of gestures) addEventListener(e, wake, { capture: true, passive: true });

  const seen = () => {
    if (!ctx || !on) return;
    if (document.hidden) ctx.suspend();
    else ctx.resume();
  };
  document.addEventListener("visibilitychange", seen);

  sounding.send(on);
  const offs = [
    sounding.on((v) => {
      if (v === on) return;
      on = v;
      localStorage.setItem(STORE, v ? "on" : "off");
      if (v) wake();
      else ctx?.suspend();
    }),
    casting.on((v) => {
      if (v === hot) return;
      hot = v;
      if (v) click();
      else cue("cool");
      bedsTo(v);
    }),
    held.on((key) => {
      if (key && key !== holding) cue("lift");
      else if (!key && holding) click();
      holding = key;
    }),
    mirrored.on((v) => {
      if (v !== turned) cue("turn");
      turned = v;
    }),
  ];

  return () => {
    for (const e of gestures) removeEventListener(e, wake, { capture: true });
    document.removeEventListener("visibilitychange", seen);
    offs.forEach((off) => off());
    ctx?.close();
  };
}
