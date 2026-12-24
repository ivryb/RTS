import type { GeneratedMap } from "./map";
import { BUILDING_CATALOG } from "./buildingCatalog";
import { BUILDING_DEFINITIONS } from "./sim/construction";
import { UNIT_DEFINITIONS, type UnitKind } from "./sim/unitDefinitions";
import type { UnitSpawn, WorldBuilding } from "./unitSystem";

/** Encounter units always belong to a player. */
type OwnedUnitSpawn = UnitSpawn & { ownerId: string };

export interface CombatProofEncounter {
  focus: { x: number; z: number };
  units: OwnedUnitSpawn[];
  buildings: WorldBuilding[];
}

const pointAt = (
  origin: { x: number; z: number },
  forward: { x: number; z: number },
  side: number,
  distance: number,
) => ({
  x: origin.x + forward.x * distance - forward.z * side,
  z: origin.z + forward.z * distance + forward.x * side,
});

const buildingAt = (
  id: string,
  kind: WorldBuilding["kind"],
  ownerId: string,
  position: { x: number; z: number },
  rotation: number,
): WorldBuilding => {
  const definition = BUILDING_DEFINITIONS[kind];
  return {
    id,
    kind,
    ownerId,
    ...position,
    rotation,
    radius: definition.radius,
    attackRadius: definition.attackRadius,
    health: definition.maxHealth,
  };
};

const unitAt = (
  id: string,
  kind: UnitKind,
  ownerId: string,
  position: { x: number; z: number },
  facing: number,
  guardMode?: UnitSpawn["guardMode"],
): OwnedUnitSpawn => ({
  id,
  kind,
  ownerId,
  ...position,
  facing,
  guardMode,
  pushable: guardMode ? false : kind !== "behemoth",
  health: UNIT_DEFINITIONS[kind].maxHealth,
  ...UNIT_DEFINITIONS[kind],
});

/** Deterministic local proof: a small player opening faces one fortified, non-producing base. */
export const createCombatProofEncounter = (map: GeneratedMap): CombatProofEncounter => {
  const player = map.startingLocations[0]!;
  // Keep the combat proof compact: use the closest expansion instead of a multiplayer base.
  const enemySite = map.layout.sites.filter(site => site.role === "expansion")
    .sort((a, b) => Math.hypot(a.x - player.x, a.z - player.z)
      - Math.hypot(b.x - player.x, b.z - player.z))[0];
  if (!enemySite) throw new Error("Combat proof needs a nearby expansion");
  const enemy = { x: enemySite.x, z: enemySite.z };
  const deltaX = enemy.x - player.x;
  const deltaZ = enemy.z - player.z;
  const length = Math.hypot(deltaX, deltaZ) || 1;
  const towardEnemy = { x: deltaX / length, z: deltaZ / length };
  const towardPlayer = { x: -towardEnemy.x, z: -towardEnemy.z };
  const enemyFacing = Math.atan2(towardPlayer.x, towardPlayer.z);
  const commandCenterRotation = BUILDING_CATALOG["command-center"].defaultRotation;
  // The player's units stand at the door, which faces the camera. On the enemy's side of the
  // building its radar dish would hide them.
  const door = { x: Math.sin(commandCenterRotation), z: Math.cos(commandCenterRotation) };

  return {
    focus: { ...player },
    buildings: [
      buildingAt(
        "local-command-center",
        "command-center",
        "local-player",
        player,
        commandCenterRotation,
      ),
      buildingAt(
        "enemy-command-center",
        "command-center",
        "enemy-player",
        enemy,
        commandCenterRotation,
      ),
      buildingAt(
        "enemy-turret-left",
        "turret",
        "enemy-player",
        pointAt(enemy, towardPlayer, -5, 9),
        enemyFacing,
      ),
      buildingAt(
        "enemy-turret-right",
        "turret",
        "enemy-player",
        pointAt(enemy, towardPlayer, 5, 9),
        enemyFacing,
      ),
    ],
    units: [
      unitAt(
        "scout-drone-1",
        "scout-drone",
        "local-player",
        pointAt(player, door, 3.4, 9.4),
        commandCenterRotation,
      ),
      ...[-1.4, 0, 1.4].map((side, index) => unitAt(
        `ghostrunner-${index + 1}`,
        "ghostrunner",
        "local-player",
        pointAt(player, door, side, 9.4),
        commandCenterRotation,
      )),
      ...[-2, 2].map((side, index) => unitAt(
        `enemy-ghostrunner-${index + 1}`,
        "ghostrunner",
        "enemy-player",
        pointAt(enemy, towardPlayer, side, 14),
        enemyFacing,
        "hold-position",
      )),
      unitAt(
        "enemy-hornet-1",
        "hornet",
        "enemy-player",
        pointAt(enemy, towardPlayer, 0, 8.5),
        enemyFacing,
        "hold-position",
      ),
    ],
  };
};
