import { expect, test } from "bun:test";
import { edgePush, edgeStrength, isMouseWheel } from "../src/camera";

const wheel = (deltaX: number, deltaY: number, wheelDeltaY: number, deltaMode = 0) =>
  ({ deltaX, deltaY, deltaMode, wheelDeltaX: 0, wheelDeltaY });

test("tells a mouse wheel from a trackpad", () => {
  // Chrome on Windows and Linux, one notch, also when the display is scaled.
  expect(isMouseWheel(wheel(0, 100, -120), false)).toBe(true);
  expect(isMouseWheel(wheel(0, 66.67, -240), false)).toBe(true);
  // Firefox counts lines.
  expect(isMouseWheel(wheel(0, 3, 0, 1), false)).toBe(true);
  // macOS accelerates a slow notch into a fraction.
  expect(isMouseWheel(wheel(0, 4.000244140625, -12), true)).toBe(true);
  // Trackpads: whole pixels on a Mac, fractions on a scaled Windows display.
  expect(isMouseWheel(wheel(0, 3, -9), true)).toBe(false);
  expect(isMouseWheel(wheel(2, -1, 3), true)).toBe(false);
  expect(isMouseWheel(wheel(0, 1.6, -5), false)).toBe(false);
});

test("the screen's edge pushes the view harder the closer the mouse gets", () => {
  const push = [-20, 8, 20, 26, 32].map((distance) => edgePush(distance, 32));
  expect(push.slice(0, 2)).toEqual([1, 1]);
  expect(push[2]).toBeCloseTo(0.5);
  expect(push).toEqual([...push].sort((a, b) => b - a));
  expect(edgePush(32, 32)).toBe(0);
  expect(edgePush(400, 32)).toBe(0);
});

test("the edge waits for a mouse that means it, and lets go of one that left", () => {
  const inside = -Infinity;
  expect(edgeStrength(150, inside)).toBe(0);
  expect(edgeStrength(225, inside)).toBeCloseTo(0.5);
  expect(edgeStrength(300, inside)).toBe(1);
  expect(edgeStrength(5_000, 0)).toBe(1);
  expect(edgeStrength(5_000, 400)).toBeCloseTo(0.5);
  expect(edgeStrength(5_000, 800)).toBe(0);
});
