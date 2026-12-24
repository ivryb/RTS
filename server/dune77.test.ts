import { describe, expect, test } from "bun:test";
import { flush, TestRoomHost } from "@dune77/multiplayer/testing";
import { generateMap } from "../src/map";
import { DUNE77_VERSION, type Dune77Types } from "../src/multiplayer/protocol";
import { STARTING_TITANIUM } from "../src/sim/harvesting";
import { initializeNavigation } from "../src/sim/navigation";
import { createTrainedUnitState } from "../src/sim/production";
import { UNIT_DEFINITIONS } from "../src/sim/unitDefinitions";
import { LocalUnitSimulation, type BuildingState, type PlayerCommand, type SimPoint } from "../src/sim/units";
import { usedNavigationBytes } from "../tests/navigationMemory";
import { bakeMap } from "./bakeMaps";
import { createDune77Game } from "./dune77";
import { decodeMapPool } from "./mapPool";
import { createMatchSetup } from "./matchSetup";
import { mapPool, shared } from "./testing";

const game = createDune77Game(mapPool);
const maps = decodeMapPool(mapPool);
const TICK_MS = game.tickMs;

/** Seats ana and then bo, and starts the match. */
const play = async () => {
  const host = new TestRoomHost(game);
  expect(host.room.create(undefined)).toEqual({ ok: true });
  const [ana, bo] = [host.connect(), host.connect()];
  for (const [socket, name] of [[ana, "ana"], [bo, "bo"]] as const) {
    await socket.send({ t: "hello", version: DUNE77_VERSION, token: `token-of-player-${name}`, name });
    await socket.send({ t: "ready", ready: true });
  }
  while (ana.room?.phase === "starting") await flush();
  expect(ana.room?.phase).toBe("playing");
  let commands = 0;
  const command = async (socket: typeof ana, input: unknown) => {
    const id = `command-${commands += 1}`;
    await socket.send({ t: "command", id, command: input });
    return socket.received("reply").find((reply) => reply.id === id)?.result;
  };
  return { host, ana, bo, command };
};

const startMatch = (seed: number) => game.start({ seed, seats: [0, 1], options: {} });

/** The open ground beside a building, on the side facing the middle of the map. */
const inFrontOf = ({ position: { x, z } }: { position: SimPoint }, distance = 9_000): SimPoint => {
  const scale = 1 - distance / Math.hypot(x, z);
  return { x: Math.round(x * scale), z: Math.round(z * scale) };
};

const unitIdsOf = (view: Dune77Types["View"], ownerId: string) =>
  Object.values(view.units).filter((unit) => unit.ownerId === ownerId).map((unit) => unit.id);

type Match = Awaited<ReturnType<typeof startMatch>>;

/** Fails when it has not happened within `ticks`. */
const stepUntil = (match: Match, happened: () => unknown, ticks = 600) => {
  for (let tick = 0; tick < ticks; tick += 1) {
    if (happened()) return;
    match.step();
  }
  expect(happened()).toBeTruthy();
};

const nearestOre = ({ titaniumDeposits }: Dune77Types["View"], { x, z }: SimPoint) =>
  Object.values(titaniumDeposits).sort((a, b) =>
    Math.hypot(a.position.x - x, a.position.z - z) - Math.hypot(b.position.x - x, b.position.z - z))[0]!;

