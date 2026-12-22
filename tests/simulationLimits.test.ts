import { beforeAll, describe, expect, test } from "bun:test";
import { Raw } from "recast-navigation";
import { generateMap, type TerrainSurface } from "../src/map";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import type { TitaniumDepositState } from "../src/sim/harvesting";
import { initializeNavigation, MAX_NAVIGATION_OBSTACLES } from "../src/sim/navigation";
import { createTrainedUnitState, trainingTicks } from "../src/sim/production";
import type { UnitKind } from "../src/sim/unitDefinitions";
import { LocalUnitSimulation, MAX_BUILDINGS_PER_PLAYER, toSimPoint, type BuildingState } from "../src/sim/units";

beforeAll(() => initializeNavigation());

const commandCenter = (ownerId: string, x: number): BuildingState => ({
  id: `${ownerId}-command-center`,
  kind: "command-center",
  lifecycle: "active",
  constructionProgress: 1,
  ownerId,
  position: { x, z: 0 },
  rotation: 0,
  radius: 5_580,
  health: 2_500,
  maxHealth: 2_500,
});

const match = (...playerIds: string[]) => new LocalUnitSimulation(
  [],
  playerIds.map((playerId, index) => commandCenter(playerId, index * 20_000)),
  undefined,
  { commandCenterElimination: playerIds },
);

describe("surrender", () => {
  test("gives a duel to the other player", () => {
    const simulation = match("ana", "bo");
    simulation.surrender("ana");
    expect(simulation.matchResult).toMatchObject({ winnerId: "bo", defeatedPlayerIds: ["ana"], resolvedTick: 0 });
    simulation.surrender("bo");
    expect(simulation.matchResult?.winnerId).toBe("bo");
  });

  test("leaves a larger match to the players who remain", () => {
    const simulation = match("ana", "bo", "cy");
    simulation.surrender("ana");
    simulation.step();
    expect(simulation.matchResult).toBeUndefined();
    expect(simulation.dispatch("ana", { type: "train", buildingId: "ana-command-center", kind: "hornet" }).accepted)
      .toBe(false);
    simulation.surrender("cy");
    expect(simulation.matchResult).toMatchObject({ winnerId: "bo", defeatedPlayerIds: ["ana", "cy"] });
  });

  test("means nothing from someone who is not playing", () => {
    const simulation = match("ana", "bo");
    simulation.surrender("eve");
    expect(simulation.matchResult).toBeUndefined();
  });
});

test("navigation can load after a failed attempt", () => {
  // A process of its own, because navigation has already loaded in this one.
  const { stdout, stderr } = Bun.spawnSync([process.execPath, "-e", `
    import { initializeNavigation } from "./src/sim/navigation";
    const failure = await initializeNavigation(() => { throw new Error("offline"); }).catch((error) => error.message);
    await initializeNavigation();
    console.log(failure);
  `], { cwd: `${import.meta.dir}/..` });
  expect(stderr.toString()).toBe("");
  expect(stdout.toString().trim()).toBe("offline");
});

const FLAT_SIZE = 220;
const FLAT_SEGMENTS = 110;

/** Open ground, with a mountain across the far north if asked for. */
const flatTerrain = ({ mountain = false } = {}): TerrainSurface => {
  const row = FLAT_SEGMENTS + 1;
  return {
    size: FLAT_SIZE,
    segments: FLAT_SEGMENTS,
    heights: new Float32Array(row * row),
    mountainMask: Float32Array.from({ length: row * row }, (_, index) =>
      mountain && Math.floor(index / row) < 20 ? 1 : 0),
  };
};

const commandCenterAt = (id: string, ownerId: string, x: number, z: number): BuildingState =>
  ({ ...commandCenter(ownerId, 0), id, position: toSimPoint(x, z) });

const turretAt = (id: string, ownerId: string, x: number, z: number): BuildingState =>
  ({ ...commandCenterAt(id, ownerId, x, z), kind: "turret", radius: 1_800, attackRadius: 1_500 });

