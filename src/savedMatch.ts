import { createSave } from "@dune77/game-ui/save";
import type { MatchRecord } from "./sim/matchRecord";

export interface SavedMatch {
  readonly seed: number;
  readonly record: MatchRecord;
  /** The ground point in the middle of the view. */
  readonly focus: { readonly x: number; readonly z: number };
}

/**
 * The last match against the AI, until it is decided or another takes its place. The version covers only
 * this shape: whether the match itself still plays the same shows when it is replayed.
 */
export const savedMatch = createSave<SavedMatch>("dune77.match", 1, ({ seed, record, focus }) =>
  [seed, record.tick, record.digest, focus.x, focus.z].every(Number.isFinite) && Array.isArray(record.commands));
