"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type AnimationEvent } from "react";
import data from "@/data/port.json";
import { AUTHOR_URL } from "@/components/JsonLd";
import { castIn, pressed, type Face } from "@/lib/cast";

// The about sheet, printed from the case. At /about the case turns to look straight down, a
// sheet of paper comes down onto the type, and it lifts with the page printed on it. Leaving
// lifts it off again and the case turns back. The sheet says why Byeonhwa exists, around the
// sample texts set in the font the case is cast in and its Latin line in the font it was drawn
// from, and prints them again when a run casts a new one. The case stays cast underneath
// (app/(case)/layout.tsx).

type State = "off" | "in" | "on" | "out";

// whether the sheet was opened from the case, so leaving it goes back in history
let fromCase = false;

/** Lifts the sheet: back to the case it was opened from, or on to the case. */
function leave(router: ReturnType<typeof useRouter>) {
  if (fromCase) router.back();
  else router.push("/", { scroll: false });
}

/** The About link on the top slip, pressed while the sheet lies on the case; pressed again it
 * lifts the sheet. */
export function AboutLink() {
  const open = usePathname() === "/about";
  const router = useRouter();
  return (
    <Link
      className="about-link"
      href={open ? "/" : "/about"}
      scroll={false}
      aria-current={open ? "page" : undefined}
      onClick={(e) => {
        if (open) {
          e.preventDefault();
          leave(router);
        } else fromCase = true;
      }}
    >
      About
    </Link>
  );
}

/** The faces the sheet sets, and which font they are: each new font is printed afresh. */
type Faces = { name: string; latin: string; cast: string; drawn: boolean; n: number };

/** The sample texts as the case is cast: the font's name and the Latin line in the font it was
 * drawn from, and the Chinese, Japanese and Korean in what Byeonhwa drew. The case's own font
 * keeps its Japanese forms at private-use points, so the Japanese is read aloud from the
 * plain text beside them. */
function Specimen({ set, jaCase }: { set: Faces; jaCase: string }) {
  const latin = { fontFamily: set.latin ? `"${set.latin}", var(--sans)` : "var(--sans)" };
  const cast = { fontFamily: `"${set.cast}", var(--sans)` };
  return (
    <section className="specimen inked" aria-label={`The sample texts set in ${set.name} as Byeonhwa drew it`}>
      <p className="spec-name" style={latin}>
        {set.name}
      </p>
      <p className="spec-latin" lang="en" style={latin}>
        {data.texts.latin}
      </p>
      <div className="spec-cjk" style={cast}>
        <p lang="zh-Hans">
          <span className="spec-tag">zh</span>
          {data.texts.zh}
        </p>
        <p lang="ja">
          <span className="spec-tag">ja</span>
          {set.drawn ? (
            data.texts.ja
          ) : (
            <>
              <span className="sr">{data.texts.ja}</span>
              <span aria-hidden="true">{jaCase}</span>
            </>
          )}
        </p>
        <p lang="ko">
          <span className="spec-tag">ko</span>
          {data.texts.ko}
        </p>
      </div>
    </section>
  );
}

const AUTHOR = "Kevin Liu";
const by = data.footer.indexOf(AUTHOR);

export default function About({ jaCase }: { jaCase: string }) {
  const open = usePathname() === "/about";
  const router = useRouter();
  const [state, setState] = useState<State>(open ? "in" : "off");
  const [want, setWant] = useState<Face | null>(null);
  const [faces, setFaces] = useState<Faces | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLElement>(null);
  const seq = useRef(0);
  const added = useRef<FontFace[]>([]);
  const stale = useRef<FontFace[]>([]);
  const wanted = state !== "off";

  // the sheet comes down at /about and lifts anywhere else; the case turns under it
  useEffect(() => {
    pressed.send(open);
    const root = document.documentElement;
    if (open) {
      root.dataset.about = "";
      setState((s) => (s === "on" ? s : "in"));
    } else {
      delete root.dataset.about;
      fromCase = false;
      // focus on the sheet goes back to the link that lays it down
      if (paper.current?.contains(document.activeElement)) document.querySelector<HTMLElement>(".about-link")?.focus({ preventScroll: true });
      setState((s) => (s === "off" ? s : "out"));
    }
  }, [open]);

  useEffect(() => {
    if (state === "in") paper.current?.focus({ preventScroll: true });
  }, [state]);

  // Escape lifts the sheet before the views hear it, once the controls sheet over it is closed
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("#help:popover-open")) return;
      e.preventDefault();
      e.stopPropagation();
      leave(router);
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [open, router]);

  useEffect(() => castIn.on(setWant), []);

  // the faces load only once the sheet is wanted, and the newest font wins; until the first
  // loads, its Latin is set in the page's own face
  useEffect(() => {
    if (!want || !wanted) return;
    const n = ++seq.current;
    setFaces((f) => f ?? { name: want.name, latin: "", cast: "Byeonhwa Case", drawn: false, n });
    // FontFace.family comes back quoted, so the names are kept here
    const names = { latin: `Byeonhwa Latin ${n}`, cast: want.drawn ? `Byeonhwa Cast ${n}` : "Byeonhwa Case" };
    const latin = new FontFace(names.latin, typeof want.latin === "string" ? `url(${want.latin})` : want.latin);
    const cast = want.drawn ? new FontFace(names.cast, `url(${want.drawn})`) : null;
    Promise.all([latin.load(), cast?.load()])
      .then(() => {
        if (n !== seq.current) return;
        stale.current.push(...added.current);
        added.current = cast ? [latin, cast] : [latin];
        for (const f of added.current) document.fonts.add(f);
        setFaces({ name: want.name, ...names, drawn: !!cast, n });
      })
      // a face that does not load leaves the last one set
      .catch(() => {});
  }, [want, wanted]);

  // the faces of the last print go once the new print is on the sheet
  useEffect(() => {
    for (const f of stale.current.splice(0)) document.fonts.delete(f);
  }, [faces]);

  const ended = (e: AnimationEvent) => {
    if (e.target !== sheet.current) return;
    if (e.animationName === "press") setState("on");
    else if (e.animationName === "lift") setState("off");
  };

  return (
    <div className="about" data-state={state} onAnimationEnd={ended}>
      {state === "off" ? null : (
        <div className="about-sheet" ref={sheet}>
          <span className="about-shadow" aria-hidden="true" />
          <article className="about-paper" ref={paper} tabIndex={-1} aria-labelledby="about-title">
          <button type="button" className="about-close" aria-label="Back to the case" onClick={() => leave(router)}>
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
          <div className="about-text inked">
            <h2 id="about-title">Why {data.name} exists</h2>
            {data.why.slice(0, 2).map((p) => (
              <p key={p}>{p}</p>
            ))}
          </div>
          {faces ? <Specimen key={faces.n} set={faces} jaCase={jaCase} /> : <div className="specimen-wait" />}
          <div className="about-text inked">
            {data.why.slice(2).map((p) => (
              <p key={p}>{p}</p>
            ))}
            <p className="about-foot">
              {by < 0 ? data.footer : <>{data.footer.slice(0, by)}<a href={AUTHOR_URL}>{AUTHOR}</a>{data.footer.slice(by + AUTHOR.length)}</>} The code is on{" "}
              <a href={data.repo} target="_blank" rel="noopener noreferrer">
                GitHub
              </a>
              .
            </p>
          </div>
        </article>
        </div>
      )}
    </div>
  );
}
