import { afterEach, beforeEach, expect, test } from "bun:test";
import { fakeStorage } from "../../../packages/game-ui/src/save.fixture";
import { chooseAction } from "../src/dune77/ai";
import { createLocalSession, savedMatch, type MatchSession } from "../src/localMatch";

let storage: Storage;
beforeEach(() => { storage = globalThis.localStorage = fakeStorage(); });
afterEach(() => { Reflect.deleteProperty(globalThis, "localStorage"); });

const play = async (session: MatchSession, orders: number) => {
  for (let order = 0; order < orders; order += 1) await session.dispatch(chooseAction(session.getSnapshot().state));
};
const restore = () => {
  const saved = savedMatch.read()!;
  return createLocalSession(saved.snapshot.state.map.seed, saved.mode, saved.snapshot);
};

for (const mode of ["ai", "hotseat"] as const) {
  test(`a match is kept after every order and goes on from there, ${mode}`, async () => {
    const session = createLocalSession(77, mode);
    expect(savedMatch.read()).toBeUndefined();
    await play(session, 1);
    expect(restore().getSnapshot()).toEqual(session.getSnapshot());
    await play(session, 40);
    expect(session.getSnapshot().state.turn).toBeGreaterThan(1);
    const restored = restore();
    expect(savedMatch.read()!.mode).toBe(mode);
    expect(restored.getSnapshot()).toEqual(session.getSnapshot());

    await play(session, 10);
    await play(restored, 10);
    expect(restored.getSnapshot()).toEqual(session.getSnapshot());
  });
}

test("the computer's turn is never kept half played", async () => {
  const session = createLocalSession(77, "ai");
  session.subscribe(() => expect(savedMatch.read()?.snapshot.state.active ?? 0).toBe(0));
  await play(session, 60);
});

test("a decided match is no longer kept", async () => {
  const session = createLocalSession(77, "hotseat");
  while (session.getSnapshot().state.winner === undefined) await play(session, 1);
  expect(savedMatch.read()).toBeUndefined();
});

test("a state that today's rules cannot play is dropped", async () => {
  await play(createLocalSession(77, "hotseat"), 5);
  const kept = JSON.parse(storage.getItem("hex.match")!);
  const { state } = kept.match.snapshot;
  for (const broken of [
    { ...state, pieces: undefined },
    { ...state, map: { ...state.map, tiles: undefined } },
    { ...state, pieces: state.pieces.map((piece: object) => ({ ...piece, kind: "sandworm" })) },
  ]) {
    storage.setItem("hex.match", JSON.stringify({ ...kept, match: { ...kept.match, snapshot: { version: 5, state: broken } } }));
    expect(savedMatch.read()).toBeUndefined();
    expect(storage.length).toBe(0);
  }
});
