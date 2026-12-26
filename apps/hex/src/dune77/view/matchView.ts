import * as THREE from "three";
import { hexToPlane, type Hex, type TurnUpdate } from "../../hex-core";
import {
  CombatEffects, HexBoard, PathLine, TacticalCamera, Timeline, type BoardOverlay,
} from "../../hex-render";
import { opponentOf } from "../rules";
import type { PieceKind } from "../pieces";
import type { GameEvent, GameState, Hit, Owner, Piece } from "../state";
import { FIGURES } from "./figures";
import { BOARD_BOTTOM, BOARD_EXTENT, BOARD_LOOK, boardTile, COLORS, HEX_SIZE } from "./look";
import type { Models } from "./models";
import { PieceView, type PieceStage } from "./pieceView";
import { Scenery } from "./scenery";

export type FloatTone = "damage" | "titanium" | "repair";

export interface MatchViewOptions {
  readonly canvas: HTMLCanvasElement;
  readonly models: Models;
  readonly state: GameState;
  /** Whose base the view opens on. */
  readonly home: Owner;
  readonly inset: { readonly top: number; readonly bottom: number };
  readonly onClick: (event: PointerEvent) => void;
  /** Text that rises from a point, such as damage dealt. */
  readonly onFloat: (text: string, at: THREE.Vector3, tone: FloatTone) => void;
}

/** How each weapon fires, with its bolts per unit. A Ghostrunner strikes by hand instead. */
const SHOTS: Partial<Record<PieceKind, { color: number; size: number; arc: number; bolts: number; impact: number }>> = {
  hornet: { color: 0xff4058, size: 0.24, arc: 0, bolts: 2, impact: 0.4 },
  turret: { color: 0xff7a40, size: 0.34, arc: 0, bolts: 2, impact: 0.65 },
  behemoth: { color: 0xffb060, size: 0.36, arc: 1.6, bolts: 2, impact: 0.8 },
};

/** Everything of a match that Three.js draws. It shows states and plays updates, and decides nothing. */
export class MatchView {
  readonly scene = new THREE.Group();
  readonly camera: TacticalCamera;
  readonly timeline = new Timeline();
  readonly ready: Promise<void>;
  private readonly board: HexBoard;
  private readonly scenery: Scenery;
  private readonly path: PathLine;
  private readonly effects: CombatEffects;
  private readonly pieces = new Map<number, PieceView>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly canvas: HTMLCanvasElement;
  private readonly stage: PieceStage;
  private readonly onFloat: MatchViewOptions["onFloat"];

  constructor({ canvas, models, state, home, inset, onClick, onFloat }: MatchViewOptions) {
    this.canvas = canvas;
    this.onFloat = onFloat;
    this.board = new HexBoard({
      tiles: Object.values(state.map.tiles).map(boardTile), size: HEX_SIZE, look: BOARD_LOOK, bottom: BOARD_BOTTOM,
    });
    this.ready = this.board.ready;
    this.scenery = new Scenery(state.map, this.board.surface, models);
    this.path = new PathLine(this.board.surface);
    this.effects = new CombatEffects(this.timeline);
    this.stage = { models, surface: this.board.surface, timeline: this.timeline, effects: this.effects };
    this.scene.add(this.board.mesh, this.scenery.group, this.path.group, this.effects.group);
    this.camera = new TacticalCamera(canvas, { extent: BOARD_EXTENT, inset, minDistance: 15, onClick });
    this.frameHome(state, home);
    this.camera.snap();
    this.sync(state);
  }

  /** Shows a state exactly, without motion. */
  sync(state: GameState) {
    const alive = new Set(state.pieces.map(({ id }) => id));
    for (const id of this.pieces.keys()) if (!alive.has(id)) this.remove(id);
    for (const piece of state.pieces) {
      (this.pieces.get(piece.id) ?? this.add(state, piece)).place(piece);
    }
    for (const [key, left] of Object.entries(state.deposits)) {
      const [q, r] = key.split(",").map(Number) as [number, number];
      this.scenery.setDepleted({ q, r }, left === 0);
    }
  }

