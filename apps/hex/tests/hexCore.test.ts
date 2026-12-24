import { describe, expect, test } from "bun:test";
import {
  createRandom, DIRECTIONS, findPath, hasLineOfSight, hexDistance, hexesWithin, hexKey, hexLine, hexRing, hexToPlane,
  LocalTurnSession, neighbors, pathTo, planeToHex, reachableHexes,
  type Hex, type HexKey, type StepCost, type TurnGameDefinition,
} from "../src/hex-core";

const origin: Hex = { q: 0, r: 0 };
const at = (q: number, r: number): Hex => ({ q, r });

describe("coordinates", () => {
  test("the six neighbours are one step away and 60 degrees apart", () => {
    expect(neighbors(origin)).toHaveLength(6);
    DIRECTIONS.forEach((direction, index) => {
      const { x, z } = hexToPlane(direction, 1);
      expect(hexDistance(origin, direction)).toBe(1);
      expect(Math.hypot(x, z)).toBeCloseTo(Math.sqrt(3));
      expect((Math.atan2(z, x) * 180 / Math.PI + 360) % 360).toBeCloseTo(index * 60);
    });
  });

  test("distance counts steps in every direction", () => {
    expect(hexDistance(origin, at(3, 0))).toBe(3);
    expect(hexDistance(origin, at(3, -3))).toBe(3);
    expect(hexDistance(origin, at(2, 2))).toBe(4);
    expect(hexDistance(at(-2, 1), at(3, -4))).toBe(5);
  });

  test("a ring holds 6 hexes per step of radius, and rings add up to the area", () => {
    for (const radius of [1, 2, 4]) {
      const ring = hexRing(at(2, -1), radius);
      expect(new Set(ring.map(hexKey)).size).toBe(6 * radius);
      expect(ring.every((hex) => hexDistance(hex, at(2, -1)) === radius)).toBe(true);
    }
    expect(hexesWithin(origin, 3)).toHaveLength(37);
  });

  test("points on the plane map back to the hex that contains them", () => {
    for (const hex of hexesWithin(origin, 4)) {
      const { x, z } = hexToPlane(hex, 2);
      expect(planeToHex(x + 0.9, z - 1.1, 2)).toEqual(hex);
    }
  });
});

describe("paths", () => {
  const wall = new Set([at(1, -1), at(1, 0), at(0, 1)].map(hexKey));
  const stepCost: StepCost = (_, to) => {
    if (hexDistance(origin, to) > 4 || wall.has(hexKey(to))) return Infinity;
    return hexKey(to) === "-1,1" ? 5 : 1;
  };

  test("A* walks around walls and avoids costly ground", () => {
    const found = findPath(origin, at(2, 0), stepCost)!;
    expect(found.path[0]).toEqual(origin);
    expect(found.path.at(-1)).toEqual(at(2, 0));
    expect(found.path.some((hex) => wall.has(hexKey(hex)))).toBe(false);
    for (let index = 1; index < found.path.length; index += 1) {
      expect(hexDistance(found.path[index - 1]!, found.path[index]!)).toBe(1);
    }
    expect(found.cost).toBe(5);
  });

  test("A* agrees with an exhaustive search everywhere", () => {
    const reached = reachableHexes(origin, Infinity, stepCost);
    expect(reached.size).toBe(61 - wall.size);
    for (const { hex, cost } of reached.values()) expect(findPath(origin, hex, stepCost)!.cost).toBe(cost);
  });

  test("an enclosed goal has no path", () => {
    expect(findPath(origin, at(2, 0), (_, to) => (hexDistance(to, at(2, 0)) === 1 ? Infinity : hexDistance(origin, to) > 6 ? Infinity : 1)))
      .toBeUndefined();
  });

  test("reach stops at the budget and remembers how to get there", () => {
    const reached = reachableHexes(origin, 2, stepCost);
    expect([...reached.values()].every(({ cost }) => cost <= 2)).toBe(true);
    expect(reached.has("-1,1")).toBe(false);
    expect(pathTo(reached.get("0,-2")!)).toEqual([origin, at(0, -1), at(0, -2)]);
  });
});

