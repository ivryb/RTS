import { UNIT_DEFINITIONS, type UnitKind } from "./unitDefinitions";
import { behemothImpactDelayTicks, behemothVolleySeed } from "../behemothAttack";
import { directProjectileImpactDelayTicks } from "../directProjectile";
import { MAP_SIZE } from "../mapConstants";
import { NAVIGATION_OUTLINE_ERROR } from "../navigationConfig";
import type { ExploredRows } from "./fogOfWar";
import { MAX_NAVIGATION_OBSTACLES, RecastNavigation, type NavigationTiles } from "./navigation";
import { POSITION_SCALE, SIMULATION_TICK_SECONDS } from "./simulationConstants";
import {
  EXTRACTION_INTERVAL_TICKS,
  SCOUT_TITANIUM_CAPACITY,
  TITANIUM_PER_EXTRACTION,
  type HarvestState,
  type TitaniumDepositState,
} from "./harvesting";
import {
  advanceTraining,
  cancelTraining,
  createTrainedUnitState,
  defaultRallyPoint,
  enqueueTraining,
  trainingBlocker,
  type TrainingQueueItem,
} from "./production";
import {
  BUILDING_DEFINITIONS,
  constructionPlacementIsValid,
  constructionTicks,
  isWorkingOn,
  type ConstructionTerrain,
} from "./construction";
import { PlayerKnowledge } from "./playerKnowledge";
import { AI_THINK_TICKS, SkirmishAi, type SkirmishView } from "./skirmishAi";

export { POSITION_SCALE, SIMULATION_TICK_SECONDS } from "./simulationConstants";
export const UNIT_SEPARATION_GAP = 0.3 * POSITION_SCALE;
export const ATTACK_SEPARATION_GAP = 0.15 * POSITION_SCALE;
export const ATTACK_FACING_TOLERANCE = Math.PI / 30;
const TURN_RESPONSIVENESS: Record<UnitKind, number> = {
  ghostrunner: 14,
  "scout-drone": 18,
  behemoth: 6,
  hornet: 16,
};

export interface SimPoint {
  x: number;
  z: number;
}

export type BuildingKind = "command-center" | "turret";
export type BuildingLifecycle = "constructing" | "active";

export interface BuildingWeaponState {
  range: number;
  damage: number;
  intervalTicks: number;
  cooldownTicks: number;
  facing: number;
  targetId?: string;
}

export interface BuildingState {
  id: string;
  kind: BuildingKind;
  lifecycle: BuildingLifecycle;
  constructionProgress: number;
  ownerId: string;
  position: SimPoint;
  rotation: number;
  radius: number;
  attackRadius?: number;
  health: number;
  maxHealth: number;
  weapon?: BuildingWeaponState;
  productionQueue?: TrainingQueueItem[];
  rallyPoint?: RallyPoint;
}

/** Where trained units go. With a deposit it is that deposit's middle: Scouts mine it, others stand clear of it. */
export type RallyPoint = SimPoint & { depositId?: string };

export type UnitOrder = "idle" | "move" | "attack-move" | "attack" | "attack-ground" | "build" | "gather";

export type QueuedOrder =
  /** `slot` is the unit's own place in the formation around the target. */
  | { type: "move" | "attack-move"; target: SimPoint; slot: SimPoint }
  /** Here `slot` is for a building that turns out to be gone: the unit then looks for it there. */
  | { type: "attack"; targetId: string; slot: SimPoint }
  | { type: "attack-ground"; target: SimPoint }
  | { type: "gather"; depositId: string }
  /** The site is placed and paid for when the order is given, so it may be gone by its turn. */
  | { type: "build"; buildingId: string };

export interface UnitState {
  id: string;
  kind: UnitKind;
  ownerId: string;
  health: number;
  maxHealth: number;
  pushable: boolean;
  radius: number;
  speed: number;
  facing?: number;
  attackMinRange?: number;
  attackRange?: number;
  attackGroundRadius?: number;
  attackDamage?: number;
  attackIntervalTicks?: number;
  attackCooldownTicks: number;
  position: SimPoint;
  target: SimPoint;
  path: SimPoint[];
  order: UnitOrder;
  moving: boolean;
  attacking: boolean;
  attackTargetId?: string;
  attackGroundTarget?: SimPoint;
  /**
   * Where a unit on attack-move is going. It stays set while the unit fights on the way, with its
   * order then "attack" or "attack-ground", until it arrives or is told something else.
   */
  attackMoveTarget?: SimPoint;
  /** Where a move or an attack-move was ordered to. Each unit of a group heads for its own place around it. */
  destination?: SimPoint;
  /** What to do once the current order is over, next first. */
  queuedOrders?: QueuedOrder[];
  constructionTargetId?: string;
  formationPosition?: SimPoint;
  guardMode?: "hold-position";
  cargoTitanium?: number;
  harvest?: HarvestState;
}

/** An order that Shift can append to what the units are already doing, instead of replacing it. */
interface Queueable {
  queue?: boolean;
}

export interface MoveCommand extends Queueable {
  type: "move";
  commandId?: string;
  unitIds: string[];
  target: SimPoint;
}

/** Go there and fight every enemy met on the way. Unarmed units ignore it. */
export interface AttackMoveCommand extends Queueable {
  type: "attack-move";
  commandId?: string;
  unitIds: string[];
  target: SimPoint;
}

export interface AttackCommand extends Queueable {
  type: "attack";
  commandId?: string;
  unitIds: string[];
  targetId: string;
}

export interface AttackGroundCommand extends Queueable {
  type: "attack-ground";
  commandId?: string;
  unitIds: string[];
  target: SimPoint;
}

export interface StopCommand {
  type: "stop";
  commandId?: string;
  unitIds: string[];
}

export interface GatherCommand extends Queueable {
  type: "gather";
  commandId?: string;
  unitIds: string[];
  depositId: string;
}

export interface BuildCommand extends Queueable {
  type: "build";
  commandId?: string;
  unitIds: string[];
  kind: BuildingKind;
  target: SimPoint;
  rotation: number;
}

export interface ResumeConstructionCommand extends Queueable {
  type: "resume-construction";
  commandId?: string;
  unitIds: string[];
  buildingId: string;
}

export interface TrainCommand {
  type: "train";
  commandId?: string;
  buildingId: string;
  kind: UnitKind;
}

export interface CancelTrainingCommand {
  type: "cancel-training";
  commandId?: string;
  buildingId: string;
  itemId: string;
}

export interface SetRallyPointCommand {
  type: "set-rally-point";
  commandId?: string;
  buildingId: string;
  target: SimPoint | { depositId: string };
}

export type PlayerCommand = MoveCommand | AttackMoveCommand | AttackCommand | AttackGroundCommand | StopCommand
  | BuildCommand | ResumeConstructionCommand | TrainCommand | CancelTrainingCommand
  | SetRallyPointCommand | GatherCommand;

export interface DispatchResult {
  commandId?: string;
  playerId: string;
  serverTick: number;
  accepted: boolean;
  duplicate: boolean;
}

export interface PlayerStats {
  titaniumMined: number;
  unitsTrained: number;
  unitsLost: number;
  enemyUnitsDestroyed: number;
}

export interface MatchResult {
  winnerId?: string;
  defeatedPlayerIds: readonly string[];
  resolvedTick: number;
  /** By player id. */
  stats: Readonly<Record<string, PlayerStats>>;
}

export interface SimulationOptions {
  commandCenterElimination?: readonly string[];
  titaniumDeposits?: readonly TitaniumDepositState[];
  /** Opening stockpiles by player id; a player left out starts with nothing. */
  startingTitanium?: Readonly<Record<string, number>>;
  /** Players the simulation commands itself, by the same rules as everyone else. */
  aiPlayerIds?: readonly string[];
  /** Players see, and give orders by, only what is near their own forces. Without it everyone sees everything. */
  fogOfWar?: boolean;
  /** Baked from the same terrain, to start without building its navigation. */
  navigationTiles?: NavigationTiles;
}

export interface AcceptedCommand {
  playerId: string;
  serverTick: number;
  command: PlayerCommand;
}

/** What a player may know of the match right now. */
export interface PlayerView {
  units: readonly UnitState[];
  /** With the enemy's buildings as last seen, also those that have been destroyed since. */
  buildings: readonly BuildingState[];
  /** The amounts too are as last seen. */
  titaniumDeposits: readonly TitaniumDepositState[];
  playerTitanium: Readonly<Record<string, number>>;
}

export type SimulationEvent = {
  /** The players whose fog of war hid it. They must not be told of it. */
  hiddenFrom?: readonly string[];
} & (
  | {
    type: "weapon-fired";
    tick: number;
    attackerId: string;
    attack: "direct";
    targetId: string;
    target: SimPoint;
    impactTick: number;
  }
  | {
    type: "weapon-fired";
    tick: number;
    attackerId: string;
    attack: "ground";
    target: SimPoint;
  }
  | {
    type: "damage";
    tick: number;
    attackerId: string;
    targetId: string;
    target: "unit" | "building";
    amount: number;
    health: number;
  }
  | {
    type: "unit-died" | "building-died";
    tick: number;
    id: string;
    attackerId: string;
  });

export interface GameSimulation {
  readonly currentTick: number;
  readonly matchResult: MatchResult | undefined;
  dispatch(playerId: string, command: PlayerCommand): DispatchResult;
  createBuilding(building: BuildingState): boolean;
  /** Ends the match for this player. The last player who has not lost wins. */
  surrender(playerId: string): void;
  step(): void;
  snapshot(): readonly UnitState[];
  buildingSnapshot(): readonly BuildingState[];
  depositSnapshot(): readonly TitaniumDepositState[];
  titaniumSnapshot(): Readonly<Record<string, number>>;
  viewOf(playerId: string): PlayerView;
  /** What this player has explored; undefined in a match without fog of war. */
  exploredBy(playerId: string): ExploredRows | undefined;
  drainEvents(): readonly SimulationEvent[];
  drainAcceptedCommands(): readonly AcceptedCommand[];
  dispose(): void;
}

export const toSimPoint = (x: number, z: number): SimPoint => ({
  x: Math.round(x * POSITION_SCALE),
  z: Math.round(z * POSITION_SCALE),
});

const HARVEST_REACH = 1.5 * POSITION_SCALE;
/**
 * How far outside a deposit's or Command Center's footprint a Scout stands to work. Close enough
 * that its mining laser is a short beam, and still clear of the path planner's obstacle margin.
 */
export const HARVEST_APPROACH = 0.3 * POSITION_SCALE;
/** Between two Scouts at one deposit. They lean in toward its centre and so toward each other, and need the room. */
const MINING_GAP = 0.8 * POSITION_SCALE;
const PATH_CLEARANCE = 0.15 * POSITION_SCALE;
/** How far outside its target's footprint a unit without a ranged weapon stands to strike it, and a Scout to build it. */
export const MELEE_REACH = 0.55 * POSITION_SCALE;
const PATH_SAMPLES = 16;
const MAX_ATTACK_SAMPLES = 64;
const ATTACK_RETRY_TICKS = 5;
const ATTACK_STALL_TICKS = 5;
const PRODUCTION_RETRY_TICKS = 10;
const ATTACK_WAIT_TICKS = 20;
/** How far a unit on attack-move looks for a fight: as far as a Turret shoots. */
const ENGAGE_RANGE = 18 * POSITION_SCALE;
/** How far away its enemy may get before it gives up on it. More than a Behemoth's range, so one that shells it is answered. */
const PURSUIT_RANGE = 26 * POSITION_SCALE;
/** An enemy that takes a longer walk than this is behind a mountain, and none of its business. */
const MAX_ENGAGE_ROUTE = 2 * ENGAGE_RANGE;
/** How much farther an enemy may be for each friend already on it, so that a crowd spreads over a crowd. */
const CROWDED_TARGET_COST = 1.5 * POSITION_SCALE;
/** How many enemies a unit looks for a way to before it walks on. */
const MAX_ENGAGE_CANDIDATES = 3;
/** From when a Behemoth on attack-move last checks its aim until its rockets land there, at the most. */
const SHELLING_SECONDS = 1.9;
/**
 * How long a unit on attack-move waits for a way on when others, such as its own Behemoths, fill a
 * pass, and an attacker with something else queued for a way to its target.
 */
const BLOCKED_WAIT_TICKS = 100;
/** Between the edge of a rallied deposit and the units that do not mine it, so that Scouts keep their way in and out. */
const RALLY_CLEARANCE = 5 * POSITION_SCALE;
/** A spot beside the deposit that is a longer walk than this from its front is behind a mountain. */
const MAX_RALLY_DETOUR = 36 * POSITION_SCALE;
const COLLISION_PASSES = 4;
const MAX_COMMAND_HISTORY = 4_096;
/** Far more than anyone plans ahead. Every state carries the queues, so they need an end. */
export const MAX_QUEUED_ORDERS = 32;
/** Buildings beyond this are refused. A tuning choice: navigation has room for a few hundred across all players. */
export const MAX_BUILDINGS_PER_PLAYER = 100;
/**
 * Each player's share, measured in routes of about 20 µs each. An attacker weighs up dozens of them,
 * so a large attack order would otherwise stall its tick. Counting work rather than time keeps
 * matches deterministic.
 */
const PLANNING_COST_PER_TICK = 512;
const POSITION_ROUNDING_TOLERANCE = 2;

type CircularObstacle = Pick<BuildingState, "position" | "radius">;
type DirectAttackTarget = BuildingState | UnitState;
/** A projectile outlives whoever fired it, so it carries what a hit needs to know of them. */
type CombatAttacker = Pick<UnitState, "id" | "ownerId">;

interface PendingGroundImpact {
  impactTick: number;
  attacker: CombatAttacker;
  target: SimPoint;
  radius: number;
  damage: number;
}
interface PendingDirectImpact {
  impactTick: number;
  attacker: CombatAttacker;
  targetId: string;
  target: "unit" | "building";
  damage: number;
}
type RangedFormation = { angle: number; columns: number; size: number };
interface UnitOrderPlan {
  command: MoveCommand | AttackMoveCommand | AttackCommand | AttackGroundCommand;
  units: readonly UnitState[];
  destinations: readonly SimPoint[];
  sharedPaths: readonly (SimPoint[] | undefined)[];
  rangedFormation?: RangedFormation;
}
const isUnitTarget = (target: DirectAttackTarget): target is UnitState => "pushable" in target;
/** Enemies that fight back come first. */
const isArmed = (target: DirectAttackTarget) => isUnitTarget(target)
  ? Boolean(target.attackDamage)
  : Boolean(target.weapon) && target.lifecycle === "active";
const compareIds = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const directMaximumRange = (unit: UnitState, target: DirectAttackTarget) => {
  const targetRadius = isUnitTarget(target) ? target.radius : target.attackRadius ?? target.radius;
  return unit.attackRange
    ? targetRadius + unit.attackRange
    : target.radius + unit.radius + MELEE_REACH;
};
const directApproachRadius = (unit: UnitState, target: DirectAttackTarget) => {
  const maximum = directMaximumRange(unit, target);
  const reach = unit.attackRange || MELEE_REACH;
  return maximum - Math.min(PATH_CLEARANCE, reach / 2);
};
/**
 * Where to head for a target: a moving unit is met at the first point of its route where the
 * attacker can have it in range as it comes by. Heading for where it stands now would leave the
 * attacker a step short of it for as long as it runs.
 */
