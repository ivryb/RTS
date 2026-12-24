import * as THREE from "three";
import { createSelectionMarker } from "./groundMarkers";
import { UI_SELECTION_COLOR } from "./uiColors";

const POLE_HEIGHT = 2.1;
const PENNANT = { length: 0.95, height: 0.72, notch: 0.24 };
const KEYLINE = 0.05;
/**
 * How far from a deposit's footprint a flag must stand: its pennant's length and some air, so the
 * pennant never cuts into the rock. An order any closer than this marks the deposit instead.
 */
export const FLAG_CLEARANCE = PENNANT.length + 0.2;
/** The brackets around its foot, a little wider than a Ghostrunner's own. */
const FOOT_RADIUS = 0.7;
/**
 * How far the foot's brackets float toward the camera. The camera is orthographic, so they do not
 * move on screen, but they can be tested against the terrain's depth: a slope no longer cuts them,
 * while a mountain in front still hides them along with the flag.
 */
const FOOT_LIFT = new THREE.Vector3(46, 58, 46).setLength(1.2);

const flat = (color: number) => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, toneMapped: false, fog: false });

/** A swallow-tailed pennant from the pole's top, `grow` metres larger on every side. */
const pennantGeometry = (grow: number) => {
  const { length, height, notch } = PENNANT;
  const top = POLE_HEIGHT + grow;
  const bottom = POLE_HEIGHT - height - grow;
  const shape = new THREE.Shape();
  shape.moveTo(-grow, top);
  shape.lineTo(length + grow, top);
  shape.lineTo(length - notch + grow, (top + bottom) / 2);
  shape.lineTo(length + grow, bottom);
  shape.lineTo(-grow, bottom);
  return new THREE.ShapeGeometry(shape);
};

const poleGeometry = (radius: number) =>
  new THREE.CylinderGeometry(radius, radius, POLE_HEIGHT, 8).translate(0, POLE_HEIGHT / 2, 0);

/**
 * The flag on the ground a unit was sent to, or trained units gather at: off-white for a move and
 * a rally point, red for an attack-move. It stands still (docs/ground_markers.md).
 */
export class DestinationFlag extends THREE.Group {
  private readonly cloth = flat(UI_SELECTION_COLOR);
  private readonly brackets = createSelectionMarker("unit", FOOT_RADIUS);

  constructor() {
    super();
    this.name = "Destination flag";
    const edge = flat(0x16130f);
    const front = new THREE.Mesh(pennantGeometry(0), this.cloth);
    const back = new THREE.Mesh(pennantGeometry(KEYLINE), edge);
    // Behind the cloth as the camera sees it, so it only shows as a dark edge.
    back.position.z = -0.03;
    const pole = new THREE.Mesh(poleGeometry(0.06), this.cloth);
    const poleEdge = new THREE.Mesh(poleGeometry(0.06 + KEYLINE), edge);
    poleEdge.position.set(0, -0.02, -0.12);
    const flag = new THREE.Group();
    // Square to the camera, which never turns.
    flag.rotation.y = Math.PI / 4;
    flag.add(poleEdge, back, pole, front);
    for (const mesh of [pole, front]) mesh.castShadow = true;
    this.brackets.material.depthTest = true;
    this.brackets.position.copy(FOOT_LIFT);
    this.brackets.visible = true;
    this.add(flag, this.brackets);
    this.visible = false;
  }

  show(x: number, y: number, z: number, color = UI_SELECTION_COLOR) {
    this.position.set(x, y, z);
    this.cloth.color.setHex(color);
    this.brackets.material.uniforms.color!.value.setHex(color);
    this.visible = true;
  }
}
