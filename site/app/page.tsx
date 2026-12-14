import { readFileSync } from "node:fs";
import { join } from "node:path";
import data from "@/data/port.json";
import samples from "@/data/samples.json";
import Case from "@/components/Case";
import Workbench from "@/components/Workbench";
import Views from "@/components/Views";
import Help from "@/components/Help";
import JsonLd, { CONVERTER, WEBSITE } from "@/components/JsonLd";
import { pageMeta } from "@/lib/meta";

// Every glyph the converter draws, in the order a run draws them: the case holds a sort for
// each, and its sort's place in the case follows this order.
const order = (JSON.parse(readFileSync(join(process.cwd(), "public/port/medians.json"), "utf8")) as { keys: string[] }).keys;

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
      <Case order={order} />
      <div className="side">
        <Views />
        <Help />
      </div>
      <Workbench samples={samples} order={order} />
    </main>
  );
}
