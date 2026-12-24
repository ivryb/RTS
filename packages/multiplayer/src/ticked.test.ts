import { expect, spyOn, test } from "bun:test";
import type { RoomConfig } from "./game";
import { CloseCode, RETRY_CLOSE } from "./protocol";
import { TICK, race, type RaceTypes } from "./testGames";
import { TestRoomHost, flush, type TestSocket } from "./testing";

const tokenOf = (name: string) => `token-of-player-${name}`;

const join = async (host: TestRoomHost<RaceTypes>, name: string) => {
  const socket = host.connect();
  await socket.send({ t: "hello", version: 1, token: tokenOf(name), name });
  return socket;
};

const ready = (socket: TestSocket<RaceTypes>) => socket.send({ t: "ready", ready: true });

const open = (config: Partial<RoomConfig> = {}, extra?: Parameters<typeof race>[0]) => {
  const { game, log } = race(extra);
  // These sockets send no pings, so silence means nothing unless a test is about it.
  const host = new TestRoomHost(game, { silentDropMs: Infinity, ...config });
  expect(host.room.create({ goal: 1_000 })).toEqual({ ok: true });
  return { host, log, game };
};

const playing = async (config?: Partial<RoomConfig>, extra?: Parameters<typeof race>[0]) => {
  const opened = open(config, extra);
  const ana = await join(opened.host, "ana");
  const bo = await join(opened.host, "bo");
  await ready(ana);
  await ready(bo);
  return { ...opened, ana, bo };
};

test("a room must be created before anyone can join it", async () => {
  const { game } = race();
  const host = new TestRoomHost(game);
  const early = await join(host, "early");
  expect(early.errors).toEqual(["not-found"]);
  expect(early.closed?.code).toBe(CloseCode.rejected);

  expect(host.room.create({ goal: "far" })).toEqual({ ok: false, reason: "invalid-options" });
  expect(host.room.create({ goal: 10 })).toEqual({ ok: true });
  expect(host.room.create({ goal: 10 })).toEqual({ ok: false, reason: "exists" });
});

test("players take seats in the lobby and the first one hosts", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  expect(ana.received("welcome")).toEqual([{ t: "welcome", seat: 0, now: host.now(), mode: "ticked" }]);
  expect(bo.received("welcome")[0]?.seat).toBe(1);
  expect(ana.room).toEqual({
    phase: "lobby",
    options: { goal: 1_000 },
    hostSeat: 0,
    seats: [
      { seat: 0, name: "ana", ready: false, connected: true },
      { seat: 1, name: "bo", ready: false, connected: true },
    ],
    paused: false,
  });
  expect(JSON.stringify(host.stored)).not.toContain(tokenOf("ana"));
});

test("only the host changes options, which clears everyone's ready flag", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  await ready(bo);
  await bo.send({ t: "options", options: { goal: 5 } });
  expect(bo.errors).toEqual(["not-allowed"]);
  await ana.send({ t: "options", options: { goal: "far" } });
  expect(ana.errors).toEqual(["bad-message"]);
  expect(bo.room?.options).toEqual({ goal: 1_000 });

  await ana.send({ t: "options", options: { goal: 20 } });
  expect(bo.room?.options).toEqual({ goal: 20 });
  expect(bo.room?.seats.map((seat) => seat.ready)).toEqual([false, false]);
});

test("the host role passes on when the host leaves, and a newcomer does not take it", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  await ana.send({ t: "leave" });
  expect(ana.closed?.code).toBe(CloseCode.left);
  expect(bo.room?.hostSeat).toBe(1);
  expect(bo.room?.seats.map((seat) => seat.name)).toEqual(["bo"]);

  const cy = await join(host, "cy");
  expect(cy.received("welcome")[0]?.seat).toBe(0);
  expect(cy.room?.hostSeat).toBe(1);
});

test("a host who reloads the lobby page gets the role back", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  await ana.drop();
  expect(bo.room?.hostSeat).toBe(1);
  await join(host, "ana");
  expect(bo.room?.hostSeat).toBe(0);
});

