import data from "@/data/port.json";
import mark from "@/data/mark.json";

// Byeonhwa's mark (scripts/identity.ts): 변 and 화 drawn by Byeonhwa from Katagami Serif, each
// in a square of manuscript paper, then the name. It sets at the em of the text it stands in;
// the name is in the text beside it for readers that do not see the drawing.
export function Logo() {
  return (
    <>
      <svg className="logo" viewBox="0 -900 2060 1040" aria-hidden="true" focusable="false">
        {(["변", "화"] as const).map((ch, i) => (
          <g key={ch} transform={`translate(${i * 1040 + 10} 0)`}>
            <rect className="logo-cell" x={0} y={-880} width={1000} height={1000} />
            <path transform="translate(80 -61) scale(0.84)" d={mark[ch]} />
          </g>
        ))}
      </svg>
      <span className="logo-name">{data.name}</span>
    </>
  );
}
