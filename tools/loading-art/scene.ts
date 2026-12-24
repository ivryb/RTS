// The picture behind the loading screen: the game's own units, terrain and textures, seen from the
// ground against a low sun. The game itself only ever looks down from above.
import * as THREE from "three";
import { createEnvironmentProps } from "../../src/environmentProps";
import { generateMap, sampleHeight } from "../../src/map";
import { createModelLibrary } from "../../src/modelAssets";
import { createTrainedUnitState } from "../../src/sim/production";
import type { UnitKind } from "../../src/sim/unitDefinitions";
import { addSkyLight } from "../../src/skyLight";
import { createTerrain } from "../../src/terrain";
import { createMonoliths } from "./letters";

declare global {
  interface Window {
    /** Where each subject stands in the picture, as percentages from its top left. */
    __loadingArt?: Record<string, { x: number; y: number }>;
  }
}

const params = new URLSearchParams(location.search);
const number = (name: string, fallback: number) => params.has(name) ? Number(params.get(name)) : fallback;
const portrait = innerHeight > innerWidth;

const HAZE = new THREE.Color(0xc87a45);
const map = generateMap(77);
const canvas = document.querySelector("canvas")!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = number("exposure", 0.85);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(HAZE, number("fog", 0.011));
addSkyLight(scene, renderer);
scene.environmentIntensity = number("ambient", 0.55);

// Everything is placed by how far right of and how far ahead of the camera it stands.
const origin = map.startingLocations[number("site", 0)]!;
const heading = THREE.MathUtils.degToRad(number("heading", 12));
const ahead = new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading));
const across = new THREE.Vector3(-ahead.z, 0, ahead.x);
const ground = (right: number, forward: number, lift = 0) => {
  const point = new THREE.Vector3(origin.x, 0, origin.z).addScaledVector(across, right).addScaledVector(ahead, forward);
  point.y = sampleHeight(map, point.x, point.z) + lift;
  return point;
};

scene.add(createTerrain(map));
const environment = createEnvironmentProps(map.environment);
scene.add(environment.group);
// Past the map's edge there is only more desert, lost in the haze.
const horizon = new THREE.Mesh(new THREE.CircleGeometry(900, 48), new THREE.MeshStandardMaterial({ color: 0x7a5233, roughness: 1 }));
horizon.rotation.x = -Math.PI / 2;
horizon.position.y = 0.2;
scene.add(horizon);

const sunBearing = heading - THREE.MathUtils.degToRad(number("sunSide", 3));
const sunHeight = THREE.MathUtils.degToRad(number("sunHeight", 6.6));
const toSun = new THREE.Vector3(Math.sin(sunBearing) * Math.cos(sunHeight), Math.sin(sunHeight), Math.cos(sunBearing) * Math.cos(sunHeight));
const sun = new THREE.DirectionalLight(0xffb877, number("sun", 5));
sun.target.position.copy(ground(0, 20));
sun.position.copy(sun.target.position).addScaledVector(toSun, 140);
sun.castShadow = true;
sun.shadow.mapSize.set(8192, 8192);
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 45, bottom: -45, near: 1, far: 300 });
sun.shadow.bias = -0.0002;
sun.shadow.normalBias = 0.03;
// A cool fill from behind the camera keeps the machines' faces readable against the light.
const fill = new THREE.DirectionalLight(0xbfd6d8, number("fill", 0.9));
fill.position.copy(sun.target.position).addScaledVector(toSun, -60).add(new THREE.Vector3(0, 60, 0));
fill.target = sun.target;
scene.add(sun, sun.target, fill);

scene.add(new THREE.Mesh(new THREE.SphereGeometry(1500, 64, 32), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { sun: { value: toSun }, haze: { value: HAZE } },
  vertexShader: "varying vec3 way; void main() { way = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform vec3 sun, haze; varying vec3 way;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    float cloud(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.1 + 3.7; a *= 0.5; } return v; }
    void main() {
      vec3 dir = normalize(way);
      float up = max(dir.y, 0.0), facing = max(dot(dir, sun), 0.0);
      vec3 zenith = vec3(0.045, 0.043, 0.045);
      vec3 color = mix(haze, zenith, smoothstep(0.02, 0.34, up));
      // Wind-drawn dust: long along the horizon, thin up the sky.
      vec2 side = normalize(dir.xz);
      float dust = cloud(vec2(dot(side, normalize(vec2(sun.z, -sun.x))) * 5.0 + 9.0, up * 26.0));
      color *= 1.0 + (dust - 0.5) * 0.7 * smoothstep(0.02, 0.2, up);
      color += vec3(1.0, 0.62, 0.3) * (pow(facing, 10.0) * 0.38 + pow(facing, 120.0) * 0.45);
      color += vec3(1.0, 0.74, 0.42) * smoothstep(0.99965, 0.9998, facing) * 2.0;
      gl_FragColor = vec4(color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
})));

