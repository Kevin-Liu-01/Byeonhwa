"use client";

import { useEffect, useRef, useSyncExternalStore, type MouseEvent } from "react";
import { openPort, openStory, portShown, SCREEN, watchScreens } from "@/lib/screen";
import { useGlide } from "@/lib/glide";
import { useThumb } from "@/lib/thumb";

// The header's top right: a switch between the story and the converter's screen, and the
// source. The thumb sits under the screen that shows and slides when it changes. Both links
// are in the HTML, so the switch works as two plain links before any script, and the
// stylesheet marks the screen that shows from data-screen, which is set before the first paint.

const subscribe = (on: () => void) => {
  addEventListener(SCREEN, on);
  return () => removeEventListener(SCREEN, on);
};

const plain = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

export default function Screens({ repo, name }: { repo: string; name: string }) {
  // the server renders the story's switch; the first script may already have opened #port
  const port = useSyncExternalStore(subscribe, portShown, () => false);
  // the thumb reads the screen from the page, which is right before hydration catches up
  const thumb = useThumb<HTMLDivElement>(port ? "port" : "story", (g) => g.querySelector(portShown() ? ".to-port" : ".to-story"));
  const links = useRef<HTMLElement>(null);
  useGlide(links);
  useEffect(() => watchScreens(), []);
  return (
    <nav className="links glide" aria-label="Screens" ref={links}>
      <div className="switch" ref={thumb}>
        <a
          className="go to-story"
          href="/"
          aria-current={port ? undefined : "page"}
          onClick={(e) => {
            if (!plain(e)) return;
            e.preventDefault();
            openStory();
          }}
        >
          Story
        </a>
        <a
          className="go to-port"
          href="#port"
          aria-current={port ? "page" : undefined}
          onClick={(e) => {
            if (!plain(e)) return;
            e.preventDefault();
            openPort();
          }}
        >
          Convert
        </a>
      </div>
      <a className="repo" href={repo} target="_blank" rel="noopener noreferrer" aria-label={`${name} on GitHub`} title={`${name} on GitHub`}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
        </svg>
      </a>
    </nav>
  );
}
