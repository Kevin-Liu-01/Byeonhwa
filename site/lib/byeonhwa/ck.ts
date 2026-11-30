import type { CanvasKit } from "canvaskit-wasm";

// The CanvasKit instance every module draws with: the page or worker loads it once and sets it.
let instance: CanvasKit | null = null;

export function setCK(ck: CanvasKit) {
  instance = ck;
}

export function CK(): CanvasKit {
  if (!instance) throw new Error("CanvasKit is not loaded");
  return instance;
}