describe("a match in a room", () => {
  test("starts evenly on the map its seed gives, follows orders, and ends when a player leaves", async () => {
    const { host, ana, bo, command } = await play();
    const view = ana.view!;
    expect(view.seats).toEqual({ 0: "player-1", 1: "player-2" });
    // The bases lie out of each other's sight, so each player is sent their own and nothing else.
    for (const [socket, ownerId] of [[ana, "player-1"], [bo, "player-2"]] as const) {
      expect(socket.view).toMatchObject({ seed: view.seed, tick: 0, playerTitanium: { [ownerId]: STARTING_TITANIUM } });
      expect(Object.keys(socket.view!.playerTitanium)).toEqual([ownerId]);
      expect(Object.values(socket.view!.buildings)).toMatchObject([{ ownerId, kind: "command-center", lifecycle: "active" }]);
      expect(Object.values(socket.view!.units).map((unit) => [unit.ownerId, unit.kind]))
        .toEqual(["scout-drone", "ghostrunner", "ghostrunner", "ghostrunner"].map((kind) => [ownerId, kind]));
    }
    const map = generateMap(view.seed, 2);
    expect(Object.values(view.titaniumDeposits)).toEqual([...map.titaniumDeposits]);

    const unitIds = unitIdsOf(view, "player-1");
    const target = inFrontOf(bo.view!.buildings["player-2-command-center"]!);
    expect(await command(ana, { type: "move", unitIds, target })).toEqual({ ok: true });
    expect(await command(bo, { type: "move", unitIds, target }))
      .toEqual({ ok: false, reason: "rejected" });
    expect(await command(bo, { type: "train", buildingId: "player-2-command-center", kind: "hornet" }))
      .toEqual({ ok: true });
    await host.advance(30 * TICK_MS);
    expect(ana.view!.tick).toBe(30);
    expect(bo.view!.tick).toBe(30);
    for (const id of unitIds) expect(ana.view!.units[id]!.position).not.toEqual(view.units[id]!.position);
    expect(bo.view!.buildings["player-2-command-center"]!.productionQueue).toMatchObject([{ kind: "hornet" }]);
    expect(ana.view!.playerTitanium).toEqual({ "player-1": STARTING_TITANIUM });
    expect(bo.view!.playerTitanium).toEqual({ "player-2": STARTING_TITANIUM - UNIT_DEFINITIONS.hornet.titaniumCost });
    expect(ana.received("view")).toHaveLength(1);

    await ana.send({ t: "leave" });
    expect(bo.room?.outcome).toEqual({
      type: "completed",
      result: {
        winner: 1,
        defeated: [0],
        resolvedTick: expect.any(Number),
        stats: { "player-1": expect.objectContaining({ unitsLost: 0 }), "player-2": expect.any(Object) },
      },
    });
  }, 30_000);

  test("malformed commands are refused and leave the match as it was", async () => {
    const { host, ana, command } = await play();
    const unitIds = unitIdsOf(ana.view!, "player-1");
    for (const input of [
      { type: "move", unitIds, target: { x: "1000", z: 0 } },
      { type: "move", target: { x: 0, z: 0 } },
      { type: "surrender" },
      null,
    ]) expect(await command(ana, input)).toEqual({ ok: false, reason: "invalid-command" });
    await host.advance(TICK_MS);
    expect(ana.room?.phase).toBe("playing");
    const untouched = await startMatch(1);
    untouched.step();
    expect(shared(ana.view!)).toEqual(shared(untouched.view(0)));
    untouched.dispose();
    expect(await command(ana, { type: "stop", unitIds })).toEqual({ ok: true });
  }, 30_000);
});

