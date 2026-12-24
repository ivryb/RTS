import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";
import type { BuildingKind } from "./sim/units";
import type { UnitKind } from "./sim/unitDefinitions";
import { paintForTeam, type Team } from "./teamPaint";
import {
  LOCAL_PLAYER_ID,
  type BuildingPresentationFactory,
  type LoadedUnitPresentation,
  type UnitPresentationFactory,
  type UnitPresentationOptions,
} from "./unitSystem";

export interface DemoAsset {
  name: string;
  url: URL;
  unitKind?: UnitKind;
  building?: {
    id: string;
    kind: BuildingKind;
    ownerId: string;
  };
  height: number;
  /** The armor panels that carry the team's color, as `paintForTeam` takes them. */
  teamPanels: string;
  elevation?: number;
  facingOffset?: number;
  originOffset?: { x: number; z: number };
  radius: number;
  offset: { x: number; z: number };
  rotation: number;
  presentation?: UnitPresentationOptions;
}

export const demoAssets: DemoAsset[] = [
  {
    name: "Command Center",
    building: {
      id: "command-center-1",
      kind: "command-center",
      ownerId: "local-player",
    },
    url: new URL("../assets/models/command-center.glb", import.meta.url),
    height: 6.51,
    // A stripe down each corner of the hull, and the cab's roof.
    teamPanels: "abs(abs(p.x) - abs(p.z)) < 0.8 && p.y > 0.5 && p.y < 2.3 || p.y > 3.0 && p.y < 3.6",
    radius: 10.695,
    offset: { x: -17, z: 3 },
    rotation: Math.PI / 4,
  },
  {
    name: "Ghostrunner",
    url: new URL("../assets/models/ghostrunner.glb", import.meta.url),
    unitKind: "ghostrunner",
    originOffset: { x: 0, z: 0.102 },
    height: 2.35,
    // Hood and shoulders, in its bind pose.
    teamPanels: "p.y > 1.34 || p.y > 1.04 && abs(p.x) > 0.15",
    radius: 8,
    offset: { x: 2.2, z: 6.7 },
    rotation: Math.PI / 4,
    presentation: {
      attackTimeScale: 2.04,
      moveTimeScale: 0.9,
      terrainAlignment: 0.45,
      turnResponsiveness: 14,
      selectionRing: { radius: 0.56, offset: { x: 0, z: -0.02 } },
      selectionHitbox: {
        radius: 0.58,
        height: 2.5,
        offset: { x: 0, y: 1.15, z: 0.05 },
      },
    },
  },
  {
    name: "Scout Drone",
    url: new URL("../assets/models/scout-drone.glb", import.meta.url),
    unitKind: "scout-drone",
    height: 0.6615,
    // The outer ring of the shell, the side pods and the nose.
    teamPanels: "length(p.xz - vec2(-0.1, 0.0)) > 0.245",
    elevation: 0.75,
    facingOffset: Math.PI / 2,
    radius: 0.504,
    offset: { x: -9, z: 6.5 },
    rotation: -Math.PI / 4,
    presentation: {
      terrainAlignment: 0,
      turnResponsiveness: 18,
      selectionRing: { radius: 0.468, offset: { x: 0, z: 0 } },
      selectionHitbox: {
        radius: 0.45,
        height: 1.17,
        offset: { x: 0, y: 1.05, z: 0 },
      },
    },
  },
  {
    name: "Behemoth",
    url: new URL("../assets/models/behemoth.glb", import.meta.url),
    unitKind: "behemoth",
    height: 2.375568,
    // The outer columns of the launcher, and the front of the hull.
    teamPanels: "p.y > 0.0 ? abs(p.x) > 0.14 : p.z > 0.2",
    radius: 1.583712,
    offset: { x: -5.5, z: 10.5 },
    rotation: -Math.PI / 4,
    presentation: {
      terrainAlignment: 1,
      turnResponsiveness: 6,
      // Wider than the hull's 1.75 m half-length: any less and the tracks lie on the marker's brackets.
      selectionRing: { radius: 1.9, offset: { x: 0, z: 0 } },
      selectionHitbox: {
        radius: 1.5243228,
        height: 2.63952,
        offset: { x: 0, y: 1.187784, z: 0 },
      },
    },
  },
  {
    name: "Hornet",
    url: new URL("../assets/models/hornet.glb", import.meta.url),
    unitKind: "hornet",
    height: 1.1088,
    // The engine cowls and the tips of the tail.
    teamPanels: "abs(p.z) > 0.145 || p.x < -0.3",
    elevation: 1.375,
    facingOffset: Math.PI / 2,
    radius: 1.848,
    offset: { x: 10.5, z: 3 },
    rotation: -Math.PI / 4,
    presentation: {
      terrainAlignment: 0,
      turnResponsiveness: 16,
      // The ground a Hornet holds in a formation. Any smaller and its marker passes for the
      // marker of a Ghostrunner standing under the hull.
      selectionRing: { radius: 1.3, offset: { x: 0, z: 0 } },
      selectionHitbox: {
        radius: 1.694,
        height: 2.002,
        offset: { x: 0, y: 1.93, z: 0 },
      },
    },
  },
  {
    name: "Turret",
    building: {
      id: "turret-1",
      kind: "turret",
      ownerId: "enemy-player",
    },
    url: new URL("../assets/models/turret.glb", import.meta.url),
    height: 1.8,
    // The head's cheeks, and the four feet of the base.
    teamPanels: "p.y > 1.02 ? abs(p.z) > 0.4 : max(abs(p.x), abs(p.z)) > 1.08",
    radius: 3.4,
    offset: { x: -10, z: -13 },
    rotation: 0,
  },
];

