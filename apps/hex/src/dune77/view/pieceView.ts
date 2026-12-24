import * as THREE from "three";
import { hexToPlane, sameHex, type Hex } from "../../hex-core";
import { arrangeFormation, linear, type BoardSurface, type CombatEffects, type Slot, type Timeline } from "../../hex-render";
import { pieceRules, type PieceKind } from "../pieces";
import type { Piece } from "../state";
import { FIGURES, FORMATION_REACH } from "./figures";
import { FigureView, yawTowards, type Stance } from "./figureView";
import { HEX_SIZE } from "./look";
import type { Models } from "./models";

/** What every piece on one board shares. */
export interface PieceStage {
  readonly models: Models;
  readonly surface: BoardSurface;
  readonly timeline: Timeline;
  readonly effects: CombatEffects;
}

/** Struck this share of the way to the target, so blades meet it and bodies do not. */
const LUNGE = 0.4;
/** Between the highest figure and the label. */
const LABEL_GAP = 0.38;
/** Where drones aim, above the ground of a deposit's hex. */
const ORE = new THREE.Vector3(0, 0.55, 0);

/** One building, or one squad in formation: a figure for every unit still standing. */
export class PieceView {
  /** Stays at the board's origin; the figures and the hitbox move inside it. */
  readonly group = new THREE.Group();
  /** An invisible cylinder that catches clicks meant for the figures rather than the ground behind them. */
  readonly hitbox: THREE.Mesh;
  private readonly kind: PieceKind;
  private readonly seed: number;
  private figures: FigureView[] = [];
  /** Figures on their way down, which no longer count. */
  private readonly falling = new Map<FigureView, Promise<void>>();
  /** Figures walking over from a merging squad, tracked for animation updates and disposal. */
  private readonly arriving = new Set<FigureView>();
  /** The middle of its hex, or of the squad while it walks. */
  private readonly center = new THREE.Vector3();
  /** Where its label hangs, from the center. */
  private readonly crown = new THREE.Vector3();
  private hex: Hex;
  /** The way the formation faces; single figures may look elsewhere. */
  private facing: number;
  private rock?: THREE.Vector3;

