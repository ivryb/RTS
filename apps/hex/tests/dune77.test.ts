import { describe, expect, test } from "bun:test";
import {
  addHex, hexDistance, hexKey, LocalTurnSession, neighbors, reachableHexes, scaleHex, type Hex, type HexKey,
} from "../src/hex-core";
import { chooseAction } from "../src/dune77/ai";
import { forecastAttack } from "../src/dune77/combat";
import { generateMap, tileAt, type Tile } from "../src/dune77/map";
import { ECONOMY, pieceRules, SQUAD_MAX, type PieceKind } from "../src/dune77/pieces";
import {
  attackOptions, energyOf, hexSkirmish, incomeOf, isReady, isUnit, maxHpOf, moveOptions, pieceAt, pieceById, stepCostFor, targetsFrom,
  trainingBlocker, trainingSites,
} from "../src/dune77/rules";
import type { GameAction, GameState, Owner, Piece } from "../src/dune77/state";
import { TERRAIN } from "../src/dune77/terrain";

const at = (q: number, r: number): Hex => ({ q, r });

interface Placement extends Partial<Omit<Piece, "id">> {
  kind: PieceKind;
  q: number;
  r: number;
}

/** A flat sand board with a Command Center in each far corner and only the given pieces and tiles. */
const board = (placements: Placement[], tiles: Tile[] = [], change: Partial<GameState> = {}): GameState => {
  const base = hexSkirmish.create({ seed: 1 });
  const flat = Object.values(base.map.tiles).map((tile): Tile => ({ q: tile.q, r: tile.r, terrain: "sand" }));
  const pieces = [
    { kind: "command-center" as const, ...base.map.bases[0], owner: 0 as Owner },
    { kind: "command-center" as const, ...base.map.bases[1], owner: 1 as Owner },
    ...placements,
  ].map((placement, index): Piece => {
    const rules = pieceRules(placement.kind);
    const count = placement.count ?? 1;
    return {
      id: index + 1, owner: 0, count, hp: count * rules.hp, moves: rules.category === "unit" ? rules.moves : 0, acted: false, ...placement,
    };
  });
  return {
    ...base,
    map: { ...base.map, tiles: Object.fromEntries([...flat, ...tiles].map((tile) => [hexKey(tile), tile])) },
    pieces,
    deposits: Object.fromEntries(tiles.filter((tile) => tile.feature === "deposit").map((tile) => [hexKey(tile), ECONOMY.depositTitanium])),
    nextPieceId: pieces.length + 1,
    ...change,
  };
};

const play = (state: GameState, ...actions: GameAction[]) => actions.reduce((current, action) => {
  const result = hexSkirmish.apply(current, action);
  if (!result.ok) throw new Error(`${action.type}: ${result.reason}`);
  return result.state;
}, state);

const refusal = (state: GameState, action: GameAction) => {
  const result = hexSkirmish.apply(state, action);
  return result.ok ? undefined : result.reason;
};

const hpOf = (kind: PieceKind) => pieceRules(kind).hp;
const costOf = (kind: PieceKind) => pieceRules(kind).titanium;
const attackOf = (kind: PieceKind) => pieceRules(kind).weapon!.damage;

const endTurn: GameAction = { type: "end-turn" };
// The first placement: ids 1 and 2 are the Command Centers.
const FIRST = 3;
const SECOND = 4;

