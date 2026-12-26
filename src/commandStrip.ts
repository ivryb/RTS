import { icon, type IconName } from "@dune77/game-ui/icons";
import { BUILDING_CATALOG } from "./buildingCatalog";
import { requireElement } from "./dom";
import { BUILDING_DEFINITIONS } from "./sim/construction";
import { TRAINING_SECONDS, type TrainingBlocker, type TrainingQueueItem } from "./sim/production";
import { SIMULATION_TICK_SECONDS } from "./sim/simulationConstants";
import { UNIT_DEFINITIONS } from "./sim/unitDefinitions";
import { POSITION_SCALE, type BuildingKind } from "./sim/units";
import { ACTION_HOTKEYS, TRAIN_HOTKEYS, type ActionTargetMode, type UnitActionId } from "./unitActions";
import { UNIT_CATALOG, type UnitKind } from "./unitCatalog";
import type { UnitSystem } from "./unitSystem";

/** An order that waits for a point on the map. */
export type ArmedOrder = ActionTargetMode | "rally" | BuildingKind;

/** Said above the strip: an armed order with the way to cancel it, or for a moment why something was refused. */
export interface StripNote {
  readonly text: string;
  readonly order?: string;
  readonly refusal?: "titanium" | "other";
}

export interface CommandStripView {
  readonly groups: ReturnType<UnitSystem["selectedGroups"]>;
  readonly buildings: ReturnType<UnitSystem["selectedBuildings"]>;
  readonly deposits: ReturnType<UnitSystem["selectedDeposits"]>;
  readonly isEnemy: boolean;
  readonly actions: ReadonlySet<UnitActionId>;
  /** The list that is open: what a Scout Drone can build, or a Command Center can train. */
  readonly offer?: "build" | "train";
  readonly armed?: ArmedOrder;
  readonly blockerOf: (kind: BuildingKind | UnitKind) => TrainingBlocker | undefined;
  readonly queue: readonly TrainingQueueItem[];
  /** What the selection is doing. */
  readonly activity: string;
  readonly note?: StripNote;
}

export interface CommandStripEvents {
  act(action: UnitActionId): void;
  build(kind: BuildingKind): void;
  train(kind: UnitKind): void;
  setRally(): void;
  cancelTraining(itemId: string): void;
  cancelOrder(): void;
  deselect(): void;
  toggleBoxSelect(): void;
}

/** From left to right. The hands learn these places, so they are the same whatever is selected. */
const ACTIONS: readonly { id: UnitActionId; name: string; icon: IconName }[] = [
  { id: "attack", name: "Attack", icon: "attack" },
  { id: "move", name: "Move", icon: "moves" },
  { id: "stop", name: "Stop", icon: "stop" },
  { id: "attack-ground", name: "Attack ground", icon: "shell" },
  { id: "build", name: "Build", icon: "build" },
];
const BUILDINGS: readonly { kind: BuildingKind; key: string }[] = [
  { kind: "turret", key: "T" }, { kind: "command-center", key: "C" },
];
const TRAINABLE = Object.keys(TRAIN_HOTKEYS) as UnitKind[];

const letter = (hotkey: string) => hotkey.replace("Key", "");
const command = (attributes: string, name: string, sign: IconName, key = "") =>
  `<button type="button" class="cmd" ${attributes}>${icon(sign)}<span>${name}${key && ` <kbd>${key}</kbd>`}</span></button>`;
const kindButton = (attributes: string, picture: string, name: string, key: string, cost: number, seconds?: number) =>
  `<button type="button" class="kind" ${attributes} title="${name} · ${key} · ${cost} Titanium${seconds ? ` · ${seconds} seconds` : ""}">
    <img src="${picture}" alt="" /><b>${name}</b>
    <span class="cost"><span>${icon("titanium")}${cost}</span>${seconds ? `<small>${seconds}s</small>` : ""}</span><kbd>${key}</kbd>
  </button>`;

const MARKUP = `
  <section class="summary" aria-label="Selection">
    <div id="unit-roster" class="roster"></div>
    <p id="unit-activity" class="activity"></p>
    <div class="note-above" hidden><p id="unit-status" role="status"></p>
      <button type="button" class="btn" data-cancel hidden>Cancel <kbd>Esc</kbd></button></div>
  </section>
  <section class="kinds" aria-label="Build" data-offer="build">${BUILDINGS.map(({ kind, key }) =>
    kindButton(`data-build-kind="${kind}"`, BUILDING_CATALOG[kind].picture, BUILDING_CATALOG[kind].name, key, BUILDING_DEFINITIONS[kind].titaniumCost)).join("")}</section>
  <section class="kinds" aria-label="Train" data-offer="train">${TRAINABLE.map((kind) =>
    kindButton(`data-train-kind="${kind}"`, UNIT_CATALOG[kind].picture, UNIT_CATALOG[kind].name, letter(TRAIN_HOTKEYS[kind]),
      UNIT_DEFINITIONS[kind].titaniumCost, TRAINING_SECONDS[kind])).join("")}</section>
  <section class="orders" aria-label="Orders">${ACTIONS.map(({ id, name, icon: sign }) =>
    command(`data-action="${id}"`, name, sign, letter(ACTION_HOTKEYS[id]))).join("")}
    ${command(`data-set-rally aria-label="Set rally point" title="Set rally point · Right-click the ground, or Titanium to mine it"`, "Rally point", "rally")}</section>
  <section id="production-queue" class="queue" aria-label="In training"></section>
  <section class="stats" aria-label="Details"></section>
  ${command("data-deselect", "Deselect", "close")}
  ${command(`id="box-select" aria-pressed="false"`, "Box select", "box")}`;

