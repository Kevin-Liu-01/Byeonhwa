// The bench and the case speak through here. The bench sends each glyph a run draws and
// whether a run is casting; the case casts the glyph's sort anew and follows the casting.
// Either side may hold a glyph up, or put it back, and both follow.

export type Cast = { key: string; contours: number[][][]; advance: number };

function channel<T>() {
  const fns = new Set<(v: T) => void>();
  return {
    /** Calls `fn` with everything sent from now on. Returns the unsubscribe. */
    on(fn: (v: T) => void) {
      fns.add(fn);
      return () => void fns.delete(fn);
    },
    send(v: T) {
      for (const fn of fns) fn(v);
    },
  };
}

/** A glyph a run has just drawn. */
export const glyphs = channel<Cast>();
/** Whether a run is casting. */
export const casting = channel<boolean>();
/** The glyph held up out of the case, or null when it is put back. */
export const held = channel<string | null>();
