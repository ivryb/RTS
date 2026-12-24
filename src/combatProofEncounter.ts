import type { GeneratedMap } from "./map";
import { BUILDING_CATALOG } from "./buildingCatalog";
import { BUILDING_DEFINITIONS } from "./sim/construction";
import { UNIT_DEFINITIONS, type UnitKind } from "./sim/unitDefinitions";
import { LOCAL_PLAYER_ID, type UnitSpawn, type WorldBuilding } from "./unitSystem";

export const ENEMY_PLAYER_ID = "enemy-player";

/** Encounter units always belong to a player. */
type OwnedUnitSpawn = UnitSpawn & { ownerId: string };

export interface CombatProofEncounter {
  focus: { x: number; z: number };
  units: OwnedUnitSpawn[];
  buildings: WorldBuilding[];
}

const unitAt = (
  id: string,
  kind: UnitKind,
  ownerId: string,
  position: { x: number; z: number },
): OwnedUnitSpawn => ({
  id,
  kind,
  ownerId,
  ...position,
  facing: BUILDING_CATALOG["command-center"].defaultRotation,
  pushable: kind !== "behemoth",
  health: UNIT_DEFINITIONS[kind].maxHealth,
  ...UNIT_DEFINITIONS[kind],
});

/**
 * One side's opening: a Command Center, and a Scout Drone and three Ghostrunners at its door.
 * `army` more Ghostrunners stand in ranks behind those three.
 */
const openingAt = (
  ownerId: string, base: { x: number; z: number }, idPrefix: string, commandCenterId: string, army: number,
) => {
  const definition = BUILDING_DEFINITIONS["command-center"];
  const rotation = BUILDING_CATALOG["command-center"].defaultRotation;
  // The door faces the camera. On the far side the building's radar dish would hide the units.
  const door = { x: Math.sin(rotation), z: Math.cos(rotation) };
  const atDoor = (side: number, out = 9.4) => ({
    x: base.x + door.x * out - door.z * side,
    z: base.z + door.z * out + door.x * side,
  });
  const building: WorldBuilding = {
    id: commandCenterId,
    kind: "command-center",
    ownerId,
    ...base,
    rotation,
    radius: definition.radius,
    attackRadius: definition.attackRadius,
    health: definition.maxHealth,
  };
  return {
    building,
    units: [
      unitAt(`${idPrefix}scout-drone-1`, "scout-drone", ownerId, atDoor(3.4)),
      ...[-1.4, 0, 1.4].map((side, index) =>
        unitAt(`${idPrefix}ghostrunner-${index + 1}`, "ghostrunner", ownerId, atDoor(side))),
      ...Array.from({ length: army }, (_, index) => unitAt(
        `${idPrefix}ghostrunner-${index + 4}`, "ghostrunner", ownerId,
        atDoor((index % 5 - 2) * 1.4, 10.8 + Math.floor(index / 5) * 1.4))),
    ],
  };
};

/** Two equal sides on neighbouring starting bases, each with its own ore the same distance away. */
export const createCombatProofEncounter = (map: GeneratedMap, army = 0): CombatProofEncounter => {
  const [player, ...rivals] = map.startingLocations;
  // The closest rival base keeps the armies' march short on a map made for six players.
  const enemy = rivals.sort((a, b) => Math.hypot(a.x - player!.x, a.z - player!.z)
    - Math.hypot(b.x - player!.x, b.z - player!.z))[0]!;
  const local = openingAt(LOCAL_PLAYER_ID, player!, "", "local-command-center", army);
  const hostile = openingAt(ENEMY_PLAYER_ID, enemy, "enemy-", "enemy-command-center", army);
  return {
    focus: { ...player! },
    buildings: [local.building, hostile.building],
    units: [...local.units, ...hostile.units],
  };
};