const loader = new GLTFLoader();

export const loadDemoAsset = async (asset: DemoAsset) => {
  const source = await loader.loadAsync(asset.url.href);
  const model = source.scene;
  model.rotation.y = asset.facingOffset ?? 0;
  const initialBounds = new THREE.Box3().setFromObject(model);
  model.scale.setScalar(asset.height / initialBounds.getSize(new THREE.Vector3()).y);

  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  model.position.set(
    -center.x + (asset.originOffset?.x ?? 0),
    (asset.elevation ?? 0) - bounds.min.y,
    -center.z + (asset.originOffset?.z ?? 0),
  );
  const instance = new THREE.Group();
  instance.add(model);

  return { animations: source.animations, instance, model };
};

type LoadedAsset = Awaited<ReturnType<typeof loadDemoAsset>>;

const findAsset = (matches: (asset: DemoAsset) => boolean, name: string) => {
  const asset = demoAssets.find(matches);
  if (!asset) throw new Error(`Missing model for ${name}`);
  return asset;
};

const buildingAssets = {
  "command-center": findAsset((asset) => asset.building?.kind === "command-center", "command-center"),
  turret: findAsset((asset) => asset.building?.kind === "turret", "turret"),
} satisfies Record<BuildingKind, DemoAsset>;

const unitAssets = {
  ghostrunner: findAsset((asset) => asset.unitKind === "ghostrunner", "ghostrunner"),
  "scout-drone": findAsset((asset) => asset.unitKind === "scout-drone", "scout-drone"),
  hornet: findAsset((asset) => asset.unitKind === "hornet", "hornet"),
  behemoth: findAsset((asset) => asset.unitKind === "behemoth", "behemoth"),
} satisfies Record<UnitKind, DemoAsset>;

/** Frees the geometry, materials and textures under a root. */
export const disposeModel = (root: THREE.Object3D) => {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      materials.add(material);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) value.dispose();
    }
    material.dispose();
  }
};

/**
 * One match's models. Each file is fetched and parsed once, and every building or unit gets a
 * clone that shares its geometry, textures and its team's materials, so they exist once on the GPU however
 * many use them. The library owns those resources: a presentation never disposes them, and one
 * that needs a different material clones it first. `dispose` frees them when the match ends.
 */
export const createModelLibrary = (localPlayerId = LOCAL_PLAYER_ID) => {
  const sources = new Map<DemoAsset, Promise<LoadedAsset>>();
  const load = (asset: DemoAsset) => {
    let source = sources.get(asset);
    if (!source) {
      source = loadDemoAsset(asset);
      sources.set(asset, source);
    }
    return source;
  };

  const painted: Record<Team, Map<THREE.Material, THREE.Material>> = { friendly: new Map(), hostile: new Map() };
  const paint = (mesh: THREE.Mesh, asset: DemoAsset, ownerId: string) => {
    const source = mesh.material;
    if (Array.isArray(source)) return;
    const team = ownerId === localPlayerId ? "friendly" : "hostile";
    let material = painted[team].get(source);
    if (!material) {
      material = paintForTeam(source, asset.teamPanels, team);
      painted[team].set(source, material);
    }
    mesh.material = material;
  };

  const building: BuildingPresentationFactory = async ({ kind, ownerId }) => {
    const asset = buildingAssets[kind];
    const root = (await load(asset)).instance.clone(true);
    root.name = asset.name;
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      paint(object, asset, ownerId);
      object.castShadow = true;
      object.receiveShadow = true;
    });
    return root;
  };

  const unit: UnitPresentationFactory = async ({ kind, ownerId }): Promise<LoadedUnitPresentation> => {
    const asset = unitAssets[kind];
    if (!asset.presentation) throw new Error(`Missing unit presentation for ${kind}`);
    const loaded = await load(asset);
    const root = kind === "ghostrunner"
      ? cloneSkeleton(loaded.instance) as THREE.Group
      : loaded.instance.clone(true);
    root.name = asset.name;
    const visual = root.children[0];
    if (!visual) throw new Error(`Missing visual root for ${kind}`);
    visual.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      paint(object, asset, ownerId);
      object.castShadow = true;
      object.receiveShadow = loaded.animations.length === 0;
    });
    return {
      root,
      visual,
      animations: loaded.animations,
      options: asset.presentation,
    };
  };

  const dispose = () => {
    for (const source of sources.values()) {
      void source.then(({ instance }) => disposeModel(instance), () => {});
    }
    sources.clear();
    for (const materials of Object.values(painted)) {
      for (const material of materials.values()) material.dispose();
      materials.clear();
    }
  };

  return { building, unit, dispose };
};
