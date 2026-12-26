import { SQUAD_MAX } from "../dune77/pieces";
import { HIGH_GROUND, TERRAIN } from "../dune77/terrain";
import { PRESS } from "./shared";

const RULES = [
  ["Goal", "Destroy the enemy Command Center."],
  ["Move", "Select a squad, then a lit tile."],
  ["Attack", "Select an enemy in range. You see the damage before you strike."],
  ["Grow", `Train units at a Command Center. A squad holds up to ${SQUAD_MAX} of one kind.`],
  ["Titanium and energy", "Scout Drones mine titanium, which pays for everything. Fighting units need energy. Solar Arrays supply it."],
  ["Ground", `High ground adds ${HIGH_GROUND * 100}% damage. Oasis scrub takes ${TERRAIN.oasis.cover * 100}% off. Dunes and scrub are slow to cross.`],
] as const;

const KEYS: readonly (readonly [string, ...string[]])[] = PRESS === "Tap"
  ? [["Select, move", "Tap"], ["Attack", "Tap, then confirm"], ["Move the view", "Drag"], ["Zoom", "Pinch"]]
  : [
    ["Select, move, attack", "Click"], ["Move the view", "Drag"], ["Zoom", "Wheel"], ["Next unit", "N"],
    ["Actions", "1", "2", "3", "4", "5"], ["End turn", "Space"], ["Back, menu", "Esc"],
  ];

/** Fills every place that explains the game: a page of the main menu, and one over the match. */
export const fillHelp = () => {
  const html = `<div class="cols">
    <dl>${RULES.map(([term, text]) => `<div class="rule"><dt>${term}</dt><dd>${text}</dd></div>`).join("")}</dl>
    <dl>${KEYS.map(([what, ...keys]) => `<div class="key"><dt>${what}</dt><dd>${
      keys.map((key) => (PRESS === "Tap" ? key : `<kbd>${key}</kbd>`)).join("")}</dd></div>`).join("")}</dl>
  </div>`;
  for (const sheet of document.querySelectorAll("[data-help]")) sheet.innerHTML = html;
};
