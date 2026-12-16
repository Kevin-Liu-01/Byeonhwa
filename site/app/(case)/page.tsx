import data from "@/data/port.json";
import JsonLd, { CONVERTER, WEBSITE } from "@/components/JsonLd";
import { pageMeta } from "@/lib/meta";

export const metadata = pageMeta({
  path: "/",
  title: data.name,
  description: data.description,
  card: "/og.jpg",
  alt: "The type case mid-cast: hanzi drawn from EB Garamond rise molten from their sorts and throw sparks.",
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
