import {
  hexDistance, hexesWithin, hexKey, hexRing, neighbors, reachableHexes, sameHex, type Hex, type HexKey, type ReachedHex,
} from "../hex-core";
import { forecastAttack, isFlying } from "./combat";
import { neighborTowards, tileAt, type HexMap } from "./map";
import { ECONOMY, pieceRules, type BuildingKind, type PieceKind, type UnitKind } from "./pieces";
import {
  buildingBlocker, buildingSites, canBuildOn, energyOf, isUnit, maxHpOf, miningOptions, moveOptions, opponentOf, pieceAt,
  piecesOf, stepCostFor, targetsFrom, trainingBlocker, trainingSites, unitCount,
} from "./rules";
import type { GameAction, GameState, Piece } from "./state";
import { TERRAIN } from "./terrain";

/** Enemies this close to a Command Center pull the army back to defend it. */
const ALARM_DISTANCE = 4;
/** The army marches once it is worth this much titanium and outweighs what guards its goal, so units do not trickle in one by one. */
const MARCH_VALUE = 300;
/** A second Command Center comes once an army worth this much can hold the ground for it. */
const EXPAND_VALUE = 180;
const MAX_CENTERS = 4;
/** Titanium kept for units when spending on a third Command Center. */
const RESERVE = 100;
const MIDDLE: Hex = { q: 0, r: 0 };
const SPARE_ENERGY = 2;
const COMMAND_CENTER_VALUE = 700;

/** Drones that mine for one Command Center; one more squad builds. */
const MINERS_PER_CENTER = 3;
/** Titanium the army should hold in each kind of fighter, as shares: a melee front with guns behind it. */
const ARMY_MIX = { ghostrunner: 4, hornet: 3, behemoth: 3 } as const;
const FIGHTER_KINDS = ["ghostrunner", "hornet", "behemoth"] as const;
/** Beside its Command Center a squad waits for this many units before it leaves. */
const FORMED_SIZE: Partial<Record<PieceKind, number>> = { ghostrunner: 4, hornet: 3, behemoth: 2 };
/** Ranged squads this close to an armed enemy stay behind the melee ones. */
const SCREEN_DISTANCE = 6;

const unitWorth = ({ kind }: Piece) => (kind === "command-center" ? COMMAND_CENTER_VALUE : pieceRules(kind).titanium);
const worth = (piece: Piece) => unitWorth(piece) * piece.count;

const centersOf = (state: GameState) => piecesOf(state, state.active).filter(({ kind }) => kind === "command-center");

const isFighter = (piece: Piece) => isUnit(piece) && pieceRules(piece.kind).weapon !== undefined;
const isMelee = ({ kind }: Piece) => pieceRules(kind).weapon?.maxRange === 1;

/** Open hexes in reach, leaving out squads to join. */
const standOptions = (state: GameState, piece: Piece): Hex[] =>
  [...moveOptions(state, piece).values()].map(({ hex }) => hex).filter((hex) => !pieceAt(state, hex));

const totalWorth = (pieces: readonly Piece[]) => pieces.reduce((total, piece) => total + worth(piece), 0);

const travelCache = new WeakMap<HexMap, Map<string, ReadonlyMap<HexKey, ReachedHex>>>();

/**
 * Travel cost to `goal` from every hex, ignoring pieces, which will have moved by then. That leaves
 * only the map to depend on, and the same few goals come up all match, so results are kept.
 */
const travelCosts = (state: GameState, traveller: Piece, goal: Hex): ReadonlyMap<HexKey, ReachedHex> => {
  const known = travelCache.get(state.map) ?? new Map<string, ReadonlyMap<HexKey, ReachedHex>>();
  travelCache.set(state.map, known);
  const key = `${isFlying(traveller.kind) ? "air" : "ground"} ${hexKey(goal)}`;
  const costs = known.get(key) ?? reachableHexes(goal, Infinity, stepCostFor({ ...state, pieces: [] }, traveller));
  known.set(key, costs);
  return costs;
};

const nearest = <T extends Hex>(from: Hex, items: readonly T[]): T | undefined =>
  items.reduce<T | undefined>((best, item) =>
    (!best || hexDistance(from, item) < hexDistance(from, best) ? item : best), undefined);

