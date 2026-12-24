import { describe, expect, spyOn, test } from "bun:test";
import * as THREE from "three";
import { ARM_PARTS } from "../src/construction/scoutArms";
import { sound } from "../src/audio";
import { sampleHeight, type GeneratedMap } from "../src/map";
import type { MatchFrame, MatchSession } from "../src/matchSession";
import {
  POSITION_SCALE,
  toSimPoint,
  type BuildingState,
  type DispatchResult,
  type PlayerCommand,
  type UnitState,
} from "../src/sim/units";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import { pickSurface, selectableEntityId } from "../src/unitInput";
import { UnitSystem, createHealthBar, updateHealthBar, type UnitPresentationOptions, type UnitSpawn } from "../src/unitSystem";
import type { OreModelLoader } from "../src/orePresentation";
import { WRECK_MODEL_NAMES, type WreckKit } from "../src/death/wreckKit";

const map = {
  size: 100,
  segments: 1,
  heights: new Float32Array(4),
} as GeneratedMap;

const options: UnitPresentationOptions = {
  terrainAlignment: 0,
  turnResponsiveness: 50,
  selectionRing: { radius: 1, offset: { x: 0, z: 0 } },
  selectionHitbox: { radius: 1, height: 1, offset: { x: 0, y: 0.5, z: 0 } },
};

const unit = (kind: UnitSpawn["kind"]): UnitState => ({
  id: `${kind}-1`,
  kind,
  ownerId: "local-player",
  health: 100,
  maxHealth: 100,
  pushable: true,
  radius: POSITION_SCALE,
  speed: 5 * POSITION_SCALE,
  attackRange: kind === "hornet" ? 14 * POSITION_SCALE : undefined,
  attackDamage: 20,
  attackIntervalTicks: 8,
  attackCooldownTicks: 0,
  position: { x: 0, z: 0 },
  target: { x: 10 * POSITION_SCALE, z: 0 },
  path: [],
  order: "attack",
  moving: false,
  attacking: true,
  attackTargetId: "building-1",
});

const activeBuilding = (
  id = "building-1",
  kind: BuildingState["kind"] = "turret",
  overrides: Partial<BuildingState> = {},
): BuildingState => ({
  id,
  kind,
  lifecycle: "active",
  constructionProgress: 1,
  ownerId: "enemy-player",
  position: { x: 10 * POSITION_SCALE, z: 2 * POSITION_SCALE },
  rotation: Math.PI / 4,
  radius: 2 * POSITION_SCALE,
  attackRadius: 1.5 * POSITION_SCALE,
  health: 2_500,
  maxHealth: 2_500,
  ...overrides,
});

/** A stand-in for the scaffold kit model: every piece is a plain box of about the real size. */
const scaffoldKit = async () => {
  const kit = new THREE.Group();
  kit.name = "ScaffoldKit";
  kit.userData = { bay: 1.6, lift: 1.8, post_top: 1.885, jack_top: 0.25 };
  const material = new THREE.MeshStandardMaterial();
  const sizes: Record<string, [number, number, number]> = {
    Post: [0.15, 1.8, 0.15],
    Rail: [1.6, 0.1, 0.1],
    Brace: [1.6, 0.1, 0.1],
    Foot: [0.36, 0.25, 0.36],
    Pad: [1.6, 0.06, 1.6],
    PadCut: [1.6, 0.06, 1.6],
    Curb: [1.6, 0.26, 0.22],
    Beacon: [0.17, 0.22, 0.17],
  };
  for (const [name, [width, height, depth]] of Object.entries(sizes)) {
    const geometry = new THREE.BoxGeometry(width, height, depth).translate(width / 2, height / 2, depth / 2);
    const piece = new THREE.Mesh(geometry, material);
    piece.name = `Scaffold${name}`;
    kit.add(piece);
  }
  return kit;
};

/** A stand-in for the wreck kit: every wreck, ruin and piece of scrap is a one-metre box on the ground. */
const wreckKit = async () => Object.fromEntries(WRECK_MODEL_NAMES.map((name) => {
  const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  geometry.computeBoundingBox();
  return [name, { geometry, material: new THREE.MeshStandardMaterial() }];
})) as unknown as WreckKit;

/** Loads the kits and warms the effects up as the game does while it loads, with nothing to draw on. */
const prepareEffects = (system: UnitSystem) => system.prepareRendering(
  { compile() {}, async compileAsync() {}, render() {} } as unknown as THREE.WebGLRenderer,
  new THREE.Scene(),
  new THREE.Camera(),
);

/** Where the wrecks, ruins or heaps of one model lie in the world. */
const leftovers = (world: THREE.Object3D, name: string) => {
  const pool = world.getObjectByName(name) as THREE.InstancedMesh;
  const matrix = new THREE.Matrix4();
  const places: THREE.Vector3[] = [];
  for (let index = 0; pool.visible && index < pool.count; index += 1) {
    pool.getMatrixAt(index, matrix);
    // A free slot is kept at zero scale.
    if (matrix.elements[0] !== 0 || matrix.elements[5] !== 0) places.push(new THREE.Vector3().setFromMatrixPosition(matrix));
  }
  return places;
};

/** Runs the presentation for `seconds` in rendered frames of a tenth of a second. */
const play = (system: UnitSystem, seconds: number) => {
  for (let elapsed = 0; elapsed < seconds - 1e-6; elapsed += 0.1) system.update(0.1);
};

/** Attaches a Scout Drone as its real model hangs: 1 m up inside its root, its nose (-x) turned to the root's forward. */
const attachHoveringScout = (system: UnitSystem, id: string) => {
  const root = new THREE.Group();
  const visual = new THREE.Group();
  visual.position.y = 1;
  visual.rotation.y = Math.PI / 2;
  root.add(visual);
  system.attachScoutDrone(id, root, visual, options);
  return { root, visual };
};

/** Resolves once a site placed in this turn has been given its scaffold. */
const kitLoaded = () => new Promise((resolve) => setTimeout(resolve));

/** What a click selects when its ray runs from `from` towards `towards`. */
const clicked = (system: UnitSystem, world: THREE.Group, from: THREE.Vector3, towards: THREE.Vector3) => {
  world.updateMatrixWorld(true);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  if (from.x === towards.x && from.z === towards.z) camera.up.set(0, 0, -1);
  camera.position.copy(from);
  camera.lookAt(towards);
  camera.updateMatrixWorld();
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(), camera);
  return selectableEntityId(pickSurface(ray.intersectObjects(system.selectables, true))?.object);
};

/** What a click straight down onto the world point (x, z) selects. */
const clickedFromAbove = (system: UnitSystem, world: THREE.Group, x: number, z: number) =>
  clicked(system, world, new THREE.Vector3(x, 50, z), new THREE.Vector3(x, 0, z));

const createTurretHead = () => {
  const head = new THREE.Group();
  head.name = "TurretHead";
  const muzzle = new THREE.Object3D();
  muzzle.name = "TurretMuzzle";
  muzzle.position.set(-1.585, 0.42, 0);
  head.add(muzzle);
  return head;
};

class TestSession implements MatchSession {
  readonly frames: MatchFrame[];
  readonly commands: PlayerCommand[] = [];
  readonly results = new Map<string, DispatchResult>();
  submissionStatus: "accepted" | "queued" = "accepted";

  constructor(frame: MatchFrame) {
    this.frames = [frame];
  }

  submit(command: PlayerCommand) {
    this.commands.push(structuredClone(command));
    return { commandId: "test", status: this.submissionStatus };
  }

  commandResult(commandId: string) {
    return this.results.get(commandId);
  }

  advance() {}

  readFrame(afterVersion: number) {
    while (this.frames[0] && this.frames[0].version <= afterVersion) this.frames.shift();
    return this.frames.shift();
  }
}

const frame = (
  version: number,
  unitState: UnitState | readonly UnitState[],
  building: BuildingState | readonly BuildingState[],
  events: MatchFrame["events"] = [],
): MatchFrame => ({
  version,
  tick: version - 1,
  full: true,
  units: structuredClone(Array.isArray(unitState) ? unitState : [unitState]),
  buildings: structuredClone(Array.isArray(building) ? building : [building]),
  events,
  playerTitanium: { "local-player": 10_000 },
});

const spawn = (state: UnitState): UnitSpawn => ({
  id: state.id,
  kind: state.kind,
  x: 0,
  z: 0,
  health: state.health,
  radius: 1,
  speed: 5,
  attackRange: state.attackRange && state.attackRange / POSITION_SCALE,
});

test("the player commands the side the match gives them", () => {
  const own = { ...unit("scout-drone"), id: "own", ownerId: "player-2" };
  const other = { ...unit("scout-drone"), id: "other", ownerId: "player-1" };
  const session = new TestSession({ ...frame(1, [own, other], []), playerTitanium: { "player-1": 1, "player-2": 2 } });
  const system = new UnitSystem(
    new THREE.Group(), map, [], [], session,
    undefined, undefined, undefined, undefined, undefined, undefined, "player-2",
  );
  for (const { id } of [own, other]) system.attachScoutDrone(id, new THREE.Group(), new THREE.Group(), options);
  system.select([own.id, other.id]);
  expect(system.titanium).toBe(2);
  expect(system.attackables).toHaveLength(1);
  expect(system.stopSelected()).toBe(true);
  expect(session.commands).toEqual([{ type: "stop", unitIds: [own.id] }]);
  session.frames.push({
    ...frame(2, [own, other], []),
    matchResult: { winnerId: "player-2", defeatedPlayerIds: ["player-1"], resolvedTick: 1, stats: {} },
  });
  system.update(0);
  expect(system.matchOutcome).toBe("victory");
});

test("gather orders affect only owned selected Scouts and reject exhausted ore", () => {
  const scout = { ...unit("scout-drone"), order: "idle" as const, attacking: false };
  const enemy = { ...scout, id: "enemy-scout", ownerId: "enemy-player" };
  const soldier = unit("ghostrunner");
  const deposit = { id: "ore-1", position: toSimPoint(5, 0), radius: 3000, amount: 200, initialAmount: 200 };
  const initial = { ...frame(1, [scout, enemy, soldier], []), titaniumDeposits: [deposit] };
  const session = new TestSession(initial);
  const system = new UnitSystem(new THREE.Group(), map, [], [], session);
  system.attachScoutDrone(scout.id, new THREE.Group(), new THREE.Group(), options);
  system.attachScoutDrone(enemy.id, new THREE.Group(), new THREE.Group(), options);
  system.attachGhostrunner(soldier.id, new THREE.Group(), [], options);
  system.select([scout.id, enemy.id, soldier.id]);
  expect(system.gatherSelected(deposit.id)).toBe(true);
  expect(session.commands).toEqual([{ type: "gather", unitIds: [scout.id], depositId: deposit.id }]);
  session.frames.push({ ...frame(2, [scout, enemy, soldier], []), titaniumDeposits: [{ ...deposit, amount: 0 }] });
  system.update(0);
  expect(system.gatherSelected(deposit.id)).toBe(false);
  expect(session.commands).toHaveLength(1);
  session.frames.push({ ...frame(3, [{ ...scout, cargoTitanium: 6 }, enemy, soldier], []), titaniumDeposits: [{ ...deposit, amount: 0 }] });
  system.update(0);
  expect(system.gatherSelected(deposit.id)).toBe(true);
  expect(session.commands).toHaveLength(2);
  system.dispose();
});

