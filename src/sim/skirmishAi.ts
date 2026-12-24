import { BUILDING_DEFINITIONS } from "./construction";
import type { TitaniumDepositState } from "./harvesting";
import { POSITION_SCALE, SIMULATION_TICK_SECONDS } from "./simulationConstants";
import { UNIT_DEFINITIONS, type UnitKind } from "./unitDefinitions";
import type { BuildingKind, BuildingState, PlayerCommand, SimPoint, UnitState } from "./units";

type Unit = Readonly<UnitState>;
type Building = Readonly<BuildingState>;
type Deposit = Readonly<TitaniumDepositState>;

/**
 * What an AI player may know and do. Lists are sorted by id and read-only. In fog of war they hold
 * the units in view, the buildings in view or remembered, and the deposits found so far.
 */
export interface SkirmishView {
  readonly tick: number;
  /** The width of the square map, in the simulation's millimetres. */
  readonly mapSize: number;
  readonly units: readonly Unit[];
  readonly buildings: readonly Building[];
  readonly deposits: readonly Deposit[];
  /** Whether this point is in sight right now. */
  sees(position: SimPoint): boolean;
  titanium(): number;
  /** Submits a command under the player's own rules; false when the simulation rejects it. */
  order(command: PlayerCommand): boolean;
  canBuild(kind: BuildingKind, position: SimPoint): boolean;
  /** A walk around terrain and buildings that every unit fits through. */
  route(from: SimPoint, to: SimPoint): readonly SimPoint[] | undefined;
}

const seconds = (value: number) => Math.round(value / SIMULATION_TICK_SECONDS);
const metres = (value: number) => value * POSITION_SCALE;

/** One decision a second: about as often as a person gives orders. */
export const AI_THINK_TICKS = seconds(1);

const FIRST_WAVE_TICK = seconds(210);
const FIRST_WAVE_SIZE = 5;
const WAVE_GROWTH = 3;
const MAX_WAVE_SIZE = 20;
const REINFORCEMENT_SIZE = 4;
/** This much stronger than everything the enemy has left, the whole army goes to finish the match. */
const DECISIVE_ADVANTAGE = 1.5;
/** The slowest unit crosses the staging leg well within this. */
const MARCH_TIMEOUT = seconds(75);
const STAGING_DISTANCE = metres(38);
const RALLY_DISTANCE = metres(16);
const BEHEMOTH_TICK = seconds(180);
const ARMY_MIX: Record<Exclude<UnitKind, "scout-drone">, number> = { ghostrunner: 0.3, hornet: 0.2, behemoth: 0.5 };

/** Three Scouts keep one base in Titanium. More would mine faster but leave less for the army. */
const SCOUTS_PER_BASE = 3;
const MAX_SCOUTS = 9;
/** Ore this close to a Command Center is what that base lives on. */
const BASE_ORE_DISTANCE = metres(45);
/** About four minutes of mining: long enough to save for the next Command Center and build it. */
const LOW_ORE = 1_500;
const BASE_THREAT_DISTANCE = metres(30);
const SCOUT_THREAT_DISTANCE = metres(12);
const ENGAGE_DISTANCE = metres(14);
const TURRET_ENGAGE_DISTANCE = metres(20);
const LOCAL_FIGHT_DISTANCE = metres(28);
/** An enemy unit out of sight counts as alive for this long after it was last seen. */
const SIGHTING_LASTS = seconds(180);
/** Between the places a Scout Drone visits to explore, close enough for its sight to cover what lies between. */
const LOOKOUT_SPACING = metres(44);
/** A wave worth less than this share of what it faces goes home instead of dying piecemeal. */
const RETREAT_SHARE = 0.45;

const distance = (a: SimPoint, b: SimPoint) => Math.hypot(b.x - a.x, b.z - a.z);
const isArmed = (unit: Unit) => UNIT_DEFINITIONS[unit.kind].attack !== "none";
const isArtillery = (unit: Unit) => UNIT_DEFINITIONS[unit.kind].attack === "ground";

