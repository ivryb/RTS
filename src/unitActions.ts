import type { UnitKind } from "./sim/unitDefinitions";

export type UnitActionId = "move" | "stop" | "attack" | "attack-ground" | "build";
export type ActionTargetMode = Exclude<UnitActionId, "stop" | "build">;

export const ACTION_HOTKEYS: Record<UnitActionId, `Key${string}`> = {
  move: "KeyM",
  stop: "KeyS",
  attack: "KeyA",
  "attack-ground": "KeyG",
  build: "KeyB",
};

/** The keyboard's bottom row, in the order of the buttons. */
export const TRAIN_HOTKEYS: Record<UnitKind, `Key${string}`> = {
  "scout-drone": "KeyZ",
  ghostrunner: "KeyX",
  hornet: "KeyC",
  behemoth: "KeyV",
};
