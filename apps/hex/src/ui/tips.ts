import { SQUAD_MAX } from "../dune77/pieces";
import type { GameAction } from "../dune77/state";
import { PRESS, requireElement } from "./shared";

/** Each teaches one order, and is over once the player has given it. */
const TIPS: readonly { readonly teaches: GameAction["type"]; readonly text: string }[] = [
  { teaches: "move", text: `Destroy the enemy Command Center to win. Select your Ghostrunners, then ${PRESS.toLowerCase()} a lit tile to move.` },
  { teaches: "mine", text: "Titanium pays for everything. Move your Scout Drones beside a deposit, then press Mine." },
  { teaches: "train", text: `Select your Command Center to train a unit. A squad holds up to ${SQUAD_MAX} of one kind.` },
  { teaches: "end-turn", text: "End your turn when nobody is left to order. Then the enemy moves." },
];

const SEEN_KEY = "hex.tips-seen";
// The browser may refuse storage, in private windows for example; the tips are then over for the visit only.
const wereSeen = () => {
  try { return localStorage.getItem(SEEN_KEY) !== null; } catch { return false; }
};

/** The few notes of a player's first match, shown one at a time and once per browser. */
export const createTips = () => {
  const note = requireElement("#tip");
  const [count, text] = [note.querySelector("span")!, note.querySelector("p")!];
  const learned = new Set<GameAction["type"]>();
  let isOver = wereSeen();

  const current = () => (isOver ? undefined : TIPS.find(({ teaches }) => !learned.has(teaches)));
  const finish = () => {
    isOver = true;
    note.hidden = true;
    try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* See above. */ }
  };
  requireElement("#skip-tips").addEventListener("click", finish);

  return {
    get teaches() {
      return current()?.teaches;
    },
    /** Shows the tip that is due, while the player can act on it. */
    show(canAct: boolean) {
      const tip = canAct ? current() : undefined;
      note.hidden = !tip;
      if (!tip) return;
      count.textContent = `${TIPS.indexOf(tip) + 1} / ${TIPS.length}`;
      text.textContent = tip.text;
    },
    learn(order: GameAction["type"]) {
      learned.add(order);
      if (!isOver && !current()) finish();
    },
  };
};

export type Tips = ReturnType<typeof createTips>;
