import {
  exportTileCache,
  importTileCache,
  init,
  NavMeshQuery,
  Raw,
  RecastChunkyTriMesh,
  TileCache,
  type CylinderObstacle,
  type NavMesh,
  type Vector3,
} from "recast-navigation";
import { createDefaultTileCacheMeshProcess, generateSoloNavMesh, generateTileCache } from "recast-navigation/generators";
import { createTerrainIndices, MAP_SIZE, sampleHeight, type TerrainSurface } from "../map";
import { TERRAIN_MOUNTAIN_BLOCKED_THRESHOLD } from "../mapConstants";
import {
  GROUND_NAVIGATION_RADII,
  MAXIMUM_WALKABLE_SLOPE,
  NAVIGATION_CELL_HEIGHT,
  NAVIGATION_CELL_SIZE,
  NAVIGATION_CLEARANCE,
  NAVIGATION_SIMPLIFICATION_CELLS,
} from "../navigationConfig";
import type { SimPoint } from "./units";

let initialized = false;
let initialization: Promise<void> | undefined;

export type NavigationModuleFactory = NonNullable<Parameters<typeof init>[0]>;

export const initializeNavigation = (moduleFactory?: NavigationModuleFactory) => initialization ??= init(moduleFactory).then(() => {
  initialized = true;
}, (error: unknown) => {
  // A failed load must not fail every later match too.
  initialization = undefined;
  throw error;
});

const METERS_PER_SIM_UNIT = 1 / 1_000;
const OBSTACLE_BOTTOM = -16;
const OBSTACLE_TOP = 24;
const OBSTACLE_SEGMENTS = 16;
const SOLO_NAVIGATION_CELL_SIZE = 0.25;
const TILE_SIZE = 32;
const MAX_TEMPORARY_OBSTACLES = 512;
const TEMPORARY_OBSTACLE_HEIGHT = 40;
const TEMPORARY_OBSTACLE_BATCH_SIZE = 32;
/** Rebuilding one layer's tiles around one changed obstacle takes about as long as planning this many routes. */
const OBSTACLE_UPDATE_COST = 10;
/** Finding out that a goal cannot be reached searches everywhere else first, which takes as long as this many routes. */
const UNREACHABLE_COST = 5;
/** Adding more than this fails. A removed obstacle still counts until its batch has been applied. */
export const MAX_NAVIGATION_OBSTACLES = MAX_TEMPORARY_OBSTACLES - TEMPORARY_OBSTACLE_BATCH_SIZE;

export interface NavigationObstacle {
  position: SimPoint;
  radius: number;
}

/** One terrain's Recast tiles, baked ahead of time for each navigation radius. */
export type NavigationTiles = ReadonlyMap<number, Uint8Array>;

interface NavigationLayer {
  navMesh: NavMesh;
  query: NavMeshQuery;
  cellSize: number;
  navigationRadius: number;
  tileCache?: TileCache;
  temporaryObstacles?: Map<string, CylinderObstacle>;
  /** Frees what the tile cache uses but does not own. */
  freeWorkspace?: () => void;
  /** Whether the last goal could not be reached, which the next one probably cannot be either. */
  goalCutOff?: boolean;
}

const radiusClass = (radius: number) => {
  const meters = radius * METERS_PER_SIM_UNIT;
  return GROUND_NAVIGATION_RADII.find((candidate) => meters <= candidate)
    ?? Math.ceil(meters / NAVIGATION_CELL_SIZE) * NAVIGATION_CELL_SIZE;
};

const addFloor = (positions: number[], indices: number[]) => {
  const half = MAP_SIZE / 2;
  const offset = positions.length / 3;
  positions.push(-half, 0, -half, half, 0, -half, half, 0, half, -half, 0, half);
  indices.push(offset, offset + 2, offset + 1, offset, offset + 3, offset + 2);
};

