import { readFileSync } from "node:fs";
import { join } from "node:path";
import data from "@/data/port.json";
import samples from "@/data/samples.json";
import Workbench from "@/components/Workbench";
import JsonLd, { CONVERTER, WEBSITE } from "@/components/JsonLd";
import { pageMeta } from "@/lib/meta";

// The glyphs the converter draws, in the order medians.json keeps them, and the ones the
// first sample draws at once: 永 and a line of each script.
const keys = (JSON.parse(readFileSync(join(process.cwd(), "public/port/medians.json"), "utf8")) as { keys: string[] }).keys;
const glyphs = { chars: keys.filter((k) => !k.startsWith("ja:")).join(""), ja: keys.filter((k) => k.startsWith("ja:")).map((k) => k.slice(3)).join("") };
const PREVIEW = [..."永一人大天中国日月山水火木心文字学书道我和あいのするかアカナン한글가나다랑서울의를"].filter((k) => keys.includes(k));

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
      <Workbench samples={samples} glyphs={glyphs} preview={PREVIEW} texts={data.texts} />
    </main>
  );
}