describe("where an order goes", () => {
  const deposit = { id: "ore-1", position: toSimPoint(20, 0), radius: 3000, amount: 200, initialAmount: 200 };
  const home = activeBuilding("home", "command-center", { ownerId: "local-player" });
  const scene = async () => {
    const soldier = { ...unit("hornet"), order: "idle" as const, attacking: false, attackTargetId: undefined };
    const scout = { ...soldier, id: "scout-drone-1", kind: "scout-drone" as const, attackDamage: undefined };
    const world = new THREE.Group();
    const session = new TestSession({ ...frame(1, [soldier, scout], home), titaniumDeposits: [deposit] });
    const system = new UnitSystem(world, { ...map, titaniumDeposits: [deposit] } as GeneratedMap, [], [], session,
      undefined, undefined, boxRock);
    await kitLoaded();
    system.attachHornet(soldier.id, new THREE.Group(), new THREE.Group(), options);
    system.attachScoutDrone(scout.id, new THREE.Group(), new THREE.Group(), options);
    system.attachBuilding(home.id, new THREE.Group());
    system.update(0);
    const flag = world.getObjectByName("Destination flag")!;
    const rally = world.getObjectByName("Rally point")!;
    const oreMarked = () => system.selectables.some((root) => root.userData.resourceId === deposit.id
      && root.children.some((child) => child.userData.selectionOverlay && child.visible));
    const next = (version: number, changes: Partial<UnitState>, building = home) => {
      session.frames.push({
        ...frame(version, [{ ...soldier, ...changes }, scout], building), titaniumDeposits: [deposit],
      });
      system.update(0.8);
    };
    return { system, session, soldier, scout, flag, rally, oreMarked, next };
  };

  test("a flag stands on open ground until the units arrive", async () => {
    const { system, soldier, flag, oreMarked, next } = await scene();
    system.select([soldier.id]);
    system.moveSelected(-10, 5);
    expect(flag.visible).toBe(true);
    expect([flag.position.x, flag.position.z]).toEqual([-10, 5]);
    expect(oreMarked()).toBe(false);
    next(2, { order: "move", moving: true });
    expect(flag.visible).toBe(true);
    next(3, { order: "idle", moving: false });
    expect(flag.visible).toBe(false);
  });

  test("an order onto ore, or right beside it, marks the deposit and stands no flag in it", async () => {
    for (const x of [20, 23.5]) {
      const { system, soldier, flag, oreMarked } = await scene();
      system.select([soldier.id]);
      system.moveSelected(x, 0);
      expect(flag.visible).toBe(false);
      expect(oreMarked()).toBe(true);
      system.moveSelected(-10, 0);
      expect(flag.visible).toBe(true);
      expect(oreMarked()).toBe(false);
    }
  });

  test("an attack-move goes to the armed units alone, and its flag outlasts the fights on the way", async () => {
    const { system, session, soldier, scout, flag, next } = await scene();
    system.select([scout.id]);
    expect(system.attackMoveSelected(-10, 0)).toBe(false);
    system.select([soldier.id, scout.id]);
    expect(system.attackMoveSelected(-10, 0)).toBe(true);
    expect(session.commands).toEqual([
      { type: "attack-move", unitIds: [soldier.id], target: toSimPoint(-10, 0) },
    ]);
    next(2, { order: "attack", attacking: true, attackMoveTarget: toSimPoint(-10, 0) });
    expect(flag.visible).toBe(true);
    next(3, { order: "idle" });
    expect(flag.visible).toBe(false);
  });

  test("an attack-move is answered like an attack, by the armed units alone", async () => {
    const { system, soldier, scout } = await scene();
    const answer = spyOn(sound, "answer");
    try {
      system.select([scout.id]);
      system.attackMoveSelected(-10, 0);
      expect(answer).not.toHaveBeenCalled();
      system.select([scout.id, soldier.id]);
      system.attackMoveSelected(-10, 0);
      expect(answer.mock.calls).toEqual([["attack", [soldier.kind]]]);
    } finally {
      answer.mockRestore();
    }
  });

  test("the flag of an attack-move does not wait for a Scout that was not sent", async () => {
    const { system, session, soldier, scout, flag } = await scene();
    system.select([soldier.id, scout.id]);
    system.attackMoveSelected(-10, 0);
    const mining = { depositId: deposit.id, phase: "extracting" } as UnitState["harvest"];
    session.frames.push({ ...frame(2, [soldier, { ...scout, order: "gather", harvest: mining }], home), titaniumDeposits: [deposit] });
    system.update(0.8);
    expect(flag.visible).toBe(false);
  });

  test("a rally onto ore names the deposit, and marks it while the Command Center is selected", async () => {
    const { system, session, rally, oreMarked, next } = await scene();
    system.select([home.id]);
    void system.setRallyPointSelected(21, 1);
    expect(session.commands).toEqual([
      { type: "set-rally-point", buildingId: home.id, target: { depositId: deposit.id } },
    ]);
    next(2, {}, { ...home, rallyPoint: { ...deposit.position, depositId: deposit.id } });
    expect(oreMarked()).toBe(true);
    expect(rally.visible).toBe(false);
    next(3, {}, { ...home, rallyPoint: toSimPoint(-5, 5) });
    expect(oreMarked()).toBe(false);
    expect(rally.visible).toBe(true);
    system.select([]);
    expect(rally.visible).toBe(false);
  });
});

describe("queued orders", () => {
  const deposit = { id: "ore-1", position: toSimPoint(20, 0), radius: 3000, amount: 200, initialAmount: 200 };
  const site = { ...activeBuilding("site", "turret", { ownerId: "local-player" }), position: toSimPoint(-15, 0),
    lifecycle: "constructing" as const, constructionProgress: 0.2 };
  const scene = async () => {
    const idle = { ...unit("scout-drone"), order: "idle" as const, attacking: false, attackTargetId: undefined };
    const scouts = ["a", "b"].map((id) => ({ ...idle, id }));
    const world = new THREE.Group();
    const session = new TestSession({ ...frame(1, scouts, site), titaniumDeposits: [deposit] });
    const system = new UnitSystem(world, { ...map, titaniumDeposits: [deposit] } as GeneratedMap, [], [], session,
      undefined, undefined, boxRock);
    await kitLoaded();
    for (const { id } of scouts) system.attachScoutDrone(id, new THREE.Group(), new THREE.Group(), options);
    system.attachBuilding(site.id, new THREE.Group());
    system.select(["a", "b"]);
    let version = 1;
    const shows = (name: string) => Boolean(world.getObjectByName(name)?.visible);
    return {
      system, session,
      marked: (id: string) => system.selectables.some((root) => (root.userData.resourceId ?? root.userData.buildingId) === id
        && root.children.some((child) => child.name === "Selection ring" && child.visible)),
      flag: () => shows("Destination flag"),
      chain: () => shows("Queued orders"),
      waypoints: () => world.getObjectByName("Queued orders")!.children
        .filter((child) => child.name === "Selection ring" && child.visible).map(({ position: { x, z } }) => [x, z]),
      next: (changes: Partial<UnitState>, buildings: BuildingState[] = [site]) => {
        version += 1;
        session.frames.push({
          ...frame(version, scouts.map((scout) => ({ ...scout, ...changes })), buildings), titaniumDeposits: [deposit],
        });
        system.update(0.1);
      },
    };
  };
  const walking = { order: "move" as const, moving: true, destination: toSimPoint(-5, 5) };
  const at = (x: number, z: number) => ({ target: toSimPoint(x, z), slot: toSimPoint(x, z) });

  test("Shift marks every order as one to append", async () => {
    const { system, session } = await scene();
    system.moveSelected(1, 1, true);
    system.gatherSelected(deposit.id, true);
    system.resumeConstructionSelected(site.id, true);
    system.buildSelected("turret", 0, 20, undefined, true);
    expect(session.commands.map(({ type, ...command }) => [type, "queue" in command && command.queue])).toEqual([
      ["move", true], ["gather", true], ["resume-construction", true], ["build", true],
    ]);
  });

  test("the chain marks every stop once for the whole group, and goes with the last order", async () => {
    const { flag, chain, waypoints, marked, next } = await scene();
    next({ ...walking, queuedOrders: [
      { type: "move", ...at(5, 5) }, { type: "attack-move", ...at(5, -5) },
      { type: "gather", depositId: deposit.id }, { type: "build", buildingId: site.id },
    ] });
    expect([flag(), chain(), marked(deposit.id), marked(site.id)]).toEqual([true, true, true, true]);
    expect(waypoints()).toEqual([[5, 5], [5, -5]]);
    next({ ...walking, destination: toSimPoint(5, 5), queuedOrders: undefined });
    expect([flag(), chain(), marked(deposit.id), marked(site.id)]).toEqual([true, true, false, false]);
    expect(waypoints()).toEqual([]);
    next({});
    expect([flag(), chain()]).toEqual([false, false]);
  });

  test("the chain stays up for the moment between a finished building and the next order", async () => {
    const { system, chain, next } = await scene();
    const queuedOrders = [{ type: "move" as const, ...at(5, 5) }];
    next({ order: "build", constructionTargetId: site.id, queuedOrders });
    next({ queuedOrders });
    for (let drawn = 0; drawn < 4; drawn += 1) {
      expect(chain()).toBe(true);
      system.update(0.01);
    }
  });

  test("a plain order replaces the chain at once, though the match answers late", async () => {
    const { system, flag, chain, marked, next } = await scene();
    const queued = { ...walking, queuedOrders: [{ type: "build" as const, buildingId: site.id }] };
    next(queued);
    expect(chain()).toBe(true);
    system.gatherSelected(deposit.id);
    next(queued);
    expect([flag(), chain(), marked(site.id), marked(deposit.id)]).toEqual([false, false, false, true]);
  });

  test("an order that waits its turn leaves the current one's flag", async () => {
    const { system, flag, marked, next } = await scene();
    system.moveSelected(-5, 5);
    next(walking);
    system.gatherSelected(deposit.id, true);
    expect([flag(), marked(deposit.id)]).toEqual([true, false]);
    next({ ...walking, queuedOrders: [{ type: "gather", depositId: deposit.id }] });
    expect([flag(), marked(deposit.id)]).toEqual([true, true]);
  });

  test("the chain belongs to the selection", async () => {
    const { system, chain, marked, next } = await scene();
    next({ ...walking, queuedOrders: [{ type: "build", buildingId: site.id }] });
    system.select([]);
    expect([chain(), marked(site.id)]).toEqual([false, false]);
    system.select(["b"]);
    system.update(0);
    expect([chain(), marked(site.id)]).toEqual([true, true]);
  });

  test("joining a construction site marks it and is heard, until the Scouts leave it", async () => {
    const { system, session, marked, next } = await scene();
    const play = spyOn(sound, "play");
    const answer = spyOn(sound, "answer");
    try {
      expect(marked(site.id)).toBe(false);
      expect(system.resumeConstructionSelected(site.id)).toBe(true);
      expect(session.commands).toEqual([{ type: "resume-construction", unitIds: ["a", "b"], buildingId: site.id }]);
      expect(marked(site.id)).toBe(true);
      expect(play.mock.calls).toEqual([["order"]]);
      expect(answer.mock.calls).toEqual([["work", ["scout-drone"]]]);
      system.update(1);
      expect(marked(site.id)).toBe(false);
      system.resumeConstructionSelected(site.id);
      next({ order: "build", constructionTargetId: site.id });
      system.update(1);
      expect(marked(site.id)).toBe(true);
      next({}, [{ ...site, lifecycle: "active", constructionProgress: 1 }]);
      system.update(1);
      expect(marked(site.id)).toBe(false);
    } finally {
      play.mockRestore();
      answer.mockRestore();
    }
  });
});

// A box of rock scaled to reach 3 m, a metre past the deposit's 2 m footprint: flat faces 2.12 m from its centre, 1.65 m tall.
const boxRock: OreModelLoader = async () => {
  const box = () => new THREE.Group().add(
    new THREE.Mesh(new THREE.BoxGeometry(10, 4, 10).translate(0, 2, 0), new THREE.MeshStandardMaterial()));
  return [{ full: box(), depleted: box() }];
};
const ROCK_FACE = 3 / Math.SQRT2;
const ROCK_TOP = 4 * 3 / (5 * Math.SQRT2) - 0.05;

/**
 * Scouts extracting from one deposit, standing 4.5 m out along +x, -x, +z and -z in turn. They
 * have turned to face it, unless `facing` is false.
 */