const unitAt = (id: string, ownerId: string, kind: UnitKind, x: number, z: number) =>
  createTrainedUnitState({ id, ownerId, kind, position: toSimPoint(x, z), facing: 0 });

/** Sixty of ana's, in rows of ten west of the middle. */
const army = (kind: UnitKind = "ghostrunner") => Array.from({ length: 60 }, (_, index) =>
  unitAt(`ana-${kind}-${index}`, "ana", kind, -60 + Math.floor(index / 10) * 4, -18 + index % 10 * 4));

const depositAt = (id: string, x: number, z: number): TitaniumDepositState =>
  ({ id, position: toSimPoint(x, z), radius: 2_000, amount: 5_000, initialAmount: 5_000 });

const almostTrained = (kind: UnitKind) =>
  ({ progressTicks: trainingTicks(kind) - 20, totalTicks: trainingTicks(kind) });

const unitIn = (simulation: LocalUnitSimulation, id: string) =>
  simulation.snapshot().find((unit) => unit.id === id)!;

test("matches give back the navigation memory they took", () => {
  const map = generateMap(1, 2);
  const playMatches = (count: number) => {
    for (let index = 0; index < count; index += 1) {
      const simulation = new LocalUnitSimulation([], [commandCenter("ana", 0)], map);
      simulation.step();
      simulation.dispose();
    }
  };
  /** The heap only ever grows in big steps, so this fills it up to the next one to see what is taken. */
  const usedBytes = () => {
    const chunk = 16_384;
    const size = Raw.Module.HEAPU8.byteLength;
    const chunks: number[] = [];
    while (Raw.Module.HEAPU8.byteLength === size) chunks.push(Raw.Module._malloc(chunk));
    for (const pointer of chunks) Raw.Module._free(pointer);
    return size - (chunks.length - 1) * chunk;
  };
  playMatches(2);
  const before = usedBytes();
  playMatches(5);
  const leaked = (usedBytes() - before) / 5;
  console.log(`navigation memory kept per match: ${Math.round(leaked / 1_024)} KB`);
  // It was about 3 MB a match, which a server that hosts match after match runs out of.
  expect(leaked).toBeLessThan(600 * 1_024);
}, 30_000);