const meetingPoint = (attacker: UnitState, target: DirectAttackTarget): SimPoint => {
  if (!isUnitTarget(target) || !target.moving) return target.position;
  const range = directMaximumRange(attacker, target);
  const stride = target.speed * SIMULATION_TICK_SECONDS;
  const reach = attacker.speed * SIMULATION_TICK_SECONDS;
  let ticks = 0;
  let from = target.position;
  // How far along the current leg of the route the target is after `ticks`.
  let along = 0;
  for (const waypoint of target.path) {
    const length = distance(from, waypoint);
    for (; along < length; along += stride, ticks += 1) {
      const point = {
        x: Math.round(from.x + (waypoint.x - from.x) * along / length),
        z: Math.round(from.z + (waypoint.z - from.z) * along / length),
      };
      if (distance(attacker.position, point) - range <= reach * ticks) return point;
    }
    along -= length;
    from = waypoint;
  }
  return from;
};
const groundApproachRadius = (unit: UnitState, targetDistance: number) => {
  const minimum = unit.attackMinRange ?? 0;
  const maximum = unit.attackRange ?? 0;
  if (targetDistance < minimum) return minimum + PATH_CLEARANCE;
  if (targetDistance > maximum) return maximum - PATH_CLEARANCE;
  return targetDistance;
};
const reservedPosition = (unit: UnitState) => unit.formationPosition
  ?? (unit.moving ? unit.path.at(-1) ?? unit.target : unit.position);
const rangedFormationFor = (
  units: readonly UnitState[],
  target: SimPoint,
): RangedFormation | undefined => {
  if (units.length < 2) return undefined;
  const center = units.reduce((total, unit) => ({
    x: total.x + unit.position.x / units.length,
    z: total.z + unit.position.z / units.length,
  }), { x: 0, z: 0 });
  return {
    angle: Math.atan2(center.z - target.z, center.x - target.x),
    columns: Math.ceil(Math.sqrt(units.length)),
    size: units.length,
  };
};
const retrySlot = (id: string) => {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (Math.imul(hash, 31) + id.charCodeAt(index)) >>> 0;
  }
  return hash % ATTACK_RETRY_TICKS;
};

const distance = (a: SimPoint, b: SimPoint) => Math.hypot(b.x - a.x, b.z - a.z);

const selectHostileUnit = (
  units: ReadonlyMap<string, UnitState>,
  attacker: Pick<UnitState, "ownerId" | "position">,
  currentTargetId: string | undefined,
  inRange: (unit: UnitState) => boolean,
) => {
  const eligible = (unit: UnitState | undefined): unit is UnitState => Boolean(
    unit && unit.health > 0 && unit.ownerId !== attacker.ownerId && inRange(unit),
  );
  const current = currentTargetId ? units.get(currentTargetId) : undefined;
  if (eligible(current)) return current;
  let nearest: UnitState | undefined;
  let nearestDistance = Infinity;
  for (const unit of units.values()) {
    if (!eligible(unit)) continue;
    const candidateDistance = distance(attacker.position, unit.position);
    if (candidateDistance < nearestDistance
      || (candidateDistance === nearestDistance && nearest && compareIds(unit, nearest) < 0)) {
      nearest = unit;
      nearestDistance = candidateDistance;
    }
  }
  return nearest;
};

const segmentIsClear = (
  start: SimPoint,
  end: SimPoint,
  obstacles: readonly CircularObstacle[],
  unitRadius: number,
) => obstacles.every((obstacle) => {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  const projection = lengthSquared === 0
    ? 0
    : ((obstacle.position.x - start.x) * dx + (obstacle.position.z - start.z) * dz)
      / lengthSquared;
  const t = Math.max(0, Math.min(1, projection));
  const nearestX = start.x + dx * t;
  const nearestZ = start.z + dz * t;
  const safeRadius = obstacle.radius + unitRadius + PATH_CLEARANCE;
  return (nearestX - obstacle.position.x) ** 2 + (nearestZ - obstacle.position.z) ** 2
    >= safeRadius ** 2;
});

const positionIsClear = (
  point: SimPoint,
  obstacles: readonly CircularObstacle[],
  unitRadius: number,
) => obstacles.every((obstacle) => {
  const safeRadius = obstacle.radius + unitRadius + PATH_CLEARANCE;
  return (point.x - obstacle.position.x) ** 2 + (point.z - obstacle.position.z) ** 2
    >= safeRadius ** 2;
});

const nearestWalkablePoint = (
  point: SimPoint,
  obstacles: readonly CircularObstacle[],
  unitRadius: number,
  from: SimPoint = { x: point.x + 1, z: point.z },
) => {
  const result = { ...point };
  for (let pass = 0; pass <= obstacles.length; pass += 1) {
    let changed = false;
    for (const obstacle of obstacles) {
      const safeRadius = obstacle.radius + unitRadius + PATH_CLEARANCE + 2;
      let dx = result.x - obstacle.position.x;
      let dz = result.z - obstacle.position.z;
      let currentDistance = Math.hypot(dx, dz);
      if (currentDistance >= safeRadius) continue;
      if (currentDistance === 0) {
        dx = from.x - obstacle.position.x;
        dz = from.z - obstacle.position.z;
        currentDistance = Math.hypot(dx, dz) || 1;
      }
      result.x = Math.round(obstacle.position.x + dx / currentDistance * safeRadius);
      result.z = Math.round(obstacle.position.z + dz / currentDistance * safeRadius);
      changed = true;
    }
    if (!changed) break;
  }
  return result;
};

const pathLength = (start: SimPoint, path: readonly SimPoint[]) => {
  let total = 0;
  let previous = start;
  for (const point of path) {
    total += distance(previous, point);
    previous = point;
  }
  return total;
};

const routeIsClear = (
  start: SimPoint,
  path: readonly SimPoint[],
  obstacles: readonly CircularObstacle[],
  unitRadius: number,
) => {
  let previous = start;
  for (const point of path) {
    if (!segmentIsClear(previous, point, obstacles, unitRadius)) return false;
    previous = point;
  }
  return true;
};

const formationTargets = (center: SimPoint, units: readonly UnitState[]): SimPoint[] => {
  if (units.length === 1) return [{ ...center }];
  const average = units.reduce(
    (total, unit) => ({
      x: total.x + unit.position.x / units.length,
      z: total.z + unit.position.z / units.length,
    }),
    { x: 0, z: 0 },
  );
  const travelX = center.x - average.x;
  const travelZ = center.z - average.z;
  const travelLength = Math.hypot(travelX, travelZ);
  const forwardX = travelLength ? travelX / travelLength : 0;
  const forwardZ = travelLength ? travelZ / travelLength : 1;
  const lateralX = -forwardZ;
  const lateralZ = forwardX;
  const ordered = [...units].sort((first, second) => {
    const forward = (first.position.x - second.position.x) * forwardX
      + (first.position.z - second.position.z) * forwardZ;
    const lateral = (first.position.x - second.position.x) * lateralX
      + (first.position.z - second.position.z) * lateralZ;
    return forward || lateral || compareIds(first, second);
  });
  const columns = Math.ceil(Math.sqrt(ordered.length));
  const rows = Array.from(
    { length: Math.ceil(ordered.length / columns) },
    (_, index) => ordered.slice(index * columns, (index + 1) * columns)
      .sort((first, second) => {
        const lateral = (first.position.x - second.position.x) * lateralX
          + (first.position.z - second.position.z) * lateralZ;
        const forward = (first.position.x - second.position.x) * forwardX
          + (first.position.z - second.position.z) * forwardZ;
        return lateral || forward || compareIds(first, second);
      }),
  );
  const rowRadii = rows.map((row) => Math.max(...row.map((unit) => unit.radius)));
  const depth = rowRadii.reduce((total, radius) => total + radius * 2, 0)
    + (rows.length - 1) * UNIT_SEPARATION_GAP;
  let z = center.z - depth / 2;
  const targets = new Map<string, SimPoint>();
  for (const [rowIndex, row] of rows.entries()) {
    const rowRadius = rowRadii[rowIndex]!;
    const width = row.reduce((total, unit) => total + unit.radius * 2, 0)
      + (row.length - 1) * UNIT_SEPARATION_GAP;
    let x = center.x - width / 2;
    for (const unit of row) {
      x += unit.radius;
      const localX = x - center.x;
      const localZ = z + rowRadius - center.z;
      targets.set(unit.id, {
        x: Math.round(center.x + localX * lateralX + localZ * forwardX),
        z: Math.round(center.z + localX * lateralZ + localZ * forwardZ),
      });
      x += unit.radius + UNIT_SEPARATION_GAP;
    }
    z += rowRadius * 2 + UNIT_SEPARATION_GAP;
  }
  return units.map((unit) => targets.get(unit.id)!);
};

const formationPaths = (
  target: SimPoint,
  units: readonly UnitState[],
  destinations: readonly SimPoint[],
  obstacles: readonly CircularObstacle[],
  navigation: RecastNavigation,
) => {
  if (!units.length) return [];
  if (navigation.hasTerrain) return units.map(() => undefined);
  const center = units.reduce((total, unit) => ({
    x: total.x + unit.position.x / units.length,
    z: total.z + unit.position.z / units.length,
  }), { x: 0, z: 0 });
  const shared = navigation.plan(center, target, Math.max(...units.map((unit) => unit.radius)));
  if (!shared?.length) return units.map(() => undefined);
  const totalLength = pathLength(center, shared);
  return units.map((unit, index) => {
    const destination = destinations[index]!;
    const startOffset = {
      x: unit.position.x - center.x,
      z: unit.position.z - center.z,
    };
    const endOffset = {
      x: destination.x - target.x,
      z: destination.z - target.z,
    };
    let covered = 0;
    let previousCenter = center;
    let previousUnit = unit.position;
    const path: SimPoint[] = [];
    for (const point of shared) {
      covered += distance(previousCenter, point);
      previousCenter = point;
      const progress = totalLength ? Math.min(1, covered / totalLength) : 1;
      const offset = {
        x: startOffset.x + (endOffset.x - startOffset.x) * progress,
        z: startOffset.z + (endOffset.z - startOffset.z) * progress,
      };
      const candidate = (scale: number) => ({
        x: Math.round(point.x + offset.x * scale),
        z: Math.round(point.z + offset.z * scale),
      });
      let next = candidate(1);
      if (!positionIsClear(next, obstacles, unit.radius)
        || !segmentIsClear(previousUnit, next, obstacles, unit.radius)) {
        if (!positionIsClear(point, obstacles, unit.radius)
          || !segmentIsClear(previousUnit, point, obstacles, unit.radius)) return undefined;
        let clearScale = 0;
        let blockedScale = 1;
        for (let iteration = 0; iteration < 8; iteration += 1) {
          const scale = (clearScale + blockedScale) / 2;
          const scaled = candidate(scale);
          if (positionIsClear(scaled, obstacles, unit.radius)
            && segmentIsClear(previousUnit, scaled, obstacles, unit.radius)) clearScale = scale;
          else blockedScale = scale;
        }
        next = candidate(clearScale);
      }
      if (next.x !== previousUnit.x || next.z !== previousUnit.z) path.push(next);
      previousUnit = next;
    }
    return path;
  });
};

class PathPlanner {
  private readonly nodes: SimPoint[] = [];
  private readonly edges: { index: number; cost: number }[][] = [];
  private initialized = false;

  constructor(
    private readonly obstacles: readonly CircularObstacle[],
    private readonly unitRadius: number,
    private readonly navigation: RecastNavigation,
  ) {}

  private initialize() {
    if (this.initialized) return;
    this.initialized = true;
    for (const obstacle of this.obstacles) {
      const safeRadius = obstacle.radius + this.unitRadius + PATH_CLEARANCE;
      const nodeRadius = safeRadius / Math.cos(Math.PI / PATH_SAMPLES) + 2;
      for (let index = 0; index < PATH_SAMPLES; index += 1) {
        const angle = index / PATH_SAMPLES * Math.PI * 2;
        this.nodes.push({
          x: Math.round(obstacle.position.x + Math.cos(angle) * nodeRadius),
          z: Math.round(obstacle.position.z + Math.sin(angle) * nodeRadius),
        });
      }
    }
    this.edges.push(...this.nodes.map(() => []));
    for (let first = 0; first < this.nodes.length; first += 1) {
      for (let second = first + 1; second < this.nodes.length; second += 1) {
        if (!segmentIsClear(
          this.nodes[first]!,
          this.nodes[second]!,
          this.obstacles,
          this.unitRadius,
        )) continue;
        const cost = distance(this.nodes[first]!, this.nodes[second]!);
        this.edges[first]!.push({ index: second, cost });
        this.edges[second]!.push({ index: first, cost });
      }
    }
  }

  plan(start: SimPoint, goal: SimPoint) {
    const { obstacles, unitRadius } = this;
    const pathStart = nearestWalkablePoint(start, obstacles, unitRadius);
    const pathGoal = nearestWalkablePoint(goal, obstacles, unitRadius, pathStart);
    const escape = pathStart.x === start.x && pathStart.z === start.z ? [] : [pathStart];
    if (pathStart.x === pathGoal.x && pathStart.z === pathGoal.z) return escape;
    if (this.navigation.hasTerrain) {
      const direct = this.navigation.plan(pathStart, pathGoal, unitRadius);
      if (!direct) return undefined;
      if (routeIsClear(pathStart, direct, obstacles, unitRadius)) return [...escape, ...direct];
      if (obstacles.length > MAX_NAVIGATION_OBSTACLES) return undefined;
      const end = direct.at(-1)!;
      const routeAround = (blockers: readonly CircularObstacle[]) => {
        this.navigation.setObstacles(blockers);
        const detour = this.navigation.plan(pathStart, pathGoal, unitRadius);
        if (!detour) return undefined;
        // With more room asked for, the detour can stop short of the goal.
        const last = detour.at(-1);
        if (last?.x !== end.x || last?.z !== end.z) detour.push(end);
        return routeIsClear(pathStart, detour, obstacles, unitRadius) ? [...escape, ...detour] : undefined;
      };
      // The mesh holds buildings and deposits but not units, so a unit in the way needs a detour.
      // Adding units is slow, so they stay for this planner's other routes, and the next planner
      // removes them.
      const detour = routeAround(obstacles);
      if (detour) return detour;
      // Recast also simplifies outlines and may cut the corner of what the mesh does hold, so this
      // widens the obstacles the direct route clipped. Other routes may lead right up to them.
      const clipped = obstacles.filter((obstacle) => !routeIsClear(pathStart, direct, [obstacle], unitRadius));
      if (obstacles.length + clipped.length > MAX_NAVIGATION_OBSTACLES) return undefined;
      const roomier = routeAround([...obstacles, ...clipped.map(({ position, radius }) =>
        ({ position, radius: radius + NAVIGATION_OUTLINE_ERROR * POSITION_SCALE }))]);
      this.navigation.setObstacles(obstacles);
      return roomier;
    }
    if (segmentIsClear(pathStart, pathGoal, obstacles, unitRadius)) {
      return [...escape, pathGoal];
    }
    const navigationPath = this.navigation.plan(pathStart, pathGoal, unitRadius);
    if (!navigationPath) return undefined;
    if (routeIsClear(pathStart, navigationPath, obstacles, unitRadius)) {
      return [...escape, ...navigationPath];
    }
    this.initialize();

    const nodes = [pathStart, pathGoal, ...this.nodes];
    const costs = nodes.map(() => Infinity);
    const previous = nodes.map(() => -1);
    const visited = nodes.map(() => false);
    const startEdges: number[] = [];
    const goalEdges: number[] = [];
    for (let index = 0; index < this.nodes.length; index += 1) {
      const node = this.nodes[index]!;
      if (segmentIsClear(pathStart, node, obstacles, unitRadius)) startEdges.push(index + 2);
      if (segmentIsClear(pathGoal, node, obstacles, unitRadius)) goalEdges.push(index + 2);
    }
    const goalEdgeSet = new Set(goalEdges);
    costs[0] = 0;
    const queue = new MinQueue();
    queue.push(0, distance(pathStart, pathGoal));

    for (let current = queue.pop(); current !== undefined; current = queue.pop()) {
      if (visited[current]) continue;
      if (current === 1) break;
      visited[current] = true;

      const nextNodes = current === 0
        ? startEdges.map((index) => ({ index, cost: distance(pathStart, nodes[index]!) }))
        : [
          ...this.edges[current - 2]!.map((edge) => ({
            index: edge.index + 2,
            cost: edge.cost,
          })),
          ...(goalEdgeSet.has(current)
            ? [{ index: 1, cost: distance(nodes[current]!, pathGoal) }]
            : []),
        ];
      for (const next of nextNodes) {
        if (visited[next.index]) continue;
        const cost = costs[current]! + next.cost;
        if (cost < costs[next.index]!) {
          costs[next.index] = cost;
          previous[next.index] = current;
          queue.push(next.index, cost + distance(nodes[next.index]!, pathGoal));
        }
      }
    }

    if (!Number.isFinite(costs[1])) return undefined;
    const path: SimPoint[] = [];
    for (let index = 1; index > 0; index = previous[index]!) path.unshift({ ...nodes[index]! });
    return [...escape, ...path];
  }
}

