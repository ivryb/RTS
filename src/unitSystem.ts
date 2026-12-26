import { AttackAreaMarker } from "./attackAreaMarker";
import { sound } from "./audio";
import { placeGroundGeometry, prepareGroundOverlay } from "./groundOverlay";
import { createSelectionMarker, PlacementCursor } from "./groundMarkers";
import * as THREE from "three";
import { distinctMarks, OrderChain, orderLegs, type OrderMark, type UnitOrders } from "./orderChain";
import { DestinationFlag, FLAG_CLEARANCE } from "./orderMarker";
import { attachLaserNozzle, miningLook, ScoutLasers } from "./scoutLaser";
import { OrePresentation, ScoutHarvestPresentation, type OreModelLoader } from "./orePresentation";
import { SCOUT_TITANIUM_CAPACITY, type TitaniumDepositState } from "./sim/harvesting";
import {
  BehemothBarrage,
  BEHEMOTH_LAUNCH_OFFSETS,
  BEHEMOTH_ROCKET_COUNT,
} from "./behemothBarrage";
import { BEHEMOTH_DAMAGE_DELAY_SECONDS, behemothVolleySeed, hashId } from "./behemothAttack";
import { BUILDING_CATALOG } from "./buildingCatalog";
import { FogOfWar, type ExploredRows } from "./sim/fogOfWar";
import { BuilderWork } from "./construction/builderWork";
import { ScoutArms } from "./construction/scoutArms";
import { ConstructionSites, type ConstructionSite, type ScaffoldKitLoader } from "./constructionSites";
import {
  createDeathEffects,
  type BuildingCasualty,
  type DeathEffects,
  type UnitCasualty,
  type WreckKitLoader,
} from "./deathEffects";
import { sampleHeight, type GeneratedMap } from "./map";
import { disposeModel } from "./modelAssets";
import type { MatchRecord } from "./sim/matchRecord";
import { createLocalMatchSession, type MatchFrame, type MatchSession } from "./matchSession";
import {
  UNIT_CATALOG,
  type UnitKind,
  type UnitPresentationDefinition,
} from "./unitCatalog";
import { UI_ATTACK_COLOR, UI_SELECTION_COLOR } from "./uiColors";
import {
  BUILDING_DEFINITIONS,
  TURRET_TURN_RESPONSIVENESS,
  constructionPlacementIsValid,
  isWorkingOn,
} from "./sim/construction";
import {
  createTrainedUnitState,
  defaultRallyPoint,
  trainingBlocker,
} from "./sim/production";
import {
  ATTACK_FACING_TOLERANCE,
  MELEE_REACH,
  POSITION_SCALE,
  SIMULATION_TICK_SECONDS,
  toSimPoint,
  type BuildingKind,
  type BuildingState,
  type MatchResult,
  type PlayerCommand,
  type QueuedOrder,
  type SimPoint,
  type SimulationEvent,
  type SimulationOptions,
  type UnitState,
} from "./sim/units";

/** The player's id in a match on this machine. In a multiplayer match the server names the players. */
export const LOCAL_PLAYER_ID = "local-player";
const BEHEMOTH_TRACK_SCROLL_SCALE = 0.75;
const MAX_TERRAIN_TILT = THREE.MathUtils.degToRad(20);
const TERRAIN_TILT_RESPONSIVENESS = 10;
/** How briskly a Scout Drone rises to its work and comes back down: a rise of a metre or two settles in about 0.8 s. */
const LIFT_RESPONSIVENESS = 6;
/** Metres lower a working drone hovers over the edge it builds than over the ground: near enough for its arms. */
export const LIFT_SHORTFALL = 0.5;
/** Metres from a site's footprint at which a drone flying in to build starts to rise: its last 0.8 s of flight. */
const LIFT_APPROACH = 8;
/** The farthest, in metres, from which the rise pulls at full strength: it caps the climb at about 4.5 m a second. */
const LIFT_PULL = 1.5;
const TURRET_IDLE_SWEEP_ANGLE = THREE.MathUtils.degToRad(32);
const TURRET_IDLE_SWEEP_SPEED = 0.55;
const TURRET_IDLE_TURN_RESPONSIVENESS = 4.5;
// The authored TurretHead mesh points its barrel down the local -X axis.
const TURRET_HEAD_FORWARD_YAW = Math.PI / 2;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const terrainNormal = new THREE.Vector3();
const localTerrainNormal = new THREE.Vector3();
const targetTilt = new THREE.Quaternion();

export interface UnitPresentationOptions {
  attackTimeScale?: number;
  moveTimeScale?: number;
  terrainAlignment: number;
  turnResponsiveness: number;
  selectionRing: {
    radius: number;
    offset: { x: number; z: number };
  };
  selectionHitbox: {
    radius: number;
    height: number;
    offset: { x: number; y: number; z: number };
  };
}

export interface WorldBuilding {
  id: string;
  kind: BuildingKind;
  ownerId: string;
  x: number;
  z: number;
  rotation: number;
  radius: number;
  attackRadius: number;
  health: number;
}

/**
 * Returns a building's model. Its geometry, materials and textures may be shared with other
 * buildings of its kind, so UnitSystem never edits or disposes them.
 */
export type BuildingPresentationFactory = (
  building: Pick<BuildingState, "kind" | "ownerId">,
) => THREE.Group | Promise<THREE.Group>;

export type MatchOutcome = "victory" | "defeat" | "draw";

export interface LoadedUnitPresentation {
  root: THREE.Group;
  visual: THREE.Object3D;
  animations: readonly THREE.AnimationClip[];
  options: UnitPresentationOptions;
}

export type UnitPresentationFactory = (
  unit: UnitState,
) => LoadedUnitPresentation | Promise<LoadedUnitPresentation>;

export interface UnitSpawn {
  id: string;
  kind: UnitKind;
  ownerId?: string;
  x: number;
  z: number;
  health: number;
  pushable?: boolean;
  radius: number;
  speed: number;
  facing?: number;
  attackMinRange?: number;
  attackRange?: number;
  attackGroundRadius?: number;
  attackDamage?: number;
  attackInterval?: number;
  guardMode?: UnitState["guardMode"];
}

interface UnitFrame {
  kind: UnitKind;
  ownerId: string;
  order: UnitState["order"];
  x: number;
  z: number;
  targetX: number;
  targetZ: number;
  health: number;
  maxHealth: number;
  radius: number;
  speed: number;
  facing?: number;
  attackDamage?: number;
  attackMinRange?: number;
  attackRange?: number;
  moving: boolean;
  attacking: boolean;
  attackTargetId?: string;
  attackGroundTarget?: UnitState["attackGroundTarget"];
  attackMoveTarget?: UnitState["attackMoveTarget"];
  destination?: UnitState["destination"];
  queuedOrders?: UnitState["queuedOrders"];
  constructionTargetId?: string;
  cargoTitanium: number;
  harvest?: UnitState["harvest"];
}

type SelectedUnitGroup = UnitPresentationDefinition & {
  kind: UnitKind;
  count: number;
  health: number;
  attackMinRange?: number;
  attackRange?: number;
  cargoTitanium: number;
  cargoCapacity: number;
};

export type SelectedBuilding = BuildingState & {
  name: string;
  friendly: boolean;
  /** At least one Scout Drone is building this site right now. */
  working: boolean;
};

interface HealthBarPresentation {
  root: THREE.Group;
  fill: THREE.Sprite;
}

interface UnitPresentation {
  root: THREE.Group;
  visualRoot: THREE.Group;
  /** The loaded model inside `visualRoot`. */
  model: THREE.Object3D;
  /** Metres from the ground to the middle and to the top of the hull. */
  body: { centre: number; top: number };
  mixer?: THREE.AnimationMixer;
  actions?: Record<"idle" | "move" | "attack", THREE.AnimationAction> & {
    death?: THREE.AnimationAction;
  };
  hover?: {
    visual: THREE.Object3D;
    baseX: number;
    baseY: number;
    baseZ: number;
    baseRotationX: number;
    baseRotationZ: number;
    time: number;
    moveWobble?: { offset: number; tilt: number };
    /** For a Scout Drone: metres it has risen above its hover height to work on a rising building, its climb rate, and the lean its health bar and click target have followed. */
    lift?: { height: number; speed: number; lean: number };
  };
  tracks?: {
    maps: THREE.Texture[];
    offset: number;
    distancePerRepeat: number;
    lastX?: number;
    lastZ?: number;
  };
  laser?: { muzzle: THREE.Object3D };
  barrage?: { launchers: THREE.Object3D[] };
  attack: "none" | "direct" | "ground";
  rangeIndicator?: THREE.Group;
  selectionRing: THREE.Mesh;
  selectionHitbox: THREE.Mesh;
  healthBar: HealthBarPresentation;
  harvesting?: ScoutHarvestPresentation;
  builderWork?: BuilderWork;
  /** From `death` on, the death effects pose the root, and hide it once its wreck is laid. */
  state: "idle" | "move" | "attack" | "death";
  turnResponsiveness: number;
  terrainAlignment: number;
  terrainRadius: number;
  ground?: {
    x: number;
    z: number;
    y: number;
    normal: THREE.Vector3;
  };
  rangeGround?: { x: number; z: number };
}

interface BuildingPresentation {
  root: THREE.Group;
  visualRoot: THREE.Group;
  /** Metres from the ground to the top of the finished model. */
  height: number;
  selectionRing: THREE.Mesh;
  healthBar: HealthBarPresentation;
  rangeIndicator?: THREE.Group;
  muzzle?: THREE.Object3D;
  turretHead?: {
    object: THREE.Object3D;
    idleRotation: number;
    elapsed: number;
  };
  /** Set on a placeholder that UnitSystem made itself; loaded models belong to their factory. */
  ownsModel?: true;
  /** Present from placement until the scaffold has gone, a second after completion. */
  construction?: {
    site: ConstructionSite;
    /** Progress at the previous and the latest simulation tick, blended on every rendered frame. */
    previousProgress: number;
    progress: number;
    /** Seconds since the site completed or was destroyed. */
    ended: number;
  };
  /**
   * Set once the building is destroyed: the death effects pose the root until the ruin has taken
   * its place, then release it. `groundY` is where the root stood.
   */
  destroyed?: { groundY: number };
}

interface PendingDirectShot {
  targetId: string;
  targetX: number;
  targetZ: number;
  launchTick: number;
  impactTick: number;
}

interface PendingGroundShot {
  targetX: number;
  targetZ: number;
  seed: number;
}

/** A Scout Drone sent this close to an enemy says it has seen one. */
const ENEMY_NEAR_METRES = 10;
/** Seconds an order's marks stand before the units have to show that they follow it: a match in a worker or on a server answers late. */
const ORDER_GRACE = 0.7;
const RECENT_COMBAT_TICKS = Math.round(3 / SIMULATION_TICK_SECONDS);
const UNSEEN_MODEL_TICKS = Math.round(10 / SIMULATION_TICK_SECONDS);

const toFrame = (unit: UnitState): UnitFrame => ({
  kind: unit.kind,
  ownerId: unit.ownerId,
  order: unit.order,
  x: unit.position.x / POSITION_SCALE,
  z: unit.position.z / POSITION_SCALE,
  targetX: unit.target.x / POSITION_SCALE,
  targetZ: unit.target.z / POSITION_SCALE,
  health: unit.health,
  maxHealth: unit.maxHealth,
  radius: unit.radius / POSITION_SCALE,
  speed: unit.speed / POSITION_SCALE,
  facing: unit.facing,
  attackDamage: unit.attackDamage,
  attackMinRange: unit.attackMinRange && unit.attackMinRange / POSITION_SCALE,
  attackRange: unit.attackRange && unit.attackRange / POSITION_SCALE,
  moving: unit.moving,
  attacking: unit.attacking,
  attackTargetId: unit.attackTargetId,
  attackGroundTarget: unit.attackGroundTarget && { ...unit.attackGroundTarget },
  attackMoveTarget: unit.attackMoveTarget,
  destination: unit.destination,
  queuedOrders: unit.queuedOrders && [...unit.queuedOrders],
  constructionTargetId: unit.constructionTargetId,
  cargoTitanium: unit.cargoTitanium ?? 0,
  harvest: unit.harvest,
});

interface LaserProjectile {
  mesh: THREE.Mesh;
  start: THREE.Vector3;
  end: THREE.Vector3;
  launchTick: number;
  impactTick: number;
  targetId?: string;
}

interface MuzzleFlash {
  sprite: THREE.Sprite;
  light?: THREE.PointLight;
  remaining: number;
  scale: number;
}

const createGlowTexture = () => {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - (size - 1) / 2, y - (size - 1) / 2) / (size / 2);
      const alpha = Math.max(0, 1 - distance) ** 2;
      const index = (y * size + x) * 4;
      data.set([255, 92, 112, Math.round(alpha * 255)], index);
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.needsUpdate = true;
  return texture;
};

const healthBarMaterial = (color: number) => new THREE.SpriteMaterial({
  color,
  depthTest: false,
  depthWrite: false,
  fog: false,
  toneMapped: false,
});

export const createHealthBar = (height: number, width = 1) => {
  const root = new THREE.Group();
  root.name = "Health bar";
  root.userData.selectionOverlay = true;
  root.position.y = height;
  root.scale.x = width;
  root.renderOrder = 10;

  const background = new THREE.Sprite(healthBarMaterial(0x101010));
  background.name = "Health bar background";
  background.renderOrder = 10;
  // Keep all four borders equally thin; horizontal padding must not grow with bar width.
  background.scale.set(1 + 0.06 / width, 0.16, 1);
  const fill = new THREE.Sprite(healthBarMaterial(0xf1f1ef));
  fill.name = "Health bar fill";
  fill.renderOrder = 11;
  fill.scale.set(1, 0.1, 1);
  root.add(background, fill);
  root.visible = false;
  return { root, fill };
};

export const updateHealthBar = (
  presentation: HealthBarPresentation,
  health: number,
  maxHealth: number,
  visible: boolean,
  friendly = true,
) => {
  const fraction = THREE.MathUtils.clamp(health / maxHealth, 0, 1);
  presentation.root.visible = visible && health > 0;
  presentation.fill.scale.x = fraction;
  // Sprite anchors are camera-aligned; a local X offset rotates with the unit
  // and pulls a damaged bar's fill away from its backing.
  presentation.fill.center.x = fraction > 0 ? .5 / fraction : .5;
  presentation.fill.material.color.setHex(
    friendly ? (fraction > 0.3 ? 0xf1f1ef : 0x909090) : UI_ATTACK_COLOR,
  );
};

const disposeEntityOverlays = ({
  selectionRing,
  healthBar,
  rangeIndicator,
}: Pick<BuildingPresentation, "selectionRing" | "healthBar" | "rangeIndicator">) => {
  selectionRing.geometry.dispose();
  (selectionRing.material as THREE.Material).dispose();
  for (const child of healthBar.root.children) {
    if (child instanceof THREE.Sprite) child.material.dispose();
  }
  for (const child of rangeIndicator?.children ?? []) {
    if (!(child instanceof THREE.Mesh)) continue;
    child.geometry.dispose();
    (child.material as THREE.Material).dispose();
  }
};

const sampleTerrainNormal = (
  map: GeneratedMap,
  x: number,
  z: number,
  radius: number,
  alignment: number,
) => {
  if (alignment <= 0) return terrainNormal.copy(WORLD_UP);
  const distance = Math.max(map.size / map.segments / 2, radius);
  terrainNormal.set(
    sampleHeight(map, x - distance, z) - sampleHeight(map, x + distance, z),
    distance * 2,
    sampleHeight(map, x, z - distance) - sampleHeight(map, x, z + distance),
  ).normalize();
  const angle = Math.acos(THREE.MathUtils.clamp(terrainNormal.y, -1, 1));
  if (angle > MAX_TERRAIN_TILT) {
    const horizontalScale = Math.sin(MAX_TERRAIN_TILT)
      / Math.hypot(terrainNormal.x, terrainNormal.z);
    terrainNormal.set(
      terrainNormal.x * horizontalScale,
      Math.cos(MAX_TERRAIN_TILT),
      terrainNormal.z * horizontalScale,
    );
  }
  return terrainNormal.lerp(WORLD_UP, 1 - alignment).normalize();
};

