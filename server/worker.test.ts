import { afterAll, beforeAll, expect, test } from "bun:test";
import { joinRoom, type ClientState, type JoinOptions, type RoomClient } from "@dune77/multiplayer/client";
import type { GameTypes } from "@dune77/multiplayer";
import { chooseAction } from "../apps/hex/src/dune77/ai";
import { HEX_ROOMS_PATH, HEX_VERSION, type HexTypes } from "../apps/hex/src/online/protocol";
import { OnlineSession } from "../apps/hex/src/online/session";
import { generateMap } from "../src/map";
import { RemoteMatchSession } from "../src/matchSession";
import { toSimPoint } from "../src/sim/units";
import { DUNE77_MAP_PLAYERS, DUNE77_ROOMS_PATH, DUNE77_VERSION, type Dune77Types, type Dune77View } from "../src/multiplayer/protocol";
import { shared } from "./testing";

let origin: string;
let harness: Bun.Subprocess;
const clients: { close(): void }[] = [];

beforeAll(async () => {
  origin = await new Promise<string>((resolve, reject) => {
    harness = Bun.spawn(["node", `${import.meta.dir}/worker.harness.ts`], {
      serialization: "json",
      ipc: resolve,
      onExit: (_, code) => reject(new Error(`The harness exited with ${code}`)),
      stdout: "inherit",
      stderr: "inherit",
    });
  });
}, 60_000);

afterAll(async () => {
  for (const client of clients) client.close();
  harness.disconnect();
  await harness.exited;
}, 60_000);

const joinAs = <T extends GameTypes>(code: string, name: string, options: Partial<JoinOptions> & { version: number }) => {
  const client = joinRoom<T>({ code, name, url: origin, token: `token-of-player-${name}`, ...options });
  clients.push(client);
  return client;
};

const join = (code: string, name: string, options: Partial<JoinOptions> = {}) =>
  joinAs<Dune77Types>(code, name, { version: DUNE77_VERSION, prefix: DUNE77_ROOMS_PATH, ...options });

/** Keeps `cut`, which drops the connection as a lost network would. */
const cuttableSocket = () => {
  let wire: WebSocket | undefined;
  class CuttableSocket extends WebSocket {
    constructor(url: string) {
      super(url);
      wire = this;
    }
  }
  return { WebSocket: CuttableSocket, cut: () => wire!.terminate() };
};

const until = <T extends GameTypes>(
  client: RoomClient<T>, ready: (state: ClientState<T>) => boolean | undefined, limitMs = 20_000,
) =>
  new Promise<ClientState<T>>((resolve, reject) => {
    const check = () => {
      if (!ready(client.state)) return;
      clearTimeout(timer);
      stop();
      resolve(client.state);
    };
    const timer = setTimeout(() => {
      stop();
      const { view: _view, ...state } = client.state;
      reject(new Error(`Timed out in ${JSON.stringify(state)}`));
    }, limitMs);
    const stop = client.subscribe(check);
    check();
  });

const connected = <T extends GameTypes>(client: RoomClient<T>) =>
  until(client, ({ status, room }) => status === "connected" && room !== undefined);

