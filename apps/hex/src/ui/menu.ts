import { requireElement, type LocalMode, type MatchMode } from "./shared";

interface MenuOptions {
  /** What the unfinished match on this device was, if there is one. */
  readonly lastMatch: () => string | undefined;
  readonly play: (mode: LocalMode) => void;
  readonly resume: () => void;
}

/** The main menu: its pages, and the choice of a mode. The lobby takes over once that is Online. */
export const createMenu = ({ lastMatch, play, resume }: MenuOptions) => {
  const menu = requireElement("#menu");
  const tabs = [...menu.querySelectorAll<HTMLButtonElement>("[data-tab]")];
  const modes = requireElement("#modes");
  const lastRow = requireElement("#last-match");
  const playButton = requireElement("#play");
  const chosen = () => modes.querySelector<HTMLInputElement>(":checked")!.value as MatchMode | "last";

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
    playButton.textContent = chosen() === "last" ? "Continue" : "Play";
  };
  for (const tab of tabs) tab.addEventListener("click", () => showPage(tab.dataset.tab!));
  modes.addEventListener("change", showMode);
  playButton.addEventListener("click", () => {
    const mode = chosen();
    if (mode === "last") resume();
    else if (mode !== "online") play(mode);
  });

  return {
    /** Back to the front page. The unfinished match comes first, unless the player is here for an online one. */
    open(mode: MatchMode = "ai") {
      const last = lastMatch();
      lastRow.hidden = last === undefined;
      lastRow.querySelector("small")!.textContent = last ?? "";
      modes.querySelector<HTMLInputElement>(`[value="${last !== undefined && mode !== "online" ? "last" : mode}"]`)!.checked = true;
      showMode();
      showPage("play");
    },
  };
};
