import type { Hex } from "../hex-core";
import type { PieceKind } from "./pieces";
import type { GameEvent, GameState, Owner, Piece } from "./state";

/** One thing a player did in their turn that the other one would want to know. */
export type Deed = { readonly by: Owner; readonly at: Hex; readonly piece: number; readonly kind: PieceKind } & (
  | { readonly type: "attacked"; readonly target: number; readonly targetKind: PieceKind; readonly damage: number; readonly losses: number; readonly isDestroyed: boolean;
    /** Squads and Turrets that struck it. */
    readonly attackers: number }
  | { readonly type: "built" | "trained" }
  | { readonly type: "moved"; readonly path: readonly Hex[] }
);

/** What the events of one action amount to. Mining, holding and Scout Drones on the move are no news. */
export const deedsOf = (events: readonly GameEvent[], before: GameState, after: GameState): Deed[] => {
  const find = (id: number): Piece => after.pieces.find((piece) => piece.id === id) ?? before.pieces.find((piece) => piece.id === id)!;
  const actor = (id: number) => {
    const { owner, kind } = find(id);
    return { by: owner, piece: id, kind };
  };
  return events.flatMap((event): Deed[] => {
    switch (event.type) {
      case "attacked": {
        const target = find(event.target);
        return [{
          type: "attacked", ...actor(event.attacker), at: { q: target.q, r: target.r }, target: target.id, targetKind: target.kind,
          damage: event.hit.damage, losses: event.hit.losses, isDestroyed: !after.pieces.some(({ id }) => id === target.id), attackers: 1,
        }];
      }
      case "built":
      case "trained": {
        const made = find(event.piece);
        return [{ type: event.type, ...actor(event.piece), at: { q: made.q, r: made.r } }];
      }
      case "moved":
        return find(event.piece).kind === "scout-drone" ? []
          : [{ type: "moved", ...actor(event.piece), at: event.path.at(-1)!, path: event.path }];
      default:
        return [];
    }
  });
};

/** How much a deed matters to the player it was done to. */
const weigh = (deed: Deed) => {
  if (deed.type === "attacked") return (deed.isDestroyed ? 10_000 : 100) + deed.losses * 1000 + deed.damage;
  return { built: 3, trained: 2, moved: 1 }[deed.type];
};

/** The deeds worth a line, at most `limit` of them, in the order they happened. */
export const recapOf = (deeds: readonly Deed[], limit = 3): Deed[] => {
  const attackers = new Set(deeds.filter(({ type }) => type === "attacked").map(({ piece }) => piece));
  const told: Deed[] = [];
  for (const deed of deeds) {
    if (deed.type === "attacked") {
      // Several attacks on one target are one story.
      const earlier = told.findIndex((other) => other.type === "attacked" && other.target === deed.target);
      const first = told[earlier];
      if (first?.type === "attacked") {
        told[earlier] = { ...deed, damage: first.damage + deed.damage, losses: first.losses + deed.losses, attackers: first.attackers + 1 };
        continue;
      }
    }
    // Its attack says where it went.
    if (deed.type === "moved" && attackers.has(deed.piece)) continue;
    told.push(deed);
  }
  const kept = new Set([...told].sort((a, b) => weigh(b) - weigh(a)).slice(0, limit));
  return told.filter((deed) => kept.has(deed));
};

/** What a turn cost each piece that was attacked in it, by its id. */
export const damageOf = (deeds: readonly Deed[]): ReadonlyMap<number, number> => {
  const damage = new Map<number, number>();
  for (const deed of deeds) if (deed.type === "attacked") damage.set(deed.target, (damage.get(deed.target) ?? 0) + deed.damage);
  return damage;
};
