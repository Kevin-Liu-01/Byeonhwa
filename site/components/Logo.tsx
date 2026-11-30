import data from "@/data/port.json";
import seals from "@/data/seals.json";

// Byeonhwa's logo (port/logo.py): seal A in the site's red, then the name in ink. It sets at
// the em of the text it stands in, the seal from the descender line to the ascender line and
// the name on that text's baseline; the name is in the text beside it for readers that do
// not see the drawing.
export function Logo() {
  const [x, y, w, h] = seals.lockup.viewBox;
  return (
    <>
      <svg
        className="logo"
        viewBox={`${x} ${y} ${w} ${h}`}
        style={{ width: `${w / 1000}em`, height: `${h / 1000}em`, verticalAlign: `${-(y + h) / 1000}em` }}
        aria-hidden="true"
        focusable="false"
      >
        <path className="seal" fillRule="evenodd" transform={`translate(0 ${seals.lockup.shift}) scale(${seals.lockup.scale})`} d={seals.a.d} />
        <path d={seals.lockup.word} />
      </svg>
      <span className="unseen">{data.name}</span>
    </>
  );
}
