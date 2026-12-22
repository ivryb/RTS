import { generateMap, type GeneratedMap, type MapPoint } from "../src/map";
import type { PlayerCount } from "../src/mapGenerators";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import { createTrainedUnitState } from "../src/sim/production";
import type { UnitKind } from "../src/sim/unitDefinitions";
import { POSITION_SCALE, toSimPoint, type BuildingState, type UnitState } from "../src/sim/units";

export interface MatchSetup {
  /** Also holds the Titanium Deposits. */
  map: GeneratedMap;
  units: UnitState[];
  buildings: BuildingState[];
}

/**
 * The same opening as in the local game's `combatProofEncounter.ts`, which loads images and so cannot
 * run on a server. The units stand in a row at the Command Center's door, `side` metres along it.
 */
const COMMAND_CENTER_ROTATION = Math.PI / 4;
const DOOR_DISTANCE = 9.4;
const STARTING_UNITS: { kind: UnitKind; side: number }[] = [
  { kind: "scout-drone", side: 3.4 },
  { kind: "ghostrunner", side: -1.4 },
  { kind: "ghostrunner", side: 0 },
  { kind: "ghostrunner", side: 1.4 },
];

const isPlayerCount = (count: number): count is PlayerCount => count === 2 || count === 4 || count === 6;

const createBase = (playerId: string, base: MapPoint) => {
  const { radius, attackRadius, maxHealth } = BUILDING_DEFINITIONS["command-center"];
  const door = { x: Math.sin(COMMAND_CENTER_ROTATION), z: Math.cos(COMMAND_CENTER_ROTATION) };
  const commandCenter: BuildingState = {
    id: `${playerId}-command-center`,
    kind: "command-center",
    lifecycle: "active",
    constructionProgress: 1,
    ownerId: playerId,
    position: toSimPoint(base.x, base.z),
    rotation: COMMAND_CENTER_ROTATION,
    radius: Math.round(radius * POSITION_SCALE),
    attackRadius: Math.round(attackRadius * POSITION_SCALE),
    health: maxHealth,
    maxHealth,
  };
  const units = STARTING_UNITS.map(({ kind, side }, index) => createTrainedUnitState({
    id: `${playerId}-start-${index + 1}`,
    kind,
    ownerId: playerId,
    position: toSimPoint(
      base.x + door.x * DOOR_DISTANCE - door.z * side,
      base.z + door.z * DOOR_DISTANCE + door.x * side,
    ),
    facing: COMMAND_CENTER_ROTATION,
  }));
  return { commandCenter, units };
};

/** The same seed and players always give the same match. Every player starts with the same forces. */
export const createMatchSetup = (seed: number, playerIds: readonly string[]): MatchSetup => {
  if (!isPlayerCount(playerIds.length)) throw new Error(`No map is made for ${playerIds.length} players`);
  const map = generateMap(seed, playerIds.length);
  const bases = playerIds.map((playerId, index) => createBase(playerId, map.startingLocations[index]!));
  return {
    map,
    units: bases.flatMap(({ units }) => units),
    buildings: bases.map(({ commandCenter }) => commandCenter),
  };
};
