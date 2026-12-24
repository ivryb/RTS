import * as THREE from "three";
import { addHex, DIRECTIONS, hexKey, hexToPlane, type Hex, type HexKey } from "../hex-core";
import { fractalNoise, noise2 } from "./noise";

/** How a tile's top is shaped. Relief blends across neighbours of the same height and dies out elsewhere. */
export type Relief = "flat" | "ripples" | "crag";

export interface BoardTile {
  readonly hex: Hex;
  /** Height of the tile's top. Neighbours at one height join; a cliff forms where they differ. */
  readonly height: number;
  /** Index of the ground texture. */
  readonly surface: 0 | 1 | 2 | 3;
  readonly relief: Relief;
}

const BEVEL_WIDTH = 0.14;
const BEVEL_DEPTH = 0.055;
const RIPPLE_HEIGHT = 0.3;
const CRAG_HEIGHT = 1.8;
/** Vertex rings of a tile's top as fractions of its radius, closer together at the bevel. */
const RINGS = [0.16, 0.32, 0.48, 0.64, 0.79, 0.9, 0.955, 1];
const CLIFF_ROWS = 6;
/** How far a cliff's foot stands out. Together they stay clear of the marks inside the next hex's edge. */
const CLIFF_FLARE = 0.16;
const CLIFF_ROUGHNESS = 0.2;

const smoothstep = THREE.MathUtils.smoothstep;

/** The shape of the ground: the height at any point, and what each point is made of. */
export class BoardSurface {
  private readonly tiles: ReadonlyMap<HexKey, BoardTile>;
  /** Each tile with its neighbours and their centres: building the mesh asks for them half a million times. */
  private readonly surroundings = new Map<BoardTile, readonly { tile: BoardTile; x: number; z: number }[]>();

  constructor(tiles: readonly BoardTile[], readonly size: number) {
    this.tiles = new Map(tiles.map((tile) => [hexKey(tile.hex), tile]));
    for (const tile of tiles) {
      const near = [tile, ...DIRECTIONS.map((_, direction) => this.neighbor(tile, direction))];
      this.surroundings.set(tile, near.flatMap((other) => (other ? [{ tile: other, ...hexToPlane(other.hex, size) }] : [])));
    }
  }

  tileAt(hex: Hex) {
    return this.tiles.get(hexKey(hex));
  }

  neighbor(tile: BoardTile, direction: number) {
    return this.tileAt(addHex(tile.hex, DIRECTIONS[direction]!));
  }

  /** From a point in the tile to its nearest edge. */
  edgeDistance(tile: BoardTile, x: number, z: number) {
    const center = hexToPlane(tile.hex, this.size);
    const apothem = (Math.sqrt(3) / 2) * this.size;
    let farthest = 0;
    for (const angle of [0, Math.PI / 3, (2 * Math.PI) / 3]) {
      farthest = Math.max(farthest, Math.abs((x - center.x) * Math.cos(angle) + (z - center.z) * Math.sin(angle)));
    }
    return apothem - farthest;
  }

  /**
   * How much of the ground around a point belongs to each surface and relief. The falloff depends
   * only on the point and the tile height, so tiles at one height agree along their shared edge.
   */
  blend(tile: BoardTile, x: number, z: number) {
    const weights: [number, number, number, number] = [0, 0, 0, 0];
    let level = 0;
    let everything = 0;
    let ripples = 0;
    let crag = 0;
    for (const { tile: near, ...center } of this.surroundings.get(tile)!) {
      const influence = Math.max(0, 1 - Math.hypot(x - center.x, z - center.z) / (1.25 * this.size)) ** 2;
      everything += influence;
      if (near.height !== tile.height) continue;
      level += influence;
      weights[near.surface] += influence;
      if (near.relief === "ripples") ripples += influence;
      if (near.relief === "crag") crag += influence;
    }
    for (let index = 0; index < 4; index += 1) weights[index]! /= level;
    return { weights, ripples: ripples / everything, crag: crag / everything };
  }