test("a full room refuses newcomers, unless someone's seat is abandoned", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  await join(host, "bo");
  await join(host, "cy");
  expect((await join(host, "dee")).errors).toEqual(["full"]);
  await ana.drop();
  const dee = await join(host, "dee");
  expect(dee.received("welcome")[0]?.seat).toBe(0);
  expect(dee.room?.seats.map((seat) => seat.name)).toEqual(["dee", "bo", "cy"]);
});

test("the match starts by itself once enough players are in and all are ready", async () => {
  const { host, log } = open();
  const ana = await join(host, "ana");
  await ready(ana);
  expect(ana.room?.phase).toBe("lobby");
  const bo = await join(host, "bo");
  expect(ana.room?.phase).toBe("lobby");
  await ready(bo);
  expect(log.setups).toEqual([{ seed: 1, seats: [0, 1], options: { goal: 1_000 } }]);
  expect(bo.received("room").map(({ room }) => room.phase)).toEqual(["lobby", "starting", "playing"]);
  expect((await join(host, "cy")).errors).toEqual(["in-progress"]);
});

test("each player gets one full view, then patches that rebuild their own view", async () => {
  const { host, ana, bo } = await playing();
  expect(ana.view).toEqual({ tick: 0, goal: 1_000, seed: 1, runners: { 0: { x: 0, speed: 1 }, 1: { x: 0 } } });
  await host.advance(TICK);
  expect(ana.received("patch")).toEqual([
    { t: "patch", patch: { tick: 1, runners: { 0: { x: 1 }, 1: { x: 1 } } }, events: [] },
  ]);
  await bo.send({ t: "command", id: "b1", command: { type: "speed", speed: 3 } });
  await host.advance(TICK * 9);
  expect(ana.view).toEqual({ tick: 10, goal: 1_000, seed: 1, runners: { 0: { x: 10, speed: 1 }, 1: { x: 28 } } });
  expect(bo.view).toEqual({ tick: 10, goal: 1_000, seed: 1, runners: { 0: { x: 10 }, 1: { x: 28, speed: 3 } } });
  expect(ana.received("view")).toHaveLength(1);
  expect(ana.events).toEqual([{ type: "passed", x: 5 }]);
  expect(bo.events).toEqual([]);
});

test("every command is answered by id", async () => {
  const { ana } = await playing();
  await ana.send({ t: "command", id: "good", command: { type: "speed", speed: 2 } });
  await ana.send({ t: "command", id: "refused", command: { type: "speed", speed: 99 } });
  await ana.send({ t: "command", id: "malformed", command: { type: "speed", speed: "2" } });
  expect(ana.received("reply")).toEqual([
    { t: "reply", id: "good", result: { ok: true } },
    { t: "reply", id: "refused", result: { ok: false, reason: "too-fast" } },
    { t: "reply", id: "malformed", result: { ok: false, reason: "invalid-command" } },
  ]);
});

test("a command outside a match is refused", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  await ana.send({ t: "command", id: "a1", command: { type: "speed", speed: 2 } });
  expect(ana.received("reply")[0]?.result).toEqual({ ok: false, reason: "not-playing" });
});

test("a finished match shows its last view and frees the simulation", async () => {
  const { host, log, ana, bo } = await playing();
  await ana.send({ t: "command", id: "a1", command: { type: "speed", speed: 10 } });
  await host.advance(TICK * 100);
  expect(bo.room?.phase).toBe("finished");
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 0 } });
  expect(bo.view?.runners[0]?.x).toBe(1_000);
  expect(log.disposed).toBe(1);
  expect(host.hasTimer).toBe(false);
});

test("a disconnect pauses the match, and returning resumes it from a full view", async () => {
  const { host, ana, bo } = await playing();
  await host.advance(TICK * 3);
  await ana.drop();
  const forfeitAt = host.now() + 60_000;
  expect(bo.room?.paused).toBe(true);
  expect(bo.room?.seats[0]).toEqual({ seat: 0, name: "ana", ready: false, connected: false, forfeitAt });
  await bo.send({ t: "command", id: "b1", command: { type: "speed", speed: 2 } });
  expect(bo.received("reply")[0]?.result).toEqual({ ok: false, reason: "paused" });

  await host.advance(30_000);
  expect(bo.view?.tick).toBe(3);
  expect(host.hasTimer).toBe(true);

  const back = await join(host, "ana");
  expect(back.received("welcome")[0]?.seat).toBe(0);
  expect(back.view).toEqual({ tick: 3, goal: 1_000, seed: 1, runners: { 0: { x: 3, speed: 1 }, 1: { x: 3 } } });
  expect(bo.room?.paused).toBe(false);
  await host.advance(TICK * 2);
  expect(back.view?.tick).toBe(5);
  expect(bo.view?.tick).toBe(5);
});

