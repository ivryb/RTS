export type Armor = "light" | "armored" | "structure";

export interface Weapon {
  readonly damage: number;
  readonly minRange: number;
  readonly maxRange: number;
  /** Damage multipliers by the target's armor. */
  readonly versus: Record<Armor, number>;
}

/** Most units of one kind that share a hex. */
export const SQUAD_MAX = 6;

/** Cost, HP and weapon are per unit; a squad has as many times that as it has units. */
interface PieceRules {
  readonly name: string;
  readonly role: string;
  readonly armor: Armor;
  readonly hp: number;
  readonly weapon?: Weapon;
  readonly titanium: number;
  /** Energy reserved while the piece exists. */
  readonly energy: number;
}

export interface UnitRules extends PieceRules {
  readonly category: "unit";
  readonly moves: number;
  /** Flyers pay 1 per hex, see over everything, and neither gain nor suffer from terrain. */
  readonly flying: boolean;
  /** Keeps its remaining movement after attacking. */
  readonly skirmisher: boolean;
}

export interface BuildingRules extends PieceRules {
  readonly category: "building";
  /** Energy supplied while the building stands. */
  readonly supply: number;
}

export const UNITS = {
  "scout-drone": {
    category: "unit", name: "Scout Drone", role: "Mines and builds", armor: "light", hp: 30, moves: 3,
    flying: false, skirmisher: false, titanium: 40, energy: 0,
  },
  ghostrunner: {
    category: "unit", name: "Ghostrunner", role: "Fast melee flanker", armor: "light", hp: 60, moves: 3,
    flying: false, skirmisher: false, titanium: 35, energy: 1,
    weapon: { damage: 22, minRange: 1, maxRange: 1, versus: { light: 1.5, armored: 1, structure: 0.75 } },
  },
  hornet: {
    category: "unit", name: "Hornet", role: "Flying skirmisher", armor: "light", hp: 45, moves: 4,
    flying: true, skirmisher: true, titanium: 60, energy: 1,
    weapon: { damage: 20, minRange: 1, maxRange: 2, versus: { light: 1, armored: 1, structure: 0.75 } },
  },
  behemoth: {
    category: "unit", name: "Behemoth", role: "Siege artillery", armor: "armored", hp: 120, moves: 2,
    flying: false, skirmisher: false, titanium: 110, energy: 2,
    weapon: { damage: 48, minRange: 2, maxRange: 3, versus: { light: 0.75, armored: 1.25, structure: 1.5 } },
  },
} as const satisfies Record<string, UnitRules>;

export const BUILDINGS = {
  "command-center": {
    category: "building", name: "Command Center", role: "Trains units", armor: "structure", hp: 400,
    titanium: 200, energy: 0, supply: 6,
  },
  turret: {
    category: "building", name: "Turret", role: "Guards nearby ground", armor: "structure", hp: 160,
    titanium: 90, energy: 1, supply: 0,
    weapon: { damage: 45, minRange: 1, maxRange: 2, versus: { light: 1, armored: 1, structure: 0.5 } },
  },
  "solar-array": {
    category: "building", name: "Solar Array", role: "Supplies energy", armor: "structure", hp: 80,
    titanium: 60, energy: 0, supply: 4,
  },
} as const satisfies Record<string, BuildingRules>;

export type UnitKind = keyof typeof UNITS;
export type BuildingKind = keyof typeof BUILDINGS;
export type PieceKind = UnitKind | BuildingKind;

export const UNIT_KINDS = Object.keys(UNITS) as UnitKind[];
export const BUILDING_KINDS = Object.keys(BUILDINGS) as BuildingKind[];

const PIECES: Record<PieceKind, UnitRules | BuildingRules> = { ...UNITS, ...BUILDINGS };

export const pieceRules = (kind: PieceKind) => PIECES[kind];
export const unitRules = (kind: UnitKind): UnitRules => UNITS[kind];
export const buildingRules = (kind: BuildingKind): BuildingRules => BUILDINGS[kind];

export const ECONOMY = {
  startingTitanium: 120,
  /** Per Command Center, at the start of its owner's turn. */
  commandCenterIncome: 25,
  /** Per Scout Drone in a mining squad, at the start of its owner's turn. */
  miningIncome: 15,
  depositTitanium: 900,
  /** Extra energy from a Solar Array standing on a solar vent. */
  ventSupply: 4,
  maxScoutDrones: 10,
  /** Repaired by a squad that holds without having moved or acted. */
  holdRepair: 20,
} as const;

/** What stands beside each Command Center at the start. */
export const STARTING_SQUADS = { ghostrunner: 3, "scout-drone": 2 } as const;
