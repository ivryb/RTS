import {
  hasLineOfSight, hexDistance, hexKey, neighbors, pathTo, reachableHexes, sameHex, scaleHex,
  type ActionResult, type Hex, type HexKey, type ReachedHex, type StepCost, type TurnGameDefinition,
} from "../hex-core";
import { forecastAttack, inRange, isFlying, wound } from "./combat";
import { generateMap, neighborTowards, tileAt } from "./map";
import {
  BUILDING_KINDS, buildingRules, ECONOMY, pieceRules, SQUAD_MAX, STARTING_SQUADS, UNIT_KINDS, unitRules,
  type BuildingKind, type PieceKind, type UnitKind,
} from "./pieces";
import type { GameAction, GameEvent, GameState, Owner, Piece } from "./state";
import { CLIMB_COST, TERRAIN, terrainRules } from "./terrain";

export const opponentOf = (owner: Owner): Owner => (owner === 0 ? 1 : 0);
export const pieceAt = (state: GameState, hex: Hex) => state.pieces.find((piece) => sameHex(piece, hex));
export const pieceById = (state: GameState, id: number) => state.pieces.find((piece) => piece.id === id);
export const isUnit = (piece: Piece) => pieceRules(piece.kind).category === "unit";
export const piecesOf = (state: GameState, owner: Owner) => state.pieces.filter((piece) => piece.owner === owner);
/** Units of one kind across all of a player's squads. */
export const unitCount = (state: GameState, owner: Owner, kind: UnitKind) =>
  piecesOf(state, owner).reduce((total, piece) => (piece.kind === kind ? total + piece.count : total), 0);
/** A squad's HP with none of its units hurt. */
export const maxHpOf = ({ kind, count }: Piece) => count * pieceRules(kind).hp;
export const miningIncomeOf = ({ count }: Piece) => count * ECONOMY.miningIncome;

// Economy

/** Energy one building supplies, its vent included. */
export const supplyOf = (state: GameState, piece: Piece) => {
  const rules = pieceRules(piece.kind);
  if (rules.category !== "building") return 0;
  const onVent = piece.kind === "solar-array" && tileAt(state.map, piece)?.feature === "vent";
  return rules.supply + (onVent ? ECONOMY.ventSupply : 0);
};

export const energyOf = (state: GameState, owner: Owner) => {
  let used = 0;
  let supply = 0;
  for (const piece of piecesOf(state, owner)) {
    used += pieceRules(piece.kind).energy * piece.count;
    supply += supplyOf(state, piece);
  }
  return { used, supply };
};

const isMining = (state: GameState, piece: Piece) =>
  piece.mining !== undefined && (state.deposits[hexKey(piece.mining)] ?? 0) > 0;

/** Titanium the owner will receive at the start of their next turn, if nothing changes. */
export const incomeOf = (state: GameState, owner: Owner) =>
  piecesOf(state, owner).reduce((total, piece) => {
    if (piece.kind === "command-center") return total + ECONOMY.commandCenterIncome;
    return isMining(state, piece) ? total + miningIncomeOf(piece) : total;
  }, 0);

/** Why the owner cannot pay for this piece now, or undefined when they can. */
const shortage = (state: GameState, owner: Owner, kind: PieceKind) => {
  const { titanium, energy } = pieceRules(kind);
  const missing = titanium - state.titanium[owner];
  if (missing > 0) return `Needs ${missing} more titanium`;
  const { used, supply } = energyOf(state, owner);
  if (energy > 0 && used + energy > supply) return `Needs ${used + energy - supply} more energy`;
  return undefined;
};

// Movement

type Battlefield = Pick<GameState, "map" | "pieces">;

/** Whether a unit of this kind and owner could join the squad. */
const hasRoomFor = (squad: Piece, kind: PieceKind, owner: Owner) =>
  squad.kind === kind && squad.owner === owner && isUnit(squad) && squad.count < SQUAD_MAX;

/**
 * Cost of a step for this piece. Every other piece blocks, friend or enemy, on the ground or in
 * the air, as do deposits and mesas. A squad of the same kind with room can be entered to join
 * it, but not left again, so nothing passes through.
 */
