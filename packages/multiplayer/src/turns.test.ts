import { expect, spyOn, test } from "bun:test";
import type { RoomConfig, TurnGame } from "./game";
import { nim, type NimState, type NimTypes } from "./testGames";
import { TestRoomHost, type TestSocket } from "./testing";

const join = async (host: TestRoomHost<NimTypes>, name: string) => {
  const socket = host.connect();
  await socket.send({ t: "hello", version: 1, token: `token-of-player-${name}`, name });
  return socket;
};

const take = (socket: TestSocket<NimTypes>, stones: number) =>
  socket.send({ t: "command", id: `take-${stones}`, command: { take: stones } });

const lastReply = (socket: TestSocket<NimTypes>) => socket.received("reply").at(-1)?.result;

const start = async (options: object = {}, config: Partial<RoomConfig> = {}, game = nim) => {
  const host = new TestRoomHost<NimTypes>(game, config);
  host.room.create({ stones: 10, ...options });
  const ana = await join(host, "ana");
  const bo = await join(host, "bo");
  await ana.send({ t: "ready", ready: true });
  await bo.send({ t: "ready", ready: true });
  return { host, ana, bo };
};

test("players move in turn and see only their own secret", async () => {
  const { ana, bo } = await start();
  expect(ana.view).toEqual({ stones: 10, secret: 100, turn: 0 });
  expect(bo.view).toEqual({ stones: 10, secret: 101, turn: 0 });
  await take(bo, 1);
  expect(lastReply(bo)).toEqual({ ok: false, reason: "not-your-turn" });
  await take(ana, 4);
  expect(lastReply(ana)).toEqual({ ok: false, reason: "bad-take" });
  await take(ana, 3);
  expect(lastReply(ana)).toEqual({ ok: true });
  expect(bo.view).toEqual({ stones: 7, secret: 101, turn: 1 });
  expect(bo.room?.turn).toEqual({ seats: [1] });
  expect(bo.received("patch")).toEqual([]);
  expect(JSON.stringify(bo.messages)).not.toContain('"secret":100');
});

test("an overdue turn times out by alarm, even when the room has left memory", async () => {
  const { host, ana, bo } = await start({ limitMs: 90_000 });
  const deadline = host.now() + 90_000;
  expect(ana.room?.turn).toEqual({ seats: [0], deadline });
  expect(host.alarmAt).toBe(deadline);
  host.hibernate();
  await host.advance(89_999);
  expect(bo.view?.turn).toBe(0);
  await host.advance(1);
  expect(bo.view?.turn).toBe(1);
  expect(bo.room?.turn).toEqual({ seats: [1], deadline: deadline + 90_000 });
});

test("repeated and early alarms change nothing", async () => {
  const { host, ana } = await start({ limitMs: 90_000 });
  const { alarmAt } = host;
  const { length } = ana.messages;
  host.room.alarm();
  host.room.alarm();
  expect(ana.messages).toHaveLength(length);
  expect(host.alarmAt).toBe(alarmAt);
  await host.advance(90_000);
  host.room.alarm();
  expect(ana.view?.turn).toBe(1);
});

test("a move after the deadline is too late, even if the alarm has not fired yet", async () => {
  const { host, ana, bo } = await start({ limitMs: 1_000 });
  host.skip(1_000);
  await take(ana, 1);
  expect(lastReply(ana)).toEqual({ ok: false, reason: "not-your-turn" });
  expect(bo.view).toMatchObject({ stones: 10, turn: 1 });
});

test("a timeout that keeps the same turn gets a new deadline", async () => {
  const patient: TurnGame<NimTypes, NimState> = { ...nim, timeout: (state) => state };
  const { host, ana } = await start({ limitMs: 1_000 }, {}, patient);
  await host.advance(1_000);
  expect(ana.room?.turn).toEqual({ seats: [0], deadline: host.now() + 1_000 });
});

