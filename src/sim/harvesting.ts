import type { SimPoint } from "./units";

/** Positions and footprint radii use simulation millimetres; resource amounts are whole units. */
export interface TitaniumDepositState {
  id: string;
  position: SimPoint;
  radius: number;
  amount: number;
  initialAmount: number;
}

export type HarvestState = { depositId: string } & (
  | { phase: "to-deposit" | "extracting"; workPosition: SimPoint }
  | { phase: "to-dropoff"; dropoffId: string; workPosition: SimPoint }
  | { phase: "waiting-deposit" | "waiting-dropoff" }
);

/**
 * How far, in metres, the sand and pebbles banked around a deposit reach past its rock. The map keeps
 * room for all of it and the model is drawn that wide, but only the rock inside blocks the way.
 */
export const ORE_SAND_RIM = 1;

/** What each side of a skirmish has in stock when the match starts. */
export const STARTING_TITANIUM = 250;
export const SCOUT_TITANIUM_CAPACITY = 20;
export const TITANIUM_PER_EXTRACTION = 2;
export const EXTRACTION_INTERVAL_TICKS = 5;
