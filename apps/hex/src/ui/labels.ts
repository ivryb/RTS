import * as THREE from "three";
import { icon } from "@dune77/game-ui/icons";
import { isUnit, maxHpOf } from "../dune77/rules";
import type { GameState, Owner, Piece } from "../dune77/state";
import type { FloatTone, MatchView } from "../dune77/view/matchView";

interface Label {
  readonly element: HTMLElement;
  readonly count: HTMLElement;
  readonly fill: HTMLElement;
  readonly loss: HTMLElement;
  readonly hit: HTMLElement;
}

interface LabelModel {
  readonly state: GameState;
  /** The pieces the selected one can hit. */
  readonly targets: ReadonlySet<number>;
  readonly selected?: number;
  /** What the turn before cost each piece. */
  readonly damage: ReadonlyMap<number, number>;
}

interface Float {
  readonly element: HTMLElement;
  readonly at: THREE.Vector3;
}

/** Squad sizes and health above the pieces, and numbers that rise from hits. */
export class PieceLabels {
  private readonly labels = new Map<number, Label>();
  private readonly floats = new Set<Float>();
  private readonly point = new THREE.Vector3();

  constructor(private readonly container: HTMLElement, private readonly sideOf: (owner: Owner) => string) {}

  render({ state, targets, selected, damage }: LabelModel) {
    const alive = new Set(state.pieces.map(({ id }) => id));
    for (const [id, { element }] of this.labels) {
      if (alive.has(id)) continue;
      element.remove();
      this.labels.delete(id);
    }
    for (const piece of state.pieces) {
      const { element, count, fill, loss, hit } = this.labels.get(piece.id) ?? this.create(piece);
      const share = `${(piece.hp / maxHpOf(piece)) * 100}%`;
      count.textContent = isUnit(piece) ? String(piece.count) : "";
      hit.textContent = damage.has(piece.id) ? `−${damage.get(piece.id)}` : "";
      fill.style.width = share;
      loss.style.width = share;
      element.classList.toggle("is-hurt", piece.hp < maxHpOf(piece));
      element.classList.toggle("is-target", targets.has(piece.id));
      element.classList.toggle("is-selected", piece.id === selected);
    }
  }

  float(text: string, at: THREE.Vector3, tone: FloatTone) {
    const element = document.createElement("span");
    element.className = `float float-${tone}`;
    element.innerHTML = `<b>${text}</b>`;
    this.container.append(element);
    const float = { element, at };
    this.floats.add(float);
    element.firstElementChild!.addEventListener("animationend", () => {
      element.remove();
      this.floats.delete(float);
    });
  }

  /** Follows the camera; runs every frame. */
  update(view: MatchView) {
    for (const [id, { element }] of this.labels) {
      const point = view.labelPoint(id, this.point);
      element.hidden = !point;
      if (point) this.position(element, view, point);
    }
    for (const { element, at } of this.floats) this.position(element, view, at);
  }

  private position(element: HTMLElement, view: MatchView, point: THREE.Vector3) {
    const { x, y } = view.project(point);
    element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  private create(piece: Piece): Label {
    const element = document.createElement("div");
    element.className = `piece-label${isUnit(piece) ? "" : " is-building"}`;
    element.dataset.side = this.sideOf(piece.owner);
    element.innerHTML = `<div class="tag">${icon("attack")}<b class="count"></b><span class="health"><i class="loss"></i><i class="fill"></i></span><span class="hit"></span></div>`;
    this.container.append(element);
    const part = (name: string) => element.querySelector<HTMLElement>(name)!;
    const label = { element, count: part(".count"), fill: part(".fill"), loss: part(".loss"), hit: part(".hit") };
    this.labels.set(piece.id, label);
    return label;
  }
}
