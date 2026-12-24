/** A player's place at the table, counted from 0. */
export type Seat = number;

export type ActionResult<State, Event> =
  | { readonly ok: true; readonly state: State; readonly events: readonly Event[] }
  | { readonly ok: false; readonly reason: string };

/**
 * The rules of one turn-based game as pure functions. `Setup`, `State`, `Action` and `Event` are
 * plain JSON, so a server can run the same definition and send its results over a socket.
 * `apply` never mutates the state it is given, and the same inputs always give the same result.
 */
export interface TurnGameDefinition<Setup, State, Action, Event> {
  create(setup: Setup): State;
  /** Whose turn it is, or undefined once the game is over. */
  seatToMove(state: State): Seat | undefined;
  legalActions(state: State): Action[];
  /** Checks legality itself: a server applies actions from clients it does not trust. */
  apply(state: State, action: Action): ActionResult<State, Event>;
}
