import { beforeAll, describe, expect, test } from "bun:test";
import { createCombatProofEncounter, ENEMY_PLAYER_ID } from "../src/combatProofEncounter";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import { STARTING_TITANIUM } from "../src/sim/harvesting";
import { initializeNavigation } from "../src/sim/navigation";
import { trainingTicks } from "../src/sim/production";
import { UNIT_DEFINITIONS, type UnitKind } from "../src/sim/unitDefinitions";
import {
  LocalUnitSimulation, toSimPoint, type BuildingKind, type SimulationOptions,
} from "../src/sim/units";
import { LOCAL_PLAYER_ID, toBuildingState, toUnitState } from "../src/unitSystem";
import { sharedMap } from "./generatedMaps";

beforeAll(() => initializeNavigation());

const PLAYERS = [LOCAL_PLAYER_ID, ENEMY_PLAYER_ID];
const run = (simulation: LocalUnitSimulation, seconds: number) => {
  for (let tick = 0; tick < seconds * 10 && !simulation.matchResult; tick += 1) simulation.step();
};

/** The match the game opens with, on its real map. */
const openMatch = (options: SimulationOptions = {}, seed = 77) => {
  const map = sharedMap(seed, 6);
  const { units, buildings } = createCombatProofEncounter(map);
  return new LocalUnitSimulation(
    units.map(toUnitState),
    buildings.map((building) => toBuildingState(building, map.size)),
    map,
    {
      commandCenterElimination: PLAYERS,
      titaniumDeposits: map.titaniumDeposits,
      startingTitanium: Object.fromEntries(PLAYERS.map((player) => [player, STARTING_TITANIUM])),
      ...options,
    },
  );
};

describe("Titanium", () => {
  /** A Command Center and a Scout Drone on open ground. */
  const base = (titanium: number) => {
    const { units, buildings } = createCombatProofEncounter(sharedMap(77, 6));
    return new LocalUnitSimulation(
      [toUnitState({ ...units[0]!, x: 12, z: 0 })],
      [toBuildingState({ ...buildings[0]!, x: 0, z: 0 }, 200)],
      undefined,
      { startingTitanium: { [LOCAL_PLAYER_ID]: titanium } },
    );
  };
  const stockpile = (simulation: LocalUnitSimulation) => simulation.titaniumSnapshot()[LOCAL_PLAYER_ID];
  const train = (simulation: LocalUnitSimulation, kind: UnitKind) => simulation.dispatch(LOCAL_PLAYER_ID, {
    type: "train", buildingId: "local-command-center", kind,
  }).accepted;
  const build = (simulation: LocalUnitSimulation, kind: BuildingKind, x: number) => simulation.dispatch(LOCAL_PLAYER_ID, {
    type: "build", unitIds: ["scout-drone-1"], kind, target: toSimPoint(x, 0), rotation: 0,
  }).accepted;

  test("pays for a unit when it is queued and refuses one it cannot pay for", () => {
    const simulation = base(UNIT_DEFINITIONS.hornet.titaniumCost + UNIT_DEFINITIONS.ghostrunner.titaniumCost - 1);
    expect(train(simulation, "hornet")).toBe(true);
    expect(stockpile(simulation)).toBe(UNIT_DEFINITIONS.ghostrunner.titaniumCost - 1);
    expect(train(simulation, "ghostrunner")).toBe(false);
    expect(stockpile(simulation)).toBe(UNIT_DEFINITIONS.ghostrunner.titaniumCost - 1);
    expect(simulation.buildingSnapshot()[0]!.productionQueue).toHaveLength(1);
  });

  test("refunds a cancelled unit in full, also half trained", () => {
    const simulation = base(200);
    train(simulation, "hornet");
    for (let tick = 0; tick < trainingTicks("hornet") / 2; tick += 1) simulation.step();
    const [item] = simulation.buildingSnapshot()[0]!.productionQueue!;
    const cancel = () => simulation.dispatch(LOCAL_PLAYER_ID, {
      type: "cancel-training", buildingId: "local-command-center", itemId: item!.id,
    }).accepted;
    expect(cancel()).toBe(true);
    expect(stockpile(simulation)).toBe(200);
    expect(cancel()).toBe(false);
    expect(stockpile(simulation)).toBe(200);
  });

  test("pays for a building only when it is placed", () => {
    const { titaniumCost } = BUILDING_DEFINITIONS.turret;
    const simulation = base(titaniumCost * 2 - 1);
    expect(build(simulation, "turret", 0)).toBe(false);
    expect(stockpile(simulation)).toBe(titaniumCost * 2 - 1);
    expect(build(simulation, "turret", 20)).toBe(true);
    expect(stockpile(simulation)).toBe(titaniumCost - 1);
    expect(build(simulation, "turret", 30)).toBe(false);
    expect(simulation.buildingSnapshot()).toHaveLength(2);
  });
});