  constructor(piece: Piece, private readonly stage: PieceStage, enemy: Hex) {
    this.kind = piece.kind;
    this.seed = piece.id;
    this.hex = piece;
    this.hitbox = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12).translate(0, 0.5, 0));
    this.hitbox.visible = false;
    this.group.add(this.hitbox);
    const ahead = this.groundAt(enemy);
    this.facing = piece.kind === "command-center" ? (piece.owner === 0 ? Math.PI / 6 : -Math.PI / 6)
      : this.isBuilding ? 0
      : yawTowards(this.groundAt(piece), ahead);
    this.stand(piece, piece.count);
    if (piece.kind === "turret") void this.turnTo(ahead);
  }

  /** Shows the piece as it is, at once. Leaves figures alone that are already on their way there. */
  place(piece: Piece) {
    if (!sameHex(this.hex, piece) || this.figures.length !== piece.count) this.stand(piece, piece.count);
    this.setMining(piece.mining);
  }

  /** Where the label goes: over the figures furthest up the screen. */
  labelPoint(target: THREE.Vector3) {
    return target.addVectors(this.center, this.crown);
  }

  middle() {
    return this.center.clone().setY(this.center.y + FIGURES[this.kind].middle);
  }

  /** Every figure's middle, to aim at. */
  bodies() {
    return this.figures.map((figure) => figure.middle());
  }

  setMining(deposit: Hex | undefined) {
    this.rock = deposit && this.groundAt(deposit).add(ORE);
    this.work();
  }

  async walk(path: readonly Hex[]) {
    this.setMining(undefined);
    const { figures } = this;
    for (const [index, hex] of path.entries()) {
      if (index === 0) continue;
      const from = this.center.clone();
      const to = this.groundAt(hex);
      void this.stage.timeline.play(FIGURES[this.kind].secondsPerHex, (progress) => { this.center.lerpVectors(from, to, progress); }, linear);
      await this.cross(figures, path[index - 1]!, hex);
    }
    for (const figure of figures) figure.rest();
    this.hex = path.at(-1)!;
    this.center.copy(this.groundAt(this.hex));
    this.measure(this.layOut(this.hex, figures.length).slots);
  }

  /** Takes in units of another squad, which walk over along the path; whoever stays behind there closes ranks. */
  async join(from: PieceView, path: readonly Hex[], count: number) {
    const movers = from.figures.splice(from.figures.length - count, count);
    if (from.figures.length > 0) void from.closeRanks();
    for (const mover of movers) {
      mover.mine(undefined);
      this.arriving.add(mover);
      this.group.add(mover.group);
    }
    try {
      // The last hex is this squad's own, where they take their places straight away.
      for (let index = 1; index < path.length - 1; index += 1) await from.cross(movers, path[index - 1]!, path[index]!);
    } finally {
      for (const mover of movers) this.arriving.delete(mover);
    }
    this.figures.push(...movers);
    await this.closeRanks();
    this.work();
  }

  /** One more unit appears in the ranks. */
  async reinforce() {
    const recruit = this.createFigure(this.figures.length);
    this.figures.push(recruit);
    recruit.place(this.layOut(this.hex, this.figures.length).stances.at(-1)!);
    void this.closeRanks();
    await recruit.appear();
    this.work();
  }

  /** Units fall and the rest close ranks. */
  lose(count: number) {
    if (count === 0) return;
    for (const figure of this.figures.splice(this.figures.length - count, count)) this.falling.set(figure, this.drop(figure));
    if (this.figures.length > 0) void this.closeRanks();
  }

  /** Resolves once everyone who fell is down. */
  async settle() {
    await Promise.all(this.falling.values());
  }

  async turnTo(target: THREE.Vector3) {
    await Promise.all(this.figures.map((figure) => figure.turnTo(target)));
  }

  /** The whole squad lunges, one after another. Resolves when the first blow lands. */
  async strike(target: THREE.Vector3) {
    await Promise.race(this.figures.map(async (figure, index) => {
      if (index > 0) await this.stage.timeline.wait(index * 0.05);
      await figure.strike(figure.middle().distanceTo(target) * LUNGE);
    }));
  }

  /** Every figure fires `bolts` times; `shoot` flies one bolt from a muzzle. Resolves when the last has landed. */
  async fire(target: THREE.Vector3, bolts: number, shoot: (muzzle: THREE.Vector3, shot: number) => Promise<void>) {
    const { timeline } = this.stage;
    await Promise.all(this.figures.flatMap((figure, index) => Array.from({ length: bolts }, async (_, bolt) => {
      await timeline.wait(0.01 + index * 0.05 + bolt * 0.12);
      figure.recoil();
      await shoot(figure.muzzleTowards(target), index * bolts + bolt);
    })));
  }

  async appear() {
    await Promise.all(this.figures.map((figure) => figure.appear()));
  }

  update(seconds: number) {
    for (const figure of this.figures) figure.update(seconds);
    for (const figure of this.arriving) figure.update(seconds);
  }

  dispose() {
    this.group.removeFromParent();
    for (const figure of [...this.figures, ...this.arriving, ...this.falling.keys()]) figure.dispose();
    this.hitbox.geometry.dispose();
  }

  private get isBuilding() {
    return pieceRules(this.kind).category === "building";
  }

  private work() {
    for (const figure of this.figures) figure.mine(this.rock);
  }

  private createFigure(index: number) {
    const { models, timeline } = this.stage;
    const figure = new FigureView(this.kind, models, timeline, this.seed * 1.7 + index * 0.83);
    this.group.add(figure.group);
    return figure;
  }

  private stand(hex: Hex, count: number) {
    this.hex = { q: hex.q, r: hex.r };
    this.center.copy(this.groundAt(hex));
    for (const figure of this.figures.splice(count)) figure.dispose();
    while (this.figures.length < count) this.figures.push(this.createFigure(this.figures.length));
    const { slots, stances } = this.layOut(hex, count);
    this.figures.forEach((figure, index) => figure.place(stances[index]!));
    this.measure(slots);
  }

  private async closeRanks() {
    const { slots, stances } = this.layOut(this.hex, this.figures.length);
    this.measure(slots);
    await Promise.all(this.figures.map((figure, index) => figure.shift(stances[index]!)));
  }

  /** Runs figures in formation from a hex to the next one. */
  private async cross(figures: readonly FigureView[], from: Hex, to: Hex) {
    const [start, end] = [this.groundAt(from), this.groundAt(to)];
    this.facing = yawTowards(start, end);
    const { stances } = this.layOut(to, figures.length);
    const [middle, ahead] = [start.clone().lerp(end, 0.5), end.clone().sub(start).setY(0).normalize()];
    await Promise.all(figures.map((figure, index) => {
      const stance = stances[index]!;
      const before = figure.group.position.clone().sub(middle).dot(ahead);
      const after = stance.point.clone().sub(middle).dot(ahead);
      return figure.cross(stance, THREE.MathUtils.clamp(-before / (after - before), 0.05, 0.95));
    }));
  }

  /** Places in formation on a hex. */
  private layOut(hex: Hex, count: number): { slots: readonly Slot[]; stances: readonly Stance[] } {
    const { surface } = this.stage;
    const { x, z } = hexToPlane(hex, HEX_SIZE);
    const tile = surface.tileAt(hex)!;
    const slots = this.isBuilding ? [{ x: 0, z: 0, yaw: this.facing, scale: 1 }]
      : arrangeFormation(count, FIGURES[this.kind], { reach: FORMATION_REACH, facing: this.facing, seed: this.seed });
    return {
      slots,
      stances: slots.map((slot) => ({
        point: new THREE.Vector3(x + slot.x, surface.heightOn(tile, x + slot.x, z + slot.z), z + slot.z), yaw: slot.yaw, scale: slot.scale,
      })),
    };
  }

  /** Fits the hitbox and the label's height to a formation. */
  private measure(slots: readonly Slot[]) {
    const { top, radius, spine } = FIGURES[this.kind];
    // The camera looks north and down, so both height and distance north raise a point on screen.
    const northmost = slots.reduce((best, slot) => (slot.z < best.z ? slot : best));
    this.crown.set(0, top * northmost.scale + LABEL_GAP, northmost.z - spine * northmost.scale);
    const extent = Math.max(...slots.map(({ x, z, scale }) => Math.hypot(x, z) + (radius + spine * 0.6) * scale));
    const width = THREE.MathUtils.clamp(extent + 0.1, 0.62, 1.6);
    this.hitbox.scale.set(width, top, width);
    this.hitbox.position.copy(this.center);
  }

  private async drop(figure: FigureView) {
    void this.stage.effects.impact(figure.middle(), 0xff8a3c, 0.5);
    await figure.fall();
    this.falling.delete(figure);
    figure.dispose();
  }

  private groundAt(hex: Hex) {
    const { x, z } = hexToPlane(hex, HEX_SIZE);
    return new THREE.Vector3(x, this.stage.surface.heightAt(hex), z);
  }
}
