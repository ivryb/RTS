import { beforeAll, expect, test } from "bun:test";
import { createCombatProofEncounter, ENEMY_PLAYER_ID } from "../src/combatProofEncounter";
import type { PlayerCount } from "../src/mapGenerators";
import { initializeNavigation } from "../src/sim/navigation";
import { createTrainedUnitState } from "../src/sim/production";
import { LocalUnitSimulation, POSITION_SCALE, toSimPoint, type UnitState } from "../src/sim/units";
import { LOCAL_PLAYER_ID } from "../src/unitSystem";
import { sharedMap } from "./generatedMaps";

beforeAll(() => initializeNavigation());

// Seeds 8 and 59 ran out of layout attempts and threw. On the others, Recast's route cut the
// corner of a deposit or a Command Center by a few centimetres, and the unit ignored the order.
const maps: [seed: number, players: PlayerCount][] = [
  ...[8, 59, 15, 29, 31, 40].map((seed): [number, PlayerCount] => [seed, 2]),
  [29, 6],
];

test.each(maps)("on seed %i for %i players, every unit can cross the map to the other base", (seed, players) => {
  const map = sharedMap(seed, players);
  const { buildings } = createCombatProofEncounter(map);
  const owners = [LOCAL_PLAYER_ID, ENEMY_PLAYER_ID];
  /** A spot `ahead` of a base's Command Center, toward the middle of the map, and `side` of that line. */
  const near = ({ x, z }: { x: number; z: number }, ahead: number, side = 0) => {
    const reach = Math.hypot(x, z);
    return toSimPoint(x - (x * ahead - z * side) / reach, z - (z * ahead + x * side) / reach);
  };
  const kinds = [["scout-drone", -3.2], ["ghostrunner", -1.2], ["ghostrunner", 1.2], ["behemoth", 5]] as const;
  const units = buildings.flatMap((base, index) => kinds.map(([kind, side], slot): UnitState => createTrainedUnitState({
    id: `${owners[index]}-${slot}`, kind, ownerId: owners[index]!, position: near(base, 9, side), facing: 0,
  })));
  const simulation = new LocalUnitSimulation(units, buildings.map((building) => ({
    id: building.id, kind: building.kind, ownerId: building.ownerId, rotation: building.rotation,
    position: toSimPoint(building.x, building.z),
    radius: building.radius * POSITION_SCALE,
    attackRadius: building.attackRadius * POSITION_SCALE,
    health: building.health, maxHealth: building.health,
    lifecycle: "active", constructionProgress: 1,
  })), map, { titaniumDeposits: map.titaniumDeposits });
  try {
    for (const [index, ownerId] of owners.entries()) {
      const target = near(buildings[1 - index]!, 10);
      for (const unit of units.filter((unit) => unit.ownerId === ownerId)) {
        simulation.dispatch(ownerId, { type: "move", unitIds: [unit.id], target });
        const end = simulation.snapshot().find(({ id }) => id === unit.id)!.path.at(-1);
        expect(end && Math.hypot(end.x - target.x, end.z - target.z), unit.id).toBeLessThan(1_000);
      }
    }
  } finally {
    simulation.dispose();
  }
}, 60_000);

test("a Behemoth parked on the rally point does not block the next trained Ghostrunner (seed 5)", () => {
  const map = sharedMap(5, 2);
  const { buildings } = createCombatProofEncounter(map);
  const cc = buildings.find((building) => building.ownerId === LOCAL_PLAYER_ID && building.kind === "command-center")!;
  const enemy = buildings.find((building) => building.ownerId === ENEMY_PLAYER_ID && building.kind === "command-center")!;
  const dx = enemy.x - cc.x;
  const dz = enemy.z - cc.z;
  const reach = Math.hypot(dx, dz) || 1;
  const rallyPoint = toSimPoint(cc.x + dx / reach * 16, cc.z + dz / reach * 16);
  const behemoth = createTrainedUnitState({
    id: "parked-behemoth", kind: "behemoth", ownerId: LOCAL_PLAYER_ID, position: { ...rallyPoint }, facing: 0,
  });
  const simulation = new LocalUnitSimulation([behemoth], buildings.map((building) => ({
    id: building.id, kind: building.kind, ownerId: building.ownerId, rotation: building.rotation,
    position: toSimPoint(building.x, building.z),
    radius: building.radius * POSITION_SCALE,
    attackRadius: building.attackRadius * POSITION_SCALE,
    health: building.health, maxHealth: building.health,
    lifecycle: "active", constructionProgress: 1,
    rallyPoint: building.id === cc.id ? rallyPoint : undefined,
  })), map, {
    titaniumDeposits: map.titaniumDeposits,
    startingTitanium: { [LOCAL_PLAYER_ID]: 500 },
  });
  try {
    expect(simulation.dispatch(LOCAL_PLAYER_ID, { type: "train", buildingId: cc.id, kind: "ghostrunner" }).accepted).toBe(true);
    for (let tick = 0; tick < 160; tick += 1) simulation.step();
    const trained = simulation.snapshot().find((u) => u.kind === "ghostrunner" && u.ownerId === LOCAL_PLAYER_ID);
    expect(trained).toBeDefined();
    expect(simulation.buildingSnapshot().find((b) => b.id === cc.id)?.productionQueue ?? []).toHaveLength(0);
  } finally {
    simulation.dispose();
  }
}, 60_000);
