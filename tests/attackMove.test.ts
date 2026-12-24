import { beforeAll, describe, expect, test } from "bun:test";
import { initializeNavigation, RecastNavigation } from "../src/sim/navigation";
import { createTrainedUnitState } from "../src/sim/production";
import { UNIT_DEFINITIONS, type UnitKind } from "../src/sim/unitDefinitions";
import { LocalUnitSimulation, POSITION_SCALE, toSimPoint, type BuildingState, type UnitState } from "../src/sim/units";
import { sharedMap } from "./generatedMaps";

beforeAll(() => initializeNavigation());

const unit = (id: string, kind: UnitKind, ownerId: string, x: number, z = 0, changes: Partial<UnitState> = {}) => ({
  ...createTrainedUnitState({ id, kind, ownerId, position: toSimPoint(x, z), facing: 0 }), ...changes,
});

/** `count` units in ranks, `x` metres from the middle for the first rank and farther out behind it. */
const crowd = (ownerId: string, kind: UnitKind, count: number, x: number, gap = 1.3) => {
  const files = Math.ceil(Math.sqrt(count));
  return Array.from({ length: count }, (_, index) => unit(
    `${ownerId}-${kind}-${index}`, kind, ownerId,
    x + Math.sign(x) * Math.floor(index / files) * gap, (index % files - (files - 1) / 2) * gap,
  ));
};

const advance = (simulation: LocalUnitSimulation, ownerId: string, x: number, z = 0) => simulation.dispatch(ownerId, {
  type: "attack-move",
  unitIds: simulation.snapshot().filter((unit) => unit.ownerId === ownerId).map(({ id }) => id),
  target: toSimPoint(x, z),
}).accepted;

const until = (simulation: LocalUnitSimulation, condition: () => boolean, seconds = 60) => {
  for (let tick = 0; tick < seconds * 10 && !condition(); tick += 1) simulation.step();
  expect(condition()).toBe(true);
};
const find = (simulation: LocalUnitSimulation, id: string) => simulation.snapshot().find((unit) => unit.id === id);
const owned = (simulation: LocalUnitSimulation, ownerId: string) =>
  simulation.snapshot().filter((unit) => unit.ownerId === ownerId);
const metresFrom = ({ position }: Pick<UnitState, "position">, x: number, z = 0) =>
  Math.hypot(position.x / 1000 - x, position.z / 1000 - z);

const turret = (x: number, z = 0): BuildingState => ({
  id: "turret", kind: "turret", ownerId: "enemy", lifecycle: "active", constructionProgress: 1,
  position: toSimPoint(x, z), radius: 1_800, attackRadius: 1_800, rotation: 0, health: 300, maxHealth: 600,
});