/** The closest item; the first of equals, so sorted input gives the same answer on every machine. */
const nearest = <Item extends { position: SimPoint }>(items: readonly Item[], to: SimPoint) => {
  let best: Item | undefined;
  let bestDistance = Infinity;
  for (const item of items) {
    const itemDistance = distance(item.position, to);
    if (itemDistance >= bestDistance) continue;
    best = item;
    bestDistance = itemDistance;
  }
  return best;
};

const within = <Item extends { position: SimPoint }>(items: readonly Item[], of: SimPoint, reach: number) =>
  items.filter((item) => distance(item.position, of) <= reach);

const centroid = (units: readonly Unit[]): SimPoint => ({
  x: Math.round(units.reduce((sum, unit) => sum + unit.position.x, 0) / units.length),
  z: Math.round(units.reduce((sum, unit) => sum + unit.position.z, 0) / units.length),
});

/** The Titanium's worth of units, less what damage has already taken from them. */
const strength = (units: readonly Unit[]) => units.reduce((sum, unit) =>
  sum + UNIT_DEFINITIONS[unit.kind].titaniumCost * unit.health / unit.maxHealth, 0);

const turretStrength = (turrets: readonly Building[]) => turrets.reduce((sum, turret) =>
  sum + BUILDING_DEFINITIONS.turret.titaniumCost * turret.health / turret.maxHealth, 0);

const pointAlong = (from: SimPoint, path: readonly SimPoint[], travel: number): SimPoint => {
  let previous = from;
  for (const point of path) {
    const leg = distance(previous, point);
    if (leg >= travel && leg > 0) {
      return {
        x: Math.round(previous.x + (point.x - previous.x) * travel / leg),
        z: Math.round(previous.z + (point.z - previous.z) * travel / leg),
      };
    }
    travel -= leg;
    previous = point;
  }
  return previous;
};

const routeLength = (from: SimPoint, path: readonly SimPoint[]) =>
  path.reduce((sum, point, index) => sum + distance(path[index - 1] ?? from, point), 0);

/** The player's forces and what it faces, sorted out once per decision. */
const survey = (view: SkirmishView, playerId: string) => {
  const units = view.units.filter((unit) => unit.ownerId === playerId && unit.health > 0);
  const buildings = view.buildings.filter((building) => building.ownerId === playerId && building.health > 0);
  const hostileUnits = view.units.filter((unit) => unit.ownerId !== playerId && unit.health > 0);
  const hostileBuildings = view.buildings.filter((building) =>
    building.ownerId !== playerId && building.health > 0);
  const scouts = units.filter((unit) => unit.kind === "scout-drone");
  const centers = buildings.filter((building) => building.kind === "command-center");
  const raiders = hostileUnits.filter(isArmed);
  const hostileCenters = hostileBuildings.filter((building) => building.kind === "command-center");
  return {
    scouts,
    army: units.filter(isArmed),
    buildings,
    centers,
    activeCenters: centers.filter((center) => center.lifecycle === "active"),
    sites: buildings.filter((building) => building.lifecycle === "constructing"),
    turrets: buildings.filter((building) => building.kind === "turret"),
    raiders,
    hostileUnits,
    hostileTurrets: hostileBuildings.filter((building) =>
      building.kind === "turret" && building.lifecycle === "active"),
    hostileCenters,
    threats: raiders.filter((raider) =>
      buildings.some((building) => distance(raider.position, building.position) <= BASE_THREAT_DISTANCE)
      // An explorer meets the enemy's army at the enemy's base, and the own one must not follow it there.
      || !hostileCenters.some((center) => distance(center.position, raider.position) <= BASE_ORE_DISTANCE)
        && scouts.some((scout) => scout.order !== "move"
          && distance(raider.position, scout.position) <= SCOUT_THREAT_DISTANCE)),
  };
};

type Survey = ReturnType<typeof survey>;

const atHome = (known: Survey, deposit: Deposit) =>
  known.centers.some((center) => distance(center.position, deposit.position) <= BASE_ORE_DISTANCE);

