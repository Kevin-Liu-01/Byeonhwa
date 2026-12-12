// The glyphs a converter run draws, passed to anything on the page that casts them as they
// come: the case at the top casts each of its sorts anew from its glyph's outline.

export type Cast = { key: string; contours: number[][][]; advance: number };
type Listener = (c: Cast) => void;

const listeners = new Set<Listener>();

/** Calls `fn` with every glyph a run draws from now on. Returns the unsubscribe. */
export function onCast(fn: Listener) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function cast(c: Cast) {
  for (const fn of listeners) fn(c);
}
