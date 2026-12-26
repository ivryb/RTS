import { requireElement } from "./dom";
import type { MatchOutcome, UnitSystem } from "./unitSystem";

/** An interrupted match has no winner: the server lost it, or this player lost the server. */
export type ShownOutcome = MatchOutcome | "interrupted";

const OUTCOMES: Record<ShownOutcome, { title: string; detail: string; side?: "you" | "foe" }> = {
  victory: { title: "Victory", detail: "Enemy Command Center destroyed", side: "you" },
  defeat: { title: "Defeat", detail: "Your Command Center fell", side: "foe" },
  draw: { title: "Draw", detail: "Both Command Centers fell at once" },
  interrupted: { title: "No result", detail: "The server lost this match, so nobody won" },
};

type MatchSummary = NonNullable<UnitSystem["matchSummary"]>;

export const formatClock = (seconds: number) =>
  [seconds / 60, seconds % 60].map((part) => String(Math.floor(part)).padStart(2, "0")).join(":");

/**
 * Fills in the end-of-match panel and shows it over the board. `detail` replaces the usual reason. The
 * page says `data-result` for as long as it shows, for the rest of the screen to make room.
 */
export const showMatchOutcome = (
  panel: HTMLElement, outcome: ShownOutcome, summary?: MatchSummary, detail = OUTCOMES[outcome].detail,
) => {
  const { title, side } = OUTCOMES[outcome];
  if (side) panel.dataset.side = side;
  else delete panel.dataset.side;
  requireElement("#match-outcome-title", panel).textContent = title;
  requireElement("#match-outcome-detail", panel).textContent = detail;
  const totals = summary ? [
    ["Time", formatClock(summary.seconds)],
    ["Titanium mined", summary.titaniumMined.toLocaleString()],
    ["Units trained", summary.unitsTrained],
    ["Units lost", summary.unitsLost],
    ["Units destroyed", summary.enemyUnitsDestroyed],
  ] as const : [];
  const list = requireElement("#match-stats", panel);
  list.hidden = totals.length === 0;
  list.innerHTML = totals.map(([label, value]) => `<div><dt class="label">${label}</dt><dd class="num">${value}</dd></div>`).join("");
  panel.hidden = false;
  document.documentElement.dataset.result = "shown";
};

export const hideMatchOutcome = (panel: HTMLElement) => {
  panel.hidden = true;
  delete document.documentElement.dataset.result;
};
