"use client";

import { useEffect, useRef, useState } from "react";
import data from "@/data/port.json";

// The controls of the case on a sheet beside the views: what a drag, a press and each key does,
// with a phone's gestures in place of the mouse's on a touch screen. The button under the views
// opens it, as do ⌘K (Ctrl K elsewhere) and ?. Escape or a press outside closes it, and a press
// on the case then does nothing else. Its foot carries the test fonts' licence.

// how each is done, with the keys in brackets: "Click or [Esc]"
const MOUSE: [string, string][][] = [
  [
    ["Slide the case", "Drag"],
    ["Turn and tilt it", "Right drag or [⇧] drag"],
    ["Look around", "Two-finger swipe"],
    ["Come nearer", "Pinch or scroll"],
  ],
  [
    ["Hold a sort up", "Click"],
    ["Put it back", "Click or [Esc]"],
    ["Cast your own font", "Drop the file"],
  ],
  [
    ["Choose a view", "[1] [2] [3] [4]"],
    ["Move", "[←] [↑] [↓] [→]"],
    ["Turn and tilt", "[⇧] and arrows"],
    ["Nearer or farther", "[+] [−]"],
  ],
];
const TOUCH: [string, string][][] = [
  [
    ["Slide the case", "One finger"],
    ["Come nearer", "Pinch"],
    ["Turn it", "Twist two fingers"],
    ["Tilt it", "Two fingers up or down"],
  ],
  [
    ["Hold a sort up", "Tap"],
    ["Put it back", "Tap it again"],
  ],
];

// the licence: the credit without its first sentence, which names the author at the top
const LICENCE = data.footer.slice(data.footer.indexOf(". ") + 2);

// the keys whose signs most fonts set too small to read on a key, drawn instead
const SIGNS: Record<string, string> = {
  "←": "M9.5 6h-7M5.5 3 2.5 6l3 3",
  "→": "M2.5 6h7M6.5 3l3 3-3 3",
  "↑": "M6 9.5v-7M3 5.5l3-3 3 3",
  "↓": "M6 2.5v7M3 6.5l3 3 3-3",
  "⇧": "M6 2 2 6.5h2.2V10h3.6V6.5H10z",
};
const NAMES: Record<string, string> = { "←": "Left", "→": "Right", "↑": "Up", "↓": "Down", "⇧": "Shift" };

function How({ how }: { how: string }) {
  return (
    <>
      {how.split(/(\[[^\]]+\])/).map((part, i) => {
        if (!part.startsWith("[")) return part ? <span key={i}>{part}</span> : null;
        const k = part.slice(1, -1);
        return (
          <kbd key={i}>
            {SIGNS[k] ? (
              <svg viewBox="0 0 12 12" role="img" aria-label={NAMES[k]} focusable="false">
                <path d={SIGNS[k]} />
              </svg>
            ) : (
              k
            )}
          </kbd>
        );
      })}
    </>
  );
}

function Rows({ groups, className }: { groups: [string, string][][]; className: string }) {
  return (
    <div className={className}>
      {groups.map((g, i) => (
        <dl key={i} className="help-rows">
          {g.map(([what, how]) => (
            <div key={what}>
              <dt>{what}</dt>
              <dd>
                <How how={how} />
              </dd>
            </div>
          ))}
        </dl>
      ))}
    </div>
  );
}

export default function Help() {
  const sheet = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [mod, setMod] = useState("⌘");

  useEffect(() => {
    if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) setMod("Ctrl ");
    const s = sheet.current;
    if (!s) return;
    const toggle = (e: Event) => setOpen((e as ToggleEvent).newState === "open");
    // on the window's way in, so Escape closes the sheet before it moves the view
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = t && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        s.togglePopover();
      } else if (e.key === "Escape" && s.matches(":popover-open")) {
        e.preventDefault();
        e.stopPropagation();
        s.hidePopover();
      } else if (e.key === "?" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        s.togglePopover();
      }
    };
    // a press on the case while the sheet is open only closes the sheet
    const press = (e: PointerEvent) => {
      if (!s.matches(":popover-open") || s.contains(e.target as Node)) return;
      if ((e.target as Element).closest?.('[popovertarget="help"]')) return;
      if (e.target instanceof HTMLCanvasElement) e.stopPropagation();
      s.hidePopover();
    };
    s.addEventListener("toggle", toggle);
    addEventListener("keydown", key, true);
    addEventListener("pointerdown", press, true);
    return () => {
      s.removeEventListener("toggle", toggle);
      removeEventListener("keydown", key, true);
      removeEventListener("pointerdown", press, true);
    };
  }, []);

  return (
    <>
      <div className="slip">
        <button type="button" className="view" popoverTarget="help" aria-expanded={open} aria-keyshortcuts="Meta+K Control+K ?" aria-label="Controls">
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <circle cx="8" cy="8" r="6" />
            <path d="M8 7.4v3.8M8 5v.05" />
          </svg>
          <span className="view-name" aria-hidden="true">
            Controls
            <kbd>{mod}K</kbd>
          </span>
        </button>
      </div>
      <div id="help" className="help" popover="auto" ref={sheet} aria-label="Controls">
        <Rows groups={MOUSE} className="for-mouse" />
        <Rows groups={TOUCH} className="for-touch" />
        <p className="help-foot">{LICENCE}</p>
      </div>
    </>
  );
}
