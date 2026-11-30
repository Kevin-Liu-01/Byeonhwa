import seals from "@/data/seals.json";

// Seal paste on paper (port/seal.py): fine fibre noise lets the paper through the red, broad
// noise thins the paste in patches, and a slight blur gives the noise a soft edge to speckle.
// The page applies it to a seal drawn large (filter: url(#paste)); in screen pixels, so the
// fibre is the same size on every seal.
export function Paste() {
  const p = seals.paste;
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
      <filter id="paste" x="-3%" y="-3%" width="106%" height="106%" colorInterpolationFilters="sRGB">
        <feTurbulence type="fractalNoise" baseFrequency={p.fineFreq} numOctaves={2} seed={7} result="fine" />
        <feTurbulence type="fractalNoise" baseFrequency={p.broadFreq} numOctaves={2} seed={11} result="broad" />
        <feColorMatrix in="fine" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0" result="fineA" />
        <feColorMatrix in="broad" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0" result="broadA" />
        <feGaussianBlur in="SourceAlpha" stdDeviation={p.soft} result="soft" />
        <feComposite in="soft" in2="fineA" operator="arithmetic" k2={1} k3={-p.fine} k4={p.fine / 2} result="m1" />
        <feComposite in="m1" in2="broadA" operator="arithmetic" k2={1} k3={p.broad} k4={-p.broad / 2} result="m2" />
        <feComponentTransfer in="m2" result="mask">
          <feFuncA type="linear" slope={p.slope} intercept={-p.slope * p.threshold} />
        </feComponentTransfer>
        <feComposite in="SourceGraphic" in2="mask" operator="in" />
      </filter>
    </svg>
  );
}