describe("map", () => {
  const seeds = Array.from({ length: 60 }, (_, index) => index + 1);

  test("every seed gives a mirrored board with 10 deposits and 8 vents", () => {
    for (const seed of seeds) {
      const map = generateMap(seed);
      const tiles = Object.values(map.tiles);
      expect(tiles).toHaveLength(331);
      for (const tile of tiles) {
        const twin = tileAt(map, scaleHex(tile, -1))!;
        expect([twin.terrain, twin.feature]).toEqual([tile.terrain, tile.feature]);
      }
      expect(tiles.filter((tile) => tile.feature === "deposit")).toHaveLength(10);
      expect(tiles.filter((tile) => tile.feature === "vent")).toHaveLength(8);
      for (const kind of Object.keys(TERRAIN)) expect(tiles.some((tile) => tile.terrain === kind)).toBe(true);
    }
  });

  test("every seed gives both players a home and an expansion with a deposit, a vent and room to build", () => {
    for (const seed of seeds) {
      const map = generateMap(seed);
      const near = (center: Hex, radius: number, matches: (tile: Tile) => boolean) =>
        Object.values(map.tiles).filter((tile) => hexDistance(tile, center) <= radius && matches(tile)).length;
      for (const owner of [0, 1] as const) {
        const [home, expansion] = [map.bases[owner], map.expansions[owner]];
        expect(hexDistance(home, map.bases[owner === 0 ? 1 : 0])).toBe(18);
        expect(hexDistance(home, expansion)).toBeGreaterThanOrEqual(5);
        expect(hexDistance(home, expansion)).toBeLessThanOrEqual(7);
        for (const site of [home, expansion]) {
          expect(near(site, 2, (tile) => tile.feature === "deposit")).toBe(1);
          expect(near(site, 2, (tile) => tile.feature === "vent")).toBe(1);
          expect([site, ...neighbors(site)].every((hex) => tileAt(map, hex)?.terrain === "sand")).toBe(true);
        }
        // High ground within reach of the expansion for Turrets.
        expect(near(expansion, 4, (tile) => tile.terrain === "plateau")).toBeGreaterThanOrEqual(3);
      }
      const contested = Object.values(map.tiles).filter((tile) => tile.feature === "deposit"
        && [...map.bases, ...map.expansions].every((site) => hexDistance(tile, site) > 2));
      expect(contested.filter(({ r }) => r <= -5)).toHaveLength(2);
      expect(contested.filter(({ r }) => Math.abs(r) <= 3)).toHaveLength(2);
      expect(contested.filter(({ r }) => r >= 5)).toHaveLength(2);
    }
  });

  test("the top, middle and bottom lanes each lead from base to base alone, and no open hex is walled in", () => {
    const lanes = [(r: number) => r <= -5, (r: number) => Math.abs(r) <= 3, (r: number) => r >= 5];
    for (const seed of seeds) {
      const state = hexSkirmish.create({ seed });
      const { bases, tiles } = state.map;
      const stepCost = stepCostFor({ ...state, pieces: [] }, state.pieces.find(({ kind }) => kind === "ghostrunner")!);
      const reached = reachableHexes(bases[0], Infinity, stepCost);
      expect(Object.values(tiles).every((tile) =>
        tile.terrain === "mesa" || tile.feature === "deposit" || reached.has(hexKey(tile)))).toBe(true);
      for (const isInLane of lanes) {
        const through = reachableHexes(bases[0], Infinity, (from, to) =>
          (Math.abs(to.q + to.r / 2) <= 0.5 && !isInLane(to.r) ? Infinity : stepCost(from, to)));
        expect(through.has(hexKey(bases[1]))).toBe(true);
      }
    }
  });

  test("the same seed gives the same map and different seeds do not", () => {
    expect(generateMap(77)).toEqual(generateMap(77));
    expect(generateMap(77).tiles).not.toEqual(generateMap(78).tiles);
  });
});

describe("turns", () => {
  test("the state survives JSON, and applying an action leaves the old state alone", () => {
    const state = hexSkirmish.create({ seed: 5 });
    const copy = structuredClone(state);
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    play(state, endTurn);
    expect(state).toEqual(copy);
  });

  test("ending a turn passes play, pays income and refreshes the next player", () => {
    const state = board([
      { kind: "ghostrunner", q: 0, r: 0 },
      { kind: "ghostrunner", q: 0, r: 3, owner: 1, moves: 0, acted: true },
    ]);
    const theirs = play(state, endTurn);
    expect([theirs.active, theirs.turn]).toEqual([1, 1]);
    const [start, paid] = [ECONOMY.startingTitanium, ECONOMY.startingTitanium + ECONOMY.commandCenterIncome];
    expect(theirs.titanium).toEqual([start, paid]);
    expect(pieceById(theirs, SECOND)).toMatchObject({ moves: 3, acted: false });
    const ours = play(theirs, endTurn);
    expect([ours.active, ours.turn]).toEqual([0, 2]);
    expect(ours.titanium).toEqual([paid, paid]);
  });

  test("a player cannot command the other player's pieces", () => {
    const state = board([{ kind: "ghostrunner", q: 0, r: 0, owner: 1 }]);
    expect(refusal(state, { type: "move", piece: FIRST, to: at(1, 0) })).toContain("other player");
  });

  test("every action offered is accepted", () => {
    let state = hexSkirmish.create({ seed: 9 });
    for (let step = 0; step < 60 && state.winner === undefined; step += 1) {
      for (const action of hexSkirmish.legalActions(state)) expect(refusal(state, action)).toBeUndefined();
      state = play(state, chooseAction(state));
    }
  });
});

