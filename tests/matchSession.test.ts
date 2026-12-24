import type { Applied } from "@dune77/multiplayer";
import type { ClientState, RoomClient } from "@dune77/multiplayer/client";
import { beforeAll, describe, expect, test } from "bun:test";
import { LocalMatchSession, RemoteMatchSession } from "../src/matchSession";
import type { Dune77Types, Dune77View } from "../src/multiplayer/protocol";
import { initializeNavigation } from "../src/sim/navigation";
import {
  LocalUnitSimulation,
  POSITION_SCALE,
  toSimPoint,
  type BuildingState,
  type PlayerCommand,
  type SimulationEvent,
  type UnitState,
} from "../src/sim/units";

const unit = (): UnitState => ({
  id: "unit-1",
  kind: "ghostrunner",
  ownerId: "player-1",
  health: 140,
  maxHealth: 140,
  pushable: true,
  radius: 450,
  speed: 9 * POSITION_SCALE,
  attackDamage: 20,
  attackIntervalTicks: 11,
  attackCooldownTicks: 0,
  position: toSimPoint(0, 0),
  target: toSimPoint(0, 0),
  path: [],
  order: "idle",
  moving: false,
  attacking: false,
});

const commandCenter = (id: string, ownerId: string, x: number, health = 2_500): BuildingState => ({
  id,
  kind: "command-center",
  lifecycle: "active",
  constructionProgress: 1,
  ownerId,
  position: toSimPoint(x, 0),
  rotation: 0,
  radius: 5_580,
  attackRadius: 5_000,
  health,
  maxHealth: 2_500,
  productionQueue: [],
  rallyPoint: toSimPoint(x + 10, 0),
});

beforeAll(() => initializeNavigation());

describe("match sessions", () => {
  test("publishes authoritative ore, cargo and delivered titanium through the session", () => {
    const scout: UnitState = { ...unit(), kind: "scout-drone", radius: 306 };
    scout.position = toSimPoint(8, 0);
    scout.target = { ...scout.position };
    const deposit = {
      id: "ore", position: toSimPoint(0, 0), radius: 3000, amount: 7, initialAmount: 7,
    };
    const simulation = new LocalUnitSimulation([scout], [commandCenter("home", "player-1", 20)],
      undefined, { titaniumDeposits: [deposit] });
    const session = new LocalMatchSession("player-1", simulation);
    try {
      const initial = session.readFrame(0)!;
      expect(initial.titaniumDeposits).toEqual([deposit]);
      expect(initial.playerTitanium).toEqual({});
      expect(session.submit({ type: "gather", unitIds: [scout.id], depositId: deposit.id }).status).toBe("accepted");
      session.advance(8);
      const final = session.readFrame(initial.version)!;
      expect(final.titaniumDeposits?.[0]?.amount).toBe(0);
      expect(final.units[0]?.cargoTitanium).toBe(0);
      expect(final.playerTitanium).toEqual({ "player-1": 7 });
    } finally {
      session.dispose();
    }
  });

  test("local sessions own ticking and only publish changed frames", () => {
    const session = new LocalMatchSession("player-1", new LocalUnitSimulation([unit()]));
    const initial = session.readFrame(0)!;
    expect(session.readFrame(initial.version)).toBeUndefined();

    const submission = session.submit({
      type: "move",
      unitIds: ["unit-1"],
      target: toSimPoint(10, 0),
    });
    expect(submission).toMatchObject({ status: "accepted", serverTick: 0 });
    const commanded = session.readFrame(initial.version)!;
    expect(commanded.units[0]).toMatchObject({ order: "move", moving: true });

    session.advance(0.1);
    const advanced = session.readFrame(commanded.version)!;
    expect(advanced.tick).toBe(1);
    expect(advanced.units[0]!.position.x).toBe(900);
  });

  test("publishes the authoritative command-center elimination result", () => {
    const attacker = unit();
    attacker.position = toSimPoint(8, 0);
    attacker.target = { ...attacker.position };
    attacker.attackRange = 14 * POSITION_SCALE;
    attacker.attackDamage = 30;
    const playerCenter = commandCenter("player-center", "player-1", -20);
    const enemyCenter = commandCenter("enemy-center", "player-2", 10, 30);
    const simulation = new LocalUnitSimulation(
      [attacker],
      [playerCenter, enemyCenter],
      undefined,
      { commandCenterElimination: ["player-1", "player-2"] },
    );
    const session = new LocalMatchSession("player-1", simulation);

    session.submit({ type: "attack", unitIds: [attacker.id], targetId: enemyCenter.id });
    session.advance(0.2);

    const resolvedFrame = session.readFrame(0)!;
    expect(resolvedFrame.matchResult).toMatchObject({
      winnerId: "player-1",
      defeatedPlayerIds: ["player-2"],
      resolvedTick: 2,
    });
    session.advance(1);
    expect(session.readFrame(resolvedFrame.version)).toBeUndefined();
  });
});

