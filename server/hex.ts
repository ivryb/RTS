import type { Seat, TurnGame } from "@dune77/multiplayer";
import { hexSkirmish, opponentOf } from "../apps/hex/src/dune77/rules";
import type { GameAction, GameEvent, GameState, Owner } from "../apps/hex/src/dune77/state";
import { HEX_VERSION, type HexTypes } from "../apps/hex/src/online/protocol";

/** A room's seed is any 32-bit number, but these maps are all known to generate, and quickly. */
const MAP_SEEDS = 9999;

interface HexMatch {
  /** Who plays each side. Side 0 moves first. */
  seats: readonly [Seat, Seat];
  state: GameState;
  version: number;
  events: readonly GameEvent[];
}

const ownerOf = ({ seats }: HexMatch, seat: Seat): Owner => (seats[0] === seat ? 0 : 1);

const act = (match: HexMatch, action: GameAction) => {
  const applied = hexSkirmish.apply(match.state, action);
  if (!applied.ok) return applied;
  const { state, events } = applied;
  return { ok: true as const, state: { ...match, state, events, version: match.version + 1 } };
};

/** Runs the hex rules in a room. The rules check every action themselves, down to its fields. */
export const hexGame: TurnGame<HexTypes, HexMatch> = {
  mode: "turns",
  version: HEX_VERSION,
  seats: { min: 2, max: 2 },
  parseOptions: () => ({}),
  parseCommand: (input) => (typeof input === "object" && input !== null ? input as GameAction : undefined),
  start({ seed, seats: [a, b] }) {
    // Moving first matters, so chance decides it, not who opened the room.
    const seats: HexMatch["seats"] = seed % 2 === 0 ? [a!, b!] : [b!, a!];
    const state = hexSkirmish.create({ seed: 1 + ((seed >>> 1) % MAP_SEEDS) });
    return { seats, state, version: 0, events: [] };
  },
  apply: (match, _seat, action) => act(match, action),
  view(match, seat) {
    const { state: { map, ...state }, version, events } = match;
    return { seed: map.seed, state, version, events, owner: ownerOf(match, seat) };
  },
  turn: ({ state: { turn, active }, seats }) => ({ key: `${turn}-${active}`, seats: [seats[active]] }),
  // Turns have no limit, so none runs out.
  timeout: (match) => match,
  forfeit(match, seat) {
    const winner = opponentOf(ownerOf(match, seat));
    return {
      ...match, state: { ...match.state, winner }, version: match.version + 1, events: [{ type: "won", owner: winner }],
    };
  },
  result: ({ state: { winner }, seats }) => (winner === undefined ? undefined : { winner: seats[winner] }),
};
