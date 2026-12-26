import * as THREE from "three";
import { sound } from "./audio";
import { BUILDING_CATALOG } from "./buildingCatalog";
import type { MapCamera } from "./camera";
import { CommandStrip, trainingText, type StripNote } from "./commandStrip";
import { ACTION_HOTKEYS, TRAIN_HOTKEYS, type ActionTargetMode, type UnitActionId } from "./unitActions";
import type { UnitSystem } from "./unitSystem";
import type { BuildingKind } from "./sim/units";
import { BUILDING_DEFINITIONS } from "./sim/construction";
import type { TrainingBlocker } from "./sim/production";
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

const ORDER_NAMES: Record<TargetMode, string> = {
  attack: "Attack", move: "Move", "attack-ground": "Attack ground", rally: "Rally point",
};
const ORDER_HINTS: Record<TargetMode, string> = {
  attack: "Choose an enemy or a destination",
  move: "Choose a destination",
  "attack-ground": "Choose ground to shell",
  rally: "Choose ground or Titanium",
};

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
  private readonly strip: CommandStrip;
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
  private renderedHudState = "";
  /** Why the last order was refused; the note above the strip says it for a moment. */
  private notice?: { text: string; until: number; aboutTitanium: boolean };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly view: MapCamera,
    strip: HTMLElement,
    private readonly selectionBox: HTMLElement,
  ) {
    this.strip = new CommandStrip(strip, {
      act: (action) => this.act(action),
      build: (kind) => this.setPlacementKind(kind),
      train: (kind) => this.train(kind),
      setRally: () => this.setTargetMode("rally"),
      cancelTraining: (itemId) => {
        this.unitSystem()?.cancelTrainingSelected(itemId);
        this.update();
      },
      cancelOrder: () => this.cancelOrder(),
      deselect: () => void this.deselect(),
      toggleBoxSelect: () => this.setTouchDrag(this.touchDrag === "pan" ? "box-select" : "pan"),
    });
    view.oneFingerPans = () => this.touchDrag === "pan" && !this.aiming;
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

  /** Between matches there is no world, and nothing here answers to the keys. */
  setWorld(world?: THREE.Group) {
    this.unitSystem()?.select();
    this.world = world;
    this.controlGroups.clear();
    this.cancelOrder();
    this.strip.render();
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
    if (!system) return;
    if (system.matchResult) {
      this.cancelOrder();
      this.cancelSelection();
      this.strip.render();
      return;
    }
    const units = system.selectedUnits();
    const groups = system.selectedGroups();
    const buildings = system.selectedBuildings();
    const deposits = system.selectedDeposits();
    const commandable = system.selectedCommandableUnits();
    const commandCenter = system.selectedCommandCenter();
    if (this.targetMode && (this.targetMode === "rally" ? !commandCenter : !commandable.length)) this.setTargetMode();
    if (!system.canSelectedBuild() && (this.placementKind || this.buildMenuOpen)) this.cancelBuild();
    // The two lines above may have put an order away; that is now what is shown.
    this.renderedHudState = hudState;
    if (!units.length && !buildings.length && !deposits.length) return this.strip.render();
    this.strip.render({
      groups, buildings, deposits,
      isEnemy: units.length > 0 ? !commandable.length : buildings.some(({ friendly }) => !friendly),
      actions: this.availableActions(system),
      offer: commandCenter ? "train" : this.buildMenuOpen ? "build" : undefined,
      armed: this.targetMode ?? this.placementKind,
      blockerOf: (kind) => (kind === "turret" || kind === "command-center"
        ? this.canAfford(kind) ? undefined : "titanium"
        : system.trainingBlockerSelected(kind)),
      queue: commandCenter?.productionQueue ?? [],
      activity: [this.activity(system), this.selectedControlGroup()].filter(Boolean).join(" · "),
      note: this.note(),
    });
  }

  private availableActions(system: UnitSystem) {
    const attacks = new Set(system.selectedCommandableUnits().map(({ kind }) => UNIT_CATALOG[kind].attack));
    const actions = new Set<UnitActionId>();
    if (attacks.size === 0) return actions;
    actions.add("move").add("stop");
    if (attacks.has("direct") || attacks.has("ground")) actions.add("attack");
    if (attacks.has("ground")) actions.add("attack-ground");
    if (system.canSelectedBuild()) actions.add("build");
    return actions;
  }

  private note(): StripNote | undefined {
    const order = this.targetMode ? ORDER_NAMES[this.targetMode]
      : this.placementKind ? BUILDING_CATALOG[this.placementKind].name
      : this.buildMenuOpen ? "Build" : undefined;
    if (this.notice) return { text: this.notice.text, order, refusal: this.notice.aboutTitanium ? "titanium" : "other" };
    if (!order) return undefined;
    return {
      order,
      text: this.targetMode ? ORDER_HINTS[this.targetMode]
        : this.buildPending ? "Giving the order"
        : this.placementUnseen ? UNSEEN_SITE
        : this.placementKind ? "Choose where to build it" : "Choose a building",
    };
  }

  /** What the selection is doing, or what it is. */
  private activity(system: UnitSystem) {
    const units = system.selectedUnits();
    const [building] = system.selectedBuildings();
    const [deposit] = system.selectedDeposits();
    if (!units.length && building) {
      if (building.lifecycle === "constructing") {
        return `Construction ${Math.round(building.constructionProgress * 100)}% · ${building.working ? "working" : "paused"}`;
      }
      return building.friendly ? trainingText(building.productionQueue ?? []) : "Enemy building";
    }
    if (!units.length && deposit) {
      return deposit.amount > 0 ? `${deposit.amount.toLocaleString()} Titanium left` : "Deposit exhausted";
    }
    if (!system.selectedCommandableUnits().length) return "Enemy units";
    const say = (activity: string, matches: (unit: typeof units[number]) => boolean) => {
      const count = units.filter(matches).length;
      return count > 0 ? `${count} ${activity}` : "";
    };
    // The first line with something to say; the rest would only repeat it less exactly.
    return [
      [
        say("attacking", (unit) => unit.attacking),
        say("advancing", (unit) => unit.moving && Boolean(unit.attackMoveTarget) && unit.order === "attack-move"),
      ],
      [
        say("mining", (unit) => unit.harvest?.phase === "extracting"),
        say("returning titanium", (unit) => unit.harvest?.phase === "to-dropoff"),
        say("approaching ore", (unit) => unit.harvest?.phase === "to-deposit"),
        say("awaiting a reachable Command Center", (unit) => unit.harvest?.phase === "waiting-dropoff"),
        say("waiting for access to ore", (unit) => unit.harvest?.phase === "waiting-deposit"),
      ],
      [say("moving", (unit) => unit.moving)],
      [say("constructing", (unit) => unit.order === "build" && !unit.moving)],
    ].map((line) => line.filter(Boolean).join(" · ")).find(Boolean) ?? "";
  }

  /** Clears the selection, and an armed order with it. False when there was none. */
  deselect() {
    const system = this.unitSystem();
    this.cancelOrder();
    if (!system || system.matchResult || !system.hasSelection) return false;
    system.select();
    this.update();
    return true;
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
    const action = (Object.keys(ACTION_HOTKEYS) as UnitActionId[]).find((id) => ACTION_HOTKEYS[id] === event.code);
    const building = !this.buildMenuOpen ? undefined
      : event.code === "KeyT" ? "turret" : event.code === "KeyC" ? "command-center" : undefined;
    if (!action && !building) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (building) this.setPlacementKind(building);
    else if (action && this.availableActions(system).has(action)) this.act(action);
  };

  private act(action: UnitActionId) {
    if (action === "stop") this.stopSelected();
    else if (action === "build") this.toggleBuildMenu();
    else this.setTargetMode(action);
  }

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
    this.strip.setBoxSelect(mode === "box-select");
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
    this.notice = undefined;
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
    this.notice = undefined;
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
      // What the new order waits for matters more than why the last one was refused.
      this.notice = undefined;
      this.placementKind = undefined;
      this.buildMenuOpen = false;
      this.unitSystem()?.hideConstructionPreview();
    }
    this.targetMode = mode;
    this.armedByShift = false;
    this.canvas.classList.toggle("is-attacking", Boolean(mode?.startsWith("attack")));
    this.canvas.classList.toggle("is-targeting", Boolean(mode));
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
