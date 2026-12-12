import { readFileSync } from "node:fs";
import { join } from "node:path";
import data from "@/data/port.json";
import first from "@/data/story-first.json";
import samples from "@/data/samples.json";
import Case from "@/components/Case";
import Story, { type StoryText } from "@/components/Story";
import type { HeroWords } from "@/components/Hero";
import Workbench from "@/components/Workbench";
import JsonLd, { CONVERTER, WEBSITE } from "@/components/JsonLd";
import { pageMeta } from "@/lib/meta";

type Inst = [string, number, number, number];
const firstPaint = first as unknown as {
  n: number;
  caption: string;
  guides: { asc: number; x: number; desc: number };
  wide: { inst: Inst[]; glyphs: Record<string, string> };
  narrow: { inst: Inst[]; glyphs: Record<string, string> };
};

// the first input's captions and its hello in every script go into the server HTML, so the
// first screen is whole before any script runs, and a reader without script, a crawler and an
// answer engine read what the canvas draws. The poster's outlines are kept to whole units,
// a fifth of a pixel at its largest.
const story = JSON.parse(readFileSync(join(process.cwd(), "public/story", `${data.inputs[0].id}.json`), "utf8")) as {
  captions: string[];
  finale: HeroWords["rows"];
  glyphs: Record<string, { d: string; a: number }>;
};
const used = new Set(story.finale.flatMap((r) => r.inst.map(([gid]) => gid)));
// each first-paint letter's advance, so its type body is drawn before the strokes load
const firstAdv = Object.fromEntries(
  [...new Set([...firstPaint.wide.inst, ...firstPaint.narrow.inst].map(([gid]) => gid))].map((gid) => [gid, story.glyphs[gid]?.a ?? 500]),
);
const text: StoryText = {
  captions: story.captions,
  hero: {
    rows: story.finale,
    glyphs: Object.fromEntries(
      [...used].map((gid) => [gid, { d: story.glyphs[gid].d.replace(/-?\d+\.\d+/g, (v) => String(Math.round(+v))), a: story.glyphs[gid].a }]),
    ),
  },
};

// The glyphs the converter draws, as two strings, and the ones a preview draws: 永 and a
// line of each script.
const keys = (JSON.parse(readFileSync(join(process.cwd(), "public/port/medians.json"), "utf8")) as { keys: string[] }).keys;
const glyphs = { chars: keys.filter((k) => !k.startsWith("ja:")).join(""), ja: keys.filter((k) => k.startsWith("ja:")).map((k) => k.slice(3)).join("") };
const PREVIEW = [..."永一人大天中国日月山水火木心文字学书道我和あいのするかアカナン한글가나다랑서울의를"].filter((k) => keys.includes(k));

// the paragraphs the case is set with, in the order it sets them
const PARAS = [data.texts.zh, data.texts.ja, data.texts.ko];

export const metadata = pageMeta({
  path: "/",
  title: data.name,
  description: data.description,
  card: "/og.png",
  alt: "Byeonhwa's manuscript sheet: a Latin font's letters on ruled lines, and the Chinese, Japanese and Korean it drew from them in squares.",
});

export default function Page() {
  return (
    <main>
      <JsonLd value={WEBSITE} />
      <JsonLd value={CONVERTER} />
      <h1 className="unseen">{data.name}</h1>
      <Case paras={PARAS} />
      <Story inputs={data.inputs.map(({ id, name, numbers }) => ({ id, name, numbers }))} first={{ ...firstPaint, adv: firstAdv }} text={text} />
      <Workbench samples={samples} glyphs={glyphs} preview={PREVIEW} texts={data.texts} />
    </main>
  );
}
