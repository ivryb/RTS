import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { joinRoom, type ClientState, type JoinOptions } from "./client";
import { CloseCode, KEEPALIVE, RETRY_CLOSE, type PublicRoom, type ServerMessage } from "./protocol";
import type { RaceTypes } from "./testGames";

const START = 1_000_000;

/** The server end of one connection, played by the test. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static get latest() {
    return FakeSocket.all.at(-1)!;
  }

  readonly sent: string[] = [];
  closed = false;
  private readonly listeners = new Map<string, (event: { data: unknown; code: number }) => void>();

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }

  addEventListener(type: string, listener: (event: { data: unknown; code: number }) => void) {
    this.listeners.set(type, listener);
  }

  send(data: string) {
    if (this.closed) throw new Error("Sent to a closed socket");
    this.sent.push(data);
  }

  close() {
    this.closed = true;
  }

  open() {
    this.emit("open");
  }

  receive(message: ServerMessage<RaceTypes> | string) {
    this.emit("message", { data: typeof message === "string" ? message : JSON.stringify(message) });
  }

  /** The other side or the network closes the connection. */
  end(code = 1006) {
    this.closed = true;
    this.emit("close", { code });
  }

  /** Every JSON message sent, decoded. */
  get messages(): Record<string, unknown>[] {
    return this.sent.filter((text) => text.startsWith("{")).map((text) => JSON.parse(text));
  }

  private emit(type: string, event: { data?: unknown; code?: number } = {}) {
    this.listeners.get(type)?.({ data: undefined, code: 0, ...event });
  }
}

const memory = (entries: [string, string][] = []) => {
  const items = new Map(entries);
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

const room = (phase: PublicRoom<RaceTypes>["phase"]): ServerMessage<RaceTypes> =>
  ({ t: "room", room: { phase, options: { goal: 9 }, seats: [], paused: false } });

const welcome = (now = Date.now(), mode: "ticked" | "turns" = "ticked"): ServerMessage<RaceTypes> =>
  ({ t: "welcome", seat: 0, now, mode });

const view = (tick: number): RaceTypes["View"] => ({ tick, goal: 9, seed: 1, runners: { 0: { x: 0, speed: 1 } } });

const opened: { close(): void }[] = [];

const join = (options: Partial<JoinOptions> = {}) => {
  const client = joinRoom<RaceTypes>({
    code: "ABCDEF", name: "ana", version: 3, url: "https://game.example", storage: memory(), WebSocket: FakeSocket, ...options,
  });
  opened.push(client);
  return client;
};

/** A client in a running ticked match. */
const playing = (options?: Partial<JoinOptions>) => {
  const client = join(options);
  FakeSocket.latest.open();
  FakeSocket.latest.receive(welcome());
  FakeSocket.latest.receive(room("playing"));
  return client;
};

const pass = (ms: number) => jest.advanceTimersByTime(ms);

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  FakeSocket.all = [];
});

