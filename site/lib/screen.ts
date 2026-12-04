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
}

/** The converter as its own screen, remembering where the story was left. */
export function openPort() {
  if (onPort()) return;
  storyY = scrollY;
  entered = true;
  // the entry keeps the router's own state, so Next passes it through as it is and does not
  // treat the screen as a navigation of its own, which would scroll to the top on the way back
  history.pushState({ ...history.state, screen: PORT }, "", `#${PORT}`);
  show(true);
  scrollTo(0, 0);
}

/** Back to the story: through history when the converter was opened from it, so Back and
 * this link agree, and from its start otherwise. */
export function openStory() {
  if (!onPort()) return;
  if (entered && history.state?.screen === PORT) return history.back();
  history.pushState(null, "", location.pathname + location.search);
  show(false);
  scrollTo(0, 0);
}

/** Follows Back, Forward and an edited address. Returns the cleanup. */
export function watchScreens() {
  const follow = () => {
    const port = location.hash === `#${PORT}`;
    if (port === onPort()) return;
    show(port);
    const y = port ? 0 : storyY;
    scrollTo(0, y);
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
