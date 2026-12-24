import { generateMap, type GeneratedMap } from "../src/map";
import { generateMapLayout, type MapLayout, type PlayerCount } from "../src/mapGenerators";

const memoize = <Value>(generate: (seed: number, players: PlayerCount) => Value) => {
  const values = new Map<string, Value>();
  return (seed: number, players: PlayerCount): Value => {
    const key = `${seed}:${players}`;
    let value = values.get(key);
    if (!value) {
      value = generate(seed, players);
      values.set(key, value);
    }
    return value;
  };
};

/**
 * Real generated terrain. Generation takes seconds, so tests that only read a map share one per
 * seed and player count. A test that generates or changes a map calls the generator itself.
 */
export const sharedMap: (seed: number, players: PlayerCount) => GeneratedMap = memoize(generateMap);
export const sharedLayout: (seed: number, players: PlayerCount) => MapLayout = memoize(
  (seed, players) => generateMapLayout({ generator: "multiplayer", seed, players }),
);