export const stepCostFor = (state: Battlefield, piece: Piece): StepCost => {
  const flying = isFlying(piece.kind);
  const occupants = new Map(state.pieces.filter(({ id }) => id !== piece.id).map((other) => [hexKey(other), other]));
  return (from, to) => {
    const tile = tileAt(state.map, to);
    if (!tile || tile.feature === "deposit" || occupants.has(hexKey(from))) return Infinity;
    const occupant = occupants.get(hexKey(to));
    if (occupant && !hasRoomFor(occupant, piece.kind, piece.owner)) return Infinity;
    const { moveCost, elevation } = terrainRules(tile.terrain);
    if (moveCost === undefined) return Infinity;
    if (flying) return 1;
    return moveCost + (elevation > TERRAIN[tileAt(state.map, from)!.terrain].elevation ? CLIMB_COST : 0);
  };
};

/** Where a squad can end a move now, each with its path. A hex with a squad on it is one it can join. */
export const moveOptions = (state: Battlefield, piece: Piece): ReadonlyMap<HexKey, ReachedHex> => {
  if (piece.moves === 0) return new Map();
  const reached = new Map(reachableHexes(piece, piece.moves, stepCostFor(state, piece)));
  reached.delete(hexKey(piece));
  return reached;
};

/** How many units would cross over if one squad moved onto the other. */
export const transferSize = (from: Piece, into: Piece) => Math.min(from.count, SQUAD_MAX - into.count);

// Combat

/** Enemies the piece's weapon could hit from a hex, whether or not it has acted. */
export const targetsFrom = (state: GameState, piece: Piece, from: Hex = piece): Piece[] => {
  const { weapon } = pieceRules(piece.kind);
  if (!weapon) return [];
  const elevationAt = (hex: Hex) => {
    const tile = tileAt(state.map, hex);
    return tile ? TERRAIN[tile.terrain].elevation : 0;
  };
  return state.pieces.filter((target) => {
    if (target.owner === piece.owner || !inRange(weapon, hexDistance(from, target))) return false;
    if (isFlying(piece.kind) || isFlying(target.kind)) return true;
    const top = Math.max(elevationAt(from), elevationAt(target));
    return hasLineOfSight(from, target, (hex) => elevationAt(hex) > top);
  });
};

export const attackOptions = (state: GameState, piece: Piece) => (piece.acted ? [] : targetsFrom(state, piece));

// Scout Drones and production

export const miningOptions = (state: GameState, piece: Piece): Hex[] =>
  piece.kind === "scout-drone" && !piece.acted && !isMining(state, piece)
    ? neighbors(piece).filter((hex) => (state.deposits[hexKey(hex)] ?? 0) > 0)
    : [];

const isOpen = (state: GameState, hex: Hex) => {
  const tile = tileAt(state.map, hex);
  return tile !== undefined && terrainRules(tile.terrain).moveCost !== undefined
    && tile.feature !== "deposit" && !pieceAt(state, hex);
};

export const canBuildOn = (state: GameState, hex: Hex) =>
  isOpen(state, hex) && TERRAIN[tileAt(state.map, hex)!.terrain].buildable;

/** Why this piece cannot train that unit now, or undefined when it can. */
export const trainingBlocker = (state: GameState, piece: Piece, kind: UnitKind) => {
  if (piece.kind !== "command-center") return "Only a Command Center trains units";
  if (piece.acted) return "Already trained this turn";
  if (kind === "scout-drone"
    && unitCount(state, piece.owner, kind) >= ECONOMY.maxScoutDrones) {
    return `Limit of ${ECONOMY.maxScoutDrones} Scout Drones reached`;
  }
  return shortage(state, piece.owner, kind);
};

/** Why this piece cannot build that building now, or undefined when it can. */
export const buildingBlocker = (state: GameState, piece: Piece, kind: BuildingKind) => {
  if (piece.kind !== "scout-drone") return "Only a Scout Drone builds";
  if (piece.acted) return "Already acted this turn";
  return shortage(state, piece.owner, kind);
};

/** Open ground beside the Command Center, and squads there that the new unit can join. */
export const trainingSites = (state: GameState, piece: Piece, kind: UnitKind) => neighbors(piece).filter((hex) => {
  const occupant = pieceAt(state, hex);
  return occupant ? hasRoomFor(occupant, kind, piece.owner) : isOpen(state, hex);
});
export const buildingSites = (state: GameState, piece: Piece) => neighbors(piece).filter((hex) => canBuildOn(state, hex));

