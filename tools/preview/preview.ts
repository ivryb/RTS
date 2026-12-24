import { AttackAreaMarker } from "../../src/attackAreaMarker";
import { placeGroundGeometry } from "../../src/groundOverlay";
import * as THREE from "three";
import { createSelectionMarker } from "../../src/groundMarkers";
import { createHealthBar, updateHealthBar, createRangeIndicator } from "../../src/unitSystem";
import { OrderMarker } from "../../src/orderMarker";
import { createReveal } from "../../src/construction/reveal";
import type { UnitKind } from "../../src/sim/unitDefinitions";
import { BehemothBarrage, BEHEMOTH_LAUNCH_OFFSETS } from "../../src/behemothBarrage";
import { findSceneCenter } from "./demoModels";
import { generateMap, sampleHeight } from "../../src/map";
import { createModelLibrary, demoAssets } from "../../src/modelAssets";
import { createTerrain } from "../../src/terrain";
import { createEnvironmentProps } from "../../src/environmentProps";
import type { MatchFrame, MatchSession } from "../../src/matchSession";
import { createTrainedUnitState } from "../../src/sim/production";
import { POSITION_SCALE } from "../../src/sim/simulationConstants";
import { HARVEST_APPROACH } from "../../src/sim/units";
import { UnitSystem } from "../../src/unitSystem";
import "./preview.css";
import { addSkyLight } from "../../src/skyLight";

type PreviewScene = "terrain" | "buildings" | "units" | "teams" | "mining";

declare global {
  interface Window {
    __previewReady?: boolean;
    __previewStepEffect?: (seconds: number) => void;
    __previewMeasure?: (frames: number) => { updateMs: number; calls: number; triangles: number };
  }
}

const params = new URLSearchParams(location.search);
const requestedScene = params.get("scene");
const requestedEffect = params.get("effect");
const previewScene: PreviewScene = requestedScene === "buildings" || requestedScene === "units"
  || requestedScene === "teams" || requestedScene === "mining"
  ? requestedScene
  : "terrain";
const map = generateMap(Number(params.get("seed")) || 77);
const canvas = document.querySelector<HTMLCanvasElement>("#preview")!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
scene.add(createTerrain(map));
const environment = createEnvironmentProps(map.environment);
scene.add(environment.group);
await environment.ready;
addSkyLight(scene, renderer);
const sun = new THREE.DirectionalLight(0xffedda, 2.65);
sun.position.set(-38, 58, 24);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -55, right: 55, top: 55, bottom: -55, near: 1, far: 120 });
sun.shadow.camera.updateProjectionMatrix();
sun.shadow.bias = -0.00015;
sun.shadow.normalBias = 0.035;
sun.shadow.intensity = 0.72;
scene.add(sun, sun.target);

const models = createModelLibrary();
const placeModel = (root: THREE.Object3D, x: number, z: number, rotation: number) => {
  root.position.set(x, sampleHeight(map, x, z), z);
  root.rotation.y = rotation;
  scene.add(root);
};

const createUnit = async (kind: UnitKind, ownerId: string, seconds: number) => {
  const { animations, root } = await models.unit(createTrainedUnitState({
    id: kind, kind, ownerId, position: { x: 0, z: 0 }, facing: 0,
  }));
  const idle = animations.find((clip) => /idle/i.test(clip.name)) ?? animations[0];
  if (idle) {
    const mixer = new THREE.AnimationMixer(root);
    mixer.clipAction(idle).play();
    mixer.update(seconds);
  }
  return root;
};

const addBuildings = async (focus: { x: number; z: number }) => {
  await Promise.all(demoAssets.map(async ({ building, offset, rotation }) => {
    if (!building) return;
    placeModel(await models.building(building), focus.x + offset.x, focus.z + offset.z, rotation);
  }));
};