const createSelectionHitbox = ({
  radius,
  height,
  offset,
}: UnitPresentationOptions["selectionHitbox"]) => {
  const hitbox = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, height, 8),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitbox.userData.selectionProxy = true;
  hitbox.position.set(offset.x, offset.y, offset.z);
  return hitbox;
};

const dashedRingAngles = (radius: number, dashLength: number, gapLength: number) => {
  const count = Math.max(8, Math.floor(Math.PI * 2 * radius / (dashLength + gapLength)));
  const step = Math.PI * 2 / count;
  const length = Math.min(dashLength / radius, step * 0.6);
  return Array.from({ length: count }, (_, index) => ({
    start: index * step,
    end: index * step + length,
  }));
};

const ringQuad = (
  center: { x: number; z: number },
  radius: number,
  halfWidth: number,
  start: number,
  end: number,
) => {
  const inner = radius - halfWidth;
  const outer = radius + halfWidth;
  return [
    [center.x + Math.cos(start) * inner, center.z + Math.sin(start) * inner],
    [center.x + Math.cos(start) * outer, center.z + Math.sin(start) * outer],
    [center.x + Math.cos(end) * outer, center.z + Math.sin(end) * outer],
    [center.x + Math.cos(end) * inner, center.z + Math.sin(end) * inner],
  ];
};

const createDashedRingGeometry = (
  radius: number,
  halfWidth: number,
  dashLength: number,
  gapLength: number,
) => {
  const dashes = dashedRingAngles(radius, dashLength, gapLength);
  const values = new Float32Array(dashes.length * 18);
  let offset = 0;
  for (const { start, end } of dashes) {
    const points = ringQuad({ x: 0, z: 0 }, radius, halfWidth, start, end);
    for (const index of [0, 1, 2, 0, 2, 3]) {
      values[offset++] = points[index]![0]!;
      values[offset++] = 0;
      values[offset++] = points[index]![1]!;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(values, 3));
  return geometry;
};

const createGroundDisc = (
  radius: number,
  fillOpacity: number,
  outlineOpacity: number,
  color = UI_ATTACK_COLOR,
) => {
  const marker = new THREE.Group();
  const material = (opacity: number) => new THREE.MeshBasicMaterial({
      color,
      depthWrite: false,
      fog: false,
      opacity,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
      toneMapped: false,
      transparent: true,
    });
  const fillGeometry = new THREE.CircleGeometry(radius, 64);
  fillGeometry.rotateX(-Math.PI / 2);
  const fill = new THREE.Mesh(fillGeometry, material(fillOpacity));
  const outlineGeometry = new THREE.RingGeometry(radius - 0.08, radius + 0.08, 64);
  outlineGeometry.rotateX(-Math.PI / 2);
  const outline = new THREE.Mesh(
    outlineGeometry,
    material(outlineOpacity),
  );
  prepareGroundOverlay(fill);
  prepareGroundOverlay(outline);
  marker.add(fill, outline);
  marker.visible = false;
  marker.renderOrder = 0;
  return marker;
};

export const createAttackGroundIndicator = () => {
  const marker = createGroundDisc(4, .045, .65);
  marker.name = "Ground attack target";
  for (const rotation of [0, Math.PI / 2]) {
    const geometry = new THREE.PlaneGeometry(.085, .85);
    geometry.rotateX(-Math.PI / 2);
    geometry.rotateY(rotation);
    marker.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      color: UI_ATTACK_COLOR, depthWrite: false, fog: false, side: THREE.DoubleSide, toneMapped: false,
    })));
  }
  return marker;
};

const RANGE_HALF_WIDTH = 0.075;
const RANGE_DASH_LENGTH = 0.15;
const RANGE_GAP_LENGTH = 1.05;
const createRangeMaterial = (color = UI_SELECTION_COLOR) => new THREE.MeshBasicMaterial({
  color,
  depthWrite: false,
  fog: false,
  opacity: 0.4,
  toneMapped: false,
  side: THREE.DoubleSide,
  transparent: true,
});

const rangeDashes = (radius: number) => dashedRingAngles(
  radius,
  RANGE_DASH_LENGTH,
  RANGE_GAP_LENGTH,
);

const rangeQuad = (
  center: { x: number; z: number },
  radius: number,
  start: number,
  end: number,
) => ringQuad(center, radius, RANGE_HALF_WIDTH, start, end);

const createDashedRangeGeometry = (radius: number) => {
  return createDashedRingGeometry(
    radius,
    RANGE_HALF_WIDTH,
    RANGE_DASH_LENGTH,
    RANGE_GAP_LENGTH,
  );
};

export const createRangeIndicator = (minRange: number, maxRange: number, color = UI_SELECTION_COLOR) => {
  const group = new THREE.Group();
  group.name = "Attack range";
  group.userData.rangeIndicator = true;
  group.userData.selectionOverlay = true;
  const circle = (radius: number) => {
    const result = new THREE.Mesh(createDashedRangeGeometry(radius), createRangeMaterial(color));
    prepareGroundOverlay(result);
    return result;
  };
  if (minRange > 0) group.add(circle(minRange));
  group.add(circle(maxRange));
  group.visible = false;
  return group;
};

const updateUnionRange = (
  mesh: THREE.Mesh,
  centers: readonly THREE.Vector3[],
  radius: number,
  map: GeneratedMap,
) => {
  const dashes = rangeDashes(radius);
  const capacity = centers.length * dashes.length * 18;
  let position = mesh.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!position || position.array.length !== capacity) {
    mesh.geometry.dispose();
    mesh.geometry = new THREE.BufferGeometry();
    position = new THREE.BufferAttribute(new Float32Array(capacity), 3)
      .setUsage(THREE.DynamicDrawUsage);
    mesh.geometry.setAttribute("position", position);
  }

  const values = position.array as Float32Array;
  let offset = 0;
  const write = (point: readonly [number, number, number]) => {
    for (const value of point) values[offset++] = value;
  };
  for (let centerIndex = 0; centerIndex < centers.length; centerIndex += 1) {
    const center = centers[centerIndex]!;
    for (const { start, end } of dashes) {
      const middle = (start + end) / 2;
      const boundaryX = center.x + Math.cos(middle) * radius;
      const boundaryZ = center.z + Math.sin(middle) * radius;
      const covered = centers.some((other, otherIndex) => otherIndex !== centerIndex
        && Math.hypot(boundaryX - other.x, boundaryZ - other.z) < radius - 0.001);
      if (covered) continue;

      const height = sampleHeight(map, center.x, center.z) + .1;
      const points = rangeQuad(center, radius, start, end).map(([x, z]) => [x, height, z] as const);
      for (const index of [0, 1, 2, 0, 2, 3]) write(points[index]!);
    }
  }
  position.needsUpdate = true;
  mesh.geometry.setDrawRange(0, offset / 3);
  mesh.geometry.computeBoundingSphere();
};

const placeGroundOverlay = (
  overlay: THREE.Group,
  map: GeneratedMap,
  origin: { x: number; y: number; z: number },
) => {
  for (const child of overlay.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    prepareGroundOverlay(child);
    placeGroundGeometry(child.geometry, sampleHeight(map, origin.x, origin.z) - origin.y);
  }
};

/** The simulation's opening state of a building that stands when the match starts. */
export const toBuildingState = (building: WorldBuilding, mapSize: number): BuildingState => {
  const position = toSimPoint(building.x, building.z);
  const radius = Math.round(building.radius * POSITION_SCALE);
  return {
    id: building.id,
    kind: building.kind,
    lifecycle: "active",
    constructionProgress: 1,
    ownerId: building.ownerId,
    position,
    rotation: building.rotation,
    radius,
    attackRadius: Math.round(building.attackRadius * POSITION_SCALE),
    health: building.health,
    maxHealth: building.health,
    ...(building.kind === "command-center" ? {
      productionQueue: [],
      rallyPoint: defaultRallyPoint(position, radius, building.rotation, mapSize),
    } : {}),
  };
};

/** The simulation's opening state of a unit that stands on the map when the match starts. */
export const toUnitState = (spawn: UnitSpawn): UnitState => {
  const position = toSimPoint(spawn.x, spawn.z);
  return {
    id: spawn.id,
    kind: spawn.kind,
    ownerId: spawn.ownerId ?? LOCAL_PLAYER_ID,
    health: spawn.health,
    maxHealth: spawn.health,
    pushable: spawn.pushable ?? true,
    radius: spawn.radius * POSITION_SCALE,
    speed: spawn.speed * POSITION_SCALE,
    facing: spawn.facing,
    attackMinRange: spawn.attackMinRange && spawn.attackMinRange * POSITION_SCALE,
    attackRange: spawn.attackRange && spawn.attackRange * POSITION_SCALE,
    attackGroundRadius: spawn.attackGroundRadius && spawn.attackGroundRadius * POSITION_SCALE,
    attackDamage: spawn.attackDamage,
    attackIntervalTicks: spawn.attackInterval
      ? Math.round(spawn.attackInterval / SIMULATION_TICK_SECONDS)
      : undefined,
    attackCooldownTicks: 0,
    position,
    target: { ...position },
    path: [],
    order: "idle",
    moving: false,
    attacking: false,
    guardMode: spawn.guardMode,
  };
};

export class UnitSystem {
  readonly selectables: THREE.Object3D[] = [];
  readonly attackables: THREE.Object3D[] = [];

  /** What the player sees and has seen; undefined in a match without fog of war. */
  readonly fog?: FogOfWar;
  private explored?: ExploredRows;
  /** Deposits the player has not found. */
  private readonly hiddenDeposits = new Set<string>();
  /** The tick each enemy unit went out of sight; its model waits a while in case it is back soon. */
  private readonly outOfSight = new Map<string, number>();
  private readonly session: MatchSession;
  private readonly ore: OrePresentation;
  private readonly oreReady: Promise<void>;
  private readonly miningLasers: ScoutLasers;
  private readonly scoutArms: ScoutArms;
  private readonly currentDeposits = new Map<string, TitaniumDepositState>();
  private playerTitanium: Readonly<Record<string, number>> = {};
  private readonly buildingById = new Map<string, BuildingPresentation>();
  private readonly currentBuildings = new Map<string, BuildingState>();
  private readonly pendingBuildings = new Map<string, Promise<THREE.Group>>();
  private readonly pendingUnits = new Map<string, Promise<LoadedUnitPresentation>>();
  /** Models of the kinds that appear only once someone trains or builds them. */
  private readonly unitsToCome = new Map<UnitKind, THREE.Object3D>();
  private readonly buildingsToCome = new Map<BuildingKind, THREE.Object3D>();
  private readonly pendingCommandResults = new Map<string, (accepted: boolean) => void>();
  private readonly presentations = new Map<string, UnitPresentation>();
  private readonly previous = new Map<string, UnitFrame>();
  private readonly current = new Map<string, UnitFrame>();
  private readonly destinationFlag = new DestinationFlag();
  /** The deposit units were sent to. Its own brackets mark it, with no flag in the rock. */
  private orderedDepositId?: string;
  private destinationUnitIds: readonly string[] = [];
  private destinationAge = 0;
  /** The enemy, or the construction site, that the last order was about. */
  private feedbackTargetId?: string;
  private feedbackAge = 0;
  private readonly orderChain: OrderChain;
  /** Seconds until the chain may show, while the units may still hold the queue that a new order replaced. */
  private chainDelay = 0;
  /** What the chain leads to besides open ground. Each shows its own brackets. */
  private chainTargetIds: ReadonlySet<string> = new Set();
  private readonly rallyFlag = new DestinationFlag();
  private readonly attackGroundPreview = createAttackGroundIndicator();
  private readonly attackGroundMarker = new AttackAreaMarker();
  private groundFeedbackGrace = 0;
  private readonly placementCursor: PlacementCursor;
  private readonly constructionSites: ConstructionSites;
  private readonly deathEffects: DeathEffects;
  private readonly unitCasualty: UnitCasualty;
  private readonly buildingCasualty: BuildingCasualty;
  private readonly combinedRangeIndicator = new THREE.Group();
  private readonly selectedIds = new Set<string>();
  private selectedUnitFrames: readonly UnitFrame[] = [];
  private selectedUnitGroups: readonly SelectedUnitGroup[] = [];
  private selectedBuildingFrames: readonly SelectedBuilding[] = [];
  private selectionRevision = 0;
  private readonly recentCombatUntil = new Map<string, number>();
  private selectedRangeIds: readonly string[] = [];
  private combinedRangePositions: readonly { x: number; z: number }[] = [];
  private combinedRangeKey = "";
  private readonly laserGeometry = new THREE.CylinderGeometry(0.0585, 0.0585, 1.105, 8);
  private readonly laserMaterial = new THREE.MeshBasicMaterial({
    blending: THREE.AdditiveBlending,
    color: 0xff304c,
    depthWrite: false,
    toneMapped: false,
    transparent: true,
  });
  private readonly glowTexture = createGlowTexture();
  private readonly laserProjectiles: LaserProjectile[] = [];
  private readonly laserPool: LaserProjectile[] = [];
  // three.js compiles every lit material again for each number of visible lights, so these stay
  // visible at intensity 0 between shots. Every pixel then pays for each, so there are only two:
  // in a larger volley the other flashes are drawn without lighting the ground.
  private readonly muzzleLights = Array.from({ length: 2 }, () => {
    const light = new THREE.PointLight(0xff4058, 0, 3.5, 2);
    light.name = "Muzzle flash light";
    return light;
  });
  private readonly availableMuzzleLights = [...this.muzzleLights];
  private readonly muzzleFlashes: MuzzleFlash[] = [];
  private readonly muzzleFlashPool: MuzzleFlash[] = [];
  private readonly pendingDirectShots = new Map<string, PendingDirectShot>();
  private readonly pendingGroundShots = new Map<string, PendingGroundShot>();
  private readonly groundShotsInFlight = new Set<string>();
  private readonly deferredGroundDeaths = new Map<string, {
    attackerId: string;
    unit: UnitFrame;
    delay?: number;
  }>();
  private readonly behemothBarrage: BehemothBarrage;
  private readonly behemothLaunchPoints = Array.from(
    { length: BEHEMOTH_ROCKET_COUNT },
    () => new THREE.Vector3(),
  );
  private readonly laserStart = new THREE.Vector3();
  private readonly workStand = new THREE.Vector3();
  private readonly laserEnd = new THREE.Vector3();
  private readonly laserDirection = new THREE.Vector3();
  private readonly turretOrigin = new THREE.Vector3();
  private readonly turretTarget = new THREE.Vector3();
  private readonly targetBounds = new THREE.Box3();
  private frameVersion = 0;
  private frameTick = 0;
  private interpolationAge = SIMULATION_TICK_SECONDS;
  /** Seconds of presentation so far; drives effects that loop on their own. */
  private presentationTime = 0;
  private result?: MatchResult;
  private disposed = false;

