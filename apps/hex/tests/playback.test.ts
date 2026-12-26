import { expect, test } from "bun:test";
import { Timeline } from "../src/hex-render/timeline";
import { hexSkirmish } from "../src/dune77/rules";
import { chooseAction } from "../src/dune77/ai";
import { damageOf, deedsOf, recapOf, type Deed } from "../src/dune77/recap";

test("finishing a timeline plays out a whole chain of tweens, until it resumes", async () => {
  const timeline = new Timeline();
  const steps: number[] = [];
  const chain = async () => {
    for (let step = 1; step <= 5; step += 1) {
      await timeline.wait(1);
      steps.push(step);
    }
  };
  const playing = chain();
  timeline.update(0.5);
  timeline.finish();
  await playing;
  expect(steps).toEqual([1, 2, 3, 4, 5]);

  timeline.resume();
  void chain();
  await Promise.resolve();
  expect(steps).toHaveLength(5);
});

const attack = (piece: number, target: number, damage: number, losses = 0, isDestroyed = false): Deed => ({
  type: "attacked", by: 1, at: { q: 0, r: 0 }, piece, kind: "hornet", target, targetKind: "ghostrunner", damage, losses, isDestroyed, attackers: 1,
});
const move = (piece: number): Deed => ({ type: "moved", by: 1, at: { q: 0, r: 0 }, piece, kind: "hornet", path: [{ q: 1, r: 0 }, { q: 0, r: 0 }] });

test("a recap keeps the three deeds that matter most, in the order they happened", () => {
  const trained: Deed = { type: "trained", by: 1, at: { q: 0, r: 0 }, piece: 9, kind: "behemoth" };
  const deeds = [move(1), attack(2, 20, 30), trained, attack(3, 21, 60, 1), attack(4, 22, 5, 0, true)];
  expect(recapOf(deeds)).toEqual([deeds[1]!, deeds[3]!, deeds[4]!]);
  expect(recapOf(deeds.slice(0, 3))).toEqual(deeds.slice(0, 3));
});

test("attacks on one target are one line, and a squad that attacked is not also said to have moved", () => {
  const deeds = [move(2), attack(2, 20, 30), attack(3, 20, 45, 1)];
  expect(recapOf(deeds)).toEqual([{ ...attack(3, 20, 75, 1), attackers: 2 }] as Deed[]);
  expect([...damageOf(deeds)]).toEqual([[20, 75]]);
});

test("the deeds of a whole match name the damage and the casualties the rules worked out", () => {
  let state = hexSkirmish.create({ seed: 77 });
  let destroyed = 0;
  while (state.winner === undefined && state.turn < 60) {
    const result = hexSkirmish.apply(state, chooseAction(state));
    if (!result.ok) throw new Error(result.reason);
    for (const deed of deedsOf(result.events, state, result.state)) {
      expect(deed.by).toBe(state.active);
      if (deed.type !== "attacked") continue;
      const before = state.pieces.find(({ id }) => id === deed.target)!;
      const after = result.state.pieces.find(({ id }) => id === deed.target);
      expect(deed.isDestroyed).toBe(after === undefined);
      expect(deed.losses).toBe(before.count - (after?.count ?? 0));
      if (deed.isDestroyed) destroyed += 1;
    }
    state = result.state;
  }
  expect(destroyed).toBeGreaterThan(5);
});