describe("skirmish AI", () => {
  test("leaves a player alone who has none", () => {
    const simulation = openMatch();
    run(simulation, 5);
    expect(simulation.titaniumSnapshot()).toEqual({ [LOCAL_PLAYER_ID]: STARTING_TITANIUM, [ENEMY_PLAYER_ID]: STARTING_TITANIUM });
    expect(simulation.snapshot().every((unit) => unit.order === "idle")).toBe(true);
  });

  test("mines, trains and defends, then destroys an opponent that does nothing", () => {
    const simulation = openMatch({ aiPlayerIds: [ENEMY_PLAYER_ID] });
    run(simulation, 120);
    const own = simulation.snapshot().filter((unit) => unit.ownerId === ENEMY_PLAYER_ID);
    expect(own.filter((unit) => unit.kind === "scout-drone")).toHaveLength(3);
    expect(own.some((unit) => unit.kind === "hornet")).toBe(true);
    expect(simulation.buildingSnapshot().some((building) =>
      building.ownerId === ENEMY_PLAYER_ID && building.kind === "turret")).toBe(true);
    // A new player gets time to build up before the first wave.
    expect(simulation.snapshot().filter((unit) => unit.ownerId === LOCAL_PLAYER_ID)
      .every((unit) => unit.health === unit.maxHealth)).toBe(true);

    run(simulation, 300);
    expect(simulation.matchResult).toMatchObject({ winnerId: ENEMY_PLAYER_ID });
    const { stats } = simulation.matchResult!;
    // It spends what it started with and mined, and nothing else.
    const mined = simulation.depositSnapshot().reduce((sum, ore) => sum + ore.initialAmount - ore.amount, 0);
    expect(stats[ENEMY_PLAYER_ID]!.titaniumMined).toBeLessThanOrEqual(mined);
    expect(stats[ENEMY_PLAYER_ID]!.enemyUnitsDestroyed).toBe(stats[LOCAL_PLAYER_ID]!.unitsLost);
    expect(stats[LOCAL_PLAYER_ID]).toMatchObject({ titaniumMined: 0, unitsTrained: 0 });
  }, 30_000);

  test("crews each of its bases with three Scouts, up to nine in all", () => {
    const scoutsAt = (bases: number, titanium = 10_000) => {
      const simulation = new LocalUnitSimulation(
        [],
        Array.from({ length: bases }, (_, index) => toBuildingState({
          id: `base-${index}`, kind: "command-center", ownerId: ENEMY_PLAYER_ID, x: index * 60 - 120, z: 0,
          rotation: 0, health: 2_500, radius: 5.58, attackRadius: 5.58,
        }, 400)),
        undefined,
        {
          aiPlayerIds: [ENEMY_PLAYER_ID],
          startingTitanium: { [ENEMY_PLAYER_ID]: titanium },
          titaniumDeposits: Array.from({ length: bases }, (_, index) => ({
            id: `ore-${index}`, position: toSimPoint(index * 60 - 120, 20), radius: 4_500, amount: 5_000, initialAmount: 5_000,
          })),
        },
      );
      run(simulation, 90);
      const scouts = simulation.snapshot().filter(({ kind }) => kind === "scout-drone").length;
      simulation.dispose();
      return scouts;
    };
    expect([1, 2, 5].map((bases) => scoutsAt(bases))).toEqual([3, 6, 9]);
  }, 30_000);

  test("two AIs play the same match twice, to a winner", () => {
    const [first, second] = [1, 2].map(() => {
      const simulation = openMatch({ aiPlayerIds: PLAYERS }, 777);
      run(simulation, 12 * 60);
      return simulation;
    });
    expect(first!.matchResult?.winnerId).toBeDefined();
    for (const player of PLAYERS) {
      const stats = first!.matchResult!.stats[player]!;
      expect(stats.titaniumMined).toBeGreaterThan(1_000);
      expect(stats.unitsTrained).toBeGreaterThan(10);
      expect(stats.enemyUnitsDestroyed).toBeGreaterThan(5);
    }
    expect(second!.stateHash()).toBe(first!.stateHash());
  }, 60_000);
});
