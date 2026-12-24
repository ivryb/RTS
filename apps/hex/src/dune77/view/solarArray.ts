import * as THREE from "three";

/** Dark blue cells under a fine silver grid, drawn once and shared by every panel. */
const cellTexture = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 384;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#8d959a";
  context.fillRect(0, 0, 256, 384);
  for (let row = 0; row < 6; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      const x = column * 64 + 3;
      const y = row * 64 + 3;
      const shine = context.createLinearGradient(x, y, x + 58, y + 58);
      shine.addColorStop(0, (row + column) % 3 === 0 ? "#2a5670" : "#1f4258");
      shine.addColorStop(1, "#0e2231");
      context.fillStyle = shine;
      context.fillRect(x, y, 58, 58);
      context.fillStyle = "rgba(170, 200, 210, 0.35)";
      context.fillRect(x + 19, y, 1, 58);
      context.fillRect(x + 38, y, 1, 58);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
};

/**
 * Three tilted panels on an armored octagonal base, in the buildings' ivory, graphite and cyan.
 * Stands in for a baked model until the Solar Array has a Blender generator.
 */
export const createSolarArray = () => {
  const ivory = new THREE.MeshStandardMaterial({ color: 0xcdbb9b, roughness: 0.72, metalness: 0.08 });
  const graphite = new THREE.MeshStandardMaterial({ color: 0x24231f, roughness: 0.6, metalness: 0.35 });
  const cells = new THREE.MeshStandardMaterial({ map: cellTexture(), roughness: 0.28, metalness: 0.15 });
  const cyan = new THREE.MeshStandardMaterial({ color: 0x0b2a2c, emissive: 0x58e6ea, emissiveIntensity: 1.6 });
  const root = new THREE.Group();
  root.name = "Solar Array";
  const add = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const octagon = (top: number, bottom: number, height: number) => new THREE.CylinderGeometry(top, bottom, height, 8).rotateY(Math.PI / 8);
  add(root, octagon(1.3, 1.42, 0.14), graphite, 0, 0.07, 0);
  add(root, octagon(1.1, 1.26, 0.14), ivory, 0, 0.2, 0);
  for (let side = 0; side < 4; side += 1) {
    const angle = (side * Math.PI) / 2;
    const foot = add(root, new THREE.BoxGeometry(0.5, 0.2, 0.34), ivory, Math.cos(angle) * 1.18, 0.15, Math.sin(angle) * 1.18);
    foot.rotation.y = -angle;
    const lamp = add(root, new THREE.BoxGeometry(0.04, 0.05, 0.16), cyan, Math.cos(angle) * 1.44, 0.17, Math.sin(angle) * 1.44);
    lamp.rotation.y = -angle;
  }
  add(root, octagon(0.3, 0.42, 0.3), graphite, 0, 0.4, 0);
  add(root, new THREE.BoxGeometry(2.5, 0.09, 0.12), graphite, 0, 0.72, 0);
  add(root, new THREE.CylinderGeometry(0.13, 0.16, 0.36, 10), ivory, 0, 0.62, 0);
  for (const x of [-0.88, 0, 0.88]) {
    const panel = new THREE.Group();
    panel.position.set(x, 0.8, 0);
    panel.rotation.x = 0.52;
    add(panel, new THREE.BoxGeometry(0.84, 0.07, 1.42), ivory, 0, 0, 0);
    add(panel, new THREE.BoxGeometry(0.78, 0.02, 1.36), graphite, 0, 0.04, 0);
    const face = add(panel, new THREE.PlaneGeometry(0.72, 1.3).rotateX(-Math.PI / 2), cells, 0, 0.053, 0);
    face.castShadow = false;
    add(panel, new THREE.BoxGeometry(0.2, 0.03, 0.05), cyan, 0, 0.05, 0.69);
    root.add(panel);
  }
  return root;
};
