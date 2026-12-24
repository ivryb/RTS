/**
 * Writes `maps.bin`, the maps that matches are played on. Run it with `bun run bake:maps` after any
 * change to map generation or to how navigation is built, because clients generate the same maps
 * themselves from the seeds.
 */
import { generateMap } from "../src/map";
import { DUNE77_MAP_PLAYERS } from "../src/multiplayer/protocol";
import { initializeNavigation, RecastNavigation } from "../src/sim/navigation";
import { UNIT_DEFINITIONS } from "../src/sim/unitDefinitions";
import { POSITION_SCALE } from "../src/sim/units";
import { encodeMapPool, type BakedMap } from "./mapPool";

/**
 * Of the first 24 seeds, the ones that clients generate fastest. 15 would be among them, but a deposit on
 * the way to one base makes attacks there slow to plan.
 */
const SEEDS = [1, 3, 5, 6, 7, 10, 11, 12, 13, 14, 16, 18, 20, 21, 23, 24];

export const bakeMap = async (seed: number): Promise<BakedMap> => {
  await initializeNavigation();
  const map = generateMap(seed, DUNE77_MAP_PLAYERS);
  const navigation = new RecastNavigation(map);
  const navigationTiles = navigation.bake(Object.values(UNIT_DEFINITIONS).map(({ radius }) => radius * POSITION_SCALE));
  navigation.destroy();
  return { map, navigationTiles };
};

if (import.meta.main) {
  const maps: BakedMap[] = [];
  for (const seed of SEEDS) {
    const baked = await bakeMap(seed);
    maps.push(baked);
    const file = encodeMapPool([baked]);
    console.log(`seed ${seed}: ${file.length} bytes, ${Bun.gzipSync(file).length} compressed`);
  }
  const pool = encodeMapPool(maps);
  await Bun.write(`${import.meta.dir}/maps.bin`, pool);
  console.log(`${maps.length} maps: ${pool.length} bytes, ${Bun.gzipSync(pool).length} compressed`);
}