describe("movement", () => {
  const costTo = (state: GameState, hex: Hex, piece = FIRST) =>
    moveOptions(state, pieceById(state, piece)!).get(hexKey(hex))?.cost;

  test("sand costs 1, dunes and oasis 2, and climbing onto a plateau 1 extra", () => {
    const state = board([{ kind: "ghostrunner", q: 0, r: 0 }], [
      { ...at(1, 0), terrain: "dune" }, { ...at(0, 1), terrain: "oasis" }, { ...at(-1, 0), terrain: "plateau" },
      { ...at(-2, 0), terrain: "plateau" }, { ...at(0, -1), terrain: "mesa" },
    ]);
    expect(costTo(state, at(1, -1))).toBe(1);
    expect(costTo(state, at(1, 0))).toBe(2);
    expect(costTo(state, at(0, 1))).toBe(2);
    expect(costTo(state, at(-1, 0))).toBe(2);
    expect(costTo(state, at(-2, 0))).toBe(3);
    expect(costTo(state, at(0, -1))).toBeUndefined();
  });

  test("a Hornet pays 1 for any ground but still flies around mesas", () => {
    const state = board([{ kind: "hornet", q: 0, r: 0 }], [
      { ...at(1, 0), terrain: "dune" }, { ...at(2, 0), terrain: "plateau" }, { ...at(0, -1), terrain: "mesa" },
    ]);
    expect(costTo(state, at(2, 0))).toBe(2);
    expect(costTo(state, at(0, -1))).toBeUndefined();
  });

  test("moving spends movement points and may be split", () => {
    const moved = play(board([{ kind: "ghostrunner", q: 0, r: 0 }]), { type: "move", piece: FIRST, to: at(2, 0) });
    expect(pieceById(moved, FIRST)).toMatchObject({ q: 2, r: 0, moves: 1 });
    expect(refusal(moved, { type: "move", piece: FIRST, to: at(4, 0) })).toBe("Out of reach");
    expect(pieceById(play(moved, { type: "move", piece: FIRST, to: at(3, 0) }), FIRST)!.moves).toBe(0);
  });

  // Mesas leave a corridor along r = 0.
  const corridor = [-1, 0, 1, 2, 3].flatMap((q): Tile[] => [{ ...at(q, 1), terrain: "mesa" }, { ...at(q + 1, -1), terrain: "mesa" }]);
  const blockedBy = (mover: PieceKind, blocker: Partial<Placement>) =>
    board([{ kind: mover, q: 0, r: 0 }, { kind: "behemoth", q: 1, r: 0, ...blocker }], corridor);

  test("nothing passes through an occupied hex: friend or enemy, same kind or not, on the ground or in the air", () => {
    for (const mover of ["ghostrunner", "hornet"] as const) {
      expect(costTo(board([{ kind: mover, q: 0, r: 0 }], corridor), at(2, 0))).toBe(2);
      for (const owner of [0, 1] as const) for (const kind of ["ghostrunner", "hornet", "behemoth", "turret"] as const) {
        const state = blockedBy(mover, { kind, owner });
        expect(costTo(state, at(2, 0))).toBeUndefined();
        const canJoin = owner === 0 && kind === mover;
        expect(costTo(state, at(1, 0))).toBe(canJoin ? 1 : undefined);
      }
    }
  });

  test("a full squad cannot be joined", () => {
    expect(costTo(blockedBy("ghostrunner", { kind: "ghostrunner", count: SQUAD_MAX }), at(1, 0))).toBeUndefined();
  });
});

