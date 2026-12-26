import { requireElement, type LocalMode, type MatchMode } from "./shared";

/** The main menu: its pages, and the choice of a mode. The lobby takes over once that is Online. */
export const createMenu = (play: (mode: LocalMode) => void) => {
  const menu = requireElement("#menu");
  const tabs = [...menu.querySelectorAll<HTMLButtonElement>("[data-tab]")];
  const modes = requireElement("#modes");
  const chosen = () => modes.querySelector<HTMLInputElement>(":checked")!.value as MatchMode;

  const showPage = (page: string) => {
    menu.dataset.page = page;
    for (const tab of tabs) {
      if (tab.dataset.tab === page) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
  };
  const showMode = () => {
    requireElement("#local").hidden = chosen() === "online";
    requireElement("#online").hidden = chosen() !== "online";
  };
  for (const tab of tabs) tab.addEventListener("click", () => showPage(tab.dataset.tab!));
  modes.addEventListener("change", showMode);
  requireElement("#play").addEventListener("click", () => play(chosen() as LocalMode));
  // A browser may restore the choice of an earlier visit.
  showMode();

  return {
    /** Back to the front page, with the mode last played still chosen. */
    open(mode: MatchMode) {
      modes.querySelector<HTMLInputElement>(`[value="${mode}"]`)!.checked = true;
      showMode();
      showPage("play");
    },
  };
};
