import type { Applied, GameTypes, Seat, Setup, TickedGame, TickedMatch } from "@dune77/multiplayer";
import { MAP_SIZE } from "../src/mapConstants";
import { BUILDING_DEFINITIONS } from "../src/sim/construction";
import { STARTING_TITANIUM, type TitaniumDepositState } from "../src/sim/harvesting";
import { initializeNavigation, type NavigationModuleFactory } from "../src/sim/navigation";
import { UNIT_DEFINITIONS, type UnitKind } from "../src/sim/unitDefinitions";
import {
  LocalUnitSimulation,
  POSITION_SCALE,
  SIMULATION_TICK_SECONDS,
  type BuildingKind,
  type BuildingState,
  type GameSimulation,
  type PlayerCommand,
  type SimPoint,
  type SimulationEvent,
  type UnitState,
} from "../src/sim/units";
import { decodeMapPool, type BakedMap } from "./mapPool";
import { createMatchSetup } from "./matchSetup";

/**
 * Nobody needs a unit's route. An opponent's unit also lacks what it has been told to do until that
 * can be seen: `target` while it attacks, `harvest` while it mines, `constructionTargetId` once it
 * is at the site.
 */
export type Dune77UnitView = Omit<UnitState, "path" | "formationPosition" | "target">
  & Partial<Pick<UnitState, "target">>;

export interface Dune77View {
  /** The client generates the same map from this. */
  seed: number;
  tick: number;
  /** The id that owns each seat's units and buildings. */
  seats: Record<Seat, string>;
  /** Living units only. */
  units: Record<string, Dune77UnitView>;
  /** An opponent's buildings lack their rally point and production queue. */
  buildings: Record<string, BuildingState>;
  titaniumDeposits: Record<string, TitaniumDepositState>;
  playerTitanium: Record<string, number>;
}

export interface Dune77Types extends GameTypes {
  /** There is nothing to choose yet. */
  Options: Record<string, never>;
  Command: PlayerCommand;
  View: Dune77View;
  Event: SimulationEvent;
  /** Without a winner the match is a draw. */
  Result: { winner?: Seat; defeated: Seat[] };
}

const MAX_COMMANDED_UNITS = 400;
const MAX_ID_LENGTH = 64;
/** Twice as far as any map reaches from its middle, so a click just past the edge still counts. */
const MAX_COORDINATE = MAP_SIZE * POSITION_SCALE;

type Fields = Record<string, unknown>;

const isFields = (input: unknown): input is Fields =>
  typeof input === "object" && input !== null && !Array.isArray(input);

const isId = (input: unknown): input is string =>
  typeof input === "string" && input.length > 0 && input.length <= MAX_ID_LENGTH;

const isUnitKind = (input: unknown): input is UnitKind =>
  typeof input === "string" && Object.hasOwn(UNIT_DEFINITIONS, input);

const isBuildingKind = (input: unknown): input is BuildingKind =>
  typeof input === "string" && Object.hasOwn(BUILDING_DEFINITIONS, input);

const isCoordinate = (input: unknown): input is number =>
  typeof input === "number" && Math.abs(input) <= MAX_COORDINATE;

/** The simulation works in whole millimetres. */
const parsePoint = (input: unknown): SimPoint | undefined =>
  isFields(input) && isCoordinate(input.x) && isCoordinate(input.z)
    ? { x: Math.round(input.x), z: Math.round(input.z) }
    : undefined;

/** Drops repeats, each of which would be planned again. */
const parseUnitIds = (input: unknown): string[] | undefined =>
  Array.isArray(input) && input.length > 0 && input.length <= MAX_COMMANDED_UNITS && input.every(isId)
    ? [...new Set(input)]
    : undefined;

const parseUnitCommand = (input: Fields): PlayerCommand | undefined => {
  const unitIds = parseUnitIds(input.unitIds);
  if (!unitIds) return undefined;
  const target = parsePoint(input.target);
  switch (input.type) {
    case "move":
    case "attack-ground":
      return target && { type: input.type, unitIds, target };
    case "attack":
      return isId(input.targetId) ? { type: "attack", unitIds, targetId: input.targetId } : undefined;
    case "stop":
      return { type: "stop", unitIds };
    case "gather":
      return isId(input.depositId) ? { type: "gather", unitIds, depositId: input.depositId } : undefined;
    case "build": {
      const { kind, rotation } = input;
      return target && isBuildingKind(kind) && typeof rotation === "number" && Number.isFinite(rotation)
        ? { type: "build", unitIds, kind, target, rotation }
        : undefined;
    }
    case "resume-construction":
      return isId(input.buildingId)
        ? { type: "resume-construction", unitIds, buildingId: input.buildingId }
        : undefined;
    default:
      return undefined;
  }
};

/** Builds a new command from the fields it knows, so nothing else a client sends gets any further. */
const parseCommand = (input: unknown): PlayerCommand | undefined => {
  if (!isFields(input)) return undefined;
  const { buildingId } = input;
  switch (input.type) {
    case "train":
      return isId(buildingId) && isUnitKind(input.kind)
        ? { type: "train", buildingId, kind: input.kind }
        : undefined;
    case "cancel-training":
      return isId(buildingId) && isId(input.itemId)
        ? { type: "cancel-training", buildingId, itemId: input.itemId }
        : undefined;
    case "set-rally-point": {
      const target = parsePoint(input.target);
      return isId(buildingId) && target ? { type: "set-rally-point", buildingId, target } : undefined;
    }
    default:
      return parseUnitCommand(input);
  }
};

