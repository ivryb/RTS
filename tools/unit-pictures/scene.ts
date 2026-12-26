import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createSolarArray } from "../../apps/hex/src/dune77/view/solarArray";

declare global {
  interface Window {
    takePicture?: (name: string, yaw: number, pitch: number) => Promise<string>;
  }
}

const WIDTH = 900;
const HEIGHT = 600;
/** Longest side of the finished picture. */
const SIZE = 520;

const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
renderer.setSize(WIDTH, HEIGHT);
renderer.setClearColor(0, 0);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.25;

const loadModel = async (name: string) => {
  // The only piece without a file: the hex game builds it in code.
  if (name === "solar-array") return createSolarArray();
  const { scene, animations } = await new GLTFLoader().loadAsync(`/assets/models/${name}.glb`);
  const idle = animations.find((clip) => /idle/i.test(clip.name)) ?? animations[0];
  if (idle) {
    const mixer = new THREE.AnimationMixer(scene);
    mixer.clipAction(idle).play();
    mixer.setTime(0.4);
  }
  return scene;
};

/** The model on a transparent ground, cropped to its outline, as a WebP data URL. */
window.takePicture = async (name, yaw, pitch) => {
  const scene = new THREE.Scene();
  scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const key = new THREE.DirectionalLight(0xffffff, 3.2);
  key.position.set(-3, 5, 4);
  const rim = new THREE.DirectionalLight(0xcfe3ff, 2.4);
  rim.position.set(4, 3, -4);
  const model = await loadModel(name);
  model.rotation.y = yaw;
  model.updateMatrixWorld(true);
  scene.add(key, rim, model);

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
  camera.position.set(0, Math.sin(pitch), Math.cos(pitch));
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.frustumCulled = false;
    for (let index = 0; index < object.geometry.attributes.position.count; index += 1) {
      // Skinned meshes stand where their bones put them, not where the geometry says.
      object.getVertexPosition(index, point);
      bounds.expandByPoint(point.applyMatrix4(object.matrixWorld).applyMatrix4(camera.matrixWorldInverse));
    }
  });
  const center = bounds.getCenter(new THREE.Vector3());
  const extent = bounds.getSize(new THREE.Vector3());
  const half = Math.max(extent.y, (extent.x * HEIGHT) / WIDTH) * 0.52;
  Object.assign(camera, {
    left: center.x - (half * WIDTH) / HEIGHT, right: center.x + (half * WIDTH) / HEIGHT, top: center.y + half, bottom: center.y - half,
  });
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);

  const scale = renderer.domElement.height / (2 * half);
  const [width, height] = [extent.x * scale, extent.y * scale];
  const shrink = SIZE / Math.max(width, height);
  const picture = new OffscreenCanvas(Math.round(width * shrink), Math.round(height * shrink));
  const context = picture.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(
    renderer.domElement, (renderer.domElement.width - width) / 2, (renderer.domElement.height - height) / 2, width, height,
    0, 0, picture.width, picture.height,
  );
  const blob = await picture.convertToBlob({ type: "image/webp", quality: 0.9 });
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsDataURL(blob);
  });
};