/** Points spread evenly over the map: whoever has seen them all has seen the map. */
const lookoutsOn = (mapSize: number): SimPoint[] => {
  const perSide = Math.max(1, Math.round(mapSize / LOOKOUT_SPACING));
  const along = (index: number) => Math.round(mapSize * ((index + 0.5) / perSide - 0.5));
  return Array.from({ length: perSide ** 2 }, (_, index) =>
    ({ x: along(index % perSide), z: along(Math.floor(index / perSide)) }));
};

/** An enemy unit as last seen. */
interface Sighting {
  position: SimPoint;
  strength: number;
  tick: number;
}

type Attack =
  | { phase: "gathering" }
  /** On the way to `staging`, where the wave closes up before it strikes. */
  | { phase: "marching"; unitIds: readonly string[]; deadline: number }
  | { phase: "striking"; unitIds: readonly string[] };

/**
 * One computer opponent. It plays through the same commands, prices and limits as a person, and
 * decides from the state of the match alone, so equal matches stay equal.
 */
export class SkirmishAi {
  private attack: Attack = { phase: "gathering" };
  private waveSize = FIRST_WAVE_SIZE;
  /** The Scout Drone sent to look at a place instead of mining. */
  private errand?: { scoutId: string; goal: SimPoint; until: "seen" | "reached" };
  /** The armed enemies that may still be out there, by id. */
  private readonly sightings = new Map<string, Sighting>();
  /** The tick each lookout was last in sight; below zero is never. */
  private readonly lastLooked: number[] = [];

  constructor(readonly playerId: string) {}

  /** Everything the next decision depends on besides the match itself. */
  get state() {
    return {
      attack: this.attack, waveSize: this.waveSize, errand: this.errand,
      sightings: [...this.sightings], lastLooked: this.lastLooked,
    };
  }

  think(view: SkirmishView) {
    const known = survey(view, this.playerId);
    this.remember(view, known);
    this.setRallyPoints(view, known);
    this.scout(view, known);
    this.assignScouts(view, known);
    this.spend(view, known);
    const defending = this.defend(view, known);
    this.advanceAttack(view, known, defending);
  }

  // Scouting

  private remember(view: SkirmishView, known: Survey) {
    for (const [id, { position, tick }] of this.sightings) {
      // Whoever is no longer where it was last seen has died or slipped away.
      if (view.sees(position) || view.tick - tick > SIGHTING_LASTS) this.sightings.delete(id);
    }
    for (const raider of known.raiders) {
      this.sightings.set(raider.id, { position: { ...raider.position }, strength: strength([raider]), tick: view.tick });
    }
    for (const [index, lookout] of lookoutsOn(view.mapSize).entries()) {
      if (view.sees(lookout)) this.lastLooked[index] = view.tick;
      else this.lastLooked[index] ??= -1;
    }
  }

  /** Explores until it knows where the enemy lives, and later until it knows ore to expand to. */
  private scout(view: SkirmishView, known: Survey) {
    const { errand } = this;
    const scout = known.scouts.find(({ id }) => id === errand?.scoutId);
    if (!scout || scout.order !== "move" || errand!.until === "seen" && view.sees(errand!.goal)) this.errand = undefined;
    const unseen = this.lastLooked.some((tick) => tick !== view.tick);
    const exploring = unseen
      && (!known.hostileCenters.length || this.wantsOre(view, known) && !this.nextOre(view, known));
    // The last Scout Drone mines, or there would soon be nothing to scout for.
    if (this.errand || !exploring || known.scouts.length < 2) {
      if (!this.errand && scout?.order === "move") view.order({ type: "stop", unitIds: [scout.id] });
      return;
    }
    const explorer = scout ?? known.scouts
      .filter(({ order }) => order !== "build")
      .sort((a, b) => (a.cargoTitanium ?? 0) - (b.cargoTitanium ?? 0))[0];
    if (explorer) this.sendScout(view, explorer, this.nextLookout(view, known, explorer), "seen");
  }

