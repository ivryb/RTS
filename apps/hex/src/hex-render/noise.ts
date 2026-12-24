const hash = (x: number, y: number) => {
  let value = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
};

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Smooth value noise from 0 to 1 with a feature size of about one unit. */
export const noise2 = (x: number, y: number) => {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smooth(x - x0);
  const ty = smooth(y - y0);
  const top = hash(x0, y0) * (1 - tx) + hash(x0 + 1, y0) * tx;
  const bottom = hash(x0, y0 + 1) * (1 - tx) + hash(x0 + 1, y0 + 1) * tx;
  return top * (1 - ty) + bottom * ty;
};

/** Three octaves of noise, from 0 to 1. */
export const fractalNoise = (x: number, y: number) =>
  (noise2(x, y) * 4 + noise2(x * 2.03 + 17, y * 2.03 + 5) * 2 + noise2(x * 4.1 + 3, y * 4.1 + 29)) / 7;