  constructor(
    private readonly world: THREE.Group,
    private readonly map: GeneratedMap,
    spawns: readonly UnitSpawn[],
    buildings: readonly WorldBuilding[] = [],
    session?: MatchSession,
    private readonly createBuildingPresentation?: BuildingPresentationFactory,
    private readonly createUnitPresentation?: UnitPresentationFactory,
    loadOreModels?: OreModelLoader,
    loadScaffoldKit?: ScaffoldKitLoader,
    loadWreckKit?: WreckKitLoader,
    rules: Pick<SimulationOptions, "startingTitanium" | "aiPlayerIds" | "fogOfWar"> = {},
    /** Whose side the player is on. */
    private readonly localPlayerId = LOCAL_PLAYER_ID,
    /** Restores a local match, which then shows nothing before `matchReady`. */
    record?: MatchRecord,
  ) {
    this.fog = rules.fogOfWar ? new FogOfWar(localPlayerId) : undefined;
    this.behemothBarrage = new BehemothBarrage(world, map);
    this.constructionSites = new ConstructionSites(world, loadScaffoldKit);
    this.deathEffects = createDeathEffects(world, map, (root) => this.releaseCasualty(root), loadWreckKit);
    // Reused for every death, so reporting one allocates nothing.
    this.unitCasualty = {
      kind: "scout-drone", root: world, visual: world, model: world,
      velocityX: 0, velocityZ: 0, centreY: 0, topY: 0, seed: 0,
    };
    this.buildingCasualty = { kind: "turret", root: world, visual: world, height: 0, built: 1, seed: 0 };
    for (const deposit of map.titaniumDeposits ?? []) {
      this.currentDeposits.set(deposit.id, deposit);
      if (this.fog) this.hiddenDeposits.add(deposit.id);
    }
    this.ore = new OrePresentation(world, map, [...this.currentDeposits.values()], loadOreModels);
    this.miningLasers = new ScoutLasers(world, miningLook);
    this.scoutArms = new ScoutArms(world);
    this.oreReady = this.ore.ready.then(() => {
      if (this.disposed) return;
      this.selectables.push(...this.ore.selectables);
      this.updateOre();
    });
    this.world.add(...this.muzzleLights);
    const buildingStates = buildings.map((building) => toBuildingState(building, map.size));
    const unitStates = spawns.map(toUnitState);
    const commandCenterPlayers = [...new Set(buildingStates.flatMap((building) =>
      building.kind === "command-center" ? [building.ownerId] : []))];
    this.session = session ?? createLocalMatchSession(
      this.localPlayerId,
      unitStates,
      buildingStates,
      {
        size: map.size,
        segments: map.segments,
        heights: map.heights,
        mountainMask: map.mountainMask,
        trianglePattern: map.trianglePattern,
        placement: map.placement,
      },
      {
        ...rules,
        titaniumDeposits: [...this.currentDeposits.values()],
        ...(commandCenterPlayers.length > 1 ? { commandCenterElimination: commandCenterPlayers } : {}),
      },
      record,
    );
    this.placementCursor = new PlacementCursor((kind) => createBuildingPresentation?.({ kind, ownerId: this.localPlayerId }));
    this.combinedRangeIndicator.name = "Combined attack range";
    this.combinedRangeIndicator.visible = false;
    this.attackGroundPreview.name = "Ground attack preview";
    this.rallyFlag.name = "Rally point";
    this.orderChain = new OrderChain((x, z) => sampleHeight(map, x, z));
    this.world.add(
      this.destinationFlag,
      this.rallyFlag,
      this.orderChain,
      this.attackGroundPreview,
      this.attackGroundMarker,
      this.placementCursor,
      this.combinedRangeIndicator,
    );
    this.syncSessionFrame();
  }

  /** Settles once the simulation can start and what it starts with is known. */
  async matchReady(onReplay?: (share: number) => void) {
    this.session.onReplay = onReplay;
    await this.session.ready;
    this.syncSessionFrame();
  }

  /** All it takes to restore this match as it stands, if it can be and is not decided. */
  get record() {
    return this.session.record;
  }

  /** Starts the match clock, or lets it run on after `pauseMatch`. */
  startMatch() {
    this.session.start?.();
  }

  pauseMatch() {
    this.session.pause?.();
  }

  /** Loads every model the match can draw. */
  async loadModels() {
    await Promise.all([
      this.oreReady,
      Promise.allSettled([...this.pendingUnits.values(), ...this.pendingBuildings.values()]),
      this.constructionSites.load(),
      this.deathEffects.load(),
      this.loadModelsToCome(),
    ]);
  }

  /** A match opens with few kinds; the rest load now too, or the first of each would pop in late. */
  private async loadModelsToCome() {
    const kinds = new Set([...this.current.values(), ...this.currentBuildings.values()].map(({ kind }) => kind));
    // Nothing is known yet of a match that is still being restored.
    if (this.frameVersion > 0 && !kinds.has("command-center")) return;
    const load = async <Kind extends UnitKind | BuildingKind>(
      models: Map<Kind, THREE.Object3D>, kind: Kind, create: () => Promise<THREE.Object3D | undefined>,
    ) => {
      if (kinds.has(kind) || models.has(kind)) return;
      const model = await create();
      if (model) models.set(kind, model);
    };
    await Promise.all([
      ...(Object.keys(UNIT_CATALOG) as UnitKind[]).map((kind) => load(this.unitsToCome, kind, async () =>
        (await this.createUnitPresentation?.(createTrainedUnitState({
          id: kind, kind, ownerId: this.localPlayerId, position: { x: 0, z: 0 }, facing: 0,
        })))?.root)),
      ...(Object.keys(BUILDING_CATALOG) as BuildingKind[]).map((kind) => load(this.buildingsToCome, kind, async () =>
        this.createBuildingPresentation?.({ kind, ownerId: this.localPlayerId }))),
    ]);
  }

  /**
   * Compiles and draws everything the match can show, hidden effects included, so nothing stops
   * to compile during play. It works through the world in steps, each one short enough not to
   * freeze the page if `onStep` waits for a paint. Nothing else may draw the scene until it is done.
   */
  async prepareRendering(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    onStep?: (done: number, total: number) => void | Promise<void>,
  ) {
    await this.loadModels();
    if (this.disposed) return;
    const warmup = new THREE.Group();
    warmup.name = "Prepared combat materials";
    warmup.visible = false;
    const flash = this.createMuzzleFlash();
    this.muzzleFlashPool.push(flash);
    warmup.add(new THREE.Mesh(this.laserGeometry, this.laserMaterial), flash.sprite);
    warmup.add(this.behemothBarrage.prepareRendering());
    this.miningLasers.prepareRendering();
    this.scoutArms.prepareRendering();
    const presentation = this.presentations.values().next().value;
    if (presentation) {
      const healthBar = presentation.healthBar.root.clone(true);
      healthBar.visible = true;
      warmup.add(healthBar);
    }
    for (const presentation of [...this.presentations.values(), ...this.buildingById.values()]) {
      warmup.add(presentation.visualRoot.clone(true));
    }
    for (const model of [...this.unitsToCome.values(), ...this.buildingsToCome.values()]) warmup.add(model);
    this.world.add(warmup);
    // The first site a player places must not stop to compile its scaffold, cut and effects.
    const siteModels = new Map(this.buildingsToCome);
    for (const [id, building] of this.currentBuildings) {
      const model = this.buildingById.get(id)?.visualRoot;
      if (model && building.lifecycle === "active") siteModels.set(building.kind, model);
    }
    const releaseSites = [...siteModels].map(([kind, model]) =>
      this.constructionSites.prepareRendering(kind, model));
    this.constructionSites.flush(this.presentationTime);
    // Nor may the first death stop to compile its wrecks, fire and smoke.
    const releaseDeaths = this.deathEffects.prepareRendering();
    // Effect and model variants are drawn below the terrain, out of sight.
    warmup.position.y = -10_000;
    warmup.visible = true;
    const culling = new Map<THREE.Object3D, boolean>();
    warmup.traverse((object) => {
      culling.set(object, object.frustumCulled);
      object.frustumCulled = false;
    });
    // Lights stay on throughout: their number is part of every lit material's program.
    const parts = [...this.world.children, ...warmup.children]
      .filter((part) => part !== warmup && !(part instanceof THREE.Light));
    const drawn = parts.filter((part) => part.visible);
    const steps = parts.length + drawn.length;
    let done = 0;
    try {
      // Submitting every program before waiting lets the driver compile them side by side.
      for (const part of parts) {
        renderer.compile(part, camera, scene);
        await onStep?.(++done, steps);
      }
      await renderer.compileAsync(scene, camera);
      // Drivers put off the rest of a pipeline's setup until something is drawn with it.
      for (const part of drawn) part.visible = false;
      for (const part of drawn) {
        part.visible = true;
        renderer.render(scene, camera);
        part.visible = false;
        await onStep?.(++done, steps);
      }
    } finally {
      for (const part of drawn) part.visible = true;
      for (const [object, frustumCulled] of culling) object.frustumCulled = frustumCulled;
      warmup.removeFromParent();
      for (const release of releaseSites) release();
      releaseDeaths();
    }
  }

  attachGhostrunner(
    id: string,
    root: THREE.Group,
    clips: THREE.AnimationClip[],
    options: UnitPresentationOptions = {
      attackTimeScale: 2.04,
      moveTimeScale: 1,
      terrainAlignment: 0.45,
      turnResponsiveness: 14,
      selectionRing: { radius: 0.56, offset: { x: 0, z: 0 } },
      selectionHitbox: {
        radius: 0.55,
        height: 2.5,
        offset: { x: 0, y: 1.25, z: 0 },
      },
    },
  ) {
    const idleClip = clips.find((clip) => /idle/i.test(clip.name)) ?? clips[0];
    const moveClip = clips.find((clip) => clip.name === "Female_Throwing_Stance_Charge_inplace")
      ?? clips[0];
    const attackClip = clips.find((clip) => clip.name === "Attack") ?? clips[0];
    const deathClip = clips.find((clip) => /^dead$/i.test(clip.name));
    if (!idleClip || !moveClip || !attackClip) return;

    const mixer = new THREE.AnimationMixer(root);
    const idle = mixer.clipAction(idleClip);
    const move = mixer.clipAction(moveClip);
    const attack = mixer.clipAction(attackClip);
    const death = deathClip ? mixer.clipAction(deathClip) : undefined;
    move.setEffectiveTimeScale(options.moveTimeScale ?? 1);
    attack.setEffectiveTimeScale(options.attackTimeScale ?? 2.04);
    if (death) {
      death.setLoop(THREE.LoopOnce, 1);
      death.clampWhenFinished = true;
    }
    idle.play();
    this.attachUnit(id, root, options, {
      mixer,
      actions: { idle, move, attack, ...(death ? { death } : {}) },
      attack: "direct",
    });
  }

  attachScoutDrone(
    id: string,
    root: THREE.Group,
    visual: THREE.Object3D,
    options: UnitPresentationOptions,
  ) {
    const nozzle = attachLaserNozzle(visual);
    this.attachUnit(id, root, options, {
      hover: {
        visual,
        baseX: visual.position.x,
        baseY: visual.position.y,
        baseZ: visual.position.z,
        baseRotationX: visual.rotation.x,
        baseRotationZ: visual.rotation.z,
        time: 0,
        lift: { height: 0, speed: 0, lean: 0 },
      },
      attack: "none",
      harvesting: new ScoutHarvestPresentation(nozzle, this.ore, this.miningLasers, id),
      builderWork: new BuilderWork(nozzle, this.constructionSites.effects.createList(16), this.scoutArms, id),
    });
  }

  attachHornet(
    id: string,
    root: THREE.Group,
    visual: THREE.Object3D,
    options: UnitPresentationOptions,
  ) {
    const muzzle = new THREE.Object3D();
    muzzle.name = "HornetMuzzle";
    muzzle.position.set(-0.5, -0.0625, 0);
    visual.add(muzzle);
    this.attachUnit(id, root, options, {
      hover: {
        visual,
        baseX: visual.position.x,
        baseY: visual.position.y,
        baseZ: visual.position.z,
        baseRotationX: visual.rotation.x,
        baseRotationZ: visual.rotation.z,
        time: 0,
        moveWobble: { offset: 0.045, tilt: THREE.MathUtils.degToRad(1.4) },
      },
      laser: { muzzle },
      attack: "direct",
    });
  }

  attachBehemoth(
    id: string,
    root: THREE.Group,
    visual: THREE.Object3D,
    options: UnitPresentationOptions,
  ) {
    const launchers = BEHEMOTH_LAUNCH_OFFSETS.map(([x, y, z], index) => {
      const launcher = new THREE.Object3D();
      launcher.name = `Behemoth launcher ${index + 1}`;
      launcher.position.set(x, y, z);
      root.add(launcher);
      return launcher;
    });
    const maps = ["TrackBeltXNegative", "TrackBeltXPositive"].map((name) => {
      const belt = visual.getObjectByName(name);
      if (!(belt instanceof THREE.Mesh) || !(belt.material instanceof THREE.MeshStandardMaterial) || !belt.material.map) {
        throw new Error(`Missing scrollable track material on ${name}`);
      }
      belt.material = belt.material.clone();
      belt.material.map = belt.material.map.clone();
      belt.material.map.wrapS = THREE.RepeatWrapping;
      belt.material.map.needsUpdate = true;
      return belt.material.map;
    });
    this.attachUnit(id, root, options, {
      tracks: {
        maps,
        offset: 0,
        distancePerRepeat: 0.105 * visual.scale.x,
      },
      barrage: { launchers },
      attack: "ground",
    });
  }

  private attachUnit(
    id: string,
    root: THREE.Group,
    options: UnitPresentationOptions,
    behavior: Pick<
      UnitPresentation,
      "mixer" | "actions" | "hover" | "tracks" | "laser" | "barrage" | "attack"
        | "harvesting" | "builderWork"
    >,
  ) {
    const visualRoot = new THREE.Group();
    visualRoot.name = `${root.name || id} Terrain Tilt`;
    const model = root.children[0] ?? visualRoot;
    for (const child of [...root.children]) visualRoot.add(child);
    root.add(visualRoot);
    const unit = this.current.get(id);
    const color = unit?.ownerId === this.localPlayerId ? UI_SELECTION_COLOR : UI_ATTACK_COLOR;
    const selectionRing = createSelectionMarker("unit", options.selectionRing.radius, color);
    selectionRing.position.set(options.selectionRing.offset.x, 0, options.selectionRing.offset.z);
    const healthBar = createHealthBar(
      options.selectionHitbox.offset.y + options.selectionHitbox.height / 2 + 0.3,
      Math.max(1, options.selectionRing.radius * 1.5),
    );
    const selectionHitbox = createSelectionHitbox(options.selectionHitbox);
    const rangeIndicator = unit?.attackRange
      ? createRangeIndicator(unit.attackMinRange ?? 0, unit.attackRange, color)
      : undefined;
    root.add(
      selectionRing,
      healthBar.root,
      selectionHitbox,
      ...(rangeIndicator ? [rangeIndicator] : []),
    );
    root.userData.unitId = id;
    root.userData.selectionCenterY = options.selectionHitbox.offset.y;
    if (unit?.facing !== undefined) root.rotation.y = unit.facing;
    this.selectables.push(root);
    const { offset, height } = options.selectionHitbox;
    this.presentations.set(id, {
      root,
      visualRoot,
      model,
      // The click volume is fitted to the hull, hover height included.
      body: { centre: offset.y, top: offset.y + height / 2 },
      ...behavior,
      rangeIndicator,
      selectionRing,
      selectionHitbox,
      healthBar,
      state: "idle",
      turnResponsiveness: options.turnResponsiveness,
      terrainAlignment: options.terrainAlignment,
      terrainRadius: options.selectionRing.radius,
    });
    if (unit && unit.ownerId !== this.localPlayerId) this.attackables.push(root);
    this.renderUnit(id, 1, 0);
    this.refreshEntityOverlays(id);
  }