/** Whether the piece still waits for an order. A mining Scout Drone does not: it keeps working. */
export const isReady = (state: GameState, piece: Piece) => {
  if (piece.owner !== state.active || state.winner !== undefined || isMining(state, piece)) return false;
  if (isUnit(piece)) {
    return piece.moves > 0 || attackOptions(state, piece).length > 0 || miningOptions(state, piece).length > 0;
  }
  if (piece.kind === "command-center") return UNIT_KINDS.some((kind) => !trainingBlocker(state, piece, kind));
  return attackOptions(state, piece).length > 0;
};

// Actions

type Change = { readonly state: GameState; readonly events: readonly GameEvent[] };

/** Thrown inside `apply` and turned into its refusal, so handlers can check as they go. */
class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason);
};

const updatePiece = (state: GameState, id: number, change: Partial<Piece>): GameState => ({
  ...state,
  pieces: state.pieces.map((piece) => (piece.id === id ? { ...piece, ...change } : piece)),
});

const pay = (state: GameState, owner: Owner, amount: number): GameState => ({
  ...state,
  titanium: owner === 0
    ? [state.titanium[0] - amount, state.titanium[1]]
    : [state.titanium[0], state.titanium[1] - amount],
});

const addPiece = (state: GameState, kind: PieceKind, owner: Owner, { q, r }: Hex, ready: boolean, count = 1): GameState => {
  const rules = pieceRules(kind);
  const piece: Piece = {
    id: state.nextPieceId, kind, owner, q, r, count, hp: count * rules.hp,
    moves: ready && rules.category === "unit" ? rules.moves : 0,
    acted: !ready,
  };
  return { ...state, pieces: [...state.pieces, piece], nextPieceId: piece.id + 1 };
};

const attack = (state: GameState, attacker: Piece, target: Piece): Change => {
  const forecast = forecastAttack(state.map, attacker, target);
  const rules = pieceRules(attacker.kind);
  const events: GameEvent[] = [{
    type: "attacked", attacker: attacker.id, target: target.id, hit: { damage: forecast.damage, losses: forecast.losses },
    ...(forecast.counter && { counter: { damage: forecast.counter.damage, losses: forecast.counter.losses } }),
  }];
  const keepsMoving = rules.category === "unit" && rules.skirmisher;
  let next = updatePiece(state, target.id, wound(target, forecast.damage));
  next = updatePiece(next, attacker.id, {
    ...wound(attacker, forecast.counter?.damage ?? 0), acted: true, moves: keepsMoving ? attacker.moves : 0,
  });
  for (const casualty of [target, attacker]) {
    if (pieceById(next, casualty.id)!.hp === 0) events.push({ type: "destroyed", piece: casualty.id });
  }
  next = { ...next, pieces: next.pieces.filter((piece) => piece.hp > 0) };
  if (!next.pieces.some((piece) => piece.owner === target.owner && piece.kind === "command-center")) {
    next = { ...next, winner: attacker.owner };
    events.push({ type: "won", owner: attacker.owner });
  }
  return { state: next, events };
};

/** Moves as many units as fit from one squad into another. The unhurt go; the wounded stay behind if anyone does. */
const merge = (state: GameState, from: Piece, into: Piece, path: readonly Hex[], cost: number): Change => {
  const count = transferSize(from, into);
  const staying = from.count - count;
  const hp = staying === 0 ? from.hp : Math.min(count * pieceRules(from.kind).hp, from.hp - staying);
  // The joined squad can do no more this turn than either part still could.
  const joined = updatePiece(state, into.id, {
    count: into.count + count, hp: into.hp + hp, moves: Math.min(into.moves, from.moves - cost), acted: into.acted || from.acted,
  });
  return {
    state: staying === 0
      ? { ...joined, pieces: joined.pieces.filter(({ id }) => id !== from.id) }
      : updatePiece(joined, from.id, { count: staying, hp: from.hp - hp }),
    events: [{ type: "merged", piece: from.id, into: into.id, count, path }],
  };
};

