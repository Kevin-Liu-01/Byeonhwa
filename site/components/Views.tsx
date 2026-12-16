"use client";

import { useEffect, useRef, useState } from "react";
import { held, mirrored, sounding, view, viewing, type View } from "@/lib/cast";
import { startSound } from "@/lib/sound";

// The views of the case, on a slip at the left edge above the controls (Help.tsx): across the
// rows at a slant, straight down, low among the type, and the whole case. Straight down is the
// view the page rests in. The view the case shows is pressed; once a person turns the case none
// is, and one press brings it back. The keys 1 to 4 choose them, and Escape puts a held sort
// back or else returns to the view straight down. Under them a slip of its own turns the faces
// to read mirrored, as type is cast, and back, as does the key M, and turns the sound on or off,
// as does the key S.

const VIEWS: { id: View; name: string; d: string }[] = [
  { id: "along", name: "Along", d: "M5.5 3.5h5l3 9h-11z M8 3.5v9 M3.8 8h8.4" },
  { id: "top", name: "Top", d: "M3 3h10v10H3z M8 3v10 M3 8h10" },
  { id: "low", name: "Low", d: "M1.5 6.5h13 M8 6.5 2.5 13 M8 6.5l5.5 6.5 M8 6.5V13" },
  { id: "whole", name: "Whole", d: "M2.5 5.5v-3h3 M10.5 2.5h3v3 M13.5 10.5v3h-3 M5.5 13.5h-3v-3" },
];

export default function Views() {
  const [shown, setShown] = useState<View | null>(null);
  const [mirror, setMirror] = useState(false);
  const holding = useRef<string | null>(null);
  const turned = useRef(false);
  const [audible, setAudible] = useState(false);
  const hears = useRef(false);

  useEffect(() => viewing.on(setShown), []);
  useEffect(
    () =>
      mirrored.on((on) => {
        turned.current = on;
        setMirror(on);
      }),
    [],
  );
  useEffect(() => {
    const stop = startSound();
    const off = sounding.on((on) => {
      hears.current = on;
      setAudible(on);
    });
    return () => {
      off();
      stop();
    };
  }, []);
  useEffect(
    () =>
      held.on((key) => {
        holding.current = key;
      }),
    [],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // the about sheet lying on the case takes the keys itself
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || document.documentElement.hasAttribute("data-about")) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      if (e.key === "Escape") return holding.current ? held.send(null) : view.send("top");
      if (e.key === "m" || e.key === "M") return mirrored.send(!turned.current);
      if (e.key === "s" || e.key === "S") return sounding.send(!hears.current);
      const v = VIEWS[Number(e.key) - 1];
      if (!v) return;
      e.preventDefault();
      view.send(v.id);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  return (
    <>
      <nav className="slip views" aria-label="Views of the case">
        {VIEWS.map((v, i) => (
          <button key={v.id} type="button" className="view" aria-pressed={shown === v.id} aria-keyshortcuts={String(i + 1)} aria-label={v.name} onClick={() => view.send(v.id)}>
            <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d={v.d} />
            </svg>
            <span className="view-name" aria-hidden="true">
              {v.name}
              <kbd>{i + 1}</kbd>
            </span>
          </button>
        ))}
      </nav>
      <div className="slip">
        <button type="button" className="view" aria-pressed={mirror} aria-keyshortcuts="M" aria-label="Mirror" onClick={() => mirrored.send(!mirror)}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M8 2v1.6M8 5.4V7M8 8.8v1.6M8 12.2V14 M5.8 4.5 2.5 11.5h3.3z M10.2 4.5l3.3 7h-3.3z" />
          </svg>
          <span className="view-name" aria-hidden="true">
            Mirror
            <kbd>M</kbd>
          </span>
        </button>
        <button type="button" className="view" aria-pressed={audible} aria-keyshortcuts="S" aria-label="Sound" onClick={() => sounding.send(!audible)}>
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5z M10.6 5.9a3 3 0 0 1 0 4.2 M12.5 4.1a5.6 5.6 0 0 1 0 7.8" />
          </svg>
          <span className="view-name" aria-hidden="true">
            Sound
            <kbd>S</kbd>
          </span>
        </button>
      </div>
    </>
  );
}
