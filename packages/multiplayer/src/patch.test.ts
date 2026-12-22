import { expect, test } from "bun:test";
import { apply, diff } from "./patch";

type Json = { [key: string]: unknown };

/** Small deterministic generator, so a failure can be replayed from its seed. */
const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

// "constructor" and "toString" exist on every object's prototype and must still count as absent.
const keys = ["a", "b", "c", "unit-1", "unit-2", "constructor", "toString"];

const randomValue = (random: () => number, depth: number): unknown => {
  const kind = Math.floor(random() * (depth > 0 ? 6 : 4));
  if (kind === 0) return Math.floor(random() * 4);
  if (kind === 1) return random() < 0.5;
  if (kind === 2) return ["", "idle", "moving"][Math.floor(random() * 3)];
  if (kind === 3) return Array.from({ length: Math.floor(random() * 3) }, () =>
    depth > 0 ? randomValue(random, depth - 1) : Math.floor(random() * 3));
  return randomObject(random, depth - 1);
};

const randomObject = (random: () => number, depth: number): Json => Object.fromEntries(
  keys.filter(() => random() < 0.5).map((key) => [key, randomValue(random, depth)]),
);

/** Keeps most fields, so that nested merges are exercised and not only replacements. */
const mutate = (random: () => number, value: Json): Json => {
  const next = structuredClone(value);
  for (const key of keys) {
    const roll = random();
    const current = Object.hasOwn(next, key) ? next[key] : undefined;
    if (roll < 0.15) delete next[key];
    else if (roll < 0.35) next[key] = randomValue(random, 2);
    else if (typeof current === "object" && current !== null && !Array.isArray(current)) {
      next[key] = mutate(random, { ...current });
    }
  }
  return next;
};

test("applying a diff over the wire always reproduces the next view", () => {
  for (let seed = 0; seed < 5_000; seed += 1) {
    const random = randomFrom(seed);
    const prev = randomObject(random, 3);
    const next = random() < 0.2 ? randomObject(random, 3) : mutate(random, prev);
    const before = structuredClone(prev);
    const patch = JSON.parse(JSON.stringify(diff(prev, next))) as Json;
    expect(apply(prev, patch), `seed ${seed}`).toEqual(next);
    expect(prev, `seed ${seed}`).toEqual(before);
    expect(diff(next, structuredClone(next)), `seed ${seed}`).toEqual({});
  }
});

test("a patch holds only the fields that changed", () => {
  const prev = {
    tick: 1,
    units: {
      a: { x: 1, y: 1, tags: ["scout"] },
      b: { x: 2, y: 2, tags: [] },
      c: { x: 3, y: 3, tags: [] },
    },
  };
  const next = {
    tick: 2,
    units: {
      a: { x: 5, y: 1, tags: ["scout"] },
      b: { x: 2, y: 2, tags: [] },
      d: { x: 4, y: 4, tags: ["new"] },
    },
  };
  expect(diff<object>(prev, next)).toEqual({
    tick: 2,
    units: { a: { x: 5 }, c: null, d: { x: 4, y: 4, tags: ["new"] } },
  });
});

test("an array changes as a whole, and an object can replace or be replaced by one", () => {
  expect(diff({ path: [1, { x: 1 }] }, { path: [1, { x: 2 }] })).toEqual({ path: [1, { x: 2 }] });
  expect(apply<object>({ a: [1] }, diff<object>({ a: [1] }, { a: {} }))).toEqual({ a: {} });
  expect(apply<object>({ a: { b: 1 } }, diff<object>({ a: { b: 1 } }, { a: [2] }))).toEqual({ a: [2] });
});

test("an undefined field counts as absent", () => {
  const prev: { target?: string } = { target: "a" };
  expect(diff(prev, { target: undefined })).toEqual({ target: null });
  expect(diff({}, { target: undefined })).toEqual({});
});

test("values a patch cannot carry are reported by path", () => {
  expect(() => diff<object>({}, { units: { a: { target: null } } })).toThrow('"units.a.target" is null');
  expect(() => diff({ x: 1 }, { x: NaN })).toThrow('"x" is NaN');
});

test("applying a patch shares the parts that did not change", () => {
  const prev = { units: { a: { x: 1 }, b: { x: 2 } } };
  const next = apply(prev, { units: { a: { x: 3 } } });
  expect(next.units.b).toBe(prev.units.b);
});