const startTurn = (state: GameState, owner: Owner, turn: number): Change => {
  const mined: GameEvent[] = [];
  const deposits = { ...state.deposits };
  let earned = 0;
  const pieces = state.pieces.map((piece): Piece => {
    if (piece.owner !== owner) return piece;
    const rules = pieceRules(piece.kind);
    const { mining, ...rested } = { ...piece, acted: false, moves: rules.category === "unit" ? rules.moves : 0 };
    if (piece.kind === "command-center") earned += ECONOMY.commandCenterIncome;
    if (!mining) return rested;
    const left = deposits[hexKey(mining)] ?? 0;
    const amount = Math.min(miningIncomeOf(piece), left);
    if (amount > 0) {
      deposits[hexKey(mining)] = left - amount;
      earned += amount;
      mined.push({ type: "mined", piece: piece.id, deposit: mining, amount });
    }
    return left > amount ? { ...rested, mining } : rested;
  });
  return {
    state: pay({ ...state, active: owner, turn, pieces, deposits }, owner, -earned),
    events: [{ type: "turn-started", owner, turn, income: earned }, ...mined],
  };
};

const endTurn = (state: GameState): Change => {
  let next = state;
  const events: GameEvent[] = [];
  // Turrets left idle fire on their own, so guarding a base is never a chore.
  for (const { id, kind } of piecesOf(state, state.active)) {
    if (kind !== "turret") continue;
    const turret = pieceById(next, id)!;
    const [weakest] = attackOptions(next, turret).sort((a, b) => a.hp - b.hp);
    if (!weakest) continue;
    const shot = attack(next, turret, weakest);
    next = shot.state;
    events.push(...shot.events);
    if (next.winner !== undefined) return { state: next, events };
  }
  const following = opponentOf(state.active);
  const started = startTurn(next, following, following === 0 ? state.turn + 1 : state.turn);
  return { state: started.state, events: [...events, ...started.events] };
};

const isHex = (value: unknown): value is Hex =>
  typeof value === "object" && value !== null && Number.isInteger((value as Hex).q) && Number.isInteger((value as Hex).r);

const perform = (state: GameState, action: GameAction): Change => {
  if (state.winner !== undefined) return refuse("The match is over");
  if (!action || typeof action !== "object") return refuse("Invalid action");
  if (action.type === "end-turn") return endTurn(state);
  const piece = pieceById(state, action.piece) ?? refuse("That piece no longer exists");
  if (piece.owner !== state.active) return refuse("That piece belongs to the other player");
  switch (action.type) {
    case "move": {
      if (!isHex(action.to)) return refuse("Invalid destination");
      const reached = moveOptions(state, piece).get(hexKey(action.to)) ?? refuse("Out of reach");
      const occupant = pieceAt(state, reached.hex);
      if (occupant) return merge(state, piece, occupant, pathTo(reached), reached.cost);
      const { q, r } = reached.hex;
      return {
        state: updatePiece(state, piece.id, { q, r, moves: piece.moves - reached.cost, mining: undefined }),
        events: [{ type: "moved", piece: piece.id, path: pathTo(reached) }],
      };
    }
    case "attack": {
      const target = attackOptions(state, piece).find(({ id }) => id === action.target) ?? refuse("No clear shot at that target");
      return attack(state, piece, target);
    }
    case "mine": {
      if (!isHex(action.deposit)) return refuse("Invalid deposit");
      const deposit = miningOptions(state, piece).find((hex) => sameHex(hex, action.deposit)) ?? refuse("No titanium in reach there");
      return {
        state: updatePiece(state, piece.id, { mining: deposit, acted: true, moves: 0 }),
        events: [{ type: "mining", piece: piece.id, deposit }],
      };
    }
    case "build": {
      if (!BUILDING_KINDS.includes(action.kind)) return refuse("Unknown building");
      if (!isHex(action.at)) return refuse("Invalid build site");
      const blocker = buildingBlocker(state, piece, action.kind);
      if (blocker) return refuse(blocker);
      const site = buildingSites(state, piece).find((hex) => sameHex(hex, action.at)) ?? refuse("Cannot build there");
      const paid = pay(state, piece.owner, buildingRules(action.kind).titanium);
      return {
        state: addPiece(updatePiece(paid, piece.id, { acted: true, moves: 0, mining: undefined }), action.kind, piece.owner, site, false),
        events: [{ type: "built", piece: state.nextPieceId, by: piece.id }],
      };
    }
    case "train": {
      if (!UNIT_KINDS.includes(action.kind)) return refuse("Unknown unit");
      if (!isHex(action.at)) return refuse("Invalid training site");
      const blocker = trainingBlocker(state, piece, action.kind);
      if (blocker) return refuse(blocker);
      const site = trainingSites(state, piece, action.kind).find((hex) => sameHex(hex, action.at)) ?? refuse("No room there");
      const { titanium, hp } = unitRules(action.kind);
      const paid = updatePiece(pay(state, piece.owner, titanium), piece.id, { acted: true });
      const squad = pieceAt(state, site);
      if (squad) {
        return {
          state: updatePiece(paid, squad.id, { count: squad.count + 1, hp: squad.hp + hp }),
          events: [{ type: "reinforced", piece: squad.id, by: piece.id }],
        };
      }
      return {
        state: addPiece(paid, action.kind, piece.owner, site, false),
        events: [{ type: "trained", piece: state.nextPieceId, by: piece.id }],
      };
    }
    case "hold": {
      const rules = pieceRules(piece.kind);
      if (rules.category !== "unit") return refuse("Only units hold");
      if (piece.moves === 0 && piece.acted) return refuse("Already done this turn");
      const rested = piece.moves === rules.moves && !piece.acted;
      const hp = rested ? Math.min(maxHpOf(piece), piece.hp + ECONOMY.holdRepair) : piece.hp;
      return {
        state: updatePiece(state, piece.id, { hp, moves: 0, acted: true }),
        events: [{ type: "held", piece: piece.id, repaired: hp - piece.hp }],
      };
    }
    default:
      return refuse("Unknown action");
  }
};