test("a player who stays away too long forfeits, counting all their disconnects", async () => {
  const { host, log, ana, bo } = await playing();
  await ana.drop();
  await host.advance(40_000);
  const back = await join(host, "ana");
  await host.advance(1_000);
  await back.drop();
  await host.advance(19_999);
  expect(bo.room?.phase).toBe("playing");
  await host.advance(1);
  expect(bo.room?.phase).toBe("finished");
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
  expect(log.disposed).toBe(1);
});

test("with the continue policy the match plays on, and the absent player still forfeits", async () => {
  const { host, ana, bo } = await playing({ disconnectPolicy: "continue", disconnectGraceMs: 1_000 });
  await ana.drop();
  expect(bo.room?.paused).toBe(false);
  await host.advance(900);
  expect(bo.view?.tick).toBe(9);
  await host.advance(100);
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
});

test("with the forfeit policy a disconnect loses at once", async () => {
  const { ana, bo } = await playing({ disconnectPolicy: "forfeit" });
  await ana.drop();
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
});

test("leaving a match forfeits it", async () => {
  const { ana, bo } = await playing();
  await ana.send({ t: "leave" });
  expect(ana.closed?.code).toBe(CloseCode.left);
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
  expect(bo.room?.seats.map((seat) => seat.name)).toEqual(["ana", "bo"]);
});

test("one forfeit among three players does not stop the others", async () => {
  const { host } = open();
  const [ana, bo, cy] = [await join(host, "ana"), await join(host, "bo"), await join(host, "cy")];
  for (const socket of [ana, bo, cy]) await ready(socket);
  await ana.send({ t: "leave" });
  await host.advance(TICK);
  expect(bo.room).toMatchObject({ phase: "playing", paused: false });
  expect(bo.view?.runners).toEqual({ 1: { x: 1, speed: 1 }, 2: { x: 1 } });

  const back = await join(host, "ana");
  await back.send({ t: "command", id: "a1", command: { type: "speed", speed: 2 } });
  expect(back.received("reply")[0]?.result).toEqual({ ok: false, reason: "forfeited" });
});

test("a newer tab takes over from the older one without a pause", async () => {
  const { host, ana, bo } = await playing();
  await host.advance(TICK * 2);
  const newer = await join(host, "ana");
  expect(ana.closed).toEqual({ code: CloseCode.replaced, reason: "replaced" });
  expect(newer.view?.tick).toBe(2);
  expect(bo.received("room").some(({ room }) => room.paused)).toBe(false);
  await host.advance(TICK);
  expect(newer.view?.tick).toBe(3);
});

test("a socket that closes while joining does not take a seat", async () => {
  const { host } = open();
  const ana = host.connect();
  const sending = ana.send({ t: "hello", version: 1, token: tokenOf("ana"), name: "ana" });
  await ana.drop();
  await sending;
  expect(host.stored?.seats).toEqual([]);
});

