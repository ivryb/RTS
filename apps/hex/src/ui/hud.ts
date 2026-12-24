import type { CombatForecast, DamageModifier } from "../dune77/combat";
import type { Tile } from "../dune77/map";
import { ECONOMY, pieceRules, SQUAD_MAX, type PieceKind } from "../dune77/pieces";
import { energyOf, incomeOf, isUnit, maxHpOf, miningIncomeOf, supplyOf } from "../dune77/rules";
import type { GameState, Owner, Piece } from "../dune77/state";
import type { Toll } from "../dune77/toll";
import { terrainRules } from "../dune77/terrain";
import { icon, type IconName } from "./icons";
import { PORTRAITS } from "./portraits";

/** Matches this browser runs itself. */
export type LocalMode = "ai" | "hotseat";
export type MatchMode = LocalMode | "online";

/** A button on the selected piece's card. */
export interface CardAction {
  readonly label: string;
  /** The piece it makes, whose portrait and price it shows; otherwise an icon. */
  readonly makes?: PieceKind;
  readonly icon?: IconName;
  /** Why it cannot be used now. */
  readonly blocker?: string;
  readonly isArmed?: boolean;
  readonly run: () => void;
}

export type Inspection =
  | { readonly type: "tile"; readonly tile: Tile; readonly titanium?: number; readonly piece?: Piece; readonly moveCost?: number;
    /** Units that would join the squad standing there. */
    readonly joining?: number }
  | { readonly type: "combat"; readonly attacker: Piece; readonly target: Piece; readonly forecast: CombatForecast };

export interface HudModel {
  readonly state: GameState;
  readonly mode: MatchMode;
  /** Whose resources the top bar shows. */
  readonly viewer: Owner;
  /** Whether someone here plays the active side, rather than the AI or a remote player. */
  readonly isOurTurn: boolean;
  readonly readyCount: number;
  /** Whether End turn ignores presses for a moment, as they may be meant for the turn before. */
  readonly isPausing: boolean;
  readonly isConnected: boolean;
  /** Whether there are opponent's moves to skip. Online they mostly arrive one at a time. */
  readonly hasPlayback: boolean;
  readonly selected?: Piece;
  readonly actions: readonly CardAction[];
  /** What a click on the board does right now, when that needs saying. */
  readonly hint?: string;
  readonly inspection?: Inspection;
  /** What the opponent's last turn cost, while the player takes theirs. */
  readonly toll?: Toll;
}

export interface HudHandlers {
  /** Ends the turn, or skips the opponent's moves. */
  readonly advance: () => void;
  readonly nextReady: () => void;
  readonly setMode: (mode: LocalMode) => void;
  readonly playOnline: () => void;
  readonly newMap: () => void;
  readonly restart: () => void;
}

const playerName = (mode: MatchMode, viewer: Owner, owner: Owner) => {
  if (mode === "hotseat") return `Player ${owner + 1}`;
  return owner === viewer ? "You" : "Enemy";
};

const stat = (name: IconName, value: string, label: string) =>
  `<div class="stat" title="${label}">${icon(name)}<b>${value}</b><span>${label}</span></div>`;

const healthBar = (hp: number, max: number, owner: Owner, after = hp) => `
  <span class="health" data-owner="${owner}">
    <i class="health-loss" style="width:${(hp / max) * 100}%"></i>
    <i class="health-fill" style="width:${(after / max) * 100}%"></i>
  </span>`;

const cost = (kind: PieceKind) => {
  const { titanium, energy } = pieceRules(kind);
  return `<span class="cost"><span class="titanium">${icon("titanium")}${titanium}</span>${
    energy > 0 ? `<span class="energy">${icon("energy")}${energy}</span>` : ""}</span>`;
};

const units = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;
const nameOf = (piece: Piece) => `${pieceRules(piece.kind).name}${isUnit(piece) ? " squad" : ""}`;

const portrait = (kind: PieceKind) => `<img src="${PORTRAITS[kind]}" alt="" draggable="false">`;

/** A piece's portrait with the size of its squad. */
const pieceTile = (piece: Piece) => `
  <div class="portrait" data-owner="${piece.owner}">${portrait(piece.kind)}${isUnit(piece) ? `<b class="portrait-count">${piece.count}</b>` : ""}</div>`;