  /**
   * `placeholder` marks a stand-in that UnitSystem made for a model that failed to load: it is
   * the only model UnitSystem disposes, and it is never shown being built.
   */
  attachBuilding(id: string, root: THREE.Group, placeholder = false) {
    const building = this.currentBuildings.get(id);
    if (!building) return;
    root.userData.buildingId = id;
    if (!root.parent) this.world.add(root);
    this.renderBuilding(root, building);
    root.updateWorldMatrix(true, true);
    const bounds = new THREE.Box3().setFromObject(root);
    const size = bounds.getSize(new THREE.Vector3());
    const height = Number.isFinite(size.y) && size.y > 0 ? size.y : 2.5;
    const visualRoot = new THREE.Group();
    visualRoot.name = "Building visual";
    for (const child of [...root.children]) visualRoot.add(child);
    root.add(visualRoot);
    // Measured as the model loads and before the Turret head turns, so no site waits for it.
    if (!placeholder) this.constructionSites.measure(building.kind, root, visualRoot);
    const site = placeholder || building.lifecycle !== "constructing"
      ? undefined
      : this.constructionSites.createSite(building.kind, root, visualRoot);
    const color = building.ownerId === this.localPlayerId ? UI_SELECTION_COLOR : UI_ATTACK_COLOR;
    // Buildings are picked by their visible model, with no invisible click helper: a helper
    // as wide as the footprint and as tall as the model covered units standing behind it.
    const selectionRing = createSelectionMarker("footprint", building.radius / POSITION_SCALE, color);
    const healthBar = createHealthBar(
      height + 0.65,
      Math.max(1.8, (building.attackRadius ?? building.radius) / POSITION_SCALE * 1.25),
    );
    const weaponDefinition = BUILDING_DEFINITIONS[building.kind].weapon;
    const weaponRange = building.weapon?.range
      ?? (weaponDefinition ? weaponDefinition.range * POSITION_SCALE : undefined);
    const rangeIndicator = weaponRange
      ? createRangeIndicator(0, weaponRange / POSITION_SCALE, color)
      : undefined;
    if (rangeIndicator) rangeIndicator.name = "Turret attack range";
    const turretHead = building.kind === "turret"
      ? root.getObjectByName("TurretHead")
      : undefined;
    const turretIdleRotation = turretHead?.rotation.y ?? 0;
    // A model may finish loading after the simulation has already aimed and fired.
    // Start at the replicated facing so presentation does not delay shot one into shot two.
    if (turretHead && building.weapon?.targetId && building.weapon.facing !== undefined) {
      turretHead.rotation.y = building.weapon.facing
        - building.rotation + TURRET_HEAD_FORWARD_YAW;
    }
    // The worker's initial frame can arrive before it initializes weapon state.
    // The model owns its barrel tip so rescaling or replacing the gun cannot leave
    // projectiles firing from the old mesh's coordinates. Placeholders use a center flash.
    const muzzle = weaponDefinition
      ? root.getObjectByName("TurretMuzzle") ?? new THREE.Object3D()
      : undefined;
    if (muzzle && !muzzle.parent) {
      muzzle.name = "TurretMuzzle";
      muzzle.position.y = height * 0.72;
      visualRoot.add(muzzle);
    }
    root.add(
      selectionRing,
      healthBar.root,
      ...(rangeIndicator ? [rangeIndicator] : []),
    );
    root.userData.selectionCenterY = height / 2;
    this.buildingById.set(id, {
      root,
      visualRoot,
      height,
      selectionRing,
      healthBar,
      rangeIndicator,
      muzzle,
      ...(placeholder ? { ownsModel: true as const } : {}),
      ...(site ? {
        construction: {
          site,
          previousProgress: building.constructionProgress,
          progress: building.constructionProgress,
          ended: 0,
        },
      } : {}),
      ...(turretHead ? {
        turretHead: {
          object: turretHead,
          idleRotation: turretIdleRotation,
          elapsed: 0,
        },
      } : {}),
    });
    this.selectables.push(root);
    this.renderBuilding(root, building);
    this.updateTurretHead(id, this.buildingById.get(id)!, 0);
    this.updateConstruction(id, this.buildingById.get(id)!, 1, 0);
    this.refreshEntityOverlays(id);
  }

  select(
    ids: readonly string[] = [],
    mode: "replace" | "add" | "toggle" = "replace",
  ) {
    if (this.result) ids = [];
    const previousIds = new Set(this.selectedIds);
    if (mode === "replace") this.selectedIds.clear();
    for (const id of ids) {
      const resource = this.currentDeposits.has(id) && this.ore.has(id);
      if (!resource && (this.current.get(id)?.health ?? this.currentBuildings.get(id)?.health ?? 0) <= 0) continue;
      if (!resource && !this.presentations.has(id) && !this.buildingById.has(id)) continue;
      if (mode === "toggle" && this.selectedIds.has(id)) this.selectedIds.delete(id);
      else this.selectedIds.add(id);
    }
    const changed = previousIds.size !== this.selectedIds.size
      || [...previousIds].some((id) => !this.selectedIds.has(id));
    if (!changed) return this.selectedIds.size;
    if (this.orderChain.visible) this.clearOrderFeedback();
    this.refreshSelectionRings();
    this.refreshSelectionCache();
    this.updateOre();
    this.refreshRangeSelection();
    this.refreshHealthBars();
    return this.selectedIds.size;
  }

  /** With `queue`, this and the other orders wait for what the units already have to do. */
  moveSelected(x: number, z: number, queue?: boolean) {
    const units = this.selectedCommandableUnits();
    const unitIds = units.map((unit) => unit.id);
    if (!unitIds.length || !this.submit({ type: "move", unitIds, target: toSimPoint(x, z), queue })) return false;
    if (this.startsNow(units, queue)) this.showDestination(unitIds, x, z);
    sound.play("order");
    const unarmed = units.every(({ kind }) => UNIT_CATALOG[kind].attack === "none");
    sound.answer(unarmed && this.enemyNear(x, z) ? "approach" : "move", units.map(({ kind }) => kind));
    return true;
  }

  /** Sends the armed units there to fight whatever they meet. Scout Drones keep at what they are doing. */
  attackMoveSelected(x: number, z: number, queue?: boolean) {
    const units = this.selectedCommandableUnits().filter((unit) => UNIT_CATALOG[unit.kind].attack !== "none");
    const unitIds = units.map((unit) => unit.id);
    if (!unitIds.length || !this.submit({ type: "attack-move", unitIds, target: toSimPoint(x, z), queue })) return false;
    if (this.startsNow(units, queue)) this.showDestination(unitIds, x, z, UI_ATTACK_COLOR);
    sound.play("attack-order");
    sound.answer("attack", units.map(({ kind }) => kind));
    return true;
  }

  /** Brackets mark what is selected, and the enemies and construction sites that units were sent to. */
  private refreshSelectionRings() {
    for (const presentations of [this.presentations, this.buildingById]) {
      for (const [id, { selectionRing }] of presentations) {
        selectionRing.visible = this.selectedIds.has(id) || id === this.feedbackTargetId
          || this.chainTargetIds.has(id);
      }
    }
  }

  private markTarget(targetId?: string) {
    this.feedbackAge = 0;
    if (this.feedbackTargetId === targetId) return;
    this.feedbackTargetId = targetId;
    this.refreshSelectionRings();
  }

  /**
   * Whether an order just given to these units, as they were before it, is what they do next. Then
   * its marks replace the last order's. One that waits its turn shows in the chain instead.
   */
  private startsNow(units: readonly UnitFrame[], queue?: boolean) {
    this.chainDelay = queue ? 0 : ORDER_GRACE;
    if (queue && units.some((unit) => unit.order !== "idle")) return false;
    this.clearOrderFeedback();
    return true;
  }

  private showDestination(unitIds: readonly string[], x: number, z: number, color = UI_SELECTION_COLOR) {
    this.destinationUnitIds = unitIds;
    this.destinationAge = 0;
    this.orderedDepositId = this.depositAt(x, z)?.id;
    if (!this.orderedDepositId) this.destinationFlag.show(x, sampleHeight(this.map, x, z), z, color);
    this.updateOre();
  }

  private clearDestination() {
    this.destinationFlag.visible = false;
    this.orderedDepositId = undefined;
    this.updateOre();
  }

  private clearOrderFeedback() {
    this.clearDestination();
    this.markTarget();
    this.hideOrderChain();
    this.attackGroundPreview.visible = false;
    this.attackGroundMarker.visible = false;
    this.groundFeedbackGrace = 0;
  }

  /** The deposit at this point, or so close to it that a flag would stick into the rock. */
  depositAt(x: number, z: number) {
    return this.foundDeposits().find(({ position, radius }) =>
      Math.hypot(position.x / POSITION_SCALE - x, position.z / POSITION_SCALE - z)
        < radius / POSITION_SCALE + FLAG_CLEARANCE);
  }

  private foundDeposits() {
    return [...this.currentDeposits.values()].filter(({ id }) => !this.hiddenDeposits.has(id));
  }

  /** The middle of a deposit, in world metres. */
  depositCentre(id: string) {
    const position = this.currentDeposits.get(id)?.position;
    return position && { x: position.x / POSITION_SCALE, z: position.z / POSITION_SCALE };
  }

  /** Brackets mark a deposit that is selected, that units were sent to, or that is the rally point. */
  private updateOre() {
    const rallied = this.selectedCommandCenter()?.rallyPoint?.depositId;
    this.ore.update([...this.currentDeposits.values()], new Set(
      [...this.selectedIds, ...this.chainTargetIds, this.orderedDepositId, rallied].filter((id) => id !== undefined),
    ), this.hiddenDeposits);
  }

  gatherSelected(depositId: string, queue?: boolean) {
    const deposit = this.currentDeposits.get(depositId);
    if (!deposit) return false;
    const scouts = this.selectedCommandableUnits().filter(unit => unit.kind === "scout-drone");
    if (deposit.amount <= 0 && !scouts.some(unit => unit.cargoTitanium > 0)) return false;
    const unitIds = scouts.map(unit => unit.id);
    if (!unitIds.length || !this.submit({ type: "gather", unitIds, depositId, queue })) return false;
    if (this.startsNow(scouts, queue)) {
      this.showDestination(unitIds, deposit.position.x / POSITION_SCALE, deposit.position.z / POSITION_SCALE);
    }
    sound.play("order");
    sound.answer("work", scouts.map(({ kind }) => kind));
    return true;
  }

  selectedDeposits() {
    return [...this.selectedIds].flatMap(id => {
      const deposit = this.currentDeposits.get(id);
      return deposit ? [deposit] : [];
    });
  }

  get titanium() {
    return this.playerTitanium[this.localPlayerId] ?? 0;
  }

  previewConstruction(kind: BuildingKind, x: number, z: number) {
    if (this.result) {
      this.hideConstructionPreview();
      return false;
    }
    const valid = this.seesSite(kind, x, z) && this.constructionPlacementValid(kind, x, z);
    this.placementCursor.show(kind, { x, y: sampleHeight(this.map, x, z), z }, valid);
    return valid;
  }

  /** Whether the player sees all of the ground this building would stand on. Nothing is built blind. */
  seesSite(kind: BuildingKind, x: number, z: number) {
    return this.fog?.seesAll(toSimPoint(x, z), BUILDING_DEFINITIONS[kind].radius * POSITION_SCALE) ?? true;
  }

  hideConstructionPreview() {
    this.placementCursor.visible = false;
  }

  buildSelected(
    kind: BuildingKind,
    x: number,
    z: number,
    onResolved?: (accepted: boolean) => void,
    queue?: boolean,
  ) {
    if (this.result) return false;
    const scouts = this.selectedCommandableUnits().filter((unit) => unit.kind === "scout-drone");
    const unitIds = scouts.map((unit) => unit.id);
    if (!unitIds.length || this.titanium < BUILDING_DEFINITIONS[kind].titaniumCost
      || !this.seesSite(kind, x, z) || !this.constructionPlacementValid(kind, x, z)) return false;
    const submission = this.session.submit({
      type: "build",
      unitIds,
      kind,
      target: toSimPoint(x, z),
      rotation: BUILDING_CATALOG[kind].defaultRotation,
      queue,
    });
    if (submission.status === "rejected") {
      onResolved?.(false);
      return false;
    }
    this.syncSessionFrame();
    const resolve = (accepted: boolean) => {
      if (accepted) {
        this.hideConstructionPreview();
        this.startsNow(scouts, queue);
        sound.answer("work", ["scout-drone"]);
      }
      onResolved?.(accepted);
    };
    if (submission.status === "accepted") resolve(true);
    else this.pendingCommandResults.set(submission.commandId, resolve);
    return true;
  }

  resumeConstructionSelected(buildingId: string, queue?: boolean) {
    const building = this.currentBuildings.get(buildingId);
    if (!building || building.ownerId !== this.localPlayerId
      || building.lifecycle !== "constructing") return false;
    const scouts = this.selectedCommandableUnits().filter((unit) => unit.kind === "scout-drone");
    const unitIds = scouts.map((unit) => unit.id);
    if (!unitIds.length || !this.submit({ type: "resume-construction", unitIds, buildingId, queue })) return false;
    if (this.startsNow(scouts, queue)) this.markTarget(buildingId);
    sound.play("order");
    sound.answer("work", ["scout-drone"]);
    return true;
  }

  attackSelected(targetId: string, queue?: boolean) {
    const attackers = this.selectedCommandableUnits()
      .filter((unit) => this.presentations.get(unit.id)?.attack === "direct");
    if (!attackers.length) return false;
    const accepted = this.submit({
      type: "attack",
      unitIds: attackers.map((unit) => unit.id),
      targetId,
      queue,
    });
    if (!accepted) return false;
    if (this.startsNow(attackers, queue)) this.markTarget(targetId);
    sound.play("attack-order");
    sound.answer("attack", attackers.map(({ kind }) => kind));
    return true;
  }

  attackGroundSelected(x: number, z: number, queue?: boolean) {
    const attackers = this.selectedCommandableUnits()
      .filter((unit) => this.presentations.get(unit.id)?.attack === "ground");
    if (!attackers.length) return false;
    const accepted = this.submit({
      type: "attack-ground",
      unitIds: attackers.map((unit) => unit.id),
      target: toSimPoint(x, z),
      queue,
    });
    if (!accepted) return false;
    if (this.startsNow(attackers, queue)) {
      this.groundFeedbackGrace = ORDER_GRACE;
      this.attackGroundMarker.position.set(x, 0, z);
      placeGroundOverlay(this.attackGroundMarker, this.map, { x, y: 0, z });
      this.attackGroundMarker.visible = true;
    }
    sound.play("attack-order");
    sound.answer("attack", attackers.map(({ kind }) => kind));
    return true;
  }

  previewAttackGround(x: number, z: number) {
    this.attackGroundPreview.position.set(x, 0, z);
    placeGroundOverlay(this.attackGroundPreview, this.map, { x, y: 0, z });
    this.attackGroundPreview.visible = true;
  }

  hideAttackGroundPreview() {
    this.attackGroundPreview.visible = false;
  }

  stopSelected() {
    const units = this.selectedCommandableUnits();
    const unitIds = units.map((unit) => unit.id);
    if (!unitIds.length) return false;
    const accepted = this.submit({
      type: "stop",
      unitIds,
    });
    if (!accepted) return false;
    this.startsNow(units);
    sound.play("order");
    return true;
  }

  get hasSelection() {
    return this.selectedIds.size > 0;
  }

  selectedUnits() {
    return this.selectedUnitFrames;
  }

  /** The player's own units and buildings among the selection. */
  selectedFriendlyIds() {
    return [...this.selectedIds].filter((id) => this.isFriendly(id));
  }

  /** The friendly units of the same kind as this one among `ids`. */
  unitsLike(id: string, ids: readonly string[]) {
    const kind = this.current.get(id)?.kind;
    return ids.filter((other) => this.current.get(other)?.kind === kind && this.isFriendly(other));
  }

  /** The middle of the friendly entities still alive among `ids`, in world metres. */
  centerOf(ids: readonly string[]) {
    const points = ids.filter((id) => this.isFriendly(id)).flatMap((id) => {
      const unit = this.current.get(id);
      const building = this.currentBuildings.get(id);
      return unit ? [{ x: unit.x, z: unit.z }]
        : building ? [{ x: building.position.x / POSITION_SCALE, z: building.position.z / POSITION_SCALE }] : [];
    });
    if (!points.length) return undefined;
    return {
      x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
      z: points.reduce((sum, point) => sum + point.z, 0) / points.length,
    };
  }

  /** Where the player's Command Center stands, in world metres. */
  homeBase() {
    const home = [...this.currentBuildings.values()].find(({ id, kind }) =>
      kind === "command-center" && this.isFriendly(id));
    return home && this.centerOf([home.id]);
  }

  /** A living unit or building of the player's. */
  isFriendly(id: string) {
    const entity = this.current.get(id) ?? this.currentBuildings.get(id);
    return entity?.ownerId === this.localPlayerId && entity.health > 0;
  }

  private enemyNear(x: number, z: number) {
    return this.tacticalState().entities.some((entity) =>
      !entity.friendly && Math.hypot(entity.x - x, entity.z - z) < ENEMY_NEAR_METRES);
  }

  selectedCommandableUnits() {
    return [...this.selectedIds].flatMap((id) => {
      const unit = this.current.get(id);
      return unit && unit.ownerId === this.localPlayerId && unit.health > 0
        ? [{ id, ...unit }] : [];
    });
  }

  selectedGroups() {
    return this.selectedUnitGroups;
  }

  selectedBuildings() {
    return this.selectedBuildingFrames;
  }