/** A room opened without a request body passes undefined. */
const parseOptions = (input: unknown): Dune77Types["Options"] | undefined =>
  input === undefined || (isFields(input) && Object.keys(input).length === 0) ? {} : undefined;

const byId = <Entity extends { id: string }>(entities: readonly Entity[]): Record<string, Entity> =>
  Object.fromEntries(entities.map((entity) => [entity.id, entity]));

const ownUnit = ({ path: _path, formationPosition: _formationPosition, ...unit }: UnitState): Dune77UnitView => unit;

const opponentUnit = (unit: UnitState): Dune77UnitView => {
  const { target, attackTargetId: _targetId, attackGroundTarget: _groundTarget, harvest, constructionTargetId, ...seen } =
    ownUnit(unit);
  return {
    ...seen,
    ...(unit.attacking && { target }),
    ...(harvest?.phase === "extracting" && { harvest }),
    ...(constructionTargetId && !unit.moving && { constructionTargetId }),
  };
};

const opponentBuilding = ({ rallyPoint: _rallyPoint, productionQueue: _queue, ...building }: BuildingState): BuildingState =>
  building;

class Dune77Match implements TickedMatch<Dune77Types> {
  private readonly playerIds: ReadonlyMap<Seat, string>;
  private readonly simulation: GameSimulation;
  /** Every seat's view is made from this, so each state is read out once. */
  private currentState?: ReturnType<Dune77Match["readState"]>;

  constructor(private readonly setup: Setup<Dune77Types>, private readonly baked: BakedMap) {
    this.playerIds = new Map(setup.seats.map((seat) => [seat, `player-${seat + 1}`]));
    const ids = [...this.playerIds.values()];
    const { map, navigationTiles } = baked;
    const { units, buildings } = createMatchSetup(map, ids);
    this.simulation = new LocalUnitSimulation(units, buildings, map, {
      commandCenterElimination: ids,
      titaniumDeposits: map.titaniumDeposits,
      startingTitanium: Object.fromEntries(ids.map((id) => [id, STARTING_TITANIUM])),
      navigationTiles,
    });
  }

  apply(seat: Seat, command: PlayerCommand, id: string): Applied {
    const { accepted } = this.simulation.dispatch(this.playerId(seat), { ...command, commandId: id });
    this.currentState = undefined;
    return accepted ? { ok: true } : { ok: false, reason: "rejected" };
  }

  step() {
    this.simulation.step();
    // Nothing replays a match yet, and undrained commands would pile up for as long as it lasts.
    this.simulation.drainAcceptedCommands();
    this.currentState = undefined;
  }

  /** Every seat sees the whole map. Fog of war would filter here, and `drainEvents` with it. */
  view(seat: Seat): Dune77View {
    const { units, buildings, ...shared } = this.currentState ??= this.readState();
    const viewer = this.playerId(seat);
    return {
      ...shared,
      units: byId(units.map((unit) => unit.ownerId === viewer ? ownUnit(unit) : opponentUnit(unit))),
      buildings: byId(buildings.map((building) =>
        building.ownerId === viewer ? building : opponentBuilding(building))),
    };
  }

  drainEvents() {
    const { seats } = this.setup;
    return this.simulation.drainEvents().map((event) => ({ event, seats }));
  }

  forfeit(seat: Seat) {
    this.simulation.surrender(this.playerId(seat));
    this.currentState = undefined;
  }

  result(): Dune77Types["Result"] | undefined {
    const result = this.simulation.matchResult;
    if (!result) return undefined;
    const { seats } = this.setup;
    return {
      winner: seats.find((seat) => this.playerId(seat) === result.winnerId),
      defeated: seats.filter((seat) => result.defeatedPlayerIds.includes(this.playerId(seat))),
    };
  }

  dispose() {
    this.simulation.dispose();
  }

  private playerId(seat: Seat) {
    const playerId = this.playerIds.get(seat);
    if (!playerId) throw new Error(`Seat ${seat} is not in this match`);
    return playerId;
  }

  private readState() {
    const { simulation, playerIds } = this;
    const titanium = simulation.titaniumSnapshot();
    return {
      seed: this.baked.map.seed,
      tick: simulation.currentTick,
      seats: Object.fromEntries(playerIds),
      units: simulation.snapshot().filter((unit) => unit.health > 0),
      buildings: simulation.buildingSnapshot(),
      titaniumDeposits: byId(simulation.depositSnapshot()),
      playerTitanium: Object.fromEntries([...playerIds.values()].map((id) => [id, titanium[id] ?? 0])),
    };
  }
}

/**
 * `mapPool` holds the maps that `bun run bake:maps` made, because generating one takes a Worker longer
 * than it may block the other rooms it hosts. `navigationModule` is for platforms where Recast's own
 * WebAssembly loader does not work.
 */
export const createDune77Game = (
  mapPool: ArrayBuffer,
  navigationModule?: NavigationModuleFactory,
): TickedGame<Dune77Types> => {
  const maps = decodeMapPool(mapPool);
  return {
    mode: "ticked",
    version: 1,
    seats: { min: 2, max: 2 },
    tickMs: SIMULATION_TICK_SECONDS * 1_000,
    parseOptions,
    parseCommand,
    async start(setup) {
      await initializeNavigation(navigationModule);
      return new Dune77Match(setup, maps[setup.seed % maps.length]!);
    },
  };
};