const addUnits = async (focus: { x: number; z: number }) => {
  const layout = {
    behemoth: { count: 1, x: -6, z: 0 },
    "scout-drone": { count: 2, x: -2.4, z: 0 },
    hornet: { count: 2, x: 6.4, z: 2 },
    ghostrunner: { count: 3, x: 2.2, z: 0 },
  } satisfies Record<UnitKind, { count: number; x: number; z: number }>;
  await Promise.all(demoAssets.map(async ({ name, unitKind }) => {
    if (!unitKind) return;
    const { count, x, z } = layout[unitKind];
    for (let index = 0; index < count; index += 1) {
      const unit = await createUnit(unitKind, "local-player", 0.35 + index * 0.11);
      unit.name = `${name} preview ${index + 1}`;
      const side = index - (count - 1) / 2;
      placeModel(unit, focus.x + x + side * 1.8, focus.z + z + Math.abs(side) * 0.7, Math.PI / 4);
    }
  }));
};

/** Every model twice, the player's nearer the camera and the enemy's behind, with a half-built Turret each. */
const addTeams = async (focus: { x: number; z: number }) => {
  await Promise.all([{ ownerId: "local-player", side: 1 }, { ownerId: "enemy-player", side: -1 }].map(async ({ ownerId, side }) => {
    // `right` runs across the screen and `near` toward the camera.
    const place = (root: THREE.Object3D, right: number, near: number) => placeModel(
      root, focus.x + (right + near * side) * Math.SQRT1_2, focus.z + (near * side - right) * Math.SQRT1_2, Math.PI / 4);
    const [center, turret, site, ...units] = await Promise.all([
      models.building({ kind: "command-center", ownerId }),
      models.building({ kind: "turret", ownerId }),
      models.building({ kind: "turret", ownerId }),
      ...(["behemoth", "ghostrunner", "scout-drone", "hornet"] as const).map((kind) => createUnit(kind, ownerId, 0.35)),
    ]);
    place(center!, 0, 15);
    place(turret!, -7.5, 7);
    place(site!, 7.5, 7);
    createReveal(site!, site!).set(site!.position.y + 1.4, 0.25, 0.6, 10);
    units.forEach((unit, index) => place(unit, index * 3 - 4.5, 2.5));
  }));
};

const focus = findSceneCenter(map);
const terrainFocus = (() => {
  const row = map.segments + 1;
  let highest = 0;
  let highestHeight = -Infinity;
  for (let index = 0; index < map.heights.length; index += 1) {
    const x = (index % row / map.segments - 0.5) * map.size;
    const z = (Math.floor(index / row) / map.segments - 0.5) * map.size;
    if (Math.abs(x) > map.size * 0.22 || Math.abs(z) > map.size * 0.22) continue;
    if (map.heights[index]! <= highestHeight) continue;
    highest = index;
    highestHeight = map.heights[index]!;
  }
  return {
    x: (highest % row / map.segments - 0.5) * map.size,
    z: (Math.floor(highest / row) / map.segments - 0.5) * map.size,
  };
})();
if (previewScene === "terrain" || previewScene === "buildings") await addBuildings(focus);
if (previewScene === "units") await addUnits(focus);
if (previewScene === "teams") await addTeams(focus);

let effectFocus: { x: number; z: number } | undefined;
let effectOrigin: { x: number; z: number } | undefined;
let effectMidpoint: { x: number; z: number } | undefined;
let previewBarrage: BehemothBarrage | undefined;
let previewEffectTime = 0;
if (previewScene === "units" && requestedEffect === "behemoth-barrage") {
  const behemoth = scene.getObjectByName("Behemoth preview 1");
  if (!behemoth) throw new Error("Missing Behemoth preview model");
  behemoth.updateWorldMatrix(true, true);
  const launchPoints = BEHEMOTH_LAUNCH_OFFSETS.map(([x, y, z]) =>
    behemoth.localToWorld(new THREE.Vector3(x, y, z))
  );
  const forward = new THREE.Vector3(0, 0, 1)
    .applyQuaternion(behemoth.getWorldQuaternion(new THREE.Quaternion()));
  const target = behemoth.position.clone().addScaledVector(forward, 12);
  previewBarrage = new BehemothBarrage(scene, map);
  // ?volleys=N lands N - 1 volleys on the spot first, for the look of sustained fire.
  for (let volley = 1; volley < (Number(params.get("volleys")) || 1); volley += 1) {
    previewBarrage.fire(launchPoints, target.x, target.z, 77 + volley, 12);
    for (let elapsed = 0; elapsed < 3; elapsed += 1 / 30) previewBarrage.update(1 / 30);
  }
  previewBarrage.fire(launchPoints, target.x, target.z, 77, 12);
  const effectTime = Math.min(1.5, Math.max(0, Number(params.get("effectTime")) || 0.08));
  for (let elapsed = 0; elapsed < effectTime; elapsed += 1 / 60) previewBarrage.update(1 / 60);
  previewEffectTime = effectTime;
  effectOrigin = { x: behemoth.position.x, z: behemoth.position.z };
  effectMidpoint = {
    x: (behemoth.position.x + target.x) / 2,
    z: (behemoth.position.z + target.z) / 2,
  };
  effectFocus = effectTime < 0.3 ? effectOrigin : effectMidpoint;
}