const miningScene = async (scoutCount = 1, facing = true) => {
  const deposit = { id: "ore-1", position: toSimPoint(0, 0), radius: 2000, amount: 200, initialAmount: 200 };
  const scouts = Array.from({ length: scoutCount }, (_, index) => {
    const position = toSimPoint(Math.round(Math.cos(index * Math.PI / 2)) * 4.5, Math.round(Math.sin(index * Math.PI / 2)) * 4.5);
    return {
      ...unit("scout-drone"), id: `scout-drone-${index + 1}`, attacking: false, attackTargetId: undefined,
      order: "gather" as const, position, target: position, cargoTitanium: 2,
      harvest: { depositId: deposit.id, phase: "extracting" as const, workPosition: position },
    } satisfies UnitState as UnitState;
  });
  const session = new TestSession({ ...frame(1, scouts, []), titaniumDeposits: [deposit] });
  const world = new THREE.Group();
  const system = new UnitSystem(
    world, { ...map, titaniumDeposits: [deposit] } as GeneratedMap, [], [], session, undefined, undefined, boxRock,
  );
  for (const scout of scouts) attachHoveringScout(system, scout.id);
  await new Promise(resolve => setTimeout(resolve));
  if (facing) system.update(0.1);
  let version = 1;
  return {
    deposit, scouts, system, world,
    laser: (id = "scout-drone-1") => system.inspect().units.find(candidate => candidate.id === id)?.miningLaser,
    lasersDrawn: () => world.getObjectByName("Scout mining lasers")?.visible,
    /** Delivers the scouts and deposit as they now stand, as the next simulation frame. */
    advance: () => {
      version += 1;
      session.frames.push({ ...frame(version, scouts, []), titaniumDeposits: [deposit] });
      system.update(0.1);
    },
  };
};

test("a Scout extracting Titanium fires a laser from its nozzle onto the rock face", async () => {
  const { system, world, laser, lasersDrawn } = await miningScene();
  system.update(0.1);
  const beam = laser();
  expect(lasersDrawn()).toBe(true);
  expect(beam).toBeDefined();
  // It leaves the nozzle, ahead of the drone, which stands at x 4.5, faces the rock and is leaning
  // in to it. It ends on the face, not in or past it.
  expect(beam!.from[0]).toBeLessThan(3.9);
  expect(beam!.from[0]).toBeGreaterThan(ROCK_FACE + 0.5);
  expect(beam!.from[2]).toBeCloseTo(0, 1);
  expect(beam!.to[0]).toBeCloseTo(ROCK_FACE, 4);
  expect(beam!.to[2]).toBeCloseTo(0, 1);
  expect(world.getObjectByName("Scout mineral cutter")).toBeUndefined();
  system.dispose();
});

test("a mining Scout leans in to the rock, stops short of it, and straightens up when it leaves", async () => {
  const { system, scouts, laser, advance } = await miningScene();
  const nose = () => Math.min(...system.inspect().units.map(({ miningLaser }) => miningLaser?.from[0] ?? Infinity));
  for (let step = 0; step < 30; step += 1) system.update(0.1);
  expect(nose()).toBeGreaterThan(ROCK_FACE + 0.4);
  expect(nose()).toBeLessThan(ROCK_FACE + 0.8);
  scouts[0] = { ...scouts[0]!, order: "idle", harvest: undefined };
  advance();
  expect(laser()).toBeUndefined();
  for (let step = 0; step < 30; step += 1) system.update(0.1);
  const nozzle = system.selectables.flatMap((root) => root.getObjectByName("ScoutLaserNozzle") ?? [])[0]!;
  expect(nozzle.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(4, 0);
  system.dispose();
});

test("the laser waits until the Scout has turned to face the rock", async () => {
  const { system, laser } = await miningScene(1, false);
  system.update(0.005);
  expect(laser()).toBeUndefined();
  system.update(0.1);
  expect(laser()).toBeDefined();
  system.dispose();
});

test("the laser's contact sweeps up and down the rock face and never leaves it", async () => {
  const { system, laser } = await miningScene();
  const heights: number[] = [];
  for (let step = 0; step < 60; step += 1) {
    system.update(0.05);
    const beam = laser()!;
    expect(beam.to[0]).toBeCloseTo(ROCK_FACE, 4);
    heights.push(beam.to[1]);
  }
  expect(Math.min(...heights)).toBeGreaterThan(0.1);
  expect(Math.max(...heights)).toBeLessThan(ROCK_TOP + 0.001);
  // The face is 1.65 m tall, and from this near the nose reaches the middle of it.
  expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.6);
  const turns = heights.slice(2).filter((height, index) =>
    Math.sign(height - heights[index + 1]!) !== Math.sign(heights[index + 1]! - heights[index]!));
  expect(turns.length).toBeGreaterThanOrEqual(2);
  system.dispose();
});

test("drones mining one deposit do not sweep in step", async () => {
  const { system, laser } = await miningScene(2);
  let widestGap = 0;
  for (let step = 0; step < 40; step += 1) {
    system.update(0.05);
    widestGap = Math.max(widestGap, Math.abs(laser("scout-drone-1")!.to[1] - laser("scout-drone-2")!.to[1]));
  }
  expect(widestGap).toBeGreaterThan(0.25);
  system.dispose();
});

/**
 * Scouts that have arrived to build one Turret site at the origin: a box 2 m square and 3 m tall,
 * half built, so its deck lies 1.5 m up. They stand 3 m out along +x, +z, -x and -z in turn.
 */
const buildingScene = async (scoutCount = 1) => {
  const site = activeBuilding("turret-site", "turret", {
    lifecycle: "constructing", constructionProgress: 0.5, ownerId: "local-player", health: 450, maxHealth: 900,
    position: toSimPoint(0, 0), rotation: 0,
  });
  const scouts = Array.from({ length: scoutCount }, (_, index) => {
    const position = toSimPoint(Math.round(Math.cos(index * Math.PI / 2)) * 3, Math.round(Math.sin(index * Math.PI / 2)) * 3);
    return {
      ...unit("scout-drone"), id: `scout-drone-${index + 1}`, attacking: false, attackTargetId: undefined,
      // A Scout Drone's own size: it builds from 0.55 m outside the site's 2 m footprint.
      radius: 0.5 * POSITION_SCALE,
      order: "build" as const, position, target: position, constructionTargetId: site.id,
    } satisfies UnitState as UnitState;
  });
  const session = new TestSession(frame(1, scouts, site));
  const world = new THREE.Group();
  const system = new UnitSystem(world, map, [], [], session, () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 3, 2).translate(0, 1.5, 0), new THREE.MeshStandardMaterial()));
    return root;
  }, undefined, undefined, scaffoldKit);
  const drones = scouts.map((scout) => attachHoveringScout(system, scout.id));
  // As in the game, where a unit's model stands in the world it is clicked in.
  for (const { root } of drones) world.add(root);
  await kitLoaded();
  let version = 1;
  return {
    site, scouts, drones, session, system, world,
    work: (id = "scout-drone-1") => system.inspect().units.find(candidate => candidate.id === id)?.buildingWork,
    arms: () => world.getObjectByName("Scout tool arms") as THREE.InstancedMesh,
    /** Delivers the scouts and site as they now stand, as the next simulation frame. */
    advance: (seconds = 0.1) => {
      version += 1;
      session.frames.push(frame(version, scouts, site));
      system.update(seconds);
    },
    run: (seconds: number) => {
      for (let elapsed = 0; elapsed < seconds; elapsed += 0.05) system.update(0.05);
    },
  };
};

/** Where the tool of arm `index` ends: the far end of the last of an arm's parts. */
const toolTip = (arms: THREE.InstancedMesh, index: number) => {
  const part = new THREE.Matrix4().fromArray(arms.instanceMatrix.array, (index * ARM_PARTS + ARM_PARTS - 1) * 16);
  return new THREE.Vector3(0, 1, 0).applyMatrix4(part);
};

test("a building Scout turns to its site, rises to the edge being built and welds it with two arms, holding off", async () => {
  const { system, world, drones, work, arms, run } = await buildingScene();
  const { root } = drones[0]!;
  // It flew in facing +z; the site lies along -x.
  expect(root.rotation.y).toBe(0);
  expect(work()).toBeUndefined();
  // It turns to the site first: part way round, its tools are still in.
  system.update(0.02);
  expect(root.rotation.y).toBeLessThan(-0.5);
  expect(work()).toBeUndefined();
  expect(arms().visible).toBe(false);
  run(1.5);
  // At work it looks at the stretch of edge between its two tools.
  const { from, to } = work()!;
  expect(Math.abs(root.rotation.y - Math.atan2(to[0] - 3, to[2]))).toBeLessThan(0.15);
  // The half-built hull's edge is 1 m from the site's middle and 1.5 m up. The drone has risen
  // to hover over it, and its nose stays 0.7 m off: it does not touch what it builds.
  expect(to[0]).toBeCloseTo(1, 2);
  expect(to[1]).toBeCloseTo(1.5, 2);
  expect(from[0] - to[0]).toBeGreaterThan(0.6);
  expect(from[0] - to[0]).toBeLessThan(0.8);
  expect(from[1]).toBeGreaterThan(1.85);
  expect(from[1]).toBeLessThan(2.15);
  // The raised drone is clicked where it is seen, not where it hovered before.
  const levelWith = (height: number) => clicked(system, world, new THREE.Vector3(3, height, 30), new THREE.Vector3(3, height, 0));
  expect(levelWith(1.6)).toBe("scout-drone-1");
  expect(levelWith(0.3)).toBeUndefined();
  // Two arms. Each tool comes down on the edge on its own side of the nose,
  // and lifts off it on the way to its next spot.
  expect(arms().count).toBe(2 * ARM_PARTS);
  for (const [arm, side] of [[0, 1], [1, -1]] as const) {
    let nearest = Infinity;
    let highest = -Infinity;
    for (let step = 0; step < 80; step += 1) {
      system.update(0.05);
      const tip = toolTip(arms(), arm);
      expect(tip.z * side).toBeGreaterThan(0);
      nearest = Math.min(nearest, Math.hypot(tip.x - 1, tip.y - 1.5));
      highest = Math.max(highest, tip.y);
    }
    expect(nearest).toBeLessThan(0.02);
    expect(highest).toBeGreaterThan(1.6);
  }
  system.dispose();
});

test("a Scout flying in to build starts to rise before it arrives, and brings its tools out only once there", async () => {
  const { scouts, drones, work, advance, run } = await buildingScene();
  // Still on its way, 4 m from the site's middle, which is 2 m from its footprint.
  Object.assign(scouts[0]!, { moving: true, position: toSimPoint(4, 0), target: toSimPoint(3, 0) });
  advance();
  run(1);
  expect(drones[0]!.visual.position.y).toBeGreaterThan(1.6);
  expect(work()).toBeUndefined();
  Object.assign(scouts[0]!, { moving: false, position: toSimPoint(3, 0) });
  advance();
  run(0.5);
  expect(work()).toBeDefined();
});

test("every Scout building one site has its own tools, all in one draw, and they do not work in step", async () => {
  const { system, work, arms, run } = await buildingScene(4);
  run(1.5);
  expect(arms().count).toBe(4 * 2 * ARM_PARTS);
  // Mirrored through the site's middle, drones on opposite sides would move as one if they kept step.
  let widestGap = 0;
  for (let step = 0; step < 60; step += 1) {
    system.update(0.05);
    widestGap = Math.max(widestGap, Math.abs(work("scout-drone-1")!.to[2] + work("scout-drone-3")!.to[2]));
  }
  expect(widestGap).toBeGreaterThan(0.1);
  system.dispose();
});

test("a building Scout's arms go back in when it stops, and the Scout sinks back to its hover height", async () => {
  const { system, scouts, drones, work, arms, advance, run } = await buildingScene();
  run(1.5);
  const span = () => toolTip(arms(), 0).distanceTo(new THREE.Vector3().setFromMatrixPosition(
    new THREE.Matrix4().fromArray(arms().instanceMatrix.array, 0),
  ));
  const reach = span();
  expect(reach).toBeGreaterThan(0.8);
  expect(drones[0]!.visual.position.y).toBeGreaterThan(1.6);
  Object.assign(scouts[0]!, { order: "idle", constructionTargetId: undefined });
  advance(0.1);
  system.update(0.25);
  // Part way in they are shorter, not gone.
  expect(arms().count).toBe(2 * ARM_PARTS);
  expect(span()).toBeGreaterThan(0.1);
  expect(span()).toBeLessThan(reach - 0.1);
  run(0.4);
  expect(work()).toBeUndefined();
  expect(arms().visible).toBe(false);
  run(2);
  // Within its hover's 7 cm bob.
  expect(Math.abs(drones[0]!.visual.position.y - 1)).toBeLessThan(0.08);
  // Resuming brings both back.
  Object.assign(scouts[0]!, { order: "build", constructionTargetId: "turret-site" });
  advance(0.1);
  run(1.5);
  expect(span()).toBeCloseTo(reach, 0);
  expect(drones[0]!.visual.position.y).toBeGreaterThan(1.6);
  system.dispose();
});

