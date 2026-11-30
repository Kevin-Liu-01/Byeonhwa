import logo from "@/data/logo.json";

// Utsushi's logo (port/logo.py): the seal of 写 in the site's red, then the name in ink.
// It sets at the em of the text it stands in, with the name on that text's baseline, and
// the name is in the text beside it for readers that do not see the drawing.
export function Logo() {
  const [x, y, w, h] = logo.viewBox;
  return (
    <>
      <svg
        className="logo"
        viewBox={`${x} ${y} ${w} ${h}`}
        style={{ width: `${w / 1000}em`, height: `${h / 1000}em`, verticalAlign: `${-(y + h) / 1000}em` }}
        aria-hidden="true"
        focusable="false"
      >
        <path className="seal" d={logo.seal} />
        <path d={logo.word} />
      </svg>
      <span className="unseen">Utsushi</span>
    </>
  );
}
