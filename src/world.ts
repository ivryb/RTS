import * as THREE from "three";
import { createCombatProofEncounter, ENEMY_PLAYER_ID } from "./combatProofEncounter";
import type { GeneratedMap } from "./map";
import type { RemoteMatchSession } from "./matchSession";
import { STARTING_TITANIUM } from "./sim/harvesting";
import type { MatchRecord } from "./sim/matchRecord";
import { createTerrain } from "./terrain";
import { createModelLibrary } from "./modelAssets";
import { LOCAL_PLAYER_ID, UnitSystem } from "./unitSystem";
import { createEnvironmentProps } from "./environmentProps";

export interface WorldOptions {
  /** The rocks and vegetation, whose meshes the simulation and input never read. */
  scenery?: boolean;
  /** A multiplayer match on this map. Without one, the player gets a local match against the AI. */
  session?: RemoteMatchSession;
  /** Overrides what the player starts with. */
  startingTitanium?: number;
  /** Off, the enemy only stands there. */
  ai?: boolean;
  /** Off, a local match shows the whole map to both sides. */
  fogOfWar?: boolean;
  /** More Ghostrunners for both sides at the start of a local match. */
  army?: number;
  /** Restores a local match instead of starting it. */
  record?: MatchRecord;
}

export const createWorld = (
  map: GeneratedMap,
  { scenery = true, session, startingTitanium = STARTING_TITANIUM, ai = true, fogOfWar = true, army, record }: WorldOptions = {},
) => {
  const world = new THREE.Group();
  const terrain = createTerrain(map);
  world.add(terrain);
  world.userData.terrain = terrain;
  if (scenery) {
    const environment = createEnvironmentProps(map.environment);
    world.add(environment.group);
    world.userData.environment = environment;
  }

  const { units, buildings, localPlayerId } = session
    // The server set this match up, and its first frame holds everything in it.
    ? { units: [], buildings: [], localPlayerId: session.playerId }
    : { ...createCombatProofEncounter(map, army), localPlayerId: LOCAL_PLAYER_ID };
  const models = createModelLibrary(localPlayerId);
  world.userData.models = models;
  const unitSystem = new UnitSystem(
    world,
    map,
    units,
    buildings,
    session,
    models.building,
    models.unit,
    undefined,
    undefined,
    undefined,
    {
      startingTitanium: { [LOCAL_PLAYER_ID]: startingTitanium, [ENEMY_PLAYER_ID]: STARTING_TITANIUM },
      aiPlayerIds: ai ? [ENEMY_PLAYER_ID] : [],
      fogOfWar: fogOfWar || session !== undefined,
    },
    localPlayerId,
    record,
  );
  world.userData.focus = unitSystem.homeBase() ?? map.startingLocations[0];
  world.userData.unitSystem = unitSystem;
  return world;
};

export const updateWorld = (world: THREE.Group, deltaSeconds: number) => {
  (world.userData.unitSystem as UnitSystem | undefined)?.update(deltaSeconds);
  for (const update of world.userData.updates ?? []) update(deltaSeconds);
};

export const disposeWorld = (world: THREE.Group) => {
  world.userData.disposed = true;
  world.userData.environment?.dispose();
  (world.userData.unitSystem as UnitSystem | undefined)?.dispose();
  world.userData.models?.dispose();
  for (const mixer of world.userData.mixers ?? []) mixer.stopAllAction();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();

  world.traverse((object) => {
    if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Sprite)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
    }
  });

  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) value.dispose();
    }
    material.dispose();
  }
};
