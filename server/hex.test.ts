import { expect, test } from "bun:test";
import { TestRoomHost, type TestSocket } from "@dune77/multiplayer/testing";
import { chooseAction } from "../apps/hex/src/dune77/ai";
import { generateMap, type HexMap } from "../apps/hex/src/dune77/map";
import { hexSkirmish } from "../apps/hex/src/dune77/rules";
import type { GameState } from "../apps/hex/src/dune77/state";
import { HEX_VERSION, type HexTypes, type HexView } from "../apps/hex/src/online/protocol";
import { hexGame } from "./hex";

type Player = TestSocket<HexTypes>;

const MINUTE = 60_000;

const stateOf = ({ seed, state }: HexView, map: HexMap = generateMap(seed)): GameState => ({ ...state, map });

/** Starts a match between two players, listed in the order they move. */
const play = async () => {
  const host = new TestRoomHost(hexGame, { disconnectGraceMs: 10 * MINUTE });
  expect(host.room.create(undefined)).toEqual({ ok: true });
  const sockets = [host.connect(), host.connect()];
  for (const [index, socket] of sockets.entries()) {
    await socket.send({ t: "hello", version: HEX_VERSION, token: `token-of-player-${index}`, name: `player ${index}` });
    await socket.send({ t: "ready", ready: true });
  }
  const [first, second] = sockets.sort((a, b) => a.view!.owner - b.view!.owner) as [Player, Player];
  let commands = 0;
  const act = async (socket: Player, command: unknown) => {
    const id = `command-${commands += 1}`;
    await socket.send({ t: "command", id, command });
    return socket.received("reply").find((reply) => reply.id === id)?.result;
  };
  return { host, first, second, act };
};

const seatOf = (player: Player) => player.received("welcome")[0]!.seat;

test("both players see the same match, and only the one to move can act", async () => {
  const { first, second, act } = await play();
  const { owner, ...shared } = first.view!;
  expect(second.view).toEqual({ ...shared, owner: 1 });
  expect([owner, shared.version, shared.events]).toEqual([0, 0, []]);
  expect(stateOf(first.view!)).toEqual(hexSkirmish.create({ seed: shared.seed }));
  expect(first.room?.turn?.seats).toEqual([seatOf(first)]);

  const action = chooseAction(stateOf(first.view!));
  expect(await act(second, action)).toEqual({ ok: false, reason: "not-your-turn" });
  expect(await act(first, action)).toEqual({ ok: true });
  const applied = hexSkirmish.apply(hexSkirmish.create({ seed: shared.seed }), action);
  if (!applied.ok) throw new Error(applied.reason);
  for (const { view } of [first, second]) {
    expect(stateOf(view!)).toEqual(applied.state);
    expect(view).toMatchObject({ version: 1, events: applied.events });
  }

  await act(first, { type: "end-turn" });
  expect(second.room?.turn?.seats).toEqual([seatOf(second)]);
  expect(await act(first, { type: "end-turn" })).toEqual({ ok: false, reason: "not-your-turn" });
  expect(await act(second, { type: "end-turn" })).toEqual({ ok: true });
  expect(first.view!.state).toMatchObject({ turn: 2, active: 0 });
});

test("orders the rules forbid, and anything malformed, change nothing", async () => {
  const { first, second, act } = await play();
  const own = first.view!.state.pieces.find(({ owner, kind }) => owner === 0 && kind === "ghostrunner")!;
  const enemy = first.view!.state.pieces.find(({ owner, kind }) => owner === 1 && kind === "ghostrunner")!;
  const { q, r } = own;
  for (const command of [
    { type: "move", piece: enemy.id, to: { q: enemy.q + 1, r: enemy.r } },
    { type: "move", piece: own.id, to: { q: q + 40, r } },
    { type: "move", piece: own.id, to: { q: "1", r } },
    { type: "move", piece: own.id },
    { type: "attack", piece: own.id, target: enemy.id },
    { type: "train", piece: own.id, kind: "constructor", at: { q, r } },
    { type: "surrender", piece: own.id },
    { type: "move" }, {}, [], null, "end-turn",
  ]) expect(await act(first, command)).toMatchObject({ ok: false });
  expect(first.received("view")).toHaveLength(1);
  expect(second.view?.version).toBe(0);
  expect(first.room?.phase).toBe("playing");
});

test("a match runs to a victory, survives the room leaving memory, and can be played again", async () => {
  const { host, first, second, act } = await play();
  const map = generateMap(first.view!.seed);
  let actions = 0;
  while (first.view!.state.winner === undefined) {
    const state = stateOf(first.view!, map);
    // The room allows 20 messages a second.
    await host.advance(50);
    if (actions % 50 === 0) host.hibernate();
    expect(await act(state.active === 0 ? first : second, chooseAction(state))).toEqual({ ok: true });
    actions += 1;
  }
  const { winner } = first.view!.state;
  expect(first.view!.version).toBe(actions);
  expect(first.view!.events.at(-1)).toEqual({ type: "won", owner: winner! });
  expect(second.room?.outcome).toEqual({
    type: "completed", result: { winner: seatOf(winner === 0 ? first : second) },
  });

  await first.send({ t: "ready", ready: true });
  await second.send({ t: "ready", ready: true });
  expect(first.room?.phase).toBe("playing");
  expect(first.view).toMatchObject({ version: 0, state: { turn: 1 } });
}, 30_000);

test("a player who is gone for ten minutes in all forfeits, and one who returns in time does not", async () => {
  const { host, first, second, act } = await play();
  const rejoin = async () => {
    const socket = host.connect();
    await socket.send({
      t: "hello", version: HEX_VERSION, token: `token-of-player-${seatOf(second)}`, name: "back",
    });
    return socket;
  };
  await second.drop();
  // The other one need not wait to finish a turn.
  expect(await act(first, { type: "end-turn" })).toEqual({ ok: true });
  await host.advance(6 * MINUTE);
  const back = await rejoin();
  expect(back.view).toMatchObject({ version: 1, owner: 1 });
  await back.drop();
  await host.advance(4 * MINUTE - 1);
  expect(first.room?.phase).toBe("playing");
  await host.advance(1);
  expect(first.room?.outcome).toEqual({ type: "completed", result: { winner: seatOf(first) } });
  expect(first.view).toMatchObject({ version: 2, state: { winner: 0 } });
});

test("chance decides who moves first, on maps with short seeds", () => {
  const starts = Array.from({ length: 40 }, (_, index) =>
    hexGame.view(hexGame.start({ seed: 0xffffffff - index * 7919, seats: [0, 1], options: {} }), 0));
  expect(new Set(starts.map(({ owner }) => owner)).size).toBe(2);
  expect(new Set(starts.map(({ seed }) => seed)).size).toBeGreaterThan(30);
  for (const { seed } of starts) expect(seed > 0 && seed <= 9999).toBe(true);
});
