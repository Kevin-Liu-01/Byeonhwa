/// <reference lib="webworker" />
// One worker of the in-browser porter. The page keeps a pool of them for every run: one
// measures the dropped font and takes apart the glyph the page shows large, all of them draw
// glyphs a batch at a time, and one writes the font file. Nothing leaves the device.
// Every reply carries the run it answers, so the page drops replies to a run it has left.

import CanvasKitInit from "canvaskit-wasm";
import { setCK } from "./ck";
import { loadMedians, type Medians, type SourceData } from "./data";
import { Font } from "./font";
import { measure } from "./measure";
import { drawGlyph, faceAdvance, styleFrom, type Style } from "./render";
import { ttContours } from "./contours";
import { writeTTF } from "./ttf";
import { specimen } from "./probes";
import { anatomy } from "./anatomy";
import { matchGray } from "./gray";

let ready: Promise<{ med: Medians; source: SourceData }> | null = null;

function boot() {
  if (!ready) {
    ready = (async () => {
      const ck = await CanvasKitInit({ locateFile: (f: string) => `/canvaskit/${f}` });
      setCK(ck);
      const [json, bin, source] = await Promise.all([
        fetch("/port/medians.json").then((r) => r.json()),
        fetch("/port/medians.bin").then((r) => r.arrayBuffer()),
        fetch("/port/source.json").then((r) => r.json()),
      ]);
      return { med: loadMedians(json, bin), source: source as SourceData };
    })();
  }
  return ready;
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0");
}

async function onMeasure(run: number, bytes: ArrayBuffer, fileName: string) {
  const { source, med } = await boot();
  let font: Font;
  try {
    font = Font.fromBytes(new Uint8Array(bytes));
  } catch {
    throw new Error(`${fileName} is not a font Byeonhwa can read. It reads .ttf, .otf, .woff and .woff2 files.`);
  }
  const notes: string[] = [];
  if (font.variable && font.wght !== null) {
    const at = Math.round(font.wght);
    notes.push(at === 400 ? "This is a variable font, so Byeonhwa measured it at weight 400." : `This is a variable font, so Byeonhwa measured it at weight ${at}.`);
  }
  if (font.italic) {
    throw new Error(`${font.family} is italic. Byeonhwa measures upright letters, so drop the upright style of this family.`);
  }
  if (font.symbol) {
    throw new Error(`${font.family} is a symbol font: it draws pictures where the letters would be, so it has no Latin to measure.`);
  }
  if (font.latinCount < 20) {
    throw new Error(`${font.family} has no Latin letters to measure, so it may be a symbol font. Byeonhwa measures H, E, the letters a to z and the period.`);
  }
  const m = measure(font);
  const style = matchGray(styleFrom(m, source.measure, source.cjk), font, med);
  const stress = Math.round(m.stress_deg) || 0;
  const numbers = `stem ${m.stem.toFixed(0)} · contrast ${m.contrast_straight.toFixed(2)} · stress ${stress}° · corner ${m.corner_radius.toFixed(2)} stems · face ${style.sx.toFixed(2)} × ${style.sy.toFixed(2)}`;
  const tag = hash(numbers).slice(0, 6);
  return {
    type: "measured",
    run,
    family: font.family,
    numbers,
    notes,
    style,
    specimen: specimen(font, m),
    name: `Byeonhwa Port ${tag}`,
    psName: `ByeonhwaPort-${tag}`,
  };
}

async function onAnatomy(run: number, style: Style, key: string) {
  const { med } = await boot();
  const strokes = med.get(key);
  if (!strokes || !strokes.length) throw new Error(`Byeonhwa has no strokes for ${key}.`);
  return { type: "anatomy", run, ...anatomy(strokes, style, key) };
}

async function onDraw(run: number, style: Style, keys: string[]) {
  const { med } = await boot();
  for (const key of keys) {
    const ch = key.startsWith("ja:") ? key.slice(3) : key;
    const strokes = med.get(key);
    if (!strokes || !strokes.length) continue;
    const adv = med.adv(key);
    const path = drawGlyph(strokes, style, ch, adv);
    const contours = ttContours(path);
    path.delete();
    postMessage({ type: "glyph", run, key, contours, advance: Math.round(faceAdvance(adv, style)) });
  }
  postMessage({ type: "batch", run });
}

type GlyphOut = { key: string; contours: number[][][]; advance: number };

async function onWrite(run: number, glyphs: GlyphOut[], measured: { family: string; name: string; psName: string }) {
  const { source } = await boot();
  const out: { name: string; codepoint: number | null; advance: number; contours: number[][][] }[] = [];
  const jp: [string, string][] = [];
  for (const g of glyphs.sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const ja = g.key.startsWith("ja:");
    const cp = (ja ? g.key.slice(3) : g.key).codePointAt(0)!;
    const name = `uni${cp.toString(16).toUpperCase().padStart(4, "0")}${ja ? ".jp" : ""}`;
    out.push({ name, codepoint: ja ? null : cp, advance: g.advance, contours: g.contours });
    if (ja) jp.push([name.slice(0, -3), name]);
  }
  const bytes = writeTTF({
    family: measured.name,
    style: "Regular",
    psName: measured.psName,
    version: "Version 0.100; drawn by Byeonhwa in the browser",
    copyright: `${source.copyright} Strokes traced from Noto Sans CJK SC and redrawn by Byeonhwa, styled from measurements of ${measured.family}.`,
    description: `CJK drawn by Byeonhwa from Noto Sans CJK, styled from measurements of ${measured.family}.`,
    license: source.license,
    licenseURL: "https://openfontlicense.org",
    glyphs: out,
    jpSubstitutions: jp,
  });
  const slug = measured.family.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "font";
  postMessage({ type: "font", run, bytes, file: `byeonhwa-${slug}.ttf`, psName: measured.psName }, [bytes.buffer]);
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  const run: number = msg.run ?? 0;
  try {
    if (msg.type === "boot") {
      await boot();
      postMessage({ type: "ready" });
    } else if (msg.type === "measure") postMessage(await onMeasure(run, msg.bytes, msg.fileName));
    else if (msg.type === "anatomy") postMessage(await onAnatomy(run, msg.style, msg.key));
    else if (msg.type === "draw") await onDraw(run, msg.style, msg.keys);
    else if (msg.type === "write") await onWrite(run, msg.glyphs, msg.measured);
  } catch (err) {
    // one message for every failure: the page shows its text as it is
    postMessage({ type: "error", run, error: err instanceof Error ? err.message : String(err) });
  }
};
