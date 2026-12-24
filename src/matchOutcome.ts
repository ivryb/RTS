import type { MatchOutcome, UnitSystem } from "./unitSystem";

/** An interrupted match has no winner: the server lost it, or this player lost the server. */
export type ShownOutcome = MatchOutcome | "interrupted";

const OUTCOMES: Record<ShownOutcome, { title: string; detail: string }> = {
  victory: { title: "Victory", detail: "The enemy's final Command Center has been destroyed." },
  defeat: { title: "Defeat", detail: "Your final Command Center has been destroyed." },
  draw: { title: "Draw", detail: "Both sides lost their final Command Center on the same tick." },
  interrupted: { title: "Match interrupted", detail: "The server lost this match, so nobody won." },
};

type MatchSummary = NonNullable<UnitSystem["matchSummary"]>;

export const formatClock = (seconds: number) =>
  [seconds / 60, seconds % 60].map((part) => String(Math.floor(part)).padStart(2, "0")).join(":");

/** Fills in the end-of-match panel and shows it. `detail` replaces the usual reason. */
export const showMatchOutcome = (
  panel: HTMLElement, outcome: ShownOutcome, summary?: MatchSummary, detail = OUTCOMES[outcome].detail,
) => {
  panel.querySelector("#match-outcome-title")!.textContent = OUTCOMES[outcome].title;
  panel.querySelector("#match-outcome-detail")!.textContent = detail;
  const stats = summary ? [
    ["Match time", formatClock(summary.seconds)],
    ["Titanium mined", summary.titaniumMined.toLocaleString()],
    ["Units trained", summary.unitsTrained],
    ["Units lost", summary.unitsLost],
    ["Enemy units destroyed", summary.enemyUnitsDestroyed],
  ] as const : [];
  panel.querySelector<HTMLElement>("#match-stats")!.hidden = !summary;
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
