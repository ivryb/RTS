import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import type { TitaniumDepositState } from "../src/sim/harvesting";
import { initializeNavigation } from "../src/sim/navigation";
import { createTrainedUnitState } from "../src/sim/production";
import type { UnitKind } from "../src/sim/unitDefinitions";
import {
  LocalUnitSimulation, MAX_QUEUED_ORDERS, toSimPoint, type BuildingState, type PlayerCommand, type UnitState,
} from "../src/sim/units";

beforeAll(() => initializeNavigation());

const simulations: LocalUnitSimulation[] = [];
afterEach(() => { for (const sim of simulations.splice(0)) sim.dispose(); });

const unit = (id: string, kind: UnitKind, x: number, z = 0, changes: Partial<UnitState> = {}) => ({
  ...createTrainedUnitState({ id, kind, ownerId: "player", position: toSimPoint(x, z), facing: 0 }), ...changes,
});
const enemy = (id: string, x: number, z = 0) => unit(id, "scout-drone", x, z, { ownerId: "enemy" });
const center = (x = 30, z = 0): BuildingState => ({
  id: "center", kind: "command-center", ownerId: "player", lifecycle: "active", constructionProgress: 1,
  position: toSimPoint(x, z), radius: 5580, rotation: 0, health: 2500, maxHealth: 2500,
});
const ore = (id = "ore", amount = 500, x = 0, z = 0): TitaniumDepositState => ({
  id, position: toSimPoint(x, z), radius: 3000, amount, initialAmount: amount,
});
const match = (
  units: UnitState[], { buildings = [], deposits = [] }: { buildings?: BuildingState[]; deposits?: TitaniumDepositState[] } = {},
) => {
  const sim = new LocalUnitSimulation(units, buildings, undefined, {
    titaniumDeposits: deposits, startingTitanium: { player: 10_000 },
  });
  simulations.push(sim);
  return sim;
};
const find = (sim: LocalUnitSimulation, id: string) => sim.snapshot().find((other) => other.id === id);
const until = (sim: LocalUnitSimulation, condition: () => boolean, seconds = 90) => {
  for (let tick = 0; tick < seconds * 10 && !condition(); tick += 1) sim.step();
  expect(condition()).toBe(true);
};
const metresFrom = (sim: LocalUnitSimulation, id: string, x: number, z = 0) => {
  const { position } = find(sim, id)!;
  return Math.hypot(position.x / 1000 - x, position.z / 1000 - z);
};
const order = (sim: LocalUnitSimulation, command: PlayerCommand) => sim.dispatch("player", command).accepted;
const move = (x: number, z = 0, queue = true, unitIds = ["a"]): PlayerCommand =>
  ({ type: "move", unitIds, target: toSimPoint(x, z), queue });
const turret = (x: number, z = 0, unitIds = ["a"]): PlayerCommand =>
  ({ type: "build", unitIds, kind: "turret", target: toSimPoint(x, z), rotation: 0, queue: true });
const gather = (depositId = "ore", unitIds = ["a"]): PlayerCommand => ({ type: "gather", unitIds, depositId, queue: true });
const turrets = (sim: LocalUnitSimulation) => sim.buildingSnapshot().filter(({ kind }) => kind === "turret");

