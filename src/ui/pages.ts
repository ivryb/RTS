import { requireElement } from "../dom";

type Sheet = "help" | "settings";

/**
 * How to play and Settings. The main menu shows them, and so does a match in progress; there is one of
 * each, moved into whichever asks, so that a setting has one control and not two to keep alike.
 */
export const createPages = () => {
  const sheets = [...document.querySelectorAll<HTMLElement>("[data-sheet]")];
  const dialog = requireElement<HTMLDialogElement>("#match-page");

  const show = (host: HTMLElement, page: string) => {
    for (const sheet of sheets) sheet.hidden = sheet.dataset.sheet !== page;
    host.append(...sheets);
    for (const tab of host.querySelectorAll<HTMLElement>(".tab[data-page]")) {
      if (tab.dataset.page === page) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
  };
  for (const tab of dialog.querySelectorAll<HTMLElement>(".tab[data-page]")) {
    tab.addEventListener("click", () => show(dialog, tab.dataset.page!));
  }
  requireElement("#close-page").addEventListener("click", () => dialog.close());

  return {
    show,
    /** Over the match, which goes on where it was once this closes. */
    openOverMatch(page: Sheet) {
      show(dialog, page);
      if (!dialog.open) dialog.showModal();
    },
  };
};

export type Pages = ReturnType<typeof createPages>;