describe("commands from the network", () => {
  const unitIds = ["a"];
  const target = { x: 1, z: -2 };
  const valid: PlayerCommand[] = [
    { type: "move", unitIds, target },
    { type: "attack-move", unitIds, target },
    { type: "attack", unitIds, targetId: "b" },
    { type: "attack-ground", unitIds, target },
    { type: "stop", unitIds },
    { type: "gather", unitIds, depositId: "d" },
    { type: "build", unitIds, kind: "turret", target, rotation: 1.5 },
    { type: "resume-construction", unitIds, buildingId: "b" },
    { type: "train", buildingId: "b", kind: "behemoth" },
    { type: "cancel-training", buildingId: "b", itemId: "i" },
    { type: "set-rally-point", buildingId: "b", target },
    { type: "set-rally-point", buildingId: "b", target: { depositId: "d" } },
  ];

  test.each(valid.map((command) => [command.type, command] as const))("%s is accepted", (_, command) => {
    expect(game.parseCommand(command)).toEqual(command);
  });

  test.each(valid.map((command) => [command.type, command] as const))("%s needs each of its fields", (_, command) => {
    for (const field of Object.keys(command)) {
      expect(game.parseCommand({ ...command, [field]: undefined })).toBeUndefined();
    }
  });

  test("only `queue: true` appends an order, and only one that has to do with units", () => {
    const appended = valid.filter((command) => "queue" in game.parseCommand({ ...command, queue: true })!);
    expect(appended.map(({ type }) => type)).toEqual([
      "move", "attack-move", "attack", "attack-ground", "gather", "build", "resume-construction",
    ]);
    for (const queue of [false, 1, "true", null]) {
      expect(game.parseCommand({ type: "move", unitIds, target, queue })).toEqual({ type: "move", unitIds, target });
    }
  });

  test.each<[string, unknown]>([
    ["text", "move"],
    ["an array", [{ type: "move" }]],
    ["an unknown type", { type: "teleport", unitIds, target }],
    ["an inherited type", { type: "constructor", unitIds, target }],
    ["text coordinates", { type: "move", unitIds, target: { x: "1", z: 0 } }],
    ["NaN", { type: "move", unitIds, target: { x: NaN, z: 0 } }],
    ["infinity", { type: "attack-ground", unitIds, target: { x: 0, z: Infinity } }],
    ["a point far off the map", { type: "move", unitIds, target: { x: 1e300, z: 0 } }],
    ["an infinite rotation", { type: "build", unitIds, kind: "turret", target, rotation: Infinity }],
    ["no units", { type: "stop", unitIds: [] }],
    ["one unit id as text", { type: "stop", unitIds: "a" }],
    ["unit ids that are not text", { type: "stop", unitIds: ["a", 2] }],
    ["too many units", { type: "stop", unitIds: Array.from({ length: 401 }, (_, index) => `u${index}`) }],
    ["a huge id", { type: "attack", unitIds, targetId: "x".repeat(65) }],
    ["a rally onto a deposit whose id is no text", { type: "set-rally-point", buildingId: "b", target: { depositId: 2 } }],
    ["an unknown unit kind", { type: "train", buildingId: "b", kind: "toString" }],
    ["an unknown building kind", { type: "build", unitIds, kind: "wall", target, rotation: 0 }],
  ])("%s is refused", (_, input) => {
    expect(game.parseCommand(input)).toBeUndefined();
  });

  test("only known fields get through, in whole millimetres and without repeats", () => {
    expect(game.parseCommand({
      type: "move", commandId: "mine", unitIds: ["a", "b", "a"], target: { x: 1.4, z: 2.6, y: 3 }, admin: true,
    })).toEqual({ type: "move", unitIds: ["a", "b"], target: { x: 1, z: 3 } });
  });

  test("a room takes no options yet", () => {
    expect(game.parseOptions(undefined)).toEqual({});
    expect(game.parseOptions({})).toEqual({});
    for (const input of [null, [], "", { seed: 1 }]) expect(game.parseOptions(input)).toBeUndefined();
  });
});

test("the view hides routes, and drops units that die", async () => {
  const match = await startMatch(1);
  const target = "player-2-start-1";
  const unitIds = unitIdsOf(match.view(0), "player-1").slice(1);
  // Nobody can attack what they do not see, and the answer is the same as for a unit that never was.
  for (const targetId of [target, "player-2-command-center", "nobody"]) {
    expect(match.apply(0, { type: "attack", unitIds, targetId }, targetId)).toEqual({ ok: false, reason: "rejected" });
  }
  const { position } = match.view(1).units[target]!;
  expect(match.apply(0, { type: "attack-move", unitIds, target: position }, "1")).toEqual({ ok: true });
  stepUntil(match, () => match.view(1).units[unitIds[0]!] && match.view(0).units[target]);
  expect(match.view(1).units[unitIds[0]!]).toMatchObject({ order: expect.stringContaining("attack"), moving: true });
  expect(match.apply(0, { type: "attack", unitIds, targetId: target }, "2")).toEqual({ ok: true });
  const text = JSON.stringify(match.view(1));
  for (const hidden of ["path", "formationPosition"]) expect(text).not.toContain(`"${hidden}"`);
  expect(text).not.toContain("null");

  let died = false;
  for (let tick = 0; tick < 600 && !died; tick += 1) {
    expect(match.view(0).units[target]).toBeDefined();
    match.step();
    died = match.drainEvents().some(({ event }) => event.type === "unit-died" && event.id === target);
  }
  expect(died).toBe(true);
  expect(match.view(0).units[target]).toBeUndefined();
  match.dispose();
}, 30_000);

