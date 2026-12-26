import { ask } from "@dune77/game-ui/ask";
import { requireElement } from "./shared";

export interface MatchSummary {
  readonly mode: string;
  readonly detail: string;
  readonly isOnline: boolean;
  /** What leaving now costs the player. Undefined when it costs nothing, and then nobody asks. */
  readonly loss?: string;
}

interface MatchMenuOptions {
  readonly describe: () => MatchSummary | undefined;
  readonly newMap: () => void;
  readonly leave: () => void;
}

/** The menu over a match, and the only way out of one that is still being played. */
export const createMatchMenu = ({ describe, newMap, leave }: MatchMenuOptions) => {
  const menu = requireElement<HTMLDialogElement>("#match-menu");
  const help = requireElement<HTMLDialogElement>("#match-help");
  const item = (name: string) => menu.querySelector<HTMLButtonElement>(`[data-item="${name}"]`)!;

  const open = () => {
    const match = describe();
    if (!match || menu.open) return;
    requireElement("#about-mode").textContent = match.mode;
    requireElement("#about-turn").textContent = match.detail;
    item("new-map").hidden = match.isOnline;
    item("leave").textContent = match.isOnline ? "Leave match" : "Main menu";
    menu.showModal();
  };
  /** Asks first, but only when there is something to lose. */
  const leaveBy = async (title: string, confirm: string, go: () => void) => {
    menu.close();
    const text = describe()?.loss;
    if (!text || await ask({ title, text, cancel: "Keep playing", confirm, tone: "stop" })) go();
  };
  requireElement("#open-menu").addEventListener("click", open);
  item("resume").addEventListener("click", () => menu.close());
  item("new-map").addEventListener("click", () => leaveBy("Start a new match?", "New match", newMap));
  item("leave").addEventListener("click", () => leaveBy("Leave this match?", "Leave match", leave));
  item("help").addEventListener("click", () => {
    menu.close();
    help.showModal();
  });
  requireElement("#close-help").addEventListener("click", () => help.close());
  // A press beside the drawer closes it, as it would any menu.
  menu.addEventListener("click", ({ clientX }) => { if (clientX > menu.getBoundingClientRect().right) menu.close(); });

  return { open };
};
