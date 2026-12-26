import { createSave } from "@dune77/game-ui/save";
import { chooseAction } from "./dune77/ai";
import { hexSkirmish } from "./dune77/rules";
import type { GameAction, GameEvent, GameState } from "./dune77/state";
import { LocalTurnSession, type Snapshot, type TurnSession } from "./hex-core";
import { HEX_VERSION } from "./online/protocol";
import type { LocalMode } from "./ui/shared";

export type MatchSession = TurnSession<GameState, GameAction, GameEvent>;

export interface SavedMatch {
  readonly mode: LocalMode;
  readonly snapshot: Snapshot<GameState>;
}

/** Listing every order the state allows goes through all of it, so a state the rules cannot play fails here. */
const isPlayable = ({ mode, snapshot }: SavedMatch) =>
  (mode === "ai" || mode === "hotseat") && hexSkirmish.legalActions(snapshot.state).length > 0;

/** The last match on this device, until it is decided or another takes its place. */
export const savedMatch = createSave<SavedMatch>("hex.match", HEX_VERSION, isPlayable);

/** A match this browser runs itself. It is saved from its first order on, after each, until someone has won. */
export const createLocalSession = (seed: number, mode: LocalMode, snapshot?: Snapshot<GameState>): MatchSession => {
  const session = new LocalTurnSession({
    definition: hexSkirmish,
    setup: { seed },
    snapshot,
    seats: mode === "hotseat" ? [0, 1] : [0],
    agents: mode === "hotseat" ? undefined : new Map([[1, chooseAction]]),
  });
  session.subscribe(({ snapshot: { version, state } }) => {
    if (state.winner !== undefined) savedMatch.clear();
    // The computer's turn plays to its end at once. Saved in the middle of it, nobody would play the rest.
    else if (session.seats.includes(state.active)) savedMatch.write({ mode, snapshot: { version, state } });
  });
  return session;
};
