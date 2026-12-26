import { ask } from "@dune77/game-ui/ask";
import { requireElement } from "../dom";
import { MODE_NAMES } from "./menu";
import type { Pages } from "./pages";

interface MatchDescription {
  readonly detail: string;
  /** Who else plays, online. */
  readonly rival?: string;
  /** Leaving a decided match costs nothing, and then nobody asks. */
  readonly isDecided: boolean;
}

interface MatchMenuOptions {
  readonly describe: () => MatchDescription | undefined;
  readonly restart: () => void;
  readonly newMap: () => void;
  readonly leave: () => void;
}

/** The menu over a match, and the only way out of one that is still being played. */
export const createMatchMenu = (pages: Pages, { describe, restart, newMap, leave }: MatchMenuOptions) => {
  const menu = requireElement<HTMLDialogElement>("#match-menu");
  const item = (name: string) => requireElement<HTMLButtonElement>(`[data-item="${name}"]`, menu);

  const open = () => {
    const match = describe();
    if (!match || menu.open) return;
    const isOnline = match.rival !== undefined;
    requireElement("#about-mode").textContent = MODE_NAMES[isOnline ? "online" : "ai"];
    requireElement("#about-match").textContent = match.detail;
    item("restart").hidden = item("new-map").hidden = isOnline;
    item("leave").textContent = isOnline ? "Leave match" : "Main menu";
    menu.showModal();
  };
  /** Asks first, but only when there is something to lose. */
  const leaveBy = async (title: string, confirm: string, go: () => void) => {
    menu.close();
    const match = describe();
    if (!match) return;
    const text = match.rival === undefined ? "Your match against AI will be lost." : `Leaving gives ${match.rival} the win.`;
    // The question may outlive the match it is about, which closes it and counts as a no.
    if (match.isDecided || await ask({ title, text, cancel: "Keep playing", confirm, tone: "stop" })) go();
  };
  const requestRestart = () => {
    if (describe()?.rival === undefined) void leaveBy("Restart this match?", "Restart", restart);
  };
  requireElement("#open-menu").addEventListener("click", open);
  item("resume").addEventListener("click", () => menu.close());
  item("restart").addEventListener("click", requestRestart);
  item("new-map").addEventListener("click", () => leaveBy("Start a new match?", "New match", newMap));
  item("leave").addEventListener("click", () => leaveBy("Leave this match?", "Leave match", leave));
  for (const page of ["help", "settings"] as const) {
    item(page).addEventListener("click", () => {
      menu.close();
      pages.openOverMatch(page);
    });
  }
  // A press beside the drawer closes it, as it would any menu.
  menu.addEventListener("click", ({ clientX }) => { if (clientX > menu.getBoundingClientRect().right) menu.close(); });

  return { open, requestRestart };
};
