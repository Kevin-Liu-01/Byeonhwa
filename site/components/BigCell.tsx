import type { Anatomy } from "@/lib/byeonhwa/anatomy";
import type { SpecimenLetter } from "@/lib/byeonhwa/probes";

// One glyph large in a manuscript square with its 米字 guide: each stroke's median in green,
// the Latin letter each end borrows in a ring beyond it, and the drawn strokes over them.
// A run plays it in that order; a glyph picked from the sheet shows at once.

function Tag({ x, y, letter, latin }: { x: number; y: number; letter: string; latin?: SpecimenLetter }) {
  return (
    <g className="tag" transform={`translate(${x} ${y})`}>
      <circle r={RING} />
      {latin ? (
        // the letter from the dropped font itself, scaled into the ring by its x-height
        <path d={latin.d} transform={`scale(0.12) translate(${-latin.advance / 2} 300)`} />
      ) : (
        <text dy="0.35em">{letter}</text>
      )}
    </g>
  );
}

const VIEW = [-90, -970, 1180, 1180]; // x, y, width, height
const RING = 52;

/** A ring's centre kept inside the view box, so a ring past the cell's edge stays on screen
 * where the cell spans a phone's width (Arvo's 永, whose 捺 ends on c's terminal). */
function inside(v: number, start: number, size: number): number {
  return Math.min(start + size - RING - 4, Math.max(start + RING + 4, v));
}

export default function BigCell({ anatomy, letters, play }: { anatomy: Anatomy | null; letters: SpecimenLetter[]; play: boolean }) {
  const byChar = new Map(letters.map((l) => [l.ch, l]));
  const ch = anatomy ? (anatomy.key.startsWith("ja:") ? anatomy.key.slice(3) : anatomy.key) : "";
  return (
    <svg className={play ? "cell-big play" : "cell-big"} viewBox={VIEW.join(" ")} role="img" aria-label={ch ? `${ch}, taken apart into its strokes` : "An empty manuscript square"}>
      <rect className="cell-edge" x={0} y={-880} width={1000} height={1000} />
      <g className="guide">
        <line x1={500} y1={-880} x2={500} y2={120} />
        <line x1={0} y1={-380} x2={1000} y2={-380} />
        <line x1={0} y1={-880} x2={1000} y2={120} />
        <line x1={1000} y1={-880} x2={0} y2={120} />
      </g>
      {anatomy ? (
        <g key={anatomy.key + (play ? ":play" : "")}>
          {anatomy.strokes.map((s, i) => (
            <path key={`s${i}`} className="stroke" d={s.d} style={{ ["--i" as string]: i }} />
          ))}
          {anatomy.strokes.map((s, i) => (
            <path key={`m${i}`} className="median" d={s.median} pathLength={1} style={{ ["--i" as string]: i }} />
          ))}
          {anatomy.strokes.flatMap((s, i) =>
            s.ends.map((e, j) => (
              <g key={`t${i}-${j}`} style={{ ["--i" as string]: i }} className="tag-wrap">
                <Tag x={inside(e.x, VIEW[0], VIEW[2])} y={inside(e.y, VIEW[1], VIEW[3])} letter={e.letter} latin={byChar.get(e.letter)} />
              </g>
            )),
          )}
        </g>
      ) : null}
    </svg>
  );
}