test("a building Scout keeps working while it trails a building that rises faster than it follows", async () => {
  const { system, site, work, arms, advance, run } = await buildingScene();
  run(1.5);
  const shoulder = new THREE.Vector3();
  const span = () => toolTip(arms(), 0).distanceTo(shoulder.setFromMatrixPosition(new THREE.Matrix4().fromArray(arms().instanceMatrix.array, 0)));
  const reach = span();
  // The deck rises 0.8 m a second for 1.4 s. The drone's rise settles a quarter of a metre
  // behind it, so its nose is nearer the deck than the 0.3 m it needs to start work.
  for (let step = 0; step < 14; step += 1) {
    site.constructionProgress += 0.08 / 3;
    advance(0.1);
    expect(work()).toBeDefined();
  }
  expect(span()).toBeGreaterThan(reach - 0.3);
  system.dispose();
});

test("a welding Scout sent away takes its arms along as they fold, and does not reach back for the site", async () => {
  const { system, scouts, drones, work, arms, advance, run } = await buildingScene();
  run(1.5);
  const { root } = drones[0]!;
  // How far its nose is ahead of where it stands: more when it leans in.
  const noseAhead = () => Math.hypot(work()!.from[0] - root.position.x, work()!.from[2] - root.position.z);
  const leaning = noseAhead();
  let folding = 0;
  for (let step = 1; step <= 8 && (step === 1 || arms().visible); step += 1) {
    // Flying off at 5 m a second, straight away from the site, which is soon behind it.
    Object.assign(scouts[0]!, {
      order: "move", moving: true, constructionTargetId: undefined, position: toSimPoint(3 + step * 0.5, 0), target: toSimPoint(9, 0),
    });
    advance(0.1);
    if (!arms().visible) break;
    folding += 1;
    root.updateWorldMatrix(true, false);
    for (const arm of [0, 1]) expect(root.worldToLocal(toolTip(arms(), arm)).z).toBeGreaterThan(0);
    // It straightens up as it goes: it does not lean after the site it is leaving.
    expect(noseAhead()).toBeLessThan(leaning + 0.01);
  }
  expect(folding).toBeGreaterThan(2);
  system.dispose();
});

test("a Scout sent straight to a neighbouring site takes its tools off the first before it starts on the second", async () => {
  const { system, session, site, scouts, work, run } = await buildingScene();
  run(1.5);
  // A second site right behind the drone, already within its reach: it does not have to move.
  const neighbour = { ...structuredClone(site), id: "second-site", position: toSimPoint(5.5, 0) };
  session.frames.push(frame(100, [{ ...scouts[0]!, constructionTargetId: neighbour.id }], [site, neighbour]));
  system.update(0.05);
  await kitLoaded();
  // The tools stay on the first site while they go in, then come out over the second.
  expect(work()!.to[0]).toBeLessThan(1.001);
  run(1.5);
  expect(work()!.to[0]).toBeGreaterThan(4.5);
  system.dispose();
});

describe("the mining laser stops when", () => {
  const endings: Record<string, (scene: Awaited<ReturnType<typeof miningScene>>) => void> = {
    "the cargo is full": ({ scouts, deposit }) => Object.assign(scouts[0]!, {
      cargoTitanium: 20, moving: true,
      harvest: { depositId: deposit.id, phase: "to-dropoff", dropoffId: "home", workPosition: toSimPoint(-8, 0) },
    }),
    "the Scout gets a new order": ({ scouts }) => Object.assign(scouts[0]!, {
      order: "move", moving: true, harvest: undefined,
    }),
    "the Scout is destroyed": ({ scouts }) => scouts.splice(0, 1),
    "the deposit runs out": ({ scouts, deposit }) => {
      deposit.amount = 0;
      Object.assign(scouts[0]!, { order: "idle", harvest: undefined });
    },
  };
  for (const [ending, apply] of Object.entries(endings)) {
    test(ending, async () => {
      const scene = await miningScene();
      scene.system.update(0.1);
      expect(scene.laser()).toBeDefined();
      apply(scene);
      scene.advance();
      expect(scene.laser()).toBeUndefined();
      expect(scene.lasersDrawn()).toBe(false);
      scene.system.dispose();
    });
  }
});

test("authoritative mining and hauling report the carried and delivered Titanium", () => {
  const scout = unit("scout-drone");
  scout.attacking = false;
  scout.order = "gather";
  scout.cargoTitanium = 2;
  scout.harvest = { depositId: "ore-1", phase: "extracting", workPosition: toSimPoint(0, 0) };
  const deposit = { id: "ore-1", position: toSimPoint(5, 0), radius: 3000, amount: 198, initialAmount: 200 };
  const initial = { ...frame(1, scout, []), titaniumDeposits: [deposit], playerTitanium: { "local-player": 0 } };
  const session = new TestSession(initial);
  const world = new THREE.Group();
  const system = new UnitSystem(world, map, [], [], session);
  const root = new THREE.Group();
  system.attachScoutDrone(scout.id, root, new THREE.Group(), options);
  system.select([scout.id]);
  system.update(0.1);
  expect(system.selectedUnits()[0]?.harvest?.phase).toBe("extracting");
  expect(system.inspect().units[0]?.buildingWork).toBeUndefined();
  expect(system.selectedGroups()[0]?.cargoTitanium).toBe(2);
  scout.cargoTitanium = 20;
  scout.moving = true;
  scout.harvest = { depositId: deposit.id, phase: "to-dropoff", dropoffId: "home", workPosition: toSimPoint(-8, 0) };
  session.frames.push({ ...frame(2, scout, []), titaniumDeposits: [deposit] });
  system.update(0.1);
  expect(system.selectedGroups()[0]?.cargoTitanium).toBe(20);
  expect(system.selectedUnits()[0]?.harvest?.phase).toBe("to-dropoff");
  scout.cargoTitanium = 0;
  scout.harvest = { depositId: deposit.id, phase: "to-deposit", workPosition: toSimPoint(0, 0) };
  session.frames.push({ ...frame(3, scout, []), playerTitanium: { "local-player": 20 } });
  system.update(0.1);
  expect(system.selectedGroups()[0]?.cargoTitanium).toBe(0);
  expect(system.titanium).toBe(20);
  system.dispose();
});

