"use client";

import { useLayoutEffect, useRef } from "react";

// A group's thumb: one shape under the chosen control that slides to the next choice. The
// group's CSS draws it from --tx, --ty, --tw and --th, and times the slide with --thumb-t;
// data-thumb turns its motion on after the first placement, so the page never opens on a thumb
// flying into place.

const CHOSEN = '[aria-checked="true"], [aria-pressed="true"], [data-on="true"]';

/** Keeps the thumb under the group's chosen control: the one `pick` returns, or else the one
 * marked aria-checked, aria-pressed or data-on. `chosen` is the choice's key, so a new choice
 * places it again. A longer slide takes longer: 180 ms and a quarter of a millisecond for each
 * pixel, to at most 280 ms. */
export function useThumb<T extends HTMLElement>(chosen: string, pick?: (g: T) => HTMLElement | null) {
  const ref = useRef<T>(null);
  const pickRef = useRef(pick);
  useLayoutEffect(() => {
    pickRef.current = pick;
  });
  useLayoutEffect(() => {
    const g = ref.current;
    if (!g) return;
    const place = () => {
      const on = pickRef.current ? pickRef.current(g) : g.querySelector<HTMLElement>(CHOSEN);
      g.style.setProperty("--tw", on ? `${on.offsetWidth}px` : "0px");
      if (!on) return;
      const was = parseFloat(g.style.getPropertyValue("--tx")) || 0;
      g.style.setProperty("--thumb-t", `${Math.min(280, 180 + Math.abs(on.offsetLeft - was) / 4)}ms`);
      g.style.setProperty("--tx", `${on.offsetLeft}px`);
      g.style.setProperty("--ty", `${on.offsetTop}px`);
      g.style.setProperty("--th", `${on.offsetHeight}px`);
    };
    place();
    const raf = requestAnimationFrame(() => (g.dataset.thumb = "on"));
    const ro = new ResizeObserver(place);
    ro.observe(g);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [chosen]);
  return ref;
}
