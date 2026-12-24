import * as THREE from "three";
import { addHex, createRandom, DIRECTIONS, hexKey, hexToPlane, type Hex, type HexKey, type Random } from "../../hex-core";
import type { BoardSurface } from "../../hex-render";
import { tileAt, type HexMap, type Tile } from "../map";
import { TERRAIN } from "../terrain";
import { BOARD_BOTTOM, BOARD_EXTENT, HEX_SIZE, terrainTexture } from "./look";
import type { Models, TerrainModel } from "./models";

const APOTHEM = (Math.sqrt(3) / 2) * HEX_SIZE;

interface Placement {
  readonly model: TerrainModel;
  readonly x: number;
  readonly z: number;
  readonly y: number;
  /** Width of a rock, height of a plant. */
  readonly size: number;
  readonly angle: number;
}

/** Grass beds are scanned tall; pressed down, they read as cover a unit can stand in. */
const GRASS_FLATTENING = 0.42;
/** Multiplies the scanned olive, which is close to straw in this light. */
const GRASS_TINT = new THREE.Color(0.72, 1.12, 0.6);
const PLANTS: ReadonlySet<TerrainModel> = new Set(["sage", "rooibos", "grass", "tree"]);

/** Decides what stands on a tile. Open tiles keep their middle clear, so units stay easy to read. */
const decorate = (map: HexMap, surface: BoardSurface, tile: Tile, random: Random): Placement[] => {
  const placements: Placement[] = [];
  const center = hexToPlane(tile, HEX_SIZE);
  const boardTile = surface.tileAt(tile)!;
  const put = (model: TerrainModel, angle: number, radius: number, size: number, sink = 0.06) => {
    const x = center.x + Math.cos(angle) * radius;
    const z = center.z + Math.sin(angle) * radius;
    placements.push({ model, x, z, y: surface.heightOn(boardTile, x, z) - sink * size, size, angle: random.next() * Math.PI * 2 });
  };
  const anywhere = () => random.next() * Math.PI * 2;
  const rim = () => APOTHEM * (0.68 + random.next() * 0.2);

  if (tile.terrain !== "mesa") {
    // Rubble gathers at the foot of higher ground.
    DIRECTIONS.forEach((direction, index) => {
      const beside = tileAt(map, addHex(tile, direction));
      if (!beside || TERRAIN[beside.terrain].elevation <= TERRAIN[tile.terrain].elevation) return;
      const facing = (index * Math.PI) / 3;
      const count = 1 + random.below(3);
      for (let step = 0; step < count; step += 1) {
        const large = random.next() < 0.3;
        put(large ? "talus" : "pebbles", facing + (random.next() - 0.5) * 0.85, APOTHEM * (0.88 + random.next() * 0.1),
          large ? 0.55 + random.next() * 0.35 : 0.3 + random.next() * 0.3, 0.12);
      }
    });
  }
  if (tile.feature === "deposit") {
    for (let step = 0; step < 3; step += 1) put("pebbles", anywhere(), APOTHEM * 0.82, 0.3 + random.next() * 0.2, 0.12);
    return placements;
  }
  if (tile.feature === "vent") {
    for (let step = 0; step < 7; step += 1) {
      put(step % 3 === 0 ? "talus" : "pebbles", ((step + random.next() * 0.6) / 7) * Math.PI * 2, 0.95 + random.next() * 0.15,
        0.34 + random.next() * 0.22, 0.12);
    }
    return placements;
  }
  switch (tile.terrain) {
    case "sand":
      if (random.next() < 0.45) put(random.next() < 0.5 ? "sage" : "rooibos", anywhere(), rim(), 0.3 + random.next() * 0.22);
      if (random.next() < 0.4) put("pebbles", anywhere(), rim(), 0.22 + random.next() * 0.25, 0.12);
      break;
    case "dune":
      if (random.next() < 0.3) put("rooibos", anywhere(), rim(), 0.28 + random.next() * 0.12);
      break;
    case "plateau":
      if (random.next() < 0.6) put("talus", anywhere(), rim(), 0.35 + random.next() * 0.3, 0.12);
      if (random.next() < 0.5) put("sage", anywhere(), rim(), 0.3 + random.next() * 0.15);
      break;
    case "oasis": {
      for (let step = 0; step < 7; step += 1) {
        put("grass", ((step + random.next() * 0.5) / 7) * Math.PI * 2, APOTHEM * (0.5 + random.next() * 0.25), 0.72 + random.next() * 0.25, 0.02);
      }
      put("grass", anywhere(), 0.2, 0.6, 0.02);
      for (let step = 0; step < 3; step += 1) put("rooibos", anywhere(), rim(), 0.4 + random.next() * 0.25);
      // At the back of the hex, where its crown shades the unit instead of hiding it.
      if (random.next() < 0.6) put("tree", -Math.PI / 2 + (random.next() - 0.5) * 1.5, APOTHEM * 0.74, 1.9 + random.next() * 0.5, 0.01);
      break;
    }
    case "mesa":
      for (let step = 0; step < 4; step += 1) put("talus", anywhere(), APOTHEM * (0.3 + random.next() * 0.4), 0.45 + random.next() * 0.5, 0.2);
      for (let step = 0; step < 3; step += 1) put("pebbles", anywhere(), rim(), 0.3 + random.next() * 0.3, 0.12);
      break;
  }
  return placements;
};

