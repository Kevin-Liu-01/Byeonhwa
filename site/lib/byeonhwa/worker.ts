/// <reference lib="webworker" />
// One worker of the in-browser porter. The first measures the dropped font and, at the end,
// writes the font file; every worker draws its share of the glyphs. Nothing leaves the device.

import CanvasKitInit from "canvaskit-wasm";
import { setCK } from "./ck";
import { loadMedians, type Medians, type SourceData } from "./data";
import { Font } from "./font";
import { measure } from "./measure";
import { drawGlyph, faceAdvance, styleFrom, type Style } from "./render";
import { ttContours } from "./contours";
import { writeTTF } from "./ttf";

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

function round(v: number, d = 2) {
  return Number(v.toFixed(d));
}

async function onMeasure(bytes: ArrayBuffer, fileName: string) {
  const { source } = await boot();
  let font: Font;
  try {
    font = Font.fromBytes(new Uint8Array(bytes));
  } catch {
    throw new Error(`${fileName} is not a font Byeonhwa can read. It reads .ttf, .otf, .woff and .woff2 files.`);
  }
  const notes: string[] = [];
  if (font.variable) notes.push("This is a variable font, so Byeonhwa measured its default instance.");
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
  const style = styleFrom(m, source.measure, source.cjk);
  const stress = Math.round(m.stress_deg) || 0;
  const numbers = `stem ${m.stem.toFixed(0)} · contrast ${m.contrast_straight.toFixed(2)} · stress ${stress}° · corner ${m.corner_radius.toFixed(2)} stems · face ${style.sx.toFixed(2)} × ${style.sy.toFixed(2)}`;
  const tag = hash(numbers).slice(0, 6);
  return { type: "measured", family: font.family, numbers, notes, style, name: `Byeonhwa Port ${tag}`, psName: `ByeonhwaPort-${tag}` };
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0");
}

async function onDraw(style: Style, keys: string[]) {
  const { med } = await boot();
  for (const key of keys) {
    const ch = key.startsWith("ja:") ? key.slice(3) : key;
    const strokes = med.get(key);
    if (!strokes || !strokes.length) continue;
    const adv = med.adv(key);
    const path = drawGlyph(strokes, style, ch, adv);
    const contours = ttContours(path);
    path.delete();
    postMessage({ type: "glyph", key, contours, advance: Math.round(faceAdvance(adv, style)) });
  }
  postMessage({ type: "done" });
}

type GlyphOut = { key: string; contours: number[][][]; advance: number };

async function onWrite(glyphs: GlyphOut[], measured: { family: string; name: string; psName: string }) {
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
  postMessage({ type: "font", bytes, file: `byeonhwa-port-${slug}.ttf`, psName: measured.psName }, [bytes.buffer]);
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  try {
    if (msg.type === "measure") postMessage(await onMeasure(msg.bytes, msg.fileName));
    else if (msg.type === "draw") await onDraw(msg.style, msg.keys);
    else if (msg.type === "write") await onWrite(msg.glyphs, msg.measured);
  } catch (err) {
    // one message for every failure: the page shows its text as it is
    postMessage({ type: "error", error: err instanceof Error ? err.message : String(err) });
  }
};