const renderCard = (piece: Piece, { state, mode, viewer, actions, hint }: HudModel) => {
  const rules = pieceRules(piece.kind);
  const supply = supplyOf(state, piece);
  const stats = [
    rules.category === "unit" ? stat("squad", `${piece.count} / ${SQUAD_MAX}`, "Squad") : "",
    rules.category === "unit" ? stat("moves", `${piece.moves} / ${rules.moves}`, "Moves") : "",
    rules.weapon ? stat("damage", String(piece.count * rules.weapon.damage), "Attack") : "",
    rules.weapon
      ? stat("range", rules.weapon.minRange === rules.weapon.maxRange ? String(rules.weapon.maxRange) : `${rules.weapon.minRange}–${rules.weapon.maxRange}`, "Range")
      : "",
    supply > 0 ? stat("energy", `+${supply}`, "Energy") : "",
    piece.kind === "command-center" ? stat("titanium", `+${ECONOMY.commandCenterIncome}`, "Per turn") : "",
    piece.mining ? stat("titanium", `+${miningIncomeOf(piece)}`, "Per turn") : "",
  ].join("");
  const isForeign = mode === "hotseat" ? piece.owner !== state.active : piece.owner !== viewer;
  const status = hint ?? (isForeign ? `${mode === "hotseat" ? `Player ${piece.owner + 1}’s` : "Enemy"} ${rules.category}. ${rules.role}.`
    : piece.mining ? "Mining every turn until you move it."
    : rules.role);
  return `
    <div class="card-head">
      ${pieceTile(piece)}
      <div class="card-body">
        <h2>${nameOf(piece)}</h2>
        <div class="health-row">${healthBar(piece.hp, maxHpOf(piece), piece.owner)}<b>${piece.hp}</b><span>/ ${maxHpOf(piece)} HP</span></div>
        <div class="stats">${stats}</div>
        ${rules.category === "unit" ? `<p class="per-unit">Each unit: ${rules.hp} HP${rules.weapon ? `, ${rules.weapon.damage} attack` : ""}</p>` : ""}
      </div>
    </div>
    <p class="card-status${hint ? " is-hint" : ""}">${status}</p>
    ${actions.length > 0 ? `<div class="actions">${actions.map((action, index) => `
      <button type="button" data-action="${index}" aria-pressed="${action.isArmed ?? false}" ${action.blocker ? "disabled" : ""}
        title="${action.blocker ?? `${action.label} (${index + 1})`}">
        <kbd>${index + 1}</kbd>
        <span class="action-art">${action.makes ? portrait(action.makes) : icon(action.icon!)}</span>
        <span class="action-name">${action.label}</span>
        ${action.makes ? cost(action.makes) : ""}
      </button>`).join("")}</div>
      ${actions.some(({ blocker }) => blocker) ? `<p class="blocker">${blockerText(actions)}</p>` : ""}` : ""}`;
};

const renderToll = ({ lost }: Toll, { mode, viewer }: HudModel) => {
  const losses = [...lost].map(([kind, count]) => `${count}&nbsp;${pieceRules(kind).name}${count === 1 ? "" : "s"}`);
  const attacker = mode === "hotseat" ? `Player ${2 - viewer}` : mode === "online" ? "Your opponent" : "The enemy";
  return `<h2>${attacker} attacked</h2><p class="card-status">${losses.length > 0 ? `You lost ${losses.join(", ")}.` : "You lost nothing, but took damage."}</p>`;
};

/** Says once why buttons are off, instead of leaving it to tooltips. */
const blockerText = (actions: readonly CardAction[]) => {
  const blocked = actions.filter(({ blocker }) => blocker);
  const reasons = new Set(blocked.map(({ blocker }) => blocker));
  if (reasons.size === 1 && (blocked.length > 1 || actions.length === 1)) return `${blocked[0]!.blocker}.`;
  return blocked.map(({ label, blocker }) => `${label}: ${blocker!.toLowerCase()}.`).slice(0, 2).join(" ");
};

const percent = ({ factor }: DamageModifier) => `${factor > 1 ? "+" : "−"}${Math.round(Math.abs(factor - 1) * 100)}%`;

