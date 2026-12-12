// The first screen: hello in every script, all in one Latin font, set as large as the screen
// allows. The words the font already has stand drawn. Every glyph it lacks starts as tofu, the
// empty box a font shows for a character it does not have, and Byeonhwa writes each one in: a
// vermilion pen traces its outline and the ink fills it. A Chinese, Japanese or Korean glyph keeps
// the box as the square it was written in; around the other scripts it fades. The fonts under
// it set the whole page in another input, and the poster is written again in it. CSS runs the
// writing from the first paint; with reduced motion the poster shows its end.

import { Fragment, useEffect, useRef } from "react";
import { useGlide } from "@/lib/glide";
import { portShown, SCREEN } from "@/lib/screen";
import { useThumb } from "@/lib/thumb";

type Inst = [string, number, number, number];
export type HeroRow = { name: string; status: string; note: string; inst: Inst[]; width: number; rtl: boolean };
export type HeroWords = { rows: HeroRow[]; glyphs: Record<string, { d: string; a: number }> };
type Input = { id: string; name: string };

// the source first, then the scripts interleaved so the writing runs all over the poster
const ORDER = ["Latin", "Chinese, simplified", "Cyrillic", "Japanese", "Hebrew", "Greek", "Korean", "Devanagari", "Chinese, traditional", "Arabic", "Thai"];
// the words in each line of the poster, on a wide screen and on a tall one
const LINES = { w: [3, 2, 2, 4], n: [2, 1, 1, 2, 1, 2, 2] } as const;
const GAP = 0.3; // em: the least space between two words in a line
const TALL = 1.15; // em: a word's height, its box from 900 above the baseline to 250 below
const WRITE_MS = 1500; // the whole poster's writing, after the tofu has been seen
// scripts written one character a square, as 원고지 has them, keep the square once written
const SQUARED = new Set(["Chinese, simplified", "Chinese, traditional", "Japanese", "Korean"]);

function ordered(rows: HeroRow[]) {
  const at = (r: HeroRow) => (ORDER.includes(r.name) ? ORDER.indexOf(r.name) : ORDER.length);
  return [...rows].sort((p, q) => at(p) - at(q));
}

const em = (r: HeroRow) => (r.width + 40) / 1000;

/** Each word's size in one layout. A line is set to the width of the page (--W); if the lines
 * together would run taller than the room left for them (--H), every line shrinks by the same
 * share. Both are linear in the viewport, so the CSS works out each size before any script. */
function sizes(rows: HeroRow[], counts: readonly number[], room: string) {
  const counted = counts.reduce((a, b) => a + b, 0) === rows.length ? counts : rows.map(() => 1);
  const lines: HeroRow[][] = [];
  let i = 0;
  for (const c of counted) lines.push(rows.slice(i, (i += c)));
  const ems = lines.map((l) => l.reduce((a, r) => a + em(r), 0) + GAP * (l.length - 1));
  const k = ems.reduce((a, e) => a + 1 / e, 0);
  const size = new Map<string, string>();
  const breaks = new Set<string>(); // the words that close a line
  lines.forEach((l, j) => {
    const e = ems[j] * 1.004; // a hair under the width, so rounding never wraps a line
    l.forEach((r) => size.set(r.name, `min(calc(var(--W) / ${e.toFixed(3)}), calc(${room} / ${(TALL * k * e).toFixed(3)}))`));
    breaks.add(l[l.length - 1].name);
  });
  return { size, breaks, lines: lines.length };
}

/** `shown` is the input the words are in, which trails `input` while a picked input loads. */
export default function Hero({ words, shown, inputs, input, pick }: { words: HeroWords; shown: string; inputs: Input[]; input: string; pick: (id: string) => void }) {
  const rows = ordered(words.rows);
  const wide = sizes(rows, LINES.w, "var(--Hw)");
  const tall = sizes(rows, LINES.n, "var(--Hn)");
  const total = rows.reduce((n, r) => n + (r.status === "ported" ? r.inst.length : 0), 0);
  const thumb = useThumb<HTMLDivElement>(input);
  useGlide(thumb);
  // leaving for the converter marks this poster written, so the story comes back as it was left
  const say = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const left = () => {
      if (portShown()) say.current?.setAttribute("data-written", "");
    };
    addEventListener(SCREEN, left);
    return () => removeEventListener(SCREEN, left);
  }, []);
  let n = 0;
  return (
    <section className="hero" aria-label="Hello in every script" style={{ ["--lw" as string]: wide.lines, ["--ln" as string]: tall.lines }}>
      <h2 className="unseen">Hello in every script</h2>
      <div className="say" key={shown} ref={say} style={{ ["--step" as string]: `${Math.round(WRITE_MS / Math.max(1, total))}ms` }}>
        {rows.map((r) => {
          const ported = r.status === "ported";
          return (
            <Fragment key={r.name}>
              <span className={ported ? "say-word ported" : "say-word"} style={{ ["--fw" as string]: wide.size.get(r.name), ["--fn" as string]: tall.size.get(r.name) }}>
                <svg viewBox={`${-r.width / 2 - 20} -900 ${r.width + 40} 1150`} style={{ width: `${em(r)}em` }} role="img" aria-label={`${r.name}, ${r.note.toLowerCase()}`}>
                  {r.inst.map(([gid, X, Y, K], j) => {
                    const g = words.glyphs[gid];
                    if (!g) return null;
                    const t = { ["--n" as string]: ported ? n++ : 0 };
                    return (
                      <g key={j} style={t}>
                        {ported ? <rect className={SQUARED.has(r.name) ? "tofu square" : "tofu"} x={X + 60 * K} y={Y - 780 * K} width={Math.max(120, g.a - 120) * K} height={840 * K} /> : null}
                        <path className="say-glyph" d={g.d} transform={`translate(${X} ${Y}) scale(${K})`} pathLength={1} />
                      </g>
                    );
                  })}
                </svg>
                <span className="say-name">{r.name}</span>
              </span>
              {wide.breaks.has(r.name) ? <span className="say-break w" /> : null}
              {tall.breaks.has(r.name) ? <span className="say-break n" /> : null}
            </Fragment>
          );
        })}
      </div>
      <div className="inputs switch glide" role="radiogroup" aria-label="Latin input" ref={thumb}>
        {inputs.map((i) => (
          <button
            key={i.id}
            type="button"
            role="radio"
            aria-checked={i.id === input}
            className="input"
            style={{ fontFamily: `"Latin ${i.id}", var(--sans)` }}
            onClick={() => pick(i.id)}
          >
            {i.name}
          </button>
        ))}
      </div>
    </section>
  );
}
