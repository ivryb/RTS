import { beforeAll, describe, expect, test } from "bun:test";
import { createCombatProofEncounter, ENEMY_PLAYER_ID } from "../src/combatProofEncounter";
import { LocalMatchSession } from "../src/matchSession";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import { FogOfWar } from "../src/sim/fogOfWar";
import { STARTING_TITANIUM, type TitaniumDepositState } from "../src/sim/harvesting";
import { initializeNavigation } from "../src/sim/navigation";
import { SIMULATION_TICK_SECONDS } from "../src/sim/simulationConstants";
import { createTrainedUnitState } from "../src/sim/production";
import { UNIT_DEFINITIONS, type UnitKind } from "../src/sim/unitDefinitions";
import {
  LocalUnitSimulation, POSITION_SCALE, toSimPoint,
  type BuildingState, type PlayerCommand, type SimulationOptions,
} from "../src/sim/units";
import { LOCAL_PLAYER_ID, toBuildingState, toUnitState } from "../src/unitSystem";
import { sharedMap } from "./generatedMaps";

beforeAll(() => initializeNavigation());

const unit = (id: string, kind: UnitKind, ownerId: string, x: number, z: number) =>
  createTrainedUnitState({ id, kind, ownerId, position: toSimPoint(x, z), facing: 0 });

const turret = (id: string, ownerId: string, x: number, z: number, health = 100): BuildingState => ({
  id, kind: "turret", ownerId, position: toSimPoint(x, z), rotation: 0, lifecycle: "active", constructionProgress: 1,
  radius: BUILDING_DEFINITIONS.turret.radius * POSITION_SCALE, health, maxHealth: 100,
});

const ore = (id: string, x: number, z: number): TitaniumDepositState => ({
  id, position: toSimPoint(x, z), radius: 2 * POSITION_SCALE, initialAmount: 500, amount: 500,
});

/** "me" against "foe" on open ground, in fog of war. */
const match = (units: ReturnType<typeof unit>[], buildings: BuildingState[] = [], options: SimulationOptions = {}) => {
  const simulation = new LocalUnitSimulation(units, buildings, undefined, { fogOfWar: true, ...options });
  return {
    simulation,
    order: (command: PlayerCommand, playerId = "me") => simulation.dispatch(playerId, command).accepted,
    run: (seconds: number) => {
      for (let tick = 0; tick < seconds / SIMULATION_TICK_SECONDS; tick += 1) simulation.step();
    },
    sees: (id: string, playerId = "me") => {
      const { units, buildings } = simulation.viewOf(playerId);
      return [...units, ...buildings].some((entity) => entity.id === id);
    },
    unit: (id: string) => simulation.snapshot().find((candidate) => candidate.id === id),
  };
};