test("two players play a match in workerd, through a dropped connection, to a surrender", async () => {
  const response = await fetch(new URL(DUNE77_ROOMS_PATH, origin), { method: "POST" });
  expect(response.status).toBe(201);
  const { code } = await response.json() as { code: string };

  const { cut, ...socket } = cuttableSocket();
  const ana = join(code, "ana", socket);
  await connected(ana);
  const bo = join(code, "bo");
  await connected(bo);
  ana.setReady(true);
  bo.setReady(true);
  const [{ view }, { view: theirs }] = await Promise.all([ana, bo].map((client) => until(client, ({ view }) => view !== undefined)));

  // The seed is all a client needs to draw the ground that the server's units walk on.
  const map = generateMap(view!.seed, DUNE77_MAP_PLAYERS);
  expect([view!, theirs!].flatMap(({ buildings }) => Object.values(buildings)).map(({ position }) => position))
    .toEqual(map.startingLocations.map(({ x, z }) => toSimPoint(x, z)));
  expect(Object.keys(view!.titaniumDeposits)).toEqual(map.titaniumDeposits.map(({ id }) => id));

  const scout = "player-1-start-1";
  const start = view!.units[scout]!.position;
  const target = theirs!.buildings["player-2-command-center"]!.position;
  expect(theirs!.units).not.toHaveProperty([scout]);
  expect(await ana.send({ type: "move", unitIds: [scout], target })).toEqual({ ok: true });
  expect(await bo.send({ type: "move", unitIds: [scout], target }))
    .toEqual({ ok: false, reason: "rejected" });
  await until(ana, ({ view }) => {
    const { x, z } = view!.units[scout]!.position;
    return Math.hypot(x - start.x, z - start.z) > 3_000;
  });

  cut();
  await until(ana, ({ status }) => status === "reconnecting");
  const paused = await until(bo, ({ room }) => room?.paused);
  expect(paused.room?.seats[0]).toMatchObject({ connected: false, forfeitAt: expect.any(Number) });
  const pausedAt = paused.view!.tick;
  expect(await bo.send({ type: "stop", unitIds: ["player-2-start-1"] })).toEqual({ ok: false, reason: "paused" });
  await connected(ana);
  await until(bo, ({ room }) => room?.paused === false);

  // Patches carry on from the view that ana was sent on returning. The scout flies on to the enemy's
  // base, and what both players then see of each other is the same.
  const seen = [ana, bo].map((client) => {
    const views = new Map<number, Dune77View>();
    client.subscribe(() => views.set(client.state.view!.tick, client.state.view!));
    return views;
  });
  const met = () => [...seen[0]!.values()].find(({ tick, units, buildings }) =>
    units["player-2-start-1"] && buildings["player-2-command-center"] && seen[1]!.get(tick)?.units[scout]);
  // The flight takes up to 23 seconds, depending on the map that the room draws.
  await until(bo, () => met() !== undefined, 40_000);
  const { tick } = met()!;
  expect(tick).toBeGreaterThan(pausedAt);
  const [mine, bos] = seen.map((views) => shared(views.get(tick)!));
  const both = <T extends { id: string }>(list: T[], other: T[]) =>
    list.filter(({ id }) => other.some((item) => item.id === id)).sort((a, b) => a.id < b.id ? -1 : 1);
  expect(both(mine!.units, bos!.units).length).toBeGreaterThan(1);
  expect(both(mine!.units, bos!.units)).toEqual(both(bos!.units, mine!.units));
  expect(both(mine!.buildings, bos!.buildings)).toEqual(both(bos!.buildings, mine!.buildings));

  const session = new RemoteMatchSession(bo);
  expect(session.playerId).toBe("player-2");
  ana.leave();
  const { room } = await until(bo, ({ room }) => room?.outcome !== undefined);
  expect(room).toMatchObject({
    phase: "finished",
    outcome: { type: "completed", result: { winner: 1, defeated: [0] } },
  });
  let last = session.readFrame(0)!;
  for (let frame: typeof last | undefined = last; frame; frame = session.readFrame(last.version)) last = frame;
  expect(last.matchResult).toMatchObject({
    winnerId: "player-2", defeatedPlayerIds: ["player-1"], stats: { "player-2": { unitsLost: 0 } },
  });
  expect(session.forfeited).toBe(true);
}, 90_000);

/** Opens a room with two players, and returns them with how long they waited for the match to begin. */
const startRoom = async (name: string) => {
  const response = await fetch(new URL(DUNE77_ROOMS_PATH, origin), { method: "POST" });
  const { code } = await response.json() as { code: string };
  const players = [join(code, `${name}-1`), join(code, `${name}-2`)];
  for (const player of players) await connected(player);
  const startedAt = performance.now();
  for (const player of players) player.setReady(true);
  await Promise.all(players.map((player) => until(player, ({ view }) => view !== undefined)));
  return { players, startMs: performance.now() - startedAt };
};