  /**
   * Plays what happened, then settles on the resulting state. The camera goes to every action it
   * `follows`, and otherwise only to attacks: what else happens out of view takes no time.
   */
  async play({ events, snapshot: { state } }: TurnUpdate<GameState, GameEvent>, before: GameState, follows: boolean) {
    const known = (id: number) => state.pieces.find((piece) => piece.id === id) ?? before.pieces.find((piece) => piece.id === id)!;
    for (const event of events) await this.playEvent(event, state, known, follows);
    this.sync(state);
  }

  setOverlay(overlay: BoardOverlay) {
    this.board.setOverlay(overlay);
  }

  /** The way a piece would go, an attack it would make, or the way one of the opponent's came. */
  showPath(path: readonly Hex[] | undefined, kind: "move" | "attack" | "came" = "move") {
    this.path.show(path, { color: kind === "came" ? COLORS.foe : COLORS.path, isDashed: kind === "came", stopsShort: kind !== "move" });
  }

  /** The hex under the pointer: a piece's own if the pointer is on its model, otherwise the ground's. */
  pick({ clientX, clientY }: { clientX: number; clientY: number }, pieces: readonly Piece[]): Hex | undefined {
    const { left, top, width, height } = this.canvas.getBoundingClientRect();
    this.raycaster.setFromCamera(
      new THREE.Vector2(((clientX - left) / width) * 2 - 1, 1 - ((clientY - top) / height) * 2), this.camera.camera,
    );
    let best = this.board.pick(this.raycaster);
    for (const piece of pieces) {
      // A piece destroyed by the update now playing has already left the board.
      const view = this.pieces.get(piece.id);
      if (!view) continue;
      const [hit] = this.raycaster.intersectObject(view.hitbox, false);
      if (hit && (!best || hit.distance < best.distance)) best = { hex: { q: piece.q, r: piece.r }, distance: hit.distance };
    }
    return best?.hex;
  }

  /** Canvas position of a point in the world. */
  project(point: THREE.Vector3) {
    const { x, y, z } = point.clone().project(this.camera.camera);
    return { x: ((x + 1) / 2) * this.canvas.clientWidth, y: ((1 - y) / 2) * this.canvas.clientHeight, visible: z < 1 };
  }

  groundPoint(hex: Hex) {
    const { x, z } = hexToPlane(hex, HEX_SIZE);
    return new THREE.Vector3(x, this.board.surface.heightAt(hex), z);
  }

  /** Where a panel about a hex can stand to its left and right, clear of what is on it. */
  besidePoints(hex: Hex) {
    const middle = this.groundPoint(hex);
    const reach = new THREE.Vector3(HEX_SIZE, 0, 0);
    return [this.project(middle.clone().sub(reach)), this.project(middle.clone().add(reach))] as const;
  }

  labelPoint(id: number, target: THREE.Vector3) {
    return this.pieces.get(id)?.labelPoint(target);
  }

  focus(hex: Hex, distance?: number) {
    this.camera.focus(hexToPlane(hex, HEX_SIZE), distance);
  }

  /** Eases to a player's home base and the ground they expand to. */
  frameHome({ map }: GameState, owner: Owner) {
    const base = hexToPlane(map.bases[owner], HEX_SIZE);
    const expansion = hexToPlane(map.expansions[owner], HEX_SIZE);
    // A base stands at the edge of the board, so what matters lies towards the expansion.
    this.camera.frame(
      { x: THREE.MathUtils.lerp(base.x, expansion.x, 0.15), z: THREE.MathUtils.lerp(base.z, expansion.z, 0.15) },
      { x: 3.2 * HEX_SIZE, z: 4.2 * HEX_SIZE },
    );
  }

  /** `rate` speeds up what plays, not the camera. */
  update(seconds: number, rate: number) {
    this.camera.update(seconds);
    this.timeline.update(seconds * rate);
    for (const view of this.pieces.values()) view.update(seconds);
  }

  dispose() {
    this.scene.removeFromParent();
    this.camera.dispose();
    for (const id of [...this.pieces.keys()]) this.remove(id);
    this.effects.dispose();
    this.path.dispose();
    this.scenery.dispose();
    this.board.dispose();
  }

  private add(state: GameState, piece: Piece) {
    const view = new PieceView(piece, this.stage, state.map.bases[opponentOf(piece.owner)]);
    this.pieces.set(piece.id, view);
    this.scene.add(view.group);
    return view;
  }

  private remove(id: number) {
    this.pieces.get(id)?.dispose();
    this.pieces.delete(id);
  }

