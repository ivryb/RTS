import { beforeAll, describe, expect, test } from "bun:test";
import { initializeNavigation } from "../src/sim/navigation";
import { TRAINING_SECONDS } from "../src/sim/production";
import { SIMULATION_TICK_SECONDS } from "../src/sim/simulationConstants";
import { UNIT_DEFINITIONS, type UnitKind } from "../src/sim/unitDefinitions";
import { LocalUnitSimulation, POSITION_SCALE, toSimPoint, type UnitState } from "../src/sim/units";

beforeAll(() => initializeNavigation());

/** A unit as a match spawns it: at its catalog strength, standing idle. */
const spawn = (
  id: string, kind: UnitKind, ownerId: string, x: number, z: number, changes: Partial<UnitState> = {},
): UnitState => {
  const definition = UNIT_DEFINITIONS[kind];
  const scaled = (value?: number) => value === undefined ? undefined : value * POSITION_SCALE;
  const position = toSimPoint(x, z);
  return {
    id, kind, ownerId, position,
    health: definition.maxHealth,
    maxHealth: definition.maxHealth,
    pushable: true,
    radius: definition.radius * POSITION_SCALE,
    speed: definition.speed * POSITION_SCALE,
    attackMinRange: scaled(definition.attackMinRange),
    attackRange: scaled(definition.attackRange),
    attackGroundRadius: scaled(definition.attackGroundRadius),
    attackDamage: definition.attackDamage,
    attackIntervalTicks: definition.attackInterval && Math.round(definition.attackInterval / SIMULATION_TICK_SECONDS),
    attackCooldownTicks: 0,
    target: { ...position },
    path: [],
    order: "idle",
    moving: false,
    attacking: false,
    ...changes,
  };
};

const run = (simulation: LocalUnitSimulation, seconds: number) => {
  for (let tick = 0; tick < seconds / SIMULATION_TICK_SECONDS; tick += 1) simulation.step();
};

const find = (simulation: LocalUnitSimulation, id: string) =>
  simulation.snapshot().find((unit) => unit.id === id);

const flight = (simulation: LocalUnitSimulation, id: string, x: number, z: number) =>
  expect(simulation.dispatch("enemy", { type: "move", unitIds: [id], target: toSimPoint(x, z) }).accepted).toBe(true);

const attack = (simulation: LocalUnitSimulation, id: string, targetId: string) =>
  expect(simulation.dispatch("player", { type: "attack", unitIds: [id], targetId }).accepted).toBe(true);

describe("chasing a moving target", () => {
  const routes: Record<string, { from: [number, number]; to: [number, number] }> = {
    "running away": { from: [6, 0], to: [55, 0] },
    "crossing its path": { from: [8, -20], to: [8, 40] },
    "running past it": { from: [12, 1], to: [-50, 1] },
  };
  for (const [name, { from, to }] of Object.entries(routes)) {
    test(`a Ghostrunner runs down a Behemoth ${name} and keeps hitting it`, () => {
      const simulation = new LocalUnitSimulation([
        spawn("runner", "ghostrunner", "player", 0, 0),
        spawn("behemoth", "behemoth", "enemy", ...from),
      ]);
      flight(simulation, "behemoth", ...to);
      attack(simulation, "runner", "behemoth");
      run(simulation, 9);

      const target = find(simulation, "behemoth")!;
      expect(target.moving).toBe(true);
      const { attackDamage = 0 } = UNIT_DEFINITIONS.ghostrunner;
      // Nine seconds hold about eight attacks; the run up and the turns cost some of them.
      expect(target.maxHealth - target.health).toBeGreaterThanOrEqual(4 * attackDamage);
    });
  }

  test("a Ghostrunner follows a target that changes direction", () => {
    const simulation = new LocalUnitSimulation([
      spawn("runner", "ghostrunner", "player", 0, 0),
      spawn("behemoth", "behemoth", "enemy", 6, 0),
    ]);
    attack(simulation, "runner", "behemoth");
    for (const [x, z] of [[30, 0], [6, 30], [-30, 0], [0, -30]] as const) {
      flight(simulation, "behemoth", x, z);
      const before = find(simulation, "behemoth")!.health;
      run(simulation, 4);
      expect(find(simulation, "behemoth")!.health).toBeLessThan(before);
    }
  });

  test("chasing replays identically", () => {
    const play = () => {
      const simulation = new LocalUnitSimulation([
        spawn("runner", "ghostrunner", "player", 0, 0),
        spawn("behemoth", "behemoth", "enemy", 8, -20),
      ]);
      flight(simulation, "behemoth", 8, 40);
      attack(simulation, "runner", "behemoth");
      run(simulation, 9);
      return simulation.snapshot();
    };
    expect(play()).toEqual(play());
  });
});

test("a Hornet keeps shooting a slower unit that flees", () => {
  const simulation = new LocalUnitSimulation([
    spawn("hornet", "hornet", "player", 0, 0),
    spawn("runner", "ghostrunner", "enemy", 20, 0, { health: 1_000, maxHealth: 1_000, speed: 7 * POSITION_SCALE }),
  ]);
  flight(simulation, "runner", 100, 0);
  attack(simulation, "hornet", "runner");
  run(simulation, 9);
  expect(find(simulation, "runner")!.health).toBeLessThanOrEqual(1_000 - 4 * UNIT_DEFINITIONS.hornet.attackDamage!);
});