const attackSpotIsFree = (
  unit: UnitState,
  point: SimPoint,
  reservations: readonly CircularObstacle[],
) => reservations.every((reserved) => distance(point, reserved.position)
  >= unit.radius + reserved.radius + ATTACK_SEPARATION_GAP - POSITION_ROUNDING_TOLERANCE);

const ringSlotCount = (radius: number, spacing: number) => Math.max(
  1,
  Math.min(MAX_ATTACK_SAMPLES, Math.floor(
    Math.PI / Math.asin(Math.min(1, spacing / (radius * 2))),
  )),
);

const planApproachRing = (
  unit: UnitState,
  target: SimPoint,
  radius: number,
  reservations: readonly CircularObstacle[],
  planner: PathPlanner,
  maximumRange = Infinity,
) => {
  const spacing = unit.radius * 2 + ATTACK_SEPARATION_GAP;
  const samples = ringSlotCount(radius, spacing);
  const angleStep = Math.PI * 2 / samples;
  const approachAngle = Math.atan2(unit.position.z - target.z, unit.position.x - target.x);
  const baseAngle = Math.round(approachAngle / angleStep) * angleStep;
  let shortest: SimPoint[] | undefined;
  let shortestLength = Infinity;
  for (let index = 0; index < samples; index += 1) {
    const offset = index === 0 ? 0 : Math.ceil(index / 2) * (index % 2 ? 1 : -1);
    const angle = baseAngle + offset * angleStep;
    const approach = {
      x: Math.round(target.x + Math.cos(angle) * radius),
      z: Math.round(target.z + Math.sin(angle) * radius),
    };
    if (!attackSpotIsFree(unit, approach, reservations)) continue;
    const path = planner.plan(unit.position, approach);
    if (!path) continue;
    const endpoint = path.at(-1) ?? unit.position;
    if (distance(endpoint, target) > maximumRange
      || !attackSpotIsFree(unit, endpoint, reservations)) continue;
    const length = pathLength(unit.position, path);
    if (length < shortestLength) {
      shortest = path;
      shortestLength = length;
    }
  }
  return shortest;
};

const planAttackRanks = (
  unit: UnitState,
  target: SimPoint,
  outerRadius: number,
  reservations: readonly CircularObstacle[],
  planner: PathPlanner,
  formation: RangedFormation,
) => {
  const spacing = unit.radius * 2 + ATTACK_SEPARATION_GAP;
  let shortest: SimPoint[] | undefined;
  let shortestLength = Infinity;
  for (let row = 0; row * formation.columns < formation.size; row += 1) {
    const radius = outerRadius - row * spacing;
    if (radius <= spacing / 2) break;
    const slots = Math.min(formation.columns, formation.size - row * formation.columns);
    const angleStep = 2 * Math.asin(Math.min(1, spacing / (radius * 2)));
    for (let column = 0; column < slots; column += 1) {
      const angle = formation.angle + (column - (slots - 1) / 2) * angleStep;
      const position = {
        x: Math.round(target.x + Math.cos(angle) * radius),
        z: Math.round(target.z + Math.sin(angle) * radius),
      };
      if (!attackSpotIsFree(unit, position, reservations)) continue;
      const path = planner.plan(unit.position, position);
      if (!path) continue;
      const length = pathLength(unit.position, path);
      if (length < shortestLength) {
        shortest = path;
        shortestLength = length;
      }
    }
  }
  return shortest;
};

const planWaitingRings = (
  unit: UnitState,
  target: SimPoint,
  attackRadius: number,
  reservations: readonly CircularObstacle[],
  planner: PathPlanner,
) => {
  const spacing = unit.radius * 2 + ATTACK_SEPARATION_GAP;
  for (let ring = 1; ring <= 4; ring += 1) {
    const path = planApproachRing(
      unit,
      target,
      attackRadius + spacing * ring,
      reservations,
      planner,
    );
    if (path !== undefined) return path;
  }
  return undefined;
};

class MinQueue {
  private readonly values: { index: number; score: number }[] = [];

  push(index: number, score: number) {
    const value = { index, score };
    this.values.push(value);
    for (let child = this.values.length - 1; child > 0;) {
      const parent = Math.floor((child - 1) / 2);
      if (MinQueue.compare(this.values[parent]!, value) <= 0) break;
      this.values[child] = this.values[parent]!;
      child = parent;
      this.values[child] = value;
    }
  }

  pop() {
    const first = this.values[0];
    const last = this.values.pop();
    if (!first || !last || !this.values.length) return first?.index;
    this.values[0] = last;
    for (let parent = 0;;) {
      const left = parent * 2 + 1;
      const right = left + 1;
      let child = left;
      if (right < this.values.length
        && MinQueue.compare(this.values[right]!, this.values[left]!) < 0) child = right;
      if (child >= this.values.length
        || MinQueue.compare(this.values[parent]!, this.values[child]!) <= 0) break;
      [this.values[parent], this.values[child]] = [this.values[child]!, this.values[parent]!];
      parent = child;
    }
    return first.index;
  }

  private static compare(first: { index: number; score: number }, second: { index: number; score: number }) {
    return first.score - second.score || first.index - second.index;
  }
}

export class LocalUnitSimulation implements GameSimulation {
  private readonly units = new Map<string, UnitState>();
  private readonly buildings = new Map<string, BuildingState>();
  private readonly deposits = new Map<string, TitaniumDepositState>();
  private readonly playerTitanium: Map<string, number>;
  private readonly playerStats = new Map<string, PlayerStats>();
  private readonly ais: readonly SkirmishAi[];
  /** By player id; empty in a match without fog of war. */
  private readonly knowledge = new Map<string, PlayerKnowledge>();
  private readonly commands = new Map<string, DispatchResult>();
  private readonly groundNavigation: RecastNavigation;
  private readonly attackStalls = new Map<string, {
    waypoint: SimPoint;
    bestDistance: number;
    stagnantTicks: number;
  }>();
  private readonly attackWaitingUntil = new Map<string, number>();
  /** When units that find no way on give up. */
  private readonly blockedUntil = new Map<string, number>();
  /** Artillery that has fired on its current target, so it may go on to its next order. */
  private readonly shelled = new Set<string>();
  /** The order each unit still needs a route for, oldest first. Until then it keeps walking its old route. */
  private readonly pendingOrders = new Map<string, UnitOrderPlan>();
  private readonly surrenderedPlayerIds = new Set<string>();
  private readonly pendingDirectImpacts: PendingDirectImpact[] = [];
  private readonly pendingGroundImpacts: PendingGroundImpact[] = [];
  private events: SimulationEvent[] = [];
  private acceptedCommands: AcceptedCommand[] = [];
  private tick = 0;
  private buildingSequence = 0;
  private productionSequence = 0;
  private unitSequence = 0;
  private readonly eliminationPlayerIds: readonly string[];
  private result?: MatchResult;

  constructor(
    units: readonly UnitState[],
    buildings: readonly BuildingState[] = [],
    private readonly terrain?: ConstructionTerrain,
    options: SimulationOptions = {},
  ) {
    this.eliminationPlayerIds = [...new Set(options.commandCenterElimination ?? [])];
    this.playerTitanium = new Map(Object.entries(options.startingTitanium ?? {}));
    this.ais = (options.aiPlayerIds ?? []).map((playerId) => new SkirmishAi(playerId));
    this.groundNavigation = new RecastNavigation(terrain, options.navigationTiles);
    for (const deposit of options.titaniumDeposits ?? []) {
      this.deposits.set(deposit.id, structuredClone(deposit));
    }
    for (const unit of units) this.units.set(unit.id, structuredClone(unit));
    for (const building of buildings) {
      const authoritative = structuredClone(building);
      this.initializeBuilding(authoritative);
      this.buildings.set(building.id, authoritative);
    }
    if (options.fogOfWar) {
      for (const { ownerId } of [...units, ...buildings]) {
        if (!this.knowledge.has(ownerId)) this.knowledge.set(ownerId, new PlayerKnowledge(ownerId));
      }
      this.updateKnowledge();
    }
    this.setNavigationObstacles(this.pathingBuildings());
    // A size's navigation mesh takes seconds to build on a real map, so the sizes a Command Center
    // can train are built now rather than when the first one leaves it.
    const trained = terrain && buildings.some((building) => building.kind === "command-center")
      ? Object.values(UNIT_DEFINITIONS).map((definition) => definition.radius * POSITION_SCALE)
      : [];
    this.groundNavigation.prepare([...units.map((unit) => unit.radius), ...trained]);
  }

  get currentTick() {
    return this.tick;
  }

  get matchResult() {
    return this.result;
  }

  createBuilding(building: BuildingState) {
    if (this.result || this.buildings.has(building.id) || !this.hasObstacleRoom
      || building.health <= 0
      || building.health > building.maxHealth
      || building.radius <= 0
      || building.constructionProgress < 0
      || building.constructionProgress > 1
      || (building.lifecycle === "active" && building.constructionProgress !== 1)
      || (building.lifecycle === "constructing" && building.constructionProgress === 1)) {
      return false;
    }
    const authoritative = structuredClone(building);
    this.initializeBuilding(authoritative);
    this.buildings.set(building.id, authoritative);
    this.setNavigationObstacles(this.pathingBuildings());
    return true;
  }

  private initializeBuilding(building: BuildingState) {
    const weapon = BUILDING_DEFINITIONS[building.kind]?.weapon;
    if (weapon) {
      building.weapon ??= {
        range: Math.round(weapon.range * POSITION_SCALE),
        damage: weapon.damage,
        intervalTicks: Math.round(weapon.intervalSeconds / SIMULATION_TICK_SECONDS),
        cooldownTicks: 0,
        facing: building.rotation - Math.PI / 2,
      };
      building.weapon.facing ??= building.rotation - Math.PI / 2;
    }
    if (building.kind === "command-center") {
      building.productionQueue ??= [];
      building.rallyPoint ??= this.initialRallyPoint(building);
    }
  }

  /** In front of the Command Center. If ore stands there, or too close for a flag beside it, that ore. */
  private initialRallyPoint({ position, radius, rotation }: BuildingState): RallyPoint {
    const point = defaultRallyPoint(position, radius, rotation, this.terrain?.size);
    const deposit = [...this.deposits.values()].find((deposit) =>
      distance(deposit.position, point) < deposit.radius + 1.5 * POSITION_SCALE);
    return deposit ? { ...deposit.position, depositId: deposit.id } : point;
  }

  private titaniumOf(playerId: string) {
    return this.playerTitanium.get(playerId) ?? 0;
  }

  private addTitanium(playerId: string, amount: number) {
    this.playerTitanium.set(playerId, this.titaniumOf(playerId) + amount);
  }

  private statsOf(playerId: string) {
    let stats = this.playerStats.get(playerId);
    if (!stats) {
      stats = { titaniumMined: 0, unitsTrained: 0, unitsLost: 0, enemyUnitsDestroyed: 0 };
      this.playerStats.set(playerId, stats);
    }
    return stats;
  }

  private startConstruction(playerId: string, command: BuildCommand) {
    if (!this.seesSite(playerId, command.kind, command.target)) return false;
    const builders = this.commandedBuilders(playerId, command);
    const buildings = this.pathingBuildings();
    const owned = buildings.filter((building) => building.ownerId === playerId);
    if (owned.length >= MAX_BUILDINGS_PER_PLAYER) return false;
    if (!builders.length || !Number.isFinite(command.rotation) || !constructionPlacementIsValid(
      this.terrain,
      command.kind,
      command.target,
      buildings,
      [...this.units.values()],
      [...this.deposits.values()],
    )) return false;

    let sequence = this.buildingSequence + 1;
    while (this.buildings.has(`${playerId}-building-${sequence}`)) sequence += 1;
    const id = `${playerId}-building-${sequence}`;
    const definition = BUILDING_DEFINITIONS[command.kind];
    if (this.titaniumOf(playerId) < definition.titaniumCost) return false;
    const site: BuildingState = {
      id,
      kind: command.kind,
      lifecycle: "constructing",
      constructionProgress: 0,
      ownerId: playerId,
      position: { ...command.target },
      rotation: command.rotation,
      radius: Math.round(definition.radius * POSITION_SCALE),
      attackRadius: Math.round(definition.attackRadius * POSITION_SCALE),
      health: 1,
      maxHealth: definition.maxHealth,
    };
    if (!this.createBuilding(site)) return false;
    if (!this.assignConstruction(builders, this.buildings.get(id)!, command.queue)) {
      this.buildings.delete(id);
      this.setNavigationObstacles(this.pathingBuildings());
      return false;
    }
    this.buildingSequence = sequence;
    this.addTitanium(playerId, -definition.titaniumCost);
    return true;
  }

  private resumeConstruction(playerId: string, command: ResumeConstructionCommand) {
    const site = this.buildings.get(command.buildingId);
    if (!site || site.ownerId !== playerId || site.health <= 0
      || site.lifecycle !== "constructing") return false;
    return this.assignConstruction(this.commandedBuilders(playerId, command), site, command.queue);
  }

  private commandedBuilders(playerId: string, command: BuildCommand | ResumeConstructionCommand) {
    return this.commandedUnits(playerId, command).filter((unit) => unit.kind === "scout-drone");
  }

  /** The living units of the player's that this order is for, each once. */
  private commandedUnits(playerId: string, { unitIds, queue }: { unitIds: readonly string[]; queue?: boolean }) {
    return [...new Set(unitIds)].flatMap((id) => {
      const unit = this.units.get(id);
      return unit?.ownerId === playerId && unit.health > 0
        && (!queue || (unit.queuedOrders?.length ?? 0) < MAX_QUEUED_ORDERS) ? [unit] : [];
    });
  }

  /** Appends an order to each unit's queue. Those with nothing to do start on it at once. */
  private enqueue(units: readonly UnitState[], orderFor: (index: number) => QueuedOrder) {
    for (const [index, unit] of units.entries()) (unit.queuedOrders ??= []).push(orderFor(index));
    for (const unit of units) this.startNextOrder(unit);
    return units.length > 0;
  }

  /** Puts an idle unit on its next order, past those that can no longer be carried out. */
  private startNextOrder(unit: UnitState) {
    while (unit.order === "idle" && !this.pendingOrders.has(unit.id)) {
      const next = unit.queuedOrders?.shift();
      if (!unit.queuedOrders?.length) unit.queuedOrders = undefined;
      if (!next) return;
      if (next.type === "gather") {
        const deposit = this.deposits.get(next.depositId);
        if (deposit) this.startHarvesting(unit, deposit);
      } else if (next.type === "build") {
        const site = this.buildings.get(next.buildingId);
        const path = site?.lifecycle === "constructing" && this.planConstructionPath(unit, site);
        if (path) this.sendToBuild(unit, site, path);
      } else {
        const command = this.withoutHindsight(unit.ownerId, { ...next, unitIds: [unit.id] });
        this.giveOrder(command, [unit], "slot" in next ? [next.slot] : []);
      }
    }
  }