describe("planning budget", () => {
  test("one player's attack orders never hold up another player's units", () => {
    const attackers = army();
    const simulation = new LocalUnitSimulation(
      [...attackers, unitAt("bo-scout", "bo", "scout-drone", 70, 20)],
      [commandCenterAt("ana-base", "ana", -90, 0), commandCenterAt("bo-base", "bo", 60, 0)],
      flatTerrain(),
      { titaniumDeposits: [depositAt("ore", 80, 30)] },
    );
    const attack = () => simulation.dispatch("ana", {
      type: "attack", unitIds: attackers.map(({ id }) => id), targetId: "bo-base",
    });
    for (let tick = 0; tick < 5; tick += 1) {
      for (let repeat = 0; repeat < 5; repeat += 1) expect(attack().accepted).toBe(true);
      // Ana has more to plan than fits, and Bo's scout still leaves at once.
      expect(simulation.snapshot().filter(({ order }) => order === "attack").length).toBeLessThan(60);
      expect(simulation.dispatch("bo", { type: "gather", unitIds: ["bo-scout"], depositId: "ore" }).accepted).toBe(true);
      expect(unitIn(simulation, "bo-scout")).toMatchObject({ moving: true, harvest: { phase: "to-deposit" } });
      simulation.step();
    }
    simulation.dispose();
  }, 30_000);

  test("rally points on a mountain hold up neither moving nor gathering", () => {
    const soldiers = army();
    const blockedBase = (id: string, z: number): BuildingState => ({
      ...commandCenterAt(id, "ana", -90, z),
      rallyPoint: toSimPoint(0, -100),
      productionQueue: [{
        id: `${id}-item`, kind: "ghostrunner", ...almostTrained("ghostrunner"),
      }],
    });
    const bases = [-40, -20, 0, 20, 40].map((z, index) => blockedBase(`ana-base-${index}`, z));
    const simulation = new LocalUnitSimulation(
      [...soldiers, unitAt("ana-scout", "ana", "scout-drone", -70, 40), unitAt("bo-scout", "bo", "scout-drone", 70, 20)],
      [...bases, commandCenterAt("bo-base", "bo", 60, 0)],
      flatTerrain({ mountain: true }),
      { titaniumDeposits: [depositAt("west", -60, 50), depositAt("east", 80, 30)] },
    );
    for (let tick = 0; tick < 30; tick += 1) simulation.step();
    expect(simulation.snapshot()).toHaveLength(62);

    simulation.dispatch("bo", { type: "gather", unitIds: ["bo-scout"], depositId: "east" });
    expect(unitIn(simulation, "bo-scout").moving).toBe(true);
    simulation.dispatch("ana", { type: "gather", unitIds: ["ana-scout"], depositId: "west" });
    simulation.dispatch("ana", { type: "move", unitIds: soldiers.map(({ id }) => id), target: toSimPoint(0, 60) });
    simulation.step();
    expect(simulation.snapshot().filter(({ order }) => order === "move")).toHaveLength(60);
    for (let tick = 0; tick < 5; tick += 1) simulation.step();
    expect(unitIn(simulation, "ana-scout").moving).toBe(true);

    // Once the rally point can be reached, the waiting unit comes out.
    simulation.dispatch("ana", { type: "set-rally-point", buildingId: "ana-base-0", target: toSimPoint(-70, -40) });
    for (let tick = 0; tick < 10; tick += 1) simulation.step();
    expect(simulation.snapshot()).toHaveLength(63);
    simulation.dispose();
  }, 30_000);

  test("sixty units attacking a walled-in base keep ticks short and leave the owner's scout free", () => {
    for (const kind of ["ghostrunner", "hornet"] as const) {
      const attackers = army(kind);
      const wall = Array.from({ length: 20 }, (_, index) => {
        const angle = index / 20 * Math.PI * 2;
        return turretAt(`bo-wall-${index}`, "bo", 60 + Math.cos(angle) * 12, Math.sin(angle) * 12);
      });
      const simulation = new LocalUnitSimulation(
        [...attackers, unitAt("ana-scout", "ana", "scout-drone", -70, 40)],
        // A constructing wall blocks the way without shooting.
        [commandCenterAt("bo-base", "bo", 60, 0), ...wall.map((turret) =>
          ({ ...turret, lifecycle: "constructing" as const, constructionProgress: 0.5 }))],
        flatTerrain(),
        { titaniumDeposits: [depositAt("west", -60, 50)] },
      );
      const ticks: number[] = [];
      const time = (work: () => void) => {
        const startedAt = performance.now();
        work();
        ticks.push(performance.now() - startedAt);
      };
      time(() => simulation.dispatch("ana", {
        type: "attack", unitIds: attackers.map(({ id }) => id), targetId: "bo-base",
      }));
      const routedAtOnce = simulation.snapshot().filter(({ order }) => order === "attack").length;
      simulation.dispatch("ana", { type: "gather", unitIds: ["ana-scout"], depositId: "west" });
      for (let tick = 0; tick < 5; tick += 1) time(() => simulation.step());
      expect(unitIn(simulation, "ana-scout").moving).toBe(true);
      for (let tick = 0; tick < 85; tick += 1) time(() => simulation.step());
      const attacking = simulation.snapshot().filter(({ order }) => order === "attack").length;
      ticks.sort((first, second) => first - second);
      console.log(`walled in, ${kind}: ${routedAtOnce} of 60 weighed up at once, ${attacking} after 90 ticks; median tick ${ticks[45]!.toFixed(1)} ms, slowest ${ticks.at(-1)!.toFixed(1)} ms`);
      expect(routedAtOnce).toBeLessThan(60);
      expect(attacking).toBe(60);
      // The median, because a busy machine can hold up any single tick.
      expect(ticks[45]).toBeLessThan(100);
      simulation.dispose();
    }
  }, 60_000);
});