/** The best attack a fighter can make this turn, from where it stands or after a move. */
const bestAttack = (state: GameState, piece: Piece): { score: number; action: GameAction } | undefined => {
  if (piece.acted) return undefined;
  let best: { score: number; action: GameAction } | undefined;
  const consider = (from: Hex) => {
    const { terrain } = tileAt(state.map, from)!;
    const position = isFlying(piece.kind) ? 0 : TERRAIN[terrain].cover * 10 + TERRAIN[terrain].elevation * 3;
    for (const target of targetsFrom(state, piece, from)) {
      const { damage, losses, counter } = forecastAttack(state.map, piece, target, from);
      const dealt = (Math.min(damage, target.hp) / pieceRules(target.kind).hp + losses * 0.6) * unitWorth(target);
      const suffered = counter ? (counter.damage / pieceRules(piece.kind).hp + counter.losses) * 0.6 * unitWorth(piece) : 0;
      const score = dealt - suffered + position + hexDistance(from, target) * 3;
      if (score <= 0 || (best && score <= best.score)) continue;
      best = {
        score,
        action: sameHex(from, piece)
          ? { type: "attack", piece: piece.id, target: target.id }
          : { type: "move", piece: piece.id, to: from },
      };
    }
  };
  // The current hex goes first and wins ties, so a unit that has moved into place then fires.
  consider(piece);
  for (const hex of standOptions(state, piece)) consider(hex);
  return best;
};

/** A move that brings the piece closer to `goal`, or undefined when none does. */
const approach = (state: GameState, piece: Piece, goal: Hex, mayStand: (hex: Hex) => boolean = () => true): GameAction | undefined => {
  const costs = travelCosts(state, piece, goal);
  const here = costs.get(hexKey(piece))?.cost ?? Infinity;
  // Ties go towards the middle of the board, not to a compass direction, which would favour one seat.
  const effort = (hex: Hex) => (costs.get(hexKey(hex))?.cost ?? Infinity) + hexDistance(hex, MIDDLE) / 100;
  const [to] = standOptions(state, piece)
    .filter((hex) => (costs.get(hexKey(hex))?.cost ?? Infinity) < here && mayStand(hex))
    .sort((a, b) => effort(a) - effort(b));
  return to && { type: "move", piece: piece.id, to };
};

const fight = (state: GameState, fighters: readonly Piece[]): GameAction | undefined => {
  let best: ReturnType<typeof bestAttack>;
  for (const piece of fighters) {
    const attack = bestAttack(state, piece);
    if (attack && (!best || attack.score > best.score)) best = attack;
  }
  return best?.action;
};

/** Merges a squad into the largest one of its kind in reach, or tops that one up. */
const regroup = (state: GameState, fighters: readonly Piece[]): GameAction | undefined => {
  for (const piece of fighters) {
    const [largest] = [...moveOptions(state, piece).values()].flatMap(({ hex }) => pieceAt(state, hex) ?? [])
      .filter((squad) => squad.count >= piece.count)
      .sort((a, b) => b.count - a.count);
    if (largest) return { type: "move", piece: piece.id, to: { q: largest.q, r: largest.r } };
  }
  return undefined;
};

/** Enemy fighters close to one of the active player's Command Centers. */
const threatsTo = (state: GameState) => {
  const centers = centersOf(state);
  return piecesOf(state, opponentOf(state.active)).filter((enemy) =>
    isFighter(enemy) && centers.some((center) => hexDistance(center, enemy) <= ALARM_DISTANCE));
};

/** Whether a squad beside its Command Center waits for more units, which it does only in peace. */
const isForming = (state: GameState, piece: Piece) =>
  piece.count < (FORMED_SIZE[piece.kind] ?? 0)
  && centersOf(state).some((center) => hexDistance(center, piece) === 1) && threatsTo(state).length === 0;

const march = (state: GameState, army: readonly Piece[]): GameAction | undefined => {
  const isRested = (piece: Piece) => {
    const rules = pieceRules(piece.kind);
    return rules.category === "unit" && !piece.acted && piece.moves === rules.moves;
  };
  // Twice the enemy's strength needs no more waiting.
  const isDominant = totalWorth(army) >= Math.max(MARCH_VALUE, 2 * totalWorth(piecesOf(state, opponentOf(state.active)).filter(isFighter)));
  // Melee squads move first, so the others know what they have to stay behind.
  const fighters = [...army].sort((a, b) => Number(isMelee(b)) - Number(isMelee(a)));
  const threats = threatsTo(state);
  const enemies = piecesOf(state, opponentOf(state.active));
  const targets = enemies.filter(({ kind }) => kind === "command-center");
  const rally = gatheringPoint(state);
  const { used, supply } = energyOf(state, state.active);
  const isMinedOut = Object.values(state.deposits).every((left) => left === 0);
  for (const piece of fighters) {
    if (piece.moves === 0) continue;
    const threat = nearest(piece, threats);
    const target = nearest(piece, targets)!;
    const guards = enemies.filter((enemy) => pieceRules(enemy.kind).weapon && hexDistance(enemy, target) <= ALARM_DISTANCE);
    // Only units at the front count, so reinforcements form the next wave instead of trailing this one.
    const wave = fighters.filter((other) => hexDistance(other, target) <= hexDistance(rally, target) + 3);
    // An army without the energy or titanium to grow gains nothing by waiting, and a unit most of
    // the way there would only be shot in the back.
    const marching = totalWorth(wave) >= Math.max(MARCH_VALUE, totalWorth(guards))
      || isDominant
      || ((used >= supply - 1 || isMinedOut) && wave.length === fighters.length)
      || hexDistance(piece, target) < hexDistance(piece, rally);
    // Until the army is ready it gathers in front of the expansion, which is worth holding anyway.
    const goal = threat ?? (marching ? target : rally);
    if (goal === rally && hexDistance(piece, goal) <= 2) {
      if (piece.hp < maxHpOf(piece) && isRested(piece)) return { type: "hold", piece: piece.id };
      continue;
    }
    const front = nearest(goal, wave.filter(isMelee));
    const isExposed = !isMelee(piece) && front
      && enemies.some((enemy) => pieceRules(enemy.kind).weapon && hexDistance(enemy, piece) <= SCREEN_DISTANCE);
    const step = approach(state, piece, goal, (hex) => !isExposed || hexDistance(hex, goal) >= hexDistance(front, goal));
    if (step) return step;
  }
  return undefined;
};

