import { afterEach, beforeEach, expect, test } from "bun:test";
import { fakeStorage } from "./save.fixture";
import { createSave } from "./save";

const save = createSave<{ turn: number }>("game.match", 2, ({ turn }) => turn > 0);
let storage: Storage;
beforeEach(() => { storage = globalThis.localStorage = fakeStorage(); });
afterEach(() => { Reflect.deleteProperty(globalThis, "localStorage"); });

test("gives back the match it was given, until it is cleared", () => {
  expect(save.read()).toBeUndefined();
  save.write({ turn: 3 });
  save.write({ turn: 4 });
  expect(save.read()).toEqual({ turn: 4 });
  save.clear();
  expect(save.read()).toBeUndefined();
});

for (const [name, text] of [
  ["another version", JSON.stringify({ version: 1, match: { turn: 3 } })],
  ["one the game refuses", JSON.stringify({ version: 2, match: { turn: 0 } })],
  ["one the game cannot read", JSON.stringify({ version: 2 })],
  ["cut-off text", '{"version":2,"mat'],
  ["nothing at all", "null"],
] as const) {
  test(`drops ${name}`, () => {
    storage.setItem("game.match", text);
    expect(save.read()).toBeUndefined();
    expect(storage.getItem("game.match")).toBeNull();
  });
}

test("keeps the match for the visit when the browser refuses storage", () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("refused"); } });
  expect(save.read()).toBeUndefined();
  save.write({ turn: 3 });
  expect(save.read()).toEqual({ turn: 3 });
  save.clear();
  expect(save.read()).toBeUndefined();
});

test("goes on from the latest, not from the last that fitted", () => {
  save.write({ turn: 3 });
  const { setItem } = storage;
  storage.setItem = () => { throw new Error("full"); };
  save.write({ turn: 4 });
  expect(save.read()).toEqual({ turn: 4 });
  storage.setItem = setItem;
  save.write({ turn: 5 });
  expect(save.read()).toEqual({ turn: 5 });
});
