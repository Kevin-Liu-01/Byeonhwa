import { readFileSync } from "node:fs";
import { join } from "node:path";
import data from "@/data/port.json";
import howto from "@/data/howto.json";
import first from "@/data/story-first.json";
import Story, { type StoryText } from "@/components/Story";
import JsonLd, { WEBSITE } from "@/components/JsonLd";
import { Logo } from "@/components/Logo";
import { pageMeta } from "@/lib/meta";

type Inst = [string, number, number, number];
const firstPaint = first as unknown as {
  n: number;
  caption: string;
  guides: { asc: number; x: number; desc: number };
  wide: { inst: Inst[]; glyphs: Record<string, string> };
  narrow: { inst: Inst[]; glyphs: Record<string, string> };
};

// the first input's captions and finale rows go into the server HTML, so a reader without
// script, a crawler and an answer engine read what the canvas draws
const story = JSON.parse(readFileSync(join(process.cwd(), "public/story", `${data.inputs[0].id}.json`), "utf8")) as StoryText;
const text: StoryText = {
  captions: story.captions,
  finale: story.finale.map(({ name, note, status }) => ({ name, note, status })),
};

export const metadata = pageMeta({
  path: "/",
  title: data.name,
  description: data.description,
  card: "/og.png",
  alt: "Ag and the 永 Byeonhwa draws from it, in Katagami Sans, Katagami Serif, Arvo and EB Garamond.",
});

export default function Page() {
  return (
    <main>
      <JsonLd value={WEBSITE} />
      <header className="bar">
        <h1 className="name">
          <Logo />
        </h1>
        <nav className="links">
          <a href="/convert">Port a Font</a>
          <a href={data.repo}>GitHub</a>
        </nav>
      </header>

      <Story inputs={data.inputs.map(({ id, name, numbers }) => ({ id, name, numbers }))} first={firstPaint} text={text} />

      <section className="text">
        <h2>Test fonts</h2>
        <p>{data.fonts}</p>
        <div className="paragraphs">
          <p className="latin big">{data.texts.latin}</p>
          <p lang="zh-Hans">{data.texts.zh}</p>
          <p lang="ja">{data.texts.ja}</p>
          <p lang="ko">{data.texts.ko}</p>
        </div>
      </section>

      <section className="text howto">
        <h2>{howto.question}</h2>
        <ol>
          {howto.steps.map((step) => {
            const [before, after] = step.split("/convert");
            return (
              <li key={step}>
                {after === undefined ? step : <>{before}<a href="/convert">/convert</a>{after}</>}
              </li>
            );
          })}
        </ol>
        {howto.limits.map((limit) => (
          <p key={limit}>{limit}</p>
        ))}
      </section>

      <footer className="foot">
        <p>{data.footer}</p>
      </footer>
    </main>
  );
}
