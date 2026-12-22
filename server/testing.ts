import type { Dune77View } from "./dune77";

/** What both players see alike. */
export const shared = ({ units, buildings, ...rest }: Dune77View) => ({
  ...rest,
  units: Object.values(units).map(({ id, position, health, facing, order }) => ({ id, position, health, facing, order })),
  buildings: Object.values(buildings).map(({ rallyPoint: _rally, productionQueue: _queue, ...building }) => building),
});
