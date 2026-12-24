import { describe, expect, test } from "bun:test";
import { arrangeFormation, MAX_FIGURES, type Figure, type Slot } from "../src/hex-render/formations";
import { SQUAD_MAX, UNIT_KINDS } from "../src/dune77/pieces";
import { FIGURES, FORMATION_REACH } from "../src/dune77/view/figures";
import { HEX_SIZE } from "../src/dune77/view/look";

const INNER_RADIUS = (Math.sqrt(3) / 2) * HEX_SIZE;
const FACINGS = [0, Math.PI / 2, -Math.PI / 2, 0.7];
const SEEDS = [1, 2, 3, 12, 77];

/** Points close together along a figure's middle line; with its radius they cover all of it. */
const spineOf = ({ spine }: Figure, { x, z, yaw, scale }: Slot) =>
  (spine === 0 ? [0] : Array.from({ length: 41 }, (_, step) => (step / 20 - 1) * spine * scale))
    .map((along) => ({ x: x + Math.sin(yaw) * along, z: z + Math.cos(yaw) * along }));

describe("formations", () => {
  test("there is a formation for every squad size", () => {
    expect(MAX_FIGURES).toBeGreaterThanOrEqual(SQUAD_MAX);
  });

  for (const kind of UNIT_KINDS) {
    test(`1 to ${SQUAD_MAX} of ${kind} stand apart and inside the hex`, () => {
      const figure = FIGURES[kind];
      for (let count = 1; count <= SQUAD_MAX; count += 1) for (const facing of FACINGS) for (const seed of SEEDS) {
        const slots = arrangeFormation(count, figure, { reach: FORMATION_REACH, facing, seed });
        expect(slots).toHaveLength(count);
        const placed = slots.map((slot) => ({ radius: figure.radius * slot.scale, points: spineOf(figure, slot) }));
        placed.forEach(({ radius, points }, index) => {
          for (const { x, z } of points) expect(Math.hypot(x, z) + radius).toBeLessThan(INNER_RADIUS);
          for (const other of placed.slice(index + 1)) {
            const apart = Math.min(...points.flatMap((a) => other.points.map((b) => Math.hypot(a.x - b.x, a.z - b.z))));
            expect(apart).toBeGreaterThan(radius + other.radius);
          }
        });
      }
    });
  }

  test("the same input gives the same slots, and another seed gives another stance", () => {
    const arrange = (seed: number) => arrangeFormation(5, FIGURES.ghostrunner, { reach: FORMATION_REACH, facing: 1, seed });
    expect(arrange(5)).toEqual(arrange(5));
    expect(arrange(5)).not.toEqual(arrange(6));
  });

  test("light squads keep their size up to the limit", () => {
    for (const kind of ["ghostrunner", "scout-drone"] as const) {
      for (const { scale } of arrangeFormation(SQUAD_MAX, FIGURES[kind], { reach: FORMATION_REACH, facing: 0, seed: 1 })) expect(scale).toBe(1);
    }
  });
});