describe("squads", () => {
  const join = (from: Partial<Placement>, into: Partial<Placement>) => {
    const state = board([{ kind: "ghostrunner", q: 0, r: 0, ...from }, { kind: "ghostrunner", q: 2, r: 0, ...into }]);
    const action: GameAction = { type: "move", piece: FIRST, to: at(2, 0) };
    expect(hexSkirmish.legalActions(state)).toContainEqual(action);
    const after = play(state, action);
    return { from: pieceById(after, FIRST), into: pieceById(after, SECOND)! };
  };
  const unit = hpOf("ghostrunner");

  test("moving onto a squad of the same kind merges them, wounds and all", () => {
    const { from, into } = join({ count: 2, hp: 2 * unit - 10 }, { count: 3 });
    expect(from).toBeUndefined();
    expect(into).toMatchObject({ q: 2, r: 0, count: 5, hp: 5 * unit - 10, moves: 1, acted: false });
  });

  test("past the limit, the squad fills up with unhurt units and the rest stay behind", () => {
    const { from, into } = join({ count: 4, hp: 4 * unit - 10 }, { count: 4 });
    expect(into).toMatchObject({ count: SQUAD_MAX, hp: SQUAD_MAX * unit });
    expect(from).toMatchObject({ q: 0, r: 0, count: 2, hp: 2 * unit - 10, moves: 3 });
  });

  test("merging never lets anyone act twice", () => {
    expect(join({}, { acted: true, moves: 0 }).into).toMatchObject({ count: 2, acted: true, moves: 0 });
    expect(join({ acted: true }, {}).into).toMatchObject({ acted: true, moves: 1 });
  });

  test("two wounded units that merge are still two, even after attacking without taking a hit", () => {
    expect(join({ hp: 10 }, { hp: 10 }).into).toMatchObject({ count: 2, hp: 20 });
    const state = board([
      { kind: "hornet", q: 0, r: 0, hp: 10 },
      { kind: "hornet", q: 1, r: 0, hp: 10 },
      { kind: "ghostrunner", q: 3, r: 0, owner: 1 },
    ]);
    const merged = play(state, { type: "move", piece: FIRST, to: { q: 1, r: 0 } });
    const afterAttack = play(merged, { type: "attack", piece: SECOND, target: SECOND + 1 });
    expect(pieceById(afterAttack, SECOND)).toMatchObject({ count: 2, hp: 20 });
  });

  test("damage carries over from unit to unit, and each loss weakens the squad", () => {
    const state = board([
      { kind: "turret", q: 0, r: 0 }, { kind: "ghostrunner", q: 1, r: 0, owner: 1, count: 3, hp: 2 * unit + 10 },
    ]);
    const [turret, squad] = [pieceById(state, FIRST)!, pieceById(state, SECOND)!];
    const damage = attackOf("turret");
    expect(forecastAttack(state.map, turret, squad)).toMatchObject({ damage, losses: 1, targetHp: 2 * unit + 10 - damage });
    const hit = pieceById(play(state, { type: "attack", piece: FIRST, target: SECOND }), SECOND)!;
    expect(hit).toMatchObject({ count: 2, hp: 2 * unit + 10 - damage });
    const share = pieceRules("ghostrunner").weapon!.versus.structure;
    for (const attacker of [squad, hit]) {
      expect(forecastAttack(state.map, attacker, turret).damage).toBe(Math.round(attacker.count * attackOf("ghostrunner") * share));
    }
  });

  test("energy counts units, not squads", () => {
    const state = board([{ kind: "behemoth", q: 0, r: 0, count: 3 }]);
    expect(energyOf(state, 0).used).toBe(3 * pieceRules("behemoth").energy);
  });
});