  private queueTraining(playerId: string, command: TrainCommand) {
    if (!Object.hasOwn(UNIT_DEFINITIONS, command.kind)) return false;
    const commandCenter = this.buildings.get(command.buildingId);
    if (!commandCenter || commandCenter.ownerId !== playerId
      || commandCenter.kind !== "command-center" || commandCenter.lifecycle !== "active"
      || commandCenter.health <= 0) return false;
    const queue = commandCenter.productionQueue ??= [];
    if (trainingBlocker(command.kind, queue, this.titaniumOf(playerId))) return false;
    const existingIds = new Set([...this.buildings.values()].flatMap((building) =>
      building.productionQueue?.map((item) => item.id) ?? []));
    let sequence = this.productionSequence + 1;
    while (existingIds.has(`${playerId}-training-${sequence}`)) sequence += 1;
    enqueueTraining(queue, `${playerId}-training-${sequence}`, command.kind);
    this.addTitanium(playerId, -UNIT_DEFINITIONS[command.kind].titaniumCost);
    this.productionSequence = sequence;
    return true;
  }

  private cancelTraining(playerId: string, command: CancelTrainingCommand) {
    const commandCenter = this.buildings.get(command.buildingId);
    if (!commandCenter || commandCenter.ownerId !== playerId
      || commandCenter.kind !== "command-center" || commandCenter.lifecycle !== "active"
      || commandCenter.health <= 0 || !commandCenter.productionQueue) return false;
    const cancelled = cancelTraining(commandCenter.productionQueue, command.itemId);
    if (cancelled) this.addTitanium(playerId, UNIT_DEFINITIONS[cancelled.kind].titaniumCost);
    return Boolean(cancelled);
  }

  private setRallyPoint(playerId: string, command: SetRallyPointCommand) {
    const commandCenter = this.buildings.get(command.buildingId);
    if (!commandCenter || commandCenter.ownerId !== playerId
      || commandCenter.kind !== "command-center" || commandCenter.lifecycle !== "active"
      || commandCenter.health <= 0) return false;
    const { target } = command;
    if ("depositId" in target) {
      const deposit = this.foundDeposit(playerId, target.depositId);
      if (!deposit) return false;
      commandCenter.rallyPoint = { ...deposit.position, depositId: deposit.id };
      return true;
    }
    if (!Number.isFinite(target.x) || !Number.isFinite(target.z)) return false;
    if (this.terrain) {
      const halfSize = this.terrain.size * POSITION_SCALE / 2;
      if (Math.abs(target.x) > halfSize || Math.abs(target.z) > halfSize) return false;
    }
    commandCenter.rallyPoint = { x: target.x, z: target.z };
    return true;
  }

  /** Sends each drone that can reach the site to build it, now or after its other orders; false when none can. */
  private assignConstruction(builders: readonly UnitState[], site: BuildingState, queue = false) {
    const able = builders.flatMap((builder) => {
      const path = this.planConstructionPath(builder, site);
      if (!path) return [];
      if (!queue) {
        builder.queuedOrders = undefined;
        this.sendToBuild(builder, site, path);
      }
      return [builder];
    });
    return queue ? this.enqueue(able, () => ({ type: "build", buildingId: site.id })) : able.length > 0;
  }

  private sendToBuild(builder: UnitState, site: BuildingState, path: SimPoint[]) {
    this.pendingOrders.delete(builder.id);
    builder.harvest = undefined;
    builder.destination = undefined;
    builder.path = path;
    builder.order = "build";
    builder.attackTargetId = undefined;
    builder.attackGroundTarget = undefined;
    builder.constructionTargetId = site.id;
    builder.formationPosition = { ...(path.at(-1) ?? builder.position) };
    builder.moving = path.length > 0;
    builder.attacking = false;
    builder.target = path[0] ? { ...path[0] } : { ...site.position };
  }

  private planConstructionPath(builder: UnitState, site: BuildingState) {
    if (distance(builder.position, site.position) <= directMaximumRange(builder, site)) return [];
    // Each drone keeps its spot on the site's edge, so drones sent together spread around it
    // instead of the last one pushing against the others forever.
    const reservations = [...this.units.values()].flatMap((other) =>
      other.id !== builder.id && other.health > 0 && other.order === "build"
        && other.constructionTargetId === site.id
        ? [{ position: reservedPosition(other), radius: other.radius + UNIT_SEPARATION_GAP - ATTACK_SEPARATION_GAP }]
        : []);
    return planApproachRing(
      builder,
      site.position,
      directApproachRadius(builder, site),
      reservations,
      this.createPathPlanner(builder),
      // Recast can project a requested edge point outside construction reach.
      // Reject that endpoint instead of repeatedly walking to the same unusable spot.
      directMaximumRange(builder, site) + POSITION_ROUNDING_TOLERANCE,
    );
  }

  private startGathering(playerId: string, command: GatherCommand) {
    const deposit = this.foundDeposit(playerId, command.depositId);
    if (!deposit) return false;
    const scouts = this.commandedUnits(playerId, command).filter((unit) => unit.kind === "scout-drone"
      && (deposit.amount > 0 || (unit.cargoTitanium ?? 0) > 0)).sort(compareIds);
    if (command.queue) return this.enqueue(scouts, () => ({ type: "gather", depositId: deposit.id }));
    for (const scout of scouts) this.stop(scout);
    for (const scout of scouts) this.startHarvesting(scout, deposit);
    return scouts.length > 0;
  }

  private startHarvesting(scout: UnitState, deposit: TitaniumDepositState) {
    if (this.planningBudgetSpent) {
      this.assignHarvestRoute(scout, {
        phase: scout.cargoTitanium ? "waiting-dropoff" : "waiting-deposit", depositId: deposit.id,
      });
    } else if (scout.cargoTitanium) this.routeToDropoff(scout, deposit);
    else this.routeToDeposit(scout, deposit);
  }

  private harvestApproach(unit: UnitState, target: CircularObstacle, planner: PathPlanner, gap = UNIT_SEPARATION_GAP) {
    const reservations = [...this.units.values()].flatMap((other) => {
      if (other.id === unit.id || other.health <= 0 || !other.harvest) return [];
      return [{
        position: reservedPosition(other),
        radius: other.radius + gap - ATTACK_SEPARATION_GAP,
      }];
    });
    return planApproachRing(
      unit,
      target.position,
      target.radius + unit.radius + HARVEST_APPROACH,
      reservations,
      planner,
      target.radius + unit.radius + HARVEST_REACH,
    );
  }

  private assignHarvestRoute(unit: UnitState, harvest: HarvestState, path: SimPoint[] = []) {
    unit.order = "gather";
    unit.harvest = harvest;
    unit.path = path;
    unit.moving = path.length > 0;
    unit.attacking = false;
    unit.formationPosition = { ...(path.at(-1) ?? unit.position) };
    unit.target = { ...(path[0] ?? unit.position) };
  }

  private routeToDeposit(unit: UnitState, deposit: TitaniumDepositState) {
    if (!deposit.amount) {
      if (unit.cargoTitanium) this.routeToDropoff(unit, deposit);
      else this.finishOrder(unit);
      return;
    }
    const path = this.harvestApproach(unit, deposit, this.createPathPlanner(unit), MINING_GAP);
    this.assignHarvestRoute(unit, path ? {
      phase: "to-deposit",
      depositId: deposit.id,
      workPosition: { ...(path.at(-1) ?? unit.position) },
    } : { phase: "waiting-deposit", depositId: deposit.id }, path);
  }

  private isDropoffFor(building: BuildingState | undefined, unit: UnitState) {
    return building?.kind === "command-center" && building.lifecycle === "active"
      && building.health > 0 && building.ownerId === unit.ownerId;
  }

  private routeToDropoff(unit: UnitState, deposit: TitaniumDepositState) {
    const planner = this.createPathPlanner(unit);
    let nearest: { building: BuildingState; path: SimPoint[]; distance: number } | undefined;
    for (const building of [...this.buildings.values()].sort(compareIds)) {
      if (!this.isDropoffFor(building, unit)) continue;
      const path = this.harvestApproach(unit, building, planner);
      if (!path) continue;
      const length = pathLength(unit.position, path);
      if (!nearest || length < nearest.distance) nearest = { building, path, distance: length };
    }
    this.assignHarvestRoute(unit, nearest ? {
      phase: "to-dropoff",
      depositId: deposit.id,
      dropoffId: nearest.building.id,
      workPosition: { ...(nearest.path.at(-1) ?? unit.position) },
    } : { phase: "waiting-dropoff", depositId: deposit.id }, nearest?.path);
  }

  private stepHarvesting(unit: UnitState) {
    const harvest = unit.harvest;
    if (unit.order !== "gather" || !harvest) return;
    const deposit = this.deposits.get(harvest.depositId);
    if (!deposit) {
      this.finishOrder(unit);
      return;
    }
    if (harvest.phase === "waiting-deposit" || harvest.phase === "waiting-dropoff") {
      // Stagger expensive path retries while a building is unfinished or an approach is blocked.
      // Scouts are few, so they need not wait for a large attack to leave some of the budget.
      if (this.tick % ATTACK_RETRY_TICKS !== retrySlot(unit.id)) return;
      if (harvest.phase === "waiting-dropoff") this.routeToDropoff(unit, deposit);
      else this.routeToDeposit(unit, deposit);
      // With something else to do it does not wait any longer.
      if (unit.queuedOrders && unit.harvest?.phase === harvest.phase) this.finishOrder(unit);
      return;
    }
    const dropoff = harvest.phase === "to-dropoff"
      ? this.buildings.get(harvest.dropoffId) : undefined;
    if (harvest.phase === "to-dropoff" && !this.isDropoffFor(dropoff, unit)) {
      this.routeToDropoff(unit, deposit);
      return;
    }
    if (harvest.phase !== "to-dropoff" && !deposit.amount) {
      if (unit.cargoTitanium) this.routeToDropoff(unit, deposit);
      else this.finishOrder(unit);
      return;
    }
    if (unit.moving) {
      // New construction can cross an existing route; never march a loaded Scout through it.
      if (!routeIsClear(unit.position, unit.path, this.pathingObstacles(new Set([unit.id])), unit.radius)) {
        if (harvest.phase === "to-dropoff") this.routeToDropoff(unit, deposit);
        else this.routeToDeposit(unit, deposit);
      }
      return;
    }
    if (dropoff) {
      if (distance(unit.position, dropoff.position) > dropoff.radius + unit.radius + HARVEST_REACH) {
        this.routeToDropoff(unit, deposit);
        return;
      }
      const delivered = unit.cargoTitanium ?? 0;
      this.addTitanium(unit.ownerId, delivered);
      this.statsOf(unit.ownerId).titaniumMined += delivered;
      unit.cargoTitanium = 0;
      // Mining has no end of its own, so a queued order follows the load that was under way.
      if (unit.queuedOrders) this.finishOrder(unit);
      else this.routeToDeposit(unit, deposit);
      return;
    }
    if (distance(unit.position, deposit.position) > deposit.radius + unit.radius + HARVEST_REACH) {
      this.routeToDeposit(unit, deposit);
      return;
    }
    unit.harvest = {
      phase: "extracting", depositId: deposit.id, workPosition: { ...unit.position },
    };
    unit.target = { ...deposit.position };
    if (this.tick % EXTRACTION_INTERVAL_TICKS !== 0) return;
    const cargo = unit.cargoTitanium ?? 0;
    const extracted = Math.min(TITANIUM_PER_EXTRACTION, SCOUT_TITANIUM_CAPACITY - cargo, deposit.amount);
    deposit.amount -= extracted;
    unit.cargoTitanium = cargo + extracted;
    if (unit.cargoTitanium >= SCOUT_TITANIUM_CAPACITY || !deposit.amount) {
      this.routeToDropoff(unit, deposit);
    }
  }

  dispose() {
    this.groundNavigation.destroy();
  }

  dispatch(playerId: string, submitted: PlayerCommand): DispatchResult {
    const command = this.withoutHindsight(playerId, submitted);
    const key = command.commandId && `${playerId}:${command.commandId}`;
    const previous = key ? this.commands.get(key) : undefined;
    if (previous) return { ...previous, duplicate: true };

    const finish = (accepted: boolean): DispatchResult => {
      const result = {
        commandId: command.commandId,
        playerId,
        serverTick: this.tick,
        accepted,
        duplicate: false,
      };
      if (key) {
        this.commands.set(key, result);
        if (this.commands.size > MAX_COMMAND_HISTORY) {
          this.commands.delete(this.commands.keys().next().value!);
        }
      }
      if (accepted) {
        this.acceptedCommands.push({
          playerId,
          serverTick: this.tick,
          command: structuredClone(command),
        });
      }
      return result;
    };
    if (this.result || this.surrenderedPlayerIds.has(playerId)) return finish(false);
    this.planFor(playerId);
    const attackTarget = command.type === "attack" ? this.directTarget(command.targetId) : undefined;
    if (command.type === "gather") {
      return finish(this.startGathering(playerId, command));
    }
    if (command.type === "build") {
      return finish(this.startConstruction(playerId, command));
    }
    if (command.type === "resume-construction") {
      return finish(this.resumeConstruction(playerId, command));
    }
    if (command.type === "train") {
      return finish(this.queueTraining(playerId, command));
    }
    if (command.type === "cancel-training") {
      return finish(this.cancelTraining(playerId, command));
    }
    if (command.type === "set-rally-point") {
      return finish(this.setRallyPoint(playerId, command));
    }
    if (command.type === "attack" && (!attackTarget || attackTarget.health === 0
      || attackTarget.ownerId === playerId || !this.knows(playerId, attackTarget))) return finish(false);

    const ownedUnits = this.commandedUnits(playerId, command);
    const units = command.type === "attack-ground"
      ? ownedUnits.filter((unit) => unit.attackGroundRadius)
      : command.type === "attack-move"
        ? ownedUnits.filter((unit) => unit.attackDamage)
        : ownedUnits;
    if (command.type === "stop") {
      for (const unit of units) this.stop(unit);
      return finish(units.length > 0);
    }
    if (command.queue) return finish(this.enqueueOrder(command, units));
    for (const unit of units) unit.queuedOrders = undefined;
    this.giveOrder(command, units);
    return finish(units.length > 0);
  }

  private enqueueOrder(command: UnitOrderPlan["command"], units: readonly UnitState[]) {
    switch (command.type) {
      case "move":
      case "attack-move":
      case "attack": {
        const target = command.type === "attack" ? this.directTarget(command.targetId)!.position : command.target;
        // They line up as they will come from where their other orders take them, not from where they are.
        const slots = formationTargets(target, units.map((unit) => {
          const last = unit.queuedOrders?.filter((order) => "slot" in order).at(-1);
          return { ...unit, position: last?.slot ?? reservedPosition(unit) };
        }));
        return this.enqueue(units, (index) => command.type === "attack"
          ? { type: command.type, targetId: command.targetId, slot: slots[index]! }
          : { type: command.type, target: { ...target }, slot: slots[index]! });
      }
      case "attack-ground":
        return this.enqueue(units, () => ({ type: "attack-ground", target: { ...command.target } }));
    }
  }

  /** Replaces what these units are doing, but not what they have queued. */
  private giveOrder(
    command: UnitOrderPlan["command"],
    units: readonly UnitState[],
    destinations = "target" in command && command.type !== "attack-ground" ? formationTargets(command.target, units) : [],
  ) {
    const attackTarget = command.type === "attack" ? this.directTarget(command.targetId) : undefined;
    const commandedIds = new Set(units.map((unit) => unit.id));
    const buildings = this.pathingBuildings();
    this.setNavigationObstacles(buildings);
    const obstacles = this.pathingObstacles(commandedIds, buildings);
    const marches = command.type === "move" || command.type === "attack-move";
    const sharedNavigation = units.length > 0 && units.every((unit) =>
      UNIT_DEFINITIONS[unit.kind].movement === UNIT_DEFINITIONS[units[0]!.kind].movement
    ) ? this.groundNavigation : undefined;
    const sharedPaths = marches
      && sharedNavigation
      ? formationPaths(command.target, units, destinations, obstacles, sharedNavigation)
      : [];
    const rangedFormation = attackTarget && !isUnitTarget(attackTarget)
      ? rangedFormationFor(units.filter((unit) => unit.attackRange), attackTarget.position)
      : undefined;
    const order: UnitOrderPlan = { command, units, destinations, sharedPaths, rangedFormation };
    for (const unit of units) {
      unit.harvest = undefined;
      // Deleting first moves the unit to the back of the queue.
      this.pendingOrders.delete(unit.id);
      this.pendingOrders.set(unit.id, order);
      this.attackStalls.delete(unit.id);
      this.attackWaitingUntil.delete(unit.id);
      this.blockedUntil.delete(unit.id);
      this.shelled.delete(unit.id);
      unit.order = "idle";
      unit.attackTargetId = undefined;
      unit.attackGroundTarget = undefined;
      unit.attackMoveTarget = undefined;
      unit.destination = undefined;
      unit.constructionTargetId = undefined;
      unit.formationPosition = undefined;
    }
    this.routeOrder(order);
  }

