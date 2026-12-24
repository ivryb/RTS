import type { GeneratedMap } from "../src/map";
import type { NavigationTiles } from "../src/sim/navigation";

/** The parts of a generated map that a match uses. The rest is only for drawing it. */
export type MatchMap = Pick<
  GeneratedMap,
  "seed" | "size" | "segments" | "trianglePattern" | "heights" | "placement" | "startingLocations" | "titaniumDeposits"
>;

export interface BakedMap {
  map: MatchMap;
  navigationTiles: NavigationTiles;
}

/** A map without its binary data, which follows the list of these in the same order. */
type MapHeader = Omit<MatchMap, "heights" | "placement"> & {
  placement: Omit<MatchMap["placement"], "flags">;
  navigationTiles: { radius: number; bytes: number }[];
};

const LENGTH_BYTES = Uint32Array.BYTES_PER_ELEMENT;

/** Heights are read in place, and typed arrays can only start at a multiple of their element size. */
const aligned = (bytes: number) => Math.ceil(bytes / Float32Array.BYTES_PER_ELEMENT) * Float32Array.BYTES_PER_ELEMENT;

/** The file is the length of the headers, the headers as JSON, and then each map's binary data. */
export const encodeMapPool = (maps: readonly BakedMap[]): Uint8Array<ArrayBuffer> => {
  const headers = maps.map(({ map, navigationTiles }): MapHeader => ({
    seed: map.seed,
    size: map.size,
    segments: map.segments,
    trianglePattern: map.trianglePattern,
    startingLocations: map.startingLocations,
    titaniumDeposits: map.titaniumDeposits,
    placement: { size: map.placement.size, resolution: map.placement.resolution },
    navigationTiles: [...navigationTiles].map(([radius, { length }]) => ({ radius, bytes: length })),
  }));
  const json = new TextEncoder().encode(JSON.stringify(headers));
  const sections = [
    new Uint8Array(Uint32Array.of(json.length).buffer),
    json,
    ...maps.flatMap(({ map: { heights, placement }, navigationTiles }) => [
      new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength),
      placement.flags,
      ...navigationTiles.values(),
    ]),
  ];
  const file = new Uint8Array(sections.reduce((total, { length }) => total + aligned(length), 0));
  let offset = 0;
  for (const section of sections) {
    file.set(section, offset);
    offset += aligned(section.length);
  }
  return file;
};

/** The maps are views into `file`, so matches on the same map share it. */
export const decodeMapPool = (file: ArrayBuffer): BakedMap[] => {
  let offset = 0;
  /** Moves past the next section, and returns where it starts. */
  const skip = (bytes: number) => {
    const start = offset;
    offset += aligned(bytes);
    return start;
  };
  const [jsonLength] = new Uint32Array(file, skip(LENGTH_BYTES), 1);
  const json = new TextDecoder().decode(new Uint8Array(file, skip(jsonLength!), jsonLength));
  return (JSON.parse(json) as MapHeader[]).map(({ navigationTiles, placement, ...map }) => {
    const heights = (map.segments + 1) ** 2;
    const flags = placement.resolution ** 2;
    return {
      map: {
        ...map,
        heights: new Float32Array(file, skip(heights * Float32Array.BYTES_PER_ELEMENT), heights),
        placement: { ...placement, flags: new Uint8Array(file, skip(flags), flags) },
      },
      navigationTiles: new Map(navigationTiles.map(({ radius, bytes }) =>
        [radius, new Uint8Array(file, skip(bytes), bytes)])),
    };
  });
};
