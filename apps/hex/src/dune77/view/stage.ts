import * as THREE from "three";
import { BOARD_EXTENT } from "./look";

const BACKDROP = 0x1a130d;

/** The renderer and daylight every hex page shares. */
export const createStage = (canvas: HTMLCanvasElement) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BACKDROP);
  // The RTS's daylight, with the sun a little lower so plateaus throw longer shadows.
  scene.add(new THREE.HemisphereLight(0xfff4e4, 0x8b765d, 1.15));
  const sun = new THREE.DirectionalLight(0xffe6c8, 2.9);
  sun.position.set(-45, 60, 24);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  // The shadow map covers the board as the sun sees it and nothing more, to stay sharp on the ground.
  const towardsBoard = new THREE.Matrix4().lookAt(sun.position, sun.target.position, sun.up).setPosition(sun.position).invert();
  const lit = new THREE.Box3();
  for (const x of [-1, 1]) for (const z of [-1, 1]) for (const y of [-2, 4]) {
    lit.expandByPoint(new THREE.Vector3(x * BOARD_EXTENT.x, y, z * BOARD_EXTENT.z).applyMatrix4(towardsBoard));
  }
  Object.assign(sun.shadow.camera, {
    left: lit.min.x, right: lit.max.x, bottom: lit.min.y, top: lit.max.y, near: -lit.max.z, far: -lit.min.z,
  });
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.03;
  sun.shadow.intensity = 0.8;
  scene.add(sun, sun.target);
  return { renderer, scene };
};