  isInView(hex: Hex) {
    const { x, y } = this.project(this.groundPoint(hex));
    const margin = 70;
    return x > margin && y > margin && x < this.canvas.clientWidth - margin && y < this.canvas.clientHeight - margin;
  }

  /** Whether an action at a hex can be seen, once the camera has gone there if it `follows`. */
  private async reveal(hex: Hex, follows: boolean) {
    if (this.isInView(hex)) return true;
    if (!follows) return false;
    this.focus(hex);
    await this.timeline.wait(0.35);
    return true;
  }

  private async playEvent(event: GameEvent, state: GameState, known: (id: number) => Piece, follows: boolean) {
    switch (event.type) {
      case "moved": {
        if (!(await this.reveal(event.path.at(-1)!, follows)) && !this.isInView(event.path[0]!)) return;
        await this.pieces.get(event.piece)?.walk(event.path);
        return;
      }
      case "merged": {
        if (!(await this.reveal(event.path.at(-1)!, follows)) && !this.isInView(event.path[0]!)) return;
        const from = this.pieces.get(event.piece);
        if (from) await this.pieces.get(event.into)?.join(from, event.path, event.count);
        if (!state.pieces.some(({ id }) => id === event.piece)) this.remove(event.piece);
        return;
      }
      case "attacked": {
        const [attacker, target] = [known(event.attacker), known(event.target)];
        await this.reveal(target, true);
        await this.exchange(attacker, target, event.hit);
        if (event.counter) await this.exchange(target, attacker, event.counter);
        return;
      }
      case "destroyed": {
        const view = this.pieces.get(event.piece);
        if (!view) return;
        const { radius } = FIGURES[known(event.piece).kind];
        void this.effects.impact(view.middle(), 0xff8a3c, radius * 1.4);
        void this.effects.dust(this.groundPoint(known(event.piece)), radius * 1.6);
        await view.settle();
        this.remove(event.piece);
        return;
      }
      case "built":
      case "trained": {
        const piece = known(event.piece);
        if (!(await this.reveal(piece, follows))) return;
        const site = this.groundPoint(piece);
        if (event.type === "built") {
          await this.pieces.get(event.by)?.turnTo(site);
          void this.effects.dust(site, 1);
        }
        await this.add(state, piece).appear();
        return;
      }
      case "reinforced":
        if (!(await this.reveal(known(event.piece), follows))) return;
        await this.pieces.get(event.piece)?.reinforce();
        return;
      case "mining": {
        if (!follows && !this.isInView(event.deposit)) return;
        const view = this.pieces.get(event.piece);
        await view?.turnTo(this.groundPoint(event.deposit));
        view?.setMining(event.deposit);
        return;
      }
      case "mined":
        this.onFloat(`+${event.amount}`, this.groundPoint(event.deposit).setY(1.6), "titanium");
        return;
      case "held": {
        const view = this.pieces.get(event.piece);
        if (view && event.repaired > 0) this.onFloat(`+${event.repaired}`, view.labelPoint(new THREE.Vector3()), "repair");
        return;
      }
      case "turn-started":
      case "won":
        return;
    }
  }

  /** One side's blow or volley, up to the moment it lands. */
  private async exchange(attacker: Piece, target: Piece, { damage, losses }: Hit) {
    const from = this.pieces.get(attacker.id);
    const to = this.pieces.get(target.id);
    if (!from || !to) return;
    const aim = to.middle();
    await from.turnTo(aim);
    const shot = SHOTS[attacker.kind];
    if (!shot) {
      await from.strike(aim);
      void this.effects.impact(aim, 0xfff0d0, 0.6);
    } else {
      const bodies = to.bodies();
      await from.fire(aim, shot.bolts, async (muzzle, index) => {
        const side = new THREE.Vector3(((index % 2) - 0.5) * 0.3, 0, ((index % 3) - 1) * 0.16);
        const at = (bodies[index % bodies.length] ?? aim).clone().add(side);
        await this.effects.shoot(muzzle, at, shot);
        void this.effects.impact(at, shot.color, shot.impact);
      });
    }
    this.onFloat(`−${damage}`, to.labelPoint(new THREE.Vector3()), "damage");
    to.lose(losses);
    await this.timeline.wait(0.18);
  }
}