afterEach(() => {
  for (const client of opened.splice(0)) client.close();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("the client says hello with a token that never appears in the URL", () => {
  const storage = memory();
  const client = join({ code: " abcdef ", storage });
  const socket = FakeSocket.latest;
  expect(socket.url).toBe("wss://game.example/api/rooms/ABCDEF/ws");
  expect(client.state).toEqual({ status: "connecting" });
  expect(socket.sent).toEqual([]);
  socket.open();
  const [token] = storage.items.values();
  expect(token).toMatch(/^[0-9a-f]{32}$/);
  expect(socket.messages).toEqual([{ t: "hello", version: 3, token, name: "ana" }]);

  socket.receive(welcome());
  expect(client.state).toMatchObject({ status: "connected", seat: 0 });
});

test("a game mounted under its own prefix is joined there, whatever page the client is on", () => {
  join({ url: "http://game.example/rts/", prefix: "/api/mp/rts/rooms" });
  expect(FakeSocket.latest.url).toBe("ws://game.example/api/mp/rts/rooms/ABCDEF/ws");
});

test("the guest token is kept, and another can be used instead", () => {
  const storage = memory();
  const tokens = [{ storage }, { storage }, {}, { storage, token: "token-from-my-accounts" }].map((options) => {
    join(options);
    FakeSocket.latest.open();
    return FakeSocket.latest.messages[0]?.token;
  });
  expect(tokens[1]).toBe(tokens[0]);
  expect(tokens[2]).not.toBe(tokens[0]);
  expect(tokens[3]).toBe("token-from-my-accounts");
  expect([...storage.items.values()]).toEqual([tokens[0] as string]);
});

test("a browser that blocks storage can still play", () => {
  const blocked = () => { throw new Error("SecurityError"); };
  join({ storage: { getItem: blocked, setItem: blocked } });
  FakeSocket.latest.open();
  expect(FakeSocket.latest.messages[0]?.token).toMatch(/^[0-9a-f]{32}$/);
});

test("something that cannot be a room code fails without connecting", () => {
  expect(join({ code: "hello" }).state).toEqual({ status: "closed", error: "not-found" });
  expect(FakeSocket.all).toEqual([]);
});

test("patches build on the view, and every change makes a new state", () => {
  const client = playing();
  const states: ClientState<RaceTypes>[] = [];
  const stop = client.subscribe(() => states.push(client.state));
  const events: unknown[] = [];
  client.onEvents((batch) => events.push({ batch, tick: client.state.view?.tick }));

  FakeSocket.latest.receive({ t: "view", view: view(1) });
  FakeSocket.latest.receive({ t: "patch", patch: { tick: 2, runners: { 0: { x: 5, speed: null }, 1: { x: 4 } } }, events: [{ type: "passed", x: 5 }] });
  expect(client.state.view).toEqual({ tick: 2, goal: 9, seed: 1, runners: { 0: { x: 5 }, 1: { x: 4 } } });
  expect(states.map((state) => state.view?.tick)).toEqual([1, 2]);
  expect(events).toEqual([{ batch: [{ type: "passed", x: 5 }], tick: 2 }]);
  expect(client.state).toBe(client.state);

  FakeSocket.latest.receive({ t: "view", view: view(7) });
  expect(client.state.view).toEqual(view(7));
  stop();
  FakeSocket.latest.receive({ t: "patch", patch: { tick: 8 }, events: [] });
  expect(states).toHaveLength(3);
  expect(client.state.view?.tick).toBe(8);
});

test("each command gets its own answer", async () => {
  const client = playing();
  const [first, second] = [1, 2].map((speed) => client.send({ type: "speed", speed }));
  const [a, b] = FakeSocket.latest.messages.slice(1) as { t: string; id: string; command: unknown }[];
  expect(a).toMatchObject({ t: "command", command: { type: "speed", speed: 1 } });
  FakeSocket.latest.receive({ t: "reply", id: b!.id, result: { ok: false, reason: "too-fast" } });
  FakeSocket.latest.receive({ t: "reply", id: a!.id, result: { ok: true } });
  expect(await first).toEqual({ ok: true });
  expect(await second).toEqual({ ok: false, reason: "too-fast" });

  void playing().send({ type: "speed", speed: 1 });
  expect(FakeSocket.latest.messages.at(-1)?.id).not.toBe(a!.id);
});

test("commands in flight fail when the connection drops, and are not sent again", async () => {
  const client = playing();
  const lost = client.send({ type: "speed", speed: 1 });
  FakeSocket.latest.end();
  expect(await lost).toEqual({ ok: false, reason: "disconnected" });
  expect(client.state.status).toBe("reconnecting");
  expect(await client.send({ type: "speed", speed: 2 })).toEqual({ ok: false, reason: "disconnected" });
  client.setReady(true);

  pass(1_000);
  FakeSocket.latest.open();
  expect(await client.send({ type: "speed", speed: 3 })).toEqual({ ok: false, reason: "disconnected" });
  FakeSocket.latest.receive(welcome());
  expect(FakeSocket.latest.messages.map(({ t }) => t)).toEqual(["hello"]);
});

test("retries wait longer and longer, up to ten seconds, and start over after a success", () => {
  const client = playing();
  FakeSocket.latest.receive({ t: "view", view: view(4) });
  spyOn(Math, "random").mockReturnValue(1);
  for (const delay of [1_000, 2_000, 4_000, 8_000, 10_000, 10_000]) {
    const { length } = FakeSocket.all;
    FakeSocket.latest.end();
    expect(client.state).toMatchObject({ status: "reconnecting", view: { tick: 4 } });
    pass(delay - 1);
    expect(FakeSocket.all).toHaveLength(length);
    pass(1);
    expect(FakeSocket.all).toHaveLength(length + 1);
  }
  FakeSocket.latest.open();
  FakeSocket.latest.receive(welcome());
  expect(client.state.status).toBe("connected");

  spyOn(Math, "random").mockReturnValue(0);
  const { length } = FakeSocket.all;
  FakeSocket.latest.end(RETRY_CLOSE);
  pass(499);
  expect(FakeSocket.all).toHaveLength(length);
  pass(1);
  expect(FakeSocket.all).toHaveLength(length + 1);
});

test.each([
  [CloseCode.replaced, "replaced"],
  [CloseCode.expired, "expired"],
  [CloseCode.left, "left"],
] as const)("close code %d is final", (code, error) => {
  const client = playing();
  FakeSocket.latest.end(code);
  expect(client.state).toMatchObject({ status: "closed", error });
  pass(60_000);
  expect(FakeSocket.all).toHaveLength(1);
});

test.each(["version", "full", "not-found", "in-progress"] as const)("a refusal because of %s is final", (code) => {
  const client = join();
  FakeSocket.latest.open();
  FakeSocket.latest.receive({ t: "error", code });
  FakeSocket.latest.end(CloseCode.rejected);
  expect(client.state).toEqual({ status: "closed", error: code });
  pass(60_000);
  expect(FakeSocket.all).toHaveLength(1);
});

test("leave gives up the seat, and close only disconnects", async () => {
  const leaving = playing();
  const pending = leaving.send({ type: "speed", speed: 1 });
  leaving.leave();
  expect(FakeSocket.latest.messages.at(-1)).toEqual({ t: "leave" });
  expect(FakeSocket.latest.closed).toBe(true);
  expect(leaving.state).toMatchObject({ status: "closed", error: undefined });
  expect(await pending).toEqual({ ok: false, reason: "disconnected" });

  const closing = playing();
  closing.close();
  expect(FakeSocket.latest.messages.map(({ t }) => t)).toEqual(["hello"]);
  expect(closing.state.status).toBe("closed");

  const waiting = playing();
  FakeSocket.latest.end();
  waiting.close();
  pass(60_000);
  expect(FakeSocket.all).toHaveLength(3);
});

test("leaving while reconnecting gives up the seat as soon as the connection is back", () => {
  const client = playing();
  const statuses: string[] = [];
  client.subscribe(() => statuses.push(client.state.status));
  FakeSocket.latest.end();
  client.leave();
  pass(1_000);
  FakeSocket.latest.end();
  pass(2_000);
  expect(FakeSocket.all).toHaveLength(3);
  FakeSocket.latest.open();
  FakeSocket.latest.receive(welcome());
  expect(FakeSocket.latest.messages.map(({ t }) => t)).toEqual(["hello", "leave"]);
  expect(FakeSocket.latest.closed).toBe(true);
  expect(client.state).toMatchObject({ status: "closed", error: undefined });
  expect(statuses).toEqual(["reconnecting", "closed"]);
  pass(60_000);
  expect(FakeSocket.all).toHaveLength(3);
});

test("leaving before ever getting in, or after closing, just closes", () => {
  const client = join();
  FakeSocket.latest.end();
  client.leave();
  expect(client.state).toEqual({ status: "closed", error: undefined });
  client.leave();
  pass(60_000);
  expect(FakeSocket.all).toHaveLength(1);
});

test("the round trip and the server's clock are measured and smoothed", () => {
  const client = join();
  expect(client.rttMs).toBeUndefined();
  FakeSocket.latest.open();
  pass(100);
  // Read halfway through the 100 ms round trip, by a clock that is 5 seconds ahead.
  FakeSocket.latest.receive(welcome(START + 50 + 5_000));
  expect(client.rttMs).toBe(100);
  expect(client.serverNow()).toBe(Date.now() + 5_000);

  FakeSocket.latest.receive(room("playing"));
  pass(5_000);
  const ping = FakeSocket.latest.messages.at(-1) as { t: string; at: number };
  expect(ping).toEqual({ t: "ping", at: START + 5_100 });
  pass(200);
  FakeSocket.latest.receive({ t: "pong", at: ping.at, now: ping.at + 100 + 5_010 });
  expect(client.rttMs).toBeCloseTo(120);
  expect(client.serverNow() - Date.now()).toBeCloseTo(5_002);
});

test("a ticked match gets real pings, and everything else a keepalive that lets the room sleep", () => {
  const ticked = playing();
  pass(5_000);
  expect(FakeSocket.latest.messages.at(-1)).toEqual({ t: "ping", at: START + 5_000 });
  FakeSocket.latest.receive(room("finished"));
  pass(5_000);
  expect(FakeSocket.latest.sent.at(-1)).toBe(KEEPALIVE.ping);
  ticked.close();

  const client = join();
  FakeSocket.latest.open();
  FakeSocket.latest.receive(welcome(Date.now(), "turns"));
  FakeSocket.latest.receive(room("playing"));
  pass(29_999);
  expect(FakeSocket.latest.sent).toHaveLength(1);
  pass(1);
  expect(FakeSocket.latest.sent.at(-1)).toBe(KEEPALIVE.ping);
  pass(40);
  FakeSocket.latest.receive(KEEPALIVE.pong);
  expect(client.rttMs).toBeCloseTo(8);
  pass(20_000);
  expect(client.state.status).toBe("connected");
});

test("messages trigger the ping when the browser holds back a background tab's timers", () => {
  playing();
  // The clock moves on without any timer running.
  jest.setSystemTime(START + 6_000);
  FakeSocket.latest.receive({ t: "view", view: view(1) });
  FakeSocket.latest.receive({ t: "view", view: view(2) });
  expect(FakeSocket.latest.messages.filter(({ t }) => t === "ping")).toHaveLength(1);
});

test("a connection that stops answering is replaced", () => {
  const client = playing();
  const dead = FakeSocket.latest;
  pass(14_999);
  expect(client.state.status).toBe("connected");
  pass(1);
  expect(client.state.status).toBe("reconnecting");
  expect(dead.closed).toBe(true);
  pass(1_000);
  expect(FakeSocket.all).toHaveLength(2);

  // Whatever the old socket still delivers is ignored.
  dead.receive({ t: "view", view: view(9) });
  dead.end(CloseCode.replaced);
  expect(client.state).toMatchObject({ status: "reconnecting" });
  expect(client.state.view).toBeUndefined();

  // A connection attempt that hangs is given up too.
  pass(10_000 + 2_000);
  expect(FakeSocket.all).toHaveLength(3);
});

test("coming back online or to the page retries at once, or checks the open connection", () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  const online = new EventTarget();
  const globals = {
    document: page,
    addEventListener: online.addEventListener.bind(online),
  };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  try {
    const client = playing();
    FakeSocket.latest.end();
    page.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSocket.all).toHaveLength(1);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    expect(FakeSocket.all).toHaveLength(2);
    online.dispatchEvent(new Event("online"));
    expect(FakeSocket.all).toHaveLength(2);

    FakeSocket.latest.end();
    online.dispatchEvent(new Event("online"));
    expect(FakeSocket.all).toHaveLength(3);
    FakeSocket.latest.open();
    FakeSocket.latest.receive(welcome());
    online.dispatchEvent(new Event("online"));
    expect(FakeSocket.latest.messages.at(-1)?.t).toBe("ping");

    client.close();
    online.dispatchEvent(new Event("online"));
    expect(FakeSocket.all).toHaveLength(3);
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