/** Draws all placements of one model in one instanced call per mesh, spread over its variants. */
const instance = (source: THREE.Object3D, model: TerrainModel, placements: readonly Placement[]) => {
  source.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  source.traverse((object) => {
    if (object instanceof THREE.Mesh) meshes.push(object);
  });
  // The tree is one plant made of several meshes; every other file holds one variant per mesh.
  const variants = model === "tree" ? [meshes] : meshes.map((mesh) => [mesh]);
  return variants.flatMap((parts, variant) => {
    const mine = placements.filter((_, index) => index % variants.length === variant);
    if (mine.length === 0) return [];
    const box = new THREE.Box3();
    for (const part of parts) box.expandByObject(part);
    const extent = box.getSize(new THREE.Vector3());
    const middle = box.getCenter(new THREE.Vector3());
    const plant = PLANTS.has(model);
    const span = plant ? extent.y : Math.max(extent.x, extent.z);
    // A plant's origin marks its root; a rock is centred.
    const normalize = new THREE.Matrix4().makeTranslation(plant ? 0 : -middle.x, -box.min.y, plant ? 0 : -middle.z);
    return parts.map((part) => {
      const mesh = new THREE.InstancedMesh(part.geometry, part.material, mine.length);
      const local = normalize.clone().multiply(part.matrixWorld);
      mine.forEach(({ x, y, z, size, angle }, index) => {
        const matrix = new THREE.Matrix4().compose(
          new THREE.Vector3(x, y, z),
          new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, angle),
          new THREE.Vector3(1, model === "grass" ? GRASS_FLATTENING : 1, 1).multiplyScalar(size / span),
        ).multiply(local);
        mesh.setMatrixAt(index, matrix);
        if (model === "grass") mesh.setColorAt(index, GRASS_TINT);
      });
      mesh.castShadow = model !== "grass" && model !== "pebbles";
      mesh.receiveShadow = true;
      return mesh;
    });
  });
};

/** Glowing cracks around a dark mouth, drawn on the ground where a solar vent opens. */
const ventTexture = (random: Random) => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const context = canvas.getContext("2d")!;
  context.translate(128, 128);
  const scorch = context.createRadialGradient(0, 0, 10, 0, 0, 124);
  scorch.addColorStop(0, "rgba(30, 14, 6, 0.95)");
  scorch.addColorStop(0.45, "rgba(52, 27, 13, 0.7)");
  scorch.addColorStop(1, "rgba(60, 34, 18, 0)");
  context.fillStyle = scorch;
  context.fillRect(-128, -128, 256, 256);
  for (const [width, color] of [[9, "rgba(255, 110, 20, 0.35)"], [3.4, "#ffb64d"]] as const) {
    const cracks = createRandom(9);
    context.strokeStyle = color;
    context.lineCap = "round";
    for (let arm = 0; arm < 7; arm += 1) {
      let angle = (arm / 7) * Math.PI * 2 + cracks.next() * 0.4;
      let [x, y] = [Math.cos(angle) * 12, Math.sin(angle) * 12];
      for (let step = 0; step < 5; step += 1) {
        context.lineWidth = width * (1 - step / 6);
        context.beginPath();
        context.moveTo(x, y);
        angle += (cracks.next() - 0.5) * 1.1;
        x += Math.cos(angle) * 16;
        y += Math.sin(angle) * 16;
        context.lineTo(x, y);
        context.stroke();
      }
    }
  }
  const mouth = context.createRadialGradient(0, 0, 2, 0, 0, 24);
  mouth.addColorStop(0, "#fff0c0");
  mouth.addColorStop(0.5, "#ff9a2e");
  mouth.addColorStop(1, "rgba(255, 90, 10, 0)");
  context.fillStyle = mouth;
  context.fillRect(-26, -26, 52, 52);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.rotation = random.next() * Math.PI * 2;
  texture.center.set(0.5, 0.5);
  return texture;
};

