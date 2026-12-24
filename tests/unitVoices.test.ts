import { describe, expect, test } from "bun:test";
import { REPLIES, UnitVoices, VOICE_FILES, type Order } from "../src/unitVoices";
import type { UnitKind } from "../src/unitCatalog";

const oneSecond = () => 1;
/** Asks each time after a pause long enough for any reply. */
const answers = (order: Order, kinds: readonly UnitKind[], times = 60) => {
  const voices = new UnitVoices();
  return Array.from({ length: times }, (_, turn) => voices.answer(order, kinds, turn * 100, oneSecond));
};

describe("which unit answers", () => {
  test("is one of the kind the order went to most, and the first of them on a tie", () => {
    const voices = new UnitVoices();
    expect(voices.answer("move", ["scout-drone", "ghostrunner", "ghostrunner"], 0, oneSecond)).toStartWith("ghostrunner-");
    expect(voices.answer("move", ["hornet", "behemoth", "behemoth", "hornet"], 100, oneSecond)).toStartWith("hornet-");
    expect(voices.answer("attack", ["behemoth"], 200, oneSecond)).toStartWith("behemoth-");
  });

  test("is nobody when the order went to nobody, or to a kind that never gets it", () => {
    const voices = new UnitVoices();
    expect(voices.answer("select", [], 0, oneSecond)).toBeUndefined();
    expect(voices.answer("attack", ["scout-drone"], 0, oneSecond)).toBeUndefined();
  });
});

describe("what it says", () => {
  test("fits the order", () => {
    for (const [kind, orders] of Object.entries(REPLIES) as [UnitKind, Partial<Record<Order, readonly string[]>>][]) {
      for (const [order, lines] of Object.entries(orders) as [Order, readonly string[]][]) {
        expect(new Set(answers(order, [kind]))).toEqual(new Set(lines.map((line) => `${kind}-${line}`)));
      }
    }
  });

  test("is never the same line twice in a row, even when two kinds of order share it", () => {
    const voices = new UnitVoices();
    let last: string | undefined;
    for (let turn = 0; turn < 200; turn += 1) {
      const line = voices.answer(turn % 2 ? "move" : "work", ["scout-drone"], turn * 100, oneSecond);
      expect(line).toBeDefined();
      expect(line).not.toBe(last);
      last = line;
    }
  });
});

describe("how often units speak", () => {
  const says = (voices: UnitVoices, order: Order, now: number, kind: UnitKind = "ghostrunner") =>
    voices.answer(order, [kind], now, oneSecond) !== undefined;

  test("ten clicks a second for ten seconds get a reply every five", () => {
    const voices = new UnitVoices();
    let replies = 0;
    for (let click = 0; click < 100; click += 1) if (says(voices, "move", click / 10)) replies += 1;
    expect(replies).toBe(2);
  });

  test("a different order, or another kind of unit, is answered sooner but never over a reply", () => {
    const voices = new UnitVoices();
    expect(says(voices, "move", 0)).toBe(true);
    expect(says(voices, "attack", 0.9)).toBe(false);
    expect(says(voices, "attack", 1.5)).toBe(false);
    expect(says(voices, "attack", 2.1)).toBe(true);
    expect(says(voices, "attack", 4.2)).toBe(false);
    expect(says(voices, "attack", 4.2, "hornet")).toBe(true);
  });

  test("an order is answered at once after a selection, and selecting again stays quiet", () => {
    const voices = new UnitVoices();
    expect(says(voices, "select", 0)).toBe(true);
    expect(says(voices, "move", 0.3)).toBe(true);
    expect(says(voices, "select", 3)).toBe(false);
    expect(says(voices, "select", 6)).toBe(true);
  });

  test("a line that has not loaded does not use up the unit's turn", () => {
    const voices = new UnitVoices();
    expect(voices.answer("move", ["ghostrunner"], 0, () => undefined)).toBeUndefined();
    expect(says(voices, "move", 0.1)).toBe(true);
  });
});

test("every recorded or built voice file is an answer to something", async () => {
  const files = await Array.fromAsync(new Bun.Glob("*.mp3").scan(`${import.meta.dir}/../assets/sounds/voices`));
  expect(files.map((file) => file.replace(".mp3", "")).sort()).toEqual([...VOICE_FILES].sort());
});
