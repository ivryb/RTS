import { afterAll, beforeAll, expect, test } from "bun:test";
import { joinRoom, type ClientState, type JoinOptions, type RoomClient } from "./client";
import type { GameTypes } from "./game";
import { CloseCode, KEEPALIVE, RETRY_CLOSE, parseRoomCode } from "./protocol";
import type { HarnessReply, HarnessRequest } from "./server.harness";
import type { NimTypes, RaceTypes } from "./testGames";

const BANNED_TOKEN = "token-of-a-banned-player";

/** A real workerd whose rooms all run one game. */
const serve = (className: "Nim" | "Race") => {
  let origin: URL;
  let harness: Bun.Subprocess;
  let settle: (reply: HarnessReply) => void;

  /** Waits for the harness to be done, after it is started or asked for something. */
  const reply = async (ask: () => void) => {
    const answer = await new Promise<HarnessReply>((resolve) => {
      settle = resolve;
      ask();
    });
    if (!answer.ok) throw new Error(answer.error);
    origin = new URL(answer.origin);
  };
  const ask = (message: HarnessRequest) => reply(() => harness.send(message));
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, origin), init);

  return {
    listen: () => reply(() => {
      harness = Bun.spawn(["node", `${import.meta.dir}/server.harness.ts`, className, BANNED_TOKEN], {
        serialization: "json",
        ipc: (message: HarnessReply) => settle(message),
        onExit: (_, code) => settle({ ok: false, error: `The harness exited with ${code}` }),
        stdout: "inherit",
        stderr: "inherit",
      });
    }),
    async stop() {
      harness.disconnect();
      await harness.exited;
    },
    hibernate: (code: string) => ask({ do: "hibernate", code }),
    restart: () => ask({ do: "restart" }),
    request,
    async open(options: object) {
      const response = await request("/api/rooms", { method: "POST", body: JSON.stringify(options) });
      const { code } = await response.json() as { code: string };
      return code;
    },
    join<T extends GameTypes>(code: string, name: string, options: Partial<JoinOptions> = {}) {
      const client = joinRoom<T>({
        code, name, version: 1, url: origin, token: `token-of-player-${name}`, pingMs: 300, ...options,
      });
      clients.push(client);
      return client;
    },
    /** A bare socket that does nothing by itself, except say hello if it has a name. */
    async connect(code: string, name?: string) {
      const socket = new WebSocket(new URL(`/api/rooms/${code}/ws`, origin.href.replace("http", "ws")));
      const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve));
      await new Promise((resolve) => socket.addEventListener("open", resolve));
      if (name) socket.send(JSON.stringify({ t: "hello", version: 1, token: `token-of-player-${name}`, name }));
      return { socket, closed };
    },
  };
};

const clients: { close(): void }[] = [];
const nim = serve("Nim");
const race = serve("Race");

beforeAll(() => Promise.all([nim.listen(), race.listen()]), 60_000);
afterAll(async () => {
  for (const client of clients) client.close();
  await Promise.all([nim.stop(), race.stop()]);
}, 60_000);

const until = <T extends GameTypes>(client: RoomClient<T>, ready: (state: ClientState<T>) => boolean | undefined) =>
  new Promise<ClientState<T>>((resolve, reject) => {
    const check = () => {
      if (!ready(client.state)) return;
      clearTimeout(timer);
      stop();
      resolve(client.state);
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`Timed out at ${JSON.stringify(client.state)}`));
    }, 4_000);
    const stop = client.subscribe(check);
    check();
  });

const connected = <T extends GameTypes>(client: RoomClient<T>) =>
  until(client, ({ status, room }) => status === "connected" && room !== undefined);

