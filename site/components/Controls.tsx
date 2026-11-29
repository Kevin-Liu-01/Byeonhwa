"use client";

import { useCallback, useEffect, type ReactNode } from "react";

// The page is static. These buttons only set two attributes on the root, and the
// stylesheet does the rest: data-input picks the faces, data-letter lights the strokes
// that borrow from one Latin letter.
const root = () => document.documentElement;

const mark = (id: string) =>
  document.querySelectorAll<HTMLButtonElement>(".input").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.for === id)));

export function InputSwitch({ inputs }: { inputs: { id: string; name: string }[] }) {
  useEffect(() => mark(root().dataset.input ?? inputs[0].id), [inputs]);
  const pick = useCallback((id: string) => {
    root().dataset.input = id;
    mark(id);
    try {
      localStorage.setItem("port-input", id);
    } catch {}
  }, []);
  return (
    <div className="inputs" role="radiogroup" aria-label="Latin input">
      {inputs.map((i) => (
        <button
          key={i.id}
          type="button"
          role="radio"
          aria-checked={i.id === inputs[0].id}
          className="input"
          data-for={i.id}
          style={{ fontFamily: `"Latin ${i.id}", var(--sans)` }}
          onClick={() => pick(i.id)}
        >
          {i.name}
        </button>
      ))}
    </div>
  );
}

export function Letter({ letter, children }: { letter: string; children: ReactNode }) {
  const set = (on: boolean) => {
    if (on) root().dataset.letter = letter;
    else if (root().dataset.letter === letter) delete root().dataset.letter;
  };
  return (
    <button
      type="button"
      className="letter"
      data-letter={letter}
      aria-label={`Strokes that borrow from ${letter === "." ? "the period" : letter}`}
      onPointerEnter={(e) => e.pointerType === "mouse" && set(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && set(false)}
      onFocus={() => set(true)}
      onBlur={() => set(false)}
      onClick={() => set(root().dataset.letter !== letter)}
    >
      {children}
    </button>
  );
}
