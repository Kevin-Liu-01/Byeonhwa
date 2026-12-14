"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Porter, type Measured, type Written } from "@/lib/porter";
import type { Anatomy } from "@/lib/byeonhwa/anatomy";
import BigCell from "./BigCell";
import { casting, castIn, glyphs, held } from "@/lib/cast";

// The bench under the case: pick a sample or drop a font anywhere, and Byeonhwa casts the case
// again from it. Workers read the font's Latin letters and draw every glyph, and each glyph
// goes to the case the moment it is drawn. When the last is drawn the bench offers the font.
// A sort held up out of the case shows on a proof beside it, taken apart into its strokes once
// a run has measured a font. Everything runs on this device in Web Workers. Nothing is
// uploaded.

export type Sample = { id: string; name: string; file: string; license: string; width: number; top: number; bottom: number; box: string };

type Phase = "idle" | "measuring" | "drawing" | "writing" | "done" | "error";

const SHOW = "永";
const MAX_BYTES = 30 * 1024 * 1024;
const ACCEPT = ".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2";

function hasFiles(e: DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

const code = (key: string) => {
  const ch = key.startsWith("ja:") ? key.slice(3) : key;
  return `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}${key.startsWith("ja:") ? " JP" : ""}`;
};

export default function Workbench({ samples, order }: { samples: Sample[]; order: string[] }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [source, setSource] = useState<{ id: string; label: string }>({ id: samples[0].id, label: samples[0].name });
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [anatomy, setAnatomy] = useState<Anatomy | null>(null);
  const [proof, setProof] = useState<{ key: string; play: boolean } | null>(null);
  const [count, setCount] = useState(0);
  const [font, setFont] = useState<{ url: string; file: string } | null>(null);
  const [dropping, setDropping] = useState(false);

  const porter = useRef<Porter | null>(null);
  const runId = useRef(0);
  const asked = useRef(0); // the last font asked for, so a slow fetch never starts after a newer pick
  const drawn = useRef(0);
  const proofKey = useRef<string | null>(null);

  useEffect(() => {
    porter.current = new Porter(Porter.size());
    // the case opens cast in the first sample, in its own font
    castIn.send({ name: samples[0].name, latin: `/samples/${samples[0].file}`, drawn: null });
    return () => porter.current?.dispose();
  }, [samples]);

  const fail = useCallback((message: string) => {
    setError(message);
    setPhase("error");
    casting.send(false);
  }, []);

  // a glyph held up shows on the proof, taken apart in the run's style once a run has measured
  useEffect(
    () =>
      held.on((key) => {
        proofKey.current = key;
        setProof(key ? { key, play: false } : null);
        if (key) porter.current?.inspect(key);
      }),
    [],
  );

  const run = useCallback(
    async (bytes: ArrayBuffer, fileName: string, label: string, id: string) => {
      const p = porter.current;
      if (!p) return;
      const mine = ++runId.current;
      // the Latin font for the about sheet's specimen, kept before a worker takes the bytes
      const latin = id === "file" ? bytes.slice(0) : `/samples/${fileName}`;
      setSource({ id, label });
      setError("");
      setMeasured(null);
      setAnatomy(null);
      setFont(null);
      setCount(0);
      drawn.current = 0;
      if (bytes.byteLength > MAX_BYTES) {
        return fail(`This file is ${(bytes.byteLength / 1048576).toFixed(0)} MB. Byeonhwa reads Latin fonts up to 30 MB, and a font this large is usually a CJK font already.`);
      }
      setPhase("measuring");
      held.send(null);
      // 永 is taken apart on the proof while the case casts
      proofKey.current = SHOW;
      setProof({ key: SHOW, play: true });
      casting.send(true);
      let raf = 0;
      const flush = () => {
        raf = 0;
        if (mine === runId.current) setCount(drawn.current);
      };
      p.start(
        bytes,
        fileName,
        order,
        SHOW,
        true,
        {
          measured(m) {
            setMeasured(m);
            setPhase("drawing");
          },
          anatomy(a) {
            if (a.key === proofKey.current) setAnatomy(a);
          },
          glyph(g) {
            glyphs.send(g);
            drawn.current++;
            if (!raf) raf = requestAnimationFrame(flush);
          },
          drawn() {
            flush();
            setPhase("writing");
          },
          written(w: Written) {
            const url = URL.createObjectURL(new Blob([w.bytes as BlobPart], { type: "font/ttf" }));
            setFont({ url, file: w.file });
            setPhase("done");
            castIn.send({ name: label, latin, drawn: url });
            // the proof steps aside so the finished case shows whole
            proofKey.current = null;
            setProof(null);
            casting.send(false);
          },
          failed: fail,
        },
        Porter.size(),
      );
    },
    [fail, order],
  );

  const runSample = useCallback(
    async (s: Sample) => {
      const mine = ++asked.current;
      try {
        const r = await fetch(`/samples/${s.file}`);
        if (!r.ok) throw new Error(`${s.file} returned ${r.status}.`);
        const bytes = await r.arrayBuffer();
        if (mine === asked.current) await run(bytes, s.file, s.name, s.id);
      } catch (e) {
        if (mine === asked.current) fail((e as Error).message);
      }
    },
    [run, fail],
  );

  const runFile = useCallback(
    async (file: File) => {
      const mine = ++asked.current;
      const bytes = await file.arrayBuffer();
      if (mine === asked.current) await run(bytes, file.name, file.name, "file");
    },
    [run],
  );

  // /?font=/path casts a font this site serves
  useEffect(() => {
    const path = new URLSearchParams(window.location.search).get("font");
    if (!path || !path.startsWith("/") || path.startsWith("//")) return;
    const name = path.split("/").pop() || "font";
    fetch(path)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${path} returned ${r.status}.`))))
      .then((b) => run(b, name, name, "file"))
      .catch((e: Error) => fail(e.message));
  }, [run, fail]);

  // a font dropped anywhere on the page casts; without this the browser would open the file
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDropping(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (--depth <= 0) {
        depth = 0;
        setDropping(false);
      }
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDropping(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) runFile(f);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [runFile]);

  const busy = phase === "measuring" || phase === "drawing" || phase === "writing";
  const total = order.length;

  // the console takes the width of what it holds, so a change of step reshapes it in one motion
  const tail = useRef<HTMLDivElement>(null);
  const tailBody = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const d = tail.current, b = tailBody.current;
    if (!d || !b) return;
    const fit = () => d.style.setProperty("--tail-w", `${Math.ceil(b.scrollWidth)}px`);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(b);
    return () => ro.disconnect();
  }, [phase, font]);

  // a pick slides under the font the case is cast from, and the row scrolls it into view; it is
  // placed still the first time, and slides after
  const fonts = useRef<HTMLDivElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const row = fonts.current;
    if (!row) return;
    const at = () => row.querySelector<HTMLElement>('.font[aria-pressed="true"]');
    const place = () => {
      const on = at();
      if (on) {
        row.style.setProperty("--pick-x", `${on.offsetLeft}px`);
        row.style.setProperty("--pick-w", `${on.offsetWidth}px`);
      }
      row.dataset.pick = on ? "on" : "off";
    };
    place();
    if (placed.current) at()?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    else requestAnimationFrame(() => (row.dataset.slide = ""));
    placed.current = true;
    const ro = new ResizeObserver(place);
    ro.observe(row);
    return () => ro.disconnect();
  }, [source.id]);

  // the glyph as the case's own font sets it; a Japanese form sits at its private-use point
  const face = (key: string) => (key.startsWith("ja:") ? String.fromCharCode(0xe000 + order.filter((k) => k.startsWith("ja:")).indexOf(key)) : key);
  const shown = proof && (anatomy?.key === proof.key ? anatomy : null);
  const ch = proof ? (proof.key.startsWith("ja:") ? proof.key.slice(3) : proof.key) : "";

  return (
    <div className={dropping ? "bench dropping" : "bench"}>
      <aside className="proof" data-on={proof ? "" : undefined} aria-hidden={!proof} aria-label={proof ? `${ch}, ${code(proof.key)}` : undefined}>
        {proof ? (
          <>
            <figure className="proof-cell">
              <BigCell anatomy={shown} letters={measured?.specimen.letters ?? []} play={proof.play} />
              {shown ? null : (
                <span className="proof-glyph" aria-hidden="true">
                  {face(proof.key)}
                </span>
              )}
            </figure>
            <p className="proof-code">{code(proof.key)}</p>
            <button type="button" className="proof-close" aria-label="Put the sort back" onClick={() => held.send(null)}>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </>
        ) : null}
      </aside>

      <div className="console" data-phase={phase}>
        <div className="fonts" ref={fonts} role="group" aria-label="Fonts to cast from">
          <span className="pick" aria-hidden="true" />
          {samples.map((s) => (
            <button key={s.id} type="button" className="font" aria-pressed={source.id === s.id} aria-label={s.name} onClick={() => (busy && source.id === s.id) || runSample(s)}>
              <svg viewBox={s.box} style={{ width: `${(s.width / (60 - s.top)) * 1.15}em` }} aria-hidden="true" focusable="false">
                <use href={`/samples/names.svg#${s.id}`} x={0} y={s.top - 30} width={s.width} height={s.bottom - s.top + 60} />
              </svg>
            </button>
          ))}
        </div>
        <label className="font own" data-on={source.id === "file"}>
          <input type="file" accept={ACCEPT} onChange={(e) => e.target.files?.[0] && runFile(e.target.files[0])} />
          <svg className="own-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M8 3v10M3 8h10" />
          </svg>
          <span className="own-name">{source.id === "file" ? source.label : "Your Font"}</span>
        </label>
        <div className="tail" ref={tail} role="status" aria-live="polite">
          <div className="tail-body" ref={tailBody}>
            {phase === "error" ? (
              <p className="tail-line error">{error}</p>
            ) : phase === "done" && font ? (
              <a className="cta" href={font.url} download={font.file}>
                Download
              </a>
            ) : busy ? (
              <>
                <span className="spin" aria-hidden="true" />
                <p className="tail-line" aria-label={`${count} of ${total} glyphs`}>
                  <span className="tail-count">{count.toLocaleString("en")}</span>
                  <span className="tail-of"> / {total.toLocaleString("en")}</span>
                </p>
              </>
            ) : null}
          </div>
        </div>
        <span className="bar" aria-hidden="true" style={{ ["--done" as string]: count / total }} />
      </div>

      <div className="drop" data-on={dropping} aria-hidden="true">
        <p>Drop to Cast</p>
      </div>
    </div>
  );
}