// Scout Drones parked around one Titanium Deposit, drawn by the production UnitSystem from a
// scripted frame. ?drones=N sets the crowd, ?mining=0 leaves them idle as the cost baseline, and
// ?deposit=N uses the map's Nth deposit instead of the nearest; 0 to 3 show the four rock models.
let miningSystem: UnitSystem | undefined;
if (previewScene === "mining") {
  const deposit = params.has("deposit")
    ? map.titaniumDeposits[Number(params.get("deposit"))]
    : [...map.titaniumDeposits].sort((a, b) =>
      Math.hypot(a.position.x / POSITION_SCALE - focus.x, a.position.z / POSITION_SCALE - focus.z)
      - Math.hypot(b.position.x / POSITION_SCALE - focus.x, b.position.z / POSITION_SCALE - focus.z))[0];
  if (!deposit) throw new Error("This map has no Titanium Deposit");
  const count = Math.max(1, Number(params.get("drones")) || 3);
  const extracting = params.get("mining") !== "0";
  const units = Array.from({ length: count }, (_, index) => {
    // A few drones stand on the camera's side of the rock; a crowd rings it.
    const angle = count > 6 ? index / count * Math.PI * 2 : Math.PI / 4 + (index - (count - 1) / 2) * 0.9;
    const scout = createTrainedUnitState({
      id: `scout-drone-${index + 1}`, kind: "scout-drone", ownerId: "local-player",
      position: deposit.position, facing: 0,
    });
    const distance = deposit.radius + scout.radius + HARVEST_APPROACH;
    const position = {
      x: Math.round(deposit.position.x + Math.sin(angle) * distance),
      z: Math.round(deposit.position.z + Math.cos(angle) * distance),
    };
    return {
      ...scout, position, target: position, order: "gather" as const, cargoTitanium: index % 3 * 6,
      harvest: { depositId: deposit.id, phase: extracting ? "extracting" as const : "to-deposit" as const, workPosition: position },
    };
  });
  const frame: MatchFrame = {
    version: 1, tick: 0, full: true, units, buildings: [], titaniumDeposits: map.titaniumDeposits, events: [],
  };
  const session: MatchSession = {
    submit: () => ({ commandId: "preview", status: "accepted" }),
    advance: () => {},
    readFrame: (afterVersion) => afterVersion < frame.version ? frame : undefined,
  };
  const world = new THREE.Group();
  scene.add(world);
  miningSystem = new UnitSystem(world, map, [], [], session, undefined, models.unit);
  // Its warm-up draws the scene, which needs the shadow map this page otherwise renders only on request.
  renderer.shadowMap.needsUpdate = true;
  await miningSystem.prepareRendering(renderer, scene, new THREE.OrthographicCamera());
  effectFocus = { x: deposit.position.x / POSITION_SCALE, z: deposit.position.z / POSITION_SCALE };
  for (let elapsed = 0; elapsed < 1; elapsed += 1 / 60) miningSystem.update(1 / 60);
  previewEffectTime = 1;
}

const orderMarkers: OrderMarker[] = [];
if (previewScene === "units" && requestedEffect === "orders") {
  for (const [index, kind] of (["destination", "attack"] as const).entries()) {
    const marker = new OrderMarker(kind, (x, z) => sampleHeight(map, x, z));
    const x = focus.x + index * 3;
    const z = focus.z + 4;
    marker.show(x, sampleHeight(map, x, z), z);
    marker.animate(.2);
    scene.add(marker);
    orderMarkers.push(marker);
  }
  previewEffectTime = .2;
}