test("an opponent's plans stay out of the view until they can be seen", async () => {
  const match = await startMatch(1);
  const [scout, ...soldiers] = unitIdsOf(match.view(0), "player-1");
  const base = "player-1-command-center";
  const rallyPoint = { x: 12_345, z: 23_456 };
  const enemy = match.view(1).buildings["player-2-command-center"]!;
  // A visit to the enemy's base shows both players enough of each other.
  match.apply(0, { type: "move", unitIds: [scout!, ...soldiers], target: inFrontOf(enemy, 24_000) }, "visit");
  stepUntil(match, () => match.view(0).buildings[enemy.id]
    && [scout!, ...soldiers].every((id) => match.view(1).units[id]));
  const deposit = nearestOre(match.view(0), match.view(0).buildings[base]!.position).id;
  match.apply(0, { type: "set-rally-point", buildingId: base, target: rallyPoint }, "rally");
  match.apply(0, { type: "train", buildingId: base, kind: "hornet" }, "train");
  match.apply(0, { type: "move", unitIds: soldiers.slice(0, 1), target: inFrontOf(enemy) }, "move");
  match.apply(0, { type: "attack", unitIds: soldiers.slice(1), targetId: enemy.id }, "attack");
  match.apply(0, { type: "gather", unitIds: [scout!], depositId: deposit }, "gather");
  match.apply(0, { type: "attack-move", unitIds: soldiers, target: rallyPoint, queue: true }, "queued");
  match.step();

  const [own, seen] = [match.view(0), match.view(1)];
  expect(own.buildings[base]).toMatchObject({ rallyPoint, productionQueue: [{ kind: "hornet" }] });
  expect(own.units[soldiers[0]!]).toMatchObject({
    moving: true, target: expect.any(Object), destination: inFrontOf(enemy),
    queuedOrders: [{ type: "attack-move", target: rallyPoint }],
  });
  expect(own.units[soldiers[1]!]).toMatchObject({ attackTargetId: enemy.id });
  expect(own.units[scout!]).toMatchObject({ harvest: { phase: "to-deposit", workPosition: expect.any(Object) } });

  expect(own.buildings[enemy.id]).not.toHaveProperty("rallyPoint");
  expect(own.buildings[enemy.id]).not.toHaveProperty("productionQueue");
  expect(seen.buildings[base]).toBeUndefined();
  for (const id of [scout!, ...soldiers]) {
    expect(seen.units[id]).toMatchObject({ moving: true, position: own.units[id]!.position });
    for (const plan of ["target", "attackTargetId", "attackGroundTarget", "constructionTargetId", "harvest", "destination", "queuedOrders"]) {
      expect(seen.units[id]).not.toHaveProperty(plan);
    }
  }
  // Bo still sees all of that for units and buildings of their own.
  expect(seen.buildings[enemy.id]).toHaveProperty("rallyPoint");

  // Where it aims shows once it attacks.
  const attacking = () => soldiers.find((id) => match.view(0).units[id]?.attacking);
  for (let tick = 0; tick < 600 && !attacking(); tick += 1) match.step();
  expect(match.view(1).units[attacking()!]).toMatchObject({ target: match.view(0).units[attacking()!]!.target });
  match.dispose();
}, 30_000);