  selectedCommandCenter() {
    if (this.selectedIds.size !== 1) return undefined;
    const building = this.selectedBuildingFrames[0];
    return building?.friendly && building.kind === "command-center"
      && building.lifecycle === "active" ? building : undefined;
  }

  trainSelected(kind: UnitKind) {
    const commandCenter = this.selectedCommandCenter();
    if (!commandCenter || this.trainingBlockerSelected(kind)) return false;
    return this.confirmed(this.submit({ type: "train", buildingId: commandCenter.id, kind }));
  }

  /** Why the selected Command Center cannot train this unit now; undefined when it can. */
  trainingBlockerSelected(kind: UnitKind) {
    return trainingBlocker(kind, this.selectedCommandCenter()?.productionQueue ?? [], this.titanium);
  }

  cancelTrainingSelected(itemId: string) {
    const commandCenter = this.selectedCommandCenter();
    if (!commandCenter) return false;
    return this.submit({
      type: "cancel-training",
      buildingId: commandCenter.id,
      itemId,
    });
  }

  /** On a deposit, trained Scout Drones go straight to mining it. */
  setRallyPointSelected(x: number, z: number) {
    const commandCenter = this.selectedCommandCenter();
    if (!commandCenter) return false;
    const deposit = this.depositAt(x, z);
    return this.confirmed(this.submit({
      type: "set-rally-point",
      buildingId: commandCenter.id,
      target: deposit ? { depositId: deposit.id } : toSimPoint(x, z),
    }));
  }

  canSelectedBuild() {
    return this.selectedUnitFrames.some((unit) => unit.ownerId === this.localPlayerId
      && unit.kind === "scout-drone" && unit.health > 0);
  }

  private constructionPlacementValid(kind: BuildingKind, x: number, z: number) {
    return constructionPlacementIsValid(
      this.map,
      kind,
      toSimPoint(x, z),
      [...this.currentBuildings.values()],
      [...this.current.values()].map((unit) => ({
        position: toSimPoint(unit.x, unit.z),
        radius: Math.round(unit.radius * POSITION_SCALE),
        health: unit.health,
      })),
      [...this.currentDeposits.values()],
    );
  }

  get hudRevision() {
    return this.selectionRevision;
  }

  get matchResult() {
    return this.result;
  }

  get matchOutcome(): MatchOutcome | undefined {
    if (!this.result) return undefined;
    if (!this.result.winnerId) return "draw";
    return this.result.winnerId === this.localPlayerId ? "victory" : "defeat";
  }

  /** The player's part in a finished match. */
  get matchSummary() {
    const stats = this.result?.stats[this.localPlayerId];
    return stats && { seconds: this.result!.resolvedTick * SIMULATION_TICK_SECONDS, ...stats };
  }

  tacticalState() {
    return {
      seconds: this.frameTick * SIMULATION_TICK_SECONDS,
      entities: [
        ...[...this.current].map(([id, unit]) => ({
          x: unit.x, z: unit.z, building: false, remembered: false,
          friendly: unit.ownerId === this.localPlayerId, selected: this.selectedIds.has(id),
        })),
        ...[...this.currentBuildings.values()].filter((building) => building.health > 0).map((building) => ({
          x: building.position.x / POSITION_SCALE, z: building.position.z / POSITION_SCALE,
          building: true, friendly: building.ownerId === this.localPlayerId,
          remembered: this.isRemembered(building),
          selected: this.selectedIds.has(building.id),
        })),
      ],
      deposits: this.foundDeposits().map((deposit) => ({
        x: deposit.position.x / POSITION_SCALE, z: deposit.position.z / POSITION_SCALE,
        exhausted: deposit.amount <= 0,
      })),
    };
  }

  /** Read-only diagnostics snapshot for verification tooling; gameplay never reads it. */
  inspect() {
    return {
      tick: this.frameTick,
      outcome: this.matchOutcome,
      titanium: this.titanium,
      titaniumDeposits: [...this.currentDeposits.values()].map(deposit => ({
        ...deposit, x: deposit.position.x / POSITION_SCALE, z: deposit.position.z / POSITION_SCALE,
        shown: this.ore.shownState(deposit.id),
      })),
      units: [...this.current].map(([id, frame]) => {
        const { harvesting, builderWork } = this.presentations.get(id) ?? {};
        return {
          id,
          ...frame,
          miningLaser: harvesting?.firing
            ? { from: harvesting.emitter.toArray(), to: harvesting.contact.toArray() }
            : undefined,
          buildingWork: builderWork?.active
            ? { from: builderWork.nose.toArray(), to: builderWork.contact.toArray() }
            : undefined,
        };
      }),
      buildings: [...this.currentBuildings.values()].map((building) => ({
        id: building.id,
        kind: building.kind,
        ownerId: building.ownerId,
        lifecycle: building.lifecycle,
        constructionProgress: building.constructionProgress,
        x: building.position.x / POSITION_SCALE,
        z: building.position.z / POSITION_SCALE,
        health: building.health,
        maxHealth: building.maxHealth,
        remembered: this.isRemembered(building),
        productionQueue: building.productionQueue
          ? [...building.productionQueue]
          : undefined,
        rallyPoint: building.rallyPoint && {
          x: building.rallyPoint.x / POSITION_SCALE, z: building.rallyPoint.z / POSITION_SCALE,
          depositId: building.rallyPoint.depositId,
        },
      })),
      selected: {
        unitIds: [...this.selectedIds].filter((id) => this.current.has(id)),
        buildingIds: this.selectedBuildingFrames.map((building) => building.id),
        depositIds: this.selectedDeposits().map(deposit => deposit.id),
      },
    };
  }

  /** Whether this is the enemy's building as last seen, out of sight now. */
  private isRemembered({ ownerId, position, radius }: BuildingState) {
    return ownerId !== this.localPlayerId && !(this.fog?.sees(position, radius) ?? true);
  }

  private buildSelectedGroups() {
    const groups = new Map<UnitKind, UnitFrame[]>();
    for (const unit of this.selectedUnitFrames) {
      const group = groups.get(unit.kind);
      if (group) group.push(unit);
      else groups.set(unit.kind, [unit]);
    }
    return [...groups].map(([kind, units]) => ({
      kind,
      ...UNIT_CATALOG[kind],
      count: units.length,
      health: Math.round(units.reduce((total, unit) => total + unit.health, 0) / units.length),
      maxHealth: units[0]!.maxHealth,
      speed: units[0]!.speed,
      attackDamage: units[0]!.attackDamage ?? UNIT_CATALOG[kind].attackDamage,
      attackMinRange: units[0]!.attackMinRange,
      attackRange: units[0]!.attackRange,
      cargoTitanium: units.reduce((total, unit) => total + unit.cargoTitanium, 0),
      cargoCapacity: kind === "scout-drone" ? units.length * SCOUT_TITANIUM_CAPACITY : 0,
    }));
  }

  update(deltaSeconds: number) {
    this.interpolationAge += deltaSeconds;
    this.session.advance(deltaSeconds);
    this.syncSessionFrame();
    this.resolvePendingCommandResults();
    const alpha = Math.min(1, this.interpolationAge / SIMULATION_TICK_SECONDS);
    this.presentationTime += deltaSeconds;
    // Deaths come first: a destroyed site's cut follows its building down.
    this.deathEffects.update(deltaSeconds);
    // Then sites: a builder hovers above the height its site has reached, and its tools work on that edge.
    for (const [id, presentation] of this.buildingById) {
      this.updateConstruction(id, presentation, alpha, deltaSeconds);
    }
    this.miningLasers.begin(deltaSeconds);
    this.scoutArms.begin();
    for (const [id, presentation] of this.presentations) {
      if (!presentation.root.visible || presentation.state === "death") continue;
      this.renderUnit(id, alpha, deltaSeconds);
      presentation.mixer?.update(deltaSeconds);
    }
    for (const [id, presentation] of this.buildingById) {
      if (!presentation.destroyed) this.updateTurretHead(id, presentation, deltaSeconds);
    }
    this.constructionSites.flush(this.presentationTime);
    for (const [id, death] of this.deferredGroundDeaths) {
      if (death.delay === undefined) continue;
      death.delay -= deltaSeconds;
      if (death.delay > 0) continue;
      this.deferredGroundDeaths.delete(id);
      this.presentUnitDeath(id, death.unit);
    }
    this.updateCombinedRangeGeometry();
    this.updateLaserProjectiles();
    this.updateMuzzleFlashes(deltaSeconds);
    this.behemothBarrage.update(deltaSeconds);

    this.updateOrderChain(deltaSeconds);
    if (!this.orderChain.visible && (this.destinationFlag.visible || this.orderedDepositId)) {
      this.destinationAge += deltaSeconds;
      if (this.destinationAge > ORDER_GRACE && !this.destinationUnitIds.some((id) => {
        const unit = this.selectedIds.has(id) && this.current.get(id);
        return unit && (unit.moving || unit.attackMoveTarget || unit.harvest?.phase === "extracting");
      })) this.clearDestination();
    }
    this.feedbackAge += deltaSeconds;
    if (this.feedbackTargetId) {
      const target = this.current.get(this.feedbackTargetId) ?? this.currentBuildings.get(this.feedbackTargetId);
      const ordered = this.selectedUnits().some((unit) => unit.attackTargetId === this.feedbackTargetId
        || unit.constructionTargetId === this.feedbackTargetId);
      if (!target?.health || this.feedbackAge > ORDER_GRACE && !ordered) this.markTarget();
    }
    this.updateGroundAttackIndicator(deltaSeconds);
    this.attackGroundMarker.animate(deltaSeconds);
  }

  /**
   * Shows the selected units' orders as a chain once one of them has an order waiting, and until
   * they have carried out the last one.
   */
  private updateOrderChain(deltaSeconds: number) {
    this.chainDelay = Math.max(0, this.chainDelay - deltaSeconds);
    if (this.result || this.chainDelay > 0) return;
    const units = this.selectedCommandableUnits();
    if (!this.orderChain.visible) {
      if (!units.some((unit) => unit.queuedOrders)) return;
      // From here on the chain marks what the units are doing now as well.
      this.clearDestination();
      this.markTarget();
    } else if (units.every((unit) => unit.order === "idle" && !unit.queuedOrders)) {
      this.clearDestination();
      this.hideOrderChain();
      return;
    }
    const orders = units.map((unit): UnitOrders => {
      const { x, z } = this.presentations.get(unit.id)?.root.position ?? unit;
      return {
        x,
        z,
        // A Scout goes back and forth to its deposit, for good when nothing is queued behind it.
        travelling: unit.moving && (!unit.harvest || unit.harvest.phase === "to-deposit" && Boolean(unit.queuedOrders)),
        current: this.currentOrderMark(unit),
        queued: unit.queuedOrders?.flatMap((order) => this.orderMark(order) ?? []) ?? [],
      };
    });
    // The first open ground on the way gets the flag, as it would without a queue. An area under
    // fire has a marker of its own.
    const going = units.flatMap((unit, index) => unit.destination && orders[index]!.current || []);
    const flag = going.find((mark) => !mark.entityId);
    if (flag) this.destinationFlag.show(flag.x, sampleHeight(this.map, flag.x, flag.z), flag.z, flag.color);
    else this.destinationFlag.visible = false;
    const stops = distinctMarks([...going, ...orders.flatMap((order) => order.queued)])
      .filter((mark) => !mark.entityId && !(mark.x === flag?.x && mark.z === flag.z));
    this.orderChain.show(orderLegs(orders), stops);
    this.markChainTargets(orders.flatMap(({ current, queued }) =>
      [current, ...queued].flatMap((mark) => mark?.entityId ?? [])));
  }

  private hideOrderChain() {
    this.orderChain.visible = false;
    this.markChainTargets([]);
  }

  private markChainTargets(ids: readonly string[]) {
    const next = new Set(ids);
    if (next.size === this.chainTargetIds.size && ids.every((id) => this.chainTargetIds.has(id))) return;
    this.chainTargetIds = next;
    this.refreshSelectionRings();
    this.updateOre();
  }

  private currentOrderMark(unit: UnitFrame) {
    if (unit.harvest) return this.orderMark({ type: "gather", depositId: unit.harvest.depositId });
    if (unit.destination) return this.groundMark(unit.destination, unit.attackMoveTarget ? UI_ATTACK_COLOR : UI_SELECTION_COLOR);
    if (unit.constructionTargetId) return this.orderMark({ type: "build", buildingId: unit.constructionTargetId });
    if (unit.attackGroundTarget) return this.groundMark(unit.attackGroundTarget, UI_ATTACK_COLOR);
    if (unit.attackTargetId) return this.enemyMark(unit.attackTargetId);
    return undefined;
  }

  /** Undefined for a target that is gone or out of sight, which its units will pass over unless it is back by then. */
  private orderMark(order: QueuedOrder): OrderMark | undefined {
    switch (order.type) {
      case "move": return this.groundMark(order.target, UI_SELECTION_COLOR);
      case "attack-move":
      case "attack-ground": return this.groundMark(order.target, UI_ATTACK_COLOR);
      case "gather": {
        const centre = this.depositCentre(order.depositId);
        return centre && { ...centre, color: UI_SELECTION_COLOR, entityId: order.depositId };
      }
      case "build": {
        const site = this.currentBuildings.get(order.buildingId);
        return site && { ...this.groundMark(site.position, UI_SELECTION_COLOR), entityId: site.id };
      }
      case "attack": return this.enemyMark(order.targetId);
    }
  }

  private enemyMark(targetId: string): OrderMark | undefined {
    const target = (this.presentations.get(targetId) ?? this.buildingById.get(targetId))?.root.position;
    return target && (this.current.has(targetId) || this.currentBuildings.has(targetId))
      ? { x: target.x, z: target.z, color: UI_ATTACK_COLOR, entityId: targetId } : undefined;
  }

  private groundMark(point: SimPoint, color: number): OrderMark {
    const x = point.x / POSITION_SCALE;
    const z = point.z / POSITION_SCALE;
    return { x, z, color, entityId: this.depositAt(x, z)?.id };
  }

