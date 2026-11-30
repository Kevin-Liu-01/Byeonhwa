import seals from "@/data/seals.json";

export type SealId = "a" | "b" | "c" | "d";

// Byeonhwa's seals (port/logo.py): A, 變化之印 carved out of the red, the logo; B, 變 above
// 化 inside two rules; C, 변화 in an oval; D, 永字八法 in quarters, red and white text by
// turns. Each is one red shape with a cut stone's edge, even-odd, in half units. Decorative:
// the text beside each says what it marks.
export function Seal({ id, className }: { id: SealId; className?: string }) {
  const [x, y, w, h] = seals[id].viewBox;
  return (
    <svg
      className={className ? `seal seal-${id} ${className}` : `seal seal-${id}`}
      viewBox={`${x} ${y} ${w} ${h}`}
      style={{ aspectRatio: `${w} / ${h}` }}
      aria-hidden="true"
      focusable="false"
    >
      <path fillRule="evenodd" d={seals[id].d} />
    </svg>
  );
}