const createTerrainGeometry = (terrain: TerrainSurface) => {
  const row = terrain.segments + 1;
  const positions = new Float32Array(row * row * 3);
  // Elevation and rock exclusion both constrain routes; flattening here would open cliff shortcuts.
  let offset = 0;
  for (let z = 0; z <= terrain.segments; z += 1) {
    for (let x = 0; x <= terrain.segments; x += 1) {
      positions[offset++] = (x / terrain.segments - 0.5) * terrain.size;
      positions[offset++] = terrain.heights[z * row + x]!;
      positions[offset++] = (z / terrain.segments - 0.5) * terrain.size;
    }
  }
  const terrainIndices = createTerrainIndices(terrain.segments, terrain.trianglePattern);
  if (!terrain.mountainMask) return { positions, indices: terrainIndices };

  const indices: number[] = [];
  for (let index = 0; index < terrainIndices.length; index += 3) {
    const a = terrainIndices[index]!;
    const b = terrainIndices[index + 1]!;
    const c = terrainIndices[index + 2]!;
    if (terrain.mountainMask[a]! >= TERRAIN_MOUNTAIN_BLOCKED_THRESHOLD
      || terrain.mountainMask[b]! >= TERRAIN_MOUNTAIN_BLOCKED_THRESHOLD
      || terrain.mountainMask[c]! >= TERRAIN_MOUNTAIN_BLOCKED_THRESHOLD) continue;
    indices.push(a, b, c);
  }
  return { positions, indices };
};

const addCylinder = (
  positions: number[],
  indices: number[],
  obstacle: NavigationObstacle,
  clearance: number,
) => {
  const centerX = obstacle.position.x * METERS_PER_SIM_UNIT;
  const centerZ = obstacle.position.z * METERS_PER_SIM_UNIT;
  const radius = obstacle.radius * METERS_PER_SIM_UNIT + clearance;
  const offset = positions.length / 3;
  for (let index = 0; index < OBSTACLE_SEGMENTS; index += 1) {
    const angle = index / OBSTACLE_SEGMENTS * Math.PI * 2;
    const x = centerX + Math.cos(angle) * radius;
    const z = centerZ + Math.sin(angle) * radius;
    positions.push(x, OBSTACLE_BOTTOM, z, x, OBSTACLE_TOP, z);
  }
  const topCenter = positions.length / 3;
  positions.push(centerX, OBSTACLE_TOP, centerZ);
  for (let index = 0; index < OBSTACLE_SEGMENTS; index += 1) {
    const next = (index + 1) % OBSTACLE_SEGMENTS;
    const bottom = offset + index * 2;
    const nextBottom = offset + next * 2;
    indices.push(bottom, nextBottom, nextBottom + 1, bottom, nextBottom + 1, bottom + 1);
    indices.push(topCenter, nextBottom + 1, bottom + 1);
  }
};

const temporaryObstacleKey = (obstacle: NavigationObstacle) => [
  obstacle.position.x,
  obstacle.position.z,
  obstacle.radius,
].join(":");

const updateTileCache = (layer: NavigationLayer) => {
  if (!layer.tileCache) return;
  for (let update = 0; update < 1_024; update += 1) {
    const result = layer.tileCache.update(layer.navMesh);
    if (!result.success) throw new Error(`Failed to update navigation tiles: ${result.status}`);
    if (result.upToDate) return;
  }
  throw new Error("Navigation tile updates did not settle");
};