describe("the grid", () => {
  const scoutAt = (x: number, z: number) => [unit("scout", "scout-drone", "me", x, z)];
  const { sightRange } = UNIT_DEFINITIONS["scout-drone"];

  test("shows a disc around a unit, and keeps what it leaves behind as explored", () => {
    const fog = new FogOfWar("me");
    fog.update(scoutAt(0, 0), []);
    for (const angle of [0, 0.4, 0.8, 1.57, 2.6, 4]) {
      const at = (metres: number) => toSimPoint(Math.cos(angle) * metres, Math.sin(angle) * metres);
      expect(fog.sees(at(sightRange - 3))).toBe(true);
      expect(fog.sees(at(sightRange + 4))).toBe(false);
      expect(fog.hasExplored(at(sightRange + 4))).toBe(false);
    }
    fog.update(scoutAt(100, 0), []);
    expect(fog.sees(toSimPoint(0, 0))).toBe(false);
    expect(fog.hasExplored(toSimPoint(0, 0))).toBe(true);
    expect(fog.sees(toSimPoint(100, 0))).toBe(true);
  });

  test("changes only when a unit enters another cell, appears or dies", () => {
    const fog = new FogOfWar("me");
    fog.update(scoutAt(0.5, 0.5), []);
    const { revision } = fog;
    fog.update(scoutAt(1.4, 0.7), []);
    fog.update([...scoutAt(1.4, 0.7), unit("other", "hornet", "foe", 90, 90)], []);
    expect(fog.revision).toBe(revision);
    fog.update(scoutAt(2.2, 0.7), []);
    expect(fog.revision).toBe(revision + 1);
    fog.update([], []);
    expect(fog.revision).toBe(revision + 2);
    expect(fog.sees(toSimPoint(0, 0))).toBe(false);
  });

  test("a large thing is seen by its edge, and in full only when all of it is", () => {
    const fog = new FogOfWar("me");
    fog.update(scoutAt(0, 0), []);
    const edge = toSimPoint(sightRange + 3, 0);
    expect(fog.sees(edge)).toBe(false);
    expect(fog.sees(edge, 6_000)).toBe(true);
    expect(fog.seesAll(edge, 6_000)).toBe(false);
    expect(fog.seesAll(toSimPoint(5, 5), 6_000)).toBe(true);
  });

  test("holds at the corners of the largest map, and its explored ground survives being sent", () => {
    const fog = new FogOfWar("me");
    fog.update([unit("a", "scout-drone", "me", -190, -190), unit("b", "hornet", "me", 190, 190)], []);
    fog.update([unit("a", "scout-drone", "me", 190, -190)], []);
    for (const [x, z] of [[-190, -190], [190, 190], [190, -190]] as const) {
      expect(fog.hasExplored(toSimPoint(x, z))).toBe(true);
    }
    expect(fog.hasExplored(toSimPoint(-190, 190))).toBe(false);
    const reloaded = new FogOfWar("me");
    reloaded.recall(JSON.parse(JSON.stringify(fog.exploredRows())));
    reloaded.update([unit("a", "scout-drone", "me", 190, -190)], []);
    expect(reloaded.cells).toEqual(fog.cells);
  });
});

test("the Scout Drone sees farthest of the units, and a Behemoth less far than it fires", () => {
  const sights = Object.values(UNIT_DEFINITIONS).map(({ sightRange }) => sightRange);
  expect(Math.max(...sights)).toBe(UNIT_DEFINITIONS["scout-drone"].sightRange);
  const { sightRange, attackRange } = UNIT_DEFINITIONS.behemoth;
  expect(sightRange).toBeLessThan(attackRange!);
});

describe("the enemy in the fog", () => {
  test("a unit appears when it comes into sight and is gone when it leaves", () => {
    const { order, run, sees } = match([
      unit("guard", "ghostrunner", "me", 0, 0), unit("spy", "scout-drone", "foe", 60, 0),
    ]);
    expect(sees("spy")).toBe(false);
    expect(order({ type: "attack", unitIds: ["guard"], targetId: "spy" })).toBe(false);
    order({ type: "move", unitIds: ["spy"], target: toSimPoint(17, 0) }, "foe");
    run(8);
    expect(sees("spy")).toBe(true);
    // The drone sees farther, so it had the guard in view from outside the guard's own sight.
    expect(sees("guard", "foe")).toBe(true);
    order({ type: "move", unitIds: ["spy"], target: toSimPoint(60, 0) }, "foe");
    run(8);
    expect(sees("spy")).toBe(false);
  });

  test("a chaser goes to where its prey was last seen, and gives up there", () => {
    const { order, run, sees, unit: find } = match([
      unit("hunter", "ghostrunner", "me", 0, 0), unit("prey", "scout-drone", "foe", 16, 0),
    ]);
    order({ type: "move", unitIds: ["prey"], target: toSimPoint(110, 0) }, "foe");
    expect(order({ type: "attack", unitIds: ["hunter"], targetId: "prey" })).toBe(true);
    run(14);
    expect(sees("prey")).toBe(false);
    const { x } = find("hunter")!.position;
    expect(find("hunter")).toMatchObject({ order: "idle", moving: false });
    expect(x).toBeGreaterThan(10_000);
    expect(x).toBeLessThan(80_000);
  });

  test("a group that loses its prey comes to rest together", () => {
    const hunters = ["a", "b", "c", "d"];
    const { order, run, sees, unit: find } = match([
      ...hunters.map((id, index) => unit(id, "hornet", "me", 0, index * 3)), unit("prey", "scout-drone", "foe", 18, 4),
    ]);
    order({ type: "move", unitIds: ["prey"], target: toSimPoint(110, 0) }, "foe");
    expect(order({ type: "attack", unitIds: hunters, targetId: "prey" })).toBe(true);
    run(40);
    expect(find("prey")).toBeDefined();
    expect(sees("prey")).toBe(false);
    for (const id of hunters) expect(find(id)).toMatchObject({ order: "idle", moving: false });
  });

  test("units leave alone what they do not see, and a shot out of the dark gives its shooter away", () => {
    // It outranges its own sight, so a drone spots for it.
    const { simulation, order, run, sees } = match([
      unit("target", "ghostrunner", "me", 0, 0),
      unit("artillery", "behemoth", "foe", 20.5, 0), unit("spotter", "scout-drone", "foe", 25, 20),
    ]);
    run(1);
    expect(sees("artillery")).toBe(false);
    expect(order({ type: "attack", unitIds: ["artillery"], targetId: "target" }, "foe")).toBe(true);
    let shot = false;
    for (let tick = 0; tick < 100 && !shot; tick += 1) {
      simulation.step();
      shot = simulation.drainEvents().some((event) =>
        event.type === "weapon-fired" && event.attackerId === "artillery" && !event.hiddenFrom?.includes("me"));
    }
    expect(shot).toBe(true);
    expect(sees("artillery")).toBe(true);
    expect(sees("spotter")).toBe(false);
  });

  test("a fight far from a player is hidden from them, and only from them", () => {
    const { simulation, order } = match([
      unit("far", "ghostrunner", "me", -80, 0),
      unit("one", "ghostrunner", "foe", 60, 0), unit("other", "ghostrunner", "third", 64, 0),
    ]);
    order({ type: "attack", unitIds: ["one"], targetId: "other" }, "foe");
    for (let tick = 0; tick < 30; tick += 1) simulation.step();
    const events = simulation.drainEvents();
    expect(events.some(({ type }) => type === "damage")).toBe(true);
    for (const { hiddenFrom } of events) expect(hiddenFrom).toEqual(["me"]);
    const session = new LocalMatchSession("me", simulation);
    session.advance(1);
    expect(session.readFrame(0)!.events).toEqual([]);
  });
});

