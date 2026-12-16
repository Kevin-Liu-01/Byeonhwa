// The bench and the case speak through here. The bench sends each glyph a run draws and
// whether a run is casting; the case casts the glyph's sort anew and follows the casting.
// Either side may hold a glyph up, or put it back, and both follow. The views ask the case for
// a view, and the case says which view it shows. The slip says whether the faces read mirrored
// and whether the case sounds.
// The bench says which font the case is cast in, and the about sheet says when it lies on the
// case.

export type Cast = { key: string; contours: number[][][]; advance: number };
/** The views of the case a person may choose. */
export type View = "along" | "top" | "low" | "whole";

/** A channel; one that `keeps` also calls a new listener with the last value sent. */
function channel<T>(keeps = false) {
  const fns = new Set<(v: T) => void>();
  let last: { v: T } | null = null;
  return {
    /** Calls `fn` with everything sent from now on. Returns the unsubscribe. */
    on(fn: (v: T) => void) {
      fns.add(fn);
      if (last) fn(last.v);
      return () => void fns.delete(fn);
    },
    send(v: T) {
      if (keeps) last = { v };
      for (const fn of fns) fn(v);
    },
  };
}

/** A glyph a run has just drawn. */
export const glyphs = channel<Cast>();
/** Whether a run is casting. */
export const casting = channel<boolean>();
/** The glyph held up out of the case, or null when it is put back. */
export const held = channel<string | null>(true);
/** A view a person asks for. */
export const view = channel<View>();
/** The view the case shows, or null while a person has turned it or holds a sort. */
export const viewing = channel<View | null>(true);
/** Whether the faces read mirrored, as type is cast, or the right way round, as it prints. */
export const mirrored = channel<boolean>(true);
/** Whether the case plays its music and sounds. */
export const sounding = channel<boolean>(true);

/** The font the case is cast in: its name, the Latin font it was drawn from as a URL or the
 * file's bytes, and the font a run wrote, or null for the case's own font. */
export type Face = { name: string; latin: string | ArrayBuffer; drawn: string | null };
export const castIn = channel<Face>(true);
/** Whether the about sheet lies on the case. */
export const pressed = channel<boolean>(true);