describe("a unit that is attacked", () => {
  const enemyHornet = () => spawn("hornet", "hornet", "enemy", 10, 0);
  const underFire = (target: UnitState) => {
    const simulation = new LocalUnitSimulation([target, enemyHornet()]);
    expect(simulation.dispatch("enemy", { type: "attack", unitIds: ["hornet"], targetId: target.id }).accepted).toBe(true);
    return simulation;
  };

  test("fights back if it is idle", () => {
    const simulation = underFire(spawn("runner", "ghostrunner", "player", 0, 0));
    run(simulation, 1);
    expect(find(simulation, "runner")).toMatchObject({ order: "attack", attackTargetId: "hornet" });
    run(simulation, 3);
    expect(find(simulation, "hornet")!.health).toBeLessThan(UNIT_DEFINITIONS.hornet.maxHealth);
  });

  test("fights back after finishing a move order", () => {
    const simulation = new LocalUnitSimulation([
      spawn("runner", "ghostrunner", "player", -4, 0),
      enemyHornet(),
    ]);
    expect(simulation.dispatch("player", { type: "move", unitIds: ["runner"], target: toSimPoint(0, 0) }).accepted).toBe(true);
    run(simulation, 2);
    expect(find(simulation, "runner")).toMatchObject({ order: "idle", moving: false });
    expect(simulation.dispatch("enemy", { type: "attack", unitIds: ["hornet"], targetId: "runner" }).accepted).toBe(true);
    run(simulation, 3);
    expect(find(simulation, "runner")).toMatchObject({ order: "attack", attackTargetId: "hornet" });
    expect(find(simulation, "hornet")!.health).toBeLessThan(UNIT_DEFINITIONS.hornet.maxHealth);
  });

  test("fights back after being trained and reaching its rally point", () => {
    const ccPos = toSimPoint(-10, 0);
    const simulation = new LocalUnitSimulation(
      [spawn("hornet", "hornet", "enemy", 10, 0)],
      [{
        id: "cc-player",
        kind: "command-center",
        ownerId: "player",
        position: ccPos,
        radius: 4 * POSITION_SCALE,
        health: 2_500,
        maxHealth: 2_500,
        lifecycle: "active",
        constructionProgress: 1,
        rotation: 0,
        rallyPoint: toSimPoint(0, 0),
      }],
      undefined,
      { startingTitanium: { player: UNIT_DEFINITIONS.ghostrunner.titaniumCost } },
    );
    expect(simulation.dispatch("player", { type: "train", buildingId: "cc-player", kind: "ghostrunner" }).accepted).toBe(true);
    run(simulation, TRAINING_SECONDS.ghostrunner + 3);
    const trained = simulation.snapshot().find((u) => u.kind === "ghostrunner" && u.ownerId === "player")!;
    expect(trained).toBeDefined();
    expect(trained).toMatchObject({ order: "idle", moving: false });
    expect(simulation.dispatch("enemy", { type: "attack", unitIds: ["hornet"], targetId: trained.id }).accepted).toBe(true);
    run(simulation, 3);
    expect(find(simulation, trained.id)).toMatchObject({ order: "attack", attackTargetId: "hornet" });
    expect(find(simulation, "hornet")!.health).toBeLessThan(UNIT_DEFINITIONS.hornet.maxHealth);
  });

  test("keeps to the order it already has", () => {
    const simulation = underFire(spawn("runner", "ghostrunner", "player", 0, 0));
    simulation.dispatch("player", { type: "move", unitIds: ["runner"], target: toSimPoint(-40, 0) });
    run(simulation, 2);
    const runner = find(simulation, "runner")!;
    expect(runner.health).toBeLessThan(runner.maxHealth);
    expect(runner.order).toBe("move");
  });

  test("stays idle if it has no weapon, or its blast would hurt its own side", () => {
    for (const kind of ["scout-drone", "behemoth"] as const) {
      const simulation = underFire(spawn("target", kind, "player", 0, 0, { health: 1_000, maxHealth: 1_000 }));
      run(simulation, 2);
      const target = find(simulation, "target")!;
      expect(target.health).toBeLessThan(1_000);
      expect(target.order).toBe("idle");
    }
  });
});

test("a killed unit leaves the simulation and its snapshots, and its killer goes idle", () => {
  const simulation = new LocalUnitSimulation([
    spawn("runner", "ghostrunner", "player", 0, 0),
    spawn("victim", "scout-drone", "enemy", 2, 0, { health: 1 }),
    spawn("bystander", "scout-drone", "enemy", 20, 20),
  ]);
  attack(simulation, "runner", "victim");
  run(simulation, 3);

  expect(simulation.snapshot().map(({ id }) => id)).toEqual(["runner", "bystander"]);
  expect(simulation.drainEvents().filter(({ type }) => type === "unit-died"))
    .toEqual([expect.objectContaining({ id: "victim", attackerId: "runner" })]);
  expect(find(simulation, "runner")).toMatchObject({ order: "idle", attacking: false });
  expect(simulation.dispatch("player", { type: "attack", unitIds: ["runner"], targetId: "victim" }).accepted).toBe(false);
  expect(simulation.dispatch("enemy", { type: "stop", unitIds: ["victim"] }).accepted).toBe(false);
});