const renderInspection = (inspection: Inspection, { mode, viewer }: HudModel) => {
  if (inspection.type === "combat") {
    const { attacker, target, forecast } = inspection;
    const side = (piece: Piece, after: number, losses: number) => {
      const outcome = !isUnit(piece) ? (after === 0 ? "Destroyed" : after === piece.hp ? "Unharmed" : "Damaged")
        : losses > 0 ? `−${units(losses)}` : "No losses";
      return `
      <div class="fighter">
        ${pieceTile(piece)}
        ${healthBar(piece.hp, maxHpOf(piece), piece.owner, after)}
        <b class="outcome-line${losses > 0 ? " is-bad" : ""}">${outcome}</b>
        <span class="aftermath">${after === piece.hp ? `${piece.hp} HP` : `${piece.hp} to ${after} HP`}</span>
      </div>`;
    };
    return `
      <h2>${forecast.targetHp === 0 ? `Destroys the ${nameOf(target)}` : `Deals ${forecast.damage} damage`}</h2>
      <div class="fighters">${side(attacker, forecast.counter?.attackerHp ?? attacker.hp, forecast.counter?.losses ?? 0)}${icon("moves")}${side(target, forecast.targetHp, forecast.losses)}</div>
      <ul class="modifiers">
        ${forecast.modifiers.map((modifier) => `<li class="${modifier.factor > 1 ? "is-good" : "is-bad"}"><span>${modifier.label}</span><b>${percent(modifier)}</b></li>`).join("")}
        ${forecast.counter ? `<li class="is-bad"><span>Strikes back</span><b>${forecast.counter.damage} damage</b></li>` : `<li><span>Cannot strike back</span></li>`}
      </ul>`;
  }
  const { tile, titanium, piece, moveCost, joining } = inspection;
  const rules = terrainRules(tile.terrain);
  const facts: string[] = [];
  if (tile.feature === "deposit") {
    facts.push(titanium ? `<li>${icon("titanium")}<span>${titanium} titanium left</span></li>` : "<li><span>Mined out</span></li>");
    facts.push("<li><span>Blocks movement</span></li>");
  } else {
    if (rules.moveCost === undefined) facts.push("<li><span>Blocks movement and sight</span></li>");
    else if (!piece || pieceRules(piece.kind).category === "unit") facts.push(`<li>${icon("moves")}<span>${rules.moveCost} to enter${rules.elevation > 0 ? ", 1 more to climb" : ""}</span></li>`);
    if (rules.elevation === 1) facts.push(`<li class="is-good">${icon("height")}<span>25% more damage downhill, 25% less taken from below</span></li>`);
    if (rules.cover > 0) facts.push(`<li class="is-good">${icon("cover")}<span>${rules.cover * 100}% less damage taken</span></li>`);
    if (tile.feature === "vent") facts.push(`<li class="is-good">${icon("energy")}<span>Solar Array here gives ${ECONOMY.ventSupply} extra energy</span></li>`);
    if (rules.moveCost !== undefined && !rules.buildable) facts.push("<li><span>Too rough to build on</span></li>");
    if (piece && joining) facts.push(`<li class="is-move">${icon("squad")}<span>${units(joining)} can join${moveCost ? ` for ${moveCost}` : ""}, making ${piece.count + joining} of ${SQUAD_MAX}</span></li>`);
    else if (moveCost) facts.push(`<li class="is-move">${icon("moves")}<span>Move here for ${moveCost}</span></li>`);
  }
  const title = tile.feature === "deposit" ? "Titanium Deposit" : tile.feature === "vent" ? "Solar vent" : rules.name;
  const occupant = piece ? `<p class="occupant" data-owner="${piece.owner}">${playerName(mode, viewer, piece.owner) === "You" ? "Your" : playerName(mode, viewer, piece.owner)} ${nameOf(piece)}, ${isUnit(piece) ? `${units(piece.count)}, ` : ""}${piece.hp} HP</p>` : "";
  return `<h2>${title}</h2>${occupant}<ul>${facts.join("")}</ul>`;
};

/** More energy than this shows as a number alone. */
const MAX_CELLS = 16;

const renderTopBar = ({ state, viewer, mode, isOurTurn }: HudModel) => {
  const { used, supply } = energyOf(state, viewer);
  const turnText = mode === "hotseat" ? `Player ${state.active + 1}’s turn`
    : state.active === viewer ? "Your turn" : mode === "online" ? "Opponent’s turn" : "Enemy’s turn";
  return `
    <div class="turn${isOurTurn ? "" : " is-waiting"}" data-owner="${state.active}" aria-live="polite"><i></i><b>${turnText}</b><span>Turn ${state.turn}</span></div>
    <div class="resources${isOurTurn ? "" : " is-waiting"}">
      <div class="resource titanium" title="Titanium pays for units and buildings">
        ${icon("titanium")}<b>${state.titanium[viewer]}</b><span>+${incomeOf(state, viewer)} per turn</span></div>
      <div class="resource energy${used > supply ? " is-short" : ""}" title="Energy limits how large your force can grow. Solar Arrays add more.">
        ${icon("energy")}<b>${used}/${supply}</b>
        <span class="cells">${Array.from({ length: Math.max(supply, used) > MAX_CELLS ? 0 : Math.max(supply, used) }, (_, index) => `<i class="${index < used ? "is-used" : ""}"></i>`).join("")}</span></div>
    </div>`;
};

