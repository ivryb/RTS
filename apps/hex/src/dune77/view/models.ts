import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";
import { demoAssets, disposeModel, loadDemoAsset } from "../../../../../src/modelAssets";
import type { PieceKind } from "../pieces";
import { createSolarArray } from "./solarArray";

/** From the RTS's metres to this board, where one hex holds a Command Center or a whole squad. */
const PIECE_SCALE: Record<PieceKind, number> = {
  "command-center": 0.352,
  turret: 0.782,
  "solar-array": 0.98,
  // Small enough for six to a hex.
  ghostrunner: 0.44,
  "scout-drone": 0.625,
  hornet: 0.422,
  behemoth: 0.536,
};

const depositUrls = [
  new URL("../../../../../assets/models/titanium-deposit-5.glb", import.meta.url),
  new URL("../../../../../assets/models/titanium-deposit-1.glb", import.meta.url),
  new URL("../../../../../assets/models/titanium-deposit-3.glb", import.meta.url),
];

const terrainModelUrls = {
  talus: new URL("../../../../../assets/models/terrain/talus.glb", import.meta.url),
  pebbles: new URL("../../../../../assets/models/terrain/pebbles.glb", import.meta.url),
  sage: new URL("../../../../../assets/models/terrain/sage.glb", import.meta.url),
  rooibos: new URL("../../../../../assets/models/terrain/rooibos.glb", import.meta.url),
  grass: new URL("../../../../../assets/models/terrain/oasis-grass.glb", import.meta.url),
  tree: new URL("../../../../../assets/models/terrain/tree.glb", import.meta.url),
};

export type TerrainModel = keyof typeof terrainModelUrls;

export interface PieceModel {
  readonly root: THREE.Group;
  readonly animations: readonly THREE.AnimationClip[];
}

export interface DepositModel {
  readonly full: THREE.Object3D;
  readonly depleted: THREE.Object3D;
}

const castShadows = (root: THREE.Object3D, receive: boolean) => {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.castShadow = true;
    object.receiveShadow = receive;
  });
};

/**
 * Loads every model once, up front, so a match never waits for one. Pieces are clones that share
 * geometry and textures with the loaded originals, which live as long as the page. `onProgress`
 * hears the share of the files that have arrived.
 */
export const loadModels = async (onProgress: (share: number) => void) => {
  const loader = new GLTFLoader();
  let [requested, arrived] = [0, 0];
  const track = async <T>(file: Promise<T>) => {
    requested += 1;
    const content = await file;
    arrived += 1;
    onProgress(arrived / requested);
    return content;
  };
  const loadScene = async (url: URL) => (await track(loader.loadAsync(url.href))).scene;
  const loadPiece = async (kind: PieceKind): Promise<PieceModel> => {
    const root = new THREE.Group();
    root.scale.setScalar(PIECE_SCALE[kind]);
    if (kind === "solar-array") {
      root.add(createSolarArray());
      return { root, animations: [] };
    }
    const asset = demoAssets.find(({ unitKind, building }) => unitKind === kind || building?.kind === kind);
    if (!asset) throw new Error(`No model for ${kind}`);
    const { instance, animations } = await track(loadDemoAsset(asset));
    castShadows(instance, animations.length === 0);
    root.add(instance);
    return { root, animations };
  };
  const kinds = Object.keys(PIECE_SCALE) as PieceKind[];
  const terrainNames = Object.keys(terrainModelUrls) as TerrainModel[];
  const [pieces, deposits, terrain] = await Promise.all([
    Promise.all(kinds.map(loadPiece)),
    Promise.all(depositUrls.map(async (url): Promise<DepositModel> => {
      const scene = await loadScene(url);
      castShadows(scene, true);
      const [full, depleted] = [scene.getObjectByName("full"), scene.getObjectByName("depleted")];
      if (!full || !depleted) throw new Error(`${url.pathname} lacks its full or depleted mesh`);
      return { full, depleted };
    })),
    Promise.all(terrainNames.map((name) => loadScene(terrainModelUrls[name]))),
  ]);
  const byKind = new Map(kinds.map((kind, index) => [kind, pieces[index]!]));
  const byName = new Map(terrainNames.map((name, index) => [name, terrain[index]!]));
  return {
    piece: (kind: PieceKind): PieceModel => {
      const { root, animations } = byKind.get(kind)!;
      return { root: cloneSkeleton(root) as THREE.Group, animations };
    },
    deposit: (variant: number): DepositModel => {
      const { full, depleted } = deposits[variant % deposits.length]!;
      return { full: full.clone(), depleted: depleted.clone() };
    },
    terrain: (name: TerrainModel) => byName.get(name)!,
    dispose: () => {
      for (const { root } of pieces) disposeModel(root);
      for (const { full, depleted } of deposits) for (const root of [full, depleted]) disposeModel(root);
      for (const root of terrain) disposeModel(root);
    },
  };
};

export type Models = Awaited<ReturnType<typeof loadModels>>;
