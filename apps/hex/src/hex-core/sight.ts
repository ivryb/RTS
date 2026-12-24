import { hexDistance, roundHex, type Hex } from "./hex";

/** Hexes crossed between two centres, both included. `nudge` picks a side where the line runs along an edge. */
export const hexLine = (from: Hex, to: Hex, nudge: 1 | -1 = 1): Hex[] => {
  const steps = hexDistance(from, to);
  return Array.from({ length: steps + 1 }, (_, step) => {
    const ratio = steps === 0 ? 0 : step / steps;
    return roundHex(
      from.q + (to.q - from.q) * ratio + nudge * 1e-6,
      from.r + (to.r - from.r) * ratio + nudge * 2e-6,
    );
  });
};

/** Whether nothing between the two hexes blocks. A line along an edge is clear if either side is. */
export const hasLineOfSight = (from: Hex, to: Hex, blocks: (hex: Hex) => boolean) =>
  ([1, -1] as const).some((nudge) => !hexLine(from, to, nudge).slice(1, -1).some(blocks));
