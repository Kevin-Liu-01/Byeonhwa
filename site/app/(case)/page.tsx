import data from "@/data/port.json";
import JsonLd, { CONVERTER, WEBSITE } from "@/components/JsonLd";
import { pageMeta } from "@/lib/meta";

export const metadata = pageMeta({
  path: "/",
  title: data.name,
  description: data.description,
  card: "/og.png",
  alt: "Byeonhwa's manuscript sheet: a Latin font's letters on ruled lines, and the Chinese, Japanese and Korean it drew from them in squares.",
});

// The case is the page (layout.tsx).
export default function Page() {
  return (
    <>
      <JsonLd value={WEBSITE} />
      <JsonLd value={CONVERTER} />
    </>
  );
}
