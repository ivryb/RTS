import type { GameTypes, Seat } from "@dune77/multiplayer";
import type { ExploredRows } from "../sim/fogOfWar";
import type { TitaniumDepositState } from "../sim/harvesting";
import type { BuildingState, MatchResult, PlayerCommand, SimulationEvent, UnitState } from "../sim/units";

/** Bump it when an older page could no longer play against the server. */
export const DUNE77_VERSION = 2;

/** Where the Worker serves this game's rooms. From the root, so it holds wherever the page itself is served. */
export const DUNE77_ROOMS_PATH = "/api/mp/rts/rooms";

/** The server's maps have two starts, and a client must generate the same ones. */
export const DUNE77_MAP_PLAYERS = 2;

/**
 * Nobody needs a unit's route. An opponent's unit also lacks what it has been told to do until that
 * can be seen: `target` while it attacks, `harvest` while it mines, `constructionTargetId` once it
 * is at the site.
 */
export type Dune77UnitView = Omit<UnitState, "path" | "formationPosition" | "target">
  & Partial<Pick<UnitState, "target">>;

export interface Dune77View {
  /** The client generates the same map from this. */
  seed: number;
  tick: number;
  /** The id that owns each seat's units and buildings. */
  seats: Record<Seat, string>;
  /** Living units only, and of an opponent's those in the player's sight. */
  units: Record<string, Dune77UnitView>;
  /**
   * An opponent's buildings lack their rally point and production queue. Those out of sight are as
   * the player last saw them, and may be gone.
   */
  buildings: Record<string, BuildingState>;
  /** The amounts are as last seen too. */
  titaniumDeposits: Record<string, TitaniumDepositState>;
  /** The player's own stockpile; both once the match is over. */
  playerTitanium: Record<string, number>;
  /** What the player has explored, up to a second ago. The page works out the present by itself. */
  explored: ExploredRows;
}

export interface Dune77Types extends GameTypes {
  /** There is nothing to choose yet. */
  Options: Record<string, never>;
  Command: PlayerCommand;
  View: Dune77View;
  Event: SimulationEvent;
  /** Without a winner the match is a draw. */
  Result: { winner?: Seat; defeated: Seat[] } & Pick<MatchResult, "resolvedTick" | "stats">;
}