  /** Counts the planning from here on against this player's budget. */
  private planFor(playerId: string) {
    if (this.groundNavigation.payer === playerId) return;
    // The last player's detours left obstacles behind, and removing them is still theirs to pay for.
    this.setNavigationObstacles(this.pathingBuildings());
    this.groundNavigation.payer = playerId;
  }

  private get planningBudgetSpent() {
    return this.groundNavigation.planningCost >= PLANNING_COST_PER_TICK;
  }

  /** Routes the units still waiting on this order until their player's budget is spent. */
  private routeOrder(order: UnitOrderPlan) {
    const { command, units, destinations, sharedPaths, rangedFormation } = order;
    const marches = command.type === "move" || command.type === "attack-move";
    const attackTarget = command.type === "attack" ? this.directTarget(command.targetId) : undefined;
    const buildings = this.pathingBuildings();
    this.setNavigationObstacles(buildings);
    const obstacles = this.pathingObstacles(new Set(units.map((unit) => unit.id)), buildings);
    const planners = new Map<string, PathPlanner>();
    const plannerFor = (unit: UnitState) => {
      const navigation = this.groundNavigation;
      const key = `${UNIT_DEFINITIONS[unit.kind].movement}:${unit.radius}`;
      let planner = planners.get(key);
      if (!planner) {
        planner = new PathPlanner(obstacles, unit.radius, navigation);
        planners.set(key, planner);
      }
      return planner;
    };
    const advancing: UnitState[] = [];
    for (const [index, unit] of units.entries()) {
      if (this.pendingOrders.get(unit.id) !== order) continue;
      if (!sharedPaths[index] && this.planningBudgetSpent) {
        unit.attacking = false;
        continue;
      }
      this.pendingOrders.delete(unit.id);
      if (command.type === "attack" && !(attackTarget?.health && this.knows(unit.ownerId, attackTarget))) {
        if (!this.attackMemory(unit, command.targetId)) this.finishOrder(unit);
        continue;
      }
      let waiting = false;
      let destination = marches
        ? destinations[index]
        : undefined;
      let path = marches
        ? sharedPaths[index] ?? plannerFor(unit).plan(unit.position, destination!)
        : command.type === "attack"
          ? this.planAttackPath(
              unit,
              attackTarget!,
              plannerFor(unit),
              units.length > 1,
              unit.attackRange ? rangedFormation : undefined,
            )
          : this.planAttackGroundPath(unit, command.target, plannerFor(unit), units.length > 1);
      if (!path && marches) {
        destination = command.target;
        path = plannerFor(unit).plan(unit.position, destination);
      }
      if (!path && command.type === "attack") {
        path = this.planDirectWaitingPath(unit, attackTarget!, plannerFor(unit));
        waiting = path !== undefined;
      } else if (!path && command.type === "attack-ground") {
        path = this.planGroundWaitingPath(unit, command.target, plannerFor(unit));
        waiting = path !== undefined;
      }

      // A new command always supersedes the previous one, even when no route exists.
      if (!path) {
        if (command.type === "attack" || command.type === "attack-ground") {
          unit.path = [];
          unit.order = command.type;
          unit.attackTargetId = command.type === "attack" ? command.targetId : undefined;
          unit.attackGroundTarget = command.type === "attack-ground"
            ? { ...command.target }
            : undefined;
          unit.moving = false;
          unit.attacking = false;
          unit.formationPosition = { ...unit.position };
          unit.target = command.type === "attack"
            ? { ...attackTarget!.position }
            : { ...command.target };
          continue;
        }
        unit.path = [];
        unit.order = "idle";
        unit.attackTargetId = undefined;
        unit.attackGroundTarget = undefined;
        unit.formationPosition = undefined;
        unit.moving = false;
        unit.attacking = false;
        unit.target = { ...unit.position };
        continue;
      }

      unit.path = path;
      // A unit already standing there has arrived.
      unit.order = command.type === "move" && !path.length ? "idle" : command.type;
      unit.destination = marches && path.length ? { ...command.target } : undefined;
      unit.attackTargetId = command.type === "attack" ? command.targetId : undefined;
      unit.attackGroundTarget = command.type === "attack-ground" ? { ...command.target } : undefined;
      unit.attackMoveTarget = command.type === "attack-move" ? { ...destination! } : undefined;
      unit.formationPosition = command.type === "attack" || command.type === "attack-ground"
        ? { ...(path.at(-1) ?? unit.position) }
        : undefined;
      unit.moving = path.length > 0;
      unit.attacking = (command.type === "attack" || command.type === "attack-ground")
        && !unit.moving && !waiting;
      unit.target = unit.moving
        ? { ...path[0] }
        : marches
          ? { ...destination! }
          : command.type === "attack"
            ? { ...attackTarget!.position }
            : { ...command.target };
      if (command.type === "attack-move") advancing.push(unit);
    }
    // At once, or a player who repeats the order in a fight keeps pulling the units out of it.
    for (const unit of advancing) {
      if (this.planningBudgetSpent) break;
      this.engage(unit);
    }
  }

  surrender(playerId: string) {
    if (this.result || !this.eliminationPlayerIds.includes(playerId)) return;
    this.surrenderedPlayerIds.add(playerId);
    for (const unit of this.units.values()) {
      if (unit.ownerId === playerId && unit.health > 0) this.stop(unit);
    }
    this.resolveCommandCenterElimination();
  }

  step() {
    if (this.result) return;
    this.tick += 1;
    this.groundNavigation.resetCosts();
    for (const order of new Set(this.pendingOrders.values())) {
      this.planFor(order.units[0]!.ownerId);
      this.routeOrder(order);
    }
    if (this.tick % AI_THINK_TICKS === 0) {
      for (const ai of this.ais) {
        this.planFor(ai.playerId);
        ai.think(this.viewFor(ai.playerId));
      }
    }
    this.resolveDirectImpacts();
    this.resolveGroundImpacts();
    this.stepProduction();
    this.stepBuildingWeapons();
    for (const unit of [...this.units.values()].sort(compareIds)) {
      if (unit.health <= 0) continue;
      this.planFor(unit.ownerId);
      if (unit.attackCooldownTicks > 0) unit.attackCooldownTicks -= 1;
      this.updateStationaryGuard(unit);
      this.stepHarvesting(unit);
      this.stepAttackMove(unit);
      if (unit.moving) {
        let remaining = Math.round(unit.speed * SIMULATION_TICK_SECONDS);

        while (remaining > 0 && unit.path.length) {
          const waypoint = unit.path[0];
          const dx = waypoint.x - unit.position.x;
          const dz = waypoint.z - unit.position.z;
          const waypointDistance = Math.hypot(dx, dz);
          if (waypointDistance <= remaining) {
            unit.position = { ...waypoint };
            unit.path.shift();
            remaining -= Math.round(waypointDistance);
            if (unit.path[0]) unit.target = { ...unit.path[0] };
            continue;
          }
          unit.position.x += Math.round(dx / waypointDistance * remaining);
          unit.position.z += Math.round(dz / waypointDistance * remaining);
          remaining = 0;
        }

        if (!unit.path.length) {
          unit.moving = false;
          if (unit.order === "move") {
            unit.order = "idle";
            unit.destination = undefined;
          }
          if (unit.order === "attack-move" && !this.engage(unit)) this.finishOrder(unit);
          unit.attacking = unit.order === "attack" || unit.order === "attack-ground";
          const directTarget = unit.attackTargetId && this.directTarget(unit.attackTargetId);
          if (directTarget && this.knows(unit.ownerId, directTarget)) unit.target = { ...directTarget.position };
          else if (unit.attackGroundTarget) unit.target = { ...unit.attackGroundTarget };
        }
      }
      this.turnTowardTarget(unit);
      this.stepConstruction(unit);
      this.stepDirectAttack(unit);
      this.stepAttackGround(unit);
      this.startNextOrder(unit);
    }
    this.stepConstructionSites();
    this.resolveUnitCollisions();
    this.updateAttackStalls();
    this.updateKnowledge();
    this.resolveCommandCenterElimination();
  }

  /** The player cannot know that a building they remember is gone, so its attackers go there and find out. */
  private withoutHindsight<T extends PlayerCommand>(playerId: string, order: T): T | AttackMoveCommand {
    if (order.type !== "attack" || this.directTarget(order.targetId)) return order;
    const { commandId, unitIds, queue } = order;
    const memory = this.knowledge.get(playerId)?.memoryOf(order.targetId);
    return memory ? { type: "attack-move", commandId, unitIds, queue, target: { ...memory.position } } : order;
  }

  /** The same for a unit whose target was destroyed unseen while it was on its way. */
  private attackMemory(unit: UnitState, targetId?: string) {
    const memory = targetId && !this.directTarget(targetId) && this.knowledge.get(unit.ownerId)?.memoryOf(targetId);
    if (memory) this.searchAt(unit, memory.position);
    return Boolean(memory);
  }

  /** Sends a unit, and all that attack the same target, to where their player last saw it, ready to fight. */
  private searchAt(unit: UnitState, position: SimPoint) {
    const group = [unit, ...[...this.units.values()].filter((other) => other.id !== unit.id
      && other.ownerId === unit.ownerId && other.order === "attack" && !other.attackMoveTarget
      && other.attackTargetId === unit.attackTargetId)];
    // Each has a spot of its own, or they would push each other off the same one forever.
    const spots = formationTargets(position, group);
    for (const [index, member] of group.entries()) {
      member.attackMoveTarget = spots[index]!;
      member.destination = { ...position };
      this.advance(member);
      if (member.attackMoveTarget && !member.moving && !this.planningBudgetSpent) {
        // Its own spot lies in rock.
        member.attackMoveTarget = { ...position };
        this.advance(member);
      }
    }
  }

  private updateKnowledge() {
    for (const knowledge of this.knowledge.values()) {
      knowledge.update(this.tick, this.units, this.buildings, this.deposits);
    }
  }

  /** Whether the player has this entity in view. */
  private sees(playerId: string, entity: DirectAttackTarget) {
    return this.knowledge.get(playerId)?.sees(entity) ?? true;
  }

  /** Whether the player can give an order against it: a building they remember will do, a unit must be in view. */
  private knows(playerId: string, target: DirectAttackTarget) {
    return this.sees(playerId, target) || Boolean(this.knowledge.get(playerId)?.memoryOf(target.id));
  }

  private seesSite(playerId: string, kind: BuildingKind, position: SimPoint) {
    const radius = (BUILDING_DEFINITIONS[kind]?.radius ?? 0) * POSITION_SCALE;
    return this.knowledge.get(playerId)?.fog.seesAll(position, radius) ?? true;
  }

  private foundDeposit(playerId: string, depositId: string) {
    const deposit = this.deposits.get(depositId);
    return deposit && (this.knowledge.get(playerId)?.hasFound(deposit) ?? true) ? deposit : undefined;
  }

  /** Records what happened to or by `subject`, and which players' fog hid that. */
  private report(event: SimulationEvent, subject: DirectAttackTarget) {
    const hiddenFrom = [...this.knowledge.keys()].filter((playerId) => !this.sees(playerId, subject));
    this.events.push(hiddenFrom.length ? { ...event, hiddenFrom } : event);
  }

  private reportShot(event: SimulationEvent, shooter: DirectAttackTarget, target: DirectAttackTarget | SimPoint) {
    for (const knowledge of this.knowledge.values()) knowledge.noticeShot(shooter.id, target);
    this.report(event, shooter);
  }

  /** What an AI player sees and does; its orders go through `dispatch` like anyone's. */
  private viewFor(playerId: string): SkirmishView {
    const knowledge = this.knowledge.get(playerId);
    const deposits = [...this.deposits.values()].sort(compareIds);
    return {
      tick: this.tick,
      mapSize: (this.terrain?.size ?? MAP_SIZE) * POSITION_SCALE,
      units: [...this.units.values()].filter((unit) => this.sees(playerId, unit)).sort(compareIds),
      buildings: (knowledge?.knownBuildings(this.buildings) ?? [...this.buildings.values()]).sort(compareIds),
      deposits: knowledge
        ? deposits.filter((deposit) => knowledge.hasFound(deposit)).map((deposit) => knowledge.knownDeposit(deposit))
        : deposits,
      sees: (position) => knowledge?.fog.sees(position) ?? true,
      titanium: () => this.titaniumOf(playerId),
      order: (command) => this.dispatch(playerId, command).accepted,
      canBuild: (kind, position) => this.seesSite(playerId, kind, position) && constructionPlacementIsValid(
        this.terrain, kind, position,
        [...this.buildings.values()], [...this.units.values()], [...this.deposits.values()],
      ),
      route: (from, to) => {
        const buildings = this.pathingBuildings();
        this.setNavigationObstacles(buildings);
        return new PathPlanner(
          [...buildings, ...this.deposits.values()],
          UNIT_DEFINITIONS.behemoth.radius * POSITION_SCALE,
          this.groundNavigation,
        ).plan(from, to);
      },
    };
  }

  snapshot() {
    return [...this.units.values()].map((unit) => structuredClone(unit));
  }

  buildingSnapshot() {
    return [...this.buildings.values()].map((building) => structuredClone(building));
  }

  depositSnapshot() {
    return [...this.deposits.values()].sort(compareIds).map((deposit) => structuredClone(deposit));
  }

