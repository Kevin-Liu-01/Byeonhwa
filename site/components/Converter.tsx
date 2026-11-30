"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Seal } from "./Seal";

// Drop a Latin font, see what Byeonhwa measures, watch the CJK redraw, download a TTF.
// Everything runs on this device: a measuring worker reads the font, drawing workers
// redraw the strokes, and the page writes the font file. Nothing is uploaded.

const PREVIEW = "永一人大天中国日月山水火木心文字学书道我和あいのするかアカナン한글가나다랑서울의를";
const MAX_BYTES = 30 * 1024 * 1024;

type Phase = "idle" | "measuring" | "drawing" | "writing" | "done" | "error";
type Measured = { type: "measured"; family: string; numbers: string; notes: string[]; style: unknown; name: string; psName: string };
type Failed = { type: "error"; error: string };
type GlyphOut = { key: string; contours: number[][][]; advance: number };

function svgD(contours: number[][][]) {
  // y up in the font, y down in SVG
  return contours.map((c) => "M" + c.map(([x, y]) => `${x} ${-y}`).join("L") + "Z").join("");
}

export default function Converter({ samples }: { samples: { zh: string; ja: string; ko: string } }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [count, setCount] = useState({ done: 0, total: 0 });
  const [times, setTimes] = useState({ measure: 0, draw: 0 });
  const [download, setDownload] = useState<{ url: string; file: string; face: string } | null>(null);
  const [over, setOver] = useState(false);
  const workers = useRef<Worker[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const stop = () => {
    workers.current.forEach((w) => w.terminate());
    workers.current = [];
  };
  useEffect(() => stop, []);

  const fail = (message: string) => {
    stop();
    setError(message);
    setPhase("error");
  };

  const run = useCallback(async (file: File) => {
    stop();
    setError("");
    setMeasured(null);
    setPreview({});
    setDownload(null);
    setCount({ done: 0, total: 0 });
    if (file.size > MAX_BYTES) {
      return fail(`This file is ${(file.size / 1048576).toFixed(0)} MB. Byeonhwa reads Latin fonts up to 30 MB, and a font this large is usually a CJK font already.`);
    }
    setPhase("measuring");
    const bytes = await file.arrayBuffer();
    const t0 = performance.now();
    const spawn = () => new Worker(new URL("../lib/byeonhwa/worker.ts", import.meta.url), { type: "module" });
    const head = spawn();
    workers.current = [head];
    const m = await new Promise<Measured | Failed>((resolve) => {
      head.onmessage = (e) => resolve(e.data);
      head.onerror = () => resolve({ type: "error", error: "The measuring worker stopped. Reload the page and try again." });
      head.postMessage({ type: "measure", bytes, fileName: file.name }, [bytes]);
    });
    if (m.type === "error") return fail(m.error);
    setMeasured(m);
    const t1 = performance.now();
    setTimes({ measure: (t1 - t0) / 1000, draw: 0 });

    // drawing: every worker takes every nth key, so 永 and the preview come first
    setPhase("drawing");
    const keys: string[] = await (await fetch("/port/medians.json")).json().then((j) => j.keys as string[]);
    const order = [...PREVIEW, ...keys.filter((k) => !PREVIEW.includes(k))].filter((k) => keys.includes(k));
    const n = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    const pool = [head, ...Array.from({ length: n - 1 }, spawn)];
    workers.current = pool;
    setCount({ done: 0, total: order.length });
    const glyphs = new Map<string, GlyphOut>();
    let pending: Record<string, string> = {};
    let raf = 0;
    const flush = () => {
      raf = 0;
      const add = pending;
      pending = {};
      setPreview((p) => ({ ...p, ...add }));
      setCount({ done: glyphs.size, total: order.length });
    };
    await new Promise<void>((resolve, reject) => {
      let finished = 0;
      pool.forEach((w, i) => {
        w.onmessage = (e) => {
          const msg = e.data;
          if (msg.type === "glyph") {
            glyphs.set(msg.key, msg);
            if (PREVIEW.includes(msg.key)) pending[msg.key] = svgD(msg.contours);
            if (!raf) raf = requestAnimationFrame(flush);
          } else if (msg.type === "done") {
            if (++finished === pool.length) resolve();
          } else if (msg.type === "error") reject(new Error(msg.error));
        };
        w.onerror = () => reject(new Error("A drawing worker stopped."));
        w.postMessage({ type: "draw", style: m.style, keys: order.filter((_, j) => j % pool.length === i) });
      });
    }).catch((e: Error) => fail(e.message));
    if (glyphs.size === 0) return;
    flush();
    const t2 = performance.now();
    setTimes({ measure: (t1 - t0) / 1000, draw: (t2 - t1) / 1000 });

    // the font file, written here from every worker's glyphs
    setPhase("writing");
    head.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === "error") return fail(msg.error);
      const blob = new Blob([msg.bytes], { type: "font/ttf" });
      const url = URL.createObjectURL(blob);
      const face = `Port ${msg.psName}`;
      new FontFace(face, msg.bytes).load().then((f) => {
        document.fonts.add(f);
        setDownload({ url, file: msg.file, face });
        setPhase("done");
        pool.slice(1).forEach((w) => w.terminate());
      }, () => fail("The browser refused the font Byeonhwa wrote. This is a bug in Byeonhwa, not in your font."));
    };
    head.postMessage({ type: "write", glyphs: [...glyphs.values()], measured: m });
  }, []);

  // /convert?font=/path/to/font.ttf runs a font this site serves, the same way a dropped
  // file runs: the timings on a phone are taken this way, where a file picker cannot be driven
  useEffect(() => {
    const path = new URLSearchParams(window.location.search).get("font");
    if (!path || !path.startsWith("/") || path.startsWith("//")) return;
    fetch(path)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${path} returned ${r.status}.`))))
      .then((b) => run(new File([b], path.split("/").pop() || "font")))
      .catch((e: Error) => fail(e.message));
  }, [run]);

  const pick = (files: FileList | null) => {
    const f = files?.[0];
    if (f) run(f);
  };

  const busy = phase === "measuring" || phase === "drawing" || phase === "writing";
  const pct = count.total ? count.done / count.total : 0;
  return (
    <section className="convert">
      <h1>Port a font</h1>
      <p className="rights">
        The Chinese, Japanese and Korean that Byeonhwa draws are licensed under the SIL Open Font License because they are built
        from Noto Sans CJK, and you need the right to make fonts from the font you drop, which many commercial licenses forbid.
      </p>
      <p className="local">Your font never leaves this device.</p>
      <label
        className={over ? "drop over" : "drop"}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          pick(e.dataTransfer.files);
        }}
      >
        <input ref={input} type="file" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" onChange={(e) => pick(e.target.files)} disabled={busy} />
        <span className="drop-main">Drop a .ttf, .otf, .woff or .woff2 file</span>
        <span className="drop-button">Choose a Font</span>
      </label>

      <div className="status" role="status" aria-live="polite">
        <div className="bar-track" aria-hidden="true">
          <div className="bar-fill" style={{ transform: `scaleX(${pct})` }} />
        </div>
        <p className="count mono">
          {count.total ? `${count.done.toLocaleString()} of ${count.total.toLocaleString()} glyphs` : " "}
          {times.draw ? ` · measured in ${times.measure.toFixed(1)} s, drawn in ${times.draw.toFixed(0)} s` : ""}
        </p>
        <div className="measured">
          {phase === "error" ? <p className="error" role="alert">{error}</p> : null}
          {measured ? (
            <>
              <p className="family">{measured.family}</p>
              <p className="numbers mono">{measured.numbers}</p>
              {measured.notes.map((n) => (
                <p key={n} className="note">{n}</p>
              ))}
            </>
          ) : null}
        </div>
      </div>

      <div className="preview">
        <svg className="big" viewBox="0 -880 1000 1000" role="img" aria-label="永 in the ported style">
          {preview["永"] ? <path d={preview["永"]} /> : null}
        </svg>
        <div className="grid">
          {[...PREVIEW].slice(1).map((ch) => (
            <svg key={ch} viewBox="0 -880 1000 1000" role="img" aria-label={ch}>
              {preview[ch] ? <path d={preview[ch]} /> : null}
            </svg>
          ))}
        </div>
      </div>

      <div className="result">
        {download ? (
          <>
            <a className="download" href={download.url} download={download.file}>
              Download the TTF
            </a>
            <div className="samples" style={{ fontFamily: `"${download.face}"` }}>
              <p lang="zh-Hans">{samples.zh}</p>
              <p lang="ja">{samples.ja}</p>
              <p lang="ko">{samples.ko}</p>
              <Seal id="b" className="signed" />
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
