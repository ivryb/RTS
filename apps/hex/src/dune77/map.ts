import {
  addHex, createRandom, DIRECTIONS, hexDistance, hexesWithin, hexKey, hexRing, neighbors, reachableHexes, roundHex, scaleHex,
  type Hex, type HexKey, type Random,
} from "../hex-core";
import { TERRAIN, terrainRules, type TerrainKind } from "./terrain";

export interface Tile extends Hex {
  readonly terrain: TerrainKind;
  /** A deposit's rock blocks its hex. A solar vent boosts the Solar Array built on it. */
  readonly feature?: "deposit" | "vent";
}

/** The static board, centred on the origin. Turning it half a circle maps each base onto the other. */
export interface HexMap {
  readonly seed: number;
  readonly tiles: Readonly<Record<HexKey, Tile>>;
  readonly bases: readonly [Hex, Hex];
  /** Open ground for each player's second Command Center, with its own deposit and vent. */
  readonly expansions: readonly [Hex, Hex];
}

/** 17 rows of 19 and 20 hexes in turn. */
export const HALF_ROWS = 8;
export const HALF_WIDTH = 9.5;

/** A hex by its distance from the board's middle, in hex widths, and its row. */
const at = (x: number, r: number): Hex => roundHex(x - r / 2, r);
const xOf = ({ q, r }: Hex) => q + r / 2;

// The first player's side of the plan; the second's is the same turned half a circle, and half of
// all maps are flipped top to bottom. The home base sits in one corner with the expansion up the
// same edge. Three lanes lead across: along the top, through the middle and along the bottom.
const BASE = at(-7, 4);
const EXPANSIONS = [at(-7, -2), at(-6, -2), at(-6.5, -3)];
/** Gaps in the mesas: the expansion's way to the middle, and the home base's. */
const GATES = [at(-3.5, -3), at(-4, -2), at(-4, 2), at(-3.5, 3)];
/** The rows of the top and the middle lane; the bottom one mirrors the top. */
const LANES = [(r: number) => r <= -5, (r: number) => Math.abs(r) <= 3];
/** High ground between both gates, from which Turrets cover either. */
const GATE_PLATEAU = [at(-5, 0), at(-4.5, -1), at(-5.5, 1)];
const GATE_MESA = [at(-4, 0), at(-3.5, 1), at(-3.5, -1)];

export const tileAt = (map: HexMap, hex: Hex): Tile | undefined => map.tiles[hexKey(hex)];

const boardHexes = () => {
  const hexes: Hex[] = [];
  for (let r = -HALF_ROWS; r <= HALF_ROWS; r += 1) {
    for (let x = -HALF_WIDTH; x <= HALF_WIDTH; x += 0.5) {
      if (Number.isInteger(x - r / 2)) hexes.push(at(x, r));
    }
  }
  return hexes;
};

const mirror = (hex: Hex) => scaleHex(hex, -1);
const flip = ({ q, r }: Hex): Hex => ({ q: q + r, r: 0 - r });

type Draft = Map<HexKey, Tile>;

/** Entry cost on the ground with an empty board: what decides whether a map is fair and connected. */
const openGroundCost = (tiles: Draft) => (from: Hex, to: Hex) => {
  const tile = tiles.get(hexKey(to));
  if (!tile || tile.feature === "deposit") return Infinity;
  const climb = Math.max(0, TERRAIN[tile.terrain].elevation - TERRAIN[tiles.get(hexKey(from))!.terrain].elevation);
  return (terrainRules(tile.terrain).moveCost ?? Infinity) + climb;
};

