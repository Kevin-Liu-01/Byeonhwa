// The page's side of the in-browser porter: a pool of workers kept across runs, a queue of
// tasks they pull from, and a run number on every task, so starting a new font drops what is
// left of the last one. Workers stay booted between runs, so a second font starts at once.

import type { Specimen } from "./byeonhwa/probes";
import type { Anatomy } from "./byeonhwa/anatomy";
import type { Style } from "./byeonhwa/render";

export type Measured = {
  family: string;
  numbers: string;
  notes: string[];
  style: Style;
  specimen: Specimen;
  name: string;
  psName: string;
};

export type Glyph = { key: string; contours: number[][][]; advance: number };

export type Written = { bytes: Uint8Array; file: string; psName: string };

export type RunEvents = {
  measured(m: Measured): void;
  anatomy(a: Anatomy): void;
  glyph(g: Glyph): void;
  /** Every queued glyph is drawn. */
  drawn(): void;
  written(w: Written): void;
  failed(message: string): void;
};

type Task = { msg: Record<string, unknown>; transfer?: Transferable[] };
type Slot = { w: Worker; busy: boolean };

const BATCH = 12;

export class Porter {
  private slots: Slot[] = [];
  private queue: Task[] = [];
  private run = 0;
  private events: RunEvents | null = null;
  private measured: Measured | null = null;
  private pending = 0;
  private glyphs = new Map<string, Glyph>();
  private writeWhenDrawn = false;

  constructor(private readonly max: number) {}

  /** How many workers a full run uses: one less than the cores, at most `max`. */
  static size(): number {
    if (typeof navigator === "undefined") return 1;
    const cores = navigator.hardwareConcurrency || 4;
    const small = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const cap = small !== undefined && small <= 4 ? 4 : 8;
    return Math.max(1, Math.min(cap, cores - 1));
  }

  private spawn(): Slot {
    const w = new Worker(new URL("./byeonhwa/worker.ts", import.meta.url), { type: "module" });
    const slot: Slot = { w, busy: false };
    w.onmessage = (e) => this.reply(slot, e.data);
    w.onerror = () => {
      slot.busy = false;
      this.fail(this.run, "A drawing worker stopped. Reload the page and try again.");
    };
    this.slots.push(slot);
    return slot;
  }

  /** Grows the pool to n workers, so a preview runs on few and a full run on all. */
  private grow(n: number) {
    while (this.slots.length < Math.min(n, this.max)) this.spawn();
  }

  private pump() {
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const task = this.queue.shift();
      if (!task) return;
      slot.busy = true;
      slot.w.postMessage(task.msg, task.transfer ?? []);
    }
  }

  private push(task: Task, first = false) {
    if (first) this.queue.unshift(task);
    else this.queue.push(task);
    this.pump();
  }

  private fail(run: number, message: string) {
    if (run !== this.run || !this.events) return;
    const events = this.events;
    this.cancel();
    events.failed(message);
  }

  private reply(slot: Slot, msg: { type: string; run?: number } & Record<string, unknown>) {
    if (msg.type !== "glyph") slot.busy = false;
    const live = msg.run === this.run && this.events !== null;
    if (live && this.events) {
      const ev = this.events;
      if (msg.type === "error") return this.fail(this.run, String(msg.error));
      if (msg.type === "measured") {
        this.measured = msg as unknown as Measured;
        ev.measured(this.measured);
      } else if (msg.type === "anatomy") ev.anatomy(msg as unknown as Anatomy);
      else if (msg.type === "glyph") {
        const g = msg as unknown as Glyph;
        this.glyphs.set(g.key, { key: g.key, contours: g.contours, advance: g.advance });
        ev.glyph(g);
      } else if (msg.type === "batch") {
        if (--this.pending === 0) {
          ev.drawn();
          if (this.writeWhenDrawn) this.write();
        }
      } else if (msg.type === "font") {
        const bytes = msg.bytes as ArrayBuffer;
        ev.written({ bytes: new Uint8Array(bytes), file: String(msg.file), psName: String(msg.psName) });
      }
    }
    this.pump();
  }

  /** Starts a run: measure the font, then take `show` apart and draw `keys`. A run with
   * `write` writes the font once every key is drawn. */
  start(bytes: ArrayBuffer, fileName: string, keys: string[], show: string, write: boolean, events: RunEvents, workers: number) {
    this.cancel();
    const run = ++this.run;
    this.events = {
      ...events,
      measured: (m) => {
        events.measured(m);
        this.push({ msg: { type: "anatomy", run, style: m.style, key: show } }, true);
        this.draw(keys);
      },
    };
    this.writeWhenDrawn = write;
    this.grow(workers);
    this.push({ msg: { type: "measure", run, bytes, fileName }, transfer: [bytes] }, true);
  }

  /** Draws more keys in the current run, as when a preview goes on to the whole font. */
  more(keys: string[], workers: number) {
    if (!this.events || !this.measured) return;
    this.writeWhenDrawn = true;
    this.grow(workers);
    this.draw(keys);
  }

  private draw(keys: string[]) {
    if (!this.measured) return;
    const todo = keys.filter((k) => !this.glyphs.has(k));
    if (!todo.length) {
      this.events?.drawn();
      if (this.writeWhenDrawn) this.write();
      return;
    }
    for (let i = 0; i < todo.length; i += BATCH) {
      this.pending++;
      this.push({ msg: { type: "draw", run: this.run, style: this.measured.style, keys: todo.slice(i, i + BATCH) } });
    }
  }

  /** Takes one glyph apart in the current run's style, for the large cell. */
  inspect(key: string) {
    if (!this.measured) return;
    this.push({ msg: { type: "anatomy", run: this.run, style: this.measured.style, key } }, true);
  }

  private write() {
    if (!this.measured) return;
    this.writeWhenDrawn = false;
    const { family, name, psName } = this.measured;
    this.push({ msg: { type: "write", run: this.run, glyphs: [...this.glyphs.values()], measured: { family, name, psName } } }, true);
  }

  cancel() {
    this.run++;
    this.queue = [];
    this.events = null;
    this.measured = null;
    this.pending = 0;
    this.glyphs = new Map();
    this.writeWhenDrawn = false;
  }

  dispose() {
    this.cancel();
    for (const s of this.slots) s.w.terminate();
    this.slots = [];
  }
}