/** Low dust between the camera and the distance: soft cards that catch the sun. */
const dustTexture = (() => {
  const size = 256;
  const picture = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const context = picture.getContext("2d")!;
  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgb(255 255 255 / 55%)");
  gradient.addColorStop(0.5, "rgb(255 255 255 / 16%)");
  gradient.addColorStop(1, "rgb(255 255 255 / 0%)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(picture);
})();
const addDust = (right: number, forward: number, width: number, height: number, opacity: number) => {
  const card = new THREE.Sprite(new THREE.SpriteMaterial({ map: dustTexture, color: 0xe0a066, opacity, depthWrite: false, fog: false }));
  card.scale.set(width, height, 1);
  card.position.copy(ground(right, forward, height * 0.18));
  scene.add(card);
};

const textures = new THREE.TextureLoader();
const stone = async (name: string, colorSpace: THREE.ColorSpace) => {
  const texture = await textures.loadAsync(new URL(`../../assets/textures/terrain/${name}.webp`, import.meta.url).href);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.setScalar(0.13);
  texture.colorSpace = colorSpace;
  return texture;
};

const models = createModelLibrary();
const subjects: Record<string, THREE.Vector3> = {};
/** `turn` is degrees from facing the camera, and `dive` how far the nose points down. */
const place = (root: THREE.Object3D, right: number, forward: number, turn: number, lift = 0, dive = 0) => {
  root.position.copy(ground(right, forward, lift));
  root.rotation.set(THREE.MathUtils.degToRad(dive), heading + Math.PI + THREE.MathUtils.degToRad(turn), 0, "YXZ");
  scene.add(root);
};
const mark = (name: string, root: THREE.Object3D) => {
  root.updateWorldMatrix(true, true);
  subjects[name] = new THREE.Box3().setFromObject(root, true).getCenter(new THREE.Vector3());
};
const addUnit = async (kind: UnitKind, right: number, forward: number, turn: number,
  { pose = "idle", time = 0.35, lift = 0, dive = 0, subject = false } = {}) => {
  const { animations, root } = await models.unit(createTrainedUnitState({
    id: kind, kind, ownerId: "local-player", position: { x: 0, z: 0 }, facing: 0,
  }));
  const clip = animations.find(({ name }) => name.toLowerCase().includes(pose)) ?? animations[0];
  if (clip) {
    const mixer = new THREE.AnimationMixer(root);
    mixer.clipAction(clip).play();
    mixer.update(time);
  }
  place(root, right, forward, turn, lift, dive);
  if (subject) mark(kind, root);
};
const addBuilding = async (kind: "command-center" | "turret", right: number, forward: number, turn: number) => {
  const root = await models.building({ kind, ownerId: "local-player" });
  place(root, right, forward, turn);
  mark(kind, root);
};
/** Wide pictures have the name on one line; tall ones rest DUNE across the tops of 77. */
const addName = async () => {
  const material = new THREE.MeshStandardMaterial({
    map: await stone("oxide-weathered-color", THREE.SRGBColorSpace),
    normalMap: await stone("oxide-weathered-normal", THREE.NoColorSpace),
    color: 0xb7a996, roughness: 0.95,
  });
  const sunk = -0.5;
  if (!portrait) return place(createMonoliths("DUNE77", 8.6, material), 0, 52, 0, sunk);
  place(createMonoliths("77", 16.4, material), 0, 52, 0, sunk);
  place(createMonoliths("DUNE", 7.8, material), 0, 52, 0, sunk + 17.3);
};

await Promise.all([
  environment.ready,
  addName(),
  ...(portrait ? [
    addUnit("behemoth", 2.5, 8, -34, { subject: true }),
    addUnit("ghostrunner", -2.6, 5, 12, { pose: "run", time: 0.2, subject: true }),
    addUnit("ghostrunner", -4.4, 10, 12, { pose: "run", time: 0.5 }),
    addUnit("ghostrunner", -1.4, 13, 12, { pose: "run", time: 0.75 }),
    addUnit("hornet", 5.2, 18, -30, { lift: 5, dive: 38, subject: true }),
    addUnit("scout-drone", 0.4, 18, -20, { lift: 0.2, subject: true }),
  ] : [
    addUnit("behemoth", 5, 6, -38, { subject: true }),
    addUnit("behemoth", 12.5, 18, -38),
    addUnit("ghostrunner", -4.4, 3, 16, { pose: "run", time: 0.2, subject: true }),
    addUnit("ghostrunner", -7, 8, 16, { pose: "run", time: 0.5 }),
    addUnit("ghostrunner", -3.4, 11, 16, { pose: "run", time: 0.75 }),
    addUnit("ghostrunner", -10.5, 14, 16, { pose: "run", time: 0.35 }),
    addUnit("hornet", -7.5, 14, 34, { lift: 6.2, dive: 42, subject: true }),
    addUnit("hornet", -17, 30, 34, { lift: 10, dive: 42 }),
    addUnit("scout-drone", 0.9, 13, -20, { lift: 0.2, subject: true }),
    addBuilding("command-center", 29, 58, 24),
  ]),
]);
for (const [right, forward, width, height, opacity] of [
  [-20, 40, 70, 9, 0.5], [22, 44, 80, 10, 0.5], [0, 30, 90, 5, 0.35], [14, 16, 26, 4, 0.3], [-10, 12, 30, 3, 0.25],
] as const) addDust(right, forward, width, height, opacity);

const camera = new THREE.PerspectiveCamera(number("fov", portrait ? 50 : 30), innerWidth / innerHeight, 0.1, 3000);
camera.position.copy(ground(number("cameraRight", 0), number("cameraBack", -14), number("eye", 2.1)));
camera.lookAt(camera.position.clone().add(ahead).add(new THREE.Vector3(0, number("tilt", 0.05), 0)));
camera.updateMatrixWorld();
renderer.render(scene, camera);

const percent = (value: number) => Math.round(value * 1000) / 10;
window.__loadingArt = Object.fromEntries(Object.entries(subjects).map(([name, position]) => {
  const { x, y } = position.clone().project(camera);
  return [name, { x: percent(x * 0.5 + 0.5), y: percent(0.5 - y * 0.5) }];
}));