/** Opens a room, seats ana and then bo, and starts the match. */
const play = async <T extends GameTypes>(
  server: typeof nim,
  options: T["Options"],
  anaOptions?: Partial<JoinOptions>,
) => {
  const code = await server.open(options);
  const ana = server.join<T>(code, "ana", anaOptions);
  await connected(ana);
  const bo = server.join<T>(code, "bo");
  await connected(bo);
  ana.setReady(true);
  bo.setReady(true);
  await Promise.all([ana, bo].map((client) =>
    until(client, ({ room, view }) => room?.phase === "playing" && view !== undefined)));
  return { code, ana, bo };
};

/** A socket class whose current connection a test can cut. */
const cuttable = () => {
  let latest: WebSocket | undefined;
  return {
    WebSocket: class extends WebSocket {
      constructor(url: string) {
        super(url);
        latest = this;
      }
    },
    cut: () => latest?.terminate(),
  };
};

test("a room is opened with a readable code, from any site", async () => {
  const response = await nim.request("/api/rooms", { method: "POST", body: JSON.stringify({ stones: 5 }) });
  expect(response.status).toBe(201);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  const body = await response.json() as { code: string };
  expect(body).toEqual({ code: expect.any(String) });
  expect(parseRoomCode(body.code)).toBe(body.code);

  const preflight = await nim.request("/api/rooms", { method: "OPTIONS" });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("Access-Control-Allow-Methods")).toBe("POST");
});

test("a code that is already taken is not handed out again", async () => {
  const taken = await nim.open({ stones: 7 });
  const response = await nim.request("/api/rooms", {
    method: "POST",
    body: JSON.stringify({ stones: 5 }),
    headers: { "X-First-Code": taken },
  });
  expect(response.status).toBe(201);
  expect((await response.json() as { code: string }).code).not.toBe(taken);
  expect((await connected(nim.join<NimTypes>(taken, "ana"))).room?.options).toEqual({ stones: 7 });
});

test.each([
  ["POST", "/api/rooms", "{", 400, "invalid-json"],
  ["POST", "/api/rooms", "", 400, "invalid-options"],
  ["POST", "/api/rooms", '{"stones":"many"}', 400, "invalid-options"],
  ["GET", "/api/rooms", undefined, 405, "method-not-allowed"],
  ["GET", "/api/rooms/ABC/ws", undefined, 404, "not-found"],
  ["GET", "/api/rooms/ABCDE0/ws", undefined, 404, "not-found"],
  ["POST", "/api/rooms/ABCDEF/ws", "", 405, "method-not-allowed"],
  ["GET", "/api/rooms/ABCDEF/ws", undefined, 426, "expected-websocket"],
])("%s %s with body %p answers %d", async (method, path, body, status, error) => {
  const response = await nim.request(path, { method, body });
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error });
});

