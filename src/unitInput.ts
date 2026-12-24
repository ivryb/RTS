import * as THREE from "three";
import { sound } from "./audio";
import { BUILDING_CATALOG } from "./buildingCatalog";
import type { MapCamera } from "./camera";
import { healthMeter, hudIcon } from "./hudIcons";
import {
  TRAIN_HOTKEYS,
  UNIT_ACTIONS,
  type ActionTargetMode,
  type UnitActionId,
} from "./unitActions";
import type { UnitSystem } from "./unitSystem";
import { POSITION_SCALE, type BuildingKind } from "./sim/units";
import { BUILDING_DEFINITIONS } from "./sim/construction";
import { TRAINING_SECONDS, type TrainingBlocker } from "./sim/production";
import { UNIT_DEFINITIONS } from "./sim/unitDefinitions";
import { UNIT_CATALOG, type UnitKind } from "./unitCatalog";

type TargetMode = ActionTargetMode | "rally";
type AttackTargetMode = Exclude<ActionTargetMode, "move">;
type GroundPoint = { x: number; z: number };
/** What one finger dragging over the map does. */
type TouchDrag = "pan" | "box-select";
const DEFAULT_TOUCH_DRAG: TouchDrag = "pan";

const DOUBLE_PRESS_MS = 350;
const NOTICE_MS = 2_500;
const UNSEEN_SITE = "Out of sight: send a unit closer first";
/** How far a press may wander and still count as a click; a fingertip rolls more than a mouse. */
const CLICK_SLOP = { mouse: 5, touch: 12 };

interface ScreenBox { left: number; right: number; top: number; bottom: number }

type AttackCommander = Pick<UnitSystem, "attackSelected" | "attackMoveSelected" | "attackGroundSelected">;

/**
 * Attack on an enemy goes for that enemy, with Behemoths shelling the ground it stands on. Attack on
 * the ground is an attack-move. Attack ground shells the spot itself, whatever stands there.
 */
export function resolveAttackTarget(
  system: AttackCommander,
  mode: AttackTargetMode,
  targetId?: string,
  point?: GroundPoint,
  queue?: boolean,
) {
  if (mode === "attack" && targetId) {
    const attacked = system.attackSelected(targetId, queue);
    const shelled = point ? system.attackGroundSelected(point.x, point.z, queue) : false;
    return attacked || shelled;
  }
  if (!point) return false;
  return mode === "attack"
    ? system.attackMoveSelected(point.x, point.z, queue)
    : system.attackGroundSelected(point.x, point.z, queue);
}

/** Tells the player what a unit or building waits for. */
const titaniumShortfall = (name: string, cost: number, titanium: number) =>
  `${name} needs ${(cost - titanium).toLocaleString()} more Titanium`;

export const formatAttackDamage = (damage: number) => `Attack ${damage}`;

export const selectableEntityId = (picked?: THREE.Object3D) => {
  let object = picked;
  while (object && !object.userData.buildingId && !object.userData.unitId && !object.userData.resourceId) {
    object = object.parent ?? undefined;
  }
  const candidate: unknown = object?.userData.buildingId ?? object?.userData.unitId ?? object?.userData.resourceId;
  return typeof candidate === "string" ? candidate : undefined;
};

/** Visible geometry wins over generous click helpers belonging to nearby entities. */
export const pickSurface = (hits: readonly THREE.Intersection[]) => {
  let fallback: THREE.Intersection | undefined;
  for (const hit of hits) {
    let object: THREE.Object3D | null = hit.object;
    let hidden = false;
    while (object) {
      if (!object.visible || object.userData.selectionOverlay) hidden = true;
      object = object.parent;
    }
    if (hidden) continue;
    if (hit.object.userData.selectionProxy) {
      fallback ??= hit;
      continue;
    }
    // A scaffold is drawn by one mesh shared by every site, so each site answers its own clicks.
    if (hit.object.userData.pickSurface) return hit;
    if (!(hit.object instanceof THREE.Mesh)) continue;
    const material = Array.isArray(hit.object.material)
      ? hit.object.material[hit.face?.materialIndex ?? 0]
      : hit.object.material;
    if (material?.visible && material.opacity > 0) return hit;
  }
  return fallback;
};