  /**
   * The unseen place that is the shortest way off, or the one unseen for longest once all have been
   * seen. Bases lie about as far from the middle of the map as each other, so that ring comes first.
   */
  private nextLookout(view: SkirmishView, known: Survey, scout: Unit) {
    const middle = { x: 0, z: 0 };
    const ring = distance(known.centers[0]?.position ?? scout.position, middle);
    const cost = (lookout: SimPoint) =>
      distance(lookout, scout.position) + Math.abs(distance(lookout, middle) - ring);
    const lookouts = lookoutsOn(view.mapSize).map((position, index) => ({ index, position }));
    const longest = Math.min(...this.lastLooked);
    const next = lookouts.filter(({ index }) => this.lastLooked[index] === longest)
      .reduce((best, lookout) => cost(lookout.position) < cost(best.position) ? lookout : best);
    // Rock may keep it out of reach and out of sight, and it is not worth a second try before the others.
    this.lastLooked[next.index] = view.tick;
    return next.position;
  }

  private sendScout(view: SkirmishView, scout: Unit, goal: SimPoint, until: "seen" | "reached") {
    if (view.order({ type: "move", unitIds: [scout.id], target: goal })) {
      this.errand = { scoutId: scout.id, goal, until };
    }
  }

  // Economy

  private assignScouts(view: SkirmishView, known: Survey) {
    const free = known.scouts.filter((scout) => scout.order !== "build" && scout.id !== this.errand?.scoutId);
    for (const site of known.sites) {
      const wanted = site.kind === "command-center" && known.scouts.length > 1 ? 2 : 1;
      let builders = known.scouts.filter((scout) => scout.constructionTargetId === site.id).length;
      while (builders < wanted) {
        const builder = nearest(free, site.position);
        if (!builder) break;
        free.splice(free.indexOf(builder), 1);
        view.order({ type: "resume-construction", unitIds: [builder.id], buildingId: site.id });
        builders += 1;
      }
    }
    for (const scout of free) {
      if (scout.order !== "idle") continue;
      const home = nearest(known.activeCenters, scout.position) ?? scout;
      const deposit = nearest(view.deposits.filter((ore) => ore.amount > 0), home.position);
      if (deposit) view.order({ type: "gather", unitIds: [scout.id], depositId: deposit.id });
    }
  }

  /** Buys the most important thing still missing, and saves up when it costs more than there is. */
  private spend(view: SkirmishView, known: Survey) {
    const trainers = known.activeCenters
      .filter((center) => (center.productionQueue?.length ?? 0) < 2)
      .sort((a, b) => (a.productionQueue?.length ?? 0) - (b.productionQueue?.length ?? 0));
    const trainer = trainers[0];
    const train = (kind: UnitKind, center = trainer) => center
      && view.order({ type: "train", buildingId: center.id, kind });

    const shortOfScouts = this.shortOfScouts(view, known, trainers);
    if (shortOfScouts) {
      train("scout-drone", shortOfScouts);
      return;
    }
    const underAttack = strength(known.threats) > strength(known.army);
    if (!underAttack && known.scouts.length && !known.sites.length) {
      const ore = this.nextOre(view, known);
      if (ore) {
        if (view.titanium() >= BUILDING_DEFINITIONS["command-center"].titaniumCost) {
          // Nothing can be built on ground that nobody sees.
          if (!view.sees(ore.position)) this.visit(view, known, ore.position);
          else this.build(view, known, "command-center", ore.position, nearest(known.centers, ore.position)!.position, [17, 19, 21]);
        }
        return;
      }
      if (this.wantsTurret(known)) {
        if (view.titanium() >= BUILDING_DEFINITIONS.turret.titaniumCost) this.buildTurret(view, known);
        return;
      }
    }
    if (trainer) train(this.nextRecruit(view, known));
  }

