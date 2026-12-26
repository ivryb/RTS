import { requireElement } from "../dom";

const RULES = [
  ["Goal", "Destroy the enemy Command Center."],
  ["Titanium", "Scout Drones mine the ore and carry it to a Command Center. It pays for everything."],
  ["Grow", "Train units at a Command Center. Set its rally point on ore, and new Scout Drones start mining there."],
  ["Build", "Scout Drones build Turrets and more Command Centers, wherever you can see the ground."],
  ["Fight", "Attack a spot, and your units go there and fight whatever they meet. Attack an enemy, and they go for that one. Attack ground shells a spot with Behemoths."],
  ["Queue", "Hold Shift with any order to have it done after the ones before."],
] as const;

type Key = readonly [action: string, ...keys: string[]];
const MOUSE: readonly Key[] = [
  ["Select, box select", "Click", "Drag"],
  ["All of a kind, add", "Double-click", "Shift"],
  ["Move, attack, mine, rally", "Right-click"],
  ["Attack, move, stop", "A", "M", "S"],
  ["Attack ground", "G"],
  ["Build Turret, Command Center", "B then T", "B then C"],
  ["Train", "Z", "X", "C", "V"],
  ["Set, recall a group", "Ctrl 1–9", "1–9"],
  ["Move the view", "Arrows", "Edge", "Middle drag"],
  ["Zoom", "Wheel"],
  ["Pause, restart", "P", "R"],
  ["Full screen, mute", "F", "N"],
  ["Cancel, deselect, menu", "Esc"],
];
const TOUCH: readonly Key[] = [
  ["Select, then order", "Tap"],
  ["All of a kind", "Double-tap"],
  ["Move the view", "Drag"],
  ["Select several", "Box select, drag"],
  ["Zoom", "Pinch"],
  ["Aim an order", "Touch, lift to confirm"],
];

/** A finger has no Shift. */
const isTouch = matchMedia("(pointer: coarse)").matches;

export const fillHelp = () => {
  const rules = isTouch ? RULES.filter(([term]) => term !== "Queue") : RULES;
  const cap = (key: string) => (isTouch ? key : `<kbd>${key}</kbd>`);
  requireElement("[data-sheet=help]").innerHTML = `<div class="cols">
    <dl>${rules.map(([term, text]) => `<div class="rule"><dt>${term}</dt><dd>${text}</dd></div>`).join("")}</dl>
    <dl>${(isTouch ? TOUCH : MOUSE).map(([what, ...keys]) =>
      `<div class="key"><dt>${what}</dt><dd>${keys.map(cap).join("")}</dd></div>`).join("")}</dl>
  </div>`;
};
