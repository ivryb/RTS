import { beforeAll, describe, expect, test } from "bun:test";
import { createCombatProofEncounter, ENEMY_PLAYER_ID } from "../src/combatProofEncounter";
import { STARTING_TITANIUM } from "../src/sim/harvesting";
import { digestOf, replay, type MatchRecord, type RecordedCommand } from "../src/sim/matchRecord";
import { initializeNavigation } from "../src/sim/navigation";
import { LocalUnitSimulation, toSimPoint, type PlayerCommand } from "../src/sim/units";
import { LOCAL_PLAYER_ID, toBuildingState, toUnitState } from "../src/unitSystem";
import { sharedMap } from "./generatedMaps";

beforeAll(() => initializeNavigation());

/** The match against the AI that players get. */
const openMatch = (titanium = STARTING_TITANIUM) => {
  const map = sharedMap(77, 6);
  const { units, buildings } = createCombatProofEncounter(map);
  return new LocalUnitSimulation(units.map(toUnitState), buildings.map((building) => toBuildingState(building, map.size)), map, {
    commandCenterElimination: [LOCAL_PLAYER_ID, ENEMY_PLAYER_ID],
    titaniumDeposits: map.titaniumDeposits,
    startingTitanium: { [LOCAL_PLAYER_ID]: titanium, [ENEMY_PLAYER_ID]: STARTING_TITANIUM },
    aiPlayerIds: [ENEMY_PLAYER_ID],
    fogOfWar: true,
  });
};

/** What the page keeps, after its trip through storage. */
const recordOf = (simulation: LocalUnitSimulation, commands: readonly RecordedCommand[]): MatchRecord => JSON.parse(JSON.stringify({
  tick: simulation.currentTick, commands, digest: digestOf(simulation.viewOf(LOCAL_PLAYER_ID)),
}));

/** Plays with an order every second, some of which the rules refuse. */
const playBusily = (simulation: LocalUnitSimulation, until: number, commands: RecordedCommand[]) => {
  const map = sharedMap(77, 6);
  const [home] = map.startingLocations;
  const deposit = [...map.titaniumDeposits].sort((a, b) =>
    Math.hypot(a.position.x / 1000 - home!.x, a.position.z / 1000 - home!.z)
    - Math.hypot(b.position.x / 1000 - home!.x, b.position.z / 1000 - home!.z))[0]!;
  const own = () => simulation.snapshot().filter(({ ownerId }) => ownerId === LOCAL_PLAYER_ID);
  const orders: (() => PlayerCommand)[] = [
    () => ({ type: "gather", unitIds: own().filter(({ kind }) => kind === "scout-drone").map(({ id }) => id), depositId: deposit.id }),
    () => ({ type: "train", buildingId: "local-command-center", kind: "ghostrunner" }),
    () => ({ type: "move", unitIds: own().filter(({ kind }) => kind !== "scout-drone").map(({ id }) => id), target: toSimPoint(home!.x + simulation.currentTick % 17, home!.z + 14) }),
    () => ({ type: "build", unitIds: ["scout-drone-1"], kind: "turret", target: toSimPoint(home!.x, home!.z), rotation: 0 }),
    () => ({ type: "attack-move", unitIds: own().map(({ id }) => id), target: toSimPoint(0, 0), queue: true }),
    () => ({ type: "attack", unitIds: own().map(({ id }) => id), targetId: "enemy-command-center" }),
  ];
  const outcomes = new Set<boolean>();
  while (simulation.currentTick < until && !simulation.matchResult) {
    if (simulation.currentTick % 10 === 0) {
      const command = orders[simulation.currentTick / 10 % orders.length]!();
      commands.push({ tick: simulation.currentTick, command });
      outcomes.add(simulation.dispatch(LOCAL_PLAYER_ID, command).accepted);
    }
    simulation.step();
  }
  return outcomes;
};

describe("a match record", () => {
  test("replays to the very match it was taken from, which then goes on the same way", () => {
    const original = openMatch();
    const commands: RecordedCommand[] = [];
    expect(playBusily(original, 1_500, commands)).toEqual(new Set([true, false]));
    expect(original.matchResult).toBeUndefined();
    const record = recordOf(original, commands);

    const restored = openMatch();
    replay(restored, LOCAL_PLAYER_ID, record);
    expect(restored.stateHash()).toBe(original.stateHash());
    expect(digestOf(restored.viewOf(LOCAL_PLAYER_ID))).toBe(record.digest);
    expect(restored.exploredBy(LOCAL_PLAYER_ID)).toEqual(original.exploredBy(LOCAL_PLAYER_ID));
    // The page must not play back the battles of the whole match at once.
    expect(restored.drainEvents()).toEqual([]);

    for (const simulation of [original, restored]) playBusily(simulation, 1_800, []);
    expect(restored.stateHash()).toBe(original.stateHash());
  }, 60_000);

  test("keeps what was ordered since the last tick", () => {
    const original = openMatch();
    original.step();
    const command: PlayerCommand = { type: "train", buildingId: "local-command-center", kind: "ghostrunner" };
    original.dispatch(LOCAL_PLAYER_ID, command);
    const restored = openMatch();
    replay(restored, LOCAL_PLAYER_ID, recordOf(original, [{ tick: 1, command }]));
    expect(restored.stateHash()).toBe(original.stateHash());
  }, 30_000);

  test("gives another digest when the rules have changed since", () => {
    const original = openMatch();
    const commands: RecordedCommand[] = [];
    playBusily(original, 100, commands);
    const record = recordOf(original, commands);
    const changed = openMatch(STARTING_TITANIUM + 5);
    replay(changed, LOCAL_PLAYER_ID, record);
    expect(digestOf(changed.viewOf(LOCAL_PLAYER_ID))).not.toBe(record.digest);
  }, 30_000);

  test("ends when a replay under other rules decides the match early", () => {
    const simulation = openMatch();
    simulation.surrender(ENEMY_PLAYER_ID);
    simulation.step();
    expect(simulation.matchResult).toBeDefined();
    replay(simulation, LOCAL_PLAYER_ID, { tick: 1_000_000, commands: [] });
    expect(simulation.currentTick).toBeLessThan(10);
  }, 30_000);
});
