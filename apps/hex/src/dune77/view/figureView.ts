import * as THREE from "three";
import { easeInOut, easeOut, linear, type Timeline } from "../../hex-render";
import type { PieceKind } from "../pieces";
import { FIGURES, type FigureLook } from "./figures";
import type { Models } from "./models";

/** Models face +z; hexes lie in the xz plane. */
export const yawTowards = (from: THREE.Vector3, to: THREE.Vector3) => Math.atan2(to.x - from.x, to.z - from.z);
const shortestTurn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

/** Where one figure stands and faces. */
export interface Stance {
  readonly point: THREE.Vector3;
  readonly yaw: number;
  readonly scale: number;
}

/** One model on the board: a building, or one unit of a squad. */
export class FigureView {
  readonly group = new THREE.Group();
  private readonly look: FigureLook;
  /** Moves within the group: lunges, recoil, growing and falling. */
  private readonly body = new THREE.Group();
  private readonly root: THREE.Group;
  private readonly turretHead?: THREE.Object3D;
  private readonly mixer?: THREE.AnimationMixer;
  private readonly clips: Partial<Record<"idle" | "run" | "attack", THREE.AnimationAction>> = {};
  private readonly hovers: boolean;
  private stance: Stance = { point: new THREE.Vector3(), yaw: 0, scale: 1 };
  /** Counts orders to move, so a newer one takes over from one still playing. */
  private order = 0;
  private isRunning = false;
  private rock?: THREE.Vector3;
  private beam?: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;

  constructor(kind: PieceKind, models: Models, private readonly timeline: Timeline, private clock: number) {
    this.look = FIGURES[kind];
    this.hovers = kind === "hornet" || kind === "scout-drone";
    const { root, animations } = models.piece(kind);
    this.root = root;
    root.position.y = this.look.lift;
    this.body.add(root);
    this.group.add(this.body);
    this.turretHead = root.getObjectByName("TurretHead");
    if (animations.length === 0) return;
    const mixer = new THREE.AnimationMixer(root);
    this.mixer = mixer;
    const action = (name: string) => {
      const clip = animations.find((candidate) => candidate.name === name);
      return clip && mixer.clipAction(clip);
    };
    this.clips = { idle: action("Idle_6"), run: action("Running"), attack: action("Attack") };
    this.clips.attack?.setLoop(THREE.LoopOnce, 1);
    this.clips.idle?.play();
    mixer.update(clock);
  }

  middle() {
    return this.group.position.clone().setY(this.group.position.y + this.look.middle);
  }

  muzzleTowards(target: THREE.Vector3) {
    const muzzle = this.middle();
    return muzzle.addScaledVector(target.clone().sub(muzzle).setY(0).normalize(), this.look.reach);
  }

  place(stance: Stance) {
    this.order += 1;
    this.setRunning(false);
    this.stance = stance;
    this.group.position.copy(stance.point);
    this.group.rotation.y = stance.yaw;
    this.group.scale.setScalar(stance.scale);
  }

  /** Steps over to a stance nearby, at a run if it is more than a shuffle. */
  async shift(stance: Stance) {
    const distance = this.group.position.distanceTo(stance.point);
    this.setRunning(distance > 0.3);
    if (await this.moveTo(stance, Math.min(0.9, 0.3 + distance * 0.18))) this.setRunning(false);
  }

  /** Runs to a stance on the next hex, over the edge between them at `edge` of the way. */
  async cross(stance: Stance, edge: number) {
    this.setRunning(true);
    await this.moveTo(stance, this.look.secondsPerHex, edge);
  }

  rest() {
    this.setRunning(false);
  }

  async turnTo(target: THREE.Vector3) {
    const head = this.turretHead;
    if (!head) {
      this.setRunning(false);
      await this.moveTo({ ...this.stance, yaw: yawTowards(this.stance.point, target) }, 0.16);
      return;
    }
    // The barrel points down the head's local -x axis.
    const from = head.rotation.y;
    const { x, z } = this.group.position;
    const turn = shortestTurn(from, Math.atan2(target.z - z, x - target.x));
    await this.timeline.play(0.22, (progress) => { head.rotation.y = from + turn * progress; });
  }

