import type { Probe, Specimen as SpecimenData } from "@/lib/byeonhwa/probes";

// The Latin letters Byeonhwa measures, set on a copybook's four lines across the page, with
// a mark where each number was taken. The marks and the numbers below arrive one letter at a
// time, in the order measure() reads them.

const GAP = 140;

function ProbeMark({ p }: { p: Probe }) {
  if (p.kind === "ring") return <circle className="probe ring" cx={p.c[0]} cy={-p.c[1]} r={p.r} />;
  if (p.kind === "axis") return <line className="probe axis" x1={p.a[0]} y1={-p.a[1]} x2={p.b[0]} y2={-p.b[1]} />;
  // a span: the measured width, with a short tick across each end
  const [ax, ay] = [p.a[0], -p.a[1]];
  const [bx, by] = [p.b[0], -p.b[1]];
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const [nx, ny] = [(-(by - ay) / len) * 34, ((bx - ax) / len) * 34];
  return (
    <g className="probe span">
      <line x1={ax} y1={ay} x2={bx} y2={by} />
      <line x1={ax - nx} y1={ay - ny} x2={ax + nx} y2={ay + ny} />
      <line x1={bx - nx} y1={by - ny} x2={bx + nx} y2={by + ny} />
    </g>
  );
}

function Row({ data, from, to }: { data: SpecimenData; from: number; to: number }) {
  const letters = data.letters.slice(from, to);
  const top = data.ascender + 60;
  const bottom = -data.descender + 60;
  let x = 0;
  const placed = letters.map((l) => {
    const at = x;
    x += l.advance + GAP;
    return { ...l, at };
  });
  const width = x - GAP;
  return (
    <svg className="specimen-row" viewBox={`0 ${-top} ${width} ${top + bottom}`} aria-hidden="true" focusable="false">
      {[data.ascender, data.cap, data.xheight, 0, data.descender].map((y, i) => (
        <line key={i} className={y === 0 ? "rule base" : "rule"} x1={-20000} x2={20000} y1={-y} y2={-y} />
      ))}
      {placed.map((l, i) => (
        <g key={l.ch} transform={`translate(${l.at} 0)`} style={{ ["--i" as string]: from + i }}>
          <path className="latin-letter" d={l.d} />
          {l.probes.map((p, j) => (
            <ProbeMark key={j} p={p} />
          ))}
        </g>
      ))}
    </svg>
  );
}

export default function Specimen({ data, summary }: { data: SpecimenData; summary: string }) {
  const half = Math.ceil(data.letters.length / 2);
  return (
    <div className="specimen">
      <div className="specimen-one">
        <Row data={data} from={0} to={data.letters.length} />
      </div>
      <div className="specimen-two">
        <Row data={data} from={0} to={half} />
        <Row data={data} from={half} to={data.letters.length} />
      </div>
      <ul className="readings">
        {data.letters.map((l, i) =>
          l.label ? (
            <li key={l.ch} style={{ ["--i" as string]: i }}>
              <span className="reading-letter">{l.ch === "." ? "period" : l.ch}</span> {l.label}
            </li>
          ) : null,
        )}
      </ul>
      <p className="summary" style={{ ["--i" as string]: data.letters.length }}>
        {summary}
      </p>
    </div>
  );
}
