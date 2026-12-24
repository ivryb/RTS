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

/**
 * The browser paints what entered last on top, so a page going full screen hides a dialog that was
 * already open, which still takes every click. Opened again it is back in front. Nobody closed it,
 * so the page must not hear that it did: it would resume the match or leave the room.
 */
const raiseDialog = () => {
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (!dialog) return;
  const focused = document.activeElement;
  dialog.addEventListener("close", (event) => event.stopImmediatePropagation(), { once: true, capture: true });
  dialog.close();
  dialog.showModal();
  if (focused instanceof HTMLElement) focused.focus();
};

/** Shows the full-screen buttons and the key where the browser can do it, which an iPhone cannot. Returns the toggle. */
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
  for (const button of buttons) button.addEventListener("click", toggle);
  for (const element of document.querySelectorAll<HTMLElement>("[data-fullscreen], [data-fullscreen-hint]")) element.hidden = false;
  document.addEventListener("fullscreenchange", () => {
    show();
    if (document.fullscreenElement) raiseDialog();
  });
  // Safari grants the wish only for a press whose default is prevented, and that default is what closes a dialog.
  window.addEventListener("keydown", (event) => {
    if (event.code !== "Escape" || !document.fullscreenElement) return;
    event.preventDefault();
    const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
    if (!dialog) return;
    // Otherwise the page, finding no dialog open any more, would take the same press for a deselect.
    event.stopImmediatePropagation();
    if (!event.repeat) dialog.requestClose();
  }, true);
  show();
  return toggle;
};
