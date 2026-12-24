import * as THREE from "three";
import { DIRECTIONS, addHex, hexKey, type Hex, type HexKey } from "../hex-core";
import { BoardSurface, createBoardGeometry, type BoardTile } from "./boardGeometry";
import { createBoardMaterial, OVERLAY_ROWS, type BoardLook } from "./boardMaterial";

/** Hexes drawn as one region: a tint inside and light along the outside. */
export interface OverlayArea {
  readonly hexes: readonly Hex[];
  readonly color: number;
  readonly fill: number;
  readonly outline: number;
  /** How far the outline fades inward, in world units. */
  readonly feather: number;
  /** Neighbours the area draws no line against. */
  readonly yieldsTo?: readonly Hex[];
}

/** A mark on one hex: light caught on its bevel, or an even lightening. */
export interface OverlayMark {
  readonly hex: Hex;
  readonly color: number;
  readonly shape: "rim" | "glow";
}

export interface BoardOverlay {
  readonly areas: readonly OverlayArea[];
  readonly marks: readonly OverlayMark[];
}

export interface HexBoardOptions {
  readonly tiles: readonly BoardTile[];
  /** Distance from a hex's centre to a corner. */
  readonly size: number;
  readonly look: BoardLook;
  /** How deep the outer edge of the board reaches. */
  readonly bottom: number;
}

/** A hex board: terrain, grid and tactical overlay in one draw call, plus picking and ground heights. */
export class HexBoard {
  readonly mesh: THREE.Mesh;
  readonly surface: BoardSurface;
  /** Resolves once every texture has loaded. */
  readonly ready: Promise<void>;
  private readonly tiles: readonly BoardTile[];
  private readonly indices: ReadonlyMap<HexKey, number>;
  private readonly overlayData: Uint8Array;
  private readonly overlayTexture: THREE.DataTexture;
  private readonly disposeMaterial: () => void;

  constructor({ tiles, size, look, bottom }: HexBoardOptions) {
    this.tiles = tiles;
    this.indices = new Map(tiles.map((tile, index) => [hexKey(tile.hex), index]));
    this.surface = new BoardSurface(tiles, size);
    const rows = Object.keys(OVERLAY_ROWS).length;
    this.overlayData = new Uint8Array(tiles.length * rows * 4);
    this.overlayTexture = new THREE.DataTexture(this.overlayData, tiles.length, rows);
    this.overlayTexture.needsUpdate = true;
    const { material, ready, dispose } = createBoardMaterial(look, this.overlayTexture, size);
    this.ready = ready;
    this.disposeMaterial = dispose;
    this.mesh = new THREE.Mesh(createBoardGeometry(tiles, this.surface, bottom), material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
  }

  setOverlay({ areas, marks }: BoardOverlay) {
    this.overlayData.fill(0);
    for (const { hexes, color, fill, outline, feather, yieldsTo = [] } of areas) {
      const joined = new Set([...hexes, ...yieldsTo].map(hexKey));
      for (const hex of hexes) {
        const edges = DIRECTIONS.reduce((mask, direction, index) =>
          (joined.has(hexKey(addHex(hex, direction))) ? mask : mask | (1 << index)), 0);
        this.writeTexel(hex, OVERLAY_ROWS.fill, color, fill);
        this.writeTexel(hex, OVERLAY_ROWS.outline, color, outline);
        this.writeTexel(hex, OVERLAY_ROWS.outlineEdges, (edges << 16) | (Math.round(feather * 100) << 8), 1);
      }
    }
    for (const { hex, color, shape } of marks) this.writeTexel(hex, OVERLAY_ROWS[shape], color, 1);
    this.overlayTexture.needsUpdate = true;
  }

  /** The hex under a ray, by whichever part of its top or cliffs the ray meets first. */
  pick(raycaster: THREE.Raycaster): { hex: Hex; distance: number } | undefined {
    const [hit] = raycaster.intersectObject(this.mesh, false);
    if (!hit?.face) return undefined;
    const tile = this.tiles[this.mesh.geometry.getAttribute("cell").getZ(hit.face.a)]!;
    return { hex: tile.hex, distance: hit.distance };
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.disposeMaterial();
    this.overlayTexture.dispose();
  }

  private writeTexel(hex: Hex, row: number, color: number, alpha: number) {
    const index = this.indices.get(hexKey(hex));
    if (index === undefined) return;
    this.overlayData.set(
      [(color >> 16) & 255, (color >> 8) & 255, color & 255, Math.round(alpha * 255)],
      (row * this.tiles.length + index) * 4,
    );
  }
}