describe("combat", () => {
  test("high ground adds a quarter downhill and takes a quarter uphill", () => {
    const hill: Tile[] = [{ ...at(0, 0), terrain: "plateau" }];
    const state = board([{ kind: "turret", q: 0, r: 0 }, { kind: "ghostrunner", q: 2, r: 0, owner: 1 }], hill);
    expect(forecastAttack(state.map, pieceById(state, FIRST)!, pieceById(state, SECOND)!).damage).toBe(Math.round(attackOf("turret") * 1.25));
    const uphill = board([{ kind: "turret", q: 2, r: 0 }, { kind: "ghostrunner", q: 0, r: 0, owner: 1 }], hill);
    expect(forecastAttack(uphill.map, pieceById(uphill, FIRST)!, pieceById(uphill, SECOND)!).damage).toBe(Math.round(attackOf("turret") * 0.75));
  });

  test("an oasis absorbs 30%, but shelters no flyer", () => {
    const oasis: Tile[] = [{ ...at(2, 0), terrain: "oasis" }];
    const against = (kind: PieceKind) => {
      const state = board([{ kind: "turret", q: 0, r: 0 }, { kind, q: 2, r: 0, owner: 1 }], oasis);
      return forecastAttack(state.map, pieceById(state, FIRST)!, pieceById(state, SECOND)!).damage;
    };
    expect(against("ghostrunner")).toBe(Math.round(attackOf("turret") * 0.7));
    expect(against("hornet")).toBe(attackOf("turret"));
  });

  test("the forecast is exactly what happens, and the survivors of a melee attack answer at half strength", () => {
    const state = board([{ kind: "ghostrunner", q: 0, r: 0, count: 4 }, { kind: "ghostrunner", q: 1, r: 0, owner: 1, count: 4 }]);
    const forecast = forecastAttack(state.map, pieceById(state, FIRST)!, pieceById(state, SECOND)!);
    // 4 units deal 22 each, half as much again against light armor; the 2 left answer.
    expect(forecast).toMatchObject({ damage: 132, losses: 2, targetHp: 108, counter: { damage: 33, losses: 0, attackerHp: 207 } });
    const after = play(state, { type: "attack", piece: FIRST, target: SECOND });
    expect(pieceById(after, FIRST)).toMatchObject({ count: 4, hp: 207, acted: true, moves: 0 });
    expect(pieceById(after, SECOND)).toMatchObject({ count: 2, hp: 108 });
  });

  test("a Behemoth cannot fire at or answer an adjacent attacker", () => {
    const state = board([{ kind: "ghostrunner", q: 0, r: 0 }, { kind: "behemoth", q: 1, r: 0, owner: 1 }]);
    expect(forecastAttack(state.map, pieceById(state, FIRST)!, pieceById(state, SECOND)!).counter).toBeUndefined();
    expect(targetsFrom(state, pieceById(state, SECOND)!)).toEqual([]);
  });

  test("a Hornet keeps its movement after firing, a Behemoth does not", () => {
    const state = board([
      { kind: "hornet", q: 0, r: 0 }, { kind: "behemoth", q: 0, r: 1 }, { kind: "turret", q: 2, r: 0, owner: 1 },
    ]);
    const after = play(state, { type: "attack", piece: FIRST, target: 5 }, { type: "attack", piece: SECOND, target: 5 });
    expect(pieceById(after, FIRST)!.moves).toBe(4);
    expect(pieceById(after, SECOND)!.moves).toBe(0);
    expect(refusal(after, { type: "attack", piece: FIRST, target: 5 })).toBe("No clear shot at that target");
  });

  test("mesas and plateaus block ground fire unless the shooter stands as high; flyers see over", () => {
    const shot = (kind: PieceKind, between: Tile["terrain"], from: Tile["terrain"] = "sand") => {
      const state = board([{ kind, q: 0, r: 0 }, { kind: "ghostrunner", q: 2, r: 0, owner: 1 }],
        [{ ...at(0, 0), terrain: from }, { ...at(1, 0), terrain: between }]);
      return attackOptions(state, pieceById(state, FIRST)!).length > 0;
    };
    expect(shot("behemoth", "sand")).toBe(true);
    expect(shot("behemoth", "plateau")).toBe(false);
    expect(shot("behemoth", "plateau", "plateau")).toBe(true);
    expect(shot("behemoth", "mesa", "plateau")).toBe(false);
    expect(shot("hornet", "mesa")).toBe(true);
  });

  test("an idle Turret fires at the weakest enemy in range when the turn ends, a used one does not", () => {
    const state = board([
      { kind: "turret", q: 0, r: 0 },
      { kind: "behemoth", q: 1, r: 0, owner: 1 }, { kind: "hornet", q: 2, r: 0, owner: 1 },
    ]);
    const [behemoth, hornet, damage] = [hpOf("behemoth"), hpOf("hornet"), attackOf("turret")];
    const idle = play(state, endTurn);
    expect([pieceById(idle, SECOND)!.hp, pieceById(idle, 5)?.hp ?? 0]).toEqual([behemoth, hornet - damage]);
    const used = play(state, { type: "attack", piece: FIRST, target: SECOND }, endTurn);
    expect([pieceById(used, SECOND)!.hp, pieceById(used, 5)!.hp]).toEqual([behemoth - damage, hornet]);
  });

  // Within a Behemoth's range, on the flat test board.
  const besideEnemyBase = addHex(generateMap(1).bases[1], at(-3, 0));

  test("destroying the last enemy Command Center wins and ends play", () => {
    const state = board([{ kind: "behemoth", ...besideEnemyBase }]);
    const wounded = { ...state, pieces: state.pieces.map((piece) => (piece.id === 2 ? { ...piece, hp: 60 } : piece)) };
    const won = play(wounded, { type: "attack", piece: FIRST, target: 2 });
    expect(won.winner).toBe(0);
    expect(hexSkirmish.seatToMove(won)).toBeUndefined();
    expect(hexSkirmish.legalActions(won)).toEqual([]);
    expect(refusal(won, endTurn)).toBe("The match is over");
  });

  test("a second Command Center keeps its owner in the match", () => {
    const state = board([{ kind: "behemoth", ...besideEnemyBase }, { kind: "command-center", q: 0, r: 4, owner: 1 }]);
    const wounded = { ...state, pieces: state.pieces.map((piece) => (piece.id === 2 ? { ...piece, hp: 1 } : piece)) };
    expect(play(wounded, { type: "attack", piece: FIRST, target: 2 }).winner).toBeUndefined();
  });
});