  private updateGroundAttackIndicator(deltaSeconds: number) {
    if (this.result) {
      this.groundFeedbackGrace = 0;
      this.attackGroundMarker.visible = false;
      return;
    }
    const order = this.selectedCommandableUnits().find((unit) =>
      unit.order === "attack-ground" && unit.attackGroundTarget);
    if (order?.attackGroundTarget) {
      this.groundFeedbackGrace = 0;
      const x = order.attackGroundTarget.x / POSITION_SCALE;
      const z = order.attackGroundTarget.z / POSITION_SCALE;
      if (!this.attackGroundMarker.visible || this.attackGroundMarker.position.x !== x
        || this.attackGroundMarker.position.z !== z) {
        this.attackGroundMarker.position.set(x, 0, z);
        placeGroundOverlay(this.attackGroundMarker, this.map, { x, y: 0, z });
      }
      this.attackGroundMarker.visible = true;
    } else if (this.groundFeedbackGrace > 0) {
      this.groundFeedbackGrace = Math.max(0, this.groundFeedbackGrace - deltaSeconds);
      this.attackGroundMarker.visible = this.groundFeedbackGrace > 0;
    } else {
      this.attackGroundMarker.visible = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.session.dispose?.();
    this.ore.dispose();
    this.miningLasers.dispose();
    this.scoutArms.dispose();
    for (const id of [...this.presentations.keys()]) this.releaseUnit(id);
    for (const presentation of this.buildingById.values()) {
      if (!presentation.destroyed) disposeEntityOverlays(presentation);
      this.endConstruction(presentation);
    }
    this.constructionSites.dispose();
    this.deathEffects.dispose();
    for (const projectile of this.laserProjectiles) projectile.mesh.removeFromParent();
    this.laserProjectiles.length = 0;
    for (const flash of this.muzzleFlashes) {
      flash.sprite.removeFromParent();
      flash.sprite.material.dispose();
    }
    this.muzzleFlashes.length = 0;
    for (const light of this.muzzleLights) light.removeFromParent();
    for (const flash of this.muzzleFlashPool) flash.sprite.material.dispose();
    this.muzzleFlashPool.length = 0;
    this.laserPool.length = 0;
    this.laserGeometry.dispose();
    this.laserMaterial.dispose();
    this.glowTexture.dispose();
    this.behemothBarrage.dispose();
  }

  private refreshSelectionCache() {
    this.selectedUnitFrames = [...this.selectedIds].flatMap((id) => {
      const unit = this.current.get(id);
      return unit ? [unit] : [];
    });
    this.selectedUnitGroups = this.buildSelectedGroups();
    this.selectedBuildingFrames = [...this.selectedIds].flatMap((id) => {
      const building = this.currentBuildings.get(id);
      return building ? [{
        ...structuredClone(building),
        name: BUILDING_CATALOG[building.kind].name,
        friendly: building.ownerId === this.localPlayerId,
        working: this.isBeingBuilt(id),
      }] : [];
    });
    this.selectionRevision += 1;
    const rallyPoint = this.selectedCommandCenter()?.rallyPoint;
    this.rallyFlag.visible = false;
    if (rallyPoint && !rallyPoint.depositId) {
      const x = rallyPoint.x / POSITION_SCALE;
      const z = rallyPoint.z / POSITION_SCALE;
      this.rallyFlag.show(x, sampleHeight(this.map, x, z), z);
    }
  }

  private refreshEntityOverlays(id: string) {
    const unit = this.current.get(id);
    const unitPresentation = this.presentations.get(id);
    if (unit && unitPresentation) {
      updateHealthBar(
        unitPresentation.healthBar,
        unit.health,
        unit.maxHealth,
        this.shouldShowHealth(id, unit.health, unit.maxHealth),
        unit.ownerId === this.localPlayerId,
      );
    }
    const building = this.currentBuildings.get(id);
    const buildingPresentation = this.buildingById.get(id);
    if (building && buildingPresentation) {
      updateHealthBar(
        buildingPresentation.healthBar,
        building.health,
        building.maxHealth,
        this.shouldShowHealth(id, building.health, building.maxHealth),
        building.ownerId === this.localPlayerId,
      );
    }
  }

  private refreshHealthBars() {
    for (const id of this.presentations.keys()) this.refreshEntityOverlays(id);
    for (const id of this.buildingById.keys()) this.refreshEntityOverlays(id);
  }

  private shouldShowHealth(id: string, health: number, maxHealth: number) {
    return this.selectedIds.has(id)
      || health < maxHealth
      || (this.recentCombatUntil.get(id) ?? -1) > this.frameTick;
  }

  private refreshRangeSelection() {
    for (const presentation of this.presentations.values()) {
      if (presentation.rangeIndicator) presentation.rangeIndicator.visible = false;
    }
    for (const presentation of this.buildingById.values()) {
      if (presentation.rangeIndicator) presentation.rangeIndicator.visible = false;
    }
    const rangedBuildings = [...this.selectedIds].flatMap((id) => {
      const building = this.currentBuildings.get(id);
      const presentation = this.buildingById.get(id);
      return building?.lifecycle === "active" && building.weapon
        && presentation?.rangeIndicator ? [presentation] : [];
    });
    if (rangedBuildings.length) {
      for (const presentation of rangedBuildings) presentation.rangeIndicator!.visible = true;
      this.combinedRangeIndicator.visible = false;
      this.selectedRangeIds = [];
      return;
    }
    const ranged = [...this.selectedIds].flatMap((id) => {
      const unit = this.current.get(id);
      const presentation = this.presentations.get(id);
      return unit?.attackRange && presentation ? [{ id, unit, presentation }] : [];
    });
    if (new Set(ranged.map(({ unit }) => `${unit.ownerId}:${unit.kind}`)).size !== 1) {
      this.combinedRangeIndicator.visible = false;
      this.selectedRangeIds = [];
      return;
    }
    if (ranged.length === 1) {
      ranged[0]!.presentation.rangeIndicator!.visible = true;
      this.combinedRangeIndicator.visible = false;
      this.selectedRangeIds = [];
      return;
    }

    const unit = ranged[0]!.unit;
    const ranges = [unit.attackMinRange, unit.attackRange]
      .filter((range): range is number => Boolean(range));
    const key = `${unit.ownerId}:${unit.kind}:${ranges.join(",")}`;
    if (key !== this.combinedRangeKey) {
      for (const child of [...this.combinedRangeIndicator.children]) {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
      }
      this.combinedRangeIndicator.clear();
      for (const range of ranges) {
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), createRangeMaterial(unit.ownerId === this.localPlayerId ? UI_SELECTION_COLOR : UI_ATTACK_COLOR));
        mesh.frustumCulled = false;
        prepareGroundOverlay(mesh);
        mesh.userData.range = range;
        this.combinedRangeIndicator.add(mesh);
      }
      this.combinedRangeKey = key;
    }
    this.selectedRangeIds = ranged.map(({ id }) => id);
    this.combinedRangePositions = [];
    this.combinedRangeIndicator.visible = true;
    this.updateCombinedRangeGeometry(true);
  }

  private updateCombinedRangeGeometry(force = false) {
    if (!this.combinedRangeIndicator.visible) return;
    const centers = this.selectedRangeIds.flatMap((id) => {
      const position = this.presentations.get(id)?.root.position;
      return position ? [position] : [];
    });
    const moved = force || centers.length !== this.combinedRangePositions.length
      || centers.some((center, index) => {
        const previous = this.combinedRangePositions[index];
        return !previous || Math.hypot(center.x - previous.x, center.z - previous.z) >= 0.01;
      });
    if (!moved) return;
    for (const child of this.combinedRangeIndicator.children) {
      if (child instanceof THREE.Mesh) {
        updateUnionRange(child, centers, child.userData.range as number, this.map);
      }
    }
    this.combinedRangePositions = centers.map(({ x, z }) => ({ x, z }));
  }

  private submit(command: PlayerCommand) {
    if (this.result) return false;
    const result = this.session.submit(command);
    if (result.status === "rejected") return false;
    this.syncSessionFrame();
    return true;
  }

  /** Answers an order that shows nothing on the ground yet. */
  private confirmed(issued: boolean) {
    if (issued) sound.play("order");
    return issued;
  }

  private resolvePendingCommandResults() {
    if (!this.session.commandResult) return;
    for (const [commandId, resolve] of this.pendingCommandResults) {
      const result = this.session.commandResult(commandId);
      if (!result) continue;
      this.pendingCommandResults.delete(commandId);
      resolve(result.accepted);
    }
  }

  private syncSessionFrame() {
    let synced = false;
    for (let frame = this.session.readFrame(this.frameVersion); frame;
      frame = this.session.readFrame(this.frameVersion)) {
      const advancePrevious = frame.tick > this.frameTick;
      if (advancePrevious) this.interpolationAge = 0;
      const opening = this.frameVersion === 0;
      this.frameVersion = frame.version;
      this.frameTick = frame.tick;
      this.applyFrame(frame, advancePrevious, opening);
      for (const event of frame.events) this.presentEvent(event);
      this.refreshHealthBars();
      synced = true;
    }
    return synced;
  }

  private applyFrame(frame: MatchFrame, advancePrevious: boolean, opening: boolean) {
    const matchResolved = Boolean(frame.matchResult && !this.result);
    if (frame.matchResult) this.result = structuredClone(frame.matchResult);
    let selectionChanged = false;
    let rangeChanged = false;
    if (frame.playerTitanium) this.playerTitanium = frame.playerTitanium;
    if (frame.titaniumDeposits) {
      for (const deposit of frame.titaniumDeposits) {
        selectionChanged ||= this.selectedIds.has(deposit.id)
          && this.currentDeposits.get(deposit.id)?.amount !== deposit.amount;
        this.currentDeposits.set(deposit.id, deposit);
      }
    }
    const unitDeaths = new Map(frame.events.flatMap((event) =>
      event.type === "unit-died" ? [[event.id, event.attackerId] as const] : []
    ));
    const buildingDeaths = new Set(frame.events.flatMap((event) =>
      event.type === "building-died" ? [event.id] : []
    ));
    const visibleIds = new Set(frame.units.map((unit) => unit.id));
    const hiddenIds = frame.full
      ? [...this.current.keys()].filter((id) => !visibleIds.has(id))
      : frame.removedUnitIds ?? [];
    const casualties: { id: string; unit: UnitFrame; attackerId: string }[] = [];
    for (const id of hiddenIds) {
      const unit = this.current.get(id);
      const attackerId = unitDeaths.get(id);
      const wasSelected = this.selectedIds.delete(id);
      selectionChanged ||= wasSelected;
      rangeChanged ||= wasSelected;
      this.current.delete(id);
      this.previous.delete(id);
      this.pendingDirectShots.delete(id);
      this.pendingGroundShots.delete(id);
      this.recentCombatUntil.delete(id);
      this.setUnitVisible(id, false);
      const presentation = this.presentations.get(id);
      if (presentation) {
        // A dying unit's model stays in view, never its living-unit overlays.
        presentation.selectionRing.visible = false;
        presentation.healthBar.root.visible = false;
        if (presentation.rangeIndicator) presentation.rangeIndicator.visible = false;
      }
      if (unit && attackerId !== undefined) casualties.push({ id, unit, attackerId });
      else if (presentation) this.outOfSight.set(id, frame.tick);
    }
    this.releaseUnseen(frame.tick);
    for (const unit of frame.units) {
      const next = toFrame(unit);
      const current = this.current.get(unit.id);
      if (this.selectedIds.has(unit.id)) {
        selectionChanged = true;
        rangeChanged ||= current?.kind !== next.kind
          || current?.attackMinRange !== next.attackMinRange
          || current?.attackRange !== next.attackRange;
      }
      if (unit.ownerId === this.localPlayerId) {
        // The first frame holds the units that are there already, which nobody has just trained.
        if (!current && !opening) sound.play("unit-ready");
        if (current?.cargoTitanium && !next.cargoTitanium) sound.play("delivery", next);
      }
      if (advancePrevious || !current) this.previous.set(unit.id, current ?? next);
      this.current.set(unit.id, next);
      if (!this.presentations.has(unit.id)) this.ensureUnitPresentation(unit);
      if (!unit.attacking) {
        this.pendingDirectShots.delete(unit.id);
        this.pendingGroundShots.delete(unit.id);
      }
      this.setUnitVisible(unit.id, true);
      this.outOfSight.delete(unit.id);
    }
    for (const { id, unit, attackerId } of casualties) {
      if (this.pendingGroundShots.has(attackerId) || this.groundShotsInFlight.has(attackerId)) {
        this.deferGroundDeath(id, unit, attackerId);
      } else this.presentUnitDeath(id, unit);
    }
    if (frame.full) {
      const buildingIds = new Set(frame.buildings.map((building) => building.id));
      for (const id of this.currentBuildings.keys()) {
        // Remove first: `selectionChanged ||= remove()` skipped the removal whenever a selected
        // unit had already set the flag, leaving destroyed buildings standing.
        if (!buildingIds.has(id)) {
          selectionChanged = this.removeBuildingPresentation(id, buildingDeaths.has(id)) || selectionChanged;
        }
      }
    }
    for (const id of frame.removedBuildingIds ?? []) {
      selectionChanged = this.removeBuildingPresentation(id, buildingDeaths.has(id)) || selectionChanged;
    }
    for (const building of frame.buildings) {
      if (this.selectedIds.has(building.id)) {
        selectionChanged = true;
        rangeChanged ||= this.currentBuildings.get(building.id)?.weapon?.range
          !== building.weapon?.range
          || this.currentBuildings.get(building.id)?.lifecycle !== building.lifecycle;
      }
      if (building.ownerId === this.localPlayerId && building.lifecycle === "active"
        && this.currentBuildings.get(building.id)?.lifecycle === "constructing") sound.play("construction-complete");
      this.currentBuildings.set(building.id, structuredClone(building));
      const presentation = this.buildingById.get(building.id);
      if (presentation?.construction) {
        if (advancePrevious) presentation.construction.previousProgress = presentation.construction.progress;
        presentation.construction.progress = building.constructionProgress;
      }
      if (presentation) this.renderBuilding(presentation.root, building);
      else this.ensureBuildingPresentation(building);
    }
    this.updateFog(frame);
    if (selectionChanged) this.refreshSelectionCache();
    this.updateOre();
    if (rangeChanged) this.refreshRangeSelection();
    if (matchResolved) {
      this.select();
      this.clearOrderFeedback();
      this.rallyFlag.visible = false;
      this.hideConstructionPreview();
      for (const resolve of this.pendingCommandResults.values()) resolve(false);
      this.pendingCommandResults.clear();
    }
  }

  private updateFog({ units, buildings, explored, matchResult }: MatchFrame) {
    const { fog } = this;
    if (!fog) return;
    if (matchResult) fog.lift();
    if (explored && explored !== this.explored) fog.recall(explored);
    this.explored = explored;
    fog.update(units, buildings);
    for (const id of this.hiddenDeposits) {
      const { position, radius } = this.currentDeposits.get(id)!;
      if (fog.hasExplored(position, radius)) this.hiddenDeposits.delete(id);
    }
  }

  /** Nobody reports the death of an enemy out of sight, so its model cannot wait forever. */
  private releaseUnseen(tick: number) {
    for (const [id, since] of this.outOfSight) {
      if (tick - since < UNSEEN_MODEL_TICKS) continue;
      this.outOfSight.delete(id);
      const root = this.presentations.get(id)?.root;
      const selectableIndex = root ? this.selectables.indexOf(root) : -1;
      if (selectableIndex >= 0) this.selectables.splice(selectableIndex, 1);
      this.releaseUnit(id);
    }
  }

  private presentEvent(event: SimulationEvent) {
    if (event.type === "weapon-fired") {
      this.markRecentCombat(event.attackerId, event.tick);
      if (event.attack === "direct") this.markRecentCombat(event.targetId, event.tick);
      // Its strike has no projectile to wait for, so it is heard as it lands.
      const attacker = this.current.get(event.attackerId);
      if (attacker?.kind === "ghostrunner") sound.play("melee-strike", attacker);
    }
    if (event.type === "damage") {
      this.markRecentCombat(event.attackerId, event.tick);
      this.markRecentCombat(event.targetId, event.tick);
    }
    if (event.type === "weapon-fired" && event.attack === "direct"
      && (this.current.get(event.attackerId)?.kind === "hornet"
        || this.presentations.get(event.attackerId)?.laser
        || this.currentBuildings.get(event.attackerId)?.kind === "turret")) {
      if (event.impactTick <= this.frameTick) return;
      this.pendingDirectShots.set(event.attackerId, {
        targetId: event.targetId,
        targetX: event.target.x / POSITION_SCALE,
        targetZ: event.target.z / POSITION_SCALE,
        launchTick: event.tick,
        impactTick: event.impactTick,
      });
    }
    if (event.type === "weapon-fired" && event.attack === "ground"
      && (this.current.get(event.attackerId)?.kind === "behemoth"
        || this.presentations.get(event.attackerId)?.barrage)) {
      this.pendingGroundShots.set(event.attackerId, {
        targetX: event.target.x / POSITION_SCALE,
        targetZ: event.target.z / POSITION_SCALE,
        seed: behemothVolleySeed(event.attackerId, event.tick),
      });
    }
  }

  private markRecentCombat(id: string, tick: number) {
    const living = (this.current.get(id)?.health ?? this.currentBuildings.get(id)?.health ?? 0) > 0;
    if (living) this.recentCombatUntil.set(id, tick + RECENT_COMBAT_TICKS);
  }

  private ensureUnitPresentation(unit: UnitState) {
    if (!this.createUnitPresentation || this.pendingUnits.has(unit.id)) return;
    let created: ReturnType<UnitPresentationFactory>;
    try {
      created = this.createUnitPresentation(structuredClone(unit));
    } catch {
      this.attachUnitFallback(unit.id);
      return;
    }
    const pending = Promise.resolve(created);
    this.pendingUnits.set(unit.id, pending);
    void pending.then(
      (loaded) => {
        this.pendingUnits.delete(unit.id);
        if (this.disposed || !this.current.has(unit.id)) {
          loaded.root.removeFromParent();
          return;
        }
        try {
          this.attachLoadedUnit(unit.id, loaded);
        } catch {
          loaded.root.removeFromParent();
          this.attachUnitFallback(unit.id);
        }
      },
      () => {
        this.pendingUnits.delete(unit.id);
        this.attachUnitFallback(unit.id);
      },
    );
  }

  private attachLoadedUnit(id: string, loaded: LoadedUnitPresentation) {
    loaded.root.name ||= `${this.current.get(id)?.kind ?? "Unit"} model`;
    if (!loaded.root.parent) this.world.add(loaded.root);
    const kind = this.current.get(id)?.kind;
    if (!kind) throw new Error(`Missing authoritative unit ${id}`);
    const attach = {
      ghostrunner: () => this.attachGhostrunner(
        id,
        loaded.root,
        [...loaded.animations],
        loaded.options,
      ),
      "scout-drone": () => this.attachScoutDrone(id, loaded.root, loaded.visual, loaded.options),
      hornet: () => this.attachHornet(id, loaded.root, loaded.visual, loaded.options),
      behemoth: () => this.attachBehemoth(id, loaded.root, loaded.visual, loaded.options),
    } satisfies Record<UnitKind, () => void>;
    attach[kind]();
  }

  private attachUnitFallback(id: string) {
    const unit = this.current.get(id);
    if (this.disposed || !unit || this.presentations.has(id)) return;
    const root = new THREE.Group();
    root.name = "Unit fallback";
    const visual = new THREE.Mesh(
      new THREE.CapsuleGeometry(Math.max(0.2, unit.radius * 0.45), Math.max(0.3, unit.radius), 4, 8),
      new THREE.MeshBasicMaterial({
        color: unit.ownerId === this.localPlayerId ? UI_SELECTION_COLOR : UI_ATTACK_COLOR,
        opacity: 0.55,
        transparent: true,
      }),
    );
    visual.position.y = Math.max(0.4, unit.radius);
    root.add(visual);
    this.world.add(root);
    this.attachUnit(id, root, {
      terrainAlignment: 0,
      turnResponsiveness: 12,
      selectionRing: { radius: unit.radius, offset: { x: 0, z: 0 } },
      selectionHitbox: {
        radius: unit.radius,
        height: Math.max(0.8, unit.radius * 2),
        offset: { x: 0, y: Math.max(0.4, unit.radius), z: 0 },
      },
    }, { attack: UNIT_CATALOG[unit.kind].attack });
  }

  private ensureBuildingPresentation(building: BuildingState) {
    if (!this.createBuildingPresentation || this.pendingBuildings.has(building.id)) return;
    let created: ReturnType<BuildingPresentationFactory>;
    try {
      created = this.createBuildingPresentation(structuredClone(building));
    } catch {
      this.attachBuildingFallback(building.id);
      return;
    }
    if (created instanceof THREE.Group) {
      this.attachBuilding(building.id, created);
      return;
    }
    const pending = Promise.resolve(created);
    this.pendingBuildings.set(building.id, pending);
    void pending.then(
      (root) => {
        this.pendingBuildings.delete(building.id);
        if (this.disposed || !this.currentBuildings.has(building.id)) return;
        this.attachBuilding(building.id, root);
      },
      () => {
        this.pendingBuildings.delete(building.id);
        this.attachBuildingFallback(building.id);
      },
    );
  }

  private attachBuildingFallback(id: string) {
    const building = this.currentBuildings.get(id);
    if (this.disposed || !building || this.buildingById.has(id)) return;
    const fallback = new THREE.Group();
    fallback.name = "Building fallback";
    const radius = building.radius / POSITION_SCALE;
    const height = building.kind === "command-center" ? 2.5 : 1.5;
    const placeholder = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius, height, 8),
      new THREE.MeshBasicMaterial({
        color: building.ownerId === this.localPlayerId ? UI_SELECTION_COLOR : UI_ATTACK_COLOR,
        opacity: 0.45,
        transparent: true,
      }),
    );
    placeholder.name = "Building fallback footprint";
    placeholder.position.y = height / 2;
    fallback.add(placeholder);
    this.attachBuilding(id, fallback, true);
  }

  private renderBuilding(root: THREE.Object3D, building: BuildingState) {
    root.userData.buildingId = building.id;
    root.userData.buildingKind = building.kind;
    root.userData.ownerId = building.ownerId;
    root.userData.lifecycle = building.lifecycle;
    root.position.set(
      building.position.x / POSITION_SCALE,
      sampleHeight(
        this.map,
        building.position.x / POSITION_SCALE,
        building.position.z / POSITION_SCALE,
      ),
      building.position.z / POSITION_SCALE,
    );
    root.rotation.y = building.rotation;
    root.visible = building.health > 0;
    const presentation = this.buildingById.get(building.id);
    if (presentation?.rangeIndicator) {
      placeGroundOverlay(
        presentation.rangeIndicator,
        this.map,
        root.position,
      );
    }
    const attackableIndex = this.attackables.indexOf(root);
    const attackable = root.visible && building.ownerId !== this.localPlayerId;
    if (attackable && attackableIndex < 0) this.attackables.push(root);
    if (!attackable && attackableIndex >= 0) this.attackables.splice(attackableIndex, 1);
  }

  /** Animates every render frame; the simulation independently gates the authoritative shot. */
  private updateTurretHead(
    id: string,
    presentation: BuildingPresentation,
    deltaSeconds: number,
  ) {
    const turret = presentation.turretHead;
    const building = this.currentBuildings.get(id);
    if (!building || building.lifecycle !== "active" || building.health <= 0) return;
    if (!turret) {
      this.fireBuildingLaser(id);
      return;
    }

    let pendingShot = this.pendingDirectShots.get(id);
    if (pendingShot && pendingShot.impactTick <= this.frameTick) {
      this.pendingDirectShots.delete(id);
      pendingShot = undefined;
    }
    const targetId = pendingShot?.targetId ?? building.weapon?.targetId;
    const unitTarget = targetId ? this.current.get(targetId) : undefined;
    const targetX = pendingShot?.targetX ?? unitTarget?.x;
    const targetZ = pendingShot?.targetZ ?? unitTarget?.z;
    if (targetX !== undefined && targetZ !== undefined && turret.object.parent) {
      turret.object.getWorldPosition(this.turretOrigin);
      this.turretTarget.set(targetX, this.turretOrigin.y, targetZ);
      turret.object.parent.worldToLocal(this.turretTarget);
      const desired = Math.atan2(
        this.turretTarget.x - turret.object.position.x,
        this.turretTarget.z - turret.object.position.z,
      ) + TURRET_HEAD_FORWARD_YAW;
      const difference = Math.atan2(
        Math.sin(desired - turret.object.rotation.y),
        Math.cos(desired - turret.object.rotation.y),
      );
      turret.object.rotation.y += difference
        * (1 - Math.exp(-deltaSeconds * TURRET_TURN_RESPONSIVENESS));
      const remainingTurn = Math.atan2(
        Math.sin(desired - turret.object.rotation.y),
        Math.cos(desired - turret.object.rotation.y),
      );
      if (pendingShot && Math.abs(remainingTurn) <= ATTACK_FACING_TOLERANCE) {
        this.fireBuildingLaser(id);
      }
      return;
    }

    const weaponFacing = building.weapon?.facing;
    if (weaponFacing !== undefined && building.weapon?.targetId) {
      const desired = weaponFacing - building.rotation + TURRET_HEAD_FORWARD_YAW;
      const difference = Math.atan2(
        Math.sin(desired - turret.object.rotation.y),
        Math.cos(desired - turret.object.rotation.y),
      );
      turret.object.rotation.y += difference
        * (1 - Math.exp(-deltaSeconds * TURRET_TURN_RESPONSIVENESS));
      return;
    }

    this.updateIdleTurretSweep(turret, deltaSeconds);
  }

  private updateIdleTurretSweep(
    turret: NonNullable<BuildingPresentation["turretHead"]>,
    deltaSeconds: number,
  ) {
    turret.elapsed += deltaSeconds;
    const desired = turret.idleRotation
      + Math.sin(turret.elapsed * TURRET_IDLE_SWEEP_SPEED) * TURRET_IDLE_SWEEP_ANGLE;
    const difference = Math.atan2(
      Math.sin(desired - turret.object.rotation.y),
      Math.cos(desired - turret.object.rotation.y),
    );
    turret.object.rotation.y += difference
      * (1 - Math.exp(-deltaSeconds * TURRET_IDLE_TURN_RESPONSIVENESS));
  }

  private removeBuildingPresentation(id: string, animate = false) {
    const building = this.currentBuildings.get(id);
    const halfBuilt = building?.lifecycle === "constructing";
    this.currentBuildings.delete(id);
    this.pendingDirectShots.delete(id);
    this.recentCombatUntil.delete(id);
    const wasSelected = this.selectedIds.delete(id);
    const presentation = this.buildingById.get(id);
    if (!presentation) return wasSelected;
    const { root } = presentation;
    const attackableIndex = this.attackables.indexOf(root);
    if (attackableIndex >= 0) this.attackables.splice(attackableIndex, 1);
    const selectableIndex = this.selectables.indexOf(root);
    if (selectableIndex >= 0) this.selectables.splice(selectableIndex, 1);
    disposeEntityOverlays(presentation);
    // A building destroyed while its scaffold is still leaving collapses like any finished one.
    if (!(animate && halfBuilt)) this.endConstruction(presentation);
    if (!animate || !building) {
      this.releaseBuilding(id, presentation);
      return wasSelected;
    }
    presentation.selectionRing.visible = false;
    presentation.healthBar.root.visible = false;
    if (presentation.rangeIndicator) presentation.rangeIndicator.visible = false;
    presentation.destroyed = { groundY: root.position.y };
    const built = presentation.construction?.progress ?? 1;
    const casualty = this.buildingCasualty;
    casualty.kind = building.kind;
    casualty.root = root;
    casualty.visual = presentation.visualRoot;
    casualty.height = presentation.height * built;
    casualty.built = built;
    casualty.thrown = presentation.turretHead?.object;
    casualty.seed = hashId(id);
    this.deathEffects.buildingDestroyed(casualty);
    sound.play("building-destroyed", root.position);
    return wasSelected;
  }

  private releaseBuilding(id: string, presentation: BuildingPresentation) {
    if (presentation.ownsModel) disposeModel(presentation.visualRoot);
    presentation.root.removeFromParent();
    this.buildingById.delete(id);
  }

  /** Its model's geometry, materials and textures belong to the match's model library. */
  private releaseUnit(id: string) {
    const presentation = this.presentations.get(id);
    if (!presentation) return;
    presentation.mixer?.stopAllAction();
    disposeEntityOverlays(presentation);
    presentation.selectionHitbox.geometry.dispose();
    (presentation.selectionHitbox.material as THREE.Material).dispose();
    presentation.visualRoot.traverse((object) => {
      if (object instanceof THREE.SkinnedMesh) object.skeleton.dispose();
    });
    presentation.root.removeFromParent();
    this.presentations.delete(id);
  }

  /** The death effects are done with a casualty's root. */
  private releaseCasualty(root: THREE.Object3D) {
    const unitId = root.userData.unitId as string | undefined;
    if (unitId !== undefined) this.releaseUnit(unitId);
    const id = root.userData.buildingId as string | undefined;
    const presentation = id === undefined ? undefined : this.buildingById.get(id);
    if (!id || !presentation?.destroyed) return;
    this.endConstruction(presentation);
    this.releaseBuilding(id, presentation);
  }

  /** Drives a site's scaffold, cut and effects from the latest simulation state, every rendered frame. */
  private updateConstruction(
    id: string,
    presentation: BuildingPresentation,
    alpha: number,
    deltaSeconds: number,
  ) {
    const construction = presentation.construction;
    if (!construction) return;
    const building = this.currentBuildings.get(id);
    const lifecycle = building?.lifecycle ?? "destroyed";
    if (lifecycle !== "constructing") construction.ended += deltaSeconds;
    // A site's health grows as it is built, so damage is what the part built so far is missing.
    // This is the health `stepConstructionSites` in the simulation has granted by this progress,
    // floor included: without it every undamaged site looked damaged for its first ticks.
    const builtHealth = 1 + Math.floor(construction.progress * ((building?.maxHealth ?? 1) - 1));
    // A destroyed site keeps its cut and its deck, which sink with the rest of it.
    if (presentation.destroyed) {
      construction.site.sinkStump(presentation.destroyed.groundY - presentation.root.position.y);
    }
    const showing = construction.site.update({
      // Progress arrives ten times a second; blending it keeps the cut rising smoothly.
      progress: THREE.MathUtils.lerp(construction.previousProgress, construction.progress, alpha),
      working: lifecycle === "constructing" && this.isBeingBuilt(id),
      health: THREE.MathUtils.clamp((building?.health ?? 0) / builtHealth, 0, 1),
      lifecycle,
      sinceLifecycleChange: construction.ended,
    }, this.presentationTime);
    if (!showing) this.endConstruction(presentation);
  }

  private isBeingBuilt(siteId: string) {
    for (const unit of this.current.values()) if (isWorkingOn(unit, siteId)) return true;
    return false;
  }

  /** Hands the building back its own materials; call before its model is disposed. */
  private endConstruction(presentation: BuildingPresentation) {
    presentation.construction?.site.dispose();
    presentation.construction = undefined;
  }

  private setUnitVisible(id: string, visible: boolean) {
    const presentation = this.presentations.get(id);
    if (!presentation) return;
    presentation.root.visible = visible;
    if (!visible) presentation.harvesting?.hide();
    if (!visible) presentation.builderWork?.hide();
    const frame = this.current.get(id);
    if (frame?.ownerId === this.localPlayerId) return;
    const index = this.attackables.indexOf(presentation.root);
    if (visible && index < 0) this.attackables.push(presentation.root);
    if (!visible && index >= 0) this.attackables.splice(index, 1);
  }

  /** Hands a dead unit, as last seen alive, to the death effects, which pose it from here on. */
  private presentUnitDeath(id: string, unit: UnitFrame) {
    const presentation = this.presentations.get(id);
    if (!presentation || presentation.state === "death") return;
    // A drone killed at work dies where it is seen: leant in to its site, and risen over it.
    const lean = presentation.visualRoot.position.z;
    const lift = presentation.hover?.lift?.height ?? 0;
    this.setUnitVisible(id, false);
    const selectableIndex = this.selectables.indexOf(presentation.root);
    if (selectableIndex >= 0) this.selectables.splice(selectableIndex, 1);
    presentation.actions?.[presentation.state].fadeOut(0.12);
    presentation.state = "death";
    presentation.root.visible = true;
    // A unit killed on the move carries its momentum into its death, along the way it faced.
    const speed = unit.moving ? unit.speed : 0;
    const heading = presentation.root.rotation.y;
    presentation.root.position.x += Math.sin(heading) * lean;
    presentation.root.position.z += Math.cos(heading) * lean;
    const casualty = this.unitCasualty;
    casualty.kind = unit.kind;
    casualty.root = presentation.root;
    casualty.visual = presentation.visualRoot;
    casualty.model = presentation.model;
    casualty.mixer = presentation.mixer;
    casualty.death = presentation.actions?.death;
    casualty.velocityX = Math.sin(heading) * speed;
    casualty.velocityZ = Math.cos(heading) * speed;
    casualty.centreY = presentation.body.centre + lift;
    casualty.topY = presentation.body.top + lift;
    casualty.seed = hashId(id);
    this.deathEffects.unitDied(casualty);
    sound.play("unit-destroyed", unit);
  }

  private deferGroundDeath(id: string, unit: UnitFrame, attackerId: string) {
    const presentation = this.presentations.get(id);
    if (!presentation) return;
    this.setUnitVisible(id, false);
    const selectableIndex = this.selectables.indexOf(presentation.root);
    if (selectableIndex >= 0) this.selectables.splice(selectableIndex, 1);
    presentation.root.visible = true;
    this.deferredGroundDeaths.set(id, { attackerId, unit });
  }

  private presentGroundImpact(attackerId: string) {
    this.groundShotsInFlight.delete(attackerId);
    for (const death of this.deferredGroundDeaths.values()) {
      if (death.attackerId === attackerId && death.delay === undefined) {
        death.delay = BEHEMOTH_DAMAGE_DELAY_SECONDS;
      }
    }
  }

  private renderUnit(id: string, alpha: number, deltaSeconds: number) {
    const presentation = this.presentations.get(id);
    const current = this.current.get(id);
    const previous = this.previous.get(id) ?? current;
    if (!presentation || !current || !previous) return;

    const x = THREE.MathUtils.lerp(previous.x, current.x, alpha);
    const z = THREE.MathUtils.lerp(previous.z, current.z, alpha);
    let pendingDirectShot = this.pendingDirectShots.get(id);
    if (pendingDirectShot && pendingDirectShot.impactTick <= this.frameTick) {
      this.pendingDirectShots.delete(id);
      pendingDirectShot = undefined;
    }
    const pendingGroundShot = this.pendingGroundShots.get(id);
    const pendingShot = pendingDirectShot ?? pendingGroundShot;
    const turningToAttack = current.attacking || pendingShot !== undefined;
    const miningDeposit = current.harvest?.phase === "extracting"
      ? this.currentDeposits.get(current.harvest.depositId) : undefined;
    const assigned = current.order === "build" && current.constructionTargetId
      ? this.currentBuildings.get(current.constructionTargetId) : undefined;
    // The site this drone was told to build, and the same site once it has arrived there.
    const destination = assigned?.lifecycle === "constructing" ? assigned : undefined;
    const constructionSite = current.moving ? undefined : destination;
    // A drone at work looks at what it works on, however it happened to fly in.
    const workplace = miningDeposit ?? constructionSite;
    // Once its tools are out, a building drone looks at what they work on.
    const worked = constructionSite && presentation.builderWork?.active ? presentation.builderWork.contact : undefined;
    let facingTarget = !turningToAttack;
    if (current.moving || turningToAttack || workplace) {
      const targetX = worked?.x ?? (workplace ? workplace.position.x / POSITION_SCALE : pendingShot?.targetX ?? current.targetX);
      const targetZ = worked?.z ?? (workplace ? workplace.position.z / POSITION_SCALE : pendingShot?.targetZ ?? current.targetZ);
      const desired = Math.atan2(targetX - x, targetZ - z);
      const difference = Math.atan2(
        Math.sin(desired - presentation.root.rotation.y),
        Math.cos(desired - presentation.root.rotation.y),
      );
      presentation.root.rotation.y += difference
        * (1 - Math.exp(-deltaSeconds * presentation.turnResponsiveness));
      const remainingTurn = Math.atan2(
        Math.sin(desired - presentation.root.rotation.y),
        Math.cos(desired - presentation.root.rotation.y),
      );
      facingTarget = Math.abs(remainingTurn) <= ATTACK_FACING_TOLERANCE;
    }
    if (!presentation.ground || presentation.ground.x !== x || presentation.ground.z !== z) {
      presentation.ground = {
        x,
        z,
        y: sampleHeight(this.map, x, z),
        normal: sampleTerrainNormal(
          this.map,
          x,
          z,
          presentation.terrainRadius,
          presentation.terrainAlignment,
        ).clone(),
      };
    }
    const { y, normal } = presentation.ground;
    presentation.root.position.set(x, y, z);
    const site = destination ? this.buildingById.get(destination.id)?.construction?.site : undefined;
    localTerrainNormal.copy(normal).applyAxisAngle(WORLD_UP, -presentation.root.rotation.y);
    targetTilt.setFromUnitVectors(WORLD_UP, localTerrainNormal);
    presentation.visualRoot.quaternion.slerp(
      targetTilt,
      deltaSeconds > 0
        ? 1 - Math.exp(-deltaSeconds * TERRAIN_TILT_RESPONSIVENESS)
        : 1,
    );
    if (presentation.rangeIndicator?.visible) {
      presentation.rangeIndicator.rotation.y = -presentation.root.rotation.y;
      const previous = presentation.rangeGround;
      if (!previous || previous.x !== x || previous.z !== z) {
        placeGroundOverlay(
          presentation.rangeIndicator,
          this.map,
          { x, y, z },
        );
        presentation.rangeGround = { x, z };
      }
    }
    if (presentation.hover) {
      const hover = presentation.hover;
      hover.time += deltaSeconds;
      if (hover.lift) {
        const lift = hover.lift;
        // A building drone hovers above the building, not the ground, so it works on the top deck
        // from above. From the ground the hull itself hides the part being built.
        // It starts to rise on its last metres to the site, so it arrives at the height it works at
        // and its tools come out with the site's weld, not after it.
        let target = 0;
        if (site && destination && presentation.builderWork) {
          const siteX = destination.position.x / POSITION_SCALE;
          const siteZ = destination.position.z / POSITION_SCALE;
          const away = Math.hypot(siteX - x, siteZ - z);
          if (away < destination.radius / POSITION_SCALE + LIFT_APPROACH) {
            // The height is that of the edge it reaches from where it will stand, not from where it still is.
            const stand = Math.min(1, ((destination.radius + MELEE_REACH) / POSITION_SCALE + current.radius) / Math.max(away, 0.001));
            this.workStand.set(siteX + (x - siteX) * stand, y, siteZ + (z - siteZ) * stand);
            target = Math.max(0, presentation.builderWork.workHeight(site, this.workStand) - LIFT_SHORTFALL - y);
          }
        }
        // A critically damped spring, solved exactly: it eases in and out and holds for any frame time.
        // It pulls no harder than from LIFT_PULL away, so a drone leaving a tall roof glides down, not drops.
        const decay = Math.exp(-LIFT_RESPONSIVENESS * deltaSeconds);
        const away = THREE.MathUtils.clamp(lift.height - target, -LIFT_PULL, LIFT_PULL);
        const drift = (lift.speed + LIFT_RESPONSIVENESS * away) * deltaSeconds;
        const rise = (away + drift) * decay - away;
        lift.speed = (lift.speed - LIFT_RESPONSIVENESS * drift) * decay;
        lift.height += rise;
        // The health bar and both ways of selecting it, a click and a box, rise with the drone.
        // Its selection ring stays on the ground.
        presentation.healthBar.root.position.y += rise;
        presentation.selectionHitbox.position.y += rise;
        presentation.root.userData.selectionCenterY += rise;
      }
      hover.visual.position.y = hover.baseY + (hover.lift?.height ?? 0) + Math.sin(hover.time * 3.2) * 0.07;
      const wobble = current.moving ? hover.moveWobble : undefined;
      const offset = wobble?.offset ?? 0;
      const tilt = wobble?.tilt ?? 0;
      hover.visual.position.x = THREE.MathUtils.damp(
        hover.visual.position.x,
        hover.baseX + Math.sin(hover.time * 2.7) * offset,
        8,
        deltaSeconds,
      );
      hover.visual.position.z = THREE.MathUtils.damp(
        hover.visual.position.z,
        hover.baseZ + Math.sin(hover.time * 2.1 + 1.4) * offset * 0.45,
        8,
        deltaSeconds,
      );
      hover.visual.rotation.x = THREE.MathUtils.damp(
        hover.visual.rotation.x,
        hover.baseRotationX + Math.sin(hover.time * 2.1 + 1.4) * tilt * 0.5,
        8,
        deltaSeconds,
      );
      hover.visual.rotation.z = THREE.MathUtils.damp(
        hover.visual.rotation.z,
        hover.baseRotationZ + Math.sin(hover.time * 2.7) * tilt,
        8,
        deltaSeconds,
      );
    }
    // The same wait before a building drone's tools come out. After that the nose trails their work a little.
    presentation.builderWork?.update(
      constructionSite && (facingTarget || worked) ? site : undefined,
      presentation.root.position,
      this.presentationTime,
      deltaSeconds,
      presentation.visualRoot,
    );
    // The laser waits for the drone to face the rock, so it never leaves the nozzle sideways.
    presentation.harvesting?.update(
      facingTarget ? miningDeposit?.id : undefined, presentation.root.position, deltaSeconds, presentation.visualRoot,
    );
    if (presentation.hover?.lift) {
      // A drone leans in to its site or its ore by up to its own length. All that marks it goes with it.
      const lean = presentation.visualRoot.position.z - presentation.hover.lift.lean;
      presentation.hover.lift.lean += lean;
      presentation.healthBar.root.position.z += lean;
      presentation.selectionHitbox.position.z += lean;
      presentation.selectionRing.position.z += lean;
    }
    if (presentation.tracks) {
      const tracks = presentation.tracks;
      if (current.moving && tracks.lastX !== undefined && tracks.lastZ !== undefined) {
        const distance = Math.hypot(x - tracks.lastX, z - tracks.lastZ);
        tracks.offset = (
          tracks.offset + distance / tracks.distancePerRepeat * BEHEMOTH_TRACK_SCROLL_SCALE
        ) % 1;
        for (const map of tracks.maps) map.offset.x = tracks.offset;
      }
      tracks.lastX = x;
      tracks.lastZ = z;
    }
    const state = turningToAttack && facingTarget ? "attack" : current.moving ? "move" : "idle";
    if (presentation.state !== state) {
      if (presentation.actions) {
        const next = presentation.actions[state];
        const old = presentation.actions[presentation.state] ?? presentation.actions.idle;
        next.reset().fadeIn(0.16).play();
        old.fadeOut(0.16);
      }
      presentation.state = state;
    }
    if (pendingDirectShot && facingTarget
      && this.fireLaser(presentation, pendingDirectShot)) {
      this.pendingDirectShots.delete(id);
    }
    if (pendingGroundShot && facingTarget && presentation.barrage) {
      for (let index = 0; index < presentation.barrage.launchers.length; index += 1) {
        presentation.barrage.launchers[index]!.getWorldPosition(this.behemothLaunchPoints[index]!);
      }
      const impact = { x: pendingGroundShot.targetX, z: pendingGroundShot.targetZ };
      if (this.behemothBarrage.fire(
        this.behemothLaunchPoints,
        pendingGroundShot.targetX,
        pendingGroundShot.targetZ,
        pendingGroundShot.seed,
        Math.hypot(
          pendingGroundShot.targetX - current.x,
          pendingGroundShot.targetZ - current.z,
        ),
        () => {
          this.presentGroundImpact(id);
          sound.play("rocket-impact", impact);
        },
      )) {
        sound.play("rocket-launch", current);
        this.groundShotsInFlight.add(id);
        this.pendingGroundShots.delete(id);
      }
    }
  }

  private fireLaser(presentation: UnitPresentation, shot: PendingDirectShot) {
    if (!presentation.laser) return false;
    sound.play("hornet-shot", presentation.root.position);
    return this.fireLaserFrom(
      presentation.laser.muzzle,
      shot.targetId,
      "Hornet projectile",
      { x: shot.targetX, z: shot.targetZ },
      shot.launchTick,
      shot.impactTick,
    );
  }

  private fireBuildingLaser(id: string) {
    const shot = this.pendingDirectShots.get(id);
    const muzzle = this.buildingById.get(id)?.muzzle;
    if (!shot || !muzzle) return false;
    // Replaying a delayed launch shortens the visible gap before the next
    // authoritative shot and looks like a startup double-fire.
    if (shot.launchTick < this.frameTick) {
      this.pendingDirectShots.delete(id);
      return false;
    }
    if (!this.fireLaserFrom(
      muzzle,
      shot.targetId,
      "Turret projectile",
      { x: shot.targetX, z: shot.targetZ },
      shot.launchTick,
      shot.impactTick,
      { radius: 1, length: 1.35 },
      1.35,
    )) {
      return false;
    }
    this.pendingDirectShots.delete(id);
    sound.play("turret-shot", this.buildingById.get(id)!.root.position);
    return true;
  }

  private fireLaserFrom(
    muzzle: THREE.Object3D,
    targetId: string | undefined,
    name: string,
    fixedTarget: { x: number; z: number },
    launchTick: number,
    impactTick: number,
    scale = { radius: 1, length: 1 },
    muzzleScale = 1,
  ) {
    const target = targetId
      ? this.buildingById.get(targetId)?.root ?? this.presentations.get(targetId)?.root
      : undefined;

    const start = muzzle.getWorldPosition(this.laserStart);
    this.flashMuzzle(start, muzzleScale);
    const end = target
      ? this.targetBounds.setFromObject(target).getCenter(this.laserEnd)
      : this.laserEnd.copy(start);
    end.set(fixedTarget.x, end.y, fixedTarget.z);
    const projectile: LaserProjectile = this.laserPool.pop() ?? (() => {
      const mesh = new THREE.Mesh(this.laserGeometry, this.laserMaterial);
      mesh.name = name;
      return {
        mesh,
        start: new THREE.Vector3(),
        end: new THREE.Vector3(),
        launchTick: 0,
        impactTick: 0,
      };
    })();
    const { mesh } = projectile;
    mesh.name = name;
    mesh.scale.set(scale.radius, scale.length, scale.radius);
    mesh.position.copy(start);
    this.laserDirection.copy(end).sub(start).normalize();
    mesh.quaternion.setFromUnitVectors(WORLD_UP, this.laserDirection);
    mesh.renderOrder = 3;
    this.world.add(mesh);
    projectile.start.copy(start);
    projectile.end.copy(end);
    projectile.launchTick = launchTick;
    projectile.impactTick = impactTick;
    projectile.targetId = targetId;
    this.laserProjectiles.push(projectile);
    return true;
  }

  private createMuzzleFlash(): MuzzleFlash {
    const material = new THREE.SpriteMaterial({
      blending: THREE.AdditiveBlending,
      color: 0xff4058,
      depthWrite: false,
      map: this.glowTexture,
      opacity: 0.95,
      toneMapped: false,
      transparent: true,
    });
    const sprite = new THREE.Sprite(material);
    return { sprite, remaining: 0, scale: 1 };
  }

  private flashMuzzle(position: THREE.Vector3, scale: number) {
    const flash = this.muzzleFlashPool.pop() ?? this.createMuzzleFlash();
    const { sprite } = flash;
    flash.light = this.availableMuzzleLights.pop();
    flash.scale = scale;
    sprite.position.copy(position);
    sprite.scale.setScalar(0.55 * scale);
    sprite.material.opacity = 0.95;
    sprite.renderOrder = 4;
    if (flash.light) {
      flash.light.position.copy(position);
      flash.light.intensity = 3.5 * scale;
    }
    this.world.add(sprite);
    flash.remaining = 0.13;
    this.muzzleFlashes.push(flash);
  }

  private updateLaserProjectiles() {
    const presentationTick = this.frameTick
      + Math.min(1, this.interpolationAge / SIMULATION_TICK_SECONDS);
    for (let index = this.laserProjectiles.length - 1; index >= 0; index -= 1) {
      const projectile = this.laserProjectiles[index];
      const target = projectile.targetId
        ? this.buildingById.get(projectile.targetId)?.root
          ?? this.presentations.get(projectile.targetId)?.root
        : undefined;
      if (target) this.targetBounds.setFromObject(target).getCenter(projectile.end);
      const durationTicks = Math.max(1, projectile.impactTick - projectile.launchTick);
      const progress = Math.max(0, Math.min(
        1,
        (presentationTick - projectile.launchTick) / durationTicks,
      ));
      projectile.mesh.position.lerpVectors(projectile.start, projectile.end, progress);
      if (progress < 1) {
        this.laserDirection.copy(projectile.end).sub(projectile.mesh.position).normalize();
        projectile.mesh.quaternion.setFromUnitVectors(WORLD_UP, this.laserDirection);
      }
      if (progress < 1) continue;
      projectile.mesh.removeFromParent();
      projectile.targetId = undefined;
      this.laserProjectiles.splice(index, 1);
      this.laserPool.push(projectile);
    }
  }

  private updateMuzzleFlashes(deltaSeconds: number) {
    for (let index = this.muzzleFlashes.length - 1; index >= 0; index -= 1) {
      const flash = this.muzzleFlashes[index];
      flash.remaining -= deltaSeconds;
      const strength = Math.max(0, flash.remaining / 0.13);
      flash.sprite.material.opacity = strength * 0.95;
      flash.sprite.scale.setScalar((0.55 + (1 - strength) * 0.45) * flash.scale);
      if (flash.light) flash.light.intensity = strength * 3.5 * flash.scale;
      if (flash.remaining > 0) continue;
      flash.sprite.removeFromParent();
      if (flash.light) {
        this.availableMuzzleLights.push(flash.light);
        flash.light = undefined;
      }
      this.muzzleFlashes.splice(index, 1);
      this.muzzleFlashPool.push(flash);
    }
  }
}
