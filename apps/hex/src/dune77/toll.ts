import type { Hex } from "../hex-core";
import type { PieceKind } from "./pieces";
import type { GameState, Owner } from "./state";

/** What a turn cost the player it was played against. */
export interface Toll {
  /** Where pieces were damaged or destroyed. */
  readonly hexes: readonly Hex[];
  /** Units and buildings gone, by kind. */
  readonly lost: ReadonlyMap<PieceKind, number>;
}

/** Compares the start and end of the opponent's turn, in which `owner`'s pieces can only be hurt. Undefined if none were. */
export const tollOf = (before: GameState, after: GameState, owner: Owner): Toll | undefined => {
  const left = new Map(after.pieces.map((piece) => [piece.id, piece]));
  const hurt = before.pieces.filter((piece) => piece.owner === owner && (left.get(piece.id)?.hp ?? 0) < piece.hp);
  if (hurt.length === 0) return undefined;
  const lost = new Map<PieceKind, number>();
  for (const { id, kind, count } of hurt) {
    const fallen = count - (left.get(id)?.count ?? 0);
    if (fallen > 0) lost.set(kind, (lost.get(kind) ?? 0) + fallen);
  }
  return { hexes: hurt.map(({ q, r }) => ({ q, r })), lost };
};
