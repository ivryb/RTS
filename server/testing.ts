import type { Dune77View } from "../src/multiplayer/protocol";

export const mapPool = await Bun.file(`${import.meta.dir}/maps.bin`).arrayBuffer();

/** What both players see alike. */
export const shared = ({ units, buildings, ...rest }: Dune77View) => ({
  ...rest,
  units: Object.values(units).map(({ id, position, health, facing, order }) => ({ id, position, health, facing, order })),
  buildings: Object.values(buildings).map(({ rallyPoint: _rally, productionQueue: _queue, ...building }) => building),
});