test("matches start at once, without holding up a match in another room", async () => {
  const first = await startRoom("first");
  const ticks: { tick: number; at: number }[] = [];
  first.players[0]!.subscribe(() => {
    const { tick } = first.players[0]!.state.view!;
    if (tick !== ticks.at(-1)?.tick) ticks.push({ tick, at: performance.now() });
  });
  await until(first.players[0]!, ({ view }) => view!.tick >= 10);
  const starts = [first.startMs];
  for (const name of ["second", "third", "fourth"]) starts.push((await startRoom(name)).startMs);
  const last = first.players[0]!.state.view!.tick;
  await until(first.players[0]!, ({ view }) => view!.tick >= last + 10);

  const slowestTick = Math.max(...ticks.slice(1).map(({ at }, index) => at - ticks[index]!.at));
  console.log(`matches started in ${starts.map((ms) => ms.toFixed(0)).join(", ")} ms; the longest gap between ticks meanwhile was ${slowestTick.toFixed(0)} ms`);
  // Generous, because a busy machine can hold up either. Generating a map takes seconds.
  expect(Math.max(...starts)).toBeLessThan(500);
  expect(slowestTick).toBeLessThan(400);
}, 60_000);

test("two players play the hex game in workerd, through a dropped connection, to a surrender", async () => {
  const response = await fetch(new URL(HEX_ROOMS_PATH, origin), { method: "POST" });
  expect(response.status).toBe(201);
  const { code } = await response.json() as { code: string };
  const sockets = [cuttableSocket(), cuttableSocket()];
  const players = sockets.map(({ WebSocket }, index) =>
    joinAs<HexTypes>(code, `hex-${index}`, { version: HEX_VERSION, prefix: HEX_ROOMS_PATH, WebSocket }));
  for (const player of players) await connected(player);
  for (const player of players) player.setReady(true);
  const sessions = await Promise.all(players.map(async (player) =>
    new OnlineSession(player, (await until(player, ({ view }) => view !== undefined)).view!)));
  const first = sessions.findIndex(({ seats }) => seats[0] === 0);
  const second = 1 - first;
  const versionOf = (index: number) => sessions[index]!.getSnapshot().version;
  const reaches = (index: number, version: number) => until(players[index]!, () => versionOf(index) >= version);
  const updates: { version: number; events: number }[] = [];
  sessions[second]!.subscribe(({ events, snapshot: { version } }) => updates.push({ version, events: events.length }));

  // The first player's whole turn, as the computer opponent would play it.
  expect(sessions[second]!.getLegalActions()).toEqual([]);
  while (sessions[first]!.getSnapshot().state.active === 0) {
    const { state, version } = sessions[first]!.getSnapshot();
    expect(await sessions[first]!.dispatch(chooseAction(state))).toEqual({ ok: true });
    await reaches(first, version + 1);
  }
  const played = versionOf(first);
  await reaches(second, played);
  expect(sessions[second]!.getSnapshot()).toEqual(sessions[first]!.getSnapshot());
  expect(updates.map(({ version }) => version)).toEqual(Array.from({ length: played }, (_, index) => index + 1));
  expect(updates.every(({ events }) => events > 0)).toBe(true);
  expect(sessions[second]!.getLegalActions().length).toBeGreaterThan(1);

  // The first player misses two actions, and is shown their result alone.
  sockets[first]!.cut();
  await until(players[second]!, ({ room }) => room?.seats.some(({ connected }) => !connected));
  expect(sessions[first]!.isConnected).toBe(false);
  expect(await sessions[first]!.dispatch({ type: "end-turn" })).toEqual({ ok: false, reason: "disconnected" });
  const missed: number[] = [];
  sessions[first]!.subscribe(({ events }) => missed.push(events.length));
  for (const type of ["hold", "end-turn"] as const) {
    const action = sessions[second]!.getLegalActions().find((legal) => legal.type === type)!;
    expect(await sessions[second]!.dispatch(action)).toEqual({ ok: true });
    await reaches(second, versionOf(second) + 1);
  }
  await reaches(first, played + 2);
  expect(sessions[first]!.getSnapshot()).toEqual(sessions[second]!.getSnapshot());
  expect(missed).toEqual([0]);

  players[first]!.leave();
  const { room, seat } = await until(players[second]!, ({ room }) => room?.outcome !== undefined);
  expect(room?.outcome).toEqual({ type: "completed", result: { winner: seat! } });
  expect(sessions[second]!.getSnapshot().state.winner).toBe(1);
}, 60_000);

test("everything but the room API is the website's", async () => {
  expect(await (await fetch(new URL("/", origin))).text()).toBe("the website");
  for (const path of ["/api/rooms", "/api/mp/rts", "/api/mp/hex"]) {
    expect((await fetch(new URL(path, origin), { method: "POST" })).status).not.toBe(201);
  }
});
