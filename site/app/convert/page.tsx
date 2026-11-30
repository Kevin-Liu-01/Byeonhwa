import data from "@/data/port.json";
import Converter from "@/components/Converter";
import JsonLd, { CONVERTER } from "@/components/JsonLd";
import { Logo } from "@/components/Logo";
import { pageMeta } from "@/lib/meta";

export const metadata = pageMeta({
  path: "/convert",
  title: `Port a font · ${data.name}`,
  description: "Drop a Latin font and Byeonhwa draws Chinese, Japanese and Korean with its strokes on your device, then writes a font you can download.",
  card: "/og-convert.png",
  alt: "The words Port a font over 永 and ten more glyphs that Byeonhwa drew from Arvo.",
});

export default function Page() {
  return (
    <main>
      <JsonLd value={CONVERTER} />
      <header className="bar">
        <a className="name" href="/">
          <Logo />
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
