import { describe, expect, test } from "bun:test";
import { createCombatProofEncounter, ENEMY_PLAYER_ID } from "../src/combatProofEncounter";
import { sharedMap } from "./generatedMaps";
import { constructionPlacementIsValid } from "../src/sim/construction";
import { toSimPoint } from "../src/sim/units";

describe("combat proof encounter", () => {
  test("opens with two equal sides on neighbouring starting bases", () => {
    const map = sharedMap(77, 6);
    const encounter = createCombatProofEncounter(map);

    expect(map.layout.playerCount).toBe(6);
    const openingOf = (owner: string) => ({
      buildings: encounter.buildings.filter(({ ownerId }) => ownerId === owner).map(({ kind }) => kind),
      units: encounter.units.filter(({ ownerId }) => ownerId === owner).map(({ kind }) => kind),
    });
    expect(openingOf("local-player")).toEqual({
      buildings: ["command-center"],
      units: ["scout-drone", "ghostrunner", "ghostrunner", "ghostrunner"],
    });
    expect(openingOf(ENEMY_PLAYER_ID)).toEqual(openingOf("local-player"));

    expect(encounter.focus).toEqual(map.startingLocations[0]);
    const [playerCenter, enemyCenter] = encounter.buildings;
    const away = ({ x, z }: { x: number; z: number }) => Math.hypot(x - playerCenter!.x, z - playerCenter!.z);
    expect(away(enemyCenter!)).toBeCloseTo(Math.min(...map.startingLocations.slice(1).map(away)));

    for (const entity of [...encounter.buildings, ...encounter.units]) {
      expect(Math.abs(entity.x) + entity.radius).toBeLessThan(map.size / 2);
      expect(Math.abs(entity.z) + entity.radius).toBeLessThan(map.size / 2);
    }
    for (const unit of encounter.units) {
      for (const building of encounter.buildings) {
        expect(Math.hypot(unit.x - building.x, unit.z - building.z))
          .toBeGreaterThanOrEqual(unit.radius + building.radius);
      }
    }
  }, 30000);

  test("keeps both initial bases on valid terrain across deterministic maps", () => {
    for (const seed of [1, 7, 77, 777]) {
      const map = sharedMap(seed, 6);
      const encounter = createCombatProofEncounter(map);
      const buildings = encounter.buildings.map((building) => ({
        position: toSimPoint(building.x, building.z),
        radius: building.radius * 1_000,
        health: building.health,
      }));
      const units = encounter.units.map((unit) => ({
        position: toSimPoint(unit.x, unit.z),
        radius: unit.radius * 1_000,
        health: unit.health,
      }));

      encounter.buildings.forEach((building, index) => {
        expect(constructionPlacementIsValid(
          map,
          building.kind,
          toSimPoint(building.x, building.z),
          buildings.filter((_, otherIndex) => otherIndex !== index),
          units,
        )).toBe(true);
      });

      // The camera looks at the door, so units on that side of the building are in plain view.
      const base = encounter.buildings.find(({ id }) => id === "local-command-center")!;
      const squad = encounter.units.filter(({ ownerId }) => ownerId === "local-player");
      for (const unit of squad) {
        const towardCamera = (unit.x - base.x + unit.z - base.z) * Math.SQRT1_2;
        expect(towardCamera).toBeGreaterThan(base.radius + unit.radius);
        expect(constructionPlacementIsValid(
          map, "turret", toSimPoint(unit.x, unit.z), [], [], map.titaniumDeposits,
        )).toBe(true);
      }
    }
  }, 30_000);
});
