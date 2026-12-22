/** A player's place in the room. Numbers are stable but can have gaps after someone leaves the lobby. */
export type Seat = number;

export interface GameTypes {
  Options: object;
  Command: object;
  View: object;
  Event: object;
  Result: object;
}

export type Applied = { ok: true } | { ok: false; reason: string };

/** The seed stays on the server. A game whose client needs it puts it in the view. */
export interface Setup<T extends GameTypes> {
  seed: number;
  seats: Seat[];
  options: T["Options"];
}

interface GameBase<T extends GameTypes> {
  /** Bump only for incompatible changes: older clients are refused and older stored rooms are deleted. */
  version: number;
  seats: { min: number; max: number };
  /** Returns undefined for invalid input, which comes straight from the network. */
  parseOptions(input: unknown): T["Options"] | undefined;
  parseCommand(input: unknown): T["Command"] | undefined;
}

/** A real-time game. Its match lives only in memory, so a server restart interrupts it. */
export interface TickedGame<T extends GameTypes> extends GameBase<T> {
  mode: "ticked";
  tickMs: number;
  start(setup: Setup<T>): Promise<TickedMatch<T>>;
}

export interface TickedMatch<T extends GameTypes> {
  apply(seat: Seat, command: T["Command"], id: string): Applied;
  step(): void;
  /**
   * Everything this seat may see; hidden information must be left out here.
   * Key entities by id, because arrays are resent whole when anything in them changes.
   * Object fields must not be null, which marks a deletion in a patch.
   */
  view(seat: Seat): T["View"];
  drainEvents(): { event: T["Event"]; seats: Seat[] }[];
  forfeit(seat: Seat): void;
  result(): T["Result"] | undefined;
  dispose(): void;
}

/** A turn-based game of pure functions over a plain JSON state, which is stored after every action. */
export interface TurnGame<T extends GameTypes, State extends object> extends GameBase<T> {
  mode: "turns";
  start(setup: Setup<T>): State;
  /** Called only for seats listed in `turn(state).seats`. Must not mutate `state`. */
  apply(state: State, seat: Seat, command: T["Command"]):
    | { ok: true; state: State }
    | { ok: false; reason: string };
  view(state: State, seat: Seat): T["View"];
  /** The room restarts the turn clock whenever `key` changes. Without `limitMs` the turn is untimed. */
  turn(state: State): { key: string; seats: Seat[]; limitMs?: number };
  timeout(state: State): State;
  forfeit(state: State, seat: Seat): State;
  result(state: State): T["Result"] | undefined;
}

export type Game<T extends GameTypes> = TickedGame<T> | TurnGame<T, object>;

export interface RoomConfig {
  /**
   * While a player is disconnected from a running match: "pause" stops the match and its turn clock,
   * "continue" plays on, and "forfeit" removes the player at once. A server restart also disconnects
   * everyone, so "forfeit" is unsafe for turn-based games, whose matches survive one.
   */
  disconnectPolicy: "pause" | "continue" | "forfeit";
  /** Total time a player may be disconnected per match before forfeiting. Infinity never forfeits. */
  disconnectGraceMs: number;
  /**
   * Ticked matches only: a player who has sent nothing for this long, not even a ping, counts as
   * disconnected, because a lost network can leave the socket looking open for minutes.
   */
  silentDropMs: number;
  /** How long an empty room is kept. */
  idleExpiryMs: number;
  /** How long an empty room is kept while its turn-based match is unfinished. */
  unfinishedTurnExpiryMs: number;
  maxMessageBytes: number;
  /** Per connection; all messages count. A burst of up to one second's worth is allowed. */
  maxCommandsPerSecond: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const defaultConfig = (mode: Game<GameTypes>["mode"]): RoomConfig => ({
  // Turn-based players come and go between turns, so only the turn clock limits them.
  ...(mode === "ticked"
    ? { disconnectPolicy: "pause", disconnectGraceMs: MINUTE }
    : { disconnectPolicy: "continue", disconnectGraceMs: Infinity }),
  silentDropMs: 15_000,
  idleExpiryMs: 10 * MINUTE,
  unfinishedTurnExpiryMs: 30 * DAY,
  maxMessageBytes: 16 * 1024,
  maxCommandsPerSecond: 20,
});
