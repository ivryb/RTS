import type { Figure } from "../../hex-render";
import type { PieceKind } from "../pieces";

/** One model of a piece as it stands on the board, in world units; its scale is in `models.ts`. */
export interface FigureLook extends Figure {
  /** Raises it above the height its model hovers at. */
  readonly lift: number;
  /** Its highest point above the ground. */
  readonly top: number;
  /** Where shots leave and arrive. */
  readonly middle: number;
  /** From the centre to the muzzle. */
  readonly reach: number;
  readonly secondsPerHex: number;
}

/** Radius and spine of the units are measured from their models. */
export const FIGURES: Record<PieceKind, FigureLook> = {
  "scout-drone": { radius: 0.4, spine: 0, lift: 0.1, top: 1, middle: 0.77, reach: 0.35, secondsPerHex: 0.24 },
  ghostrunner: { radius: 0.3, spine: 0, lift: 0, top: 1.05, middle: 0.58, reach: 0.25, secondsPerHex: 0.26 },
  hornet: { radius: 0.46, spine: 0.32, lift: 0.1, top: 1.2, middle: 0.9, reach: 0.6, secondsPerHex: 0.2 },
  behemoth: { radius: 0.6, spine: 0.34, lift: 0, top: 1.3, middle: 0.9, reach: 0.54, secondsPerHex: 0.38 },
  "command-center": { radius: 1.35, spine: 0, lift: 0, top: 2.7, middle: 1.05, reach: 0, secondsPerHex: 0 },
  turret: { radius: 1.1, spine: 0, lift: 0, top: 1.9, middle: 1.1, reach: 1.15, secondsPerHex: 0 },
  "solar-array": { radius: 1.1, spine: 0, lift: 0, top: 1.85, middle: 0.7, reach: 0, secondsPerHex: 0 },
};

/** How far from its centre a formation may reach; a hex's edges are 1.73 away. */
export const FORMATION_REACH = 1.62;