describe("what a player remembers", () => {
  test("a building stays as last seen until its place is seen again", () => {
    const { simulation, order, run, sees } = match(
      [unit("scout", "scout-drone", "me", 0, 0), unit("rogue", "ghostrunner", "third", 6, 100), unit("rogue-2", "ghostrunner", "third", 9, 100)],
      [turret("wall", "foe", 0, 28, 30)],
    );
    expect(sees("wall")).toBe(true);
    order({ type: "move", unitIds: ["scout"], target: toSimPoint(0, -70) });
    run(10);
    expect(sees("wall")).toBe(true);
    // Someone else destroys it meanwhile.
    order({ type: "attack-move", unitIds: ["rogue", "rogue-2"], target: toSimPoint(6, 32) }, "third");
    run(45);
    expect(simulation.buildingSnapshot()).toEqual([]);
    expect(simulation.viewOf("me").buildings).toMatchObject([{ id: "wall", health: 30 }]);
    order({ type: "move", unitIds: ["scout"], target: toSimPoint(0, 0) });
    run(10);
    expect(sees("wall")).toBe(false);
  });

  test("attackers sent at a building that is gone go there and find out", () => {
    const { simulation, order, run, unit: find } = match(
      [unit("soldier", "ghostrunner", "me", 0, 0), unit("rogue", "ghostrunner", "third", 6, 110)],
      [turret("wall", "foe", 0, 15, 20)],
    );
    order({ type: "move", unitIds: ["soldier"], target: toSimPoint(0, -40) });
    run(8);
    order({ type: "attack-move", unitIds: ["rogue"], target: toSimPoint(6, 19) }, "third");
    run(20);
    expect(simulation.buildingSnapshot()).toEqual([]);
    order({ type: "move", unitIds: ["rogue"], target: toSimPoint(6, 110) }, "third");
    run(20);
    expect(order({ type: "attack", unitIds: ["soldier"], targetId: "wall" })).toBe(true);
    expect(find("soldier")).toMatchObject({ order: "attack-move" });
    run(20);
    expect(find("soldier")!.position.z).toBeGreaterThan(5_000);
    expect(simulation.viewOf("me").buildings).toEqual([]);
  });

  test("attackers already on their way when it is destroyed go there too", () => {
    const { simulation, order, run, unit: find } = match(
      [unit("soldier", "ghostrunner", "me", 0, 0), unit("rogue", "ghostrunner", "third", 6, 100), unit("rogue-2", "ghostrunner", "third", 9, 100)],
      [turret("wall", "foe", 0, 15, 30)],
    );
    order({ type: "move", unitIds: ["soldier"], target: toSimPoint(0, -110) });
    run(15);
    order({ type: "attack-move", unitIds: ["rogue", "rogue-2"], target: toSimPoint(6, 19) }, "third");
    run(9);
    expect(order({ type: "attack", unitIds: ["soldier"], targetId: "wall" })).toBe(true);
    while (simulation.buildingSnapshot().length && simulation.currentTick < 1_000) simulation.step();
    expect(simulation.viewOf("me").buildings).toMatchObject([{ id: "wall" }]);
    run(1);
    expect(find("soldier")).toMatchObject({ order: "attack-move", moving: true });
  });

  test("ore is known once found, with the amount it had then", () => {
    const { simulation, order, run } = match(
      [
        unit("scout", "scout-drone", "me", 0, 0), unit("miner", "scout-drone", "foe", 60, 8),
      ],
      [{ ...turret("base", "foe", 80, 0), kind: "command-center", radius: 7_000 }],
      { titaniumDeposits: [ore("near", 10, 0), ore("far", 60, 0)] },
    );
    expect(order({ type: "gather", unitIds: ["scout"], depositId: "far" })).toBe(false);
    expect(order({ type: "gather", unitIds: ["scout"], depositId: "near" })).toBe(true);
    expect(order({ type: "gather", unitIds: ["miner"], depositId: "far" }, "foe")).toBe(true);
    run(20);
    const farAmount = (playerId: string) =>
      simulation.viewOf(playerId).titaniumDeposits.find(({ id }) => id === "far")!.amount;
    expect(farAmount("foe")).toBeLessThan(500);
    expect(farAmount("me")).toBe(500);
    order({ type: "move", unitIds: ["scout"], target: toSimPoint(35, 0) });
    run(8);
    expect(farAmount("me")).toBe(farAmount("foe"));
  });

  test("the enemy's stockpile stays secret until the match is over", () => {
    const { simulation } = match(
      [unit("mine", "ghostrunner", "me", 0, 0), unit("theirs", "ghostrunner", "foe", 90, 0)],
      [
        { ...turret("home", "me", 0, 20), kind: "command-center" },
        { ...turret("away", "foe", 90, 20), kind: "command-center" },
      ],
      { startingTitanium: { me: 100, foe: 300 }, commandCenterElimination: ["me", "foe"] },
    );
    simulation.step();
    expect(simulation.viewOf("me")).toMatchObject({ playerTitanium: { me: 100 } });
    expect(simulation.viewOf("me").playerTitanium).not.toHaveProperty("foe");
    simulation.surrender("foe");
    simulation.step();
    expect(simulation.matchResult?.winnerId).toBe("me");
    expect(simulation.viewOf("me").playerTitanium).toEqual({ me: 100, foe: 300 });
    expect(simulation.viewOf("me").units).toHaveLength(2);
  });
});