/** Desert floor below the board that fades into the backdrop, so the board rests on something. */
const createFloor = () => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  const fade = context.createRadialGradient(64, 64, 26, 64, 64, 64);
  fade.addColorStop(0, "#808080");
  fade.addColorStop(1, "#000");
  context.fillStyle = fade;
  context.fillRect(0, 0, 128, 128);
  const map = new THREE.TextureLoader().load(terrainTexture("sand-scan"));
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(14, 10);
  map.anisotropy = 8;
  const alphaMap = new THREE.CanvasTexture(canvas);
  const material = new THREE.MeshStandardMaterial({ map, alphaMap, transparent: true, color: 0xb98a5c, roughness: 1 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_EXTENT.x * 4.8, BOARD_EXTENT.z * 4.8).rotateX(-Math.PI / 2), material);
  floor.position.y = BOARD_BOTTOM;
  floor.receiveShadow = true;
  return { floor, owned: [map, alphaMap, material, floor.geometry] };
};

/** Everything that stands on the board but is not a piece: rocks, plants, deposits and vents. */
export class Scenery {
  readonly group = new THREE.Group();
  private readonly deposits = new Map<HexKey, { full: THREE.Object3D; depleted: THREE.Object3D }>();
  private readonly owned: { dispose(): void }[] = [];

  constructor(map: HexMap, surface: BoardSurface, models: Models) {
    const { floor, owned } = createFloor();
    this.group.add(floor);
    this.owned.push(...owned);
    const random = createRandom(map.seed ^ 0x5eed);
    const tiles = Object.values(map.tiles);
    const placements = tiles.flatMap((tile) => decorate(map, surface, tile, random));
    for (const model of new Set(placements.map((placement) => placement.model))) {
      const batches = instance(models.terrain(model), model, placements.filter((placement) => placement.model === model));
      for (const batch of batches) {
        this.group.add(batch);
        this.owned.push(batch);
      }
    }
    const vent = ventTexture(random);
    const ventMaterial = new THREE.MeshBasicMaterial({ map: vent, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
    const ventDisc = new THREE.CircleGeometry(1.25, 32).rotateX(-Math.PI / 2);
    this.owned.push(vent, ventMaterial, ventDisc);
    for (const tile of tiles) {
      if (!tile.feature) continue;
      const { x, z } = hexToPlane(tile, HEX_SIZE);
      const y = surface.heightAt(tile);
      if (tile.feature === "vent") {
        const disc = new THREE.Mesh(ventDisc, ventMaterial);
        disc.position.set(x, y + 0.05, z);
        this.group.add(disc);
        continue;
      }
      const { full, depleted } = models.deposit(random.below(3));
      depleted.visible = false;
      const root = new THREE.Group();
      root.position.set(x, y, z);
      root.rotation.y = random.next() * Math.PI * 2;
      root.scale.setScalar(0.31);
      root.add(full, depleted);
      this.group.add(root);
      this.deposits.set(hexKey(tile), { full, depleted });
    }
  }

  setDepleted(hex: Hex, isDepleted: boolean) {
    const deposit = this.deposits.get(hexKey(hex));
    if (!deposit) return;
    deposit.full.visible = !isDepleted;
    deposit.depleted.visible = isDepleted;
  }

  dispose() {
    this.group.removeFromParent();
    for (const resource of this.owned) resource.dispose();
  }
}