test("both seats attack-move and rally onto ore, and neither sees where the other is headed", async () => {
  const match = await startMatch(1);
  const [ana, bo] = [match.view(0), match.view(1)];
  const base = ana.buildings["player-1-command-center"]!;
  const ore = nearestOre(ana, base.position);
  const armies = [unitIdsOf(ana, "player-1").slice(1), unitIdsOf(bo, "player-2").slice(1)];
  const meeting = { x: 0, z: 0 };
  for (const seat of [0, 1] as const) {
    expect(match.apply(seat, { type: "attack-move", unitIds: armies[seat]!, target: meeting }, "advance")).toEqual({ ok: true });
  }
  expect(match.apply(0, { type: "set-rally-point", buildingId: base.id, target: { depositId: ore.id } }, "rally")).toEqual({ ok: true });
  expect(match.apply(0, { type: "train", buildingId: base.id, kind: "scout-drone" }, "train")).toEqual({ ok: true });
  match.step();
  const soldier = armies[0]![0]!;
  const other = armies[1]![0]!;
  expect(match.view(0).units[soldier]).toMatchObject({ order: "attack-move", attackMoveTarget: expect.any(Object) });
  expect(match.view(0).buildings[base.id]!.rallyPoint).toEqual({ ...ore.position, depositId: ore.id });
  expect(match.view(1).units[soldier]).toBeUndefined();
  expect(match.view(1).buildings[base.id]).toBeUndefined();
  stepUntil(match, () => match.view(1).units[soldier] && match.view(0).units[other]);
  expect(match.view(1).units[soldier]).not.toHaveProperty("attackMoveTarget");
  expect(match.view(0).units[other]).not.toHaveProperty("attackMoveTarget");

  const fights = new Set<string>();
  const recruit = () => Object.values(match.view(0).units).find(({ id, kind }) =>
    kind === "scout-drone" && !ana.units[id] && id.startsWith("player-1"));
  let mined = false;
  for (let tick = 0; tick < 900 && !(mined && fights.size === 2); tick += 1) {
    match.step();
    for (const { event } of match.drainEvents()) {
      if (event.type === "damage" && event.target === "unit") fights.add(event.attackerId.slice(0, 8));
    }
    mined ||= recruit()?.harvest?.phase === "extracting";
  }
  expect([...fights].sort()).toEqual(["player-1", "player-2"]);
  expect(recruit()?.harvest).toMatchObject({ depositId: ore.id });
  match.dispose();
}, 30_000);

test("each seat is sent only what its own player sees, and remembers", async () => {
  const match = await startMatch(1);
  const enemy = match.view(1).buildings["player-2-command-center"]!;
  const [scout, ...soldiers] = unitIdsOf(match.view(0), "player-1");
  const theirs = unitIdsOf(match.view(1), "player-2");
  const secrets = [enemy.id, ...theirs];
  const drain = () => match.drainEvents().filter(({ seats }) => seats.includes(0));
  expect(match.apply(1, { type: "move", unitIds: theirs.slice(1), target: inFrontOf(enemy, 14_000) }, "1")).toEqual({ ok: true });
  for (let tick = 0; tick < 50; tick += 1) {
    match.step();
    const sent = JSON.stringify([match.view(0), drain()]);
    for (const secret of secrets) expect(sent).not.toContain(secret);
  }

  // The scout flies in and sees the base, then leaves: the building stays as a memory, the units do not.
  const home = match.view(0).units[scout!]!.position;
  match.apply(0, { type: "move", unitIds: [scout!], target: inFrontOf(enemy, 24_000) }, "1");
  stepUntil(match, () => match.view(0).buildings[enemy.id] && theirs.some((id) => match.view(0).units[id]));
  match.apply(0, { type: "move", unitIds: [scout!], target: home }, "2");
  stepUntil(match, () => !theirs.some((id) => match.view(0).units[id]));
  for (let tick = 0; tick < 50; tick += 1) match.step();
  const memory = match.view(0).buildings[enemy.id];
  expect(memory).toMatchObject({ ownerId: "player-2", health: enemy.health });
  expect(Object.values(match.view(0).units).map(({ ownerId }) => ownerId)).toEqual(Array(4).fill("player-1"));
  // An unseen change stays unseen.
  match.apply(1, { type: "train", buildingId: enemy.id, kind: "hornet" }, "2");
  for (let tick = 0; tick < 20; tick += 1) match.step();
  expect(match.view(0).buildings[enemy.id]).toEqual(memory!);
  // A page that joins again is told what its player had explored, and no other.
  const area = (seat: 0 | 1) => Object.values(match.view(seat).explored)
    .flatMap((edges) => edges.map((edge, index) => index % 2 ? edge : -edge)).reduce((sum, edge) => sum + edge, 0);
  expect(area(0)).toBeGreaterThan(area(1) * 1.5);

  // They can still be sent against what they remember.
  expect(match.apply(0, { type: "attack", unitIds: soldiers, targetId: enemy.id }, "3")).toEqual({ ok: true });
  match.forfeit(1);
  match.step();
  // Nothing is left to hide once the match is over.
  expect(Object.values(match.view(1).playerTitanium)).toHaveLength(2);
  expect(match.view(1).units[scout!]).toBeDefined();
  match.dispose();
}, 30_000);

