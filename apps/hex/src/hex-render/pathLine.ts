import * as THREE from "three";
import { hexToPlane, type Hex } from "../hex-core";
import type { BoardSurface } from "./boardGeometry";

const HALF_WIDTH = 0.075;
const STEPS_PER_HEX = 10;
const LIFT = 0.1;

/** A ribbon along the ground from hex to hex, ending in a small hexagon on the last one. */
export class PathLine {
  readonly group = new THREE.Group();
  private readonly material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false, transparent: true, opacity: 0.95 });
  private readonly ribbon = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
  private readonly end = new THREE.Mesh(new THREE.CircleGeometry(0.28, 6, Math.PI / 6).rotateX(-Math.PI / 2), this.material);

  constructor(private readonly surface: BoardSurface) {
    this.group.add(this.ribbon, this.end);
    this.group.visible = false;
    // Drawn over the ground it follows, so ripples never swallow it.
    this.group.renderOrder = 2;
  }

  show(path: readonly Hex[] | undefined, color: number) {
    this.group.visible = path !== undefined && path.length > 1;
    if (!path || path.length < 2) return;
    this.material.color.set(color);
    const points = path.map((hex) => {
      const { x, z } = hexToPlane(hex, this.surface.size);
      return new THREE.Vector3(x, this.surface.heightAt(hex) + LIFT, z);
    });
    const curve = new THREE.CatmullRomCurve3(points, false, "catmullrom", 0.35);
    const count = (path.length - 1) * STEPS_PER_HEX;
    const positions: number[] = [];
    const indices: number[] = [];
    for (let step = 0; step <= count; step += 1) {
      const point = curve.getPoint(step / count);
      const along = curve.getTangent(step / count);
      const across = new THREE.Vector3(-along.z, 0, along.x).normalize().multiplyScalar(HALF_WIDTH);
      positions.push(point.x + across.x, point.y, point.z + across.z, point.x - across.x, point.y, point.z - across.z);
      if (step > 0) {
        const at = step * 2;
        indices.push(at - 2, at - 1, at, at - 1, at + 1, at);
      }
    }
    this.ribbon.geometry.dispose();
    this.ribbon.geometry = new THREE.BufferGeometry();
    this.ribbon.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.ribbon.geometry.setIndex(indices);
    this.end.position.copy(points.at(-1)!);
  }

  dispose() {
    this.group.removeFromParent();
    this.ribbon.geometry.dispose();
    this.end.geometry.dispose();
    this.material.dispose();
  }
}