test("a building goes up only on ground in sight, all of it", () => {
  const { order } = match([unit("scout", "scout-drone", "me", 0, 0)], [], { startingTitanium: { me: 5_000 } });
  const { sightRange } = UNIT_DEFINITIONS["scout-drone"];
  const build = (x: number) =>
    order({ type: "build", unitIds: ["scout"], kind: "turret", target: toSimPoint(x, 0), rotation: 0 });
  expect(build(sightRange + 10)).toBe(false);
  // Its middle is in sight, but not its far side.
  expect(build(sightRange + 1.5)).toBe(false);
  expect(build(sightRange - 8)).toBe(true);
});

describe("orders queued with Shift", () => {
  // Hornets, because these push each other off a shared spot forever.
  const hornets = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const near = (state: { position: { x: number; z: number } } | undefined, x: number, z: number) =>
    Math.hypot(state!.position.x / POSITION_SCALE - x, state!.position.z / POSITION_SCALE - z);

  test("an attack is passed over when its target is out of sight by its turn", () => {
    const { order, run, sees, unit: find } = match([unit("a", "ghostrunner", "me", 0, 0), unit("prey", "scout-drone", "foe", 0, 14)]);
    order({ type: "move", unitIds: ["a"], target: toSimPoint(0, -30) });
    expect(order({ type: "attack", unitIds: ["a"], targetId: "prey", queue: true })).toBe(true);
    order({ type: "move", unitIds: ["a"], target: toSimPoint(-20, -30), queue: true });
    order({ type: "move", unitIds: ["prey"], target: toSimPoint(0, 80) }, "foe");
    while (find("a")!.queuedOrders?.length === 2) run(0.1);
    expect(sees("prey")).toBe(false);
    expect(find("a")).toMatchObject({ order: "move", destination: toSimPoint(-20, -30) });
    expect(find("a")!.queuedOrders).toBeUndefined();
    // Nor can a new one be queued against what is not in sight.
    expect(order({ type: "attack", unitIds: ["a"], targetId: "prey", queue: true })).toBe(false);
  });

  test("a chaser looks where its prey vanished before its next order", () => {
    const { order, run, unit: find } = match([unit("a", "ghostrunner", "me", 0, 0), unit("prey", "scout-drone", "foe", 0, 16)]);
    order({ type: "attack", unitIds: ["a"], targetId: "prey" });
    order({ type: "move", unitIds: ["a"], target: toSimPoint(30, 0), queue: true });
    order({ type: "move", unitIds: ["prey"], target: toSimPoint(0, 160) }, "foe");
    for (let tick = 0; find("a")!.order !== "attack-move" && tick < 300; tick += 1) run(0.1);
    const { destination, queuedOrders } = find("a")!;
    expect(destination!.z).toBeGreaterThan(16 * POSITION_SCALE);
    expect(queuedOrders).toHaveLength(1);
    for (let tick = 0; find("a")!.order !== "move" && tick < 600; tick += 1) run(0.1);
    expect(near(find("a"), destination!.x / POSITION_SCALE, destination!.z / POSITION_SCALE)).toBeLessThan(2);
    run(40);
    expect(near(find("a"), 30, 0)).toBeLessThan(1);
  });

  test("a group finds out together that a remembered building is gone, and goes on", () => {
    const { simulation, order, run, unit: find } = match(
      [...hornets.map((id, index) => unit(id, "hornet", "me", index * 1.8, 0)), unit("rogue", "ghostrunner", "third", 6, 100), unit("rogue-2", "ghostrunner", "third", 9, 100)],
      [turret("wall", "foe", 0, 15, 30)],
    );
    order({ type: "move", unitIds: hornets, target: toSimPoint(0, -130) });
    order({ type: "attack", unitIds: hornets, targetId: "wall", queue: true });
    order({ type: "move", unitIds: hornets, target: toSimPoint(40, 15), queue: true });
    run(5);
    order({ type: "attack-move", unitIds: ["rogue", "rogue-2"], target: toSimPoint(6, 19) }, "third");
    while (simulation.buildingSnapshot().length && simulation.currentTick < 1_000) simulation.step();
    order({ type: "move", unitIds: ["rogue", "rogue-2"], target: toSimPoint(6, 160) }, "third");
    expect(simulation.viewOf("me").buildings).toMatchObject([{ id: "wall" }]);
    const states = () => hornets.map((id) => find(id)!);
    for (let tick = 0; states().some(({ queuedOrders }) => queuedOrders?.length === 2) && tick < 600; tick += 1) run(0.1);
    expect(states().map(({ queuedOrders }) => queuedOrders?.length)).toEqual(hornets.map(() => 1));
    for (let tick = 0; states().some(({ queuedOrders }) => queuedOrders) && tick < 600; tick += 1) run(0.1);
    expect(simulation.viewOf("me").buildings).toEqual([]);
    run(20);
    for (const state of states()) {
      expect(state.order).toBe("idle");
      expect(near(state, 40, 15)).toBeLessThan(8);
    }
  });

  test("a building is refused out of sight, and leaves the queue as it was", () => {
    const { simulation, order, unit: find } = match([unit("scout", "scout-drone", "me", 0, 0)], [], { startingTitanium: { me: 5_000 } });
    const build = (x: number) =>
      order({ type: "build", unitIds: ["scout"], kind: "turret", target: toSimPoint(x, 0), rotation: 0, queue: true });
    order({ type: "move", unitIds: ["scout"], target: toSimPoint(0, 80) });
    expect(build(UNIT_DEFINITIONS["scout-drone"].sightRange + 10)).toBe(false);
    expect(find("scout")!.queuedOrders).toBeUndefined();
    expect(simulation.titaniumSnapshot()).toEqual({ me: 5_000 });
    expect(build(12)).toBe(true);
    expect(find("scout")!.queuedOrders).toHaveLength(1);
  });

  test("a Behemoth shelling the dark goes on after a volley, and gives away nobody it missed", () => {
    const { order, run, sees, unit: find } = match([unit("gun", "behemoth", "me", 0, 0), unit("hidden", "behemoth", "foe", 0, 24)]);
    expect(sees("hidden")).toBe(false);
    order({ type: "attack-ground", unitIds: ["gun"], target: toSimPoint(0, 21.5) });
    order({ type: "move", unitIds: ["gun"], target: toSimPoint(0, -20), queue: true });
    for (let tick = 0; find("gun")!.order !== "move" && tick < 200; tick += 1) run(0.1);
    expect(find("gun")).toMatchObject({ order: "move" });
    expect(find("gun")!.queuedOrders).toBeUndefined();
  });
});

