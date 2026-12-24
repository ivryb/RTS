import type { Hex, HexKey } from "../hex-core";
import type { HexMap } from "./map";
import type { BuildingKind, PieceKind, UnitKind } from "./pieces";

export type Owner = 0 | 1;

/** A building, or a squad of 1 to `SQUAD_MAX` units of one kind. Never more than one stands on a hex. */
export interface Piece extends Hex {
  readonly id: number;
  readonly kind: PieceKind;
  readonly owner: Owner;
  /** Units still standing in the squad; always 1 for a building. */
  readonly count: number;
  /** Shared by the whole squad. Merging two wounded squads sums HP without dropping paid units, so HP may temporarily sit below `(count - 1) * unitHp` until damaged or repaired. */
  readonly hp: number;
  /** Movement points left this turn. */
  readonly moves: number;
  /** Whether it has used its one action (attack, mine, build, train or hold) this turn. */
  readonly acted: boolean;
  /** The Titanium Deposit Scout Drones mine every turn until they move or build. */
  readonly mining?: Hex;
}

export interface GameState {
  readonly map: HexMap;
  /** Rounds, counted from 1; both players move in each. */
  readonly turn: number;
  readonly active: Owner;
  readonly titanium: readonly [number, number];
  readonly pieces: readonly Piece[];
  /** Titanium left in each deposit. */
  readonly deposits: Readonly<Record<HexKey, number>>;
  readonly nextPieceId: number;
  readonly winner?: Owner;
}

export type GameAction =
  /** Onto a friendly squad of the same kind, the two merge as far as there is room. */
  | { readonly type: "move"; readonly piece: number; readonly to: Hex }
  | { readonly type: "attack"; readonly piece: number; readonly target: number }
  | { readonly type: "mine"; readonly piece: number; readonly deposit: Hex }
  | { readonly type: "build"; readonly piece: number; readonly kind: BuildingKind; readonly at: Hex }
  /** Forms a new squad on open ground, or adds the unit to a squad of its kind. */
  | { readonly type: "train"; readonly piece: number; readonly kind: UnitKind; readonly at: Hex }
  | { readonly type: "hold"; readonly piece: number }
  | { readonly type: "end-turn" };

/** What one side's strike did to the other. */
export interface Hit {
  readonly damage: number;
  /** Units it killed. */
  readonly losses: number;
}

export type GameEvent =
  | { readonly type: "moved"; readonly piece: number; readonly path: readonly Hex[] }
  /** `count` units of a squad walked over and joined another; the rest, if any, stayed behind. */
  | { readonly type: "merged"; readonly piece: number; readonly into: number; readonly count: number; readonly path: readonly Hex[] }
  | { readonly type: "attacked"; readonly attacker: number; readonly target: number; readonly hit: Hit; readonly counter?: Hit }
  | { readonly type: "destroyed"; readonly piece: number }
  | { readonly type: "mining"; readonly piece: number; readonly deposit: Hex }
  | { readonly type: "built" | "trained"; readonly piece: number; readonly by: number }
  | { readonly type: "reinforced"; readonly piece: number; readonly by: number }
  | { readonly type: "held"; readonly piece: number; readonly repaired: number }
  | { readonly type: "mined"; readonly piece: number; readonly deposit: Hex; readonly amount: number }
  | { readonly type: "turn-started"; readonly owner: Owner; readonly turn: number; readonly income: number }
  | { readonly type: "won"; readonly owner: Owner };