/** Returns how many obstacles changed. */
const syncTemporaryObstacles = (
  layer: NavigationLayer,
  obstacles: readonly NavigationObstacle[],
  terrain: TerrainSurface,
) => {
  if (!layer.tileCache || !layer.temporaryObstacles) return 0;
  const desired = new Map(obstacles.map((obstacle) => [temporaryObstacleKey(obstacle), obstacle]));
  let changed = 0;
  let queued = 0;
  const flush = () => {
    if (!queued) return;
    updateTileCache(layer);
    queued = 0;
  };

  for (const [key, obstacle] of layer.temporaryObstacles) {
    if (desired.has(key)) continue;
    const result = layer.tileCache.removeObstacle(obstacle);
    if (!result.success) throw new Error(`Failed to remove navigation obstacle: ${result.status}`);
    layer.temporaryObstacles.delete(key);
    changed += 1;
    queued += 1;
    if (queued >= TEMPORARY_OBSTACLE_BATCH_SIZE) flush();
  }
  for (const [key, obstacle] of desired) {
    if (layer.temporaryObstacles.has(key)) continue;
    const x = obstacle.position.x * METERS_PER_SIM_UNIT;
    const z = obstacle.position.z * METERS_PER_SIM_UNIT;
    const result = layer.tileCache.addCylinderObstacle(
      { x, y: sampleHeight(terrain, x, z) - 2, z },
      obstacle.radius * METERS_PER_SIM_UNIT
        + layer.navigationRadius
        + NAVIGATION_CLEARANCE,
      TEMPORARY_OBSTACLE_HEIGHT,
    );
    if (!result.success) throw new Error(`Failed to add navigation obstacle: ${result.status}`);
    layer.temporaryObstacles.set(key, result.obstacle);
    changed += 1;
    queued += 1;
    if (queued >= TEMPORARY_OBSTACLE_BATCH_SIZE) flush();
  }
  flush();
  return changed;
};

/**
 * `generateTileCache` leaks almost 2 MB a layer, because it neither frees nor returns most of its
 * memory. Watching the calls that receive that memory is the only way to get hold of it.
 */
const generateTiles = (...input: Parameters<typeof generateTileCache>) => {
  const { init: initTileCache } = TileCache.prototype;
  const { getChunksOverlappingRect } = RecastChunkyTriMesh.prototype;
  const workspace: unknown[] = [];
  const chunkIds: { destroy(): void }[] = [];
  TileCache.prototype.init = function (...args) {
    workspace.push(args[1], args[2]);
    return initTileCache.apply(this, args);
  };
  RecastChunkyTriMesh.prototype.getChunksOverlappingRect = function (...args) {
    chunkIds.push(args[2]);
    return getChunksOverlappingRect.apply(this, args);
  };
  try {
    const generated = generateTileCache(...input);
    if (generated.intermediates.chunkyTriMesh) Raw.destroy(generated.intermediates.chunkyTriMesh.raw);
    return { generated, freeWorkspace: () => workspace.forEach((memory) => Raw.destroy(memory)) };
  } finally {
    TileCache.prototype.init = initTileCache;
    RecastChunkyTriMesh.prototype.getChunksOverlappingRect = getChunksOverlappingRect;
    for (const ids of chunkIds) ids.destroy();
  }
};

/** Takes a few milliseconds, where building the same layer from its terrain takes hundreds. */
const loadLayer = (
  obstacles: readonly NavigationObstacle[],
  navigationRadius: number,
  terrain: TerrainSurface,
  tiles: NavigationTiles,
): NavigationLayer => {
  const data = tiles.get(navigationRadius);
  if (!data) throw new Error(`No navigation was baked for a radius of ${navigationRadius} m`);
  const meshProcess = createDefaultTileCacheMeshProcess();
  const { navMesh, tileCache, allocator, compressor } = importTileCache(data, meshProcess);
  const layer: NavigationLayer = {
    navMesh,
    query: new NavMeshQuery(navMesh, { maxNodes: 4_096 }),
    cellSize: NAVIGATION_CELL_SIZE,
    navigationRadius,
    tileCache,
    temporaryObstacles: new Map(),
    freeWorkspace: () => [allocator, compressor, meshProcess.raw].forEach((memory) => Raw.destroy(memory)),
  };
  syncTemporaryObstacles(layer, obstacles, terrain);
  return layer;
};

