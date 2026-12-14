import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import data from "@/data/port.json";
import samples from "@/data/samples.json";
import Case from "@/components/Case";
import Workbench from "@/components/Workbench";
import Views from "@/components/Views";
import Help from "@/components/Help";
import About from "@/components/About";

// The case and its bench under every page, so the case stays cast while the about sheet is laid
// on it and lifted.

// Every glyph the converter draws, in the order a run draws them: the case holds a sort for
// each, and its sort's place in the case follows this order.
const order = (JSON.parse(readFileSync(join(process.cwd(), "public/port/medians.json"), "utf8")) as { keys: string[] }).keys;

// the Japanese paragraph at the private-use points where the case's own font keeps its Japanese
// forms (scripts/case-font.ts)
const jaForms = new Map(order.filter((k) => k.startsWith("ja:")).map((k, i) => [k.slice(3), String.fromCharCode(0xe000 + i)]));
const jaCase = [...data.texts.ja].map((ch) => jaForms.get(ch) ?? ch).join("");

export default function CaseLayout({ children }: { children: ReactNode }) {
  return (
    <main>
      <Case order={order} />
      <div className="side">
        <Views />
        <Help />
      </div>
      <Workbench samples={samples} order={order} />
      <About jaCase={jaCase} />
      {children}
    </main>
  );
}