/** The hex two steps from the expansion towards the enemy. */
const gatheringPoint = (state: GameState): Hex => {
  const enemyBase = state.map.bases[opponentOf(state.active)];
  const expansion = state.map.expansions[state.active];
  return neighborTowards(neighborTowards(expansion, enemyBase), enemyBase);
};

/** Sends a scout to the site with the lowest effort and builds there, given what makes each harder or easier to choose. */
const build = (
  state: GameState, scout: Piece, kind: BuildingKind, sites: readonly Hex[], bias: (site: Hex) => number,
): GameAction | undefined => {
  if (buildingBlocker(state, scout, kind)) return undefined;
  const costs = reachableHexes(scout, Infinity, stepCostFor(state, scout));
  const effort = (site: Hex) => bias(site) + Math.min(...neighbors(site).map((hex) => costs.get(hexKey(hex))?.cost ?? Infinity));
  const [best] = sites.filter((site) => canBuildOn(state, site))
    .map((site) => ({ site, effort: effort(site) }))
    .sort((a, b) => a.effort - b.effort);
  if (!best || best.effort === Infinity) return undefined;
  return buildingSites(state, scout).some((hex) => sameHex(hex, best.site))
    ? { type: "build", piece: scout.id, kind, at: best.site }
    : approach(state, scout, best.site);
};

/** Building ground around a Command Center. Right beside it a building would take the room new units need. */
const outskirts = (center: Hex) => [...hexRing(center, 2), ...hexRing(center, 3)];

/** Whether everything else waits for the Command Center at the expansion. */
const isSavingToExpand = (state: GameState) =>
  centersOf(state).length === 1 && totalWorth(piecesOf(state, state.active).filter(isFighter)) >= EXPAND_VALUE && threatsTo(state).length === 0
  && unitCount(state, state.active, "scout-drone") >= MINERS_PER_CENTER;

/** Where the next Command Center goes: the home expansion first, then with titanium to spare, open deposits. */
const nextExpansion = (state: GameState): Hex | undefined => {
  if (isSavingToExpand(state)) return state.map.expansions[state.active];
  const count = centersOf(state).length;
  if (count < 2 || count >= MAX_CENTERS || threatsTo(state).length > 0
    || state.titanium[state.active] < pieceRules("command-center").titanium + RESERVE) return undefined;
  const centers = state.pieces.filter(({ kind }) => kind === "command-center");
  const unclaimed = Object.values(state.map.tiles).filter((tile) => tile.feature === "deposit" && state.deposits[hexKey(tile)]
    && centers.every((center) => hexDistance(center, tile) > ALARM_DISTANCE));
  return nearest(state.map.expansions[state.active], unclaimed);
};