describe("attack-move", () => {
  test("advances, fights what it meets, resumes and arrives", () => {
    const simulation = new LocalUnitSimulation([
      unit("runner", "ghostrunner", "player", -30),
      unit("first", "scout-drone", "enemy", -5, 6),
      unit("second", "scout-drone", "enemy", 20, -6),
    ]);
    expect(advance(simulation, "player", 40)).toBe(true);
    expect(find(simulation, "runner")).toMatchObject({ order: "attack-move", moving: true });
    for (const enemy of ["first", "second"]) {
      until(simulation, () => find(simulation, "runner")!.attackTargetId === enemy);
      until(simulation, () => !find(simulation, enemy));
      until(simulation, () => find(simulation, "runner")!.order === "attack-move", 1);
    }
    until(simulation, () => find(simulation, "runner")!.order === "idle");
    expect(metresFrom(find(simulation, "runner")!, 40)).toBeLessThan(0.5);
    expect(find(simulation, "runner")!.attackMoveTarget).toBeUndefined();
  });

  test("a plain move and an attack on one enemy still ignore everyone else", () => {
    const simulation = new LocalUnitSimulation([
      unit("mover", "ghostrunner", "player", -10),
      unit("hunter", "ghostrunner", "player", -10, 4),
      unit("near", "scout-drone", "enemy", 0, 2),
      unit("prey", "scout-drone", "enemy", 30, 4),
    ]);
    simulation.dispatch("player", { type: "move", unitIds: ["mover"], target: toSimPoint(30, -4) });
    simulation.dispatch("player", { type: "attack", unitIds: ["hunter"], targetId: "prey" });
    until(simulation, () => !find(simulation, "prey"));
    until(simulation, () => owned(simulation, "player").every(({ order }) => order === "idle"));
    expect(find(simulation, "near")!.health).toBe(find(simulation, "near")!.maxHealth);
  });

  test("a later order replaces it, in the middle of a fight too", () => {
    const simulation = new LocalUnitSimulation([
      unit("runner", "ghostrunner", "player", -10),
      unit("wall", "scout-drone", "enemy", 0, 0, { health: 9_000, maxHealth: 9_000 }),
    ]);
    advance(simulation, "player", 30);
    until(simulation, () => find(simulation, "runner")!.attacking);
    simulation.dispatch("player", { type: "stop", unitIds: ["runner"] });
    for (let tick = 0; tick < 20; tick += 1) simulation.step();
    expect(find(simulation, "runner")).toMatchObject({ order: "idle", moving: false });
  });

  test("goes for what shoots back before what does not", () => {
    const simulation = new LocalUnitSimulation([
      unit("runner", "ghostrunner", "player", -20),
      unit("drone", "scout-drone", "enemy", -8),
      unit("soldier", "ghostrunner", "enemy", -4, 3),
    ]);
    advance(simulation, "player", 30);
    until(simulation, () => find(simulation, "runner")!.order === "attack");
    expect(find(simulation, "runner")!.attackTargetId).toBe("soldier");
  });

  test("takes down a Turret on the way", () => {
    const simulation = new LocalUnitSimulation(crowd("player", "ghostrunner", 9, -30), [turret(0)]);
    advance(simulation, "player", 30);
    until(simulation, () => simulation.buildingSnapshot().length === 0);
    until(simulation, () => owned(simulation, "player").every(({ order }) => order === "idle"));
    for (const survivor of owned(simulation, "player")) expect(metresFrom(survivor, 30)).toBeLessThan(5);
  });

  test("gives up on an enemy it cannot catch", () => {
    const simulation = new LocalUnitSimulation([
      unit("runner", "ghostrunner", "player", -20),
      unit("drone", "scout-drone", "enemy", -5, 0, { speed: 14_000 }),
    ]);
    simulation.dispatch("enemy", { type: "move", unitIds: ["drone"], target: toSimPoint(-5, 80) });
    advance(simulation, "player", 30);
    until(simulation, () => find(simulation, "runner")!.order === "idle");
    expect(metresFrom(find(simulation, "runner")!, 30)).toBeLessThan(0.5);
  });

  test("a crowd spreads over a crowd, and the ranks behind join in", () => {
    const simulation = new LocalUnitSimulation([
      ...crowd("player", "ghostrunner", 30, -20), ...crowd("enemy", "ghostrunner", 30, 20),
    ]);
    advance(simulation, "player", 40);
    advance(simulation, "enemy", -40);
    const struck = new Set<string>();
    const attackers = new Set<string>();
    let mostOnOne = 0;
    // Before anyone has died, so nobody joins in merely because the front has fallen.
    while (simulation.snapshot().length === 60) {
      simulation.step();
      for (const event of simulation.drainEvents()) {
        if (event.type !== "damage" || !event.attackerId.startsWith("player")) continue;
        struck.add(event.targetId);
        attackers.add(event.attackerId);
      }
      const targets = new Map<string, number>();
      for (const { attackTargetId } of owned(simulation, "player")) {
        if (attackTargetId) targets.set(attackTargetId, (targets.get(attackTargetId) ?? 0) + 1);
      }
      mostOnOne = Math.max(mostOnOne, ...targets.values());
    }
    expect(struck.size).toBeGreaterThanOrEqual(15);
    expect(attackers.size).toBeGreaterThanOrEqual(24);
    expect(mostOnOne).toBeLessThanOrEqual(4);
  });

  test("a mixed army fights with every weapon, without a shell on its own side, and leaves Scouts behind", () => {
    const simulation = new LocalUnitSimulation([
      ...crowd("player", "ghostrunner", 12, -22), ...crowd("player", "hornet", 4, -30, 3.2),
      ...crowd("player", "behemoth", 2, -11, 4), unit("player-drone", "scout-drone", "player", -40),
      ...crowd("enemy", "ghostrunner", 12, 10), unit("enemy-drone", "scout-drone", "enemy", 32),
    ], [turret(24)]);
    advance(simulation, "player", 50);
    expect(find(simulation, "player-drone")).toMatchObject({ order: "idle", moving: false });
    const weapons = new Set<string>();
    until(simulation, () => {
      for (const event of simulation.drainEvents()) {
        if (event.type !== "damage" || !event.attackerId.startsWith("player")) continue;
        weapons.add(event.attackerId.split("-")[1]!);
        expect(event.targetId.startsWith("player")).toBe(false);
      }
      return !owned(simulation, "enemy").length && !simulation.buildingSnapshot().length;
    });
    expect([...weapons].sort()).toEqual(["behemoth", "ghostrunner", "hornet"]);
    until(simulation, () => owned(simulation, "player").every(({ order }) => order === "idle"));
    for (const { kind, position } of owned(simulation, "player")) {
      if (kind !== "scout-drone") expect(metresFrom({ position }, 50)).toBeLessThan(12);
    }
  });

  test("small groups that meet at any distance are never caught by their own Behemoth, however often the order comes", () => {
    for (const gap of [6, 10, 16, 22]) {
      for (const behind of [3, 9]) {
        for (const repeat of [0, 10]) {
          const simulation = new LocalUnitSimulation([
            ...crowd("player", "ghostrunner", 3, -gap / 2), unit("player-behemoth", "behemoth", "player", -gap / 2 - behind),
            ...crowd("enemy", "ghostrunner", 3, gap / 2),
          ]);
          advance(simulation, "player", 40);
          for (let tick = 1; tick <= 150; tick += 1) {
            simulation.step();
            for (const event of simulation.drainEvents()) {
              if (event.type === "damage" && event.attackerId === "player-behemoth") {
                expect(event.targetId.startsWith("enemy")).toBe(true);
              }
            }
            if (repeat && tick % repeat === 0) advance(simulation, "player", 40);
          }
        }
      }
    }
  });

  test("a fight on the way through a gap that Behemoths fill does not end the march", () => {
    // A pass 8 m wide and 16 m long through a mountain across the map.
    const segments = 110;
    const row = segments + 1;
    const mountainMask = Float32Array.from({ length: row ** 2 }, (_, index) =>
      Math.abs(index % row * 2 - 110) <= 8 && Math.abs(Math.floor(index / row) * 2 - 110) > 4 ? 1 : 0);
    const simulation = new LocalUnitSimulation([
      ...[0, 4, 8].map((back, index) => unit(`behemoth-${index}`, "behemoth", "player", -30 - back)),
      unit("enemy", "scout-drone", "enemy", 14, 0, { health: 420, maxHealth: 420 }),
    ], [], { size: 220, segments, heights: new Float32Array(row ** 2), mountainMask });
    advance(simulation, "player", 60);
    until(simulation, () => owned(simulation, "player").every(({ order }) => order === "idle"), 90);
    for (const { position } of owned(simulation, "player")) expect(metresFrom({ position }, 60)).toBeLessThan(6);
  });

  test("a way that is shut during the march ends it, for a squad with Behemoths too", () => {
    const segments = 110;
    const row = segments + 1;
    const mountainMask = Float32Array.from({ length: row ** 2 }, (_, index) =>
      Math.abs(index % row * 2 - 110) <= 8 && Math.abs(Math.floor(index / row) * 2 - 110) > 4 ? 1 : 0);
    const simulation = new LocalUnitSimulation([
      ...crowd("player", "ghostrunner", 6, -62), ...crowd("player", "behemoth", 2, -58, 5),
      ...[14, 19, 24].map((z, index) => unit(`plug-${index}`, "behemoth", "player", -14, z)),
      unit("raider", "scout-drone", "enemy", -40, 0, { health: 1_500, maxHealth: 1_500 }),
    ], [], { size: 220, segments, heights: new Float32Array(row ** 2), mountainMask });
    const plugs = ["plug-0", "plug-1", "plug-2"];
    const squad = () => owned(simulation, "player").filter(({ id }) => !plugs.includes(id));
    simulation.dispatch("player", {
      type: "attack-move", unitIds: squad().map(({ id }) => id), target: toSimPoint(60, 0),
    });
    simulation.dispatch("player", { type: "move", unitIds: plugs, target: toSimPoint(0, 0) });
    expect(squad().every(({ order }) => order === "attack-move")).toBe(true);
    until(simulation, () => squad().every(({ order }) => order === "idle"));
  });

  test("marches past a shooter it cannot get at as fast as on a plain move", () => {
    const arrival = (type: "move" | "attack-move") => {
      // The Turret stands on a hill: every way up is longer than the runner goes for a fight.
      const segments = 60;
      const heights = new Float32Array((segments + 1) ** 2);
      for (let row = 0; row <= segments; row += 1) {
        for (let column = 0; column <= segments; column += 1) {
          if (Math.hypot(column * 2 - 60, row * 2 - 60 - 12) < 6) heights[row * (segments + 1) + column] = 14;
        }
      }
      const simulation = new LocalUnitSimulation(
        [unit("runner", "ghostrunner", "player", -30, -2, { health: 5_000, maxHealth: 5_000 })],
        [turret(0, 12)], { size: 120, segments, heights },
      );
      simulation.dispatch("player", { type, unitIds: ["runner"], target: toSimPoint(30, -2) });
      let ticks = 0;
      while (find(simulation, "runner")!.order !== "idle" && ticks < 600) { simulation.step(); ticks += 1; }
      expect(find(simulation, "runner")!.health).toBeLessThan(5_000);
      return ticks;
    };
    expect(arrival("attack-move")).toBeLessThanOrEqual(arrival("move") + 5);
  });

  test("turns on an enemy that shells it from out of its sight", () => {
    const simulation = new LocalUnitSimulation([
      unit("runner", "ghostrunner", "player", 0, 0, { health: 900, maxHealth: 900, speed: 1_000 }),
      unit("behemoth", "behemoth", "enemy", 0, 21),
    ]);
    simulation.dispatch("enemy", { type: "attack-ground", unitIds: ["behemoth"], target: toSimPoint(1, 0) });
    advance(simulation, "player", 24);
    until(simulation, () => find(simulation, "runner")!.health < 900);
    until(simulation, () => find(simulation, "runner")!.attackTargetId === "behemoth", 1);
  });

  test("an order repeated all through a fight costs no blows", () => {
    const blows = (repeat: boolean) => {
      const simulation = new LocalUnitSimulation([
        ...crowd("player", "ghostrunner", 6, -6),
        unit("wall", "scout-drone", "enemy", 0, 0, { health: 90_000, maxHealth: 90_000 }),
      ]);
      advance(simulation, "player", 30);
      for (let tick = 1; tick <= 200; tick += 1) {
        simulation.step();
        if (repeat && tick % 3 === 0) advance(simulation, "player", 30);
      }
      return 90_000 - find(simulation, "wall")!.health;
    };
    expect(blows(true)).toBeGreaterThan(blows(false) * 0.9);
  });

  test("everyone sent at a Command Center strikes it, on an attack-move and on an attack", () => {
    // On real ground, where a route may end a few millimetres from the spot it was asked for.
    const map = sharedMap(77, 6);
    const navigationTiles = new RecastNavigation(map).bake(
      Object.values(UNIT_DEFINITIONS).map(({ radius }) => radius * POSITION_SCALE));
    for (const type of ["attack-move", "attack"] as const) {
      for (const [index, { x, z }] of map.startingLocations.entries()) {
        const base: BuildingState = {
          ...turret(x, z), kind: "command-center", radius: 5_580, attackRadius: 5_580,
          health: 1_000_000, maxHealth: 1_000_000,
        };
        const inward = -1 / Math.hypot(x, z);
        const units = Array.from({ length: 12 }, (_, order) => {
          const out = (14 + Math.floor(order / 4) * 1.4) * inward;
          const side = (order % 4 - 1.5) * 1.4 * inward;
          return unit(`${index}-${order}`, "ghostrunner", "player", x + x * out - z * side, z + z * out + x * side);
        });
        const simulation = new LocalUnitSimulation(units, [base], map, {
          titaniumDeposits: map.titaniumDeposits, navigationTiles,
        });
        const unitIds = units.map(({ id }) => id);
        simulation.dispatch("player", type === "attack"
          ? { type, unitIds, targetId: base.id } : { type, unitIds, target: toSimPoint(x, z) });
        for (let tick = 0; tick < 200; tick += 1) simulation.step();
        simulation.drainEvents();
        const striking = new Set<string>();
        for (let tick = 0; tick < 30; tick += 1) {
          simulation.step();
          for (const event of simulation.drainEvents()) if (event.type === "damage") striking.add(event.attackerId);
        }
        expect(striking.size).toBe(units.length);
        simulation.dispose();
      }
    }
  }, 30_000);

  test("Behemoths in range open fire without waiting for the last one to come up", () => {
    const simulation = new LocalUnitSimulation([
      unit("near", "behemoth", "player", -34), unit("far", "behemoth", "player", -150),
    ], [turret(0)]);
    advance(simulation, "player", 0);
    until(simulation, () => find(simulation, "near")!.order === "attack-ground", 6);
  });

  test("units without a weapon cannot be sent on one", () => {
    const simulation = new LocalUnitSimulation([unit("drone", "scout-drone", "player", 0)]);
    expect(advance(simulation, "player", 20)).toBe(false);
  });

  test("replays identically", () => {
    const play = () => {
      const simulation = new LocalUnitSimulation([
        ...crowd("player", "ghostrunner", 10, -20), ...crowd("player", "behemoth", 1, -30),
        ...crowd("enemy", "hornet", 6, 20, 3.2),
      ]);
      advance(simulation, "player", 30);
      advance(simulation, "enemy", -30);
      for (let tick = 0; tick < 300; tick += 1) simulation.step();
      return simulation.stateHash();
    };
    expect(play()).toBe(play());
  });
});