  /** The Command Center to train a Scout at: one that lacks a crew for its ore, or any while there is not even one crew. */
  private shortOfScouts(view: SkirmishView, known: Survey, trainers: readonly Building[]) {
    const inTraining = (center: Building) =>
      center.productionQueue?.filter((item) => item.kind === "scout-drone").length ?? 0;
    const scouts = known.scouts.length + known.centers.reduce((sum, center) => sum + inTraining(center), 0);
    if (scouts < SCOUTS_PER_BASE) return trainers[0];
    if (scouts >= MAX_SCOUTS) return undefined;
    return trainers.find((center) => {
      const crew = known.scouts.filter((scout) => nearest(known.activeCenters, scout.position) === center).length;
      return crew + inTraining(center) < SCOUTS_PER_BASE
        && within(view.deposits.filter((ore) => ore.amount > 0), center.position, BASE_ORE_DISTANCE).length > 0;
    });
  }

  /** Sends the closest Scout Drone there to look, unless one is on its way. */
  private visit(view: SkirmishView, known: Survey, goal: SimPoint) {
    if (this.errand && distance(this.errand.goal, goal) === 0) return;
    const scout = nearest(known.scouts.filter(({ order }) => order !== "build"), goal);
    // The building sites around it may only come into sight from close by.
    if (scout) this.sendScout(view, scout, goal, "reached");
  }

  /** Whether the ore at home runs low or Titanium piles up faster than one base spends it. */
  private wantsOre(view: SkirmishView, known: Survey) {
    if (!known.centers.length) return false;
    const homeOre = view.deposits.filter((deposit) => atHome(known, deposit))
      .reduce((sum, deposit) => sum + deposit.amount, 0);
    return homeOre < LOW_ORE || view.titanium() >= BUILDING_DEFINITIONS["command-center"].titaniumCost * 1.5;
  }

  /** The deposit to expand to, once it is time to. */
  private nextOre(view: SkirmishView, known: Survey) {
    if (!this.wantsOre(view, known)) return undefined;
    const toHome = (deposit: Deposit) =>
      Math.min(...known.centers.map((center) => distance(center.position, deposit.position)));
    return view.deposits
      .filter((deposit) => deposit.amount > LOW_ORE && !atHome(known, deposit)
        && !known.hostileCenters.some((center) => distance(center.position, deposit.position) <= BASE_ORE_DISTANCE))
      .sort((a, b) => toHome(a) - toHome(b))[0];
  }

  private wantsTurret(known: Survey) {
    const wanted = known.army.length < 5 ? 0 : known.army.length < 9 ? 1 : 2;
    return known.turrets.length < wanted;
  }

  /** The first Turret of a base looks toward the enemy, the next over its Scouts' way to the ore. */
  private buildTurret(view: SkirmishView, known: Survey) {
    const guards = (center: Building) => within(known.turrets, center.position, BASE_THREAT_DISTANCE).length;
    const center = [...known.activeCenters].sort((a, b) => guards(a) - guards(b))[0];
    if (!center) return;
    const towards = guards(center) % 2 === 0
      ? nearest(known.hostileCenters, center.position)
      : nearest(view.deposits.filter((ore) => ore.amount > 0), center.position);
    this.build(view, known, "turret", center.position, towards?.position ?? center.position, [12, 14, 10]);
  }

  /** Places a building at one of these distances from `around`, on the side that faces `towards`. */
  private build(
    view: SkirmishView,
    known: Survey,
    kind: BuildingKind,
    around: SimPoint,
    towards: SimPoint,
    distances: readonly number[],
  ) {
    const facing = Math.atan2(towards.x - around.x, towards.z - around.z);
    let attempts = 0;
    for (const reach of distances) {
      for (let index = 0; index < 16; index += 1) {
        // Fans out from 25 degrees beside the straight line, which stays open for traffic.
        const side = index % 2 ? 1 : -1;
        const angle = facing + side * (Math.floor(index / 2) * Math.PI / 8 + Math.PI / 7);
        const target = {
          x: Math.round(around.x + Math.sin(angle) * metres(reach)),
          z: Math.round(around.z + Math.cos(angle) * metres(reach)),
        };
        if (!view.canBuild(kind, target)) continue;
        const builder = nearest(known.scouts, target);
        if (!builder) return;
        if (view.order({ type: "build", unitIds: [builder.id], kind, target, rotation: Math.PI / 4 })) return;
        // A spot no Scout reaches; every try rebuilds navigation, so leave the rest for later.
        attempts += 1;
        if (attempts === 2) return;
      }
    }
  }