interface Card {
  picture?: string;
  name: string;
  count: number;
  health?: { now: number; full: number };
  /** Shown for a selection of one kind. */
  stats: readonly (readonly [label: string, value: string])[];
}

const range = (value: number) => value.toFixed(1).replace(".0", "");

const cardsOf = ({ groups, buildings, deposits }: CommandStripView): Card[] => [
  ...groups.map((group): Card => ({
    picture: group.picture, name: group.name, count: group.count,
    health: { now: group.health, full: group.maxHealth },
    stats: [
      ...(group.attackDamage ? [["Attack", String(group.attackDamage)] as const] : []),
      ...(group.attackRange ? [["Range", `${group.attackMinRange ? `${range(group.attackMinRange)}–` : ""}${range(group.attackRange)}`] as const] : []),
      ["Speed", range(group.speed)],
      ...(group.cargoCapacity ? [["Carries", `${group.cargoTitanium}/${group.cargoCapacity}`] as const] : []),
    ],
  })),
  ...buildings.map((building): Card => ({
    picture: BUILDING_CATALOG[building.kind].picture, name: building.name, count: 1,
    health: { now: building.health, full: building.maxHealth },
    stats: building.lifecycle === "active" && building.weapon
      ? [["Attack", String(building.weapon.damage)], ["Range", range(building.weapon.range / POSITION_SCALE)]] : [],
  })),
  ...deposits.map((): Card => ({ name: "Titanium deposit", count: 1, stats: [] })),
];

const picture = ({ picture: source, name, count }: Card, showCount = count > 1) =>
  `${source ? `<img src="${source}" alt="${name}" />` : icon("titanium")}${showCount ? `<b class="num">${count}</b>` : ""}`;
const healthBar = ({ health }: Card) => (health
  ? `<div class="hp" role="img" aria-label="Health ${health.now} of ${health.full}"><i style="width:${health.now / health.full * 100}%"></i></div>` : "");

const rosterHtml = (cards: readonly Card[]) => {
  const [card] = cards;
  if (cards.length !== 1 || !card) {
    return cards.map((each) => `<figure class="group" title="${each.name}">${picture(each, true)}${healthBar(each)}</figure>`).join("");
  }
  return `<div class="pic">${picture(card)}</div>
    <div class="who"><div class="row"><b>${card.name}</b>${
      card.health ? `<span class="num" title="Health">${card.health.now}<small>/${card.health.full}</small></span>` : ""}</div>${healthBar(card)}</div>`;
};

/**
 * The strip along the bottom of a match: what is selected, and what it can be told to do. It makes all
 * of its own markup and knows nothing of the map, so another arrangement of the same commands, such as
 * a grid, is a change to this file and its styles alone.
 */
export class CommandStrip {
  private readonly root: HTMLElement;
  private readonly roster: HTMLElement;
  private readonly activity: HTMLElement;
  private readonly note: HTMLElement;
  private readonly status: HTMLElement;
  private readonly cancel: HTMLButtonElement;
  private readonly orders: HTMLElement;
  private readonly rally: HTMLButtonElement;
  private readonly boxSelect: HTMLButtonElement;
  private readonly queue: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly actionButtons = new Map<UnitActionId, HTMLButtonElement>();
  private readonly kindButtons = new Map<BuildingKind | UnitKind, HTMLButtonElement>();
  private rosterMarkup = "";
  private slots: { id: string; button: HTMLButtonElement }[] = [];

  constructor(root: HTMLElement, private readonly events: CommandStripEvents) {
    this.root = root;
    root.innerHTML = MARKUP;
    const button = (selector: string, press: () => void) => {
      const element = requireElement<HTMLButtonElement>(selector, root);
      element.addEventListener("click", press);
      return element;
    };
    this.roster = requireElement("#unit-roster", root);
    this.activity = requireElement("#unit-activity", root);
    this.note = requireElement(".note-above", root);
    this.status = requireElement("#unit-status", root);
    this.orders = requireElement(".orders", root);
    this.queue = requireElement("#production-queue", root);
    this.stats = requireElement(".stats", root);
    for (const { id } of ACTIONS) this.actionButtons.set(id, button(`[data-action="${id}"]`, () => events.act(id)));
    for (const { kind } of BUILDINGS) this.kindButtons.set(kind, button(`[data-build-kind="${kind}"]`, () => events.build(kind)));
    for (const kind of TRAINABLE) this.kindButtons.set(kind, button(`[data-train-kind="${kind}"]`, () => events.train(kind)));
    this.rally = button("[data-set-rally]", events.setRally);
    this.cancel = button("[data-cancel]", events.cancelOrder);
    this.boxSelect = button("#box-select", events.toggleBoxSelect);
    button("[data-deselect]", events.deselect);
    this.render();
  }