test("every seed picks a map from the pool, and always the same one", async () => {
  for (const seed of [0, maps.length + 1, 4_294_967_295]) {
    const [first, second] = [await startMatch(seed), await startMatch(seed)];
    expect(maps.map(({ map }) => map.seed)).toContain(first.view(0).seed);
    expect(second.view(0)).toEqual(first.view(0));
    first.dispose();
    second.dispose();
  }
});

test("the pool holds what the game generates now", async () => {
  // Check every pooled map's generated terrain, plus full navigation tiles on the first seed.
  // A failure here means that `bun run bake:maps` has to run again.
  for (const stored of maps) {
    const live = generateMap(stored.map.seed, 2);
    expect(live).toMatchObject(stored.map);
  }
  const [stored] = maps;
  const { navigationTiles } = await bakeMap(stored!.map.seed);
  expect(navigationTiles).toEqual(stored!.navigationTiles);
}, 60_000);

test("a match on a baked map plays exactly like one on the map generated live", () => {
  const { map: bakedMap, navigationTiles } = maps[3]!;
  const liveMap = generateMap(bakedMap.seed, 2);
  const players = ["player-1", "player-2"];
  const { units, buildings } = createMatchSetup(liveMap, players);
  expect(createMatchSetup(bakedMap, players)).toEqual({ units, buildings });
  const options = {
    commandCenterElimination: players,
    titaniumDeposits: liveMap.titaniumDeposits,
    startingTitanium: { "player-1": 1_000 },
  };
  const live = new LocalUnitSimulation(units, buildings, liveMap, options);
  const baked = new LocalUnitSimulation(units, buildings, bakedMap, { ...options, navigationTiles });
  const both = [live, baked];

  const [home, enemy] = buildings;
  const soldiersOf = (playerId: string) => units
    .filter(({ ownerId, kind }) => ownerId === playerId && kind === "ghostrunner").map(({ id }) => id);
  const scout = "player-1-start-1";
  const orders: Record<number, [string, PlayerCommand][]> = {
    0: [
      ["player-1", { type: "attack", unitIds: soldiersOf("player-1"), targetId: enemy!.id }],
      ["player-1", { type: "build", unitIds: [scout], kind: "turret", target: inFrontOf(home!, 14_000), rotation: 0 }],
      ["player-1", { type: "train", buildingId: home!.id, kind: "behemoth" }],
      ["player-2", { type: "move", unitIds: soldiersOf("player-2"), target: inFrontOf(home!) }],
      ["player-2", { type: "gather", unitIds: ["player-2-start-1"], depositId: liveMap.titaniumDeposits[0]!.id }],
    ],
    // The turret now stands in the way, so both navigation meshes have changed.
    200: [["player-1", { type: "move", unitIds: [scout], target: { x: -home!.position.x, z: home!.position.z } }]],
  };
  let shots = 0;
  for (let tick = 0; tick < 500; tick += 1) {
    for (const [playerId, command] of orders[tick] ?? []) {
      expect(both.map((simulation) => simulation.dispatch(playerId, command).accepted)).toEqual([true, true]);
    }
    for (const simulation of both) simulation.step();
    expect(baked.snapshot()).toEqual(live.snapshot());
    expect(baked.buildingSnapshot()).toEqual(live.buildingSnapshot());
    const events = live.drainEvents();
    expect(baked.drainEvents()).toEqual(events);
    shots += events.filter(({ type }) => type === "weapon-fired").length;
  }
  expect(shots).toBeGreaterThan(0);
  expect(live.buildingSnapshot()).toHaveLength(3);
  for (const simulation of both) simulation.dispose();
}, 30_000);

test("sixty matches give back the navigation memory they took", async () => {
  const playMatches = async (count: number) => {
    for (let seed = 0; seed < count; seed += 1) {
      const match = await startMatch(seed);
      match.step();
      match.dispose();
    }
  };
  await playMatches(maps.length);
  const before = usedNavigationBytes();
  await playMatches(60);
  const leaked = (usedNavigationBytes() - before) / 60;
  console.log(`navigation memory kept per baked match: ${Math.round(leaked / 1_024)} KB`);
  // Recast itself loses about 17 KB for each match. Building the navigation loses 20 times that.
  expect(leaked).toBeLessThan(32 * 1_024);
}, 30_000);