  /** Height of the tile's top at a point inside it. */
  heightOn(tile: BoardTile, x: number, z: number) {
    const { ripples, crag } = this.blend(tile, x, z);
    let height = tile.height + (fractalNoise(x * 0.5, z * 0.5) - 0.5) * 0.09;
    if (ripples > 0) {
      const wave = Math.sin((x * 0.62 + z * 0.9) * 2.5 + noise2(x * 0.45 + 9, z * 0.45) * 5) * 0.5 + 0.5;
      height += RIPPLE_HEIGHT * smoothstep(ripples, 0.25, 0.85) * (0.15 + 0.85 * wave ** 1.4);
    }
    if (crag > 0) {
      const rough = fractalNoise(x * 0.62 + 40, z * 0.62 + 40);
      const raw = smoothstep(crag, 0.42, 0.95) * (0.42 + 0.95 * rough);
      // Rounded steps read as the flat strata of a mesa instead of a pointed hill.
      const steps = raw * 3.2;
      const step = Math.floor(steps);
      height += CRAG_HEIGHT * ((step + smoothstep(steps - step, 0.45, 0.9)) / 3.2)
        + (noise2(x * 2.6, z * 2.6) - 0.5) * 0.28 * smoothstep(crag, 0.45, 0.7);
    }
    return height - BEVEL_DEPTH * (1 - smoothstep(this.edgeDistance(tile, x, z), 0, BEVEL_WIDTH));
  }

  /** Height at a hex's centre. */
  heightAt(hex: Hex) {
    const tile = this.tileAt(hex);
    if (!tile) throw new Error(`No tile at ${hexKey(hex)}`);
    const { x, z } = hexToPlane(hex, this.size);
    return this.heightOn(tile, x, z);
  }
}

class GeometryBuilder {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly surface: number[] = [];
  /** x: distance to the nearest hex edge, or -1 on cliffs. y: that edge's direction. z: tile index. w: position along the edge, -1 to 1. */
  private readonly cell: number[] = [];
  /** x: how rocky the point is. y: ambient light reaching it. */
  private readonly ground: number[] = [];
  private readonly index: number[] = [];

  vertex(position: THREE.Vector3, normal: THREE.Vector3, surface: readonly number[], cell: readonly number[], ground: readonly number[]) {
    this.position.push(position.x, position.y, position.z);
    this.normal.push(normal.x, normal.y, normal.z);
    this.surface.push(...surface);
    this.cell.push(...cell);
    this.ground.push(...ground);
    return this.position.length / 3 - 1;
  }

  triangle(a: number, b: number, c: number) {
    this.index.push(a, b, c);
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute("surface", new THREE.Float32BufferAttribute(this.surface, 4));
    geometry.setAttribute("cell", new THREE.Float32BufferAttribute(this.cell, 4));
    geometry.setAttribute("ground", new THREE.Float32BufferAttribute(this.ground, 2));
    geometry.setIndex(this.index);
    return geometry;
  }
}

const EPSILON = 0.03;

const addTop = (builder: GeometryBuilder, surface: BoardSurface, tile: BoardTile, tileIndex: number) => {
  const { size } = surface;
  const center = hexToPlane(tile.hex, size);
  const apothem = (Math.sqrt(3) / 2) * size;
  const place = (x: number, z: number, edge: number, direction: number, along: number) => {
    const height = surface.heightOn(tile, x, z);
    const slopeX = surface.heightOn(tile, x + EPSILON, z) - surface.heightOn(tile, x - EPSILON, z);
    const slopeZ = surface.heightOn(tile, x, z + EPSILON) - surface.heightOn(tile, x, z - EPSILON);
    const { weights, crag } = surface.blend(tile, x, z);
    // Ground at the foot of a cliff gets less sky.
    const wall = surface.neighbor(tile, direction);
    const contact = wall && wall.height > tile.height ? 0.5 + 0.5 * smoothstep(edge, 0, 0.75) : 1;
    // Slow drifts of light and dark keep wide sand from looking printed.
    const shade = contact * (0.84 + 0.32 * fractalNoise(x * 0.21 + 60, z * 0.21 + 60));
    return builder.vertex(
      new THREE.Vector3(x, height, z),
      new THREE.Vector3(-slopeX, 2 * EPSILON, -slopeZ).normalize(),
      weights, [edge, direction, tileIndex, along], [smoothstep(crag, 0.4, 0.6), shade],
    );
  };
  for (let direction = 0; direction < 6; direction += 1) {
    const corner = (offset: number) => {
      const angle = ((direction * 60 + offset) * Math.PI) / 180;
      return { x: Math.cos(angle) * size, z: Math.sin(angle) * size };
    };
    const from = corner(-30);
    const to = corner(30);
    let inner = [place(center.x, center.z, apothem, direction, 0)];
    RINGS.forEach((radius, ring) => {
      const outer = Array.from({ length: ring + 2 }, (_, step) => {
        const ratio = step / (ring + 1);
        return place(
          center.x + (from.x + (to.x - from.x) * ratio) * radius,
          center.z + (from.z + (to.z - from.z) * ratio) * radius,
          apothem * (1 - radius), direction, ratio * 2 - 1,
        );
      });
      outer.slice(0, -1).forEach((vertex, step) => {
        builder.triangle(inner[step]!, outer[step + 1]!, vertex);
        if (step + 1 < inner.length) builder.triangle(inner[step]!, inner[step + 1]!, outer[step + 1]!);
      });
      inner = outer;
    });
  }
};