describe("queued orders", () => {
  test("a unit walks its queued moves in turn, and an idle one starts at once", () => {
    const sim = match([unit("a", "ghostrunner", 0)]);
    expect(order(sim, move(10))).toBe(true);
    expect(find(sim, "a")).toMatchObject({ order: "move", destination: toSimPoint(10, 0) });
    expect(find(sim, "a")!.queuedOrders).toBeUndefined();
    order(sim, move(10, 10));
    order(sim, move(0, 10));
    expect(find(sim, "a")!.queuedOrders).toHaveLength(2);
    for (const [x, z] of [[10, 0], [10, 10], [0, 10]] as const) until(sim, () => metresFrom(sim, "a", x, z) < 0.5);
    until(sim, () => find(sim, "a")!.order === "idle", 1);
    expect(find(sim, "a")!.destination).toBeUndefined();
  });

  test("a group holds its formation over every leg", () => {
    const ids = ["a", "b", "c", "d"];
    const sim = match(ids.map((id, index) => unit(id, "ghostrunner", index * 1.4)));
    order(sim, move(15, 0, true, ids));
    order(sim, move(15, 20, true, ids));
    until(sim, () => sim.snapshot().every((one) => one.order === "idle"));
    for (const id of ids) expect(metresFrom(sim, id, 15, 20)).toBeLessThan(4);
    const places = sim.snapshot().map(({ position }) => position);
    for (const [index, a] of places.entries()) for (const b of places.slice(index + 1)) {
      expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(900);
    }
  });

  test("a queued attack-move passes the enemy on the first leg and fights the one on the second", () => {
    const sim = match([unit("a", "ghostrunner", 0), enemy("ignored", 10, 3), enemy("met", 60, 13)]);
    order(sim, move(50));
    order(sim, { type: "attack-move", unitIds: ["a"], target: toSimPoint(70, 20), queue: true });
    until(sim, () => find(sim, "a")!.order === "attack-move");
    expect(find(sim, "ignored")!.health).toBe(find(sim, "ignored")!.maxHealth);
    until(sim, () => !find(sim, "met"));
    until(sim, () => find(sim, "a")!.order === "idle");
    expect(metresFrom(sim, "a", 70, 20)).toBeLessThan(0.5);
    expect(find(sim, "ignored")!.health).toBe(find(sim, "ignored")!.maxHealth);
  });

  test("a Scout builds, then mines", () => {
    const sim = match([unit("a", "scout-drone", 12)], { buildings: [center()], deposits: [ore()] });
    const before = sim.titaniumSnapshot().player!;
    order(sim, turret(12, 8));
    expect(sim.titaniumSnapshot().player).toBe(before - BUILDING_DEFINITIONS.turret.titaniumCost);
    order(sim, gather());
    expect(find(sim, "a")).toMatchObject({ order: "build", queuedOrders: [{ type: "gather", depositId: "ore" }] });
    until(sim, () => turrets(sim)[0]!.lifecycle === "active");
    until(sim, () => find(sim, "a")!.harvest?.phase === "extracting");
  });

  test("a Scout builds several sites in the order they were placed", () => {
    const sim = match([unit("a", "scout-drone", 0)]);
    for (const x of [8, 18, 28]) expect(order(sim, turret(x))).toBe(true);
    expect(turrets(sim)).toHaveLength(3);
    for (let built = 1; built <= 3; built += 1) {
      until(sim, () => turrets(sim).filter(({ lifecycle }) => lifecycle === "active").length === built);
      expect(turrets(sim).map(({ lifecycle }) => lifecycle === "active")).toEqual([0, 1, 2].map((index) => index < built));
    }
  });

  test("a Scout joins a site after its move, and passes over one that is finished by then", () => {
    const sim = match([unit("a", "scout-drone", 0), unit("b", "scout-drone", 25)]);
    order(sim, turret(30, 0, ["b"]));
    const [{ id: buildingId }] = turrets(sim) as [BuildingState];
    order(sim, move(0, 6));
    expect(order(sim, { type: "resume-construction", unitIds: ["a"], buildingId, queue: true })).toBe(true);
    until(sim, () => find(sim, "a")!.constructionTargetId === buildingId);

    const late = match([unit("a", "scout-drone", 0), unit("b", "scout-drone", 25)]);
    order(late, turret(30, 0, ["b"]));
    order(late, move(-150));
    order(late, { type: "resume-construction", unitIds: ["a"], buildingId: turrets(late)[0]!.id, queue: true });
    order(late, move(-150, 10));
    until(late, () => turrets(late)[0]!.lifecycle === "active");
    until(late, () => find(late, "a")!.order === "idle");
    expect(metresFrom(late, "a", -150, 10)).toBeLessThan(0.5);
  });

  test("a unit moves on once its target is dead, and skips a target that somebody else killed", () => {
    const sim = match([unit("a", "ghostrunner", 0), unit("b", "ghostrunner", 13, 2), enemy("first", 6), enemy("second", 14)]);
    order(sim, { type: "attack", unitIds: ["a"], targetId: "first", queue: true });
    order(sim, { type: "attack", unitIds: ["a"], targetId: "second", queue: true });
    order(sim, move(0, 12));
    order(sim, { type: "attack", unitIds: ["b"], targetId: "second" });
    until(sim, () => !find(sim, "first") && !find(sim, "second"));
    until(sim, () => find(sim, "a")!.order === "idle");
    expect(metresFrom(sim, "a", 0, 12)).toBeLessThan(0.5);
  });

  test("a mining Scout delivers its load before the next order", () => {
    const sim = match([unit("a", "scout-drone", 8)], { buildings: [center()], deposits: [ore()] });
    order(sim, gather());
    until(sim, () => find(sim, "a")!.harvest?.phase === "extracting");
    const before = sim.titaniumSnapshot().player!;
    order(sim, move(10, 20));
    until(sim, () => find(sim, "a")!.order === "move");
    expect(sim.titaniumSnapshot().player).toBe(before + 20);
    until(sim, () => find(sim, "a")!.order === "idle");
    expect(metresFrom(sim, "a", 10, 20)).toBeLessThan(0.5);
  });

  test("a Scout passes over a deposit that ran out, and delivers from one it empties, before the next", () => {
    const sim = match([unit("a", "scout-drone", 8), unit("b", "scout-drone", 6, 14)], {
      buildings: [center()], deposits: [ore("small", 10), ore("other", 10, 0, 14), ore("last", 500, 0, 28)],
    });
    order(sim, gather("other", ["b"]));
    for (const id of ["small", "other", "last"]) order(sim, gather(id));
    until(sim, () => find(sim, "a")!.harvest?.depositId === "last");
    expect(sim.depositSnapshot().filter(({ amount }) => amount > 0).map(({ id }) => id)).toEqual(["last"]);
    until(sim, () => find(sim, "a")!.harvest?.phase === "extracting");
    expect(sim.titaniumSnapshot().player).toBe(10_020);
  });

  test("a Behemoth shells each spot at least once and goes on when nobody is left there", () => {
    const sim = match([unit("a", "behemoth", 0), enemy("prey", 15)]);
    const shots: number[] = [];
    const shell = (x: number, z: number) =>
      order(sim, { type: "attack-ground", unitIds: ["a"], target: toSimPoint(x, z), queue: true });
    shell(0, 15);
    shell(15, 0);
    order(sim, move(-10));
    until(sim, () => {
      for (const event of sim.drainEvents()) if (event.type === "weapon-fired") shots.push(event.target.x);
      return metresFrom(sim, "a", -10) < 0.5;
    });
    expect(shots[0]).toBe(0);
    expect(shots.filter((x) => x === 0)).toHaveLength(1);
    expect(shots).toContain(15_000);
    expect(find(sim, "prey")).toBeUndefined();
  });

  test("an attack that never finds a way to its target makes room for the next order", () => {
    // Walled in by Turrets that all but touch.
    const wall = Array.from({ length: 10 }, (_, index): BuildingState => ({
      id: `wall-${index}`, kind: "turret", ownerId: "enemy", lifecycle: "constructing", constructionProgress: 0.1,
      position: toSimPoint(40 + Math.cos(index * Math.PI / 5) * 5.8, Math.sin(index * Math.PI / 5) * 5.8),
      radius: 1_800, attackRadius: 1_800, rotation: 0, health: 600, maxHealth: 600,
    }));
    const sim = match([unit("a", "ghostrunner", 0), enemy("prey", 40)], { buildings: wall });
    order(sim, { type: "attack", unitIds: ["a"], targetId: "prey" });
    for (let tick = 0; tick < 200; tick += 1) sim.step();
    expect(find(sim, "a")).toMatchObject({ order: "attack", attackTargetId: "prey" });
    order(sim, move(0, 15));
    until(sim, () => find(sim, "a")!.order === "move", 15);
    until(sim, () => metresFrom(sim, "a", 0, 15) < 0.5);
  });

  test("those who wait for a place round a target stay while their own side strikes it", () => {
    const target: BuildingState = {
      id: "target", kind: "turret", ownerId: "enemy", lifecycle: "constructing", constructionProgress: 0.1,
      position: toSimPoint(20, 0), radius: 1_800, attackRadius: 1_800, rotation: 0, health: 1_000_000, maxHealth: 1_000_000,
    };
    const ids = Array.from({ length: 40 }, (_, index) => `runner-${index}`);
    const sim = match(ids.map((id, index) => unit(id, "ghostrunner", -(index % 8) * 1.4, Math.floor(index / 8) * 1.4)), { buildings: [target] });
    order(sim, { type: "attack", unitIds: ids, targetId: "target" });
    order(sim, move(-20, 0, true, ids));
    for (let tick = 0; tick < 250; tick += 1) sim.step();
    expect(sim.snapshot().filter(({ attacking }) => attacking).length).toBeLessThan(ids.length);
    expect(sim.snapshot().every((one) => one.order === "attack")).toBe(true);
  });

  test.each<[string, PlayerCommand]>([
    ["a plain move", move(-20, 0, false)],
    ["Stop", { type: "stop", unitIds: ["a"] }],
    ["a plain gather", { type: "gather", unitIds: ["a"], depositId: "ore" }],
    ["a plain build", { type: "build", unitIds: ["a"], kind: "turret", target: toSimPoint(-20, 0), rotation: 0 }],
  ])("%s clears the queue", (_, command) => {
    const sim = match([unit("a", "scout-drone", 8)], { deposits: [ore()] });
    for (const x of [15, 20, 25]) order(sim, move(x));
    expect(order(sim, command)).toBe(true);
    expect(find(sim, "a")!.queuedOrders).toBeUndefined();
  });

  test("an order that nobody can carry out leaves the queue alone", () => {
    const sim = match([unit("a", "ghostrunner", 0), enemy("prey", 60)], { deposits: [ore("ore", 500, 0, 30)] });
    order(sim, move(10));
    order(sim, move(20));
    expect(order(sim, gather())).toBe(false);
    expect(order(sim, { type: "attack", unitIds: ["a"], targetId: "nobody", queue: true })).toBe(false);
    expect(sim.dispatch("enemy", { type: "move", unitIds: ["a"], target: toSimPoint(0, 0), queue: true }).accepted).toBe(false);
    expect(find(sim, "a")!.queuedOrders).toHaveLength(1);
  });

  test("a full queue takes no more", () => {
    const sim = match([unit("a", "ghostrunner", 0)]);
    order(sim, move(50));
    for (let index = 0; index < MAX_QUEUED_ORDERS; index += 1) expect(order(sim, move(index))).toBe(true);
    expect(order(sim, move(0))).toBe(false);
    expect(find(sim, "a")!.queuedOrders).toHaveLength(MAX_QUEUED_ORDERS);
  });

  test("the same orders give the same match", () => {
    const [first, second] = [1, 2].map(() => {
      const sim = match([unit("a", "scout-drone", 8), unit("b", "ghostrunner", 12), enemy("prey", 30, 10)], {
        buildings: [center()], deposits: [ore()],
      });
      order(sim, turret(10, 10));
      order(sim, gather());
      order(sim, move(20, 20));
      order(sim, { type: "attack-move", unitIds: ["b"], target: toSimPoint(30, 20), queue: true });
      order(sim, { type: "attack-move", unitIds: ["b"], target: toSimPoint(0, 20), queue: true });
      for (let tick = 0; tick < 600; tick += 1) sim.step();
      return sim.stateHash();
    });
    expect(second).toBe(first!);
  });
});