const legalActions = (state: GameState): GameAction[] => {
  if (state.winner !== undefined) return [];
  const actions: GameAction[] = [{ type: "end-turn" }];
  for (const piece of piecesOf(state, state.active)) {
    const { id } = piece;
    for (const { hex } of moveOptions(state, piece).values()) actions.push({ type: "move", piece: id, to: hex });
    for (const target of attackOptions(state, piece)) actions.push({ type: "attack", piece: id, target: target.id });
    for (const deposit of miningOptions(state, piece)) actions.push({ type: "mine", piece: id, deposit });
    for (const kind of UNIT_KINDS) {
      if (trainingBlocker(state, piece, kind)) continue;
      for (const at of trainingSites(state, piece, kind)) actions.push({ type: "train", piece: id, kind, at });
    }
    for (const kind of BUILDING_KINDS) {
      if (buildingBlocker(state, piece, kind)) continue;
      for (const at of buildingSites(state, piece)) actions.push({ type: "build", piece: id, kind, at });
    }
    if (isUnit(piece) && (piece.moves > 0 || !piece.acted)) actions.push({ type: "hold", piece: id });
  }
  return actions;
};

export interface MatchSetup {
  readonly seed: number;
}

const createMatch = ({ seed }: MatchSetup): GameState => {
  const map = generateMap(seed);
  const deposits = Object.fromEntries(Object.values(map.tiles)
    .filter((tile) => tile.feature === "deposit")
    .map((tile) => [hexKey(tile), ECONOMY.depositTitanium]));
  let state: GameState = {
    map, deposits, turn: 1, active: 0, pieces: [], nextPieceId: 1,
    titanium: [ECONOMY.startingTitanium, ECONOMY.startingTitanium],
  };
  const [home] = map.bases;
  const front = neighborTowards(home, map.bases[1]);
  // The two hexes beside the front one, so the row towards the enemy starts open.
  const flanks = neighbors(home).filter((hex) => hexDistance(hex, front) === 1);
  for (const owner of [0, 1] as const) {
    // The second player's side is the first's turned half a circle, like the map.
    const side = (hex: Hex) => (owner === 0 ? hex : scaleHex(hex, -1));
    state = addPiece(state, "command-center", owner, side(home), true);
    state = addPiece(state, "ghostrunner", owner, side(flanks[0]!), true, STARTING_SQUADS.ghostrunner);
    state = addPiece(state, "scout-drone", owner, side(flanks[1]!), true, STARTING_SQUADS["scout-drone"]);
  }
  return state;
};

export const hexSkirmish: TurnGameDefinition<MatchSetup, GameState, GameAction, GameEvent> = {
  create: createMatch,
  seatToMove: (state) => (state.winner === undefined ? state.active : undefined),
  legalActions,
  apply: (state, action): ActionResult<GameState, GameEvent> => {
    try {
      return { ok: true, ...perform(state, action) };
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, reason: error.message };
      throw error;
    }
  },
};