/** The rock face between a tile and the lower ground, or the void, across one edge. */
const addCliff = (builder: GeometryBuilder, surface: BoardSurface, tile: BoardTile, tileIndex: number, direction: number, bottom: number) => {
  const { size } = surface;
  const center = hexToPlane(tile.hex, size);
  const lower = surface.neighbor(tile, direction);
  // At a corner the face leans away from all the high ground that meets there, which makes two
  // tiles' cliffs join without a gap.
  const cornerLean = (offset: 30 | -30) => {
    const angle = ((direction * 60 + offset) * Math.PI) / 180;
    const corner = { x: center.x + Math.cos(angle) * size, z: center.z + Math.sin(angle) * size };
    const beside = surface.neighbor(tile, (direction + (offset > 0 ? 1 : 5)) % 6);
    const high = [center];
    if (beside && beside.height >= tile.height) high.push(hexToPlane(beside.hex, size));
    const middle = high.reduce((sum, point) => ({ x: sum.x + point.x / high.length, z: sum.z + point.z / high.length }), { x: 0, z: 0 });
    return { corner, lean: new THREE.Vector3(corner.x - middle.x, 0, corner.z - middle.z).normalize() };
  };
  const start = cornerLean(-30);
  const end = cornerLean(30);
  const facing = new THREE.Vector3(Math.cos((direction * Math.PI) / 3), 0, Math.sin((direction * Math.PI) / 3));
  const columns = RINGS.length;
  const pointAt = (column: number, row: number) => {
    const ratio = column / columns;
    const depth = row / CLIFF_ROWS;
    const x = start.corner.x + (end.corner.x - start.corner.x) * ratio;
    const z = start.corner.z + (end.corner.z - start.corner.z) * ratio;
    const top = surface.heightOn(tile, x, z);
    const y = top + (bottom - top) * depth;
    const lean = ratio < 0.5
      ? start.lean.clone().lerp(facing, ratio * 2)
      : facing.clone().lerp(end.lean, ratio * 2 - 1);
    const rough = noise2(x * 1.7 + y * 0.6 + 80, z * 1.7 - y * 0.6 + 80);
    const reach = depth === 0 ? 0 : CLIFF_FLARE * depth ** 1.3 + (rough - 0.35) * CLIFF_ROUGHNESS * Math.min(1, depth * 3);
    return new THREE.Vector3(x + lean.x * reach, y, z + lean.z * reach);
  };
  const grid = Array.from({ length: CLIFF_ROWS + 1 }, (_, row) =>
    Array.from({ length: columns + 1 }, (_, column) => pointAt(column, row)));
  const vertices = grid.map((points, row) => points.map((point, column) => {
    const across = grid[row]![Math.min(columns, column + 1)]!.clone().sub(grid[row]![Math.max(0, column - 1)]!);
    const down = grid[Math.min(CLIFF_ROWS, row + 1)]![column]!.clone().sub(grid[Math.max(0, row - 1)]![column]!);
    const depth = row / CLIFF_ROWS;
    return builder.vertex(point, across.cross(down).normalize(), [0, 0, 0, 0], [-1, direction, tileIndex, 0], [
      1, lower ? 1 - 0.4 * depth ** 2 : 1 - 0.75 * depth,
    ]);
  }));
  for (let row = 0; row < CLIFF_ROWS; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const [a, b] = [vertices[row]![column]!, vertices[row]![column + 1]!];
      const [c, d] = [vertices[row + 1]![column]!, vertices[row + 1]![column + 1]!];
      builder.triangle(a, b, c);
      builder.triangle(b, d, c);
    }
  }
};

/** One mesh for the whole board, tiles in the given order. `bottom` is where the outer cliffs end. */
export const createBoardGeometry = (tiles: readonly BoardTile[], surface: BoardSurface, bottom: number) => {
  const builder = new GeometryBuilder();
  tiles.forEach((tile, index) => {
    addTop(builder, surface, tile, index);
    for (let direction = 0; direction < 6; direction += 1) {
      const neighbor = surface.neighbor(tile, direction);
      if (!neighbor) addCliff(builder, surface, tile, index, direction, bottom);
      // Reach just under the lower tile, whose surface is uneven.
      else if (neighbor.height < tile.height) addCliff(builder, surface, tile, index, direction, neighbor.height - 0.12);
    }
  });
  return builder.build();
};