test("a request to open a room may hold 16 KB, whether or not it says how long it is", async () => {
  const body = (bytes: number) => JSON.stringify({ stones: 5 }).padEnd(bytes);
  const post = (content: BodyInit) => nim.request("/api/rooms", { method: "POST", body: content });
  expect((await post(body(16 * 1024))).status).toBe(201);
  // Only just too large, because the local server drops a connection whose upload is cut off midway.
  const unsized = new ReadableStream({
    start(controller) {
      for (const part of [body(9 * 1024), " ".repeat(8 * 1024)]) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  for (const oversized of [body(16 * 1024 + 1), unsized]) {
    const response = await post(oversized);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "too-large" });
  }
});

test.each(["/", "/api/rooms/", "/api/rooms/ABCDEF", "/api/other"])("%s is left to the Worker", async (path) => {
  const response = await nim.request(path);
  expect(await response.text()).toBe("static page");
});

test("a Worker can mount the rooms of another game under a prefix of their own", async () => {
  const prefix = "/api/games/other/rooms";
  const response = await nim.request(prefix, { method: "POST", body: JSON.stringify({ stones: 5 }) });
  expect(response.status).toBe(201);
  const { code } = await response.json() as { code: string };
  const { room } = await connected(nim.join<NimTypes>(code, "ana", { prefix }));
  expect(room?.options).toEqual({ stones: 5 });
  expect(await (await nim.request(`${prefix}-old/${code}/ws`)).text()).toBe("static page");
});

test("joining a room that was never opened fails for good", async () => {
  const client = nim.join<NimTypes>("ABCDEF", "ana");
  expect(await until(client, ({ status }) => status === "closed")).toMatchObject({ error: "not-found" });
});

test("a turn-based match is played to its end", async () => {
  const { ana, bo } = await play<NimTypes>(nim, { stones: 4 });
  expect(ana.state.view).toMatchObject({ stones: 4, turn: 0 });
  expect(await bo.send({ take: 1 })).toEqual({ ok: false, reason: "not-your-turn" });
  expect(await ana.send({ take: 1 })).toEqual({ ok: true });
  await until(bo, ({ view }) => view?.turn === 1);
  expect(await bo.send({ take: 3 })).toEqual({ ok: true });
  const { room } = await until(ana, ({ room }) => room?.outcome !== undefined);
  expect(room).toMatchObject({ phase: "finished", outcome: { type: "completed", result: { winner: 1 } } });
});

test("an alarm ends an overdue turn, even in a room that has left memory", async () => {
  const { code, ana, bo } = await play<NimTypes>(nim, { stones: 9, limitMs: 1_000 });
  expect(ana.state.room?.turn?.deadline).toBeGreaterThan(ana.serverNow());
  await nim.hibernate(code);
  expect(ana.state.view?.turn).toBe(0);
  await until(bo, ({ view }) => view?.turn === 1);
  await until(bo, ({ view }) => view?.turn === 0);
  expect(ana.state).toMatchObject({ status: "connected", view: { stones: 9 } });
});

test("a turn-based room hibernates with its sockets open and wakes up knowing whose they are", async () => {
  const { code, ana, bo } = await play<NimTypes>(nim, { stones: 9 });
  const statuses = new Set<string>();
  for (const client of [ana, bo]) client.subscribe(() => statuses.add(client.state.status));
  await nim.hibernate(code);
  expect(await ana.send({ take: 2 })).toEqual({ ok: true });
  await until(bo, ({ view }) => view?.stones === 7 && view.turn === 1);
  await nim.hibernate(code);
  expect(await bo.send({ take: 1 })).toEqual({ ok: true });
  await until(ana, ({ view }) => view?.stones === 6);
  expect([...statuses]).toEqual(["connected"]);
});

test("keepalives are answered without the room, which would refuse one as a first message", async () => {
  const { socket } = await nim.connect(await nim.open({ stones: 9 }));
  const answer = new Promise<MessageEvent>((resolve) => socket.addEventListener("message", resolve, { once: true }));
  socket.send(KEEPALIVE.ping);
  expect((await answer).data).toBe(KEEPALIVE.pong);
  socket.close();
});

test("a turn-based player who comes back finds the match as it is now", async () => {
  const { code, ana, bo } = await play<NimTypes>(nim, { stones: 9 });
  const secret = ana.state.view?.secret;
  ana.close();
  await until(bo, ({ room }) => room?.seats[0]?.connected === false);
  await nim.hibernate(code);
  const back = nim.join<NimTypes>(code, "ana");
  const { seat, view } = await until(back, ({ view }) => view !== undefined);
  expect({ seat, view }).toEqual({ seat: 0, view: { stones: 9, secret: secret!, turn: 0 } });
  expect(await back.send({ take: 1 })).toEqual({ ok: true });
  await until(bo, ({ view }) => view?.stones === 8);
});

test("a turn-based match survives a server restart, and the clients return by themselves", async () => {
  const { ana, bo } = await play<NimTypes>(nim, { stones: 9 });
  expect(await ana.send({ take: 3 })).toEqual({ ok: true });
  await nim.restart();
  await until(ana, ({ status }) => status === "reconnecting");
  await Promise.all([connected(ana), connected(bo)]);
  expect(await bo.send({ take: 2 })).toEqual({ ok: true });
  await until(ana, ({ view }) => view?.stones === 4);
});

test("a ticked match streams patches and events, and applies commands", async () => {
  const { ana, bo } = await play<RaceTypes>(race, { goal: 40 });
  const events: RaceTypes["Event"][] = [];
  ana.onEvents((batch) => events.push(...batch));
  await until(ana, ({ view }) => (view?.runners[0]?.x ?? 0) >= 6);
  expect(events).toEqual([{ type: "passed", x: 5 }]);
  expect(await bo.send({ type: "speed", speed: 99 })).toEqual({ ok: false, reason: "too-fast" });
  expect(await bo.send({ type: "speed", speed: 10 })).toEqual({ ok: true });
  const { room, view } = await until(ana, ({ room }) => room?.outcome !== undefined);
  expect(room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
  expect(view?.runners[1]?.x).toBeGreaterThanOrEqual(40);
  expect(view?.runners[1]?.speed).toBeUndefined();
});

test("a dropped ticked player pauses the match and resumes from the current view", async () => {
  const wire = cuttable();
  const { ana, bo } = await play<RaceTypes>(race, { goal: 1_000 }, { WebSocket: wire.WebSocket });
  await until(ana, ({ view }) => (view?.tick ?? 0) >= 2);
  wire.cut();
  await until(ana, ({ status }) => status === "reconnecting");
  const paused = await until(bo, ({ room }) => room?.paused);
  expect(paused.room?.seats[0]).toMatchObject({ connected: false, forfeitAt: expect.any(Number) });
  await connected(ana);
  await until(bo, ({ room }) => room?.paused === false);
  const tick = bo.state.view!.tick;
  await Promise.all([ana, bo].map((client) => until(client, ({ view }) => view!.tick >= tick + 3)));
  expect(ana.state.view?.runners[0]).toEqual({ x: expect.any(Number), speed: 1 });
});

test("a silent player is dropped, while one who pings stays", async () => {
  const code = await race.open({ goal: 1_000 });
  const ana = race.join<RaceTypes>(code, "ana");
  await connected(ana);
  const { socket, closed } = await race.connect(code, "bo");
  await until(ana, ({ room }) => room?.seats.length === 2);
  ana.setReady(true);
  socket.send(JSON.stringify({ t: "ready", ready: true }));
  await until(ana, ({ room }) => room?.phase === "playing");
  await until(ana, ({ room }) => room?.paused);
  expect((await closed).code).toBe(RETRY_CLOSE);
  expect(ana.state.room?.seats.map((seat) => seat.connected)).toEqual([true, false]);
});

test("a second tab takes the seat, and the first one closes for good", async () => {
  const { code, ana, bo } = await play<RaceTypes>(race, { goal: 1_000 });
  const second = race.join<RaceTypes>(code, "ana");
  expect(await until(ana, ({ status }) => status === "closed")).toMatchObject({ error: "replaced" });
  expect(await until(second, ({ view }) => view !== undefined)).toMatchObject({ status: "connected", seat: 0 });
  expect(bo.state.room?.paused).toBe(false);

  const bare = await race.connect(code, "bo");
  await until(bo, ({ status }) => status === "closed");
  race.join<RaceTypes>(code, "bo");
  expect((await bare.closed).code).toBe(CloseCode.replaced);
});

test("a server restart interrupts a ticked match", async () => {
  const { ana, bo } = await play<RaceTypes>(race, { goal: 1_000 });
  await race.restart();
  const states = await Promise.all([ana, bo].map((client) =>
    until(client, ({ status, room }) => status === "connected" && room?.outcome !== undefined)));
  for (const { room } of states) expect(room?.outcome).toEqual({ type: "interrupted" });
});

test("the server's own identify hook can read the environment and turn players away", async () => {
  const code = await race.open({ goal: 10 });
  const banned = race.join<RaceTypes>(code, "eve", { token: BANNED_TOKEN });
  expect(await until(banned, ({ status }) => status === "closed")).toMatchObject({ error: "not-allowed" });
  await connected(race.join<RaceTypes>(code, "ana"));
});
