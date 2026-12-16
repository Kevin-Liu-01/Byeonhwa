import data from "@/data/port.json";

// Structured data in the server HTML, for search and answer engines.
export const AUTHOR_URL = "https://www.kevinliu.studio";
// the Person every Kevin Liu site shares: its @id lets search engines read one author across them
const AUTHOR = {
  "@type": "Person",
  "@id": `${AUTHOR_URL}/#kevin`,
  name: "Kevin Liu",
  url: AUTHOR_URL,
  sameAs: ["https://github.com/Kevin-Liu-01", "https://x.com/kevskgs", "https://www.linkedin.com/in/kevin-liu-princeton"],
};

export const WEBSITE = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: data.name,
  url: data.url,
  description: data.description,
  inLanguage: "en",
  author: AUTHOR,
  creator: { "@id": AUTHOR["@id"] },
};

export const CONVERTER = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: data.name,
  url: data.url,
  description:
    "Pick a sample or drop a Latin font and Byeonhwa draws about 8,900 Chinese, Japanese and Korean glyphs with its strokes on your device, then writes a font you can download. " +
    "The code is licensed under the MIT License, and every font it writes is licensed under the SIL Open Font License 1.1.",
  applicationCategory: "DesignApplication",
  operatingSystem: "Any",
  browserRequirements: "A browser with WebAssembly and module Web Workers",
  isAccessibleForFree: true,
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  license: "https://opensource.org/licenses/MIT",
  author: AUTHOR,
  sameAs: data.repo,
};

export default function JsonLd({ value }: { value: object }) {
  // < is escaped so no string in the data can close the script element
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(value).replace(/</g, "\\u003c") }} />;
}
