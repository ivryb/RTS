import { expect, test } from "bun:test";
import * as THREE from "three";
import { BehemothBarrage, BEHEMOTH_ROCKET_COUNT } from "../src/behemothBarrage";
import { sharedMap } from "./generatedMaps";

test("a long barrage on one spot scorches the sand without ever blackening it", () => {
  const world = new THREE.Group();
  const barrage = new BehemothBarrage(world, sharedMap(77, 2));
  const scorch = world.children.find(({ name }) => name === "Behemoth scorch marks") as THREE.Mesh;
  const { material } = scorch;
  if (!(material instanceof THREE.MeshBasicMaterial)) throw new Error("Expected one flat scorch material");
  const launches = Array.from({ length: BEHEMOTH_ROCKET_COUNT }, () => new THREE.Vector3(0, 3, 0));

  /** How much of the sand still shows where the marks lie thickest, if each were solid at its middle. */
  const sandLeft = () => {
    const { position, uv, color } = scorch.geometry.attributes as Record<string, THREE.BufferAttribute>;
    const left = new Map<string, number>();
    for (let vertex = 0; vertex < position!.count; vertex += 1) {
      const away = Math.hypot(uv!.getX(vertex) - 0.5, uv!.getY(vertex) - 0.5) * 2;
      const cover = material.opacity * color!.getW(vertex) * Math.max(0, 1 - away);
      if (!cover) continue;
      const spot = `${position!.getX(vertex)}:${position!.getZ(vertex)}`;
      left.set(spot, (left.get(spot) ?? 1) * (1 - cover));
    }
    return Math.min(1, ...left.values());
  };

  let least = 1;
  for (let volley = 0; volley < 20; volley += 1) {
    barrage.fire(launches, 12, 0, 77 + volley, 12);
    for (let step = 0; step < 30; step += 1) barrage.update(0.1);
    least = Math.min(least, sandLeft());
  }
  expect(least).toBeLessThan(0.7);
  expect(least).toBeGreaterThan(0.4);
  barrage.dispose();
});