const createLayer = (
  obstacles: readonly NavigationObstacle[],
  navigationRadius: number,
  terrain?: TerrainSurface,
  terrainGeometry?: ReturnType<typeof createTerrainGeometry>,
): NavigationLayer => {
  if (terrain && terrainGeometry) {
    const { generated, freeWorkspace } = generateTiles(terrainGeometry.positions, terrainGeometry.indices, {
      cs: NAVIGATION_CELL_SIZE,
      ch: NAVIGATION_CELL_HEIGHT,
      tileSize: TILE_SIZE,
      expectedLayersPerTile: 1,
      maxObstacles: MAX_TEMPORARY_OBSTACLES,
      walkableSlopeAngle: MAXIMUM_WALKABLE_SLOPE,
      walkableHeight: 20,
      walkableClimb: 5,
      walkableRadius: Math.ceil(navigationRadius / NAVIGATION_CELL_SIZE),
      maxSimplificationError: NAVIGATION_SIMPLIFICATION_CELLS,
      maxVertsPerPoly: 6,
      detailSampleDist: 6,
      detailSampleMaxError: 1,
    });
    if (!generated.success) throw new Error(`Failed to build navigation tiles: ${generated.error}`);
    const layer: NavigationLayer = {
      navMesh: generated.navMesh,
      query: new NavMeshQuery(generated.navMesh, { maxNodes: 4_096 }),
      cellSize: NAVIGATION_CELL_SIZE,
      navigationRadius,
      tileCache: generated.tileCache,
      temporaryObstacles: new Map(),
      freeWorkspace,
    };
    syncTemporaryObstacles(layer, obstacles, terrain);
    return layer;
  }

  const positions: number[] = [];
  const indices: number[] = [];
  addFloor(positions, indices);
  for (const obstacle of obstacles) {
    addCylinder(positions, indices, obstacle, navigationRadius + NAVIGATION_CLEARANCE);
  }
  const generated = generateSoloNavMesh(positions, indices, {
    cs: SOLO_NAVIGATION_CELL_SIZE,
    ch: NAVIGATION_CELL_HEIGHT,
    walkableSlopeAngle: MAXIMUM_WALKABLE_SLOPE,
    walkableHeight: 20,
    walkableClimb: 5,
    walkableRadius: 0,
    maxEdgeLen: 24,
    maxSimplificationError: NAVIGATION_SIMPLIFICATION_CELLS,
    minRegionArea: 8,
    mergeRegionArea: 20,
    maxVertsPerPoly: 6,
    detailSampleDist: 6,
    detailSampleMaxError: 1,
  });
  if (!generated.success) throw new Error(`Failed to build navigation mesh: ${generated.error}`);
  return {
    navMesh: generated.navMesh,
    query: new NavMeshQuery(generated.navMesh, { maxNodes: 4_096 }),
    cellSize: SOLO_NAVIGATION_CELL_SIZE,
    navigationRadius,
  };
};

const toNavigationPoint = (point: SimPoint, terrain?: TerrainSurface) => {
  const x = point.x * METERS_PER_SIM_UNIT;
  const z = point.z * METERS_PER_SIM_UNIT;
  return { x, y: terrain ? sampleHeight(terrain, x, z) : 0, z };
};

const toSimPoint = (point: { x: number; z: number }): SimPoint => ({
  x: Math.round(point.x / METERS_PER_SIM_UNIT),
  z: Math.round(point.z / METERS_PER_SIM_UNIT),
});

const SEARCH_EXTENTS = { x: 3, y: 3, z: 3 };

/** Undefined when the way ends short of `end`, the closest walkable point to the goal. */
const findRoute = (layer: NavigationLayer, start: Vector3, goal: Vector3, end: Vector3) => {
  const { success, path } = layer.query.computePath(start, goal, {
    halfExtents: SEARCH_EXTENTS,
    maxPathPolys: 512,
    maxStraightPathPoints: 512,
  });
  const last = path.at(-1);
  return success && last && Math.hypot(last.x - end.x, last.z - end.z) <= layer.cellSize * 2
    ? path
    : undefined;
};

export class RecastNavigation {
  private obstacles: readonly NavigationObstacle[] = [];
  private signature = "";
  private readonly layers = new Map<number, NavigationLayer>();
  private readonly terrainGeometry?: ReturnType<typeof createTerrainGeometry>;
  private readonly costs = new Map<string, number>();
  /** The player whose orders are being planned. */
  payer = "";

