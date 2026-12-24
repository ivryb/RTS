import { createRandom } from "../hex-core";

/** The room one figure takes up: a capsule along the way it faces. Without a spine it is a disc. */
export interface Figure {
  /** Half its width. */
  readonly radius: number;
  /** Half its length beyond the rounded ends. */
  readonly spine: number;
}

/** Where a figure stands, from the hex's centre. */
export interface Slot {
  readonly x: number;
  readonly z: number;
  /** Turn about the vertical axis; 0 faces +z, like the models. */
  readonly yaw: number;
  /** Below 1 when the figures had to shrink to fit together. */
  readonly scale: number;
}

export interface FormationOptions {
  /** No figure reaches further than this from the hex's centre. */
  readonly reach: number;
  /** The way the formation faces, as a `Slot.yaw`. */
  readonly facing: number;
  readonly seed: number;
}

/** Figures abreast in each row, front row first. Neighbouring rows interlock by half a figure. */
const ROWS: readonly (readonly number[])[] = [[1], [2], [1, 2], [2, 2], [2, 3], [3, 3]];
export const MAX_FIGURES = ROWS.length;

interface Point {
  readonly right: number;
  readonly ahead: number;
}

/** Free ground between figures: as much as fits, from an easy stance to shoulder to shoulder. */
const GAPS = [0.34, 0.3, 0.26, 0.22, 0.18, 0.14, 0.1, 0.06];
const TIGHTEST_GAP = GAPS.at(-1)!;
/** Long figures side by side: the middle one leads by this share of their length. */
const WEDGE = 0.1;

/** A formation's shape in figure widths and lengths, centred on its own middle. */
const shapeOf = (count: number, isLong: boolean): Point[] => {
  if (isLong && count === 3) return [{ right: 0, ahead: WEDGE }, { right: -1, ahead: -WEDGE }, { right: 1, ahead: -WEDGE }];
  if (isLong && count === 4) return [{ right: 0, ahead: 0.5 }, { right: -1, ahead: 0 }, { right: 1, ahead: 0 }, { right: 0, ahead: -0.5 }];
  const rows = ROWS[count - 1];
  if (!rows) throw new Error(`A formation holds 1 to ${MAX_FIGURES} figures, not ${count}`);
  return rows.flatMap((abreast, row) => {
    // Rows of equal size would line up in files, so they lean half a figure apart.
    const lean = rows[row + 1] === abreast ? -0.25 : rows[row - 1] === abreast ? 0.25 : 0;
    return Array.from({ length: abreast }, (_, column) => ({
      right: column - (abreast - 1) / 2 + lean,
      ahead: (rows.length - 1) / 2 - row,
    }));
  });
};

const reachOf = (points: readonly Point[], radius: number, spine: number) =>
  Math.max(...points.map(({ right, ahead }) => Math.hypot(right, Math.abs(ahead) + spine))) + radius;

/**
 * Stands figures of one kind together on a hex, as loosely as fits. They never overlap, and the
 * same input always gives the same slots.
 */
export const arrangeFormation = (count: number, { radius, spine }: Figure, { reach, facing, seed }: FormationOptions): Slot[] => {
  const layOut = (gap: number) => {
    const room = radius + gap / 2;
    const points = shapeOf(count, spine > 0).map((point) => ({ right: point.right * 2 * room, ahead: point.ahead * 2 * (room + spine) }));
    return { gap, points, extent: reachOf(points, room, spine) };
  };
  const loosest = GAPS.map(layOut).find(({ extent }) => extent <= reach);
  const { gap, points, extent } = loosest ?? layOut(TIGHTEST_GAP);
  const scale = Math.min(1, reach / extent);
  const slack = (gap / 2) * scale;
  const [sin, cos] = [Math.sin(facing), Math.cos(facing)];
  return points.map((point, index) => {
    // Seeded per figure, so the ones already standing keep their stance when another joins.
    const random = createRandom(seed * 7919 + index * 104729);
    // Turning a long figure moves its ends, which uses up part of the slack.
    const turn = spine > 0 ? Math.min(0.05, (slack * 0.4) / spine) : 0.3;
    const wander = Math.sqrt(random.next()) * slack * (spine > 0 ? 0.5 : 0.9);
    const direction = random.next() * Math.PI * 2;
    const [right, ahead] = [point.right * scale + Math.cos(direction) * wander, point.ahead * scale + Math.sin(direction) * wander];
    return {
      x: ahead * sin + right * cos,
      z: ahead * cos - right * sin,
      yaw: facing + (random.next() * 2 - 1) * turn,
      scale,
    };
  });
};
