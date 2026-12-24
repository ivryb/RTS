import type { MatchOutcome, UnitSystem } from "./unitSystem";

const OUTCOMES: Record<MatchOutcome, { title: string; detail: string }> = {
  victory: { title: "Victory", detail: "The enemy's final Command Center has been destroyed." },
  defeat: { title: "Defeat", detail: "Your final Command Center has been destroyed." },
  draw: { title: "Draw", detail: "Both sides lost their final Command Center on the same tick." },
};

type MatchSummary = NonNullable<UnitSystem["matchSummary"]>;

export const formatClock = (seconds: number) =>
  [seconds / 60, seconds % 60].map((part) => String(Math.floor(part)).padStart(2, "0")).join(":");

/** Fills in the end-of-match panel and shows it. */
export const showMatchOutcome = (panel: HTMLElement, outcome: MatchOutcome, summary: MatchSummary) => {
  panel.querySelector("#match-outcome-title")!.textContent = OUTCOMES[outcome].title;
  panel.querySelector("#match-outcome-detail")!.textContent = OUTCOMES[outcome].detail;
  const stats = [
    ["Match time", formatClock(summary.seconds)],
    ["Titanium mined", summary.titaniumMined.toLocaleString()],
    ["Units trained", summary.unitsTrained],
    ["Units lost", summary.unitsLost],
    ["Enemy units destroyed", summary.enemyUnitsDestroyed],
  ] as const;
  panel.querySelector("#match-stats")!.replaceChildren(...stats.map(([label, value]) => {
    const row = document.createElement("div");
    row.append(
      Object.assign(document.createElement("dt"), { textContent: label }),
      Object.assign(document.createElement("dd"), { textContent: value }),
    );
    return row;
  }));
  panel.hidden = false;
};