if (previewScene === "units" && (requestedEffect === "orders-hill" || requestedEffect === "orders-mountain")) {
  let slope = 0;
  let hillside = { ...focus };
  for (let x = -80; x <= 80; x += 2) {
    for (let z = -80; z <= 80; z += 2) {
      const difference = sampleHeight(map, x - 1, z - 1) - sampleHeight(map, x + 1, z + 1);
      if (difference > slope && (requestedEffect === "orders-mountain" || (difference < 1 && sampleHeight(map, x, z) < 4))) {
        slope = difference;
        hillside = { x, z };
      }
    }
  }
  if (requestedEffect === "orders-mountain") {
    const scout = scene.getObjectByName("Scout Drone preview 1")!;
    scout.position.set(hillside.x, sampleHeight(map, hillside.x, hillside.z), hillside.z);
    const ring = createSelectionMarker("unit", 1);
    ring.visible = true;
    scout.add(ring);
  }
  const marker = new OrderMarker("destination", (x, z) => sampleHeight(map, x, z));
  marker.show(hillside.x, sampleHeight(map, hillside.x, hillside.z), hillside.z);
  marker.animate(.3);
  scene.add(marker);
  orderMarkers.push(marker);
  effectFocus = hillside;
  previewEffectTime = .3;
}
if (previewScene === "units" && requestedEffect === "attack-target") {
  const target = scene.getObjectByName("Ghostrunner preview 2")!;
  const marker = new OrderMarker("attack", (x, z) => sampleHeight(map, x, z));
  marker.show(target.position.x, target.position.y, target.position.z, .9);
  marker.animate(.2);
  scene.add(marker);
  orderMarkers.push(marker);
  effectFocus = { x: target.position.x, z: target.position.z };
  previewEffectTime = .2;
}

if (previewScene === "units" && requestedEffect === "health-bars") {
  for (const [index, name] of ["Behemoth preview 1", "Ghostrunner preview 2", "Hornet preview 1"].entries()) {
    const target = scene.getObjectByName(name)!;
    const health = createHealthBar(index === 0 ? 3.5 : 2.8, 1.8);
    updateHealthBar(health, [65, 25, 90][index]!, 100, true);
    target.add(health.root);
    target.rotation.y += index * .8;
  }
}
if (previewScene === "units" && requestedEffect === "ground-target") {
  const target = new AttackAreaMarker();
  const x = focus.x + 2;
  const z = focus.z + 5;
  target.position.set(x, 0, z);
  for (const child of target.children) {
    if (child instanceof THREE.Mesh) placeGroundGeometry(child.geometry, sampleHeight(map, x, z));
  }
  target.visible = true;
  scene.add(target);
  effectFocus = { x, z };
}

if (previewScene === "units" && requestedEffect === "range-terrain") {
  const target = createRangeIndicator(7, 22);
  const x = terrainFocus.x + 15;
  const z = terrainFocus.z + 8;
  target.position.set(x, 0, z);
  for (const child of target.children) {
    if (child instanceof THREE.Mesh) placeGroundGeometry(child.geometry, sampleHeight(map, x, z));
  }
  target.visible = true;
  scene.add(target);
  effectFocus = { x, z };
}

const viewHeights = previewScene === "terrain"
  ? [300, 80, 24]
  // The game camera shows 43 m at its default zoom and 14.4 m at its closest.
  : previewScene === "mining" ? [43, 22, 14.4]
  : previewScene === "teams" ? [43, 24, 13]
  : previewScene === "buildings"
    ? [76, 40, 32]
    : requestedEffect === "range-terrain" ? [70, 42, 20] : requestedEffect === "behemoth-barrage" ? [28, 14, 7] : [34, 17, 10];
const cameraFocus = previewScene === "buildings"
  ? { x: focus.x - 13.5, z: focus.z - 5 }
  : previewScene !== "terrain"
    ? effectFocus ?? { x: focus.x, z: focus.z + 0.8 }
    : terrainFocus;
