import { hexDistance, hexKey, neighbors, sameHex, type Hex, type HexKey } from "./hex";

/** Cost of stepping between neighbours; `Infinity` when the step is impossible. Never below 1. */
export type StepCost = (from: Hex, to: Hex) => number;

export interface ReachedHex {
  readonly hex: Hex;
  readonly cost: number;
  readonly previous?: ReachedHex;
}

const search = (start: Hex, stepCost: StepCost, budget: number, goal?: Hex) => {
  const reached = new Map<HexKey, ReachedHex>();
  const frontier = new Map<HexKey, ReachedHex>([[hexKey(start), { hex: start, cost: 0 }]]);
  // Steps cost at least 1, so the distance left never overestimates and A* stays exact.
  const estimate = ({ hex, cost }: ReachedHex) => cost + (goal ? hexDistance(hex, goal) : 0);
  while (frontier.size > 0) {
    // Boards hold a few hundred hexes, where a linear scan beats a heap. Ties go to the hex found
    // first, which keeps paths deterministic.
    let current: ReachedHex | undefined;
    for (const candidate of frontier.values()) {
      if (!current || estimate(candidate) < estimate(current)) current = candidate;
    }
    const key = hexKey(current!.hex);
    frontier.delete(key);
    reached.set(key, current!);
    if (goal && sameHex(current!.hex, goal)) break;
    for (const hex of neighbors(current!.hex)) {
      const nextKey = hexKey(hex);
      if (reached.has(nextKey)) continue;
      const cost = current!.cost + stepCost(current!.hex, hex);
      if (cost > budget || cost === Infinity) continue;
      const known = frontier.get(nextKey);
      if (!known || cost < known.cost) frontier.set(nextKey, { hex, cost, previous: current });
    }
  }
  return reached;
};

/** Every hex within `budget`, the start included, each linked back along its cheapest path. */
export const reachableHexes = (start: Hex, budget: number, stepCost: StepCost): ReadonlyMap<HexKey, ReachedHex> =>
  search(start, stepCost, budget);

/** The hexes walked to get here, start first. */
export const pathTo = (reached: ReachedHex): Hex[] => {
  const path: Hex[] = [];
  for (let at: ReachedHex | undefined = reached; at; at = at.previous) path.unshift(at.hex);
  return path;
};

/** The cheapest path (A*), start and goal included. */
export const findPath = (start: Hex, goal: Hex, stepCost: StepCost) => {
  const found = search(start, stepCost, Infinity, goal).get(hexKey(goal));
  return found && { path: pathTo(found), cost: found.cost };
};
