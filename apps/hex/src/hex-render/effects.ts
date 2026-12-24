import * as THREE from "three";
import { easeOut, linear, type Timeline } from "./timeline";

const glowTexture = () => {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.35, "rgba(255,255,255,0.55)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  context.fillStyle = gradient;
  context.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
};

const DEBRIS = 9;

/** Short combat effects that clean up after themselves: a shot, an impact and a cloud of dust. */
export class CombatEffects {
  readonly group = new THREE.Group();
  private readonly glow = glowTexture();
  private readonly shard = new THREE.TetrahedronGeometry(0.09);

  constructor(private readonly timeline: Timeline) {}

  /** A muzzle flash, then a bolt. Resolves when the bolt arrives. `arc` lobs it over the ground between. */
  async shoot(from: THREE.Vector3, to: THREE.Vector3, { color, size, arc }: { color: number; size: number; arc: number }) {
    void this.flash(from, color, size * 3.2, 0.16);
    const bolt = this.sprite(color, size);
    const trail = [0.7, 0.5, 0.3].map((share) => this.sprite(color, size * share));
    const pointAt = (progress: number, point: THREE.Vector3) => {
      point.lerpVectors(from, to, progress);
      point.y += Math.sin(progress * Math.PI) * arc;
    };
    const seconds = Math.max(0.16, from.distanceTo(to) / (arc > 0 ? 13 : 24));
    await this.timeline.play(seconds, (progress) => {
      pointAt(progress, bolt.position);
      trail.forEach((sprite, index) => pointAt(Math.max(0, progress - 0.05 * (index + 1)), sprite.position));
    }, linear);
    for (const sprite of [bolt, ...trail]) this.remove(sprite);
  }

  /** A hit: a flash and debris thrown up from the point. */
  async impact(at: THREE.Vector3, color: number, size: number) {
    void this.flash(at, color, size * 2.4, 0.28);
    const material = new THREE.MeshStandardMaterial({ color: 0x3a3029, roughness: 1, transparent: true });
    const shards = Array.from({ length: DEBRIS }, (_, index) => {
      const mesh = new THREE.Mesh(this.shard, material);
      const angle = (index / DEBRIS) * Math.PI * 2 + 0.4;
      const velocity = new THREE.Vector3(Math.cos(angle), 1.2 + (index % 3) * 0.5, Math.sin(angle)).multiplyScalar(size * 1.3);
      mesh.scale.setScalar(size * (0.7 + (index % 4) * 0.25));
      this.group.add(mesh);
      return { mesh, velocity };
    });
    await this.timeline.play(0.55, (progress) => {
      material.opacity = 1 - progress ** 3;
      for (const { mesh, velocity } of shards) {
        mesh.position.copy(at).addScaledVector(velocity, progress);
        mesh.position.y -= 2.4 * size * progress ** 2;
        mesh.rotation.set(progress * 7, progress * 5, 0);
      }
    }, linear);
    for (const { mesh } of shards) mesh.removeFromParent();
    material.dispose();
  }

  /** Dust that rises where something was destroyed or built. */
  async dust(at: THREE.Vector3, size: number) {
    const puffs = Array.from({ length: 7 }, (_, index) => {
      const sprite = this.sprite(0xc7a27a, size, THREE.NormalBlending);
      const angle = (index / 7) * Math.PI * 2;
      return { sprite, offset: new THREE.Vector3(Math.cos(angle), 0.3 + (index % 3) * 0.25, Math.sin(angle)).multiplyScalar(size * 0.75) };
    });
    await this.timeline.play(0.8, (progress) => {
      for (const { sprite, offset } of puffs) {
        sprite.position.copy(at).addScaledVector(offset, progress);
        sprite.scale.setScalar(size * (0.8 + progress * 1.1));
        sprite.material.opacity = 0.55 * (1 - progress);
      }
    }, easeOut);
    for (const { sprite } of puffs) this.remove(sprite);
  }

  dispose() {
    this.group.removeFromParent();
    this.glow.dispose();
    this.shard.dispose();
  }

  private async flash(at: THREE.Vector3, color: number, size: number, seconds: number) {
    const sprite = this.sprite(color, size);
    sprite.position.copy(at);
    await this.timeline.play(seconds, (progress) => {
      sprite.scale.setScalar(size * (0.6 + 0.6 * progress));
      sprite.material.opacity = 1 - progress;
    }, linear);
    this.remove(sprite);
  }

  private sprite(color: number, size: number, blending: THREE.Blending = THREE.AdditiveBlending) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color, blending, depthWrite: false, transparent: true }));
    sprite.scale.setScalar(size);
    this.group.add(sprite);
    return sprite;
  }

  private remove(sprite: THREE.Sprite) {
    sprite.removeFromParent();
    sprite.material.dispose();
  }
}