  // Army

  /** The recruit that brings the army closest to its mix, by the Titanium in each kind. */
  private nextRecruit(view: SkirmishView, known: Survey): UnitKind {
    const queued = known.centers.flatMap((center) => center.productionQueue ?? []);
    const share = (kind: keyof typeof ARMY_MIX) => {
      const count = known.army.filter((unit) => unit.kind === kind).length
        + queued.filter((item) => item.kind === kind).length;
      return (count + 1) * UNIT_DEFINITIONS[kind].titaniumCost / ARMY_MIX[kind];
    };
    const kinds: (keyof typeof ARMY_MIX)[] = view.tick >= BEHEMOTH_TICK && !known.threats.length
      ? ["ghostrunner", "hornet", "behemoth"] : ["ghostrunner", "hornet"];
    return kinds.reduce((best, kind) => share(kind) < share(best) ? kind : best);
  }

  /** Recruits gather on the way to the enemy instead of in front of the door. */
  private setRallyPoints(view: SkirmishView, known: Survey) {
    for (const center of known.activeCenters) {
      const rally = center.rallyPoint;
      const enemy = nearest(known.hostileCenters, center.position);
      if (!rally || !enemy || distance(rally, center.position) > center.radius + metres(5)) continue;
      const route = view.route(rally, enemy.position);
      if (route) {
        view.order({ type: "set-rally-point", buildingId: center.id, target: pointAlong(rally, route, RALLY_DISTANCE) });
      }
    }
  }

  /** Sends whoever is at home against raiders, and calls a marching wave back if they are not enough. */
  private defend(view: SkirmishView, known: Survey) {
    if (!known.threats.length) return false;
    const away = this.attack.phase === "gathering" ? [] : this.attack.unitIds;
    let defenders = known.army.filter((unit) => !away.includes(unit.id));
    if (this.attack.phase === "marching" && strength(defenders) < strength(known.threats) * 1.2) {
      this.attack = { phase: "gathering" };
      defenders = known.army;
    }
    this.engage(view, known, defenders, (unit) => nearest(known.threats, unit.position));
    return true;
  }

  private advanceAttack(view: SkirmishView, known: Survey, defending: boolean) {
    const { attack } = this;
    if (attack.phase === "gathering") {
      if (defending) return;
      // The raiders are gone: a Behemoth would shell the empty ground until told otherwise.
      const shelling = known.army.filter((unit) => unit.order === "attack-ground");
      if (shelling.length) view.order({ type: "stop", unitIds: shelling.map((unit) => unit.id) });
      if (view.tick < FIRST_WAVE_TICK) return;
      // The first wave stays small whatever the odds: it is a warning to a new player.
      const decisive = this.waveSize > FIRST_WAVE_SIZE && known.army.length >= FIRST_WAVE_SIZE
        && strength(known.army) > (this.enemyStrength + turretStrength(known.hostileTurrets)) * DECISIVE_ADVANTAGE;
      if (decisive) this.launch(view, known, known.army.length);
      else if (known.army.length >= this.waveSize) this.launch(view, known, this.waveSize);
      return;
    }
    const wave = known.army.filter((unit) => attack.unitIds.includes(unit.id));
    if (!wave.length) {
      this.endWave();
      return;
    }
    const center = centroid(wave);
    const foes = within(known.raiders, center, LOCAL_FIGHT_DISTANCE);
    const guns = within(known.hostileTurrets, center, LOCAL_FIGHT_DISTANCE);
    if (strength(wave) < (strength(foes) + turretStrength(guns)) * RETREAT_SHARE) {
      const home = nearest(known.activeCenters, center);
      if (home) {
        view.order({ type: "move", unitIds: wave.map((unit) => unit.id), target: home.rallyPoint ?? home.position });
      }
      this.endWave();
      return;
    }
    if (attack.phase === "marching") {
      const contact = wave.some((unit) =>
        within(known.raiders, unit.position, ENGAGE_DISTANCE).length
        || within(known.hostileTurrets, unit.position, TURRET_ENGAGE_DISTANCE).length);
      if (!contact && view.tick < attack.deadline && wave.some((unit) => unit.moving)) return;
    }
    // Recruits follow in groups while the fight goes on, never one by one.
    const reserve = known.army.filter((unit) => !attack.unitIds.includes(unit.id));
    if (!defending && reserve.length >= REINFORCEMENT_SIZE
      && strength(wave) > strength(foes) + turretStrength(guns)) wave.push(...reserve);
    this.attack = { phase: "striking", unitIds: wave.map((unit) => unit.id) };
    this.engage(view, known, wave, () => nearest(known.hostileCenters, center));
  }

