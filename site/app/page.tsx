import data from "@/data/port.json";
import { InputSwitch, Letter } from "@/components/Controls";

// Glyphs are drawn in em units with y down: the ideographic em box runs from -880 to 120.
// The stills keep a margin around it for the letters set beyond the stroke ends.
const BOX = "0 -880 1000 1000";
const STAGE = "-150 -1030 1300 1300";

type Stroke = { d: string; letters: string[] };
type Median = { d: string; ends: string[]; pts?: number[][]; letters?: string[] };

function Glyph({ d, strokes, label, still }: { d: string; strokes: Stroke[]; label: string; still?: boolean }) {
  return (
    <svg className={still ? "glyph stage" : "glyph"} viewBox={still ? STAGE : BOX} role="img" aria-label={label}>
      <path className="ink" d={d} />
      {strokes.map((s, i) => (
        <path key={i} className="lit" d={s.d} data-l={s.letters.join(" ")} />
      ))}
    </svg>
  );
}

function Contours() {
  return (
    <svg className="stage" viewBox={STAGE} role="img" aria-label="Noto Sans CJK outlines of 永">
      {data.source.contours.map((d, i) => (
        <path key={i} className="contour" d={d} />
      ))}
    </svg>
  );
}

function Medians({ medians, ends }: { medians: Median[]; ends?: { x: number; y: number; letter: string }[] }) {
  return (
    <svg className="stage" viewBox={STAGE} role="img" aria-label={ends ? "Medians of 永 with the Latin letter each end borrows from" : "Medians of 永"}>
      {medians.map((m, i) => (
        <path key={i} className={ends ? "median lit-line" : "median"} d={m.d} data-l={m.letters?.join(" ")} />
      ))}
      {!ends &&
        medians.flatMap((m, i) =>
          (m.pts ?? []).map((p, k) => (
            <circle key={`${i}-${k}`} className={m.ends[k] === "free" ? "end free" : "end joined"} cx={p[0]} cy={p[1]} r={22} />
          )),
        )}
      {ends?.map((e, i) => (
        <text key={i} className="end-letter" x={e.x} y={e.y} data-l={e.letter}>
          {e.letter}
        </text>
      ))}
    </svg>
  );
}

export default function Page() {
  return (
    <main>
      <header className="bar">
        <a href={data.repo}>GitHub</a>
      </header>

      <section className="hero">
        <div className="hero-glyph">
          {data.inputs.map((i) => (
            <div key={i.id} className="by-input" data-show={i.id}>
              <Glyph d={i.glyph.d} strokes={i.glyph.strokes} label={`永 drawn from ${i.name}`} />
            </div>
          ))}
        </div>
        <div className="hero-text">
          <h1>{data.name}</h1>
          <p>{data.description}</p>
          <div className="letters latin" aria-label="The Latin letters the tool measures">
            {data.letters.map((l) => (
              <Letter key={l} letter={l}>
                {l}
              </Letter>
            ))}
          </div>
          <InputSwitch inputs={data.inputs.map(({ id, name }) => ({ id, name }))} />
          {data.inputs.map((i) => (
            <p key={i.id} className="numbers mono by-input" data-show={i.id}>
              {i.numbers}
            </p>
          ))}
        </div>
      </section>

      <section className="how">
        <h2>How it works</h2>
        <ol className="stages">
          <li>
            <Contours />
            <p>{data.stages[0]}</p>
          </li>
          <li>
            <Medians medians={data.source.medians} />
            <p>{data.stages[1]}</p>
          </li>
          <li>
            {data.inputs.map((i) => (
              <div key={i.id} className="by-input" data-show={i.id}>
                <Medians medians={i.medians} ends={i.ends} />
              </div>
            ))}
            <p>{data.stages[2]}</p>
          </li>
          <li>
            {data.inputs.map((i) => (
              <div key={i.id} className="by-input" data-show={i.id}>
                <Glyph d={i.glyph.d} strokes={i.glyph.strokes} label={`永 drawn from ${i.name}`} still />
              </div>
            ))}
            <p>{data.stages[3]}</p>
          </li>
        </ol>
      </section>

      <section className="four">
        <h2>Four inputs</h2>
        <p>{data.four}</p>
        <div className="four-grid">
          {data.inputs.map((i) => (
            <figure key={i.id} style={{ ["--f" as string]: `"Latin ${i.id}"`, ["--p" as string]: `"Port ${i.id}"` }}>
              <Glyph d={i.glyph.d} strokes={[]} label={`永 drawn from ${i.name}`} still />
              <figcaption>
                <span className="four-latin">{i.name}</span>
                <span className="four-cjk" lang="zh-Hans">{data.row}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="text">
        <h2>Test fonts</h2>
        <p>{data.fonts}</p>
        <div className="paragraphs">
          <p className="latin big">{data.texts.latin}</p>
          <p lang="zh-Hans">{data.texts.zh}</p>
          <p lang="ja">{data.texts.ja}</p>
          <p lang="ko">{data.texts.ko}</p>
        </div>
      </section>

      <footer className="foot">
        <p>{data.footer}</p>
      </footer>
    </main>
  );
}
