"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Porter, type Measured, type Written } from "@/lib/porter";
import type { Anatomy } from "@/lib/byeonhwa/anatomy";
import Specimen from "./Specimen";
import BigCell from "./BigCell";
import { Sheet } from "./field";
import { cast } from "@/lib/cast";
import { openPort } from "@/lib/screen";
import { FADE } from "./Story";

// The converter, under the story and as its own screen at #port: pick a sample or drop a font
// anywhere, and watch Byeonhwa read its letters, take 永 apart and set every glyph of the new
// font in a forme. Each glyph also goes to the case at the top, whose sorts are cast anew as
// their glyphs are drawn. The finished font is handed to the page's ground, which prints
// itself again in it. Everything runs on this device in Web Workers. Nothing is
// uploaded.

export type Sample = { id: string; name: string; file: string; license: string; width: number; top: number; bottom: number; box: string };

type Phase = "idle" | "measuring" | "drawing" | "preview" | "writing" | "done" | "error";

const SHOW = "永";
const MAX_BYTES = 30 * 1024 * 1024;
const ACCEPT = ".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2";

function hasFiles(e: DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

/** The glyphs the converter draws, sent as two strings: every character, and the characters
 * that also have a Japanese form, which the font keys as "ja:" and the character. */
export type GlyphSet = { chars: string; ja: string };

export default function Workbench({ samples, glyphs, preview, texts }: { samples: Sample[]; glyphs: GlyphSet; preview: string[]; texts: { latin: string; zh: string; ja: string; ko: string } }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [source, setSource] = useState<{ id: string; label: string }>({ id: samples[0].id, label: samples[0].name });
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [anatomy, setAnatomy] = useState<Anatomy | null>(null);
  const [play, setPlay] = useState(true);
  const [count, setCount] = useState(0);
  const [font, setFont] = useState<{ url: string; file: string; face: string; latin: string } | null>(null);
  const [dropping, setDropping] = useState(false);

  const porter = useRef<Porter | null>(null);
  const sheet = useRef<Sheet | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const runId = useRef(0);
  const drawn = useRef(0);
  const latinFace = useRef("");
  const total = useRef(0);
  const anatomyKey = useRef(SHOW);
  const whole = useRef(false);
  const root = useRef<HTMLDivElement>(null);

  const order = useMemo(() => {
    const keys = [...glyphs.chars, ...[...glyphs.ja].map((c) => `ja:${c}`)];
    return [...preview, ...keys.filter((k) => !preview.includes(k))];
  }, [glyphs, preview]);

  // the sheet: laid out to its width, repainted on a theme change
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const s = new Sheet(el, order);
    sheet.current = s;
    s.theme();
    const fit = () => s.layout(el.clientWidth, window.innerWidth < 700 ? 15 : 22);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const retheme = () => s.theme();
    mq.addEventListener("change", retheme);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", retheme);
      s.dispose();
    };
  }, [order]);

  useEffect(() => {
    porter.current = new Porter(Porter.size());
    return () => porter.current?.dispose();
  }, []);

  const fail = useCallback((message: string) => {
    setError(message);
    setPhase("error");
  }, []);

  const run = useCallback(
    async (bytes: ArrayBuffer, fileName: string, label: string, id: string, all: boolean) => {
      const p = porter.current;
      if (!p) return;
      const mine = ++runId.current;
      setSource({ id, label });
      setError("");
      setMeasured(null);
      setAnatomy(null);
      setPlay(true);
      setFont(null);
      setCount(0);
      drawn.current = 0;
      anatomyKey.current = SHOW;
      sheet.current?.clear();
      if (bytes.byteLength > MAX_BYTES) {
        return fail(`This file is ${(bytes.byteLength / 1048576).toFixed(0)} MB. Byeonhwa reads Latin fonts up to 30 MB, and a font this large is usually a CJK font already.`);
      }
      setPhase("measuring");
      // the dropped font sets the tester's Latin; the copy keeps the bytes the worker takes
      const latin = `Latin ${mine}`;
      latinFace.current = latin;
      new FontFace(latin, bytes.slice(0)).load().then((f) => document.fonts.add(f), () => undefined);
      whole.current = all;
      const keysNow = all ? order : preview;
      total.current = keysNow.length;
      let raf = 0;
      const flush = () => {
        raf = 0;
        if (mine !== runId.current) return;
        setCount(drawn.current);
      };
      p.start(
        bytes,
        fileName,
        keysNow,
        SHOW,
        all,
        {
          measured(m) {
            setMeasured(m);
            setPhase("drawing");
          },
          anatomy(a) {
            if (a.key === anatomyKey.current) setAnatomy(a);
          },
          glyph(g) {
            sheet.current?.put(g.key, g.contours, g.advance);
            cast(g);
            drawn.current++;
            if (!raf) raf = requestAnimationFrame(flush);
          },
          drawn() {
            flush();
            setPhase(whole.current ? "writing" : "preview");
          },
          written(w: Written) {
            const face = `Port ${mine}`;
            const url = URL.createObjectURL(new Blob([w.bytes as BlobPart], { type: "font/ttf" }));
            new FontFace(face, w.bytes as BufferSource).load().then(
              (f) => {
                document.fonts.add(f);
                setFont({ url, file: w.file, face, latin });
                setPhase("done");
                dispatchEvent(new CustomEvent("byeonhwa:face", { detail: face }));
              },
              () => fail("The browser refused the font Byeonhwa wrote. This is a bug in Byeonhwa, not in your font."),
            );
          },
          failed: fail,
        },
        all ? Porter.size() : 2,
      );
    },
    [fail, order, preview],
  );

  const runSample = useCallback(
    async (s: Sample, all: boolean) => {
      try {
        const r = await fetch(`/samples/${s.file}`);
        if (!r.ok) throw new Error(`${s.file} returned ${r.status}.`);
        await run(await r.arrayBuffer(), s.file, s.name, s.id, all);
      } catch (e) {
        fail((e as Error).message);
      }
    },
    [run, fail],
  );

  const runFile = useCallback(
    async (file: File) => {
      await run(await file.arrayBuffer(), file.name, file.name, "file", true);
    },
    [run],
  );

  // the first sample plays its preview when the converter scrolls into view, so it never
  // draws while the story above runs; /?font=/path runs a font this site serves in full
  useEffect(() => {
    const path = new URLSearchParams(window.location.search).get("font");
    if (path && path.startsWith("/") && !path.startsWith("//")) {
      openPort();
      fetch(path)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${path} returned ${r.status}.`))))
        .then((b) => run(b, path.split("/").pop() || "font", path.split("/").pop() || "font", "file", true))
        .catch((e: Error) => fail(e.message));
      return;
    }
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        if (runId.current === 0) runSample(samples[0], false);
      },
      { rootMargin: "200px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [run, runSample, fail, samples]);

  // a font dropped anywhere on the page runs; without this the browser would open the file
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
      if (!f) return;
      openPort();
      runFile(f);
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

  // a drawn square under the pointer shows large, taken apart in the run's style
  const inspect = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!measured || !sheet.current) return;
    const r = e.currentTarget.getBoundingClientRect();
    const key = sheet.current.at(e.clientX - r.left, e.clientY - r.top);
    if (!key || key === anatomyKey.current) return;
    anatomyKey.current = key;
    setPlay(false);
    porter.current?.inspect(key);
  };

  const more = () => {
    if (phase !== "preview") return;
    setPhase("drawing");
    whole.current = true;
    total.current = order.length;
    porter.current?.more(order, Porter.size());
  };

  const busy = phase === "measuring" || phase === "drawing" || phase === "writing";

  // the dock takes the width of what it holds, so a change of step reshapes it in one motion
  const dock = useRef<HTMLDivElement>(null);
  const dockBody = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const d = dock.current, b = dockBody.current;
    if (!d || !b) return;
    const fit = () => d.style.setProperty("--dock-w", `${Math.ceil(b.scrollWidth)}px`);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(b);
    return () => ro.disconnect();
  }, [phase, font]);

  return (
    <div ref={root} id="port" className={dropping ? "bench dropping" : "bench"} style={{ ["--fade" as string]: FADE }}>
      <section className="intro" aria-label="Port a font">
        <div className="fonts" role="group" aria-label="Fonts to port">
          {samples.map((s) => (
            <button
              key={s.id}
              type="button"
              className="font"
              aria-pressed={source.id === s.id}
              aria-label={s.name}
              onClick={() => runSample(s, true)}
            >
              <svg viewBox={s.box} style={{ width: `${(s.width / (s.bottom - s.top + 60)) * 1.15}em` }} aria-hidden="true" focusable="false">
                <use href={`/samples/names.svg#${s.id}`} x={0} y={s.top - 30} width={s.width} height={s.bottom - s.top + 60} />
              </svg>
            </button>
          ))}
          <label className="font own" data-on={source.id === "file"}>
            <input type="file" accept={ACCEPT} onChange={(e) => e.target.files?.[0] && runFile(e.target.files[0])} />
            <svg className="own-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M8 3v10M3 8h10" />
            </svg>
            <span className="own-name">{source.id === "file" ? source.label : "Your Font"}</span>
          </label>
        </div>
      </section>

      <section className="read" aria-label={measured ? `What Byeonhwa measured: ${measured.numbers}` : "What Byeonhwa measures"}>
        {measured ? <Specimen key={runId.current} data={measured.specimen} /> : <div className="specimen-wait" />}
      </section>

      <figure className="big">
        <BigCell anatomy={anatomy} letters={measured?.specimen.letters ?? []} play={play} />
      </figure>

      <section className="sheet" aria-label="Every glyph of the new font">
        <canvas ref={canvas} onPointerMove={inspect} onPointerDown={inspect} />
      </section>

      {font ? (
        <section className="tester">
          <textarea
            spellCheck={false}
            aria-label="Type to set text in the new font"
            style={{ fontFamily: `"${font.face}", "${font.latin}", var(--sans)` }}
            defaultValue={[texts.latin, texts.zh, texts.ja, texts.ko].join("\n\n")}
          />
        </section>
      ) : null}

      <div className="dock" ref={dock} data-phase={phase} role="status" aria-live="polite">
        <div className="dock-body" ref={dockBody}>
          {phase === "error" ? (
            <p className="dock-line error">{error}</p>
          ) : phase === "done" && font ? (
            <>
              <svg className="dock-check" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
                <path d="M5 10.5l3.2 3.2L15 6.8" pathLength={1} />
              </svg>
              <p className="dock-line file">{font.file}</p>
              <a className="cta" href={font.url} download={font.file}>
                Download
              </a>
            </>
          ) : (
            <>
              {busy ? <span className="spin" aria-hidden="true" /> : null}
              <p className="dock-line" aria-label={`${count} of ${total.current} glyphs`}>
                <span className="dock-count">{count.toLocaleString()}</span>
                <span className="dock-of"> / {total.current.toLocaleString()}</span>
              </p>
              {phase === "preview" ? (
                <button type="button" className="cta" onClick={more}>
                  Draw All
                </button>
              ) : null}
            </>
          )}
        </div>
        <span className="dock-bar" aria-hidden="true" style={{ ["--done" as string]: total.current ? count / total.current : 0 }} />
      </div>

      <div className="drop" data-on={dropping} aria-hidden="true">
        <div className="drop-card">
          <svg viewBox="0 0 100 100" focusable="false">
            <rect x="4" y="4" width="92" height="92" rx="10" />
            <path d="M50 4v92M4 50h92M4 4l92 92M96 4L4 96" />
          </svg>
          <p>Drop to Port</p>
        </div>
      </div>
    </div>
  );
}
