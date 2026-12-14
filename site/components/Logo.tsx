import data from "@/data/port.json";
import mark from "@/data/mark.json";

// Byeonhwa's mark (scripts/identity.ts): 변 and 화 drawn by Byeonhwa from Katagami Serif, each
// on the face of a sort of type metal lit from above, then the name. It sets at the em of the
// text it stands in; the name is in the text beside it for readers that do not see the drawing.
export function Logo() {
  return (
    <>
      <svg className="logo" viewBox="0 -900 2060 1040" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient id="logo-metal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#5f5b55" />
            <stop offset="0.46" stopColor="#3b3834" />
            <stop offset="1" stopColor="#272522" />
          </linearGradient>
          <linearGradient id="logo-edge" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff8ec" stopOpacity="0.42" />
            <stop offset="0.12" stopColor="#fff8ec" stopOpacity="0" />
            <stop offset="0.88" stopColor="#000" stopOpacity="0" />
            <stop offset="1" stopColor="#000" stopOpacity="0.6" />
          </linearGradient>
          <linearGradient id="logo-face" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fffaf0" />
            <stop offset="0.6" stopColor="#ebe4d6" />
            <stop offset="1" stopColor="#c9c1b2" />
          </linearGradient>
        </defs>
        {(["변", "화"] as const).map((ch, i) => (
          <g key={ch} transform={`translate(${i * 1040 + 10} 0)`}>
            <rect x={0} y={-880} width={1000} height={1000} rx={70} fill="url(#logo-metal)" />
            <rect x={0} y={-880} width={1000} height={1000} rx={70} fill="url(#logo-edge)" />
            <path transform="translate(80 -61) scale(0.84)" d={mark[ch]} fill="url(#logo-face)" />
          </g>
        ))}
      </svg>
      <span className="logo-name">{data.name}</span>
    </>
  );
}
