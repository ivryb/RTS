import { expect, test } from "bun:test";
import { Timeline } from "../src/hex-render/timeline";
import type { PieceKind } from "../src/dune77/pieces";
import { hexSkirmish } from "../src/dune77/rules";
import type { GameState } from "../src/dune77/state";
import { tollOf } from "../src/dune77/toll";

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

test("a turn's toll counts units lost and marks every piece that was hurt", () => {
  const before = hexSkirmish.create({ seed: 77 });
  const own = (wanted: PieceKind) => before.pieces.find(({ owner, kind }) => owner === 0 && kind === wanted)!;
  const [center, drones, runners] = [own("command-center"), own("scout-drone"), own("ghostrunner")];
  const after: GameState = {
    ...before,
    pieces: before.pieces.filter(({ id }) => id !== drones.id).map((piece) =>
      piece.id === center.id ? { ...piece, hp: piece.hp - 10 }
      : piece.id === runners.id ? { ...piece, hp: piece.hp - 60, count: piece.count - 1 } : piece),
  };
  const toll = tollOf(before, after, 0)!;
  expect(toll.hexes).toHaveLength(3);
  expect(Object.fromEntries(toll.lost)).toEqual({ "scout-drone": drones.count, ghostrunner: 1 });
  expect(tollOf(before, after, 1)).toBeUndefined();
});
