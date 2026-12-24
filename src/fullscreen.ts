import { hudIcon } from "./hudIcons";

/** What the browsers offer for Escape in full screen, which TypeScript does not know yet. */
interface KeyboardLockOptions extends FullscreenOptions {
  keyboardLock: "browser" | "none";
}
interface LockableNavigator extends Navigator {
  keyboard?: { lock?(codes: string[]): Promise<void> };
}

/**
 * Escape cancels orders, so where the browser allows it a press reaches the game and only holding it
 * leaves full screen. Safari 26.4 and Firefox 151 take that wish with the request, and Chrome and Edge
 * through the Keyboard Lock API. Anywhere else a press still leaves full screen.
 */
const enter = async () => {
  const root = document.documentElement;
  const options: KeyboardLockOptions = { navigationUI: "hide", keyboardLock: "browser" };
  // A browser that knows the wish and cannot grant it refuses the whole request.
  await root.requestFullscreen(options).catch(() => root.requestFullscreen());
  await (navigator as LockableNavigator).keyboard?.lock?.(["Escape"]);
};

/** Shows every full-screen button where the browser can do it, which an iPhone cannot. Returns the toggle. */
export const bindFullscreen = () => {
  if (!document.fullscreenEnabled) return () => {};
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-fullscreen]")];
  const toggle = () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : enter();
    // The browser may still refuse. The buttons follow what happened, not what was asked for.
    change.catch((error: unknown) => console.warn("Full screen:", error));
  };
  const show = () => {
    const active = Boolean(document.fullscreenElement);
    const label = active ? "Leave full screen" : "Full screen";
    for (const button of buttons) {
      button.replaceChildren(hudIcon(active ? "fullscreen-exit" : "fullscreen"), ...button.querySelectorAll("span, kbd"));
      button.setAttribute("aria-label", label);
      button.title = label;
      const text = button.querySelector("span");
      if (text) text.textContent = label;
    }
  };
  for (const button of buttons) {
    button.hidden = false;
    button.addEventListener("click", toggle);
  }
  document.addEventListener("fullscreenchange", show);
  show();
  return toggle;
};
