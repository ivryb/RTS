import type { UnitKind } from "./sim/unitDefinitions";

export type UnitActionId = "move" | "stop" | "attack" | "attack-ground" | "build";
export type ActionTargetMode = Exclude<UnitActionId, "stop" | "build">;

export const UNIT_ACTIONS: Record<UnitActionId, {
  hotkey: `Key${string}`;
  target?: ActionTargetMode;
}> = {
  move: { hotkey: "KeyM", target: "move" },
  stop: { hotkey: "KeyS" },
  attack: { hotkey: "KeyA", target: "attack" },
  "attack-ground": { hotkey: "KeyA", target: "attack-ground" },
  build: { hotkey: "KeyB" },
};

/** The keyboard's bottom row, in the order of the buttons. */
export const TRAIN_HOTKEYS: Record<UnitKind, `Key${string}`> = {
  "scout-drone": "KeyZ",
  ghostrunner: "KeyX",
  hornet: "KeyC",
  behemoth: "KeyV",
};