sun.target.position.set(cameraFocus.x, 0, cameraFocus.z);
sun.position.set(cameraFocus.x - 38, 58, cameraFocus.z + 24);
sun.target.updateMatrixWorld();
const panelWidth = innerWidth / 3;
const cameras = viewHeights.map((viewHeight, index) => {
  const target = previewScene === "buildings" && index === 2
    ? { x: focus.x - 17, z: focus.z + 3 }
    : previewScene === "terrain" && index === 0
      ? { x: 0, z: 0 }
    : cameraFocus;
  const camera = new THREE.OrthographicCamera(
    -viewHeight * panelWidth / innerHeight / 2,
    viewHeight * panelWidth / innerHeight / 2,
    viewHeight / 2,
    -viewHeight / 2,
    0.1,
    360,
  );
  const elevation = requestedEffect === "orders-hill" || requestedEffect === "orders-mountain"
    || requestedEffect === "attack-target" || previewScene === "mining"
    ? sampleHeight(map, target.x, target.z) + 1 : 0;
  camera.position.set(target.x + 46, 58 + elevation, target.z + 46);
  camera.lookAt(target.x, elevation, target.z);
  return camera;
});

const render = () => {
  renderer.setScissorTest(true);
  cameras.forEach((panelCamera, panelIndex) => {
    const x = Math.round(panelIndex * panelWidth);
    const width = Math.round((panelIndex + 1) * panelWidth) - x;
    renderer.setViewport(x, 0, width, innerHeight);
    renderer.setScissor(x, 0, width, innerHeight);
    renderer.render(scene, panelCamera);
  });
};

window.__previewStepEffect = (seconds: number) => {
  if (miningSystem) {
    for (; previewEffectTime < seconds; previewEffectTime += 1 / 60) miningSystem.update(1 / 60);
    render();
    return;
  }
  if (orderMarkers.length && seconds > previewEffectTime) {
    for (const marker of orderMarkers) marker.animate(seconds - previewEffectTime);
    previewEffectTime = seconds;
    render();
    return;
  }
  if (!previewBarrage || !effectOrigin || !effectMidpoint || seconds <= previewEffectTime) return;
  for (let elapsed = previewEffectTime; elapsed < seconds; elapsed += 1 / 60) {
    previewBarrage.update(1 / 60);
  }
  previewEffectTime = seconds;
  const target = seconds < 0.3 ? effectOrigin : effectMidpoint;
  sun.target.position.set(target.x, 0, target.z);
  sun.position.set(target.x - 38, 58, target.z + 24);
  sun.target.updateMatrixWorld();
  cameras.forEach((camera) => {
    camera.position.set(target.x + 46, 58, target.z + 46);
    camera.lookAt(target.x, 0, target.z);
  });
  renderer.shadowMap.needsUpdate = true;
  render();
};

if (miningSystem) {
  const system = miningSystem;
  // Counts come from the default-zoom panel alone; the update time excludes drawing.
  window.__previewMeasure = (frames) => {
    const started = performance.now();
    for (let index = 0; index < frames; index += 1) system.update(1 / 60);
    const updateMs = (performance.now() - started) / frames;
    renderer.setViewport(0, 0, Math.round(panelWidth), innerHeight);
    renderer.setScissor(0, 0, Math.round(panelWidth), innerHeight);
    renderer.render(scene, cameras[0]!);
    return { updateMs, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  };
}

const labels = document.querySelector("#labels")!;
viewHeights.forEach((height, index) => {
  const label = document.createElement("div");
  label.className = "preview-label";
  label.style.left = `${(index + 0.5) / 3 * 100}%`;
  label.textContent = `${(previewScene === "mining" ? ["Default zoom", "Mid zoom", "Closest zoom"] : ["Overview", "Gameplay", "Close"])[index]} · ${height} m`;
  labels.append(label);
  if (index) {
    const divider = document.createElement("div");
    divider.className = "preview-divider";
    divider.style.left = `${index / 3 * 100}%`;
    labels.append(divider);
  }
});
document.querySelector("#scene-name")!.textContent = `${previewScene} · seed ${map.seed}`;

renderer.compile(scene, cameras[0]);
renderer.shadowMap.needsUpdate = true;
render();
requestAnimationFrame(() => {
  render();
  window.__previewReady = true;
});
