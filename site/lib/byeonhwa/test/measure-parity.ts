// Measure parity: measure() of the four inputs at their default instance against what Python's
// measure() wrote to build/web/measure-<label>.json. Run from site/:
//
//   pnpm tsx lib/byeonhwa/test/measure-parity.ts
//
// It prints every numeric field that differs by more than 0.5% relative and 0.5 units absolute,
// every non-numeric field that differs, and then every smaller numeric difference too. It exits
// 1 when a field is over tolerance or a non-numeric field differs.

import { readFileSync } from "fs";
import { homedir } from "os";
import path from "path";
import { fileURLToPath } from "url";
import { Font } from "../font";
import { measure } from "../measure";
import { loadCK } from "./load-ck";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const KATAGAMI = process.env.KATAGAMI ?? path.join(homedir(), "repos/Katagami");

const INPUTS: Record<string, string> = {
  KSans: `${KATAGAMI}/fonts/sans/KatagamiSans[wght].ttf`,
  KSerif: `${KATAGAMI}/fonts/serif/KatagamiSerif[wght].ttf`,
  Slab: `${REPO}/vendor/arvo/Arvo-Regular.ttf`,
  Oldstyle: `${REPO}/vendor/eb-garamond/EBGaramond[wght].ttf`,
};

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Python writes NaN bare, which JSON.parse refuses. */
function readRef(file: string): Json {
  return JSON.parse(readFileSync(file, "utf8").replace(/\bNaN\b/g, '"NaN"'), (_, v) => (v === "NaN" ? NaN : v));
}

function flatten(v: unknown, at: string, out: Map<string, unknown>) {
  if (v !== null && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) flatten(x, at ? `${at}.${k}` : k, out);
  } else {
    out.set(at, v);
  }
}

const sameNumber = (a: number, b: number) => a === b || (Number.isNaN(a) && Number.isNaN(b));

async function main() {
  await loadCK();
  let failed = false;
  for (const [label, file] of Object.entries(INPUTS)) {
    const t0 = performance.now();
    const font = Font.fromBytes(new Uint8Array(readFileSync(file)));
    const t1 = performance.now();
    const got = measure(font);
    const t2 = performance.now();
    measure(font);
    const t3 = performance.now();

    const ref = new Map<string, unknown>();
    const mine = new Map<string, unknown>();
    flatten(readRef(`${REPO}/build/web/measure-${label}.json`), "", ref);
    flatten(JSON.parse(JSON.stringify(got, (_, v) => (Number.isNaN(v) ? "NaN" : v)), (_, v) => (v === "NaN" ? NaN : v)), "", mine);

    const over: string[] = [];
    const small: string[] = [];
    let numbers = 0;
    let identical = 0;
    for (const key of new Set([...ref.keys(), ...mine.keys()])) {
      const a = mine.get(key);
      const b = ref.get(key);
      if (!ref.has(key) || !mine.has(key)) {
        over.push(`${key}: ${ref.has(key) ? "missing here" : "not in Python"} (Python ${JSON.stringify(b)}, here ${JSON.stringify(a)})`);
      } else if (typeof a === "number" && typeof b === "number") {
        numbers++;
        if (sameNumber(a, b)) {
          identical++;
          continue;
        }
        const d = Math.abs(a - b);
        const line = `${key}: Python ${b}, here ${a} (diff ${d.toPrecision(3)}, ${b ? ((100 * d) / Math.abs(b)).toFixed(3) : "inf"}%)`;
        if (Number.isNaN(d) || (d > 0.005 * Math.abs(b) && d > 0.5)) over.push(line);
        else small.push(line);
      } else if (a !== b) {
        over.push(`${key}: Python ${JSON.stringify(b)}, here ${JSON.stringify(a)}`);
      }
    }
    if (over.length) failed = true;
    console.log(
      `${label} (${got.font}): ${identical}/${numbers} numbers identical, ${over.length} over tolerance, ${small.length} within it;` +
        ` load ${(t1 - t0).toFixed(0)} ms, measure ${(t2 - t1).toFixed(0)} ms (again ${(t3 - t2).toFixed(0)} ms)`,
    );
    for (const line of over) console.log(`  OVER  ${line}`);
    for (const line of small) console.log(`  small ${line}`);
  }

  // a font without some of the letters measure reads: a clear error naming them
  const base = Font.fromBytes(new Uint8Array(readFileSync(INPUTS.Slab)));
  const gone = "jtq.";
  const partial: Font = Object.create(base);
  partial.glyph = (ch: string) => (gone.includes(ch) ? null : base.glyph(ch));
  try {
    measure(partial);
    console.log("missing letters: measure() did not throw");
    failed = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const ok = err instanceof Error && msg.includes("j, q, t and the period");
    console.log(`missing letters: ${ok ? "ok" : "WRONG"}: ${msg}`);
    if (!ok) failed = true;
  }
  process.exit(failed ? 1 : 0);
}

main();