const draftMap = (random: Random) => {
  const hexes = boardHexes();
  const tiles: Draft = new Map(hexes.map((hex) => [hexKey(hex), { ...hex, terrain: "sand" }]));
  /** Sand that later terrain leaves alone. */
  const open = new Set<HexKey>();
  const isFree = (hex: Hex) => {
    const tile = tiles.get(hexKey(hex));
    return tile?.terrain === "sand" && !tile.feature && !open.has(hexKey(hex));
  };
  const bothSides = (hex: Hex) => [hex, mirror(hex)];
  const place = (hex: Hex, change: Partial<Pick<Tile, "terrain" | "feature">>) => {
    if (!isFree(hex)) return;
    for (const side of bothSides(hex)) tiles.set(hexKey(side), { ...tiles.get(hexKey(side))!, ...change });
  };
  const keepOpen = (center: Hex, radius: number) => {
    for (const hex of hexesWithin(center, radius).flatMap(bothSides)) open.add(hexKey(hex));
  };
  // Miners need room around a deposit.
  const placeDeposit = (hex: Hex) => {
    place(hex, { feature: "deposit" });
    keepOpen(hex, 1);
  };
  /** Room for a Command Center with a deposit and a vent two hexes away, and `radius` of building ground. */
  const settle = (center: Hex, radius: number) => {
    const spots = hexRing(center, 2).filter((hex) => isFree(hex) && Math.abs(xOf(hex)) < HALF_WIDTH - 0.5);
    const deposit = random.pick(spots);
    const vent = random.pick(spots.filter((hex) => hexDistance(hex, deposit) >= 2));
    place(vent, { feature: "vent" });
    placeDeposit(deposit);
    keepOpen(center, radius);
  };

  const expansion = random.pick(EXPANSIONS);
  settle(BASE, 2);
  settle(expansion, 1);
  // One contested deposit past the expansion, one past the home base, and one before the middle.
  placeDeposit(random.pick([at(-2, -6), at(-1, -6), at(-1.5, -7), at(-2.5, -7)]));
  placeDeposit(random.pick([at(-3, 6), at(-2, 6), at(-3.5, 7), at(-2.5, 7)]));
  placeDeposit(random.pick([at(-2, 0), at(-1.5, 1), at(-1, 2), at(-2, 2)]));
  place(random.pick([at(0.5, -7), at(1, -8), at(0, -6), at(0, -8)].filter(isFree)), { feature: "vent" });
  place(random.pick([at(-1.5, -1), at(-1, -2), at(-2, -2), at(-0.5, -3)].filter(isFree)), { feature: "vent" });
  for (const gate of GATES) keepOpen(gate, 0);

  /** Grows a connected patch by repeatedly stepping to a random free hex beside it. */
  const growPatch = (terrain: TerrainKind, size: number, starts: readonly Hex[] = hexes) => {
    const free = starts.filter(isFree);
    if (free.length === 0) return;
    const patch = [random.pick(free)];
    place(patch[0]!, { terrain });
    while (patch.length < size) {
      const next = patch.flatMap(neighbors).filter(isFree);
      if (next.length === 0) return;
      patch.push(random.pick(next));
      place(patch.at(-1)!, { terrain });
    }
  };

  for (const hex of GATE_MESA) place(hex, { terrain: "mesa" });
  for (const hex of GATE_PLATEAU) place(hex, { terrain: "plateau" });
  // The range between the top lane and the middle, and by symmetry the one below the middle. A
  // plateau pass cuts it, so whoever holds the pass looks down on both lanes.
  const pass = -1 + random.below(4);
  for (let x = -4; x <= 4; x += 1) {
    const isPass = x === pass || x === pass + 1;
    place(at(x, -4), { terrain: isPass ? "plateau" : "mesa" });
    if (!isPass && random.next() < 0.45) place(at(x + (random.next() < 0.5 ? 0.5 : -0.5), -5), { terrain: "mesa" });
  }
  // Outcrops that narrow the way into the outer lanes from the expansion and from the home base.
  growPatch("mesa", 3, [at(-4.5, -7), at(-5, -6), at(-4, -6)]);
  growPatch("mesa", 2, [at(-5, 6), at(-4.5, 7), at(-5.5, 7)]);
  growPatch("plateau", 3, [at(0, 0)]);
  growPatch("oasis", 3, hexesWithin(at(0, 0), 3));
  // Broken ground in the far corners, away from every route.
  growPatch("mesa", 3, [at(-9, -8), at(-8, -8), at(-8.5, -7)]);
  growPatch("plateau", 3, hexesWithin(expansion, 3));
  growPatch("oasis", 3);
  growPatch("oasis", 2);
  for (const size of [5, 4, 4, 3, 3]) growPatch("dune", size);
  growPatch("mesa", 2);
  return { tiles, expansion };
};

const isPlayable = (tiles: Draft, expansion: Hex) => {
  const stepCost = openGroundCost(tiles);
  const reached = reachableHexes(BASE, Infinity, stepCost);
  const costTo = (hex: Hex) => reached.get(hexKey(hex))?.cost ?? Infinity;
  if (costTo(expansion) > 9 || costTo(mirror(BASE)) > 26) return false;
  // Each lane must lead across the board by itself.
  const isThrough = (isInLane: (r: number) => boolean) => reachableHexes(BASE, Infinity, (from, to) =>
    (Math.abs(xOf(to)) <= 0.5 && !isInLane(to.r) ? Infinity : stepCost(from, to))).has(hexKey(mirror(BASE)));
  if (!LANES.every(isThrough)) return false;
  return [...tiles.values()].every((tile) => {
    if (tile.terrain === "mesa") return true;
    // Two miners need room at every deposit, and no open hex may be walled in.
    if (tile.feature === "deposit") return neighbors(tile).filter((hex) => reached.has(hexKey(hex))).length >= 3;
    return reached.has(hexKey(tile));
  });
};

export const generateMap = (seed: number): HexMap => {
  const random = createRandom(seed);
  for (;;) {
    const { tiles, expansion } = draftMap(random);
    if (!isPlayable(tiles, expansion)) continue;
    const turn = random.next() < 0.5 ? flip : (hex: Hex) => hex;
    const placed = [...tiles.values()].map((tile): Tile => ({ ...tile, ...turn(tile) }));
    return {
      seed,
      tiles: Object.fromEntries(placed.map((tile) => [hexKey(tile), tile])),
      bases: [turn(BASE), turn(mirror(BASE))],
      expansions: [turn(expansion), turn(mirror(expansion))],
    };
  }
};

/** The hex next to `from` that lies closest to `towards`. */
export const neighborTowards = (from: Hex, towards: Hex) =>
  DIRECTIONS.map((direction) => addHex(from, direction))
    .reduce((best, hex) => (hexDistance(hex, towards) < hexDistance(best, towards) ? hex : best));
