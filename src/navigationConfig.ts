export const NAVIGATION_CELL_SIZE = 0.5;
export const NAVIGATION_CELL_HEIGHT = 0.1;
export const MAXIMUM_WALKABLE_SLOPE = 40;
export const NAVIGATION_CLEARANCE = 0.15;
/** Cells by which Recast may cut a corner when it simplifies the outline of an obstacle. */
export const NAVIGATION_SIMPLIFICATION_CELLS = 1.3;
export const NAVIGATION_OUTLINE_ERROR = NAVIGATION_SIMPLIFICATION_CELLS * NAVIGATION_CELL_SIZE;
export const GROUND_NAVIGATION_RADII = [0.5, 1.6] as const;

export const MAXIMUM_GROUND_CLEARANCE = Math.ceil(
  Math.max(...GROUND_NAVIGATION_RADII) / NAVIGATION_CELL_SIZE,
) * NAVIGATION_CELL_SIZE;