test("the room handles players leaving while the match is still loading", async () => {
  let finishLoading = () => {};
  const beforeStart = () => new Promise<void>((resolve) => { finishLoading = resolve; });
  const { host, ana, bo } = await playing({}, { beforeStart });
  expect(ana.room?.phase).toBe("starting");
  await ready(ana);
  await ana.send({ t: "command", id: "a1", command: { type: "speed", speed: 2 } });
  expect(ana.received("reply")[0]?.result).toEqual({ ok: false, reason: "not-playing" });

  await bo.drop();
  await host.advance(59_000);
  finishLoading();
  await flush();
  expect(ana.room).toMatchObject({ phase: "playing", paused: true });
  expect(ana.room?.seats[1]?.forfeitAt).toBe(host.now() + 60_000);

  await ana.send({ t: "leave" });
  expect(host.stored?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
});

test("a player who leaves while the match loads has forfeited when it starts", async () => {
  let finishLoading = () => {};
  const beforeStart = () => new Promise<void>((resolve) => { finishLoading = resolve; });
  const { log, host, ana, bo } = await playing({}, { beforeStart });
  await ana.send({ t: "leave" });
  expect(bo.room?.phase).toBe("starting");
  finishLoading();
  await flush();
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
  expect(log.disposed).toBe(1);
  expect(host.hasTimer).toBe(false);
});

test.each(["leave", "drop"] as const)("a match that everyone %ss while it loads is interrupted", async (how) => {
  let finishLoading = () => {};
  const beforeStart = () => new Promise<void>((resolve) => { finishLoading = resolve; });
  const { log, host, ana, bo } = await playing({}, { beforeStart });
  for (const socket of [ana, bo]) await (how === "leave" ? socket.send({ t: "leave" }) : socket.drop());
  finishLoading();
  await flush();
  expect(host.stored).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(log.disposed).toBe(1);
  expect(host.hasTimer).toBe(false);
});

test("a match that finishes loading after its room expired is thrown away", async () => {
  let finishLoading = () => {};
  const beforeStart = () => new Promise<void>((resolve) => { finishLoading = resolve; });
  const { log, host, ana, bo } = await playing({ idleExpiryMs: 1_000 }, { beforeStart });
  await ana.drop();
  await bo.drop();
  await host.advance(1_000);
  finishLoading();
  await flush();
  expect(host.stored).toBeUndefined();
  expect(log.disposed).toBe(1);
  expect(host.hasTimer).toBe(false);
});

test("a server restart interrupts the match, and the players can have a rematch", async () => {
  const { host, log } = await playing();
  await host.advance(TICK * 5);
  host.restart();
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  expect(ana.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(ana.view).toBeUndefined();

  await ready(ana);
  await ready(bo);
  expect(ana.room?.phase).toBe("playing");
  expect(ana.room?.outcome).toBeUndefined();
  expect(log.setups.map((setup) => setup.seed)).toEqual([1, 2]);
  await host.advance(TICK);
  expect(bo.view?.tick).toBe(1);
});

test("a crash in the game interrupts the match instead of freezing it", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const onStep = (tick: number) => { if (tick === 2) throw new Error("boom"); };
  const { host, log, ana } = await playing({}, { onStep });
  await host.advance(TICK * 3);
  expect(ana.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(log.disposed).toBe(1);

  const failing = await playing({}, { beforeStart: () => Promise.reject(new Error("no map")) });
  expect(failing.ana.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(logged).toHaveBeenCalledTimes(2);
  logged.mockRestore();
});

const boom = () => { throw new Error("boom"); };

test("a command that makes the game throw is answered, and interrupts the match", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { host, log, ana, bo } = await playing({}, { override: { apply: boom } });
  await ana.send({ t: "command", id: "a1", command: { type: "speed", speed: 2 } });
  expect(ana.received("reply")).toEqual([{ t: "reply", id: "a1", result: { ok: false, reason: "error" } }]);
  expect(bo.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(log.disposed).toBe(1);
  expect(host.hasTimer).toBe(false);
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});

test.each(["view", "drainEvents", "result"] as const)("a %s that throws as the match starts interrupts it", async (method) => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { host, log, ana } = await playing({}, { override: { [method]: boom } });
  expect(ana.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(log.disposed).toBe(1);
  expect(host.hasTimer).toBe(false);
  logged.mockRestore();
});

test("a match that throws while being disposed of keeps its result", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { ana, bo } = await playing({}, { override: { dispose: boom } });
  await ana.send({ t: "leave" });
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});

test("a rematch goes ahead without a player who left, and with one who joined", async () => {
  const { host, log, ana, bo } = await playing();
  await ana.send({ t: "leave" });
  await ready(bo);
  expect(bo.room?.phase).toBe("finished");
  const cy = await join(host, "cy");
  expect(cy.view).toBeUndefined();
  await ready(cy);
  expect(log.setups[1]).toEqual({ seed: 2, seats: [1, 2], options: { goal: 1_000 } });
  expect(cy.room?.seats.map((seat) => seat.name)).toEqual(["bo", "cy"]);
});

test("an empty room is deleted after the idle time, and a return cancels that", async () => {
  const { host } = open({ idleExpiryMs: 10_000 });
  await host.advance(9_000);
  const ana = await join(host, "ana");
  await host.advance(50_000);
  expect(host.stored).toBeDefined();
  await ana.drop();
  await host.advance(9_999);
  expect(host.stored).toBeDefined();
  await host.advance(1);
  expect(host.stored).toBeUndefined();
  expect(host.alarmAt).toBeUndefined();
  expect((await join(host, "ana")).errors).toEqual(["not-found"]);
});

test("a room is still deleted when a restart drops players who never come back", async () => {
  const { host } = await playing({ idleExpiryMs: 10_000 });
  host.restart();
  await host.advance(20_000);
  expect(host.stored).toBeUndefined();
});

test("a stall slows the match down instead of rushing it afterwards", async () => {
  const { host, ana } = await playing();
  await host.advance(TICK);
  host.skip(2_000);
  await host.advance(0);
  expect(ana.view?.tick).toBe(2);
  await host.advance(TICK - 1);
  expect(ana.view?.tick).toBe(2);
  await host.advance(1);
  expect(ana.view?.tick).toBe(3);
});

test("a tick that is only a little late does not slow the match down", async () => {
  const { host, ana } = await playing();
  host.skip(TICK * 1.5);
  await host.advance(TICK / 2);
  expect(ana.view?.tick).toBe(2);
});

// Workers stop the clock during CPU work, so there the time only passes once the start is over.
test.each(["while the match loads", "right after it has loaded"])("20 s that pass %s drop nobody and rush nothing", async (when) => {
  let finishLoading = () => {};
  const beforeStart = () => new Promise<void>((resolve) => { finishLoading = resolve; });
  const { host, ana, bo } = await playing({ silentDropMs: 15_000 }, { beforeStart });
  if (when === "while the match loads") await host.advance(20_000);
  expect(ana.room?.phase).toBe("starting");
  finishLoading();
  await flush();
  expect(ana.view?.tick).toBe(0);
  if (when === "right after it has loaded") {
    host.skip(20_000);
    await host.advance(0);
  } else await host.advance(TICK);
  expect(ana.view?.tick).toBe(1);
  await host.advance(TICK - 1);
  expect(ana.view?.tick).toBe(1);
  expect([ana.closed, bo.closed]).toEqual([undefined, undefined]);
  expect(ana.room).toMatchObject({ phase: "playing", paused: false });
});

test("a stall does not count as silence, but real silence around it does", async () => {
  const { host, ana, bo } = await playing({ silentDropMs: 15_000 });
  await host.advance(10_000);
  await ana.send({ t: "ping", at: 1 });
  host.skip(20_000);
  await host.advance(4_800);
  expect([ana.closed, bo.closed]).toEqual([undefined, undefined]);
  await host.advance(TICK * 2);
  expect(bo.closed).toEqual({ code: RETRY_CLOSE, reason: "silent" });
  expect(ana.closed).toBeUndefined();
});

test("a server stall does not cancel rate-limit refills or let a silent player evade disconnect", async () => {
  const { host, ana, bo } = await playing({ maxCommandsPerSecond: 20, silentDropMs: 15_000 });
  const command = { type: "speed", speed: 1 };
  for (let index = 0; index < 18; index += 1) await ana.send({ t: "command", id: `pre-${index}`, command });
  host.skip(2_000);
  await host.advance(TICK);
  for (let index = 0; index < 16; index += 1) await ana.send({ t: "command", id: `post-${index}`, command });
  expect(ana.received("reply").every(({ result }) => result.ok)).toBe(true);

  // One slightly late tick followed by steady ticks must not credit the same lateness repeatedly.
  host.skip(TICK - 1);
  await host.advance(1);
  for (let step = 0; step < 160 && !bo.closed; step += 1) {
    await host.advance(TICK);
    if (step % 50 === 0) await ana.send({ t: "ping", at: step });
  }
  expect(bo.closed).toEqual({ code: RETRY_CLOSE, reason: "silent" });
  expect(ana.closed).toBeUndefined();
});

test("a flood of commands is refused until the budget refills", async () => {
  const { host, ana, bo } = await playing({ maxCommandsPerSecond: 5, disconnectPolicy: "continue" });
  await host.advance(1_000);
  const command = { type: "speed", speed: 1 };
  for (let index = 0; index < 7; index += 1) await ana.send({ t: "command", id: `a${index}`, command });
  expect(ana.received("reply").map(({ result }) => result.ok)).toEqual([true, true, true, true, true, false, false]);
  expect(ana.received("reply")[6]?.result).toEqual({ ok: false, reason: "rate-limited" });
  await bo.send({ t: "command", id: "b1", command });
  expect(bo.received("reply")[0]?.result).toEqual({ ok: true });
  await host.advance(200);
  await ana.send({ t: "command", id: "later", command });
  expect(ana.received("reply").at(-1)?.result).toEqual({ ok: true });
});

test("malformed messages and repeated hellos spend the same budget as commands", async () => {
  const { host } = open({ maxCommandsPerSecond: 3 });
  const ana = await join(host, "ana");
  await ana.sendRaw("{");
  await ana.sendRaw("{");
  await ana.send({ t: "hello", version: 1, token: tokenOf("ana"), name: "ana" });
  await ana.sendRaw("{");
  expect(ana.errors).toEqual(["bad-message", "bad-message", "bad-message", "rate-limited"]);
  await ana.send({ t: "command", id: "a1", command: { type: "speed", speed: 1 } });
  expect(ana.received("reply")[0]?.result).toEqual({ ok: false, reason: "rate-limited" });
});

test("bad first messages close the socket, and later ones only report an error", async () => {
  const { host } = open({ maxMessageBytes: 200 });
  const eager = host.connect();
  await eager.send({ t: "ready", ready: true });
  expect(eager.errors).toEqual(["bad-message"]);
  expect(eager.closed?.code).toBe(CloseCode.rejected);

  const old = host.connect();
  await old.send({ t: "hello", version: 0, token: tokenOf("old"), name: "old" });
  expect(old.errors).toEqual(["version"]);

  const ana = await join(host, "ana");
  await ana.sendRaw("{");
  await ana.sendRaw("x".repeat(201));
  await ana.sendRaw(new ArrayBuffer(4));
  expect(ana.errors).toEqual(["bad-message", "bad-message", "bad-message"]);
  expect(ana.closed).toBeUndefined();
});

test("a ping is answered with the server's time", async () => {
  const { host } = open();
  const ana = await join(host, "ana");
  await ana.send({ t: "ping", at: 42 });
  expect(ana.received("pong")).toEqual([{ t: "pong", at: 42, now: host.now() }]);
});

test("a player whose connection goes silent during a match counts as disconnected", async () => {
  const { host } = open({ silentDropMs: 15_000 });
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  // The room does not see lobby pings, so silence there is fine.
  await host.advance(60_000);
  await ready(ana);
  await ready(bo);
  await host.advance(10_000);
  await ana.send({ t: "ping", at: 1 });
  await host.advance(4_900);
  expect(bo.closed).toBeUndefined();
  await host.advance(100);
  expect(bo.closed).toEqual({ code: RETRY_CLOSE, reason: "silent" });
  expect(ana.closed).toBeUndefined();
  expect(ana.room).toMatchObject({ phase: "playing", paused: true });

  await ana.send({ t: "ping", at: 2 });
  const back = await join(host, "bo");
  expect(back.received("welcome")[0]?.seat).toBe(1);
  expect(ana.room?.paused).toBe(false);
});

test("a host can decide who a token belongs to", async () => {
  const { host } = open();
  const logged = spyOn(console, "error").mockImplementation(() => {});
  host.identify = async (token) => {
    if (token === tokenOf("broken")) throw new Error("no answer");
    return token === tokenOf("stranger") ? undefined : { playerId: "account-1", name: "Ana A." };
  };
  const ana = await join(host, "ana");
  expect(ana.room?.seats).toEqual([{ seat: 0, name: "Ana A.", ready: false, connected: true }]);
  expect(host.stored?.seats[0]?.playerId).toBe("account-1");

  const stranger = await join(host, "stranger");
  expect(stranger.errors).toEqual(["not-allowed"]);
  expect(stranger.closed?.code).toBe(CloseCode.rejected);

  const broken = await join(host, "broken");
  expect(broken.closed?.code).toBe(RETRY_CLOSE);
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});