  /** With `tiles` baked from this terrain, nothing is built from it again. */
  constructor(private readonly terrain?: TerrainSurface, private readonly tiles?: NavigationTiles) {
    if (terrain && !tiles) this.terrainGeometry = createTerrainGeometry(terrain);
  }

  get hasTerrain() {
    return Boolean(this.terrain);
  }

  /** What was planned for the payer since `resetCosts`, counted in routes so that it is the same on every machine. */
  get planningCost() {
    return this.costs.get(this.payer) ?? 0;
  }

  resetCosts() {
    this.costs.clear();
  }

  private charge(cost: number) {
    this.costs.set(this.payer, this.planningCost + cost);
  }

  setObstacles(obstacles: readonly NavigationObstacle[]) {
    const signature = obstacles.map((obstacle) => [
      obstacle.position.x,
      obstacle.position.z,
      obstacle.radius,
    ].join(":")).join("|");
    if (signature === this.signature) return;
    this.obstacles = obstacles;
    this.signature = signature;
    if (!this.terrain) {
      this.destroyLayers();
      return;
    }
    for (const layer of this.layers.values()) {
      this.charge(OBSTACLE_UPDATE_COST * syncTemporaryObstacles(layer, obstacles, this.terrain));
    }
  }

  prepare(unitRadii: readonly number[]) {
    if (!this.obstacles.length && !this.terrain) return;
    for (const radius of new Set(unitRadii.map(radiusClass))) this.layer(radius);
  }

  /** The tiles that units of these sizes need. They hold the terrain alone, without its obstacles. */
  bake(unitRadii: readonly number[]): NavigationTiles {
    this.prepare(unitRadii);
    return new Map([...this.layers].flatMap(([radius, { navMesh, tileCache }]) =>
      tileCache ? [[radius, exportTileCache(navMesh, tileCache)]] : []));
  }

  plan(start: SimPoint, goal: SimPoint, unitRadius: number): SimPoint[] | undefined {
    if (!this.obstacles.length && !this.terrain) return [{ ...goal }];
    this.charge(1);
    const layer = this.layer(radiusClass(unitRadius));
    const startPoint = toNavigationPoint(start, this.terrain);
    const goalPoint = toNavigationPoint(goal, this.terrain);
    const closestGoal = layer.query.findClosestPoint(goalPoint);
    if (!closestGoal.success) return undefined;
    // An attacker tries hundreds of places around a walled-in base. Looking for the way out from
    // inside the walls fails right away, where looking for the way in searches the whole map.
    if (layer.goalCutOff) {
      const closestStart = layer.query.findClosestPoint(startPoint, { halfExtents: SEARCH_EXTENTS });
      if (closestStart.success && !findRoute(layer, goalPoint, startPoint, closestStart.point)) return undefined;
    }
    const route = findRoute(layer, startPoint, goalPoint, closestGoal.point);
    layer.goalCutOff = !route;
    if (!route) this.charge(UNREACHABLE_COST - 1);
    return route?.slice(1).map(toSimPoint);
  }

  destroy() {
    this.destroyLayers();
    this.obstacles = [];
    this.signature = "";
  }

  private destroyLayers() {
    for (const { query, navMesh, tileCache, freeWorkspace } of this.layers.values()) {
      query.destroy();
      tileCache?.destroy();
      navMesh.destroy();
      freeWorkspace?.();
    }
    this.layers.clear();
  }

  private layer(radius: number) {
    let layer = this.layers.get(radius);
    if (!layer) {
      if (!initialized) throw new Error("Recast navigation must be initialized before creating a match");
      layer = this.terrain && this.tiles
        ? loadLayer(this.obstacles, radius, this.terrain, this.tiles)
        : createLayer(this.obstacles, radius, this.terrain, this.terrainGeometry);
      this.layers.set(radius, layer);
    }
    return layer;
  }
}