export const requireElement = <T extends HTMLElement>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};

/** Draws the interface around the board from one model, and reports what the player presses. */
export class Hud {
  private readonly status = requireElement("#status");
  private readonly card = requireElement("#card");
  private readonly inspector = requireElement("#inspector");
  private readonly endTurn = requireElement<HTMLButtonElement>("#end-turn");
  private readonly nextReady = requireElement<HTMLButtonElement>("#next-ready");
  private readonly outcome = requireElement("#outcome");
  private readonly modeButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-mode]")];
  private readonly rendered = new Map<HTMLElement, string>();
  private actions: readonly CardAction[] = [];

  constructor(handlers: HudHandlers) {
    this.endTurn.addEventListener("click", handlers.advance);
    this.nextReady.addEventListener("click", handlers.nextReady);
    for (const button of this.modeButtons) button.addEventListener("click", () => handlers.setMode(button.dataset.mode as LocalMode));
    requireElement("#play-online").addEventListener("click", handlers.playOnline);
    requireElement("#new-map").addEventListener("click", handlers.newMap);
    requireElement("#restart").addEventListener("click", handlers.restart);
    requireElement("#play-again").addEventListener("click", handlers.restart);
    requireElement("#play-new").addEventListener("click", handlers.newMap);
    this.card.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-action]");
      if (button) this.runAction(Number(button.dataset.action));
    });
    // Keys drive the match; a button that kept focus would take Space and Enter for itself.
    document.addEventListener("click", (event) => (event.target as Element).closest("button")?.blur());
  }

  runAction(index: number) {
    const action = this.actions[index];
    if (action && !action.blocker) action.run();
  }

  render(model: HudModel) {
    this.actions = model.actions;
    this.replace(this.status, renderTopBar(model));
    this.replace(this.card, model.selected ? renderCard(model.selected, model) : model.toll ? renderToll(model.toll, model) : "");
    this.replace(this.inspector, model.inspection ? renderInspection(model.inspection, model) : "");
    this.inspector.classList.toggle("is-combat", model.inspection?.type === "combat");
    for (const button of this.modeButtons) button.setAttribute("aria-pressed", String(button.dataset.mode === model.mode));
    const isOnline = model.mode === "online";
    document.body.dataset.match = isOnline ? "online" : "local";
    document.body.dataset.viewer = String(isOnline ? model.viewer : 0);
    this.endTurn.disabled = model.state.winner !== undefined || (model.isOurTurn ? !model.isConnected : !model.hasPlayback);
    // Not `disabled`, which would hide further presses from the match.
    this.endTurn.setAttribute("aria-disabled", String(model.isPausing));
    this.endTurn.classList.toggle("is-due", model.isOurTurn && model.readyCount === 0 && !model.isPausing);
    const [action, detail] = model.state.winner !== undefined ? ["Match over", ""]
      : !model.isConnected ? ["Offline", "reconnecting"]
      : !model.isOurTurn ? (model.hasPlayback ? ["Skip", "playback"] : ["Waiting", "for opponent"])
      : ["End turn", model.readyCount > 0 ? `${model.readyCount} ready` : "All done"];
    this.replace(this.endTurn, `<b>${action}</b><span>${detail}</span>`);
    this.nextReady.disabled = !model.isOurTurn || model.readyCount === 0;
    this.renderOutcome(model);
  }

  private renderOutcome({ state, mode, viewer }: HudModel) {
    this.outcome.hidden = state.winner === undefined;
    if (state.winner === undefined) return;
    const won = mode === "hotseat" || state.winner === viewer;
    this.outcome.dataset.owner = String(state.winner);
    this.outcome.querySelector("h1")!.textContent = mode === "hotseat" ? `Player ${state.winner + 1} wins` : won ? "Victory" : "Defeat";
    const isForfeit = state.pieces.some(({ kind, owner }) => kind === "command-center" && owner !== state.winner);
    this.outcome.querySelector("p")!.textContent = !isForfeit ? `${won ? "The enemy" : "Your"} Command Center fell on turn ${state.turn}.`
      : won ? "Your opponent forfeited the match." : "You were away for too long, so your opponent won.";
  }

  /** Skips unchanged regions, so hovering does not restart transitions or drop a press. */
  private replace(element: HTMLElement, html: string) {
    if (this.rendered.get(element) === html) return;
    this.rendered.set(element, html);
    element.innerHTML = html;
    element.classList.toggle("is-empty", html === "");
  }
}
