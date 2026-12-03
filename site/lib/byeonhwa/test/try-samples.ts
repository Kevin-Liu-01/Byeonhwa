// Measures each candidate sample font as the converter does and reports what fails.
import { readFileSync } from "node:fs";
import { loadCK } from "./load-ck";
import { Font } from "../font";
import { measure } from "../measure";
import { styleFrom } from "../render";

const files = process.argv.slice(2);
await loadCK();
const source = JSON.parse(readFileSync("public/port/source.json", "utf8"));
for (const f of files) {
  try {
    const font = Font.fromBytes(new Uint8Array(readFileSync(f)));
    const flags = [font.variable ? "var" : "", font.italic ? "ITALIC" : "", font.symbol ? "SYMBOL" : "", `latin ${font.latinCount}`].filter(Boolean).join(" ");
    const m = measure(font);
    const s = styleFrom(m, source.measure, source.cjk);
    console.log(`OK   ${font.family.padEnd(22)} ${flags.padEnd(14)} stem ${m.stem.toFixed(0)} contrast ${m.contrast_straight.toFixed(2)} head ${m.head.serif} beak ${(m.beak ?? 0).toFixed(2)} term ${m.terminal} face ${s.sx.toFixed(2)}x${s.sy.toFixed(2)}  ${f.split("/").slice(-2).join("/")}`);
  } catch (e) {
    console.log(`FAIL ${f.split("/").slice(-2).join("/")}: ${(e as Error).message}`);
  }
}
