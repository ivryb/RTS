import { expect, test } from "bun:test";
import * as THREE from "three";
import { DestinationFlag, FLAG_CLEARANCE } from "../src/orderMarker";
import { UI_ATTACK_COLOR, UI_SELECTION_COLOR } from "../src/uiColors";

test("a flag at the closest it may stand to a rock does not reach into it", () => {
  const flag = new DestinationFlag();
  flag.show(0, 0, 0);
  const cloth = new THREE.Box3();
  flag.traverse((object) => {
    if (object instanceof THREE.Mesh && !object.userData.selectionOverlay) cloth.expandByObject(object);
  });
  const reach = Math.max(...[cloth.min, cloth.max].map(({ x, z }) => Math.hypot(x, z)));
  expect(reach).toBeLessThan(FLAG_CLEARANCE);
});

test("a flag is off-white for a move and red for an attack-move", () => {
  const flag = new DestinationFlag();
  const colors = () => {
    const shown = new Set<number>();
    flag.traverse((object) => {
      if (object instanceof THREE.Mesh && object.material instanceof THREE.ShaderMaterial) {
        shown.add(object.material.uniforms.color!.value.getHex());
      } else if (object instanceof THREE.Mesh && object.castShadow) shown.add(object.material.color.getHex());
    });
    return [...shown];
  };
  flag.show(0, 0, 0, UI_ATTACK_COLOR);
  expect(colors()).toEqual([UI_ATTACK_COLOR]);
  flag.show(0, 0, 0);
  expect(colors()).toEqual([UI_SELECTION_COLOR]);
});
