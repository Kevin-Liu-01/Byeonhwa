// The porter's workers load CanvasKit's WebAssembly from /canvaskit/. It is copied from the
// installed package at build time rather than committed.
import { copyFileSync, mkdirSync } from "fs";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
mkdirSync("public/canvaskit", { recursive: true });
copyFileSync(require.resolve("canvaskit-wasm/bin/canvaskit.wasm"), "public/canvaskit/canvaskit.wasm");
