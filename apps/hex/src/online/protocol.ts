import type { GameTypes, Seat } from "@dune77/multiplayer";
import type { GameAction, GameEvent, GameState, Owner } from "../dune77/state";

/** Bump it when an older page could no longer play against the server, which includes any change to `generateMap`. It drops saved matches too, so bump it with any change to `GameState`. */
export const HEX_VERSION = 1;

/** Where the Worker serves this game's rooms. From the root, so it holds wherever the page itself is served. */
export const HEX_ROOMS_PATH = "/api/mp/hex/rooms";

export interface HexView {
  /** The client generates the map from this. Sending it with every action would make up most of the traffic. */
  readonly seed: number;
  readonly state: Omit<GameState, "map">;
  /** Actions applied since the start. */
  readonly version: number;
  /** What the last action did. */
  readonly events: readonly GameEvent[];
  /** The side this player has. */
  readonly owner: Owner;
}

export interface HexTypes extends GameTypes {
  /** There is nothing to choose yet. */
  Options: Record<string, never>;
  Command: GameAction;
  View: HexView;
  Event: never;
  Result: { winner: Seat };
}