const view = (tick: number, change: Partial<Dune77View> = {}): Dune77View => {
  const { path: _path, target: _target, ...soldier } = unit();
  return {
    seed: 7,
    tick,
    seats: { 0: "player-1", 1: "player-2" },
    units: { [soldier.id]: soldier },
    buildings: {
      home: commandCenter("home", "player-1", -20),
      away: commandCenter("away", "player-2", 20),
    },
    titaniumDeposits: {},
    playerTitanium: { "player-1": 250, "player-2": 250 },
    explored: {},
    ...change,
  };
};

const stats = { titaniumMined: 5, unitsTrained: 1, unitsLost: 2, enemyUnitsDestroyed: 3 };

/** The room as the player in seat 1 sees it, where the test plays the server. */
const createRoom = () => {
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(events: SimulationEvent[]) => void>();
  const commands: { command: PlayerCommand; answer: (result: Applied) => void }[] = [];
  let state: ClientState<Dune77Types> = {
    status: "connected",
    seat: 1,
    room: { phase: "playing", options: {}, seats: [], paused: false },
    view: view(3),
  };
  const update = (change: Partial<ClientState<Dune77Types>>) => {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  };
  const client: RoomClient<Dune77Types> = {
    get state() { return state; },
    rttMs: undefined,
    serverNow: () => 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onEvents(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    send: (command) => new Promise((answer) => commands.push({ command, answer })),
    setReady() {},
    setOptions() {},
    leave() {},
    close() {},
  };
  return {
    client,
    commands,
    listeners,
    update,
    changeRoom: (change: Partial<NonNullable<typeof state.room>>) => update({ room: { ...state.room!, ...change } }),
    tick(next: Dune77View, events: SimulationEvent[] = []) {
      update({ view: next });
      if (events.length) for (const listener of eventListeners) listener(events);
    },
  };
};

describe("remote match sessions", () => {
  test("play for the player in this client's seat, from the state the match is in", () => {
    const session = new RemoteMatchSession(createRoom().client);
    expect(session).toMatchObject({ playerId: "player-2", seed: 7, waiting: false, outcome: undefined });
    const frame = session.readFrame(0)!;
    expect(frame).toMatchObject({ tick: 3, full: true, playerTitanium: { "player-2": 250 }, events: [] });
    expect(frame.buildings.map(({ id }) => id)).toEqual(["home", "away"]);
    // The server keeps an opponent's plans to itself, and the presentation still needs a target.
    expect(frame.units[0]).toMatchObject({ id: "unit-1", path: [], target: toSimPoint(0, 0) });
    expect(session.readFrame(frame.version)).toBeUndefined();
  });

  test("deliver each tick with its own events", () => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    const opening = session.readFrame(0)!;
    const death: SimulationEvent = { type: "unit-died", tick: 5, id: "unit-1", attackerId: "other" };
    room.tick(view(4));
    room.tick(view(5, { units: {} }), [death]);
    const first = session.readFrame(opening.version)!;
    expect(first).toMatchObject({ tick: 4, events: [] });
    const second = session.readFrame(first.version)!;
    expect(second).toMatchObject({ tick: 5, units: [], events: [death] });
    expect(session.readFrame(second.version)).toBeUndefined();
  });

  test("skip to the present when nobody has been watching", () => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    let version = session.readFrame(0)!.version;
    for (let tick = 4; tick <= 600; tick += 1) room.tick(view(tick));
    const ticks: number[] = [];
    for (let frame = session.readFrame(version); frame; frame = session.readFrame(version)) {
      version = frame.version;
      ticks.push(frame.tick);
    }
    expect(ticks.length).toBeLessThanOrEqual(10);
    expect(ticks.at(-1)).toBe(600);
  });

  test("queue a command and learn from the server whether it was accepted", async () => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    const command: PlayerCommand = { type: "stop", unitIds: ["unit-1"] };
    const [first, second] = [session.submit(command), session.submit(command)];
    expect(first.status).toBe("queued");
    expect(room.commands.map((sent) => sent.command)).toEqual([command, command]);
    expect(session.commandResult(first.commandId)).toBeUndefined();
    room.commands[0]!.answer({ ok: true });
    room.commands[1]!.answer({ ok: false, reason: "paused" });
    await Promise.resolve();
    expect(session.commandResult(first.commandId)).toEqual({ accepted: true });
    expect(session.commandResult(second.commandId)).toEqual({ accepted: false });
  });

  test("wait while either player is away", () => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    room.changeRoom({ paused: true });
    expect(session.waiting).toBe(true);
    room.changeRoom({ paused: false });
    expect(session.waiting).toBe(false);
    room.update({ status: "reconnecting" });
    expect(session).toMatchObject({ waiting: true, status: "reconnecting" });
  });

  test("end with the server's result, and leave the room to a rematch", () => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    let { version } = session.readFrame(0)!;
    const { home } = view(9).buildings;
    room.tick(view(9, { buildings: { home: home! } }));
    const result = { winner: 0, defeated: [1], resolvedTick: 9, stats: { "player-1": stats, "player-2": stats } };
    room.changeRoom({ phase: "finished", outcome: { type: "completed", result } });
    version = session.readFrame(version)!.version;
    expect(session.readFrame(version)?.matchResult).toEqual({
      winnerId: "player-1", defeatedPlayerIds: ["player-2"], resolvedTick: 9, stats: result.stats,
    });
    expect(session).toMatchObject({ waiting: false, forfeited: false });

    room.changeRoom({ phase: "playing", outcome: undefined });
    room.tick(view(1));
    expect(session.readFrame(version + 1)).toBeUndefined();
    expect(session.outcome?.type).toBe("completed");
    expect(room.listeners.size).toBe(0);
  });

  test("tell a forfeit from a lost base", () => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    const result = { winner: 1, defeated: [0], resolvedTick: 3, stats: {} };
    room.changeRoom({ phase: "finished", outcome: { type: "completed", result } });
    expect(session.forfeited).toBe(true);
  });

  test.each([
    ["the server loses the match", { room: { phase: "finished", options: {}, seats: [], paused: false, outcome: { type: "interrupted" } } }],
    ["the room is gone", { status: "closed", error: "not-found" }],
  ] satisfies [string, Partial<ClientState<Dune77Types>>][])("are interrupted when %s", (_, change) => {
    const room = createRoom();
    const session = new RemoteMatchSession(room.client);
    const { version } = session.readFrame(0)!;
    room.update(change);
    expect(session).toMatchObject({ outcome: { type: "interrupted" }, waiting: false, forfeited: false });
    expect(session.readFrame(version)).toBeUndefined();
  });
});
