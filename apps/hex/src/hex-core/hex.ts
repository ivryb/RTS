/**
 * Axial coordinates for pointy-top hexes. On the ground plane, x grows with q and half as fast
 * with r, and z grows with r. `size` is always the distance from a hex's centre to a corner.
 */
export interface Hex {
  readonly q: number;
  readonly r: number;
}

export type HexKey = `${number},${number}`;

/** Direction i points at 60° * i from +x towards +z, so edge i faces neighbour i. */
export const DIRECTIONS = [
  { q: 1, r: 0 },
  { q: 0, r: 1 },
  { q: -1, r: 1 },
  { q: -1, r: 0 },
  { q: 0, r: -1 },
  { q: 1, r: -1 },
] as const satisfies readonly Hex[];

export const hexKey = ({ q, r }: Hex): HexKey => `${q},${r}`;
export const sameHex = (a: Hex, b: Hex) => a.q === b.q && a.r === b.r;
export const addHex = (a: Hex, b: Hex): Hex => ({ q: a.q + b.q, r: a.r + b.r });
// Adding 0 turns -0 into 0, which would otherwise break equality checks.
export const scaleHex = (hex: Hex, factor: number): Hex => ({ q: hex.q * factor + 0, r: hex.r * factor + 0 });

export const neighbors = (hex: Hex): Hex[] => DIRECTIONS.map((direction) => addHex(hex, direction));

export const hexDistance = (a: Hex, b: Hex) => {
  const q = a.q - b.q;
  const r = a.r - b.r;
  return (Math.abs(q) + Math.abs(r) + Math.abs(q + r)) / 2;
};

/** The hexes exactly `radius` away, in walking order around the centre. */
export const hexRing = (center: Hex, radius: number): Hex[] => {
  if (radius === 0) return [{ q: center.q, r: center.r }];
  const ring: Hex[] = [];
  let hex = addHex(center, scaleHex(DIRECTIONS[4], radius));
  for (const direction of DIRECTIONS) {
    for (let step = 0; step < radius; step += 1) {
      hex = addHex(hex, direction);
      ring.push(hex);
    }
  }
  return ring;
};

/** The centre and every hex up to `radius` away, nearest first. */
export const hexesWithin = (center: Hex, radius: number): Hex[] =>
  Array.from({ length: radius + 1 }, (_, distance) => hexRing(center, distance)).flat();

/** The hex containing a fractional axial position. */
export const roundHex = (q: number, r: number): Hex => {
  const s = -q - r;
  let roundedQ = Math.round(q);
  let roundedR = Math.round(r);
  const errorQ = Math.abs(roundedQ - q);
  const errorR = Math.abs(roundedR - r);
  const errorS = Math.abs(Math.round(s) - s);
  if (errorQ > errorR && errorQ > errorS) roundedQ = -roundedR - Math.round(s);
  else if (errorR > errorS) roundedR = -roundedQ - Math.round(s);
  return { q: roundedQ + 0, r: roundedR + 0 };
};

export const hexToPlane = ({ q, r }: Hex, size: number) => ({
  x: Math.sqrt(3) * size * (q + r / 2),
  z: 1.5 * size * r,
});

export const planeToHex = (x: number, z: number, size: number) => {
  const r = z / (1.5 * size);
  return roundHex(x / (Math.sqrt(3) * size) - r / 2, r);
};