  /** A melee blow at what it faces, `reach` ahead. Resolves on contact; the recovery plays on. */
  async strike(reach: number) {
    this.clips.attack?.reset().setEffectiveTimeScale(2).fadeIn(0.06).play();
    await this.timeline.play(0.3, (progress) => { this.body.position.z = reach * progress; }, (t) => t * t);
    void this.timeline.play(0.34, (progress) => {
      this.body.position.z = reach * (1 - progress);
      if (progress === 1) this.clips.attack?.fadeOut(0.15);
    });
  }

  /** The kick of a unit's gun. A Turret's foundation holds. */
  recoil() {
    if (this.turretHead) return;
    void this.timeline.play(0.25, (progress) => { this.body.position.z = -0.1 * Math.sin(progress * Math.PI); });
  }

  /** Works a deposit until called without one. */
  mine(rock: THREE.Vector3 | undefined) {
    this.rock = rock;
    if (rock && !this.beam) {
      this.beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.016, 0.026, 1, 6).translate(0, 0.5, 0).rotateX(Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0x9ff4ff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      this.group.add(this.beam);
    }
    if (this.beam) this.beam.visible = rock !== undefined;
  }

  async appear() {
    await this.timeline.play(0.4, (progress) => { this.body.scale.setScalar(0.3 + 0.7 * progress); }, easeOut);
  }

  async fall() {
    this.order += 1;
    this.mine(undefined);
    const [tilt, seconds] = this.look.secondsPerHex === 0 ? [0.35, 0.6] : [0.9, 0.45];
    await this.timeline.play(seconds, (progress) => {
      this.body.rotation.z = progress * tilt;
      this.body.position.y = -progress * this.look.top * 0.9;
      this.body.scale.setScalar(1 - 0.35 * progress);
    }, (t) => t * t);
  }

  update(seconds: number) {
    this.clock += seconds;
    this.mixer?.update(seconds);
    if (this.hovers) this.root.position.y = this.look.lift + Math.sin(this.clock * 2.1) * 0.04;
    if (this.rock && this.beam) this.aimBeam(this.rock, this.beam);
  }

  dispose() {
    this.group.removeFromParent();
    this.mixer?.stopAllAction();
    // Geometry and textures are shared with the loaded model, but each clone has its own bones on the GPU.
    this.root.traverse((object) => {
      if (object instanceof THREE.SkinnedMesh) object.skeleton.dispose();
    });
    this.beam?.geometry.dispose();
    this.beam?.material.dispose();
  }

  /** Whether it got there before another order came. */
  private async moveTo(stance: Stance, seconds: number, edge?: number) {
    const order = ++this.order;
    this.stance = stance;
    const from = this.group.position.clone();
    const [yaw, scale] = [this.group.rotation.y, this.group.scale.x];
    const turn = shortestTurn(yaw, stance.yaw);
    const climb = stance.point.y - from.y;
    await this.timeline.play(seconds, (progress) => {
      if (order !== this.order) return;
      this.group.position.lerpVectors(from, stance.point, progress);
      this.group.rotation.y = yaw + turn * (edge === undefined ? progress : Math.min(1, progress * 3));
      this.group.scale.setScalar(scale + (stance.scale - scale) * progress);
      // Up before across, and across before down, so nothing walks through a cliff.
      if (edge !== undefined) {
        const [start, end] = climb > 0 ? [Math.max(0, edge - 0.35), edge] : [edge, Math.min(1, edge + 0.35)];
        this.group.position.y = from.y + climb * THREE.MathUtils.smoothstep(progress, start, end);
      }
    }, edge === undefined ? easeInOut : linear);
    return order === this.order;
  }

  private setRunning(isRunning: boolean) {
    if (isRunning === this.isRunning) return;
    this.isRunning = isRunning;
    const { idle, run } = this.clips;
    (isRunning ? idle : run)?.fadeOut(0.12);
    (isRunning ? run : idle)?.reset().fadeIn(0.12).play();
  }

  private aimBeam(rock: THREE.Vector3, beam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>) {
    const { position, rotation, scale } = this.group;
    rotation.y = yawTowards(position, rock);
    beam.position.set(0, this.look.middle - 0.1, this.look.reach);
    // Ends inside the rock's near side rather than at its heart.
    const ahead = (Math.hypot(rock.x - position.x, rock.z - position.z) * 0.8) / scale.x - beam.position.z;
    const down = beam.position.y - (rock.y - position.y) / scale.x;
    beam.rotation.x = Math.atan2(down, ahead);
    beam.scale.z = Math.hypot(ahead, down);
    beam.material.opacity = 0.4 + 0.15 * Math.sin(this.clock * 23);
  }
}