describe("the computer opponent in the fog", () => {
  const PLAYERS = [LOCAL_PLAYER_ID, ENEMY_PLAYER_ID];
  /** The match the game opens with, on its real map. */
  const openMatch = (aiPlayerIds: string[], seed: number) => {
    const map = sharedMap(seed, 6);
    const { units, buildings } = createCombatProofEncounter(map);
    return new LocalUnitSimulation(units.map(toUnitState), buildings.map((building) => toBuildingState(building, map.size)), map, {
      commandCenterElimination: PLAYERS,
      titaniumDeposits: map.titaniumDeposits,
      startingTitanium: Object.fromEntries(PLAYERS.map((player) => [player, STARTING_TITANIUM])),
      fogOfWar: true,
      aiPlayerIds,
    });
  };

  test("finds an idle player's base with a Scout Drone before it attacks, and destroys it", () => {
    const simulation = openMatch([ENEMY_PLAYER_ID], 77);
    const base = simulation.buildingSnapshot().find(({ ownerId }) => ownerId === LOCAL_PLAYER_ID)!;
    const knowsBase = () => simulation.viewOf(ENEMY_PLAYER_ID).buildings.some(({ id }) => id === base.id);
    expect(knowsBase()).toBe(false);
    while (!knowsBase() && simulation.currentTick < 4 * 600) simulation.step();
    expect(knowsBase()).toBe(true);
    const nearBase = simulation.snapshot().filter(({ ownerId, position }) => ownerId === ENEMY_PLAYER_ID
      && Math.hypot(position.x - base.position.x, position.z - base.position.z) < 60_000);
    expect(nearBase.map(({ kind }) => kind)).toEqual(["scout-drone"]);
    // Its army does not run to the explorer's help. A new player gets time to build up before the first wave.
    const soldiers = () => simulation.snapshot().filter(({ ownerId, attackDamage }) => ownerId === ENEMY_PLAYER_ID && attackDamage);
    while (simulation.currentTick < 200 * 10) {
      simulation.step();
      if (simulation.currentTick % 50) continue;
      expect(Math.min(...soldiers().map(({ position }) =>
        Math.hypot(position.x - base.position.x, position.z - base.position.z)))).toBeGreaterThan(90_000);
    }
    while (!simulation.matchResult && simulation.currentTick < 12 * 600) simulation.step();
    expect(simulation.matchResult).toMatchObject({ winnerId: ENEMY_PLAYER_ID });
  }, 60_000);

  test("plays the same match twice against itself, to a winner", () => {
    const [first, second] = [1, 2].map(() => {
      const simulation = openMatch(PLAYERS, 777);
      while (!simulation.matchResult && simulation.currentTick < 15 * 600) simulation.step();
      return simulation;
    });
    expect(first!.matchResult?.winnerId).toBeDefined();
    for (const player of PLAYERS) {
      const stats = first!.matchResult!.stats[player]!;
      expect(stats.titaniumMined).toBeGreaterThan(1_000);
      expect(stats.enemyUnitsDestroyed).toBeGreaterThan(5);
    }
    expect(second!.stateHash()).toBe(first!.stateHash());
  }, 60_000);
});