test("every player starts in sight of their own ore, whatever the map", async () => {
  for (const seed of maps.keys()) {
    const match = await startMatch(seed);
    for (const seat of [0, 1] as const) {
      const [base] = Object.values(match.view(seat).buildings);
      const [scout] = unitIdsOf(match.view(seat), base!.ownerId);
      const depositId = nearestOre(match.view(seat), base!.position).id;
      expect(match.apply(seat, { type: "gather", unitIds: [scout!], depositId }, "1")).toEqual({ ok: true });
    }
    match.dispose();
  }
}, 30_000);

test("every starting unit can reach the enemy base, whatever the map", async () => {
  for (const seed of maps.keys()) {
    const match = await startMatch(seed);
    const [first, second] = [0, 1].map((seat) => Object.values(match.view(seat).buildings)[0]);
    for (const [seat, owner, enemy] of [[0, first!, second!], [1, second!, first!]] as const) {
      match.apply(seat, { type: "move", unitIds: unitIdsOf(match.view(seat), owner.ownerId), target: inFrontOf(enemy) }, "1");
      const units = Object.values(match.view(seat).units);
      expect(units.map(({ moving }) => moving)).toEqual([true, true, true, true]);
    }
    match.dispose();
  }
}, 30_000);

test("sixty units cross the map at once, and take a few ticks to all attack together", async () => {
  await initializeNavigation();
  const players = ["player-1", "player-2"];
  const { map, navigationTiles } = maps[1]!;
  const { units, buildings } = createMatchSetup(map, players);
  const [home, enemy] = buildings as [BuildingState, BuildingState];
  const door = home.rotation;
  const army = Array.from({ length: 60 }, (_, index) => {
    const [ahead, side] = [9_400 + Math.floor(index / 10) * 1_400, (index % 10 - 4.5) * 1_400];
    return createTrainedUnitState({
      id: `soldier-${index}`,
      kind: "ghostrunner",
      ownerId: "player-1",
      position: {
        x: Math.round(home.position.x + Math.sin(door) * ahead - Math.cos(door) * side),
        z: Math.round(home.position.z + Math.cos(door) * ahead + Math.sin(door) * side),
      },
      facing: door,
    });
  });
  const unitIds = army.map(({ id }) => id);
  const simulation = new LocalUnitSimulation(
    [...army, ...units.filter(({ ownerId }) => ownerId === "player-2")], buildings, map,
    { commandCenterElimination: players, titaniumDeposits: map.titaniumDeposits, navigationTiles },
  );

  /** How many units have a route at once, after checking that all of them do within 30 ticks. */
  const routedAtOnce = (command: PlayerCommand) => {
    const times: number[] = [];
    const time = (work: () => void) => {
      const startedAt = performance.now();
      work();
      times.push(performance.now() - startedAt);
    };
    time(() => expect(simulation.dispatch("player-1", command).accepted).toBe(true));
    const routed = simulation.snapshot().filter(({ order }) => order === command.type).length;
    for (let tick = 0; tick < 30; tick += 1) {
      time(() => {
        simulation.step();
        simulation.snapshot();
      });
    }
    for (const unit of simulation.snapshot().filter(({ ownerId }) => ownerId === "player-1")) {
      expect(unit).toMatchObject({ order: command.type, moving: true });
    }
    times.sort((first, second) => first - second);
    console.log(`${command.type}: ${routed} of 60 routed at once, median tick ${times[15]!.toFixed(1)} ms, slowest ${times.at(-1)!.toFixed(1)} ms`);
    // The median, because a busy machine can hold up any single tick.
    expect(times[15]).toBeLessThan(TICK_MS);
    return routed;
  };

  expect(routedAtOnce({ type: "move", unitIds, target: inFrontOf(enemy) })).toBe(60);
  // Each attacker weighs up many places around its target, which is too much for one tick.
  expect(routedAtOnce({ type: "attack", unitIds, targetId: enemy.id })).toBeLessThan(60);
  simulation.dispose();
}, 60_000);