  titaniumSnapshot(): Readonly<Record<string, number>> {
    return Object.fromEntries([...this.playerTitanium].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  }

  viewOf(playerId: string): PlayerView {
    const knowledge = this.knowledge.get(playerId);
    if (!knowledge || this.result) {
      return {
        units: this.snapshot(),
        buildings: this.buildingSnapshot(),
        titaniumDeposits: this.depositSnapshot(),
        playerTitanium: this.titaniumSnapshot(),
      };
    }
    return {
      units: [...this.units.values()].filter((unit) => knowledge.sees(unit)).map((unit) => structuredClone(unit)),
      buildings: knowledge.knownBuildings(this.buildings).map((building) => structuredClone(building)),
      titaniumDeposits: this.depositSnapshot().map((deposit) => knowledge.knownDeposit(deposit)),
      playerTitanium: { [playerId]: this.titaniumOf(playerId) },
    };
  }

  exploredBy(playerId: string) {
    return this.knowledge.get(playerId)?.fog.exploredRows();
  }

  drainEvents() {
    const events = this.events;
    this.events = [];
    return events;
  }

  drainAcceptedCommands() {
    const commands = this.acceptedCommands;
    this.acceptedCommands = [];
    return commands;
  }

  stateHash() {
    const state = JSON.stringify({
      tick: this.tick,
      units: [...this.units.values()].sort(compareIds),
      buildings: [...this.buildings.values()].sort(compareIds),
      deposits: this.depositSnapshot(),
      playerTitanium: this.titaniumSnapshot(),
      pendingDirectImpacts: this.pendingDirectImpacts,
      pendingGroundImpacts: this.pendingGroundImpacts,
      buildingSequence: this.buildingSequence,
      productionSequence: this.productionSequence,
      unitSequence: this.unitSequence,
      pendingOrders: [...this.pendingOrders.keys()],
      eliminationPlayerIds: this.eliminationPlayerIds,
      surrenderedPlayerIds: [...this.surrenderedPlayerIds],
      playerStats: [...this.playerStats].sort(([a], [b]) => a < b ? -1 : 1),
      ais: this.ais.map((ai) => ai.state),
      knowledge: [...this.knowledge.values()].map((knowledge) => knowledge.state),
      matchResult: this.result,
    });
    let hash = 0x811c9dc5;
    for (let index = 0; index < state.length; index += 1) {
      hash ^= state.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  private stepProduction() {
    for (const commandCenter of [...this.buildings.values()].sort(compareIds)) {
      const queue = commandCenter.productionQueue;
      if (commandCenter.kind !== "command-center" || commandCenter.lifecycle !== "active"
        || commandCenter.health <= 0 || !queue) continue;
      const held = queue[0] && queue[0].progressTicks === queue[0].totalTicks;
      const item = advanceTraining(queue);
      if (!item) continue;
      this.planFor(commandCenter.ownerId);
      // A blocked exit or rally point costs hundreds of routes to look at, so only once a second.
      if (held && (this.tick % PRODUCTION_RETRY_TICKS !== retrySlot(commandCenter.id)
        || this.planningBudgetSpent)) continue;
      const unit = this.createTrainedUnit(commandCenter, item.kind);
      if (!unit) continue;
      queue.shift();
      this.statsOf(commandCenter.ownerId).unitsTrained += 1;
    }
  }

  private resolveCommandCenterElimination() {
    const players = this.eliminationPlayerIds;
    if (!players.length || this.result) return;
    const commandCenterOwners = new Set([...this.buildings.values()].flatMap((building) =>
      building.kind === "command-center" && building.health > 0 ? [building.ownerId] : []));
    const survivingPlayerIds = players.filter((playerId) => commandCenterOwners.has(playerId)
      && !this.surrenderedPlayerIds.has(playerId));
    if (survivingPlayerIds.length > 1) return;
    const defeatedPlayerIds = players.filter((playerId) => !survivingPlayerIds.includes(playerId));
    this.result = {
      ...(survivingPlayerIds[0] ? { winnerId: survivingPlayerIds[0] } : {}),
      defeatedPlayerIds,
      resolvedTick: this.tick,
      stats: Object.fromEntries(players.map((playerId) => [playerId, this.statsOf(playerId)])),
    };
    for (const unit of this.units.values()) {
      if (unit.health > 0) this.stop(unit);
    }
    for (const building of this.buildings.values()) {
      if (building.weapon) building.weapon.targetId = undefined;
    }
    this.pendingDirectImpacts.length = 0;
    this.pendingGroundImpacts.length = 0;
    // The match is over, so there is nothing left to hide.
    for (const { fog } of this.knowledge.values()) fog.lift();
  }

  private stepBuildingWeapons() {
    for (const building of [...this.buildings.values()].sort(compareIds)) {
      const weapon = building.weapon;
      const weaponDefinition = BUILDING_DEFINITIONS[building.kind]?.weapon;
      if (weapon?.cooldownTicks && weapon.cooldownTicks > 0) {
        weapon.cooldownTicks -= 1;
      }
      if (building.lifecycle !== "active" || building.health <= 0
        || !weapon || !weaponDefinition) {
        if (weapon) weapon.targetId = undefined;
        continue;
      }
      const target = selectHostileUnit(
        this.units,
        building,
        weapon.targetId,
        (unit) => distance(building.position, unit.position) <= weapon.range + unit.radius,
      );
      weapon.targetId = target?.id;
      if (!target) continue;
      const desiredFacing = Math.atan2(
        target.position.x - building.position.x,
        target.position.z - building.position.z,
      );
      const difference = Math.atan2(
        Math.sin(desiredFacing - weapon.facing),
        Math.cos(desiredFacing - weapon.facing),
      );
      const turnRatio = 1 - Math.exp(
        -SIMULATION_TICK_SECONDS * weaponDefinition.turnResponsiveness,
      );
      const remainingTurn = difference * (1 - turnRatio);
      weapon.facing = Math.atan2(
        Math.sin(weapon.facing + difference * turnRatio),
        Math.cos(weapon.facing + difference * turnRatio),
      );
      if (weapon.cooldownTicks || Math.abs(remainingTurn) > ATTACK_FACING_TOLERANCE) continue;
      const impactTick = this.tick + directProjectileImpactDelayTicks(
        distance(building.position, target.position) / POSITION_SCALE,
        SIMULATION_TICK_SECONDS,
      );
      this.reportShot({
        type: "weapon-fired",
        tick: this.tick,
        attackerId: building.id,
        attack: "direct",
        targetId: target.id,
        target: { ...target.position },
        impactTick,
      }, building, target);
      this.pendingDirectImpacts.push({
        impactTick,
        attacker: { id: building.id, ownerId: building.ownerId },
        targetId: target.id,
        target: "unit",
        damage: weapon.damage,
      });
      weapon.cooldownTicks = weapon.intervalTicks;
    }
  }

  /** Now and then a unit on attack-move looks for a fight, or for a better one, and walks on when there is none. */
  private stepAttackMove(unit: UnitState) {
    // Artillery plans nothing to check its aim, and must not shell on while a friend runs into it.
    if (!unit.attackMoveTarget || this.tick % ATTACK_RETRY_TICKS !== retrySlot(unit.id)
      || this.planningBudgetSpent && !unit.attackGroundRadius) return;
    if (this.engage(unit)) {
      this.blockedUntil.delete(unit.id);
      return;
    }
    if (unit.order !== "attack-move" || !unit.moving) this.advance(unit);
  }

  /** Walks on to where the attack-move leads. */
  private advance(unit: UnitState) {
    const destination = unit.attackMoveTarget!;
    this.halt(unit);
    unit.order = "attack-move";
    // It stands for a moment, and `stepAttackMove` sends it off.
    if (this.planningBudgetSpent) return;
    const path = this.createPathPlanner(unit).plan(unit.position, destination);
    if (!path) {
      // `stepAttackMove` tries again, but not for good: that would use up the player's planning.
      if (!this.blockedTooLong(unit)) return;
    }
    if (!path?.length) {
      this.finishOrder(unit);
      return;
    }
    this.blockedUntil.delete(unit.id);
    unit.path = path;
    unit.moving = true;
    unit.target = { ...path[0]! };
  }

  /** Whether a unit that finds no way on has been trying for long enough. */
  private blockedTooLong(unit: UnitState) {
    const giveUp = this.blockedUntil.get(unit.id) ?? this.tick + BLOCKED_WAIT_TICKS;
    this.blockedUntil.set(unit.id, giveUp);
    return this.tick >= giveUp;
  }

  /** An attack that finds no way to its target keeps trying, unless something else is queued. */
  private awaitWay(attacker: UnitState) {
    if (!attacker.queuedOrders || attacker.attackMoveTarget) return;
    // While its own side strikes the target, only the places round it are taken, and one may come free.
    if (attacker.attackTargetId && [...this.units.values()].some((other) => other.attacking
      && other.ownerId === attacker.ownerId && other.attackTargetId === attacker.attackTargetId)) {
      this.blockedUntil.delete(attacker.id);
    } else if (this.blockedTooLong(attacker)) this.finishOrder(attacker);
  }

  /** Fights an enemy near a unit on attack-move; false when there is none for it to fight. */
  private engage(unit: UnitState) {
    if (unit.attackGroundRadius) return this.shellNearby(unit);
    const target = this.nearbyTarget(unit);
    if (!target) return false;
    if (unit.order === "attack" && unit.attackTargetId === target.id) return true;
    this.halt(unit);
    unit.order = "attack";
    unit.attackTargetId = target.id;
    // `stepDirectAttack` closes in from here if it is out of reach.
    unit.attacking = true;
    unit.target = { ...target.position };
    return true;
  }

  private hostilesNear(unit: UnitState, within: (target: DirectAttackTarget) => boolean) {
    return [...this.units.values(), ...this.buildings.values()].filter((target) =>
      target.ownerId !== unit.ownerId && target.health > 0 && within(target) && this.sees(unit.ownerId, target));
  }

  private nearbyTarget(unit: UnitState): DirectAttackTarget | undefined {
    const current = unit.order === "attack" && unit.attackTargetId
      ? this.directTarget(unit.attackTargetId) : undefined;
    const attackers = new Map<string, number>();
    for (const friend of this.units.values()) {
      if (friend.id === unit.id || friend.ownerId !== unit.ownerId || !friend.attackTargetId) continue;
      attackers.set(friend.attackTargetId, (attackers.get(friend.attackTargetId) ?? 0) + 1);
    }
    const candidates = this.hostilesNear(unit, (target) => distance(unit.position, target.position)
      <= target.radius + (target === current ? PURSUIT_RANGE : ENGAGE_RANGE))
      .map((target) => ({
        target,
        armed: isArmed(target),
        cost: distance(unit.position, target.position) - target.radius
          + CROWDED_TARGET_COST * ((attackers.get(target.id) ?? 0) - Number(target === current)),
      }))
      .sort((first, second) => Number(second.armed) - Number(first.armed)
        || first.cost - second.cost || compareIds(first.target, second.target));
    // A blow in progress is not broken off for an enemy that is merely closer.
    if (current && unit.attacking) {
      const kept = candidates.find(({ target }) => target === current);
      if (kept && kept.armed === candidates[0]!.armed) return current;
    }
    let planner: PathPlanner | undefined;
    return candidates.slice(0, MAX_ENGAGE_CANDIDATES).find(({ target }) => {
      if (target === current && unit.moving
        || distance(unit.position, target.position) <= directMaximumRange(unit, target)) return true;
      planner ??= this.createPathPlanner(unit);
      const route = planner.plan(unit.position, target.position);
      return route && pathLength(unit.position, route) <= MAX_ENGAGE_ROUTE;
    })?.target;
  }

  /**
   * Artillery stands and shells what is in range, but never where its blast would catch a friend:
   * it waits until the ones in the way are done. It cannot hit what is too close, so it ignores that.
   */
  private shellNearby(unit: UnitState) {
    const hostiles = this.hostilesNear(unit, ({ position }) => {
      const away = distance(unit.position, position);
      return away >= (unit.attackMinRange ?? 0) && away <= (unit.attackRange ?? 0);
    });
    if (!hostiles.length) return false;
    const blast = unit.attackGroundRadius! + POSITION_SCALE;
    // One on the move may turn on an enemy, and one with an enemy to reach is about to move.
    const staysPut = (friend: UnitState) => {
      const target = friend.attackTargetId === undefined ? undefined : this.directTarget(friend.attackTargetId);
      return !friend.moving
        && (!target || distance(friend.position, target.position) <= directMaximumRange(friend, target));
    };
    const friends: CircularObstacle[] = [
      ...[...this.units.values()].filter(({ ownerId }) => ownerId === unit.ownerId).map((friend) => (
        { position: friend.position, radius: friend.radius + (staysPut(friend) ? 0 : friend.speed * SHELLING_SECONDS) }
      )),
      ...[...this.buildings.values()].filter(({ ownerId }) => ownerId === unit.ownerId),
    ];
    const isSafe = (aim: SimPoint) => friends.every(({ position, radius }) => distance(position, aim) > blast + radius);
    const aimed = unit.attackGroundTarget;
    const keepsAim = aimed && isSafe(aimed)
      && hostiles.some(({ position }) => distance(position, aimed) <= unit.attackGroundRadius! / 2);
    const aim = keepsAim ? aimed : hostiles.filter(({ position }) => isSafe(position)).sort((first, second) =>
      Number(isArmed(second)) - Number(isArmed(first))
      || distance(unit.position, first.position) - distance(unit.position, second.position)
      || compareIds(first, second))[0]?.position;
    this.halt(unit);
    unit.order = aim ? "attack-ground" : "attack-move";
    unit.attackGroundTarget = aim && { ...aim };
    unit.attacking = Boolean(aim);
    unit.target = { ...(aim ?? unit.position) };
    return true;
  }

  private updateStationaryGuard(guard: UnitState) {
    if (guard.guardMode !== "hold-position" || !guard.attackDamage) return;
    const target = selectHostileUnit(
      this.units,
      guard,
      guard.attackTargetId,
      (unit) => distance(guard.position, unit.position) <= directMaximumRange(guard, unit),
    );
    guard.path = [];
    guard.moving = false;
    guard.formationPosition = undefined;
    guard.attackTargetId = target?.id;
    guard.attacking = Boolean(target);
    guard.order = target ? "attack" : "idle";
    guard.target = target ? { ...target.position } : { ...guard.position };
  }

  private createTrainedUnit(commandCenter: BuildingState, kind: UnitKind) {
    const rallyPoint = commandCenter.rallyPoint;
    const facing = rallyPoint
      ? Math.atan2(rallyPoint.x - commandCenter.position.x, rallyPoint.z - commandCenter.position.z)
      : commandCenter.rotation;
    let sequence = this.unitSequence + 1;
    while (this.units.has(`${commandCenter.ownerId}-${kind}-${sequence}`)) sequence += 1;
    const id = `${commandCenter.ownerId}-${kind}-${sequence}`;
    const unit = createTrainedUnitState({
      id,
      kind,
      ownerId: commandCenter.ownerId,
      position: commandCenter.position,
      facing,
    });
    if (!unit.pushable && !this.hasObstacleRoom) return undefined;
    const deposit = rallyPoint?.depositId === undefined ? undefined : this.deposits.get(rallyPoint.depositId);
    // Nobody has work at an exhausted deposit, so Scouts too wait beside it.
    const mines = kind === "scout-drone" && Boolean(deposit?.amount);
    const goal = deposit && !mines ? this.standClearOf(deposit, commandCenter, unit) : rallyPoint;
    // Some ore is out of reach for a wide unit. It then stays here, or it would hold up the queue.
    const exit = this.findProductionExit(commandCenter, unit, goal, facing)
      ?? (deposit && this.findProductionExit(commandCenter, unit, undefined, facing));
    if (!exit) return undefined;
    unit.position = exit.position;
    unit.target = exit.path[0] ? { ...exit.path[0] } : { ...exit.position };
    if (exit.path.length) {
      unit.path = exit.path;
      unit.order = "move";
      unit.moving = true;
    }
    this.units.set(id, unit);
    this.unitSequence = sequence;
    if (deposit && mines) this.routeToDeposit(unit, deposit);
    return unit;
  }

  /** A spot beside a rallied deposit, off the line its Scouts haul along, if there is one. */
  private standClearOf(deposit: TitaniumDepositState, commandCenter: BuildingState, unit: UnitState) {
    const obstacles = [...this.pathingBuildings(), ...this.deposits.values()];
    const haul = Math.atan2(
      commandCenter.position.z - deposit.position.z,
      commandCenter.position.x - deposit.position.x,
    );
    const around = (angle: number) => {
      const reach = deposit.radius + unit.radius + RALLY_CLEARANCE;
      return {
        x: Math.round(deposit.position.x + Math.cos(haul + angle) * reach),
        z: Math.round(deposit.position.z + Math.sin(haul + angle) * reach),
      };
    };
    const planner = this.createPathPlanner(unit);
    for (const quarters of [1, -1, 1.5, -1.5, 2]) {
      const spot = around(quarters * Math.PI / 2);
      if (!positionIsClear(spot, obstacles, unit.radius)) continue;
      const route = planner.plan(around(0), spot);
      const end = route?.at(-1);
      // A spot in the rock is moved to the nearest open ground, which may be up on a plateau.
      if (end && distance(end, spot) < unit.radius && pathLength(around(0), route!) < MAX_RALLY_DETOUR) return spot;
    }
    return undefined;
  }

  private findProductionExit(
    commandCenter: BuildingState,
    unit: UnitState,
    rallyPoint: SimPoint | undefined,
    facing: number,
  ) {
    const spacing = unit.radius * 2 + UNIT_SEPARATION_GAP;
    const blockers: CircularObstacle[] = [
      ...this.deposits.values(),
      ...[...this.units.values()].filter((other) => other.health > 0),
      ...[...this.buildings.values()].filter((building) =>
        building.id !== commandCenter.id && building.health > 0),
    ];
    const planner = this.createPathPlanner(unit);
    for (let ring = 0; ring < 4; ring += 1) {
      const spawnDistance = commandCenter.radius + unit.radius + UNIT_SEPARATION_GAP
        + ring * spacing;
      for (let index = 0; index < 32; index += 1) {
        const offset = index === 0 ? 0 : Math.ceil(index / 2) * (index % 2 ? 1 : -1);
        const angle = facing + offset * Math.PI * 2 / 32;
        const position = {
          x: Math.round(commandCenter.position.x + Math.sin(angle) * spawnDistance),
          z: Math.round(commandCenter.position.z + Math.cos(angle) * spawnDistance),
        };
        const exitStartDistance = commandCenter.radius + unit.radius + PATH_CLEARANCE;
        const exitStart = {
          x: Math.round(commandCenter.position.x + Math.sin(angle) * exitStartDistance),
          z: Math.round(commandCenter.position.z + Math.cos(angle) * exitStartDistance),
        };
        if (this.terrain) {
          const halfSize = this.terrain.size * POSITION_SCALE / 2;
          if (Math.abs(position.x) + unit.radius > halfSize
            || Math.abs(position.z) + unit.radius > halfSize) continue;
        }
        if (!segmentIsClear(exitStart, position, blockers, unit.radius)) continue;
        unit.position = position;
        if (!this.groundNavigation.plan(exitStart, position, unit.radius)) continue;
        if (!this.groundNavigation.plan(position, position, unit.radius)) continue;
        const path = rallyPoint ? planner.plan(position, rallyPoint) : [];
        if (!path) continue;
        return { position, path };
      }
    }
    return undefined;
  }

  private pathingBuildings() {
    return [...this.buildings.values()]
      .filter((building) => building.health !== 0)
      .sort(compareIds);
  }

  private pathingObstacles(
    excludedIds: ReadonlySet<string>,
    buildings = this.pathingBuildings(),
  ) {
    return [
      ...buildings,
      ...this.deposits.values(),
      ...[...this.units.values()]
        .filter((unit) => unit.health > 0 && !unit.pushable && !excludedIds.has(unit.id))
        .sort(compareIds),
    ];
  }

  private directTarget(id: string) {
    return this.units.get(id) ?? this.buildings.get(id);
  }

  private rangedAttackFormation(unit: UnitState, target: DirectAttackTarget) {
    if (!unit.attackRange || isUnitTarget(target)) return undefined;
    return rangedFormationFor(
      [...this.units.values()].filter((other) => other.health > 0
        && other.ownerId === unit.ownerId && other.attackRange
        && other.order === "attack" && other.attackTargetId === target.id),
      target.position,
    );
  }

  private planAttackPath(
    unit: UnitState,
    target: DirectAttackTarget,
    planner: PathPlanner,
    formUp = false,
    rangedFormation?: RangedFormation,
  ) {
    const maximumRange = directMaximumRange(unit, target);
    const approachRadius = directApproachRadius(unit, target);
    const targetDistance = distance(unit.position, target.position);
    const assignedPosition = unit.formationPosition;
    if (!isUnitTarget(target) && assignedPosition
      && distance(assignedPosition, target.position) <= maximumRange + PATH_CLEARANCE) {
      if (targetDistance <= maximumRange) return [];
      const assignedPath = planner.plan(unit.position, assignedPosition);
      if (assignedPath) return assignedPath;
    }
    const reservations = isUnitTarget(target)
      ? []
      : [...this.units.values()].flatMap((other) => {
          if (other.id === unit.id || other.health <= 0 || other.order !== "attack"
            || other.attackTargetId !== target.id) return [];
          const position = reservedPosition(other);
          if (distance(position, target.position)
            > directMaximumRange(other, target) + PATH_CLEARANCE) return [];
          return [{
            position,
            radius: other.radius,
          }];
        });
    if ((!formUp || unit.attackRange) && targetDistance <= maximumRange
      && attackSpotIsFree(unit, unit.position, reservations)) return [];
    if (unit.attackRange && rangedFormation && !isUnitTarget(target)) {
      const path = planAttackRanks(
        unit,
        target.position,
        approachRadius,
        reservations,
        planner,
        rangedFormation,
      );
      if (path !== undefined) return path;
    }
    if (!unit.attackRange && reservations.length >= ringSlotCount(
      approachRadius,
      unit.radius * 2 + ATTACK_SEPARATION_GAP,
    )) return undefined;
    // Recast can end a route a few millimetres short of a building, where a melee unit never strikes.
    // A unit is not held to that: it moves on by the time its attacker is there.
    return planApproachRing(unit, meetingPoint(unit, target), approachRadius, reservations, planner,
      isUnitTarget(target) ? Infinity : maximumRange);
  }

  private planAttackGroundPath(
    unit: UnitState,
    target: SimPoint,
    planner: PathPlanner,
    formUp = false,
  ) {
    const minRange = unit.attackMinRange ?? 0;
    const maxRange = unit.attackRange ?? 0;
    const targetDistance = distance(unit.position, target);
    const approachRange = groundApproachRadius(unit, targetDistance);
    const assignedPosition = unit.formationPosition;
    if (assignedPosition) {
      const assignedDistance = distance(assignedPosition, target);
      if (assignedDistance >= minRange - PATH_CLEARANCE
        && assignedDistance <= maxRange + PATH_CLEARANCE) {
        if (targetDistance >= minRange && targetDistance <= maxRange) return [];
        const assignedPath = planner.plan(unit.position, assignedPosition);
        if (assignedPath) return assignedPath;
      }
    }
    const reservations = [...this.units.values()].flatMap((other) => {
      const otherTarget = other.attackGroundTarget;
      if (other.id === unit.id || other.health <= 0 || other.order !== "attack-ground"
        || !otherTarget || otherTarget.x !== target.x || otherTarget.z !== target.z) return [];
      const position = reservedPosition(other);
      const reservedDistance = distance(position, target);
      if (reservedDistance < (other.attackMinRange ?? 0) - PATH_CLEARANCE
        || reservedDistance > (other.attackRange ?? 0) + PATH_CLEARANCE) return [];
      return [{
        position,
        radius: other.radius,
      }];
    });
    if ((!formUp || unit.attackRange) && targetDistance >= minRange && targetDistance <= maxRange
      && attackSpotIsFree(unit, unit.position, reservations)) {
      return [];
    }
    return planApproachRing(unit, target, approachRange, reservations, planner);
  }

  private planDirectWaitingPath(
    unit: UnitState,
    target: DirectAttackTarget,
    planner: PathPlanner,
  ) {
    if (isUnitTarget(target)) return undefined;
    const reservations = [...this.units.values()].flatMap((other) => {
      if (other.id === unit.id || other.health <= 0 || other.order !== "attack"
        || other.attackTargetId !== target.id) return [];
      return [{ position: reservedPosition(other), radius: other.radius }];
    });
    return planWaitingRings(
      unit,
      target.position,
      directApproachRadius(unit, target),
      reservations,
      planner,
    );
  }

  private planGroundWaitingPath(unit: UnitState, target: SimPoint, planner: PathPlanner) {
    const reservations = [...this.units.values()].flatMap((other) => {
      const otherTarget = other.attackGroundTarget;
      if (other.id === unit.id || other.health <= 0 || other.order !== "attack-ground"
        || !otherTarget || otherTarget.x !== target.x || otherTarget.z !== target.z) return [];
      return [{ position: reservedPosition(other), radius: other.radius }];
    });
    return planWaitingRings(
      unit,
      target,
      groundApproachRadius(unit, distance(unit.position, target)),
      reservations,
      planner,
    );
  }

  private stepDirectAttack(attacker: UnitState) {
    if (attacker.order !== "attack") return;
    const target = attacker.attackTargetId && this.directTarget(attacker.attackTargetId);
    const lost = target && !this.knows(attacker.ownerId, target);
    if (lost && !attacker.attackMoveTarget) {
      this.searchAt(attacker, target.position);
      return;
    }
    if (!target || lost || target.health === 0 || target.ownerId === attacker.ownerId) {
      if (!attacker.attackMoveTarget) {
        if (!this.attackMemory(attacker, attacker.attackTargetId)) this.finishOrder(attacker);
      } else if (this.engage(attacker)) this.stepDirectAttack(attacker);
      else this.advance(attacker);
      return;
    }
    const waitingUntil = this.attackWaitingUntil.get(attacker.id);
    if (waitingUntil && this.tick < waitingUntil) {
      if (!attacker.moving) {
        attacker.attacking = false;
        attacker.target = { ...target.position };
        return;
      }
    } else if (waitingUntil) {
      this.attackWaitingUntil.delete(attacker.id);
    }
    const range = directMaximumRange(attacker, target);
    const assignedSlotIsInRange = attacker.formationPosition
      && distance(attacker.formationPosition, target.position) <= range;
    const arrivalRange = range + (!attacker.attackRange && assignedSlotIsInRange
      ? UNIT_SEPARATION_GAP + POSITION_ROUNDING_TOLERANCE
      : 0);
    if (attacker.moving) {
      if (isUnitTarget(target) && distance(attacker.position, target.position) <= arrivalRange) {
        attacker.path = [];
        attacker.moving = false;
        attacker.attacking = true;
        attacker.target = { ...target.position };
      } else {
        const adjusts = this.tick % ATTACK_RETRY_TICKS === retrySlot(attacker.id) && !this.planningBudgetSpent;
        const slot = attacker.formationPosition;
        if (adjusts && isUnitTarget(target)
          && !(slot && distance(slot, meetingPoint(attacker, target)) <= range)) {
          // The target has turned away from where this route meets it.
          const path = this.planAttackPath(attacker, target, this.createPathPlanner(attacker));
          if (path?.length) this.followAttackPath(attacker, target, path);
        } else if (adjusts && attacker.formationPosition) {
          const blockers = [...this.units.values()].filter((unit) => unit.id !== attacker.id
            && unit.health > 0 && unit.pushable && !unit.moving
            && !routeIsClear(attacker.position, attacker.path, [unit], attacker.radius));
          if (blockers.length) {
            const path = this.createPathPlanner(attacker, blockers)
              .plan(attacker.position, attacker.formationPosition);
            if (path?.length) attacker.path = path;
          }
        }
        this.faceApproach(attacker, target);
        return;
      }
    }
    if (!attacker.attacking) {
      if (this.tick % ATTACK_RETRY_TICKS !== retrySlot(attacker.id) || this.planningBudgetSpent) return;
      const planner = this.createPathPlanner(attacker);
      const path = this.planAttackPath(
        attacker,
        target,
        planner,
        false,
        this.rangedAttackFormation(attacker, target),
      );
      if (!path) return this.awaitWay(attacker);
      this.blockedUntil.delete(attacker.id);
      if (path.length) {
        this.followAttackPath(attacker, target, path);
        return;
      }
      attacker.attacking = true;
      attacker.target = { ...target.position };
    }
    if (distance(attacker.position, target.position) > arrivalRange) {
      if (this.planningBudgetSpent) return;
      const planner = this.createPathPlanner(attacker);
      const path = this.planAttackPath(
        attacker,
        target,
        planner,
        false,
        this.rangedAttackFormation(attacker, target),
      );
      if (!path) {
        attacker.path = [];
        attacker.moving = false;
        attacker.attacking = false;
        attacker.target = { ...target.position };
        return;
      }
      if (path.length) this.followAttackPath(attacker, target, path);
      return;
    }
    if (attacker.attackCooldownTicks > 0 || !this.isFacingTarget(attacker)) return;
    if (!attacker.attackDamage) return;
    const projectile = Boolean(attacker.attackRange);
    const impactTick = projectile
      ? this.tick + directProjectileImpactDelayTicks(
          distance(attacker.position, target.position) / POSITION_SCALE,
          SIMULATION_TICK_SECONDS,
        )
      : this.tick;
    this.reportShot({
      type: "weapon-fired",
      tick: this.tick,
      attackerId: attacker.id,
      attack: "direct",
      targetId: target.id,
      target: { ...target.position },
      impactTick,
    }, attacker, target);
    if (projectile) {
      this.pendingDirectImpacts.push({
        impactTick,
        attacker: { id: attacker.id, ownerId: attacker.ownerId },
        targetId: target.id,
        target: isUnitTarget(target) ? "unit" : "building",
        damage: attacker.attackDamage,
      });
    } else if (isUnitTarget(target)) this.damageUnit(attacker, target, attacker.attackDamage);
    else this.damageBuilding(attacker, target, attacker.attackDamage);
    attacker.attackCooldownTicks = attacker.attackIntervalTicks ?? 10;
  }

  private followAttackPath(attacker: UnitState, target: DirectAttackTarget, path: SimPoint[]) {
    attacker.path = path;
    attacker.formationPosition = { ...path.at(-1)! };
    attacker.moving = true;
    attacker.attacking = false;
    this.faceApproach(attacker, target);
  }

  /**
   * An attacker looks where it runs, and at a unit for the last steps to it: a fleeing target is
   * in reach for a tick at a time, too short to stop and turn before striking.
   */
  private faceApproach(attacker: UnitState, target: DirectAttackTarget) {
    const lastSteps = isUnitTarget(target) && attacker.path.length === 1
      && distance(attacker.position, target.position)
        <= directMaximumRange(attacker, target) + 2 * attacker.speed * SIMULATION_TICK_SECONDS;
    attacker.target = { ...(lastSteps ? target.position : attacker.path[0]!) };
  }

  /**
   * An idle unit fights back, and so does one on attack-move that is hit from farther away than it
   * looks. One with other orders, or told to hold its position, keeps to them, and artillery waits
   * for the player because its blast also hurts its own side.
   */
  private retaliate(unit: UnitState, attackerId: string) {
    const attacker = this.directTarget(attackerId);
    if (!attacker || attacker.ownerId === unit.ownerId || !this.sees(unit.ownerId, attacker)
      || unit.order !== "idle" && unit.order !== "attack-move" || this.pendingOrders.has(unit.id)
      || unit.guardMode || !unit.attackDamage || unit.attackGroundRadius) return;
    // On attack-move it has seen this one already, and left it if there is no short way to it.
    if (unit.order === "attack-move"
      && distance(unit.position, attacker.position) <= ENGAGE_RANGE + attacker.radius) return;
    unit.path = [];
    unit.moving = false;
    unit.order = "attack";
    unit.attackTargetId = attacker.id;
  }

  private resolveDirectImpacts() {
    for (let index = 0; index < this.pendingDirectImpacts.length;) {
      const impact = this.pendingDirectImpacts[index]!;
      if (impact.impactTick > this.tick) {
        index += 1;
        continue;
      }
      this.pendingDirectImpacts.splice(index, 1);
      const { attacker } = impact;
      if (impact.target === "unit") {
        const target = this.units.get(impact.targetId);
        if (target?.health) this.damageUnit(attacker, target, impact.damage);
      } else {
        const target = this.buildings.get(impact.targetId);
        if (target?.health) this.damageBuilding(attacker, target, impact.damage);
      }
    }
  }

  private stepAttackGround(attacker: UnitState) {
    if (attacker.order !== "attack-ground" || attacker.moving) return;
    const target = attacker.attackGroundTarget;
    if (!target || !attacker.attackGroundRadius || !attacker.attackDamage) return;
    if (!attacker.attacking) {
      if (this.tick % ATTACK_RETRY_TICKS !== retrySlot(attacker.id) || this.planningBudgetSpent) return;
      const planner = this.createPathPlanner(attacker);
      const path = this.planAttackGroundPath(attacker, target, planner);
      if (!path) return this.awaitWay(attacker);
      this.blockedUntil.delete(attacker.id);
      if (path.length) {
        attacker.path = path;
        attacker.formationPosition = { ...path.at(-1)! };
        attacker.target = { ...path[0]! };
        attacker.moving = true;
        return;
      }
      attacker.attacking = true;
      attacker.target = { ...target };
    }
    if (attacker.attackCooldownTicks > 0 || !this.isFacingTarget(attacker)) return;
    const targetDistance = distance(attacker.position, target);
    if (targetDistance < (attacker.attackMinRange ?? 0)
      || targetDistance > (attacker.attackRange ?? Infinity)) {
      attacker.attacking = false;
      return;
    }
    // Shelling has no end of its own, so a queued order follows once it has fired and nobody is left there.
    if (attacker.queuedOrders && !attacker.attackMoveTarget && this.shelled.has(attacker.id)
      && !this.hostilesNear(attacker, (hostile) => distance(hostile.position, target) <= attacker.attackGroundRadius!
        + (isUnitTarget(hostile) ? 0 : hostile.attackRadius ?? hostile.radius)).length) {
      this.finishOrder(attacker);
      return;
    }
    this.shelled.add(attacker.id);
    this.reportShot({
      type: "weapon-fired",
      tick: this.tick,
      attackerId: attacker.id,
      attack: "ground",
      target: { ...target },
    }, attacker, target);
    const seed = behemothVolleySeed(attacker.id, this.tick);
    const flightDistance = targetDistance / POSITION_SCALE;
    this.pendingGroundImpacts.push({
      impactTick: this.tick + behemothImpactDelayTicks(
        flightDistance,
        seed,
        SIMULATION_TICK_SECONDS,
      ),
      attacker: { id: attacker.id, ownerId: attacker.ownerId },
      target: { ...target },
      radius: attacker.attackGroundRadius,
      damage: attacker.attackDamage,
    });
    attacker.attackCooldownTicks = attacker.attackIntervalTicks ?? 30;
  }

  private resolveGroundImpacts() {
    for (let index = 0; index < this.pendingGroundImpacts.length;) {
      const impact = this.pendingGroundImpacts[index]!;
      if (impact.impactTick > this.tick) {
        index += 1;
        continue;
      }
      this.pendingGroundImpacts.splice(index, 1);
      const { attacker } = impact;
      for (const unit of [...this.units.values()].sort(compareIds)) {
        if (unit.health <= 0 || distance(unit.position, impact.target) > impact.radius) continue;
        this.damageUnit(attacker, unit, impact.damage);
      }
      for (const building of [...this.buildings.values()].sort(compareIds)) {
        if (building.health === 0) continue;
        const footprintRadius = building.attackRadius ?? building.radius;
        if (distance(building.position, impact.target) > impact.radius + footprintRadius) continue;
        this.damageBuilding(attacker, building, impact.damage);
      }
    }
  }

  private turnTowardTarget(unit: UnitState) {
    if (!unit.moving && !unit.attacking) return;
    const desired = Math.atan2(
      unit.target.x - unit.position.x,
      unit.target.z - unit.position.z,
    );
    if (unit.facing === undefined) {
      unit.facing = desired;
      return;
    }
    const difference = Math.atan2(
      Math.sin(desired - unit.facing),
      Math.cos(desired - unit.facing),
    );
    unit.facing += difference * (
      1 - Math.exp(-SIMULATION_TICK_SECONDS * TURN_RESPONSIVENESS[unit.kind])
    );
  }

  private isFacingTarget(unit: UnitState) {
    if (unit.facing === undefined) return true;
    const desired = Math.atan2(
      unit.target.x - unit.position.x,
      unit.target.z - unit.position.z,
    );
    const difference = Math.atan2(
      Math.sin(desired - unit.facing),
      Math.cos(desired - unit.facing),
    );
    return Math.abs(difference) <= ATTACK_FACING_TOLERANCE;
  }

  private damageUnit(attacker: CombatAttacker, target: UnitState, amount: number) {
    const health = Math.max(0, target.health - amount);
    const damage = target.health - health;
    target.health = health;
    this.report({
      type: "damage",
      tick: this.tick,
      attackerId: attacker.id,
      targetId: target.id,
      target: "unit",
      amount: damage,
      health,
    }, target);
    if (health > 0) {
      this.retaliate(target, attacker.id);
      return;
    }
    this.stop(target);
    this.report({ type: "unit-died", tick: this.tick, id: target.id, attackerId: attacker.id }, target);
    this.statsOf(target.ownerId).unitsLost += 1;
    if (attacker.ownerId !== target.ownerId) this.statsOf(attacker.ownerId).enemyUnitsDestroyed += 1;
    this.units.delete(target.id);
  }

  private damageBuilding(attacker: CombatAttacker, target: BuildingState, amount: number) {
    const health = Math.max(0, target.health - amount);
    const damage = target.health - health;
    target.health = health;
    this.report({
      type: "damage",
      tick: this.tick,
      attackerId: attacker.id,
      targetId: target.id,
      target: "building",
      amount: damage,
      health,
    }, target);
    if (health > 0) return;
    for (const unit of this.units.values()) {
      if (unit.constructionTargetId === target.id) this.finishOrder(unit);
    }
    this.report({
      type: "building-died",
      tick: this.tick,
      id: target.id,
      attackerId: attacker.id,
    }, target);
    this.buildings.delete(target.id);
    this.setNavigationObstacles(this.pathingBuildings());
  }

  /** Drops the current order and everything queued behind it. */
  private stop(unit: UnitState) {
    unit.queuedOrders = undefined;
    this.finishOrder(unit);
  }

  /** The current order is over. `step` puts the unit on its next one. */
  private finishOrder(unit: UnitState) {
    unit.harvest = undefined;
    this.pendingOrders.delete(unit.id);
    this.blockedUntil.delete(unit.id);
    unit.attackMoveTarget = undefined;
    unit.destination = undefined;
    this.halt(unit);
  }

  /** Stands still and idle, but a unit on attack-move still knows where it was going. */
  private halt(unit: UnitState) {
    this.attackStalls.delete(unit.id);
    this.attackWaitingUntil.delete(unit.id);
    this.shelled.delete(unit.id);
    unit.path = [];
    unit.order = "idle";
    unit.attackTargetId = undefined;
    unit.attackGroundTarget = undefined;
    unit.constructionTargetId = undefined;
    unit.formationPosition = undefined;
    unit.moving = false;
    unit.attacking = false;
    unit.target = { ...unit.position };
  }

  private stepConstruction(builder: UnitState) {
    if (builder.order !== "build") return;
    const site = builder.constructionTargetId
      ? this.buildings.get(builder.constructionTargetId)
      : undefined;
    if (!site || site.lifecycle !== "constructing" || site.ownerId !== builder.ownerId) {
      this.finishOrder(builder);
      return;
    }
    if (builder.moving) return;
    const workRange = site.radius + builder.radius + MELEE_REACH + POSITION_ROUNDING_TOLERANCE;
    if (distance(builder.position, site.position) > workRange) {
      const path = this.planConstructionPath(builder, site);
      if (!path?.length) {
        this.finishOrder(builder);
        return;
      }
      builder.path = path;
      builder.target = { ...path[0]! };
      builder.moving = true;
      builder.formationPosition = { ...path.at(-1)! };
    }
  }

  // Age of Empires II's rule: n working drones finish a site that takes one drone T ticks in
  // 3T / (n + 2), so each added drone helps less than the one before. Work is counted in thirds
  // of a tick so every rate stays a whole number. Runs after every drone's stepConstruction this
  // tick, which stops or re-paths drones that cannot work, so isWorkingOn alone is enough here.
  private stepConstructionSites() {
    const builders = new Map<string, UnitState[]>();
    for (const unit of this.units.values()) {
      const siteId = unit.constructionTargetId;
      if (!siteId || !isWorkingOn(unit, siteId)) continue;
      const siteBuilders = builders.get(siteId);
      if (siteBuilders) siteBuilders.push(unit);
      else builders.set(siteId, [unit]);
    }
    for (const [siteId, siteBuilders] of builders) {
      const site = this.buildings.get(siteId)!;
      const totalWork = 3 * constructionTicks(site.kind);
      const completedWork = Math.round(site.constructionProgress * totalWork);
      const nextWork = Math.min(totalWork, completedWork + siteBuilders.length + 2);
      const healthBuiltDuringConstruction = site.maxHealth - 1;
      const previousBuiltHealth = Math.floor(
        completedWork / totalWork * healthBuiltDuringConstruction,
      );
      const nextBuiltHealth = Math.floor(nextWork / totalWork * healthBuiltDuringConstruction);
      site.constructionProgress = nextWork / totalWork;
      site.health = Math.min(site.maxHealth, site.health + nextBuiltHealth - previousBuiltHealth);
      if (nextWork < totalWork) continue;
      site.lifecycle = "active";
      site.constructionProgress = 1;
      for (const builder of siteBuilders) this.finishOrder(builder);
    }
  }

  private createPathPlanner(unit: UnitState, extraObstacles: readonly CircularObstacle[] = []) {
    const buildings = this.pathingBuildings();
    this.setNavigationObstacles(buildings);
    return new PathPlanner(
      [...this.pathingObstacles(new Set([unit.id]), buildings), ...extraObstacles],
      unit.radius,
      this.groundNavigation,
    );
  }

  /** Whether one more building or Behemoth fits into the navigation mesh. */
  private get hasObstacleRoom() {
    return this.pathingObstacles(new Set()).length < MAX_NAVIGATION_OBSTACLES;
  }

  private setNavigationObstacles(buildings: readonly BuildingState[]) {
    this.groundNavigation.setObstacles([...buildings, ...this.deposits.values()]);
  }

  private updateAttackStalls() {
    for (const unit of this.units.values()) {
      const waypoint = unit.path[0];
      if (!unit.moving || unit.order !== "attack" || !waypoint) {
        this.attackStalls.delete(unit.id);
        continue;
      }
      const remaining = distance(unit.position, waypoint);
      const previous = this.attackStalls.get(unit.id);
      const minimumProgress = Math.max(
        POSITION_ROUNDING_TOLERANCE,
        Math.round(unit.speed * SIMULATION_TICK_SECONDS / 10),
      );
      if (!previous || previous.waypoint.x !== waypoint.x || previous.waypoint.z !== waypoint.z
        || remaining <= previous.bestDistance - minimumProgress) {
        this.attackStalls.set(unit.id, {
          waypoint: { ...waypoint },
          bestDistance: remaining,
          stagnantTicks: 0,
        });
        continue;
      }
      const stagnantTicks = previous.stagnantTicks + 1;
      if (stagnantTicks < ATTACK_STALL_TICKS) {
        previous.stagnantTicks = stagnantTicks;
        continue;
      }
      this.attackStalls.delete(unit.id);
      const target = unit.attackTargetId && this.directTarget(unit.attackTargetId);
      if (!target || isUnitTarget(target)) continue;
      if (this.attackWaitingUntil.has(unit.id)) {
        unit.path = [];
        unit.formationPosition = { ...unit.position };
        unit.target = { ...target.position };
        unit.moving = false;
        unit.attacking = false;
        this.attackWaitingUntil.set(unit.id, this.tick + ATTACK_WAIT_TICKS);
        continue;
      }
      this.planFor(unit.ownerId);
      // The unit is still stuck, so this comes up again in a few ticks.
      if (this.planningBudgetSpent) continue;
      const path = this.planDirectWaitingPath(unit, target, this.createPathPlanner(unit));
      unit.path = path ?? [];
      unit.formationPosition = { ...(path?.at(-1) ?? unit.position) };
      unit.target = path?.[0] ? { ...path[0] } : { ...target.position };
      unit.moving = Boolean(path?.length);
      unit.attacking = false;
      const travelTicks = path?.length
        ? Math.ceil(pathLength(unit.position, path) / (unit.speed * SIMULATION_TICK_SECONDS))
        : 0;
      this.attackWaitingUntil.set(unit.id, this.tick + travelTicks + ATTACK_WAIT_TICKS);
    }
  }

  private resolveUnitCollisions() {
    const units = [...this.units.values()].filter((unit) => unit.health > 0).sort(compareIds);
    const buildings: CircularObstacle[] = [...this.pathingBuildings(), ...this.deposits.values()];
    const cellSize = Math.max(...units.map((unit) => unit.radius)) * 2
      + UNIT_SEPARATION_GAP;
    if (!Number.isFinite(cellSize) || cellSize <= 0) return;

    for (let pass = 0; pass < COLLISION_PASSES; pass += 1) {
      const grid = new Map<string, UnitState[]>();
      for (const unit of units) {
        const cellX = Math.floor(unit.position.x / cellSize);
        const cellZ = Math.floor(unit.position.z / cellSize);
        for (let x = cellX - 1; x <= cellX + 1; x += 1) {
          for (let z = cellZ - 1; z <= cellZ + 1; z += 1) {
            for (const other of grid.get(`${x}:${z}`) ?? []) {
              this.separate(unit, other, buildings);
            }
          }
        }
        const key = `${cellX}:${cellZ}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(unit);
        else grid.set(key, [unit]);
      }
    }
  }

  private collisionPriority(unit: UnitState) {
    if (unit.harvest?.phase === "extracting") return 2;
    if (unit.attacking) return 2;
    const slot = unit.formationPosition;
    if (!slot) return 0;
    if (unit.order === "attack") {
      const target = unit.attackTargetId && this.directTarget(unit.attackTargetId);
      return target && distance(slot, target.position) <= directMaximumRange(unit, target) ? 1 : 0;
    }
    if (unit.order === "attack-ground" && unit.attackGroundTarget) {
      const range = distance(slot, unit.attackGroundTarget);
      return range >= (unit.attackMinRange ?? 0) && range <= (unit.attackRange ?? 0) ? 1 : 0;
    }
    return 0;
  }

  private separate(
    first: UnitState,
    second: UnitState,
    buildings: readonly CircularObstacle[],
  ) {
    let dx = second.position.x - first.position.x;
    let dz = second.position.z - first.position.z;
    const sameDirectTarget = first.order === "attack" && second.order === "attack"
      && first.attackTargetId === second.attackTargetId;
    const firstGroundTarget = first.attackGroundTarget;
    const secondGroundTarget = second.attackGroundTarget;
    const sameGroundTarget = first.order === "attack-ground" && second.order === "attack-ground"
      && firstGroundTarget && secondGroundTarget
      && firstGroundTarget.x === secondGroundTarget.x
      && firstGroundTarget.z === secondGroundTarget.z;
    const minimum = first.radius + second.radius
      + (sameDirectTarget || sameGroundTarget ? ATTACK_SEPARATION_GAP : UNIT_SEPARATION_GAP);
    let separation = Math.hypot(dx, dz);
    if (separation >= minimum) return;
    if (separation === 0) {
      dx = first.id < second.id ? 1 : -1;
      dz = 0;
      separation = 1;
    }

    const overlap = Math.ceil(minimum - separation);
    const equallyHeavy = !first.pushable && !second.pushable;
    let firstCanMove = first.pushable || equallyHeavy;
    let secondCanMove = second.pushable || equallyHeavy;
    const firstPriority = this.collisionPriority(first);
    const secondPriority = this.collisionPriority(second);
    if (firstCanMove && secondCanMove && firstPriority !== secondPriority) {
      if (firstPriority > secondPriority) firstCanMove = false;
      else secondCanMove = false;
    }
    const firstPush = firstCanMove ? (secondCanMove ? Math.ceil(overlap / 2) : overlap) : 0;
    const secondPush = secondCanMove ? overlap - firstPush : 0;
    const directionX = dx / separation;
    const directionZ = dz / separation;
    const firstPosition = {
      x: first.position.x - Math.round(directionX * firstPush),
      z: first.position.z - Math.round(directionZ * firstPush),
    };
    const secondPosition = {
      x: second.position.x + Math.round(directionX * secondPush),
      z: second.position.z + Math.round(directionZ * secondPush),
    };
    if (firstPush && positionIsClear(firstPosition, buildings, first.radius)) {
      first.position = firstPosition;
    }
    if (secondPush && positionIsClear(secondPosition, buildings, second.radius)) {
      second.position = secondPosition;
    }
  }
}
