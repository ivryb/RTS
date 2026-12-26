import type { GameSimulation, PlayerCommand, PlayerView } from "./units";

export interface RecordedCommand {
  /** The tick the match stood at when the command came. */
  readonly tick: number;
  readonly command: PlayerCommand;
}

/**
 * A match as everything its player ordered. The simulation makes the same match of it again, so its
 * state never has to be written down.
 */
export interface MatchRecord {
  readonly tick: number;
  /** Also those that were refused: looking for a way costs planning time, which later orders then lack. */
  readonly commands: readonly RecordedCommand[];
  /**
   * What the player saw at `tick`, as `digestOf` gives it. A replay that comes to anything else ran on
   * other rules or another map than the match did.
   */
  readonly digest: number;
}

/** FNV-1a over the view as JSON. */
export const digestOf = ({ units, buildings, titaniumDeposits, playerTitanium }: Partial<PlayerView>) => {
  const text = JSON.stringify([units, buildings, titaniumDeposits, playerTitanium]);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  return hash >>> 0;
};

/** Plays the record on a simulation that has just been set up as the match once was. */
export const replay = (
  simulation: GameSimulation, playerId: string, { tick, commands }: Pick<MatchRecord, "tick" | "commands">,
  onTick?: (tick: number) => void,
) => {
  const playTo = (until: number) => {
    // Under other rules the match may be decided earlier, and then its clock stands still.
    while (simulation.currentTick < until && !simulation.matchResult) {
      simulation.step();
      onTick?.(simulation.currentTick);
    }
  };
  for (const { tick: at, command } of commands) {
    playTo(at);
    simulation.dispatch(playerId, command);
  }
  playTo(tick);
  // Nobody is there to see what happened on the way.
  simulation.drainEvents();
};
