import data from "@/data/port.json";
import { pageMeta } from "@/lib/meta";

export const metadata = pageMeta({
  path: "/about",
  title: `About ${data.name}`,
  description: "How Byeonhwa draws Chinese, Japanese and Korean characters with a Latin typeface's stems, serifs, terminals and curves, and what each test font covers.",
  card: "/og.jpg",
  alt: "The type case mid-cast: hanzi drawn from EB Garamond rise molten from their sorts and throw sparks.",
});

// The about sheet lies on the case (components/About.tsx), which the layout keeps.
export default function Page() {
  return null;
}