export class UnitInput {
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly worldPosition = new THREE.Vector3();
  private readonly roster: HTMLElement;
  private readonly status: HTMLElement;
  private readonly actionGrid: HTMLElement;
  private readonly buttons: Record<UnitActionId, HTMLButtonElement>;
  private readonly buildKindButtons: Record<BuildingKind, HTMLButtonElement>;
  private readonly trainButtons: Record<UnitKind, HTMLButtonElement>;
  private readonly rallyButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly deselectButton: HTMLButtonElement;
  private readonly productionQueue: HTMLElement;
  private world?: THREE.Group;
  private pointerId?: number;
  private targetMode?: TargetMode;
  private placementKind?: BuildingKind;
  private buildMenuOpen = false;
  private buildPending = false;
  /** The building would stand on ground the player does not see. */
  private placementUnseen = false;
  /** Shift keeps the armed order for the next click, so letting go of it puts the order away. */
  private armedByShift = false;
  private pointerInside = false;
  /** What the view centred on when the aim was last drawn. */
  private readonly aimedFrom = new THREE.Vector3();
  private lastPointerX = 0;
  private lastPointerY = 0;
  private downX = 0;
  private downY = 0;
  private dragged = false;
  private touchDrag = DEFAULT_TOUCH_DRAG;
  private touching = false;
  private lastClick?: { id: string; time: number };
  private lastGroupPress?: { group: string; time: number };
  /** Entity ids by the digit key that recalls them. */
  private readonly controlGroups = new Map<string, readonly string[]>();
  private rosterSignature = "";
  private productionQueueSignature = "";
  private productionQueueSlots: { button: HTMLButtonElement; label: HTMLSpanElement }[] = [];
  private renderedHudState = "";
  /** Why the last order was refused; it takes the status line for a moment. */
  private notice?: { text: string; until: number; aboutTitanium: boolean };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly view: MapCamera,
    private readonly panel: HTMLElement,
    private readonly selectionBox: HTMLElement,
    private readonly boxSelectButton: HTMLButtonElement,
  ) {
    view.oneFingerPans = () => this.touchDrag === "pan" && !this.aiming;
    this.setTouchDrag(DEFAULT_TOUCH_DRAG);
    boxSelectButton.prepend(hudIcon("box-select"));
    boxSelectButton.addEventListener("click", () =>
      this.setTouchDrag(this.touchDrag === "pan" ? "box-select" : "pan"));
    this.roster = panel.querySelector("#unit-roster")!;
    this.status = panel.querySelector("#unit-status")!;
    this.actionGrid = panel.querySelector(".action-grid")!;
    this.productionQueue = panel.querySelector("#production-queue")!;
    this.buttons = {
      move: panel.querySelector('[data-action="move"]')!,
      stop: panel.querySelector('[data-action="stop"]')!,
      attack: panel.querySelector('[data-action="attack"]')!,
      "attack-ground": panel.querySelector('[data-action="attack-ground"]')!,
      build: panel.querySelector('[data-action="build"]')!,
    };
    this.buildKindButtons = {
      turret: panel.querySelector('[data-build-kind="turret"]')!,
      "command-center": panel.querySelector('[data-build-kind="command-center"]')!,
    };
    this.trainButtons = {
      "scout-drone": panel.querySelector('[data-train-kind="scout-drone"]')!,
      ghostrunner: panel.querySelector('[data-train-kind="ghostrunner"]')!,
      hornet: panel.querySelector('[data-train-kind="hornet"]')!,
      behemoth: panel.querySelector('[data-train-kind="behemoth"]')!,
    };
    this.rallyButton = panel.querySelector("[data-set-rally]")!;
    this.rallyButton.prepend(hudIcon("rally"));
    this.rallyButton.title = "Set rally point · Right-click the ground, or Titanium to mine it";
    this.cancelButton = panel.querySelector("[data-cancel]")!;
    this.cancelButton.prepend(hudIcon("cancel"));
    this.cancelButton.addEventListener("click", () => this.cancelOrder());
    this.deselectButton = panel.querySelector("[data-deselect]")!;
    this.deselectButton.prepend(hudIcon("cancel"));
    this.deselectButton.addEventListener("click", () => this.deselect());
    for (let index = 0; index < 12; index++) {
      const slot = document.createElement("span");
      slot.className = "action-slot";
      slot.setAttribute("aria-hidden", "true");
      slot.style.gridArea = `${Math.floor(index / 4) + 1} / ${index % 4 + 1}`;
      this.actionGrid.prepend(slot);
    }
    for (const [id, action] of Object.entries(UNIT_ACTIONS) as [UnitActionId, typeof UNIT_ACTIONS[UnitActionId]][]) {
      this.buttons[id].prepend(hudIcon(id));
      this.buttons[id].title = `${this.buttons[id].querySelector("span")?.textContent} · ${action.hotkey.replace("Key", "")}`;
      this.buttons[id].addEventListener("click", () => {
        if (id === "stop") this.stopSelected();
        else if (id === "build") this.toggleBuildMenu();
        else this.setTargetMode(action.target);
      });
    }
    for (const [kind, button] of Object.entries(this.buildKindButtons) as [
      BuildingKind,
      HTMLButtonElement,
    ][]) {
      const portrait = document.createElement("img");
      portrait.src = BUILDING_CATALOG[kind].portrait;
      portrait.alt = "";
      portrait.className = "command-portrait";
      button.prepend(portrait);
      const { titaniumCost } = BUILDING_DEFINITIONS[kind];
      button.querySelector("b")!.textContent = `${titaniumCost} Ti`;
      button.title = `Build ${BUILDING_CATALOG[kind].name} · ${button.querySelector("kbd")?.textContent} · ${titaniumCost} Titanium`;
      button.addEventListener("click", () => this.setPlacementKind(kind));
    }
    for (const [kind, button] of Object.entries(this.trainButtons) as [
      UnitKind,
      HTMLButtonElement,
    ][]) {
      const portrait = document.createElement("img");
      portrait.src = UNIT_CATALOG[kind].portrait;
      portrait.alt = "";
      portrait.className = "command-portrait";
      button.prepend(portrait);
      const key = document.createElement("kbd");
      key.textContent = TRAIN_HOTKEYS[kind].replace("Key", "");
      button.append(key);
      const { titaniumCost } = UNIT_DEFINITIONS[kind];
      button.querySelector("b")!.textContent = `${titaniumCost} Ti`;
      button.title = `Train ${UNIT_CATALOG[kind].name} · ${key.textContent} · ${titaniumCost} Titanium · ${TRAINING_SECONDS[kind]} seconds`;
      const duration = button.querySelector("small");
      if (duration) duration.textContent = `${TRAINING_SECONDS[kind]}s`;
      button.addEventListener("click", () => this.train(kind));
    }
    this.rallyButton.addEventListener("click", () => this.setTargetMode("rally"));
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerenter", this.onPointerEnter);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.cancelSelection);
    canvas.addEventListener("contextmenu", this.onContextMenu);
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("keyup", this.onKeyUp, true);
  }

  setWorld(world: THREE.Group) {
    this.unitSystem()?.select();
    this.world = world;
    this.controlGroups.clear();
    this.cancelOrder();
    this.panel.hidden = true;
    this.rosterSignature = "";
    this.renderedHudState = "";
  }

  update() {
    const system = this.unitSystem();
    // The ground slides under a pointer that rests at the screen's edge.
    if (this.aiming && !this.aimedFrom.equals(this.view.focusPoint)) {
      this.aimedFrom.copy(this.view.focusPoint);
      this.showAttackGroundPreview();
      this.showConstructionPreview();
    }
    if (this.notice && performance.now() >= this.notice.until) this.notice = undefined;
    const hudState = [
      system?.hudRevision ?? 0,
      system?.titanium ?? 0,
      this.notice?.text ?? "",
      this.targetMode ?? "",
      this.placementKind ?? "",
      Number(this.buildMenuOpen),
      Number(this.buildPending),
      Number(this.placementUnseen),
      system?.matchResult?.resolvedTick ?? "",
    ].join(":");
    if (hudState === this.renderedHudState) return;
    this.renderedHudState = hudState;
    if (system?.matchResult) {
      this.cancelOrder();
      this.cancelSelection();
      this.panel.hidden = true;
      return;
    }
    const units = system?.selectedUnits() ?? [];
    const groups = system?.selectedGroups() ?? [];
    const commandable = system?.selectedCommandableUnits() ?? [];
    const buildings = system?.selectedBuildings() ?? [];
    const deposits = system?.selectedDeposits() ?? [];
    this.panel.hidden = units.length === 0 && buildings.length === 0 && deposits.length === 0;
    if (!units.length && !buildings.length && !deposits.length) return;

    const signature = JSON.stringify([...groups.map((group) => [
      group.kind,
      group.count,
      group.health,
      group.maxHealth,
      group.speed,
      group.attackDamage,
      group.attackMinRange,
      group.attackRange,
      group.cargoTitanium,
      group.cargoCapacity,
    ]), ...buildings.map((building) => [
      building.id,
      building.kind,
      building.friendly,
      building.lifecycle,
      building.constructionProgress,
      building.working,
      building.health,
      building.maxHealth,
      building.productionQueue,
      building.rallyPoint,
    ]), ...deposits.map(deposit => [deposit.id, deposit.amount])]);
    if (signature !== this.rosterSignature) {
      const unitCards = groups.map((group) => {
        const card = document.createElement("article");
        card.className = "unit-card";
        const portrait = document.createElement("div");
        portrait.className = "unit-portrait";
        const image = document.createElement("img");
        image.src = group.portrait;
        image.alt = group.name;
        portrait.append(image);
        if (group.count > 1) {
          const count = document.createElement("strong");
          count.className = "unit-count";
          count.textContent = `×${group.count}`;
          portrait.append(count);
        }
        const details = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = group.name;
        const health = document.createElement("span");
        health.textContent = `Health ${group.health} / ${group.maxHealth}`;
        const speed = document.createElement("span");
        speed.textContent = `Speed ${group.speed.toFixed(2)}`;
        details.append(name, health, healthMeter(group.health, group.maxHealth), speed);
        if (group.cargoCapacity) {
          const cargo = document.createElement("span");
          cargo.className = "cargo-count";
          cargo.textContent = `Titanium carried ${group.cargoTitanium} / ${group.cargoCapacity}`;
          details.append(cargo);
        }
        if (group.attackDamage) {
          const attackDamage = document.createElement("span");
          attackDamage.textContent = formatAttackDamage(group.attackDamage);
          details.append(attackDamage);
        }
        if (group.attackRange) {
          const formatRange = (value: number) => Number.isInteger(value)
            ? String(value)
            : value.toFixed(1);
          const attackRange = document.createElement("span");
          attackRange.textContent = `Attack range ${group.attackMinRange
            ? `${formatRange(group.attackMinRange)}–`
            : ""}${formatRange(group.attackRange)}`;
          details.append(attackRange);
        }
        card.append(portrait, details);
        return card;
      });
      const buildingCards = buildings.map((building) => {
        const card = document.createElement("article");
        card.className = "unit-card building-card";
        const emblem = document.createElement("div");
        emblem.className = "unit-portrait";
        const image = document.createElement("img");
        image.src = BUILDING_CATALOG[building.kind].portrait;
        image.alt = building.name;
        emblem.append(image);
        const details = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = building.name;
        const health = document.createElement("span");
        health.textContent = `Health ${building.health} / ${building.maxHealth}`;
        const allegiance = document.createElement("span");
        allegiance.textContent = building.friendly ? "Friendly building" : "Enemy building";
        details.append(name, health, healthMeter(building.health, building.maxHealth));
        if (!building.friendly) details.append(allegiance);
        if (building.lifecycle === "active" && building.weapon) {
          const attackDamage = document.createElement("span");
          attackDamage.textContent = formatAttackDamage(building.weapon.damage);
          details.append(attackDamage);
          const attackRange = document.createElement("span");
          attackRange.textContent = `Attack range ${building.weapon.range / POSITION_SCALE}`;
          details.append(attackRange);
        }
        if (building.lifecycle === "constructing") {
          const progress = document.createElement("span");
          progress.textContent = `Construction ${Math.round(building.constructionProgress * 100)}% · ${
            building.working ? "working" : "paused"
          }`;
          details.append(progress);
        }
        card.append(emblem, details);
        return card;
      });
      const depositCards = deposits.map(deposit => {
        const card = document.createElement("article");
        card.className = "unit-card resource-card";
        const emblem = document.createElement("div");
        emblem.className = "resource-emblem";
        emblem.textContent = "Ti";
        emblem.setAttribute("aria-hidden", "true");
        const details = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = "Titanium deposit";
        const amount = document.createElement("span");
        amount.textContent = `${deposit.amount.toLocaleString()} remaining`;
        const hint = document.createElement("span");
        hint.textContent = deposit.amount > 0 ? "Scout Drones carry ore to a Command Center" : "Deposit exhausted";
        details.append(name, amount, hint);
        card.append(emblem, details);
        return card;
      });
      this.roster.replaceChildren(...unitCards, ...buildingCards, ...depositCards);
      this.rosterSignature = signature;
    }

    const attacks = new Set(commandable.map((unit) => UNIT_CATALOG[unit.kind].attack));
    const commandCenter = system?.selectedCommandCenter();
    if (this.targetMode && (this.targetMode === "rally" ? !commandCenter : !commandable.length)) {
      this.setTargetMode();
    }
    this.buttons.attack.hidden = !attacks.has("direct") && !attacks.has("ground");
    this.buttons["attack-ground"].hidden = !attacks.has("ground");
    this.buttons.move.hidden = commandable.length === 0;
    this.buttons.stop.hidden = commandable.length === 0;
    const hasScout = system?.canSelectedBuild() ?? false;
    if (!hasScout && (this.placementKind || this.buildMenuOpen)) this.cancelBuild();
    this.buttons.build.hidden = !hasScout;
    this.buttons.build.setAttribute("aria-pressed", String(this.buildMenuOpen));
    for (const [kind, button] of Object.entries(this.buildKindButtons) as [BuildingKind, HTMLButtonElement][]) {
      button.hidden = !hasScout || !this.buildMenuOpen;
      this.setBlocked(button, this.canAfford(kind) ? undefined : "titanium");
    }
    for (const [kind, button] of Object.entries(this.trainButtons) as [
      UnitKind,
      HTMLButtonElement,
    ][]) {
      button.hidden = !commandCenter;
      this.setBlocked(button, system?.trainingBlockerSelected(kind));
    }
    this.rallyButton.hidden = !commandCenter;
    this.rallyButton.setAttribute("aria-pressed", String(this.targetMode === "rally"));
    this.cancelButton.hidden = !this.aiming && !this.buildMenuOpen;
    this.deselectButton.hidden = !this.cancelButton.hidden;
    this.productionQueue.hidden = !commandCenter?.productionQueue?.length;
    if (commandCenter) {
      const queue = commandCenter.productionQueue ?? [];
      const queueSignature = `${commandCenter.id}:${queue.map((item) => item.id).join(",")}`;
      // Rebuild slot buttons only when queued items change, so progress ticks never drop an active click/tap.
      if (queueSignature !== this.productionQueueSignature) {
        this.productionQueueSlots = queue.map((item) => {
          const button = document.createElement("button");
          button.className = "production-slot";
          const image = document.createElement("img");
          image.src = UNIT_CATALOG[item.kind].portrait;
          image.alt = "";
          const label = document.createElement("span");
          button.append(image, label);
          button.setAttribute("aria-label", `Cancel ${UNIT_CATALOG[item.kind].name}`);
          button.addEventListener("click", () => {
            this.unitSystem()?.cancelTrainingSelected(item.id);
            this.update();
          });
          return { button, label };
        });
        this.productionQueue.replaceChildren(...this.productionQueueSlots.map(({ button }) => button));
        this.productionQueueSignature = queueSignature;
      }
      queue.forEach((item, index) => {
        const slot = this.productionQueueSlots[index];
        if (!slot) return;
        const progress = Math.round(item.progressTicks / item.totalTicks * 100);
        const waitingForExit = index === 0 && item.progressTicks === item.totalTicks;
        slot.button.style.setProperty("--progress", `${progress}%`);
        slot.label.textContent = waitingForExit ? "Exit" : index === 0 ? `${progress}%` : String(index + 1);
        slot.button.title = `${UNIT_CATALOG[item.kind].name} · ${waitingForExit ? "Waiting for exit" : `${progress}%`} · Click to cancel`;
      });
    } else if (this.productionQueueSignature) {
      this.productionQueue.replaceChildren();
      this.productionQueueSlots = [];
      this.productionQueueSignature = "";
    }
    this.actionGrid.hidden = !commandable.length && !commandCenter;
    const attacking = units.filter((unit) => unit.attacking).length;
    const moving = units.filter((unit) => unit.moving).length;
    const advancing = units.filter((unit) => unit.moving && unit.attackMoveTarget && unit.order === "attack-move").length;
    const constructing = units.filter((unit) => unit.order === "build" && !unit.moving).length;
    const harvestActivities: [number, string][] = [
      [units.filter(unit => unit.harvest?.phase === "extracting").length, "mining"],
      [units.filter(unit => unit.harvest?.phase === "to-dropoff").length, "returning titanium"],
      [units.filter(unit => unit.harvest?.phase === "to-deposit").length, "approaching ore"],
      [units.filter(unit => unit.harvest?.phase === "waiting-dropoff").length, "awaiting a reachable Command Center"],
      [units.filter(unit => unit.harvest?.phase === "waiting-deposit").length, "waiting for access to ore"],
    ];
    const harvestStatus = harvestActivities.filter(([count]) => count > 0)
      .map(([count, activity]) => `${count} ${activity}`).join(" · ");
    const activity = this.buildPending
      ? "Submitting construction order"
      : this.placementKind
      ? this.placementUnseen
        ? UNSEEN_SITE
        : `Place ${this.placementKind === "turret" ? "Turret" : "Command Center"}`
      : this.targetMode
      ? this.targetMode === "move"
        ? "Choose a destination"
        : this.targetMode === "rally"
          ? "Choose ground, or Titanium to mine"
          : this.targetMode === "attack"
            ? "Choose an enemy or a destination"
            : "Choose ground to shell"
      : units.length && !commandable.length
        ? "Enemy units"
      : attacking || advancing
        ? [attacking && `${attacking} attacking`, advancing && `${advancing} advancing`].filter(Boolean).join(" · ")
        : harvestStatus
          ? harvestStatus
        : moving
          ? `${moving} moving`
          : constructing
            ? `${constructing} constructing`
          : "";
    this.status.textContent = this.notice?.text
      ?? [activity, this.selectedControlGroup()].filter(Boolean).join(" · ");
    this.status.classList.toggle("is-notice", Boolean(this.notice));
    this.status.classList.toggle("is-shortfall", Boolean(this.notice?.aboutTitanium));
    // Status changes must not resize the selection panel when orders start or finish.
    this.status.hidden = false;
  }

  /** Clears the selection; an armed order goes with it. */
  deselect() {
    this.cancelOrder();
    this.unitSystem()?.select();
    this.update();
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLElement
      && event.target.closest("input, select, textarea, dialog")) return;
    if (this.matchResolved()) return;
    const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
    if (digit && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (event.repeat) return;
      if (event.ctrlKey) this.assignControlGroup(digit);
      else this.recallControlGroup(digit, event.timeStamp);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Escape reaches the page only when there is no order to cancel; the page closes its menus first.
    if (event.code === "Escape" && (this.aiming || this.buildMenuOpen)) {
      event.stopPropagation();
      this.cancelOrder();
      return;
    }
    const trained = (Object.keys(TRAIN_HOTKEYS) as UnitKind[]).find((kind) => TRAIN_HOTKEYS[kind] === event.code);
    if (trained && this.unitSystem()?.selectedCommandCenter()) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) this.train(trained);
      return;
    }
    const system = this.unitSystem();
    if (!system?.selectedCommandableUnits().length) return;
    const unitAction = Object.values(UNIT_ACTIONS)
      .some((action) => action.hotkey === event.code);
    const buildChoice = this.buildMenuOpen && (event.code === "KeyT" || event.code === "KeyC");
    if (!unitAction && !buildChoice) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (event.code === UNIT_ACTIONS.stop.hotkey) this.stopSelected();
    if (event.code === UNIT_ACTIONS.move.hotkey) this.setTargetMode("move");
    if (event.code === UNIT_ACTIONS.build.hotkey
      && system.canSelectedBuild()) {
      this.toggleBuildMenu();
    }
    if (this.buildMenuOpen && event.code === "KeyT") this.setPlacementKind("turret");
    if (this.buildMenuOpen && event.code === "KeyC") this.setPlacementKind("command-center");
    const attacks = new Set(system.selectedCommandableUnits().map((unit) => UNIT_CATALOG[unit.kind].attack));
    if (event.code === UNIT_ACTIONS.attack.hotkey && (attacks.has("direct") || attacks.has("ground"))) {
      this.setTargetMode("attack");
    }
    if (event.code === UNIT_ACTIONS["attack-ground"].hotkey && attacks.has("ground")) {
      this.setTargetMode("attack-ground");
    }
  };

  private onKeyUp = (event: KeyboardEvent) => {
    if (event.key !== "Shift" || !this.armedByShift) return;
    this.cancelOrder();
    this.update();
  };

  private onPointerDown = (event: PointerEvent) => {
    if (this.matchResolved()) return;
    this.touching = event.pointerType === "touch";
    if (this.touching && this.view.multiTouch) {
      // A second finger turns the gesture into a pan or a pinch, so the first is no longer an order.
      this.cancelSelection();
      this.onPointerLeave();
      return;
    }
    this.rememberPointer(event);
    // On a Mac, Ctrl with a click is a right click and also opens the context menu.
    if (event.button !== 0 || event.ctrlKey) return;
    this.pointerId = event.pointerId;
    this.downX = event.clientX;
    this.downY = event.clientY;
    this.dragged = false;
    this.canvas.setPointerCapture(event.pointerId);
    this.showAttackGroundPreview();
    this.showConstructionPreview();
  };

  private onPointerEnter = (event: PointerEvent) => {
    if (this.matchResolved()) return;
    this.rememberPointer(event);
    this.showAttackGroundPreview();
    this.showConstructionPreview();
  };

  private onPointerMove = (event: PointerEvent) => {
    if (this.matchResolved() || event.pointerType === "touch" && event.pointerId !== this.pointerId) return;
    this.rememberPointer(event);
    if (this.aiming) {
      this.showAttackGroundPreview();
      this.showConstructionPreview();
      return;
    }
    if (event.pointerId !== this.pointerId) return;
    this.dragged ||= Math.hypot(event.clientX - this.downX, event.clientY - this.downY)
      > CLICK_SLOP[this.touching ? "touch" : "mouse"];
    if (this.dragged && !this.dragPans) this.showSelectionBox(this.dragBox(event));
  };

  private onPointerLeave = () => {
    this.pointerInside = false;
    this.unitSystem()?.hideAttackGroundPreview();
    this.unitSystem()?.hideConstructionPreview();
  };

  private onPointerUp = (event: PointerEvent) => {
    if (this.matchResolved()) {
      this.cancelSelection();
      return;
    }
    if (event.pointerId !== this.pointerId) return;
    if (event.button !== 0) {
      this.cancelSelection();
      return;
    }
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
    const dragged = this.dragged;
    this.cancelSelection();
    if (this.targetMode) this.issueTarget(event);
    else if (this.placementKind) this.issueConstruction(event);
    else if (!dragged) this.click(event);
    else if (!this.dragPans) this.boxSelect(event);
  };

  private boxSelect(event: PointerEvent) {
    const system = this.unitSystem();
    if (!system) return;
    this.select(this.unitsInBox(system, this.dragBox(event)), event.shiftKey ? "add" : "replace");
  }

  private click(event: PointerEvent) {
    const system = this.unitSystem();
    if (!system) return;
    const { clientX, clientY } = event;
    const id = selectableEntityId(this.pick(system.selectables, clientX, clientY)?.object);
    const again = id !== undefined && id === this.lastClick?.id
      && event.timeStamp - this.lastClick.time < DOUBLE_PRESS_MS;
    this.lastClick = id === undefined ? undefined : { id, time: event.timeStamp };
    if (again && this.selectKindOnScreen(system, id, event.shiftKey)) return;
    // A finger has no right button: with units selected, tapping gives the order a right click would.
    if (this.touching && system.selectedCommandableUnits().length
      && (id === undefined ? this.moveTo(event) : this.orderOn(id, event))) {
      this.update();
      return;
    }
    this.select(id === undefined ? [] : [id], event.shiftKey ? "toggle" : "replace");
  }

  private select(ids: readonly string[], mode: "replace" | "add" | "toggle" = "replace") {
    const system = this.unitSystem();
    if (system?.select(ids, mode)) {
      sound.play("select");
      sound.answer("select", system.selectedCommandableUnits().map(({ kind }) => kind));
    }
    this.update();
  }

  /** Selects every friendly unit of this one's kind in view. */
  private selectKindOnScreen(system: UnitSystem, id: string, add: boolean) {
    if (!system.isFriendly(id)) return false;
    const { left, right, top, bottom } = this.canvas.getBoundingClientRect();
    const ids = system.unitsLike(id, this.unitsInBox(system, { left, right, top, bottom }));
    if (!ids.length) return false;
    this.select(ids, add ? "add" : "replace");
    return true;
  }

  private onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    // Android opens a context menu after a long press, which is no order.
    if (this.matchResolved() || this.touching) return;
    this.cancelOrder();
    const system = this.unitSystem();
    if (!system) return;
    const { clientX, clientY } = event;
    if (system.selectedCommandCenter()) {
      const point = this.destination(system, clientX, clientY);
      if (point) system.setRallyPointSelected(point.x, point.z);
    } else if (system.selectedCommandableUnits().length) {
      const id = selectableEntityId(this.pick(system.selectables, clientX, clientY)?.object);
      if (!this.orderOn(id, event)) this.moveTo(event);
    }
    this.update();
  };

  /** Resumes, gathers or attacks, whichever the thing under the pointer calls for. */
  private orderOn(id: string | undefined, { clientX, clientY, shiftKey }: MouseEvent) {
    const system = this.unitSystem();
    if (!system) return false;
    if (id && (system.resumeConstructionSelected(id, shiftKey) || system.gatherSelected(id, shiftKey))) return true;
    const target = this.pickAttackTarget(system, clientX, clientY);
    // A tapped friendly unit is selected, even when an enemy stands behind it.
    if (!target || this.touching && target.id !== id) return false;
    return resolveAttackTarget(system, "attack", target.id, this.groundPoint(clientX, clientY), shiftKey);
  }

  private moveTo({ clientX, clientY, shiftKey }: MouseEvent) {
    const system = this.unitSystem();
    const point = system && this.destination(system, clientX, clientY);
    return Boolean(point && system.moveSelected(point.x, point.z, shiftKey));
  }

  /** Where an order to go somewhere points: at the ore under the pointer, or else at the ground there. */
  private destination(system: UnitSystem, clientX: number, clientY: number): GroundPoint | undefined {
    const id = selectableEntityId(this.pick(system.selectables, clientX, clientY)?.object);
    return id && system.depositCentre(id) || this.groundPoint(clientX, clientY);
  }

  /** Gives the order a right click on this point of the map would, without a view of what stands there. */
  orderAt({ x, z }: GroundPoint, queue: boolean) {
    if (this.matchResolved()) return;
    this.cancelOrder();
    const system = this.unitSystem();
    if (!system) return;
    const deposit = system.depositAt(x, z);
    if (system.selectedCommandCenter()) system.setRallyPointSelected(x, z);
    else if (!deposit || !system.gatherSelected(deposit.id, queue)) system.moveSelected(x, z, queue);
    this.update();
  }

  /**
   * Gives the armed order at this point of the map; false when no order waits for a target. An order
   * to go somewhere leads to `destination`, the ore the click meant, and shells to the point itself.
   */
  issueAt(point: GroundPoint, destination: GroundPoint, queue: boolean) {
    if (this.matchResolved() || !this.targetMode) return false;
    this.issue(this.targetMode, queue, this.targetMode === "attack-ground" ? point : destination);
    return true;
  }

  private train(kind: UnitKind) {
    const system = this.unitSystem();
    const blocker = system?.trainingBlockerSelected(kind);
    if (system && blocker) {
      const { name } = UNIT_CATALOG[kind];
      const reasons: Record<TrainingBlocker, string> = {
        "queue-full": "The training queue is full",
        titanium: titaniumShortfall(name, UNIT_DEFINITIONS[kind].titaniumCost, system.titanium),
      };
      this.showNotice(reasons[blocker], blocker === "titanium");
    } else system?.trainSelected(kind);
    this.update();
  }

  private canAfford(kind: BuildingKind) {
    return (this.unitSystem()?.titanium ?? 0) >= BUILDING_DEFINITIONS[kind].titaniumCost;
  }

  /** Dims a button but leaves it clickable, because pressing it says what is missing. */
  private setBlocked(button: HTMLButtonElement, blocker?: TrainingBlocker) {
    button.setAttribute("aria-disabled", String(Boolean(blocker)));
    button.classList.toggle("is-unaffordable", blocker === "titanium");
  }

  /** With `aboutTitanium` the stockpile turns red too. */
  private showNotice(text: string, aboutTitanium = false) {
    this.notice = { text, until: performance.now() + NOTICE_MS, aboutTitanium };
    sound.play("denied");
  }

  private showBuildingShortfall(kind: BuildingKind) {
    this.showNotice(titaniumShortfall(
      BUILDING_CATALOG[kind].name, BUILDING_DEFINITIONS[kind].titaniumCost, this.unitSystem()?.titanium ?? 0,
    ), true);
  }

  private assignControlGroup(digit: string) {
    const ids = this.unitSystem()?.selectedFriendlyIds() ?? [];
    if (ids.length) this.controlGroups.set(digit, ids);
    this.renderedHudState = "";
  }

  private recallControlGroup(digit: string, time: number) {
    const system = this.unitSystem();
    const ids = this.controlGroups.get(digit);
    if (!system || !ids) return;
    this.cancelOrder();
    // A group whose members all died keeps the current selection.
    const center = system.centerOf(ids);
    if (!center) return;
    this.select(ids);
    if (this.lastGroupPress?.group === digit && time - this.lastGroupPress.time < DOUBLE_PRESS_MS) {
      this.view.panTo(center);
    }
    this.lastGroupPress = { group: digit, time };
  }

  private selectedControlGroup() {
    const selected = new Set(this.unitSystem()?.selectedFriendlyIds());
    if (!selected.size) return "";
    const digit = [...this.controlGroups].find(([, ids]) => {
      const alive = ids.filter((id) => this.unitSystem()?.isFriendly(id));
      return alive.length === selected.size && alive.every((id) => selected.has(id));
    })?.[0];
    return digit ? `Group ${digit}` : "";
  }

  private setTouchDrag(mode: TouchDrag) {
    this.touchDrag = mode;
    this.boxSelectButton.setAttribute("aria-pressed", String(mode === "box-select"));
  }

  /** An order or a building waits for a point on the map. */
  private get aiming() {
    return Boolean(this.targetMode || this.placementKind);
  }

  private get dragPans() {
    return this.touching && this.touchDrag === "pan";
  }

  private issueTarget({ clientX, clientY, shiftKey }: PointerEvent) {
    const system = this.unitSystem();
    const mode = this.targetMode;
    if (!system || !mode) return;
    const target = mode === "attack" ? this.pickAttackTarget(system, clientX, clientY) : undefined;
    // Shells always aim at the terrain, even when the ray also hits an enemy or ore.
    const point = target || mode === "attack-ground"
      ? this.groundPoint(clientX, clientY)
      : this.destination(system, clientX, clientY);
    this.issue(mode, shiftKey, point, target?.id);
  }

  private issue(mode: TargetMode, queue: boolean, point?: GroundPoint, targetId?: string) {
    const system = this.unitSystem();
    if (!system) return;
    if (mode === "move") {
      if (point) system.moveSelected(point.x, point.z, queue);
    } else if (mode === "rally") {
      if (point) system.setRallyPointSelected(point.x, point.z);
    } else resolveAttackTarget(system, mode, targetId, point, queue);
    if (queue && mode !== "rally") {
      this.armedByShift = true;
      this.showAttackGroundPreview();
    } else this.setTargetMode();
    this.update();
  }

  private stopSelected = () => {
    this.unitSystem()?.stopSelected();
    this.cancelOrder();
    this.update();
  };

  private toggleBuildMenu() {
    if (!this.unitSystem()?.canSelectedBuild()) return;
    this.setTargetMode();
    this.placementKind = undefined;
    this.unitSystem()?.hideConstructionPreview();
    this.buildMenuOpen = !this.buildMenuOpen;
    this.renderedHudState = "";
    this.update();
  }

  private setPlacementKind(kind: BuildingKind) {
    if (!this.canAfford(kind)) {
      this.showBuildingShortfall(kind);
      this.update();
      return;
    }
    this.targetMode = undefined;
    this.armedByShift = false;
    this.canvas.classList.remove("is-attacking");
    this.placementKind = kind;
    this.buildMenuOpen = true;
    this.canvas.classList.add("is-targeting");
    this.showConstructionPreview();
    this.renderedHudState = "";
    this.update();
  }

  private cancelOrder() {
    this.cancelBuild();
    this.setTargetMode();
  }

  private cancelBuild() {
    this.placementKind = undefined;
    this.buildMenuOpen = false;
    this.unitSystem()?.hideConstructionPreview();
    this.canvas.classList.toggle("is-targeting", Boolean(this.targetMode));
    this.renderedHudState = "";
  }

  private issueConstruction({ clientX, clientY, shiftKey }: PointerEvent) {
    const system = this.unitSystem();
    const kind = this.placementKind;
    if (!system || !kind || this.buildPending) return;
    // The Titanium may have gone to a unit since the building was chosen.
    if (!this.canAfford(kind)) {
      this.showBuildingShortfall(kind);
      this.update();
      return;
    }
    const point = this.groundPoint(clientX, clientY);
    if (!point) return;
    if (!system.seesSite(kind, point.x, point.z)) {
      this.showNotice(UNSEEN_SITE);
      this.update();
      return;
    }
    this.buildPending = true;
    this.armedByShift = shiftKey;
    const submitted = system.buildSelected(kind, point.x, point.z, (accepted) => {
      this.buildPending = false;
      if (shiftKey) this.showConstructionPreview();
      else if (accepted) this.cancelBuild();
      sound.play(accepted ? "place" : "denied");
      this.renderedHudState = "";
      this.update();
    }, shiftKey);
    if (!submitted) {
      this.buildPending = false;
      sound.play("denied");
    }
    this.renderedHudState = "";
    this.update();
  }

  private setTargetMode(mode?: TargetMode) {
    this.unitSystem()?.hideAttackGroundPreview();
    if (mode) {
      this.placementKind = undefined;
      this.buildMenuOpen = false;
      this.unitSystem()?.hideConstructionPreview();
    }
    this.targetMode = mode;
    this.armedByShift = false;
    this.canvas.classList.toggle("is-attacking", Boolean(mode?.startsWith("attack")));
    this.canvas.classList.toggle("is-targeting", Boolean(mode));
    this.buttons && Object.entries(this.buttons).forEach(([action, button]) => {
      button.setAttribute("aria-pressed", String(mode === action));
    });
    this.rallyButton?.setAttribute("aria-pressed", String(mode === "rally"));
    this.showAttackGroundPreview();
  }

  private rememberPointer(event: PointerEvent) {
    this.pointerInside = true;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
  }

  private showAttackGroundPreview() {
    if (!this.pointerInside || this.targetMode !== "attack-ground") return;
    const point = this.groundPoint(this.lastPointerX, this.lastPointerY);
    if (point) this.unitSystem()?.previewAttackGround(point.x, point.z);
    else this.unitSystem()?.hideAttackGroundPreview();
  }

  private showConstructionPreview() {
    const kind = this.placementKind;
    if (!this.pointerInside || !kind) return;
    const point = this.groundPoint(this.lastPointerX, this.lastPointerY);
    this.placementUnseen = Boolean(point && !this.unitSystem()?.seesSite(kind, point.x, point.z));
    if (point) this.unitSystem()?.previewConstruction(kind, point.x, point.z);
    else this.unitSystem()?.hideConstructionPreview();
  }

  private pickAttackTarget(system: UnitSystem, clientX: number, clientY: number) {
    const hit = this.pick(system.attackables, clientX, clientY);
    let object: THREE.Object3D | undefined = hit?.object;
    while (object && !object.userData.buildingId && !object.userData.unitId) {
      object = object.parent ?? undefined;
    }
    const id = (object?.userData.buildingId ?? object?.userData.unitId) as string | undefined;
    return id && hit ? { id, point: hit.point } : undefined;
  }

  private groundPoint(clientX: number, clientY: number) {
    const terrain = this.world?.userData.terrain as THREE.Object3D | undefined;
    return terrain && this.pick([terrain], clientX, clientY)?.point;
  }

  private pick(objects: THREE.Object3D[], clientX: number, clientY: number) {
    const bounds = this.canvas.getBoundingClientRect();
    this.pointer.set(
      (clientX - bounds.left) / bounds.width * 2 - 1,
      -(clientY - bounds.top) / bounds.height * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.view.camera);
    return pickSurface(this.raycaster.intersectObjects(objects, true));
  }

  private dragBox({ clientX, clientY }: PointerEvent): ScreenBox {
    return {
      left: Math.min(this.downX, clientX),
      right: Math.max(this.downX, clientX),
      top: Math.min(this.downY, clientY),
      bottom: Math.max(this.downY, clientY),
    };
  }

  private showSelectionBox({ left, right, top, bottom }: ScreenBox) {
    this.selectionBox.hidden = false;
    this.selectionBox.style.left = `${left}px`;
    this.selectionBox.style.top = `${top}px`;
    this.selectionBox.style.width = `${right - left}px`;
    this.selectionBox.style.height = `${bottom - top}px`;
  }

  private unitsInBox(system: UnitSystem, { left, right, top, bottom }: ScreenBox) {
    const bounds = this.canvas.getBoundingClientRect();
    return system.selectables.flatMap((unit) => {
      const id = unit.userData.unitId as string | undefined;
      if (!id) return [];
      unit.getWorldPosition(this.worldPosition);
      this.worldPosition.y += (unit.userData.selectionCenterY as number | undefined) ?? 1.1;
      this.worldPosition.project(this.view.camera);
      if (this.worldPosition.z < -1 || this.worldPosition.z > 1) return [];
      const x = bounds.left + (this.worldPosition.x + 1) * bounds.width / 2;
      const y = bounds.top + (1 - this.worldPosition.y) * bounds.height / 2;
      return x >= left && x <= right && y >= top && y <= bottom
        ? [id]
        : [];
    });
  }

  private cancelSelection = () => {
    this.pointerId = undefined;
    this.dragged = false;
    this.selectionBox.hidden = true;
  };

  private unitSystem() {
    return this.world?.userData.unitSystem as UnitSystem | undefined;
  }

  private matchResolved() {
    return Boolean(this.unitSystem()?.matchResult);
  }
}
