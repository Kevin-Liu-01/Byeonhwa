"use client";

import { useEffect, useRef, useState } from "react";
import { held, view, viewing, type View } from "@/lib/cast";

// The views of the case, on a slip at the left edge above the controls (Help.tsx): across the rows at a slant, straight down, low
// among the type, and the whole case. Straight down is the view the page rests in. The view the case shows is pressed; once a person turns the
// case none is, and one press brings it back. The keys 1 to 4 choose them, and Escape puts a
// held sort back or else returns to the view straight down.

const VIEWS: { id: View; name: string; d: string }[] = [
  { id: "along", name: "Along", d: "M5.5 3.5h5l3 9h-11z M8 3.5v9 M3.8 8h8.4" },
  { id: "top", name: "Top", d: "M3 3h10v10H3z M8 3v10 M3 8h10" },
  { id: "low", name: "Low", d: "M1.5 6.5h13 M8 6.5 2.5 13 M8 6.5l5.5 6.5 M8 6.5V13" },
  { id: "whole", name: "Whole", d: "M2.5 5.5v-3h3 M10.5 2.5h3v3 M13.5 10.5v3h-3 M5.5 13.5h-3v-3" },
];

export default function Views() {
  const [shown, setShown] = useState<View | null>(null);
  const holding = useRef<string | null>(null);

  useEffect(() => viewing.on(setShown), []);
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
      const v = VIEWS[Number(e.key) - 1];
      if (!v) return;
      e.preventDefault();
      view.send(v.id);
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, []);

  return (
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
  );
}