describe("line of sight", () => {
  const blockedBy = (...keys: HexKey[]) => (hex: Hex) => keys.includes(hexKey(hex));

  test("a line starts and ends on its hexes and never jumps", () => {
    const line = hexLine(at(-2, 1), at(3, -1));
    expect(line[0]).toEqual(at(-2, 1));
    expect(line.at(-1)).toEqual(at(3, -1));
    for (let index = 1; index < line.length; index += 1) expect(hexDistance(line[index - 1]!, line[index]!)).toBe(1);
  });

  test("a hex in between blocks, the two ends do not", () => {
    expect(hasLineOfSight(origin, at(3, 0), blockedBy("1,0"))).toBe(false);
    expect(hasLineOfSight(origin, at(3, 0), blockedBy("0,0", "3,0"))).toBe(true);
  });

  test("a shot along an edge needs only one free side", () => {
    // From (0,0) to (1,1) the line runs between (1,0) and (0,1).
    expect(hasLineOfSight(origin, at(1, 1), blockedBy("1,0"))).toBe(true);
    expect(hasLineOfSight(origin, at(1, 1), blockedBy("0,1"))).toBe(true);
    expect(hasLineOfSight(origin, at(1, 1), blockedBy("1,0", "0,1"))).toBe(false);
  });
});

test("the same seed gives the same random sequence", () => {
  const draw = (seed: number) => {
    const random = createRandom(seed);
    return Array.from({ length: 50 }, () => random.next());
  };
  expect(draw(77)).toEqual(draw(77));
  expect(draw(77)).not.toEqual(draw(78));
  expect(draw(77).every((value) => value >= 0 && value < 1)).toBe(true);
});

describe("LocalTurnSession", () => {
  // Players take 1 or 2 from a pile in turn; whoever empties it wins.
  interface Pile { left: number; seat: number }
  const nim: TurnGameDefinition<{ stones: number }, Pile, number, string> = {
    create: ({ stones }) => ({ left: stones, seat: 0 }),
    seatToMove: ({ left, seat }) => (left > 0 ? seat : undefined),
    legalActions: ({ left }) => [1, 2].filter((take) => take <= left),
    apply: ({ left, seat }, take) => (take === 1 || take === 2) && take <= left
      ? { ok: true, state: { left: left - take, seat: 1 - seat }, events: [`${seat} took ${take}`] }
      : { ok: false, reason: "Take 1 or 2" },
  };

  test("publishes every action, the agent's included, in version order", async () => {
    const session = new LocalTurnSession({
      definition: nim, setup: { stones: 5 }, seats: [0], agents: new Map([[1, () => 1]]),
    });
    const seen: [number, number, readonly string[]][] = [];
    session.subscribe(({ action, events, snapshot }) => seen.push([snapshot.version, action, events]));
    expect(await session.dispatch(2)).toEqual({ ok: true });
    expect(seen).toEqual([[1, 2, ["0 took 2"]], [2, 1, ["1 took 1"]]]);
    expect(session.getSnapshot()).toEqual({ version: 2, state: { left: 2, seat: 0 } });
    expect(session.getLegalActions()).toEqual([1, 2]);
  });

  test("refuses illegal actions and unowned turns without changing anything", async () => {
    const session = new LocalTurnSession({ definition: nim, setup: { stones: 5 }, seats: [0] });
    const before = session.getSnapshot();
    expect(await session.dispatch(3)).toEqual({ ok: false, reason: "Take 1 or 2" });
    expect(session.getSnapshot()).toBe(before);
    await session.dispatch(1);
    expect(session.getLegalActions()).toEqual([]);
    expect((await session.dispatch(1)).ok).toBe(false);
  });

  test("one client can play both seats, and stops hearing updates once it unsubscribes", async () => {
    const session = new LocalTurnSession({ definition: nim, setup: { stones: 3 }, seats: [0, 1] });
    let updates = 0;
    const unsubscribe = session.subscribe(() => { updates += 1; });
    await session.dispatch(1);
    unsubscribe();
    expect(await session.dispatch(2)).toEqual({ ok: true });
    expect(updates).toBe(1);
    expect(session.getLegalActions()).toEqual([]);
  });
});
