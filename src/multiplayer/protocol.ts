import type { GameTypes, Seat } from "@dune77/multiplayer";
import type { TitaniumDepositState } from "../sim/harvesting";
import type { BuildingState, MatchResult, PlayerCommand, SimulationEvent, UnitState } from "../sim/units";

/** Bump it when an older page could no longer play against the server. */
export const DUNE77_VERSION = 1;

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
  /** Living units only. */
  units: Record<string, Dune77UnitView>;
  /** An opponent's buildings lack their rally point and production queue. */
  buildings: Record<string, BuildingState>;
  titaniumDeposits: Record<string, TitaniumDepositState>;
  playerTitanium: Record<string, number>;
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