describe("economy", () => {
  const deposit: Tile = { ...at(1, 0), terrain: "sand", feature: "deposit" };

  const { commandCenterIncome, miningIncome, startingTitanium, depositTitanium } = ECONOMY;

  test("a mining squad pays per drone every turn until it moves or the deposit runs out", () => {
    const start = board([{ kind: "scout-drone", q: 0, r: 0, count: 3 }], [deposit]);
    const mining = play(start, { type: "mine", piece: FIRST, deposit: deposit });
    expect(incomeOf(mining, 0)).toBe(commandCenterIncome + 3 * miningIncome);
    expect(isReady(mining, pieceById(mining, FIRST)!)).toBe(false);
    const later = play(mining, endTurn, endTurn, endTurn, endTurn);
    expect(later.titanium[0]).toBe(startingTitanium + 2 * (commandCenterIncome + 3 * miningIncome));
    expect(later.deposits["1,0"]).toBe(depositTitanium - 6 * miningIncome);
    expect(incomeOf(play(later, { type: "move", piece: FIRST, to: at(0, 1) }), 0)).toBe(commandCenterIncome);

    const nearlyEmpty = play({ ...mining, deposits: { "1,0": 5 } as Record<HexKey, number> }, endTurn, endTurn);
    expect(nearlyEmpty.titanium[0]).toBe(startingTitanium + commandCenterIncome + 5);
    expect(pieceById(nearlyEmpty, FIRST)!.mining).toBeUndefined();
    expect(isReady(nearlyEmpty, pieceById(nearlyEmpty, FIRST)!)).toBe(true);
  });

  test("a drone that joins a mining squad mines with it", () => {
    const state = board([{ kind: "scout-drone", q: 0, r: 0, mining: at(1, 0) }, { kind: "scout-drone", q: 0, r: 1 }], [deposit]);
    const joined = play(state, { type: "move", piece: SECOND, to: at(0, 0) });
    expect(incomeOf(joined, 0)).toBe(commandCenterIncome + 2 * miningIncome);
  });

  test("training on open ground starts a squad that is ready next turn, once a turn", () => {
    const state = board([], [], { titanium: [100, 0] });
    const base = state.map.bases[0];
    const site = addHex(base, at(1, 0));
    const trained = play(state, { type: "train", piece: 1, kind: "ghostrunner", at: site });
    expect(trained.titanium[0]).toBe(100 - costOf("ghostrunner"));
    expect(pieceAt(trained, site)).toMatchObject({ kind: "ghostrunner", owner: 0, count: 1, moves: 0, acted: true });
    expect(refusal(trained, { type: "train", piece: 1, kind: "ghostrunner", at: addHex(base, at(0, 1)) })).toBe("Already trained this turn");
    expect(pieceAt(play(trained, endTurn, endTurn), site)).toMatchObject({ moves: 3, acted: false });
    expect(refusal(state, { type: "train", piece: 1, kind: "ghostrunner", at: at(0, 0) })).toBe("No room there");
    expect(refusal(state, { type: "train", piece: 1, kind: "behemoth", at: site })).toBe(`Needs ${costOf("behemoth") - 100} more titanium`);
  });

  test("training can reinforce a squad of the same kind beside the Command Center until it is full", () => {
    const base = hexSkirmish.create({ seed: 1 }).map.bases[0];
    const site = addHex(base, at(1, 0));
    const beside = (squad: Partial<Placement>) => board([{ kind: "ghostrunner", ...site, ...squad }]);
    const train: GameAction = { type: "train", piece: 1, kind: "ghostrunner", at: site };
    const wounded = beside({ count: 2, hp: hpOf("ghostrunner") + 5 });
    expect(hexSkirmish.legalActions(wounded)).toContainEqual(train);
    const reinforced = play(wounded, train);
    expect(reinforced.pieces).toHaveLength(wounded.pieces.length);
    expect(pieceAt(reinforced, site)).toMatchObject({ count: 3, hp: 2 * hpOf("ghostrunner") + 5, moves: 3, acted: false });
    for (const squad of [{ count: SQUAD_MAX }, { kind: "hornet" as const }, { owner: 1 as const }]) {
      expect(trainingSites(beside(squad), pieceById(beside(squad), 1)!, "ghostrunner")).not.toContainEqual(site);
    }
  });

  test("energy caps the army, and Scout Drones have their own limit", () => {
    const { supply } = energyOf(board([]), 0);
    const state = board([
      { kind: "hornet", q: 0, r: 0, count: supply }, { kind: "scout-drone", q: 0, r: 2, count: SQUAD_MAX },
      { kind: "scout-drone", q: 0, r: 3, count: ECONOMY.maxScoutDrones - SQUAD_MAX },
    ], [], { titanium: [999, 0] });
    const center = pieceById(state, 1)!;
    expect(energyOf(state, 0)).toEqual({ used: supply, supply });
    expect(trainingBlocker(state, center, "ghostrunner")).toBe("Needs 1 more energy");
    expect(trainingBlocker(state, center, "scout-drone")).toContain(`Limit of ${ECONOMY.maxScoutDrones}`);
  });

  test("a Scout Drone builds beside itself on open ground, and a vent doubles a Solar Array", () => {
    const state = board([{ kind: "scout-drone", q: 0, r: 0 }], [
      { ...at(1, 0), terrain: "sand", feature: "vent" }, { ...at(0, 1), terrain: "dune" },
    ], { titanium: [200, 0] });
    const built = play(state, { type: "build", piece: FIRST, kind: "solar-array", at: at(1, 0) });
    expect(built.titanium[0]).toBe(200 - costOf("solar-array"));
    const { supply } = energyOf(state, 0);
    expect(energyOf(built, 0).supply).toBe(supply + 8);
    expect(energyOf(play(state, { type: "build", piece: FIRST, kind: "solar-array", at: at(-1, 0) }), 0).supply).toBe(supply + 4);
    expect(refusal(built, { type: "build", piece: FIRST, kind: "turret", at: at(-1, 0) })).toBe("Already acted this turn");
    expect(refusal(state, { type: "build", piece: FIRST, kind: "turret", at: at(0, 1) })).toBe("Cannot build there");
    expect(refusal(state, { type: "build", piece: FIRST, kind: "turret", at: at(3, 0) })).toBe("Cannot build there");
  });

  test("holding without moving repairs the wounded unit but brings none back", () => {
    const unit = hpOf("behemoth");
    const state = board([{ kind: "behemoth", q: 0, r: 0, count: 2, hp: unit + 50 }]);
    expect(pieceById(play(state, { type: "hold", piece: FIRST }), FIRST)).toMatchObject({ hp: unit + 50 + ECONOMY.holdRepair, moves: 0, acted: true });
    const moved = play(state, { type: "move", piece: FIRST, to: at(1, 0) }, { type: "hold", piece: FIRST });
    expect(pieceById(moved, FIRST)!.hp).toBe(unit + 50);
    const nearlyWhole = board([{ kind: "behemoth", q: 0, r: 0, count: 2, hp: 2 * unit - 1 }]);
    expect(pieceById(play(nearlyWhole, { type: "hold", piece: FIRST }), FIRST)).toMatchObject({ count: 2, hp: 2 * unit });
  });
});

