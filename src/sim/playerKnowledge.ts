import { FogOfWar } from "./fogOfWar";
import type { TitaniumDepositState } from "./harvesting";
import { SIMULATION_TICK_SECONDS } from "./simulationConstants";
import type { BuildingState, SimPoint, UnitState } from "./units";

/** How long a shooter stays in view of those it fired at: longer than any weapon takes to reload. */
const GIVEN_AWAY_TICKS = Math.round(3 / SIMULATION_TICK_SECONDS);

type Entity = UnitState | BuildingState;
/** Units are seen by where they stand, buildings by any part of them. */
const footprint = (entity: Entity) => "lifecycle" in entity ? entity.radius : 0;

/**
 * What one player knows of a match with fog of war: what is in sight, and what they remember of the
 * enemy's buildings and of the ore as they last saw it. The simulation refuses orders, hides events
 * and builds the player's view by it, and the computer opponent decides by it.
 */
export class PlayerKnowledge {
  readonly fog: FogOfWar;
  private tick = 0;
  /** The enemy's buildings in sight at the last update. */
  private readonly inSight = new Set<string>();
  private readonly remembered = new Map<string, BuildingState>();
  /** By deposit, as last seen. One without an amount has not been found. */
  private readonly oreAmounts = new Map<string, number>();
  /** Until which tick a shooter that fired from out of sight stays in view. */
  private readonly givenAway = new Map<string, number>();

  constructor(readonly playerId: string) {
    this.fog = new FogOfWar(playerId);
  }

  update(
    tick: number,
    units: ReadonlyMap<string, UnitState>,
    buildings: ReadonlyMap<string, BuildingState>,
    deposits: ReadonlyMap<string, TitaniumDepositState>,
  ) {
    this.tick = tick;
    this.fog.update(units.values(), buildings.values());
    for (const [id, until] of this.givenAway) if (until < tick) this.givenAway.delete(id);
    for (const building of buildings.values()) {
      if (building.ownerId === this.playerId) continue;
      if (this.sees(building)) {
        this.inSight.add(building.id);
        this.remembered.delete(building.id);
      } else if (this.inSight.delete(building.id)) {
        const memory = structuredClone(building);
        if (memory.weapon) memory.weapon.targetId = undefined;
        this.remembered.set(building.id, memory);
      }
    }
    for (const [id, { position, radius }] of this.remembered) {
      if (!buildings.has(id) && this.fog.sees(position, radius)) this.remembered.delete(id);
    }
    for (const { id, position, radius, amount } of deposits.values()) {
      if (this.fog.sees(position, radius)) this.oreAmounts.set(id, amount);
    }
  }

  /** Whether this unit or building is the player's own or in view right now. */
  sees(entity: Entity) {
    return entity.ownerId === this.playerId || (this.givenAway.get(entity.id) ?? -1) >= this.tick
      || this.fog.sees(entity.position, footprint(entity));
  }

  /** Firing at what this player owns or sees gives the shooter away, or they would lose to nobody. */
  noticeShot(shooterId: string, target: Entity | SimPoint) {
    if ("ownerId" in target ? this.sees(target) : this.fog.sees(target)) {
      this.givenAway.set(shooterId, this.tick + GIVEN_AWAY_TICKS);
    }
  }

  /** Their own buildings, those in sight, and those they remember, which may be gone by now. */
  knownBuildings(buildings: ReadonlyMap<string, BuildingState>): BuildingState[] {
    return [
      ...[...buildings.values()].filter((building) => this.sees(building)),
      ...[...this.remembered.values()].filter(({ id }) => {
        const building = buildings.get(id);
        return !building || !this.sees(building);
      }),
    ];
  }

  memoryOf(buildingId: string) {
    return this.remembered.get(buildingId);
  }

  /** As the player last saw it; one they have not found still holds what every deposit starts with. */
  knownDeposit(deposit: TitaniumDepositState): TitaniumDepositState {
    return { ...deposit, amount: this.oreAmounts.get(deposit.id) ?? deposit.initialAmount };
  }

  hasFound(deposit: TitaniumDepositState) {
    return this.oreAmounts.has(deposit.id);
  }

  /** All of it, for comparing two runs of a match. */
  get state() {
    return {
      cells: this.fog.cells.join(""),
      inSight: [...this.inSight],
      remembered: [...this.remembered],
      oreAmounts: [...this.oreAmounts],
      givenAway: [...this.givenAway],
    };
  }
}
