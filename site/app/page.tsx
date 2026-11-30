import type { Metadata } from "next";
import data from "@/data/port.json";
import first from "@/data/story-first.json";
import Story from "@/components/Story";
import JsonLd, { WEBSITE } from "@/components/JsonLd";

type Inst = [string, number, number, number];
const firstPaint = first as unknown as {
  n: number;
  caption: string;
  wide: { inst: Inst[]; glyphs: Record<string, string> };
  narrow: { inst: Inst[]; glyphs: Record<string, string> };
};

export const metadata: Metadata = { alternates: { canonical: "/" } };

export default function Page() {
  return (
    <main>
      <JsonLd value={WEBSITE} />
      <header className="bar">
        <h1 className="name">{data.name}</h1>
        <a href={data.repo}>GitHub</a>
      </header>

      <Story inputs={data.inputs.map(({ id, name, numbers }) => ({ id, name, numbers }))} first={firstPaint} />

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

      <footer className="foot">
        <p>{data.footer}</p>
      </footer>
    </main>
  );
}
