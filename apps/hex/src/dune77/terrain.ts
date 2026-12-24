export interface TerrainRules {
  readonly name: string;
  /** Movement points to enter on the ground; undefined when nothing can enter. */
  readonly moveCost?: number;
  /** Climbing a level costs one more movement point. Higher ground also blocks line of sight. */
  readonly elevation: number;
  /** Share of incoming damage a ground unit standing here avoids. */
  readonly cover: number;
  readonly buildable: boolean;
}

export const TERRAIN = {
  sand: { name: "Open sand", moveCost: 1, elevation: 0, cover: 0, buildable: true },
  dune: { name: "Dunes", moveCost: 2, elevation: 0, cover: 0, buildable: false },
  oasis: { name: "Oasis scrub", moveCost: 2, elevation: 0, cover: 0.3, buildable: false },
  plateau: { name: "Plateau", moveCost: 1, elevation: 1, cover: 0, buildable: true },
  mesa: { name: "Mesa", elevation: 2, cover: 0, buildable: false },
} as const satisfies Record<string, TerrainRules>;

export type TerrainKind = keyof typeof TERRAIN;

export const terrainRules = (kind: TerrainKind): TerrainRules => TERRAIN[kind];

export const CLIMB_COST = 1;
/** Firing down a level adds this share of damage; firing up a level loses it. */
export const HIGH_GROUND = 0.25;