describe("navigation obstacles", () => {
  test("building stops at the cap instead of breaking the match", () => {
    const simulation = new LocalUnitSimulation(
      [unitAt("ana-scout", "ana", "scout-drone", 0, 0)],
      [commandCenterAt("ana-base", "ana", -90, 0)],
      flatTerrain(),
      { startingTitanium: { ana: BUILDING_DEFINITIONS.turret.titaniumCost * (MAX_BUILDINGS_PER_PLAYER + 20) } },
    );
    const accepted = Array.from({ length: MAX_BUILDINGS_PER_PLAYER + 20 }, (_, index) => simulation.dispatch("ana", {
      type: "build",
      unitIds: ["ana-scout"],
      kind: "turret",
      target: toSimPoint(-33 + index % 12 * 6, -27 + Math.floor(index / 12) * 6),
      rotation: 0,
    }).accepted);
    expect(accepted.filter(Boolean)).toHaveLength(MAX_BUILDINGS_PER_PLAYER - 1);
    expect(accepted.slice(-20)).toEqual(Array.from({ length: 20 }, () => false));
    expect(simulation.buildingSnapshot()).toHaveLength(MAX_BUILDINGS_PER_PLAYER);
    simulation.step();
    simulation.dispose();
  }, 30_000);

  test("a full navigation mesh refuses buildings and holds back Behemoths until there is room", () => {
    const queue = Array.from({ length: 3 }, (_, index) => ({
      id: `item-${index}`, kind: "behemoth" as const, ...almostTrained("behemoth"),
    }));
    const base = { ...commandCenterAt("ana-base", "ana", -90, 0), rallyPoint: toSimPoint(-70, 0), productionQueue: queue };
    // Room for one more.
    const turrets = Array.from({ length: MAX_NAVIGATION_OBSTACLES - 2 }, (_, index) =>
      ({ ...turretAt(`cy-${index}`, "cy", -50 + index % 25 * 6, -57 + Math.floor(index / 25) * 6), health: 50 }));
    const simulation = new LocalUnitSimulation([
      unitAt("bo-scout", "bo", "scout-drone", -80, 60),
      unitAt("bo-hornet", "bo", "hornet", -60, 60),
    ], [base, ...turrets.map((turret) => ({ ...turret, lifecycle: "constructing" as const, constructionProgress: 0.5 }))], flatTerrain(), {
      startingTitanium: { bo: BUILDING_DEFINITIONS.turret.titaniumCost },
    });
    const behemoths = () => simulation.snapshot().filter(({ kind }) => kind === "behemoth");
    const build = () => simulation.dispatch("bo", {
      type: "build", unitIds: ["bo-scout"], kind: "turret", target: toSimPoint(-80, 66), rotation: 0,
    }).accepted;

    for (let tick = 0; tick < 120; tick += 1) simulation.step();
    expect(behemoths()).toHaveLength(1);
    expect(build()).toBe(false);
    // Ways past the Behemoth need detours, which fill the mesh to the brim.
    expect(simulation.dispatch("ana", {
      type: "move", unitIds: behemoths().map(({ id }) => id), target: toSimPoint(-70, 30),
    }).accepted).toBe(true);
    expect(simulation.dispatch("bo", {
      type: "move", unitIds: ["bo-scout", "bo-hornet"], target: toSimPoint(-70, -60),
    }).accepted).toBe(true);
    for (let tick = 0; tick < 20; tick += 1) simulation.step();

    simulation.dispatch("bo", { type: "attack", unitIds: ["bo-hornet"], targetId: "cy-450" });
    for (let tick = 0; tick < 200 && simulation.buildingSnapshot().length === MAX_NAVIGATION_OBSTACLES - 1; tick += 1) {
      simulation.step();
    }
    for (let tick = 0; tick < 60; tick += 1) simulation.step();
    expect(behemoths().length).toBe(2);
    simulation.dispose();
  }, 60_000);
});
