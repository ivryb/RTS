import { requireElement } from "../dom";
import type { Pages } from "./pages";

export type MatchMode = "ai" | "online";
export const MODE_NAMES: Record<MatchMode, string> = { ai: "Against AI", online: "Online" };

interface MenuOptions {
  /** What the unfinished match was, if there is one. */
  readonly lastMatch: () => string | undefined;
  readonly play: () => void;
  readonly resume: () => void;
}

/** The main menu: its pages, and the choice of a mode. The lobby takes over once that is Online. */
export const createMenu = (pages: Pages, { lastMatch, play, resume }: MenuOptions) => {
  const menu = requireElement("#menu");
  const modes = requireElement("#modes");
  const lastRow = requireElement("#last-match");
  const playButton = requireElement("#play");
  const chosen = () => requireElement<HTMLInputElement>(":checked", modes).value as MatchMode | "last";

  const showPage = (page: string) => {
    menu.dataset.page = page;
    pages.show(menu, page);
  };
  const showMode = () => {
    const isOnline = chosen() === "online";
    requireElement("#local").hidden = isOnline;
    requireElement("#online").hidden = !isOnline;
    playButton.textContent = chosen() === "last" ? "Continue" : "Play";
  };
  for (const tab of menu.querySelectorAll<HTMLElement>(".tab[data-page]")) {
    tab.addEventListener("click", () => showPage(tab.dataset.page!));
  }
  modes.addEventListener("change", showMode);
  playButton.addEventListener("click", () => {
    if (chosen() === "last") resume();
    else play();
  });

  return {
    /** Back to the front page. The unfinished match comes first, unless the player is here for an online one. */
    open(mode: MatchMode = "ai") {
      const last = lastMatch();
      lastRow.hidden = last === undefined;
      requireElement("small", lastRow).textContent = last ?? "";
      requireElement<HTMLInputElement>(`[value="${last !== undefined && mode !== "online" ? "last" : mode}"]`, modes).checked = true;
      showMode();
      showPage("play");
    },
  };
};
