import type { Dune77View } from "../src/multiplayer/protocol";

export const mapPool = await Bun.file(`${import.meta.dir}/maps.bin`).arrayBuffer();

/** A view without what only its own player may know, so the opponent's view of the same units and buildings equals it. */
export const shared = ({ units, buildings, seed, tick, seats }: Dune77View) => ({
  seed,
  tick,
  seats,
  units: Object.values(units).map(({ id, position, health, facing, order }) => ({ id, position, health, facing, order })),
  buildings: Object.values(buildings).map(({ rallyPoint: _rally, productionQueue: _queue, ...building }) => building),
});
