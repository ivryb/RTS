import { requireElement } from "../dom";
import type { Pages } from "./pages";

export type MatchMode = "ai" | "online";
export const MODE_NAMES: Record<MatchMode, string> = { ai: "Against AI", online: "Online" };

/** The main menu: its pages, and the choice of a mode. The lobby takes over once that is Online. */
export const createMenu = (pages: Pages, play: () => void) => {
  const menu = requireElement("#menu");
  const modes = requireElement("#modes");

  const showPage = (page: string) => {
    menu.dataset.page = page;
    pages.show(menu, page);
  };
  const showMode = () => {
    const isOnline = requireElement<HTMLInputElement>(":checked", modes).value === "online";
    requireElement("#local").hidden = isOnline;
    requireElement("#online").hidden = !isOnline;
  };
  for (const tab of menu.querySelectorAll<HTMLElement>(".tab[data-page]")) {
    tab.addEventListener("click", () => showPage(tab.dataset.page!));
  }
  modes.addEventListener("change", showMode);
  requireElement("#play").addEventListener("click", play);
  // A browser may restore the choice of an earlier visit.
  showMode();

  return {
    showPage,
    /** Back to the front page, with the mode last played still chosen. */
    open(mode: MatchMode) {
      requireElement<HTMLInputElement>(`[value="${mode}"]`, modes).checked = true;
      showMode();
      showPage("play");
    },
  };
};