test("a refused move does not restart the clock", async () => {
  const { host, ana } = await start({ limitMs: 1_000 });
  const deadline = ana.room?.turn?.deadline;
  await host.advance(500);
  await take(ana, 9);
  expect(host.stored?.turn?.deadline).toBe(deadline);
});

test("every accepted move is stored, and play goes on after hibernation and restart", async () => {
  const { host, ana, bo } = await start();
  await take(ana, 3);
  expect(host.stored?.state).toMatchObject({ stones: 7, turn: 1 });

  host.hibernate();
  await take(bo, 2);
  expect(ana.view).toEqual({ stones: 5, secret: 100, turn: 0 });

  host.restart();
  const anaBack = await join(host, "ana");
  expect(anaBack.view).toEqual({ stones: 5, secret: 100, turn: 0 });
  expect(anaBack.room).toMatchObject({ phase: "playing", paused: false });
  expect(anaBack.room?.seats[1]).toEqual({ seat: 1, name: "bo", ready: false, connected: false });
  await take(anaBack, 2);
  await take(await join(host, "bo"), 3);
  expect(anaBack.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
});

test("a finished match can still be seen by a player who returns", async () => {
  const { host, ana, bo } = await start({ stones: 3 });
  await bo.drop();
  await take(ana, 3);
  host.hibernate();
  const back = await join(host, "bo");
  expect(back.view).toMatchObject({ stones: 0 });
  expect(back.room?.outcome).toEqual({ type: "completed", result: { winner: 0 } });
});

test("leaving forfeits, and the remaining player can have a rematch with someone new", async () => {
  const { host, ana, bo } = await start();
  await ana.send({ t: "leave" });
  expect(bo.room?.outcome).toEqual({ type: "completed", result: { winner: 1 } });
  await bo.send({ t: "ready", ready: true });
  const cy = await join(host, "cy");
  expect(cy.view).toBeUndefined();
  await cy.send({ t: "ready", ready: true });
  expect(cy.room).toMatchObject({ phase: "playing", hostSeat: 1 });
  expect(cy.view).toEqual({ stones: 10, secret: 200, turn: 0 });
});

test("a rematch between the same players keeps their seats and changes the seed", async () => {
  const { host, ana, bo } = await start({ stones: 1 });
  await take(ana, 1);
  expect(ana.room?.phase).toBe("finished");
  await bo.send({ t: "ready", ready: true });
  expect(ana.room?.seats.map((seat) => seat.ready)).toEqual([false, true]);
  await ana.send({ t: "ready", ready: true });
  expect(ana.view).toEqual({ stones: 1, secret: 200, turn: 0 });
  expect(host.stored?.outcome).toBeUndefined();
});

test("with the pause policy a disconnect stops the turn clock", async () => {
  const { host, ana, bo } = await start(
    { limitMs: 90_000 },
    { disconnectPolicy: "pause", disconnectGraceMs: 600_000 },
  );
  await host.advance(30_000);
  await bo.drop();
  expect(ana.room?.turn).toEqual({ seats: [0], remainingMs: 60_000 });
  await take(ana, 1);
  expect(lastReply(ana)).toEqual({ ok: false, reason: "paused" });
  host.hibernate();
  await host.advance(300_000);
  await join(host, "bo");
  expect(ana.room?.turn).toEqual({ seats: [0], deadline: host.now() + 60_000 });
});

test("an unfinished room outlives the idle time but not its own limit", async () => {
  const day = 24 * 60 * 60_000;
  const { host, ana, bo } = await start();
  await ana.drop();
  await bo.drop();
  await host.advance(29 * day);
  expect((await join(host, "ana")).view).toMatchObject({ stones: 10 });
  host.restart();
  await host.advance(61 * day);
  expect(host.stored).toBeUndefined();
});

test("a finished room is deleted after the idle time", async () => {
  const { host, ana, bo } = await start({ stones: 1 });
  await take(ana, 1);
  await ana.drop();
  await bo.drop();
  await host.advance(10 * 60_000);
  expect(host.stored).toBeUndefined();
});

test("a stored room from an incompatible game version is deleted", async () => {
  const { host } = await start();
  const upgraded = new TestRoomHost<NimTypes>({ ...nim, version: 2 });
  upgraded.stored = host.stored;
  const ana = upgraded.connect();
  await ana.send({ t: "hello", version: 2, token: "token-of-player-ana", name: "ana" });
  expect(ana.closed).toBeDefined();
  expect(upgraded.stored).toBeUndefined();
});

const boom = () => { throw new Error("boom"); };

test("a move that makes the game throw is refused, and the match goes on", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const fragile: typeof nim = {
    ...nim,
    apply: (state, seat, command) => command.take === 2 ? boom() : nim.apply(state, seat, command),
  };
  const { host, ana, bo } = await start({}, {}, fragile);
  await take(ana, 2);
  expect(lastReply(ana)).toEqual({ ok: false, reason: "error" });
  expect(host.stored).toMatchObject({ phase: "playing", state: { stones: 10, turn: 0 } });
  await take(ana, 1);
  expect(lastReply(ana)).toEqual({ ok: true });
  expect(bo.view).toMatchObject({ stones: 9, turn: 1 });
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});

