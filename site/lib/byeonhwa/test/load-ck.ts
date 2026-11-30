// Load CanvasKit in Node for the parity harnesses.
import { createRequire } from "module";
import { setCK } from "../ck";
import type { CanvasKit } from "canvaskit-wasm";

const require = createRequire(import.meta.url);

export async function loadCK(): Promise<CanvasKit> {
  const init = require("canvaskit-wasm/bin/canvaskit.js");
  const ck: CanvasKit = await init({ locateFile: (f: string) => require.resolve("canvaskit-wasm/bin/" + f) });
  setCK(ck);
  return ck;
}