const commandScouts = (state: GameState): GameAction | undefined => {
  const mine = piecesOf(state, state.active);
  const scouts = mine.filter(({ kind }) => kind === "scout-drone");
  const energy = energyOf(state, state.active);
  // Idle squads build first, then the smallest, so mining suffers least.
  const [builder] = [...scouts].sort((a, b) => Number(a.mining !== undefined) - Number(b.mining !== undefined) || a.count - b.count);
  if (builder && scouts.length > 1 && energy.supply - energy.used < SPARE_ENERGY) {
    const action = build(state, builder, "solar-array", centersOf(state).flatMap(outskirts),
      (site) => (tileAt(state.map, site)?.feature === "vent" ? -4 : 0));
    if (action) return action;
  }
  const expansion = nextExpansion(state);
  if (expansion && builder) {
    const action = build(state, builder, "command-center", hexesWithin(expansion, 2),
      (site) => hexDistance(site, expansion) * 10);
    if (action) return action;
  } else if (builder && centersOf(state).length > 1 && state.titanium[state.active] > 160) {
    const enemyBase = state.map.bases[opponentOf(state.active)];
    // One each: more would tie up the energy the army needs to ever break through.
    const exposed = centersOf(state).find((center) =>
      !mine.some((piece) => piece.kind === "turret" && hexDistance(piece, center) <= 3));
    const action = exposed && build(state, builder, "turret", outskirts(exposed), (site) => hexDistance(site, enemyBase));
    if (action) return action;
  }
  // Beyond a crew for each Command Center and a builder, loose drones join a crew that already mines.
  if (scouts.length > centersOf(state).length + 1) {
    const joining = regroup(state, scouts.filter((scout) => !scout.mining && !scout.acted));
    if (joining) return joining;
  }
  const live = Object.values(state.map.tiles).filter((tile) => tile.feature === "deposit" && state.deposits[hexKey(tile)]);
  for (const scout of scouts) {
    if (scout.mining || scout.acted) continue;
    const [deposit] = miningOptions(state, scout);
    if (deposit) return { type: "mine", piece: scout.id, deposit };
    if (scout.moves === 0) continue;
    if (live.length === 0) continue;
    const costs = reachableHexes(scout, Infinity, stepCostFor(state, scout));
    const options = live.flatMap((tile) => {
      const travel = Math.min(...neighbors(tile).map((hex) => costs.get(hexKey(hex))?.cost ?? Infinity));
      const crowd = scouts.filter((other) => other.mining && sameHex(other.mining, tile))
        .reduce((total, { count }) => total + count, 0);
      return travel === Infinity ? [] : [{ tile, effort: travel + crowd * 2 }];
    }).sort((a, b) => a.effort - b.effort);
    const step = options[0] && approach(state, scout, options[0].tile);
    if (step) return step;
  }
  return undefined;
};

const train = (state: GameState): GameAction | undefined => {
  const { active } = state;
  const mine = piecesOf(state, active);
  const enemyBase = state.map.bases[opponentOf(active)];
  const spare = state.titanium[active] - (isSavingToExpand(state) ? pieceRules("command-center").titanium : 0);
  const share = (kind: (typeof FIGHTER_KINDS)[number]) => (unitCount(state, active, kind) * pieceRules(kind).titanium) / ARMY_MIX[kind];
  // The fighter the army is shortest of comes first. Rich enough to buy anything, it stops saving for its first choice.
  const fighters = [...FIGHTER_KINDS].sort((a, b) => share(a) - share(b));
  const choices: UnitKind[] = spare > 200 ? fighters : fighters.slice(0, 1);
  const crews = mine.filter(({ kind }) => kind === "scout-drone");
  const crew = Math.min(ECONOMY.maxScoutDrones, centersOf(state).length * MINERS_PER_CENTER + 1);
  const drones = unitCount(state, active, "scout-drone");
  if (drones < crew && (drones < MINERS_PER_CENTER || totalWorth(mine.filter(isFighter)) >= drones * 45)) choices.unshift("scout-drone");
  /** Squads grow in place, except that the second crew stands apart: one mines while the other builds. */
  const siteFor = (center: Piece, kind: UnitKind) => {
    const sites = trainingSites(state, center, kind);
    const [squad] = sites.flatMap((hex) => pieceAt(state, hex) ?? [])
      .filter(({ count }) => kind !== "scout-drone" || (crews.length > 1 && count < MINERS_PER_CENTER))
      .sort((a, b) => b.count - a.count);
    return squad ? { q: squad.q, r: squad.r } : nearest(enemyBase, sites.filter((hex) => !pieceAt(state, hex)));
  };
  for (const center of mine) {
    if (center.kind !== "command-center") continue;
    const kind = choices.find((choice) => pieceRules(choice).titanium <= spare && !trainingBlocker(state, center, choice));
    const at = kind && siteFor(center, kind);
    if (kind && at) return { type: "train", piece: center.id, kind, at };
  }
  return undefined;
};

/**
 * Chooses the active player's next action from the state alone, one small decision at a time.
 * Every action it returns uses up movement, an action or titanium, so a turn always ends.
 */
export const chooseAction = (state: GameState): GameAction => {
  const armed = piecesOf(state, state.active)
    .filter((piece) => pieceRules(piece.kind).weapon !== undefined && !isForming(state, piece));
  const army = armed.filter(isFighter);
  return fight(state, armed)
    ?? commandScouts(state)
    ?? train(state)
    ?? regroup(state, army)
    ?? march(state, army)
    ?? { type: "end-turn" };
};