describe("unit presentation timing", () => {
  test("damaged health fills stay aligned with their backing at every unit rotation", () => {
    const parent = new THREE.Group();
    const bar = createHealthBar(3, 2.4);
    parent.add(bar.root);
    for (const health of [100, 65, 10, 1, 0]) {
      updateHealthBar(bar, health, 100, true);
      for (const rotation of [0, Math.PI / 4, Math.PI / 2, Math.PI]) {
        parent.rotation.set(.2, rotation, -.15);
        parent.updateMatrixWorld(true);
        expect(bar.fill.getWorldPosition(new THREE.Vector3()).distanceTo(
          bar.root.getWorldPosition(new THREE.Vector3()),
        )).toBeLessThan(.00001);
        if (health > 0) expect(-bar.fill.center.x * bar.fill.scale.x).toBeCloseTo(-.5);
      }
    }
  });

  test("ground attack feedback survives worker delay and stays at the ground coordinate", () => {
    const artillery = unit("behemoth");
    artillery.order = "idle";
    artillery.attacking = false;
    const enemy = unit("ghostrunner");
    enemy.ownerId = "enemy-player";
    const session = new TestSession(frame(1, [artillery, enemy], []));
    session.submissionStatus = "queued";
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [spawn(artillery)], [], session);
    const root = new THREE.Group();
    const visual = new THREE.Group();
    for (const name of ["TrackBeltXNegative", "TrackBeltXPositive"]) {
      const belt = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ map: new THREE.Texture() }),
      );
      belt.name = name;
      visual.add(belt);
    }
    root.add(visual);
    world.add(root);
    system.attachBehemoth(artillery.id, root, visual, options);
    system.select([artillery.id]);
    expect(system.attackGroundSelected(12, 7)).toBe(true);
    system.update(.15);
    const marker = world.getObjectByName("Ground attack target")!;
    expect(marker.visible).toBe(true);
    artillery.order = "attack-ground";
    artillery.attackTargetId = undefined;
    artillery.attackGroundTarget = toSimPoint(12, 7);
    artillery.attacking = true;
    session.frames.push(frame(2, [artillery, enemy], []));
    system.update(.1);
    enemy.position = toSimPoint(30, 30);
    session.frames.push(frame(3, [artillery, enemy], []));
    system.update(2);
    expect(marker.visible).toBe(true);
    expect(marker.position.x).toBe(12);
    expect(marker.position.z).toBe(7);
    expect(system.selectedUnits()[0]?.attackTargetId).toBeUndefined();
    system.select();
    system.update(0);
    expect(marker.visible).toBe(false);
    system.select([artillery.id]);
    system.update(0);
    expect(marker.visible).toBe(true);
    artillery.order = "idle";
    artillery.attackGroundTarget = undefined;
    session.frames.push(frame(4, [artillery, enemy], []));
    system.update(0);
    expect(marker.visible).toBe(false);
  });

  test("enemy units are inspectable but cannot receive local orders", () => {
    const enemy = unit("ghostrunner");
    enemy.ownerId = "enemy-player";
    const session = new TestSession(frame(1, enemy, []));
    const system = new UnitSystem(new THREE.Group(), map, [spawn(enemy)], [], session);
    const root = new THREE.Group();
    system.attachGhostrunner(enemy.id, root, [new THREE.AnimationClip("Idle", 1, [])], options);
    system.select([enemy.id]);
    expect(system.selectedUnits()).toHaveLength(1);
    expect(system.selectedCommandableUnits()).toHaveLength(0);
    expect(system.moveSelected(5, 5)).toBe(false);
    expect(system.stopSelected()).toBe(false);
    expect(system.attackSelected("building-1")).toBe(false);
    expect(system.attackGroundSelected(5, 5)).toBe(false);
    expect(session.commands).toHaveLength(0);
  });

  test("creates a trained unit model from a later authoritative frame", async () => {
    const session = new TestSession(frame(1, [], []));
    const world = new THREE.Group();
    const loadedKinds: UnitState["kind"][] = [];
    const system = new UnitSystem(
      world,
      map,
      [],
      [],
      session,
      undefined,
      async (state) => {
        loadedKinds.push(state.kind);
        const root = new THREE.Group();
        root.name = `${state.kind} trained model`;
        const visual = new THREE.Group();
        root.add(visual);
        return { root, visual, animations: [], options };
      },
    );
    const trained = {
      ...unit("hornet"),
      id: "local-player-hornet-1",
      position: toSimPoint(4, 2),
      target: toSimPoint(4, 2),
      order: "idle" as const,
      moving: false,
      attacking: false,
      attackTargetId: undefined,
    };

    session.frames.push(frame(2, trained, []));
    system.update(0);
    await Promise.resolve();

    const root = world.getObjectByName("hornet trained model");
    expect(loadedKinds).toEqual(["hornet"]);
    expect(root?.userData.unitId).toBe(trained.id);
    expect(root?.position.x).toBe(4);
    expect(root?.position.z).toBe(2);
    expect(system.selectables).toContain(root!);
  });

  test("falls back to a selectable trained unit when its model fails to load", async () => {
    const session = new TestSession(frame(1, [], []));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [],
      [],
      session,
      undefined,
      async () => Promise.reject(new Error("asset unavailable")),
    );
    const trained = {
      ...unit("scout-drone"),
      id: "local-player-scout-drone-2",
      order: "idle" as const,
      moving: false,
      attacking: false,
      attackTargetId: undefined,
    };

    session.frames.push(frame(2, trained, []));
    system.update(0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const fallback = world.getObjectByName("Unit fallback");
    expect(fallback?.userData.unitId).toBe(trained.id);
    expect(fallback?.visible).toBe(true);
    expect(system.selectables).toContain(fallback!);
  });

  test("submits production and rally commands for one selected friendly Command Center", () => {
    const commandCenter = activeBuilding("command-center-1", "command-center", {
      ownerId: "local-player",
      productionQueue: [{
        id: "training-1",
        kind: "hornet",
        progressTicks: 50,
        totalTicks: 200,
      }],
      rallyPoint: toSimPoint(12, 4),
    });
    const session = new TestSession(frame(1, [], commandCenter));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [],
      [],
      session,
      () => new THREE.Group(),
    );
    system.select([commandCenter.id]);

    expect(system.selectedCommandCenter()).toMatchObject({
      id: commandCenter.id,
      productionQueue: [expect.objectContaining({ id: "training-1", kind: "hornet" })],
    });
    expect(world.getObjectByName("Rally point")).toMatchObject({
      visible: true,
      position: expect.objectContaining({ x: 12, z: 4 }),
    });
    expect(system.trainSelected("behemoth")).toBe(true);
    expect(system.cancelTrainingSelected("training-1")).toBe(true);
    expect(system.setRallyPointSelected(18, 6)).toBe(true);
    expect(session.commands).toEqual([
      { type: "train", buildingId: commandCenter.id, kind: "behemoth" },
      { type: "cancel-training", buildingId: commandCenter.id, itemId: "training-1" },
      { type: "set-rally-point", buildingId: commandCenter.id, target: toSimPoint(18, 6) },
    ]);
  });

  test("clears selection and rejects presentation commands after an authoritative result", () => {
    const ghostrunner = unit("ghostrunner");
    const session = new TestSession(frame(1, ghostrunner, []));
    const system = new UnitSystem(new THREE.Group(), map, [spawn(ghostrunner)], [], session);
    system.attachGhostrunner(ghostrunner.id, new THREE.Group(), [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
    ], options);
    system.select([ghostrunner.id]);

    const matchResult = {
      winnerId: "enemy-player",
      defeatedPlayerIds: ["local-player"],
      resolvedTick: 600,
      stats: {
        "local-player": { titaniumMined: 40, unitsTrained: 2, unitsLost: 3, enemyUnitsDestroyed: 1 },
        "enemy-player": { titaniumMined: 60, unitsTrained: 4, unitsLost: 1, enemyUnitsDestroyed: 3 },
      },
    };
    session.frames.push({ ...frame(2, ghostrunner, []), matchResult });
    system.update(0);

    expect(system.matchResult).toEqual(matchResult);
    expect(system.matchOutcome).toBe("defeat");
    expect(system.matchSummary).toEqual({
      seconds: 60, titaniumMined: 40, unitsTrained: 2, unitsLost: 3, enemyUnitsDestroyed: 1,
    });
    expect(system.selectedUnits()).toEqual([]);
    expect(system.moveSelected(4, 0)).toBe(false);
    expect(system.select([ghostrunner.id])).toBe(0);
    expect(session.commands).toEqual([]);
  });

  test("previews Scout construction and builds the site up from the ground inside a scaffold", async () => {
    const scout = unit("scout-drone");
    const session = new TestSession(frame(1, scout, []));
    const world = new THREE.Group();
    const finished = new THREE.MeshStandardMaterial();
    const system = new UnitSystem(
      world,
      map,
      [spawn(scout)],
      [],
      session,
      (state) => {
        const root = new THREE.Group();
        root.name = `${state.kind} construction`;
        // Three metres tall, standing on the ground.
        const model = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 2).translate(0, 1.5, 0), finished);
        model.name = "Building model mesh";
        root.add(model);
        return root;
      },
      undefined,
      undefined,
      scaffoldKit,
    );
    attachHoveringScout(system, scout.id);
    system.select([scout.id]);

    expect(system.previewConstruction("turret", 0, 0)).toBe(false);
    expect(system.previewConstruction("turret", 3, 0)).toBe(true);
    expect(world.getObjectByName("Construction placement")?.visible).toBe(true);
    expect(system.buildSelected("turret", 3, 0)).toBe(true);
    expect(session.commands).toEqual([expect.objectContaining({
      type: "build",
      unitIds: [scout.id],
      kind: "turret",
      target: { x: 3 * POSITION_SCALE, z: 0 },
    })]);

    const site = activeBuilding("turret-site", "turret", {
      lifecycle: "constructing",
      constructionProgress: 0,
      ownerId: "local-player",
      health: 1,
      maxHealth: 900,
      position: { x: 3 * POSITION_SCALE, z: 0 },
      weapon: {
        range: 18 * POSITION_SCALE,
        damage: 25,
        intervalTicks: 6,
        cooldownTicks: 0,
        facing: 0,
      },
    });
    const travellingScout = structuredClone(scout);
    travellingScout.order = "build";
    travellingScout.attacking = false;
    travellingScout.moving = true;
    travellingScout.constructionTargetId = site.id;
    travellingScout.target = { ...site.position };
    session.frames.push(frame(2, travellingScout, site));
    system.update(0);
    await kitLoaded();
    system.update(0);
    const model = world.getObjectByName("turret construction")!.getObjectByName("Building model mesh") as THREE.Mesh;
    const work = () => system.inspect().units[0]!.buildingWork;
    // Nothing is built yet, so the site is clicked through its scaffold and pad alone.
    expect(work()).toBeUndefined();
    expect(clickedFromAbove(system, world, 3.3, 0.4)).toBe(site.id);
    expect(clickedFromAbove(system, world, 9, 0.4)).toBeUndefined();

    const workingScout = structuredClone(travellingScout);
    workingScout.moving = false;
    const quarterBuilt = { ...structuredClone(site), constructionProgress: 0.25, health: 225 };
    session.frames.push(frame(3, workingScout, quarterBuilt));
    // A second for the drone to turn to the site, rise to its deck and bring its tools out.
    for (let step = 0; step < 20; step += 1) system.update(0.05);
    session.frames.push(frame(4, workingScout, { ...quarterBuilt, constructionProgress: 0.35, health: 315 }));
    system.update(0);
    // The model is never stretched: it is cut off at the height built so far, where the drone works.
    expect(model.parent!.scale.y).toBe(1);
    expect(model.material).not.toBe(finished);
    expect(work()!.to[1]).toBeCloseTo(0.75);
    // Between two simulation ticks the cut keeps rising.
    system.update(0.05);
    expect(work()!.to[1]).toBeCloseTo(0.9);
    expect(clickedFromAbove(system, world, 3.3, 0.4)).toBe(site.id);
    // The model is clicked only where it is built: below the cut at 0.9 m, not above it.
    const levelWith = (height: number) =>
      clicked(system, world, new THREE.Vector3(3.5, height, 30), new THREE.Vector3(3.5, height, 0));
    expect(levelWith(0.6)).toBe(site.id);
    expect(levelWith(2.4)).toBeUndefined();
    system.select([site.id]);
    expect(world.getObjectByName("Turret attack range")?.visible).toBe(false);
    expect(system.selectedBuildings()[0]).toMatchObject({
      lifecycle: "constructing",
      constructionProgress: 0.35,
      working: true,
    });
    system.select([scout.id]);
    expect(system.resumeConstructionSelected(site.id)).toBe(true);
    expect(session.commands[1]).toEqual(expect.objectContaining({
      type: "resume-construction",
      unitIds: [scout.id],
      buildingId: site.id,
    }));

    const completed = structuredClone(site);
    completed.lifecycle = "active";
    completed.constructionProgress = 1;
    completed.health = completed.maxHealth;
    session.frames.push(frame(5, scout, completed));
    system.update(0);
    // Complete: the untouched model from the first frame, while the scaffold is still leaving.
    expect(model.material).toBe(finished);
    expect(clickedFromAbove(system, world, 4.08, 0.4)).toBe(site.id);
    system.update(1);
    expect(work()).toBeUndefined();
    // A second later nothing of the site is left around the building.
    expect(clickedFromAbove(system, world, 4.08, 0.4)).toBeUndefined();
    expect(clickedFromAbove(system, world, 3.3, 0.4)).toBe(site.id);
    system.select([completed.id]);
    expect(world.getObjectByName("Turret attack range")?.visible).toBe(true);
  });

  test("drops the scaffold and sinks a half-built site destroyed before completion into a heap of rubble", async () => {
    const ghostrunner = unit("ghostrunner");
    const session = new TestSession(frame(1, ghostrunner, []));
    const world = new THREE.Group();
    const finished = new THREE.MeshStandardMaterial();
    let finishedDisposed = false;
    finished.addEventListener("dispose", () => {
      finishedDisposed = true;
    });
    const system = new UnitSystem(
      world,
      map,
      [spawn(ghostrunner)],
      [],
      session,
      () => {
        const root = new THREE.Group();
        root.name = "site model";
        const model = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 2).translate(0, 1.5, 0), finished);
        model.name = "Building model mesh";
        root.add(model);
        return root;
      },
      undefined,
      undefined,
      scaffoldKit,
      wreckKit,
    );
    await prepareEffects(system);
    const site = activeBuilding("turret-site", "turret", {
      lifecycle: "constructing",
      constructionProgress: 0.4,
      health: 200,
      maxHealth: 900,
    });
    session.frames.push(frame(2, ghostrunner, site));
    system.update(0);
    await kitLoaded();
    system.update(0);
    const root = world.getObjectByName("site model")!;
    const model = root.getObjectByName("Building model mesh") as THREE.Mesh;
    expect(clickedFromAbove(system, world, 11.08, 2.4)).toBe(site.id);

    session.frames.push(frame(3, ghostrunner, [], [{
      type: "building-died",
      tick: 2,
      id: site.id,
      attackerId: ghostrunner.id,
    }]));
    system.update(0);
    expect(clickedFromAbove(system, world, 11.08, 2.4)).toBeUndefined();

    play(system, 0.8);
    // The stump keeps its cut while it goes down, with no fire: nothing in it was finished.
    expect(world.getObjectByName("site model")).toBe(root);
    expect(model.material).not.toBe(finished);
    expect(root.position.y).toBeLessThan(0);
    expect(root.rotation.x).toBeCloseTo(0);
    expect(root.rotation.z).toBeCloseTo(0);
    expect(leftovers(world, "site-rubble-small")).toHaveLength(1);
    expect(leftovers(world, "turret-ruin")).toHaveLength(0);

    play(system, 1);
    expect(world.getObjectByName("site model")).toBeUndefined();
    // The model belongs to its factory and may be shared: it gets its own material back, untouched.
    expect(model.material).toBe(finished);
    expect(finished.opacity).toBe(1);
    expect(finishedDisposed).toBe(false);
    // The heap lies for most of a minute, then sinks into the sand.
    play(system, 40);
    expect(leftovers(world, "site-rubble-small")).toHaveLength(1);
    play(system, 15);
    expect(leftovers(world, "site-rubble-small")).toHaveLength(0);
  });

  test("keeps placement active until a queued build is authoritatively accepted", () => {
    const scout = unit("scout-drone");
    const session = new TestSession(frame(1, scout, []));
    session.submissionStatus = "queued";
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [spawn(scout)], [], session);
    system.attachScoutDrone(scout.id, new THREE.Group(), new THREE.Group(), options);
    system.select([scout.id]);
    system.previewConstruction("turret", 3, 0);
    const resolutions: boolean[] = [];

    expect(system.buildSelected("turret", 3, 0, (accepted) => {
      resolutions.push(accepted);
    })).toBe(true);
    expect(world.getObjectByName("Construction placement")?.visible).toBe(true);
    expect(resolutions).toEqual([]);

    session.results.set("test", {
      accepted: true,
      commandId: "test",
      duplicate: false,
      playerId: "local-player",
      serverTick: 1,
    });
    system.update(0);

    expect(resolutions).toEqual([true]);
    expect(world.getObjectByName("Construction placement")?.visible).toBe(false);
  });

  test("keeps placement available after an authoritative build rejection", () => {
    const scout = unit("scout-drone");
    const session = new TestSession(frame(1, scout, []));
    session.submissionStatus = "queued";
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [spawn(scout)], [], session);
    system.attachScoutDrone(scout.id, new THREE.Group(), new THREE.Group(), options);
    system.select([scout.id]);
    system.previewConstruction("turret", 3, 0);
    const resolutions: boolean[] = [];
    system.buildSelected("turret", 3, 0, (accepted) => resolutions.push(accepted));

    session.results.set("test", {
      accepted: false,
      commandId: "test",
      duplicate: false,
      playerId: "local-player",
      serverTick: 1,
    });
    system.update(0);

    expect(resolutions).toEqual([false]);
    expect(world.getObjectByName("Construction placement")?.visible).toBe(true);
  });

  test("faces newly constructed Command Centers toward the gameplay camera", () => {
    const scout = unit("scout-drone");
    const session = new TestSession(frame(1, scout, []));
    const system = new UnitSystem(new THREE.Group(), map, [spawn(scout)], [], session);
    system.attachScoutDrone(scout.id, new THREE.Group(), new THREE.Group(), options);
    system.select([scout.id]);

    expect(system.buildSelected("command-center", 12, 0)).toBe(true);
    expect(session.commands[0]).toEqual(expect.objectContaining({
      type: "build",
      kind: "command-center",
      rotation: Math.PI / 4,
    }));
  });

  test("offers construction only for selected locally owned Scouts", () => {
    const friendlyScout = unit("scout-drone");
    const enemyScout = { ...unit("scout-drone"), id: "enemy-scout", ownerId: "enemy-player" };
    const session = new TestSession(frame(1, [friendlyScout, enemyScout], []));
    const system = new UnitSystem(
      new THREE.Group(),
      map,
      [spawn(friendlyScout), spawn(enemyScout)],
      [],
      session,
    );
    system.attachScoutDrone(friendlyScout.id, new THREE.Group(), new THREE.Group(), options);
    system.attachScoutDrone(enemyScout.id, new THREE.Group(), new THREE.Group(), options);

    system.select([enemyScout.id]);
    expect(system.canSelectedBuild()).toBe(false);
    system.select([friendlyScout.id]);
    expect(system.canSelectedBuild()).toBe(true);
  });

  test("selects buildings and shows contextual health for units and buildings", () => {
    const ghostrunner = unit("ghostrunner");
    const building = activeBuilding("enemy-command-center", "command-center");
    const session = new TestSession(frame(1, ghostrunner, building));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [spawn(ghostrunner)],
      [],
      session,
      (state) => {
        const root = new THREE.Group();
        root.name = `${state.kind} model`;
        root.add(new THREE.Mesh(new THREE.BoxGeometry(4, 3, 4)));
        return root;
      },
    );
    const unitRoot = new THREE.Group();
    system.attachGhostrunner(ghostrunner.id, unitRoot, [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
    ], options);
    const buildingRoot = world.getObjectByName("command-center model")!;
    const unitHealth = unitRoot.getObjectByName("Health bar")!;
    const buildingHealth = buildingRoot.getObjectByName("Health bar")!;

    expect(system.selectables).toContain(buildingRoot);
    expect(unitHealth.visible).toBe(false);
    expect(buildingHealth.visible).toBe(false);

    system.select([building.id]);

    expect(system.selectedBuildings()).toEqual([expect.objectContaining({
      id: building.id,
      kind: "command-center",
      name: "Command Center",
      friendly: false,
      health: 2_500,
      maxHealth: 2_500,
    })]);
    expect(buildingRoot.getObjectByName("Selection ring")?.visible).toBe(true);
    expect(buildingHealth.visible).toBe(true);

    system.select([ghostrunner.id]);
    const healthBackground = unitHealth.getObjectByName("Health bar background") as THREE.Sprite;
    const healthFill = unitHealth.getObjectByName("Health bar fill") as THREE.Sprite;
    const layerOrder = [healthBackground.renderOrder, healthFill.renderOrder];
    unitRoot.rotation.y = Math.PI;
    expect([healthBackground.renderOrder, healthFill.renderOrder]).toEqual(layerOrder);
    expect(healthFill.renderOrder).toBeGreaterThan(healthBackground.renderOrder);
    expect(healthFill.position.z).toBe(0);
    expect(unitHealth.visible).toBe(true);
    expect(buildingHealth.visible).toBe(false);

    system.select();
    const damagedBuilding = structuredClone(building);
    damagedBuilding.health = 2_400;
    session.frames.push(frame(2, ghostrunner, damagedBuilding, [{
      type: "damage",
      tick: 1,
      attackerId: ghostrunner.id,
      targetId: building.id,
      target: "building",
      amount: 100,
      health: 2_400,
    }]));
    system.update(0);

    expect(unitHealth.visible).toBe(true);
    expect(buildingHealth.visible).toBe(true);
    expect((buildingHealth.getObjectByName("Health bar fill") as THREE.Sprite).scale.x)
      .toBeCloseTo(2.4 / 2.5);

    session.frames.push({
      ...frame(33, ghostrunner, damagedBuilding),
      tick: 32,
    });
    system.update(0);

    expect(unitHealth.visible).toBe(false);
    expect(buildingHealth.visible).toBe(true);
  });

  test("a destroyed building collapses into a ruin and leaves the model it shares untouched", async () => {
    const ghostrunner = unit("ghostrunner");
    const doomed = activeBuilding("turret-doomed");
    const survivor = activeBuilding("turret-survivor", "turret", {
      position: { x: -10 * POSITION_SCALE, z: 2 * POSITION_SCALE },
    });
    // Mirrors the match's model library: every building is a clone of one loaded source.
    const texture = new THREE.Texture();
    const source = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({ map: texture }),
    );
    source.name = "Building model mesh";
    const disposed = new Set<string>();
    source.geometry.addEventListener("dispose", () => disposed.add("geometry"));
    source.material.addEventListener("dispose", () => disposed.add("material"));
    texture.addEventListener("dispose", () => disposed.add("texture"));
    const session = new TestSession(frame(1, ghostrunner, []));
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [spawn(ghostrunner)], [], session, async () => {
      const root = new THREE.Group();
      root.add(source.clone());
      return root;
    }, undefined, undefined, scaffoldKit, wreckKit);
    system.attachGhostrunner(ghostrunner.id, new THREE.Group(), [new THREE.AnimationClip("Idle", 1, [])], options);
    await prepareEffects(system);
    // Warming the effects up leaves nothing in the world.
    expect(leftovers(world, "turret-ruin")).toHaveLength(0);

    session.frames.push(frame(2, ghostrunner, [doomed, survivor]));
    system.update(0);
    await Promise.resolve();

    const rootOf = (id: string) => system.selectables.find((root) => root.userData.buildingId === id)!;
    const meshOf = (root: THREE.Object3D) => root.getObjectByName("Building model mesh") as THREE.Mesh<
      THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const doomedRoot = rootOf(doomed.id);
    const survivorRoot = rootOf(survivor.id);
    const selectionRing = doomedRoot.getObjectByName("Selection ring") as THREE.Mesh;
    let selectionRingDisposed = false;
    selectionRing.geometry.addEventListener("dispose", () => {
      selectionRingDisposed = true;
    });
    // A selected unit must not keep a destroyed building standing.
    system.select([ghostrunner.id]);

    session.frames.push(frame(3, ghostrunner, [survivor], [{
      type: "building-died",
      tick: 2,
      id: doomed.id,
      attackerId: ghostrunner.id,
    }]));
    system.update(0);
    expect(system.attackables).not.toContain(doomedRoot);
    expect(selectionRingDisposed).toBe(true);

    // It burns where it stands for a beat, then goes down while its ruin rises in its place.
    play(system, 0.3);
    expect(doomedRoot.parent).toBe(world);
    expect(doomedRoot.position.y).toBeCloseTo(0, 1);
    expect(leftovers(world, "turret-ruin")).toHaveLength(0);
    play(system, 0.9);
    expect(doomedRoot.position.y).toBeLessThan(-0.2);
    expect(leftovers(world, "turret-ruin")).toHaveLength(1);
    play(system, 1);
    expect(doomedRoot.parent).toBeNull();
    const [ruin] = leftovers(world, "turret-ruin");
    expect(ruin!.x).toBeCloseTo(10);
    expect(ruin!.z).toBeCloseTo(2);

    const survivorMesh = meshOf(survivorRoot);
    expect(survivorRoot.parent).toBe(world);
    expect(survivorRoot.visible).toBe(true);
    expect(survivorMesh.material).toBe(meshOf(doomedRoot).material);
    expect(survivorMesh.material.opacity).toBe(1);
    expect(survivorMesh.material.transparent).toBe(false);
    expect(disposed.size).toBe(0);

    // The ruin smokes, goes cold, and has sunk into the sand a minute later.
    play(system, 50);
    expect(leftovers(world, "turret-ruin")).toHaveLength(1);
    play(system, 15);
    expect(leftovers(world, "turret-ruin")).toHaveLength(0);
    system.dispose();
  });
  test("shows its range, aims, then fires a synchronized heavy Turret projectile", async () => {
    const intruder = unit("ghostrunner");
    const turret = activeBuilding("enemy-turret", "turret", {
      position: { x: 4 * POSITION_SCALE, z: 0 },
      weapon: {
        range: 18 * POSITION_SCALE,
        damage: 25,
        intervalTicks: 6,
        cooldownTicks: 10,
        facing: -Math.PI / 2,
        targetId: intruder.id,
      },
    });
    const session = new TestSession(frame(1, intruder, turret));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [spawn(intruder)],
      [],
      session,
      async () => {
        const root = new THREE.Group();
        root.name = "turret model";
        root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 3, 2)));
        const head = createTurretHead();
        root.add(head);
        return root;
      },
    );
    system.attachGhostrunner(intruder.id, new THREE.Group(), [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
    ], options);
    await Promise.resolve();

    const head = world.getObjectByName("TurretHead")!;
    expect(head.rotation.y).toBeCloseTo(-Math.PI / 4, 5);
    expect(head.getObjectByName("TurretMuzzle")?.position.toArray()).toEqual([-1.585, 0.42, 0]);
    system.select([turret.id]);
    expect(world.getObjectByName("Turret attack range")?.visible).toBe(true);

    session.frames.push(frame(2, intruder, turret, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: turret.id,
      attack: "direct",
      targetId: intruder.id,
      target: { ...intruder.position },
      impactTick: 5,
    }]));
    system.update(0);

    const projectile = world.getObjectByName("Turret projectile")!;
    expect(projectile).toBeDefined();
    const authoredMuzzle = head.getObjectByName("TurretMuzzle")!;
    expect(projectile.position.distanceTo(authoredMuzzle.getWorldPosition(new THREE.Vector3()))).toBeLessThan(1e-6);
    // Keep the successful Hornet silhouette: a thin core that reads as a streak,
    // with extra turret weight coming from length instead of cylinder thickness.
    expect(projectile.scale.toArray()).toEqual([1, 1.35, 1]);
    expect(Math.abs(Math.atan2(
      Math.sin(-Math.PI / 4 - head.rotation.y),
      Math.cos(-Math.PI / 4 - head.rotation.y),
    ))).toBeLessThanOrEqual(THREE.MathUtils.degToRad(6));
    session.frames.push(frame(3, intruder, turret));
    system.update(0);
    const position = projectile.position.clone();
    system.update(0.04);
    expect(world.getObjectByName("Turret projectile")).toBeDefined();
    expect(projectile.position.equals(position)).toBe(false);
    session.frames.push(frame(5, intruder, turret));
    system.update(0);
    expect(world.getObjectByName("Turret projectile")).toBeDefined();
    session.frames.push(frame(6, intruder, turret));
    system.update(0);
    expect(world.getObjectByName("Turret projectile")).toBeUndefined();
  });

  test("presents a Turret shot when its model loads before the worker adds weapon state", () => {
    const intruder = unit("ghostrunner");
    intruder.position = toSimPoint(0, 8);
    const turret = activeBuilding("enemy-turret", "turret", {
      position: toSimPoint(0, 0),
      rotation: 0,
    });
    const session = new TestSession(frame(1, intruder, turret));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [],
      [],
      session,
      () => {
        const root = new THREE.Group();
        const head = createTurretHead();
        root.add(head);
        return root;
      },
    );
    const armedTurret = structuredClone(turret);
    armedTurret.weapon = {
      range: 18 * POSITION_SCALE,
      damage: 25,
      intervalTicks: 6,
      cooldownTicks: 10,
      facing: 0,
      targetId: intruder.id,
    };
    expect(world.getObjectByName("TurretMuzzle")).toBeDefined();

    session.frames.push(frame(2, intruder, armedTurret, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: turret.id,
      attack: "direct",
      targetId: intruder.id,
      target: { ...intruder.position },
      impactTick: 3,
    }]));
    for (let frameIndex = 0; frameIndex < 60
      && !world.getObjectByName("Turret projectile"); frameIndex += 1) {
      system.update(1 / 60);
    }

    expect(world.getObjectByName("Turret projectile")).toBeDefined();
    system.dispose();
  });

  test("does not compress a late Turret shot into the next firing interval", async () => {
    const intruder = unit("ghostrunner");
    intruder.position = toSimPoint(0, 8);
    const turret = activeBuilding("enemy-turret", "turret", {
      position: toSimPoint(0, 0),
      rotation: 0,
      weapon: {
        range: 18 * POSITION_SCALE,
        damage: 25,
        intervalTicks: 6,
        cooldownTicks: 6,
        facing: 0,
        targetId: intruder.id,
      },
    });
    let resolveModel!: (root: THREE.Group) => void;
    const model = new Promise<THREE.Group>((resolve) => {
      resolveModel = resolve;
    });
    const session = new TestSession(frame(1, intruder, turret));
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [], [], session, () => model);

    session.frames.push(frame(2, intruder, turret, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: turret.id,
      attack: "direct",
      targetId: intruder.id,
      target: { ...intruder.position },
      impactTick: 5,
    }]));
    system.update(0);
    session.frames.push(frame(3, intruder, turret));
    system.update(0);

    const root = new THREE.Group();
    const head = createTurretHead();
    root.add(head);
    resolveModel(root);
    await Promise.resolve();
    await Promise.resolve();

    expect(world.getObjectByName("Turret projectile")).toBeUndefined();
    session.frames.push(frame(8, intruder, turret, [{
      type: "weapon-fired",
      tick: 7,
      attackerId: turret.id,
      attack: "direct",
      targetId: intruder.id,
      target: { ...intruder.position },
      impactTick: 11,
    }]));
    system.update(0);
    expect(world.getObjectByName("Turret projectile")).toBeDefined();
    system.dispose();
  });

  test("does not replay an expired Turret shot after firing and impact frames coalesce", async () => {
    const intruder = unit("ghostrunner");
    const turret = activeBuilding("enemy-turret", "turret", {
      position: toSimPoint(0, 0),
      rotation: 0,
    });
    const session = new TestSession(frame(1, intruder, turret));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world, map, [spawn(intruder)], [], session, undefined, undefined, undefined, scaffoldKit, wreckKit,
    );
    const intruderRoot = new THREE.Group();
    system.attachGhostrunner(intruder.id, intruderRoot, [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
      new THREE.AnimationClip("Dead", 1, []),
    ], options);
    const turretRoot = new THREE.Group();
    const head = createTurretHead();
    turretRoot.add(head);
    system.attachBuilding(turret.id, turretRoot);
    await prepareEffects(system);

    session.frames.push(frame(5, [], turret, [
      {
        type: "weapon-fired",
        tick: 1,
        attackerId: turret.id,
        attack: "direct",
        targetId: intruder.id,
        target: { ...intruder.position },
        impactTick: 4,
      },
      {
        type: "damage",
        tick: 4,
        attackerId: turret.id,
        targetId: intruder.id,
        target: "unit",
        amount: intruder.health,
        health: 0,
      },
      {
        type: "unit-died",
        tick: 4,
        id: intruder.id,
        attackerId: turret.id,
      },
    ]));
    system.update(0.1);

    expect(world.getObjectByName("Turret projectile")).toBeUndefined();
    expect(intruderRoot.visible).toBe(true);
    system.dispose();
  });

  test("sweeps an idle Turret head and aims it at its current target", async () => {
    const target = unit("ghostrunner");
    target.position = { x: 0, z: 10 * POSITION_SCALE };
    const weapon = {
      range: 18 * POSITION_SCALE,
      damage: 25,
      intervalTicks: 6,
      cooldownTicks: 0,
      facing: -Math.PI / 2,
    };
    const turret = activeBuilding("enemy-turret", "turret", {
      position: { x: 0, z: 0 },
      rotation: Math.PI / 4,
      weapon,
    });
    const session = new TestSession(frame(1, target, turret));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [spawn(target)],
      [],
      session,
      async () => {
        const root = new THREE.Group();
        const head = createTurretHead();
        root.add(head);
        return root;
      },
    );
    await Promise.resolve();

    const head = world.getObjectByName("TurretHead")!;
    system.update(1);
    expect(Math.abs(head.rotation.y)).toBeGreaterThan(0.01);

    const attackingTurret = structuredClone(turret);
    attackingTurret.weapon = { ...weapon, targetId: target.id };
    session.frames.push(frame(2, target, attackingTurret));
    const rotationBeforeAiming = head.rotation.y;
    system.update(0);

    expect(head.rotation.y).toBe(rotationBeforeAiming);
    for (let step = 0; step < 20; step += 1) system.update(0.05);
    expect(head.rotation.y).toBeCloseTo(Math.PI / 4, 2);
  });

  test("animates Turret aim every render frame between simulation ticks", async () => {
    const target = unit("ghostrunner");
    target.position = toSimPoint(0, 10);
    const turret = activeBuilding("enemy-turret", "turret", {
      position: toSimPoint(0, 0),
      rotation: 0,
      weapon: {
        range: 18 * POSITION_SCALE,
        damage: 25,
        intervalTicks: 6,
        cooldownTicks: 0,
        facing: -Math.PI / 2,
        targetId: target.id,
      },
    });
    const session = new TestSession(frame(1, target, turret));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [],
      [],
      session,
      () => {
        const root = new THREE.Group();
        const head = createTurretHead();
        root.add(head);
        return root;
      },
    );
    await Promise.resolve();

    const head = world.getObjectByName("TurretHead")!;
    const angles = [head.rotation.y];
    for (let frameIndex = 0; frameIndex < 5; frameIndex += 1) {
      system.update(1 / 60);
      angles.push(head.rotation.y);
    }

    for (let index = 1; index < angles.length; index += 1) {
      expect(angles[index]).toBeGreaterThan(angles[index - 1]!);
    }
    system.dispose();
  });

  test("falls back to a selectable building presentation when model loading fails", async () => {
    const ghostrunner = unit("ghostrunner");
    const building = activeBuilding("failed-model");
    const session = new TestSession(frame(1, ghostrunner, []));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [spawn(ghostrunner)],
      [],
      session,
      async () => Promise.reject(new Error("asset unavailable")),
    );

    session.frames.push(frame(2, ghostrunner, building));
    system.update(0);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const fallback = world.getObjectByName("Building fallback");
    expect(fallback?.userData.buildingId).toBe(building.id);
    expect(fallback?.getObjectByName("Building fallback footprint")?.visible).toBe(true);
    expect(fallback?.getObjectByName("Selection ring")).toBeDefined();
    expect(system.attackables).toContain(fallback!);
  });

  test("advances Ghostrunner attack animation on every render frame", () => {
    const ghostrunner = unit("ghostrunner");
    ghostrunner.target = { x: 0, z: 10 * POSITION_SCALE };
    const building = activeBuilding("building-1", "turret", {
      position: ghostrunner.target,
    });
    const session = new TestSession(frame(1, ghostrunner, building));
    const system = new UnitSystem(new THREE.Group(), map, [spawn(ghostrunner)], [], session);
    const clips = [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
    ];
    system.attachGhostrunner(ghostrunner.id, new THREE.Group(), clips, options);
    const presentation = (system as unknown as {
      presentations: Map<string, { actions: Record<string, THREE.AnimationAction> }>;
    }).presentations.get(ghostrunner.id)!;

    system.update(0.016);
    const firstFrameTime = presentation.actions.attack.time;
    system.update(0.016);

    expect(firstFrameTime).toBeGreaterThan(0);
    expect(presentation.actions.attack.time).toBeGreaterThan(firstFrameTime);
  });

  test("a Ghostrunner falls where it was killed and leaves a husk that later sinks", async () => {
    const ghostrunner = unit("ghostrunner");
    const building = activeBuilding("building-1", "turret", {
      position: ghostrunner.target,
    });
    const session = new TestSession(frame(1, ghostrunner, building));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world, map, [spawn(ghostrunner)], [], session, undefined, undefined, undefined, scaffoldKit, wreckKit,
    );
    const root = new THREE.Group();
    const body = new THREE.MeshStandardMaterial();
    const corpse = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), body);
    root.add(corpse);
    world.add(root);
    const clips = [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
      new THREE.AnimationClip("Dead", 3, []),
    ];
    system.attachGhostrunner(ghostrunner.id, root, clips, options);
    await prepareEffects(system);

    system.select([ghostrunner.id]);
    expect(root.getObjectByName("Selection ring")?.visible).toBe(true);
    session.frames.push(frame(2, [], building, [{
      type: "unit-died",
      tick: 1,
      id: ghostrunner.id,
      attackerId: "behemoth-1",
    }]));

    system.update(0);
    const presentation = (system as unknown as {
      presentations: Map<string, {
        actions: Record<string, THREE.AnimationAction>;
        state: string;
      }>;
    }).presentations.get(ghostrunner.id)!;
    expect(root.visible).toBe(true);
    expect(root.getObjectByName("Selection ring")?.visible).toBe(false);
    expect(system.select([ghostrunner.id])).toBe(0);
    expect(presentation.state).toBe("death");
    expect(presentation.actions.death.isRunning()).toBe(true);
    expect(leftovers(world, "ghostrunner-wreck")).toHaveLength(0);

    session.frames.push(frame(3, [], building));
    // The clip runs on while the body, once down, darkens on materials of its own.
    play(system, 1.5);
    expect(root.visible).toBe(true);
    expect(presentation.actions.death.time).toBeGreaterThan(2);
    expect(corpse.material).not.toBe(body);
    expect((corpse.material as THREE.MeshStandardMaterial).color.r).toBeLessThan(1);
    expect(body.color.r).toBe(1);

    // Then a husk takes the body's place, and sinks into the sand half a minute later.
    play(system, 0.6);
    expect(root.visible).toBe(false);
    expect(root.parent).toBeNull();
    expect(leftovers(world, "ghostrunner-wreck")).toHaveLength(1);
    play(system, 20);
    expect(leftovers(world, "ghostrunner-wreck")).toHaveLength(1);
    play(system, 8);
    expect(leftovers(world, "ghostrunner-wreck")).toHaveLength(0);
    system.dispose();
  });

  test("a Hornet killed on the move falls along its path and its wreck lies ahead of where it died", async () => {
    const hornet = unit("hornet");
    hornet.order = "move";
    hornet.attacking = false;
    hornet.attackTargetId = undefined;
    hornet.moving = true;
    const session = new TestSession(frame(1, hornet, []));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world, map, [spawn(hornet)], [], session, undefined, undefined, undefined, scaffoldKit, wreckKit,
    );
    const root = new THREE.Group();
    const visual = new THREE.Group();
    root.add(visual);
    system.attachHornet(hornet.id, root, visual, options);
    await prepareEffects(system);
    // It flies towards +x at 5 m/s.
    play(system, 0.3);
    session.frames.push(frame(2, [], [], [{ type: "unit-died", tick: 1, id: hornet.id, attackerId: "turret-1" }]));

    system.update(0);
    expect(root.visible).toBe(true);
    play(system, 0.3);
    // Still in the air, already past the spot.
    expect(root.visible).toBe(true);
    expect(root.position.x).toBeGreaterThan(0.5);
    expect(root.position.y).toBeGreaterThan(0.5);
    play(system, 1.2);
    expect(root.visible).toBe(false);
    const [wreck] = leftovers(world, "hornet-wreck");
    expect(wreck!.x).toBeGreaterThan(1);
    expect(wreck!.y).toBeCloseTo(0);
    expect(Math.abs(wreck!.z)).toBeLessThan(0.2);
    system.dispose();
  });

  test("a unit that dies before the wreck kit has loaded vanishes at once", () => {
    const hornet = unit("hornet");
    const session = new TestSession(frame(1, hornet, []));
    const system = new UnitSystem(new THREE.Group(), map, [spawn(hornet)], [], session);
    const root = new THREE.Group();
    const visual = new THREE.Group();
    root.add(visual);
    system.attachHornet(hornet.id, root, visual, options);
    session.frames.push(frame(2, [], [], [{ type: "unit-died", tick: 1, id: hornet.id, attackerId: "turret-1" }]));
    system.update(0);
    expect(root.visible).toBe(false);
    expect(system.select([hornet.id])).toBe(0);
    system.dispose();
  });

  test("waits for the visual Behemoth impact before presenting an early death frame", () => {
    const behemoth = unit("behemoth");
    behemoth.order = "attack-ground";
    behemoth.attackTargetId = undefined;
    behemoth.attackGroundTarget = { ...behemoth.target };
    const ghostrunner = unit("ghostrunner");
    ghostrunner.id = "ghostrunner-target";
    ghostrunner.attacking = false;
    ghostrunner.order = "idle";
    const building = activeBuilding("building-1", "turret", {
      position: behemoth.target,
    });
    const session = new TestSession(frame(1, [behemoth, ghostrunner], building));
    const world = new THREE.Group();
    const system = new UnitSystem(
      world,
      map,
      [spawn(behemoth), spawn(ghostrunner)],
      [],
      session,
    );

    const ghostrunnerRoot = new THREE.Group();
    system.attachGhostrunner(ghostrunner.id, ghostrunnerRoot, [
      new THREE.AnimationClip("Idle", 1, []),
      new THREE.AnimationClip("Female_Throwing_Stance_Charge_inplace", 1, []),
      new THREE.AnimationClip("Attack", 1, []),
      new THREE.AnimationClip("Dead", 1, []),
    ], options);
    const behemothRoot = new THREE.Group();
    const visual = new THREE.Group();
    for (const name of ["TrackBeltXNegative", "TrackBeltXPositive"]) {
      const belt = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ map: new THREE.Texture() }),
      );
      belt.name = name;
      visual.add(belt);
    }
    behemothRoot.add(visual);
    behemothRoot.rotation.y = Math.PI;
    system.attachBehemoth(behemoth.id, behemothRoot, visual, {
      ...options,
      turnResponsiveness: 1,
    });

    session.frames.push(frame(2, [behemoth, ghostrunner], building, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: behemoth.id,
      attack: "ground",
      target: behemoth.target,
    }]));
    system.update(0);
    session.frames.push(frame(3, [behemoth], building, [{
      type: "unit-died",
      tick: 2,
      id: ghostrunner.id,
      attackerId: behemoth.id,
    }]));
    system.update(0.1);

    const presentation = (system as unknown as {
      presentations: Map<string, { state: string }>;
    }).presentations.get(ghostrunner.id)!;
    expect(ghostrunnerRoot.visible).toBe(true);
    expect(presentation.state).not.toBe("death");

    for (let frameIndex = 0; frameIndex < 80
      && !world.getObjectByName("Behemoth explosion"); frameIndex += 1) {
      system.update(0.1);
    }
    expect(world.getObjectByName("Behemoth explosion")).toBeDefined();
    expect(presentation.state).not.toBe("death");
    system.update(0.079);
    expect(presentation.state).not.toBe("death");
    system.update(0.002);
    expect(presentation.state).toBe("death");
  });

  test("retains a Hornet shot until its model is attached and facing the target", () => {
    const hornet = unit("hornet");
    const building = activeBuilding("building-1", "turret", {
      position: hornet.target,
    });
    const session = new TestSession(frame(1, hornet, building));
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [spawn(hornet)], [], session);
    session.frames.push(frame(2, hornet, building, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: hornet.id,
      attack: "direct",
      targetId: building.id,
      target: building.position,
      impactTick: 4,
    }]));

    system.update(0);
    expect(world.getObjectByName("Hornet projectile")).toBeUndefined();

    const buildingRoot = new THREE.Group();
    buildingRoot.position.set(10, 0, 0);
    buildingRoot.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)));
    world.add(buildingRoot);
    system.attachBuilding(building.id, buildingRoot);
    const hornetRoot = new THREE.Group();
    const visual = new THREE.Group();
    hornetRoot.add(visual);
    world.add(hornetRoot);
    system.attachHornet(hornet.id, hornetRoot, visual, options);

    expect(world.getObjectByName("Hornet projectile")).toBeUndefined();
    system.update(0.1);
    expect(world.getObjectByName("Hornet projectile")).toBeDefined();
  });

  test("keeps the number of lights fixed through a volley and still draws every shot", () => {
    const hornets = Array.from({ length: 12 }, (_, index) => ({
      ...unit("hornet"), id: `hornet-${index}`, facing: Math.PI / 2,
    }));
    const building = activeBuilding("building-1", "command-center", {
      position: hornets[0]!.target,
    });
    const session = new TestSession(frame(1, hornets, building));
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, hornets.map(spawn), [], session);
    for (const hornet of hornets) {
      const root = new THREE.Group();
      const visual = new THREE.Group();
      root.add(visual);
      world.add(root);
      system.attachHornet(hornet.id, root, visual, options);
    }
    const visibleLights = () => {
      const lights: THREE.PointLight[] = [];
      world.traverseVisible((object) => {
        if (object instanceof THREE.PointLight) lights.push(object);
      });
      return lights;
    };
    const lights = world.children.filter((object) => object instanceof THREE.PointLight);
    const idleVisible = visibleLights();
    const fire = (version: number) => {
      session.frames.push(frame(version, hornets, building, hornets.map((hornet) => ({
        type: "weapon-fired", tick: version - 1, attackerId: hornet.id,
        attack: "direct", targetId: building.id, target: building.position,
        impactTick: version + 4,
      }))));
      system.update(0.01);
    };
    expect(lights.every((light) => light.intensity === 0)).toBe(true);
    fire(2);
    expect(visibleLights()).toEqual(idleVisible);
    const lit = lights.filter((light) => light.intensity > 0).length;
    expect(lit).toBeGreaterThan(0);
    expect(world.children.filter((child) => child instanceof THREE.Sprite)).toHaveLength(12);
    expect(world.children.filter((child) => child.name === "Hornet projectile")).toHaveLength(12);
    system.update(0.2);
    expect(visibleLights()).toEqual(idleVisible);
    expect(lights.every((light) => light.intensity === 0)).toBe(true);
    fire(3);
    expect(visibleLights()).toEqual(idleVisible);
    expect(lights.filter((light) => light.intensity > 0)).toHaveLength(lit);
    system.dispose();
    expect(visibleLights()).toHaveLength(0);
  });

  test("drops a queued Hornet shot when the simulation stops the attack", () => {
    const hornet = unit("hornet");
    const building = activeBuilding("building-1", "turret", {
      position: hornet.target,
    });
    const session = new TestSession(frame(1, hornet, building));
    const world = new THREE.Group();
    const system = new UnitSystem(world, map, [spawn(hornet)], [], session);
    session.frames.push(frame(2, hornet, building, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: hornet.id,
      attack: "direct",
      targetId: building.id,
      target: building.position,
      impactTick: 4,
    }]));
    system.update(0);

    const waiting = structuredClone(hornet);
    waiting.attacking = false;
    session.frames.push(frame(3, waiting, building));
    system.update(0);

    const buildingRoot = new THREE.Group();
    buildingRoot.position.set(10, 0, 0);
    buildingRoot.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)));
    world.add(buildingRoot);
    system.attachBuilding(building.id, buildingRoot);
    const hornetRoot = new THREE.Group();
    const visual = new THREE.Group();
    hornetRoot.add(visual);
    world.add(hornetRoot);
    system.attachHornet(hornet.id, hornetRoot, visual, options);
    const initialRotation = hornetRoot.rotation.y;

    system.update(0.1);

    expect(world.getObjectByName("Hornet projectile")).toBeUndefined();
    expect(hornetRoot.rotation.y).toBe(initialRotation);
  });

  test("presents a Behemoth attack-ground event as a seven-rocket barrage", () => {
    const behemoth = unit("behemoth");
    behemoth.order = "attack-ground";
    behemoth.attackTargetId = undefined;
    behemoth.attackGroundTarget = { ...behemoth.target };
    behemoth.attackMinRange = 7 * POSITION_SCALE;
    behemoth.attackRange = 22 * POSITION_SCALE;
    behemoth.attackGroundRadius = 4 * POSITION_SCALE;
    behemoth.attackIntervalTicks = 30;
    const building = activeBuilding("building-1", "turret", {
      position: behemoth.target,
    });
    const session = new TestSession(frame(1, behemoth, building));
    const world = new THREE.Group();
    const slopedMap = {
      ...map,
      heights: new Float32Array([0, 0, 20, 20]),
    } as GeneratedMap;
    const system = new UnitSystem(world, slopedMap, [spawn(behemoth)], [], session);
    expect(world.children.filter((object) => object.name === "Behemoth barrage light")).toHaveLength(1);
    const root = new THREE.Group();
    const visual = new THREE.Group();
    for (const name of ["TrackBeltXNegative", "TrackBeltXPositive"]) {
      const belt = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ map: new THREE.Texture() }),
      );
      belt.name = name;
      visual.add(belt);
    }
    root.add(visual);
    root.rotation.y = -Math.PI / 2;
    world.add(root);
    system.attachBehemoth(behemoth.id, root, visual, options);
    session.frames.push(frame(2, behemoth, building, [{
      type: "weapon-fired",
      tick: 1,
      attackerId: behemoth.id,
      attack: "ground",
      target: behemoth.target,
    }]));

    system.update(0.01);
    expect(world.getObjectByName("Behemoth launch flash")).toBeUndefined();
    system.update(0.1);
    expect(world.getObjectByName("Behemoth launch flash")).toBeDefined();
    system.update(0.2);

    const rockets: THREE.Object3D[] = [];
    world.traverse((object) => {
      if (object.name === "Behemoth rocket") rockets.push(object);
    });
    expect(rockets).toHaveLength(7);
    expect(world.children.filter((object) => object.name === "Behemoth barrage light")).toHaveLength(1);

    system.update(1);
    const scorchMarks = world.getObjectByName("Behemoth scorch marks");
    expect(scorchMarks).toBeInstanceOf(THREE.Mesh);
    const scorchPositions = (scorchMarks as THREE.Mesh).geometry.getAttribute("position");
    const visibleHeights = Array.from(
      { length: scorchPositions.count },
      (_, index) => scorchPositions.getY(index),
    ).filter((height) => height !== 0);
    expect(Math.max(...visibleHeights) - Math.min(...visibleHeights)).toBeGreaterThan(0.5);
    for (let index = 0; index < scorchPositions.count; index += 1) {
      const height = scorchPositions.getY(index);
      if (height === 0) continue;
      const gridX = (scorchPositions.getX(index) / slopedMap.size + 0.5) * slopedMap.segments;
      const gridZ = (scorchPositions.getZ(index) / slopedMap.size + 0.5) * slopedMap.segments;
      expect(gridX).toBeCloseTo(Math.round(gridX));
      expect(gridZ).toBeCloseTo(Math.round(gridZ));
      const terrainIndex = Math.round(gridZ) * (slopedMap.segments + 1) + Math.round(gridX);
      expect(height).toBeCloseTo(slopedMap.heights[terrainIndex]! + 0.035);
    }
    system.update(20);
    expect(scorchMarks?.visible).toBe(true);
  });
});


