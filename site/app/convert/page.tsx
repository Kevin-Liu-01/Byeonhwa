import type { Metadata } from "next";
import data from "@/data/port.json";
import Converter from "@/components/Converter";
import JsonLd, { CONVERTER } from "@/components/JsonLd";

export const metadata: Metadata = {
  title: `Port a font · ${data.name}`,
  description: "Drop a Latin font and Utsushi draws Chinese, Japanese and Korean with its strokes, on your device.",
  alternates: { canonical: "/convert" },
};

export default function Page() {
  return (
    <main>
      <JsonLd value={CONVERTER} />
      <header className="bar">
        <a className="name" href="/">
          {data.name}
        </a>
        <a href={data.repo}>GitHub</a>
      </header>
      <Converter samples={{ zh: data.texts.zh, ja: data.texts.ja, ko: data.texts.ko }} />
      <footer className="foot">
        <p>{data.footer}</p>
      </footer>
    </main>
  );
}