  setBoxSelect(isOn: boolean) {
    this.boxSelect.setAttribute("aria-pressed", String(isOn));
  }

  /** Without a view nothing is selected, and only Box select stays for a finger. */
  render(view?: CommandStripView) {
    this.root.classList.toggle("is-empty", !view);
    if (!view) return this.renderNote();
    const cards = cardsOf(view);
    this.root.dataset.side = view.isEnemy ? "foe" : "you";
    this.root.classList.toggle("is-army", cards.length > 1);
    this.root.classList.toggle("is-wide", view.offer !== undefined);
    const markup = rosterHtml(cards);
    // Rebuilt only when it changes, or every tick would reload the pictures.
    if (markup !== this.rosterMarkup) this.roster.innerHTML = this.rosterMarkup = markup;
    this.renderOrders(view);
    this.renderQueue(view.queue);
    if (this.activity.textContent !== view.activity) this.activity.textContent = this.activity.title = view.activity;
    this.renderNote(view.note);
    const stats = cards.length === 1 ? cards[0]!.stats : [];
    this.stats.hidden = stats.length === 0;
    this.stats.innerHTML = stats.map(([label, value]) =>
      `<div class="stat"><span class="num">${value}</span><span class="label">${label}</span></div>`).join("");
  }

  private renderOrders({ actions, offer, armed, blockerOf }: CommandStripView) {
    for (const list of this.root.querySelectorAll<HTMLElement>("[data-offer]")) list.hidden = list.dataset.offer !== offer;
    const last = Math.max(-1, ...ACTIONS.map(({ id }, place) => (actions.has(id) ? place : -1)));
    for (const [place, { id }] of ACTIONS.entries()) {
      const button = this.actionButtons.get(id)!;
      // One that this selection lacks still holds its place while another follows it.
      button.hidden = offer !== undefined || place > last;
      button.disabled = !actions.has(id);
      button.setAttribute("aria-pressed", String(armed === id));
    }
    this.rally.hidden = offer !== "train";
    this.rally.setAttribute("aria-pressed", String(armed === "rally"));
    this.orders.hidden = offer === "build" || (offer === undefined && last < 0);
    for (const [kind, button] of this.kindButtons) {
      const blocker = blockerOf(kind);
      // Pressing it says what is missing.
      button.setAttribute("aria-disabled", String(blocker !== undefined));
      button.querySelector(".cost > span")!.classList.toggle("is-short", blocker === "titanium");
      button.setAttribute("aria-pressed", String(armed === kind));
    }
  }

  private renderQueue(queue: readonly TrainingQueueItem[]) {
    this.queue.hidden = queue.length === 0;
    // New buttons only when the items change, so that a tick of progress never swallows a press.
    if (queue.map(({ id }) => id).join() !== this.slots.map(({ id }) => id).join()) {
      this.slots = queue.map(({ id, kind }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "production-slot";
        button.innerHTML = `<img src="${UNIT_CATALOG[kind].picture}" alt="" />${icon("close")}`;
        button.setAttribute("aria-label", `Cancel ${UNIT_CATALOG[kind].name}`);
        button.title = `Cancel ${UNIT_CATALOG[kind].name} · ${UNIT_DEFINITIONS[kind].titaniumCost} Titanium back`;
        button.addEventListener("click", () => this.events.cancelTraining(id));
        return { id, button };
      });
      this.queue.replaceChildren(...this.slots.map(({ button }) => button));
    }
    for (const [index, { progressTicks, totalTicks }] of queue.entries()) {
      this.slots[index]!.button.style.setProperty("--progress", `${Math.round(progressTicks / totalTicks * 100)}%`);
    }
  }

  private renderNote(note?: StripNote) {
    this.note.hidden = !note;
    this.cancel.hidden = !note?.order;
    this.status.classList.toggle("is-refusal", note?.refusal !== undefined);
    this.status.classList.toggle("is-shortfall", note?.refusal === "titanium");
    // A refusal says what it is about, so the order is not named before it.
    const name = note && !note.refusal ? note.order : undefined;
    const text = note?.text ?? "";
    // Written only when it changes, or a screen reader would hear it again on every tick.
    if (this.status.textContent === [name, text].filter(Boolean).join(" ")) return;
    this.status.replaceChildren(...(name ? [Object.assign(document.createElement("b"), { textContent: name }), " "] : []), text);
  }
}

/** The unit in training and how long it still takes, or that it waits for room to leave. */
export const trainingText = ([item]: readonly TrainingQueueItem[]) => {
  if (!item) return "";
  const { name } = UNIT_CATALOG[item.kind];
  const seconds = Math.ceil((item.totalTicks - item.progressTicks) * SIMULATION_TICK_SECONDS);
  return seconds > 0 ? `Training ${name} 0:${String(seconds).padStart(2, "0")}` : `${name} waits for room to leave`;
};