test("construction placement cursor stays flat over ridges and spans the footprint of both building sizes", () => {
  const scout = unit("scout-drone");
  const session = new TestSession(frame(1, scout, []));
  const world = new THREE.Group();
  const terrain = { ...map, size: 20, segments: 20, heights: Float32Array.from({ length: 441 }, (_, i) => {
    const x = i % 21 - 10;
    const z = Math.floor(i / 21) - 10;
    return Math.max(0, 3 - Math.abs(x + z) * .8);
  }) };
  const system = new UnitSystem(world, terrain, [], [], session);
  for (const kind of ["turret", "command-center", "turret"] as const) {
    system.previewConstruction(kind, 0, 0);
    const preview = world.getObjectByName("Construction placement")!;
    preview.updateMatrixWorld(true);
    const reach = new THREE.Box3();
    preview.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const positions = object.geometry.getAttribute("position");
      expect(object.material.depthTest).toBe(false);
      for (let i = 0; i < positions.count; i++) {
        const point = object.localToWorld(new THREE.Vector3().fromBufferAttribute(positions, i));
        expect(point.y).toBeCloseTo(sampleHeight(terrain, 0, 0) + .1, 5);
        reach.expandByPoint(point);
      }
    });
    const footprint = BUILDING_DEFINITIONS[kind].radius;
    expect(reach.min.x).toBeLessThan(-footprint);
    expect(reach.max.x).toBeGreaterThan(footprint);
    expect(reach.min.z).toBeLessThan(-footprint);
    expect(reach.max.z).toBeGreaterThan(footprint);
  }
});
