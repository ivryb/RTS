import { afterAll, beforeAll, expect, test } from "bun:test";
import { joinRoom, type ClientState, type JoinOptions, type RoomClient } from "@dune77/multiplayer/client";
import { generateMap } from "../src/map";
import { RemoteMatchSession } from "../src/matchSession";
import { toSimPoint } from "../src/sim/units";
import { DUNE77_MAP_PLAYERS, DUNE77_ROOMS_PATH, DUNE77_VERSION, type Dune77Types, type Dune77View } from "../src/multiplayer/protocol";
import { shared } from "./testing";

let origin: string;
let harness: Bun.Subprocess;
const clients: RoomClient<Dune77Types>[] = [];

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

const join = (code: string, name: string, options: Partial<JoinOptions> = {}) => {
  const client = joinRoom<Dune77Types>({
    code, name, version: DUNE77_VERSION, url: origin, prefix: DUNE77_ROOMS_PATH, token: `token-of-player-${name}`, ...options,
  });
  clients.push(client);
  return client;
};

const until = (client: RoomClient<Dune77Types>, ready: (state: ClientState<Dune77Types>) => boolean | undefined) =>
  new Promise<ClientState<Dune77Types>>((resolve, reject) => {
    const check = () => {
      if (!ready(client.state)) return;
      clearTimeout(timer);
      stop();
      resolve(client.state);
    };
    const timer = setTimeout(() => {
      stop();
      const { view, ...state } = client.state;
      reject(new Error(`Timed out at tick ${view?.tick} of ${JSON.stringify(state)}`));
    }, 20_000);
    const stop = client.subscribe(check);
    check();
  });

const connected = (client: RoomClient<Dune77Types>) =>
  until(client, ({ status, room }) => status === "connected" && room !== undefined);

test("two players play a match in workerd, through a dropped connection, to a surrender", async () => {
  const response = await fetch(new URL(DUNE77_ROOMS_PATH, origin), { method: "POST" });
  expect(response.status).toBe(201);
  const { code } = await response.json() as { code: string };

  let wire: WebSocket | undefined;
  class CuttableSocket extends WebSocket {
    constructor(url: string) {
      super(url);
      wire = this;
    }
  }
  const ana = join(code, "ana", { WebSocket: CuttableSocket });
  await connected(ana);
  const bo = join(code, "bo");
  await connected(bo);
  ana.setReady(true);
  bo.setReady(true);
  const [{ view }] = await Promise.all([ana, bo].map((client) => until(client, ({ view }) => view !== undefined)));

  // The seed is all a client needs to draw the ground that the server's units walk on.
  const map = generateMap(view!.seed, DUNE77_MAP_PLAYERS);
  expect(Object.values(view!.buildings).map(({ position }) => position))
    .toEqual(map.startingLocations.map(({ x, z }) => toSimPoint(x, z)));
  expect(Object.keys(view!.titaniumDeposits)).toEqual(map.titaniumDeposits.map(({ id }) => id));

  const scout = "player-1-start-1";
  const start = view!.units[scout]!.position;
  const target = view!.buildings["player-2-command-center"]!.position;
  expect(await ana.send({ type: "move", unitIds: [scout], target })).toEqual({ ok: true });
  expect(await bo.send({ type: "move", unitIds: [scout], target }))
    .toEqual({ ok: false, reason: "rejected" });
  for (const client of [ana, bo]) {
    await until(client, ({ view }) => {
      const { x, z } = view!.units[scout]!.position;
      return Math.hypot(x - start.x, z - start.z) > 3_000;
    });
  }

  wire!.terminate();
  await until(ana, ({ status }) => status === "reconnecting");
  const paused = await until(bo, ({ room }) => room?.paused);
  expect(paused.room?.seats[0]).toMatchObject({ connected: false, forfeitAt: expect.any(Number) });
  const pausedAt = paused.view!.tick;
  expect(await bo.send({ type: "stop", unitIds: ["player-2-start-1"] })).toEqual({ ok: false, reason: "paused" });
  await connected(ana);
  await until(bo, ({ room }) => room?.paused === false);

  // Patches carry on from the view that ana was sent on returning, so both now hold the same match.
  const seen = new Map<number, Dune77View>();
  bo.subscribe(() => seen.set(bo.state.view!.tick, bo.state.view!));
  const resumed = await until(ana, ({ view }) => view!.tick >= pausedAt + 5);
  await until(bo, ({ view }) => view!.tick >= resumed.view!.tick);
  expect(shared(seen.get(resumed.view!.tick)!)).toEqual(shared(resumed.view!));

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
}, 60_000);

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

test("everything but the room API is the website's", async () => {
  expect(await (await fetch(new URL("/", origin))).text()).toBe("the website");
  for (const path of ["/api/rooms", "/api/mp/rts", "/api/mp/hex/rooms"]) {
    expect((await fetch(new URL(path, origin), { method: "POST" })).status).not.toBe(201);
  }
});
