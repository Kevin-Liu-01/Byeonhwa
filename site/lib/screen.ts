// The page holds two screens in one document: the story, and the converter at #port. The
// header's top right and a dropped font switch between them. The address carries #port, so a
// link opens on the converter, and Back returns to the story at the place it was left. The
// layout's first script sets data-screen from the address before the first paint.

const PORT = "port";
let storyY = 0;
let entered = false; // this visit reached the converter from the story

const root = () => document.documentElement;
const onPort = () => root().dataset.screen === PORT;

function show(port: boolean) {
  if (port) root().dataset.screen = PORT;
  else delete root().dataset.screen;
  dispatchEvent(new Event(SCREEN));
}

/** Fired on window after the screen changes. */
export const SCREEN = "byeonhwa:screen";

/** Whether the converter's screen shows. */
export const portShown = () => typeof document !== "undefined" && onPort();

type Transitioning = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

let going: boolean | null = null; // the screen a transition is on its way to, until it shows

/** Switches the screen and scrolls to `y`. Where the browser can, the switch is a view
 * transition: the converter rises over the story as a sheet, and sinks back the way it came.
 * data-turn names the direction for the stylesheet while it plays. */
function turn(port: boolean, y: number) {
  const doc = document as Transitioning;
  const update = () => {
    going = null;
    show(port);
    scrollTo(0, y);
  };
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return update();
  going = port;
  root().dataset.turn = port ? "up" : "down";
  const vt = doc.startViewTransition(update);
  // a transition skipped for a newer one rejects ready; the newer one shows the screen
  vt.ready.catch(() => {});
  vt.finished.finally(() => delete root().dataset.turn);
}

/** The converter as its own screen, remembering where the story was left. */
export function openPort() {
  if (going ?? onPort()) return;
  storyY = scrollY;
  entered = true;
  // the entry keeps the router's own state, so Next passes it through as it is and does not
  // treat the screen as a navigation of its own, which would scroll to the top on the way back
  history.pushState({ ...history.state, screen: PORT }, "", `#${PORT}`);
  turn(true, 0);
}

/** Back to the story: through history when the converter was opened from it, so Back and
 * this link agree, and from its start otherwise. */
export function openStory() {
  if (!(going ?? onPort())) return;
  if (entered && history.state?.screen === PORT) return history.back();
  history.pushState(null, "", location.pathname + location.search);
  turn(false, 0);
}

/** Follows Back, Forward and an edited address. Returns the cleanup. */
export function watchScreens() {
  const follow = () => {
    const port = location.hash === `#${PORT}`;
    if (port === (going ?? onPort())) return;
    const y = port ? 0 : storyY;
    turn(port, y);
    // the browser may restore its own scroll after this event; the story's place wins
    requestAnimationFrame(() => scrollTo(0, y));
  };
  addEventListener("popstate", follow);
  addEventListener("hashchange", follow);
  return () => {
    removeEventListener("popstate", follow);
    removeEventListener("hashchange", follow);
  };
}