describe("AI", () => {
  test("it finishes a wounded enemy in reach", () => {
    const state = board([{ kind: "ghostrunner", q: 0, r: 0 }, { kind: "hornet", q: 3, r: 0, owner: 1, hp: 20 }]);
    const approach = chooseAction(state);
    expect(approach).toMatchObject({ type: "move", piece: FIRST });
    expect(chooseAction(play(state, approach))).toEqual({ type: "attack", piece: FIRST, target: SECOND });
  });

  test("refuses unknown actions, mismatched kinds and malformed coordinates cleanly", () => {
    const state = hexSkirmish.create({ seed: 1 });
    const cc = state.pieces.find((p) => p.owner === 0 && p.kind === "command-center")!;
    const scout = state.pieces.find((p) => p.owner === 0 && p.kind === "scout-drone")!;
    const badActions = [
      null,
      { type: "surrender", piece: cc.id },
      { type: "train", piece: cc.id, kind: "solar-array", at: { q: cc.q + 1, r: cc.r } },
      { type: "build", piece: scout.id, kind: "ghostrunner", at: { q: scout.q + 1, r: scout.r } },
      { type: "move", piece: scout.id },
      { type: "move", piece: scout.id, to: { q: 1.5, r: 0 } },
    ] as unknown as GameAction[];
    for (const bad of badActions) {
      expect(hexSkirmish.apply(state, bad).ok).toBe(false);
    }
  });

  test("a session with the AI hands the turn back after the AI has built up", async () => {
    const session = new LocalTurnSession({
      definition: hexSkirmish, setup: { seed: 77 }, seats: [0], agents: new Map([[1, chooseAction]]),
    });
    const seen = new Set<string>();
    session.subscribe(({ events }) => events.forEach(({ type }) => seen.add(type)));
    for (let turn = 0; turn < 4; turn += 1) expect(await session.dispatch(endTurn)).toEqual({ ok: true });
    const { state } = session.getSnapshot();
    expect([state.active, state.turn]).toEqual([0, 5]);
    expect([...seen]).toEqual(expect.arrayContaining(["turn-started", "mining", "moved", "trained"]));
    expect(incomeOf(state, 1)).toBeGreaterThan(ECONOMY.commandCenterIncome);
  });

  for (let seed = 1; seed <= 12; seed += 1) {
    test(`two AIs expand, fortify, field squads and reach a winner on map ${seed}`, () => {
      let state = hexSkirmish.create({ seed });
      const built = new Set<string>();
      const largest = [0, 0];
      while (state.winner === undefined && state.turn < 120) {
        const action = chooseAction(state);
        if (action.type === "build") built.add(`${state.active} ${action.kind}`);
        state = play(state, action);
        for (const piece of state.pieces) {
          if (piece.count < 1 || piece.count > SQUAD_MAX || piece.hp < 1 || piece.hp > maxHpOf(piece)) throw new Error(`Broken squad ${JSON.stringify(piece)}`);
          if (isUnit(piece)) largest[piece.owner] = Math.max(largest[piece.owner]!, piece.count);
        }
      }
      expect(Math.min(...largest)).toBeGreaterThanOrEqual(3);
      expect(state.winner).toBeDefined();
      for (const owner of [0, 1]) {
        for (const kind of ["command-center", "solar-array"]) expect(built).toContain(`${owner} ${kind}`);
      }
      expect([...built].some((order) => order.endsWith("turret"))).toBe(true);
      // One piece per hex held for the whole match.
      expect(new Set(state.pieces.map(hexKey)).size).toBe(state.pieces.length);
      console.log(`map ${seed}: player ${state.winner! + 1} won on turn ${state.turn}`);
    }, 30_000);
  }
});
