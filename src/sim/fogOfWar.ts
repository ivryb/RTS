import { BUILDING_DEFINITIONS } from "./construction";
import { POSITION_SCALE } from "./simulationConstants";
import { UNIT_DEFINITIONS } from "./unitDefinitions";
import type { BuildingState, SimPoint, UnitState } from "./units";

/**
 * The grid is the same for every map: 192 cells of 2 m reach 384 m, just past the largest map, which
 * is 381 m wide for six players. So a grid point has one meaning in the simulation, the shaders and
 * the network.
 */
export const FOG_CELLS = 192;
const CELL_METRES = 2;
/** The width of the ground the grid covers, in metres. The middle of the map is its middle. */
export const FOG_SPAN = FOG_CELLS * CELL_METRES;
const CELL = CELL_METRES * POSITION_SCALE;
const HALF_SPAN = FOG_SPAN * POSITION_SCALE / 2;

/** The states of a cell, each more than the one before. */
export const UNEXPLORED = 0;
export const EXPLORED = 1;
export const VISIBLE = 2;

/** A building site has nobody aboard yet, and only sees what is about to run into it. */
const SITE_SIGHT_RANGE = 8;

/** For each sight radius in cells, half the width of the disc in each row away from its middle. */
const DISCS = Array.from({ length: 32 }, (_, radius) =>
  Uint8Array.from({ length: radius + 1 }, (_, row) => Math.floor(Math.sqrt(radius * (radius + 1) - row * row))));

/** A viewer as one number: its cell, and its sight radius in the lowest five bits. */
const RADIUS_BITS = 5;
const RADIUS_MASK = (1 << RADIUS_BITS) - 1;

/** Points off the grid count as its edge, which no map reaches. */
const cellAlong = (coordinate: number) =>
  Math.max(0, Math.min(FOG_CELLS - 1, Math.floor((coordinate + HALF_SPAN) / CELL)));

type Viewer = Pick<UnitState, "ownerId" | "position" | "health">;

/** The cells a player has explored: for each row that has any, where its runs of them start and end. */
export type ExploredRows = Record<number, number[]>;

/**
 * What one player sees of the ground, and has seen. It depends on nothing but where their units and
 * buildings stand, so the simulation and the player's own page each work it out and agree. Updating
 * it allocates nothing and does no work until a viewer enters another cell.
 */
export class FogOfWar {
  /** One state per cell, row by row along x. Read-only outside. */
  readonly cells = new Uint8Array(FOG_CELLS * FOG_CELLS);
  /** Goes up whenever a cell may have changed. */
  revision = 0;
  private readonly viewers: number[] = [];
  private lifted = false;

  constructor(private readonly playerId: string) {}

  update(
    units: Iterable<Viewer & Pick<UnitState, "kind">>,
    buildings: Iterable<Viewer & Pick<BuildingState, "kind" | "lifecycle">>,
  ) {
    if (this.lifted) return;
    const { cells, viewers } = this;
    let count = 0;
    let moved = false;
    for (const unit of units) {
      if (unit.ownerId !== this.playerId || unit.health <= 0) continue;
      moved = this.place(count++, unit.position, UNIT_DEFINITIONS[unit.kind].sightRange) || moved;
    }
    for (const building of buildings) {
      if (building.ownerId !== this.playerId || building.health <= 0) continue;
      moved = this.place(count++, building.position, building.lifecycle === "active"
        ? BUILDING_DEFINITIONS[building.kind].sightRange : SITE_SIGHT_RANGE) || moved;
    }
    if (!moved && count === viewers.length) return;
    viewers.length = count;
    for (let index = 0; index < cells.length; index += 1) if (cells[index] === VISIBLE) cells[index] = EXPLORED;
    for (const viewer of viewers) this.look(viewer);
    this.revision += 1;
  }

  /** Shows everything from here on, once there is nothing left to hide. */
  lift() {
    this.lifted = true;
    this.cells.fill(VISIBLE);
    this.revision += 1;
  }

  /** Whether any of this footprint, or the one cell at a point, is in sight now. */
  sees(position: SimPoint, radius = 0) {
    return this.someCell(position, radius, VISIBLE, true);
  }

  /** Whether the whole footprint is in sight now. */
  seesAll(position: SimPoint, radius: number) {
    return !this.someCell(position, radius, VISIBLE, false);
  }

  /** Whether any of this footprint is, or ever was, in sight. */
  hasExplored(position: SimPoint, radius = 0) {
    return this.someCell(position, radius, EXPLORED, true);
  }

  /** What has been explored, small enough to send. */
  exploredRows(): ExploredRows {
    const rows: ExploredRows = {};
    for (let row = 0; row < FOG_CELLS; row += 1) {
      const edges: number[] = [];
      for (let column = 0; column <= FOG_CELLS; column += 1) {
        const explored = column < FOG_CELLS && this.cells[row * FOG_CELLS + column] !== UNEXPLORED;
        if (explored !== (edges.length % 2 === 1)) edges.push(column);
      }
      if (edges.length) rows[row] = edges;
    }
    return rows;
  }

  /** Adds what `exploredRows` told of a page that did not see it itself, such as one just reloaded. */
  recall(rows: ExploredRows) {
    for (const [row, edges] of Object.entries(rows)) {
      for (let edge = 0; edge < edges.length; edge += 2) {
        for (let index = +row * FOG_CELLS + edges[edge]!; index < +row * FOG_CELLS + edges[edge + 1]!; index += 1) {
          this.cells[index] ||= EXPLORED;
        }
      }
    }
    this.revision += 1;
  }

  /** Notes where a viewer stands; true when that is news. */
  private place(index: number, { x, z }: SimPoint, sightRange: number) {
    const viewer = (cellAlong(z) * FOG_CELLS + cellAlong(x)) << RADIUS_BITS | Math.round(sightRange / CELL_METRES);
    if (this.viewers[index] === viewer) return false;
    this.viewers[index] = viewer;
    return true;
  }

  private look(viewer: number) {
    const cell = viewer >> RADIUS_BITS;
    const column = cell % FOG_CELLS;
    const row = (cell - column) / FOG_CELLS;
    const disc = DISCS[viewer & RADIUS_MASK]!;
    const reach = disc.length - 1;
    const last = Math.min(FOG_CELLS - 1, row + reach);
    for (let z = Math.max(0, row - reach); z <= last; z += 1) {
      const half = disc[Math.abs(z - row)]!;
      const start = z * FOG_CELLS;
      this.cells.fill(VISIBLE, start + Math.max(0, column - half), start + Math.min(FOG_CELLS, column + half + 1));
    }
  }

  /** Whether some cell the footprint touches is at least in this state, or with `reached` false, is not. */
  private someCell({ x, z }: SimPoint, radius: number, state: number, reached: boolean) {
    const lastColumn = cellAlong(x + radius);
    const lastRow = cellAlong(z + radius);
    for (let row = cellAlong(z - radius); row <= lastRow; row += 1) {
      const top = row * CELL - HALF_SPAN;
      const dz = Math.max(top - z, 0, z - top - CELL);
      for (let column = cellAlong(x - radius); column <= lastColumn; column += 1) {
        const left = column * CELL - HALF_SPAN;
        const dx = Math.max(left - x, 0, x - left - CELL);
        if (dx * dx + dz * dz > radius * radius) continue;
        if (this.cells[row * FOG_CELLS + column]! >= state === reached) return true;
      }
    }
    return false;
  }
}