  /** Of the army as far as it has been seen. */
  private get enemyStrength() {
    return [...this.sightings.values()].reduce((sum, sighting) => sum + sighting.strength, 0);
  }

  private launch(view: SkirmishView, known: Survey, size: number) {
    const target = nearest(known.hostileCenters, centroid(known.army));
    if (!target) return;
    const wave = [...known.army]
      .sort((a, b) => distance(a.position, target.position) - distance(b.position, target.position))
      .slice(0, size);
    const unitIds = wave.map((unit) => unit.id);
    // A small unit can stand where a wide one finds no way out, so the next one's route will do.
    for (const { position } of wave) {
      const route = view.route(position, target.position);
      if (!route) continue;
      const staging = pointAlong(position, route, Math.max(0, routeLength(position, route) - STAGING_DISTANCE));
      view.order({ type: "move", unitIds, target: staging });
      this.attack = { phase: "marching", unitIds, deadline: view.tick + MARCH_TIMEOUT };
      return;
    }
  }

  private endWave() {
    this.attack = { phase: "gathering" };
    this.waveSize = Math.min(MAX_WAVE_SIZE, this.waveSize + WAVE_GROWTH);
  }

  /**
   * Gives each unit the most pressing target near it: an enemy unit, then a Turret that can shoot
   * back, then the objective. A unit keeps a target it is already fighting, so orders stay few.
   */
  private engage(
    view: SkirmishView,
    known: Survey,
    units: readonly Unit[],
    objective: (unit: Unit) => Unit | Building | undefined,
  ) {
    const targets = new Map<string, string[]>();
    for (const unit of units) {
      const reach = isArtillery(unit) ? unit.attackRange ?? 0 : ENGAGE_DISTANCE;
      const near = within(known.hostileUnits, unit.position, reach);
      const target = near.find((foe) => foe.id === unit.attackTargetId && isArmed(foe))
        ?? nearest(near.filter(isArmed), unit.position)
        ?? nearest(within(known.hostileTurrets, unit.position, TURRET_ENGAGE_DISTANCE), unit.position)
        ?? nearest(near, unit.position)
        ?? objective(unit);
      if (!target) continue;
      if (isArtillery(unit)) {
        this.bombard(view, known, unit, target);
        continue;
      }
      if (unit.order === "attack" && unit.attackTargetId === target.id) continue;
      const attackers = targets.get(target.id);
      if (attackers) attackers.push(unit.id);
      else targets.set(target.id, [unit.id]);
    }
    for (const [targetId, unitIds] of targets) view.order({ type: "attack", unitIds, targetId });
  }

  /** Shells a target unless the blast would catch a friendly unit (buildings stay unchecked). */
  private bombard(view: SkirmishView, known: Survey, unit: Unit, target: Unit | Building) {
    const blast = (unit.attackGroundRadius ?? 0) + metres(1);
    if ([...known.army, ...known.scouts].some((friend) => distance(friend.position, target.position) <= blast)) {
      if (unit.order === "attack-ground") view.order({ type: "stop", unitIds: [unit.id] });
      return;
    }
    const aim = unit.attackGroundTarget;
    if (unit.order === "attack-ground" && aim && distance(aim, target.position) <= metres(1.5)) return;
    view.order({ type: "attack-ground", unitIds: [unit.id], target: { ...target.position } });
  }
}
