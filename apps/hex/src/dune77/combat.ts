import { hexDistance, type Hex } from "../hex-core";
import { tileAt, type HexMap } from "./map";
import { pieceRules, type PieceKind, type Weapon } from "./pieces";
import type { Hit, Piece } from "./state";
import { HIGH_GROUND, TERRAIN } from "./terrain";

export interface DamageModifier {
  readonly label: string;
  /** Multiplies the weapon's damage. */
  readonly factor: number;
}

/** The exact outcome of an attack. Combat has no luck, so the preview and the result are the same numbers. */
export interface CombatForecast extends Hit {
  readonly modifiers: readonly DamageModifier[];
  readonly targetHp: number;
  /** The survivors' answer to a melee attack, at half strength. */
  readonly counter?: Hit & { readonly attackerHp: number };
}

const COUNTER_SHARE = 0.5;

export const isFlying = (kind: PieceKind) => {
  const rules = pieceRules(kind);
  return rules.category === "unit" && rules.flying;
};

export const inRange = ({ minRange, maxRange }: Weapon, distance: number) =>
  distance >= minRange && distance <= maxRange;

/** A piece after damage: the squad loses a unit each time its HP no longer fills one. */
export const wound = (piece: Piece, damage: number): Piece => {
  if (damage <= 0) return piece;
  const hp = Math.max(0, piece.hp - damage);
  return { ...piece, hp, count: Math.min(piece.count, Math.ceil(hp / pieceRules(piece.kind).hp)) };
};

const strike = (map: HexMap, weapon: Weapon, attacker: Piece, from: Hex, target: Piece, at: Hex, share = 1) => {
  const modifiers: DamageModifier[] = [];
  const { armor } = pieceRules(target.kind);
  const versus = weapon.versus[armor];
  const armorName = armor === "structure" ? "buildings" : armor === "light" ? "light units" : "armor";
  if (versus !== 1) modifiers.push({ label: `${versus > 1 ? "Strong" : "Weak"} against ${armorName}`, factor: versus });
  if (!isFlying(attacker.kind) && !isFlying(target.kind)) {
    const climb = TERRAIN[tileAt(map, from)!.terrain].elevation - TERRAIN[tileAt(map, at)!.terrain].elevation;
    if (climb > 0) modifiers.push({ label: "High ground", factor: 1 + HIGH_GROUND });
    if (climb < 0) modifiers.push({ label: "Attacking uphill", factor: 1 - HIGH_GROUND });
  }
  if (!isFlying(target.kind)) {
    const { cover } = TERRAIN[tileAt(map, at)!.terrain];
    if (cover > 0) modifiers.push({ label: "Target in cover", factor: 1 - cover });
  }
  const damage = Math.round(modifiers.reduce((total, { factor }) => total * factor, weapon.damage * attacker.count * share));
  return { damage, modifiers };
};

/** What happens when `attacker` attacks from `from`. Range and sight are the caller's business. */
export const forecastAttack = (map: HexMap, attacker: Piece, target: Piece, from: Hex = attacker): CombatForecast => {
  const weapon = pieceRules(attacker.kind).weapon;
  if (!weapon) throw new Error(`${attacker.kind} has no weapon`);
  const attack = strike(map, weapon, attacker, from, target, target);
  const left = wound(target, attack.damage);
  const outcome = { ...attack, losses: target.count - left.count, targetHp: left.hp };
  const answer = pieceRules(target.kind).weapon;
  if (weapon.maxRange > 1 || left.hp === 0 || !answer || !inRange(answer, hexDistance(from, target))) return outcome;
  const { damage } = strike(map, answer, left, target, attacker, from, COUNTER_SHARE);
  const standing = wound(attacker, damage);
  return { ...outcome, counter: { damage, losses: attacker.count - standing.count, attackerHp: standing.hp } };
};
