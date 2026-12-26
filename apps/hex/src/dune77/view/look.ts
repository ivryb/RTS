import type { BoardLook, BoardTile } from "../../hex-render";
import { HALF_ROWS, HALF_WIDTH, type Tile } from "../map";
import type { TerrainKind } from "../terrain";

/** Distance from a hex's centre to a corner, in world units. Every model is scaled to suit. */
export const HEX_SIZE = 2;

/** Half the board's width and depth, its outer cliffs included. */
export const BOARD_EXTENT = {
  x: (HALF_WIDTH + 0.6) * Math.sqrt(3) * HEX_SIZE,
  z: (HALF_ROWS * 1.5 + 1) * HEX_SIZE,
} as const;

export const COLORS = {
  selected: 0xffffff,
  glow: 0xffffff,
  /** Where the selection can go, or put what it makes. */
  range: 0xffffff,
  /** Where a squad can do something other than stand: mine, or join another. */
  offer: 0xf2b63f,
  path: 0xffffff,
  /** What is about to be attacked, and what the opponent does. */
  foe: 0xf0584a,
} as const;

export const terrainTexture = (name: string) => new URL(`../../../../../assets/textures/terrain/${name}.webp`, import.meta.url).href;

// The game's sand scans are grey and tinted at runtime; these stay close to its default tint.
export const BOARD_LOOK: BoardLook = {
  surfaces: [
    { colorUrl: terrainTexture("sand-scan"), size: 9, tint: "hsl(31, 78%, 76%)", brightness: 1.45 },
    { colorUrl: terrainTexture("sand-scan"), size: 5.5, tint: "hsl(35, 82%, 82%)", brightness: 1.55 },
    {
      colorUrl: terrainTexture("biome-oasis-color"), normalUrl: terrainTexture("biome-oasis-normal"), size: 5, normalStrength: 0.35,
      tint: "hsl(82, 46%, 74%)", brightness: 1.45,
    },
    {
      colorUrl: terrainTexture("oxide-weathered-color"), normalUrl: terrainTexture("oxide-weathered-normal"), size: 6, normalStrength: 0.4,
      tint: "hsl(30, 60%, 92%)", brightness: 1.35,
    },
  ],
  cliff: {
    colorUrl: terrainTexture("oxide-cliff-color"), normalUrl: terrainTexture("cliff-side-normal"), size: 4.6, normalStrength: 0.5, brightness: 1.25,
  },
};

const TILE_LOOK: Record<TerrainKind, Omit<BoardTile, "hex">> = {
  sand: { height: 0, surface: 0, relief: "flat" },
  dune: { height: 0, surface: 1, relief: "ripples" },
  oasis: { height: 0, surface: 2, relief: "flat" },
  plateau: { height: 1.05, surface: 3, relief: "flat" },
  mesa: { height: 0.5, surface: 3, relief: "crag" },
};

export const boardTile = ({ q, r, terrain }: Tile): BoardTile => ({ hex: { q, r }, ...TILE_LOOK[terrain] });
export const BOARD_BOTTOM = -1.5;
