"use client";

import { useEffect, type RefObject } from "react";

// A group's hover: one shape behind its controls that follows a mouse from control to control.
// The group's .glide CSS draws it from --hx, --hy, --hw and --hh. data-glide is "in" for the
// frame it appears, "move" while it may travel, and absent while it fades out where it was.

const CONTROL = "a, button, label";
const REACH = 12; // the farthest a first appearance starts from its control, toward the pointer

/** Moves the group's hover shape to the control under a mouse or under keyboard focus. */
export function useGlide(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const g = ref.current;
    if (!g) return;
    let pointer = false;
    const place = (c: HTMLElement, dx = 0, dy = 0) => {
      const a = g.getBoundingClientRect();
      const b = c.getBoundingClientRect();
      g.style.setProperty("--hx", `${b.left - a.left - g.clientLeft + dx}px`);
      g.style.setProperty("--hy", `${b.top - a.top - g.clientTop + dy}px`);
      g.style.setProperty("--hw", `${b.width}px`);
      g.style.setProperty("--hh", `${b.height}px`);
    };
    // the first appearance grows in a little toward where the pointer came from, then glides home
    const show = (c: HTMLElement, x?: number, y?: number) => {
      if (g.dataset.glide === "move") return place(c);
      const b = c.getBoundingClientRect();
      const lean = (p: number | undefined, mid: number) => (p === undefined ? 0 : Math.max(-REACH, Math.min(REACH, (p - mid) * 0.25)));
      place(c, lean(x, b.left + b.width / 2), lean(y, b.top + b.height / 2));
      g.dataset.glide = "in";
      void getComputedStyle(g, "::after").translate;
      g.dataset.glide = "move";
      place(c);
    };
    const hide = () => delete g.dataset.glide;
    const target = (e: Event) => {
      const c = (e.target as Element).closest<HTMLElement>(CONTROL);
      return c && g.contains(c) ? c : null;
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      pointer = true;
      const c = target(e);
      if (c) show(c, e.clientX, e.clientY);
    };
    const leave = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      pointer = false;
      if (!g.contains(document.activeElement) || !document.activeElement?.matches(":focus-visible")) hide();
    };
    const focus = (e: FocusEvent) => {
      const c = target(e);
      if (c && (e.target as Element).matches(":focus-visible")) show(c);
    };
    const blur = (e: FocusEvent) => {
      if (!pointer && !g.contains(e.relatedTarget as Node | null)) hide();
    };
    g.addEventListener("pointerover", over);
    g.addEventListener("pointerleave", leave);
    g.addEventListener("focusin", focus);
    g.addEventListener("focusout", blur);
    return () => {
      g.removeEventListener("pointerover", over);
      g.removeEventListener("pointerleave", leave);
      g.removeEventListener("focusin", focus);
      g.removeEventListener("focusout", blur);
    };
  }, [ref]);
}