test("input that makes a parser throw is refused as invalid", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { ana } = await start({}, {}, { ...nim, parseCommand: boom });
  await take(ana, 1);
  expect(lastReply(ana)).toEqual({ ok: false, reason: "invalid-command" });
  expect(ana.room?.phase).toBe("playing");

  const host = new TestRoomHost<NimTypes>({ ...nim, parseOptions: boom });
  expect(host.room.create({ stones: 1 })).toEqual({ ok: false, reason: "invalid-options" });
  expect(logged).toHaveBeenCalledTimes(2);
  logged.mockRestore();
});

test("a timeout that throws interrupts the match, and the room can start another", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { host, ana, bo } = await start({ limitMs: 1_000 }, {}, { ...nim, timeout: boom });
  await host.advance(1_000);
  expect(ana.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(host.stored?.state).toBeUndefined();
  await ana.send({ t: "ready", ready: true });
  await bo.send({ t: "ready", ready: true });
  expect(ana.room?.phase).toBe("playing");
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});

test("a forfeit that throws interrupts the match and still lets the player leave", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { ana, bo } = await start({}, {}, { ...nim, forfeit: boom });
  await ana.send({ t: "leave" });
  expect(ana.closed?.reason).toBe("left");
  expect(bo.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(bo.room?.seats[0]?.connected).toBe(false);
  logged.mockRestore();
});

test.each(["start", "view", "turn", "result"] as const)("a %s that throws as the match starts interrupts it", async (method) => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  const { ana } = await start({}, {}, { ...nim, [method]: boom });
  expect(ana.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  logged.mockRestore();
});

test("a view that throws interrupts the match once, and players can still return", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  let broken = false;
  const { host, ana, bo } = await start({}, {}, {
    ...nim,
    view: (state, seat) => broken ? boom() : nim.view(state, seat),
  });
  broken = true;
  await ana.drop();
  const back = await join(host, "ana");
  expect(back.room).toMatchObject({ phase: "finished", outcome: { type: "interrupted" } });
  expect(bo.room?.outcome).toEqual({ type: "interrupted" });
  expect(host.stored?.state).toBeUndefined();

  await back.drop();
  expect((await join(host, "ana")).room?.phase).toBe("finished");
  host.restart();
  expect((await join(host, "bo")).room?.phase).toBe("finished");
  expect(logged).toHaveBeenCalledTimes(1);
  logged.mockRestore();
});

test("a view that throws after the match keeps its result", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {});
  let broken = false;
  const { host, ana } = await start({ stones: 1 }, {}, {
    ...nim,
    view: (state, seat) => broken ? boom() : nim.view(state, seat),
  });
  await take(ana, 1);
  broken = true;
  await ana.drop();
  const back = await join(host, "ana");
  expect(back.room?.outcome).toEqual({ type: "completed", result: { winner: 0 } });
  logged.mockRestore();
});
