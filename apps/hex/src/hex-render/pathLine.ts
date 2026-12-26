import * as THREE from "three";
import { hexToPlane, type Hex } from "../hex-core";
import type { BoardSurface } from "./boardGeometry";

const HALF_WIDTH = 0.05;
const STEPS_PER_HEX = 10;
const LIFT = 0.1;
/** Room for a piece that stands on the last hex, in hex sizes from its middle. */
const CLEARANCE = 0.75;

interface PathStyle {
  readonly color: number;
  readonly isDashed?: boolean;
  /** Ends before the middle of the last hex, where a piece stands. */
  readonly stopsShort?: boolean;
}

/** A ribbon along the ground from hex to hex, ending in an arrowhead on the last one. */
export class PathLine {
  readonly group = new THREE.Group();
  private readonly material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false, transparent: true, opacity: 0.95 });
  private readonly ribbon = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
  private readonly end = new THREE.Mesh(new THREE.CircleGeometry(0.24, 3).rotateX(-Math.PI / 2), this.material);

  constructor(private readonly surface: BoardSurface) {
    this.group.add(this.ribbon, this.end);
    this.group.visible = false;
    // Drawn over the ground it follows, so ripples never swallow it.
    this.group.renderOrder = 2;
  }

  show(path: readonly Hex[] | undefined, { color, isDashed = false, stopsShort = false }: PathStyle) {
    this.group.visible = path !== undefined && path.length > 1;
    if (!path || path.length < 2) return;
    this.material.color.set(color);
    const points = path.map((hex) => {
      const { x, z } = hexToPlane(hex, this.surface.size);
      return new THREE.Vector3(x, this.surface.heightAt(hex) + LIFT, z);
    });
    const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.35);
    const count = (path.length - 1) * STEPS_PER_HEX;
    const reach = stopsShort ? 1 - (CLEARANCE * this.surface.size) / curve.getLength() : 1;
    const positions: number[] = [];
    const indices: number[] = [];
    for (let step = 0; step <= count; step += 1) {
      const point = curve.getPoint((step / count) * reach);
      const along = curve.getTangent((step / count) * reach);
      const across = new THREE.Vector3(-along.z, 0, along.x).normalize().multiplyScalar(HALF_WIDTH);
      positions.push(point.x + across.x, point.y, point.z + across.z, point.x - across.x, point.y, point.z - across.z);
      if (step > 0 && !(isDashed && step % 4 < 2)) {
        const at = step * 2;
        indices.push(at - 2, at - 1, at, at - 1, at + 1, at);
      }
    }
    this.ribbon.geometry.dispose();
    this.ribbon.geometry = new THREE.BufferGeometry();
    this.ribbon.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.ribbon.geometry.setIndex(indices);
    this.end.position.copy(curve.getPoint(reach));
    const along = curve.getTangent(reach);
    this.end.rotation.y = Math.atan2(-along.z, along.x);
  }

  dispose() {
    this.group.removeFromParent();
    this.ribbon.geometry.dispose();
    this.end.geometry.dispose();
    this.material.dispose();
  }
}
