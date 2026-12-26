import { icon, type IconName } from "@dune77/game-ui/icons";
import type { CombatForecast } from "../dune77/combat";
import type { Tile } from "../dune77/map";
import { ECONOMY, pieceRules, SQUAD_MAX, type PieceKind } from "../dune77/pieces";
import type { Deed } from "../dune77/recap";
import { energyOf, incomeOf, isUnit, maxHpOf, miningIncomeOf, supplyOf } from "../dune77/rules";
import type { GameState, Owner, Piece } from "../dune77/state";
import { CLIMB_COST, HIGH_GROUND, terrainRules } from "../dune77/terrain";
import { escapeHtml, PICTURES, requireElement, sideOf, type MatchMode } from "./shared";

/** A button on the selected piece's strip. A piece has the same ones in the same order at all times. */
export interface PieceAction {
  readonly label: string;
  /** The piece it makes, whose picture and price it shows; otherwise an icon. */
  readonly makes?: PieceKind;
  readonly icon?: IconName;
  /** Why it cannot be used now. */
  readonly blocker?: string;
  readonly isArmed?: boolean;
  readonly run: () => void;
}

export interface Forecast {
  readonly attacker: Piece;
  readonly target: Piece;
  readonly result: CombatForecast;
  /** Whether it waits for the Attack button, as it does after a tap. */
  readonly isAimed: boolean;
}

export interface TileInspection {
  readonly tile: Tile;
  readonly piece?: Piece;
  readonly titanium?: number;
  readonly moveCost?: number;
  /** Units that would join the squad standing there. */
  readonly joining?: number;
}

export interface HudModel {
  readonly state: GameState;
  readonly mode: MatchMode;
  /** Whose resources the bar shows. */
  readonly viewer: Owner;
  /** The online opponent's name. */
  readonly rival: string;
  /** Whether someone here plays the active side, rather than the AI or a remote player. */
  readonly isOurTurn: boolean;
  readonly readyCount: number;
  /** Whether End turn ignores presses for a moment, as they may be meant for the turn before. */
  readonly isPausing: boolean;
  readonly isConnected: boolean;
  /** Whether there are opponent's moves to skip. Online they mostly arrive one at a time. */
  readonly hasPlayback: boolean;
  /** How far the opponent's turn has played. Online nobody knows how long it will be. */
  readonly progress?: { readonly move: number; readonly of: number };
  readonly selected?: Piece;
  readonly actions: readonly PieceAction[];
  /** What a press on the board does right now, when that needs saying. */
  readonly hint?: string;
  readonly forecast?: Forecast;
  readonly tile?: TileInspection;
  /** What the opponent does, or did last turn. */
  readonly deeds: readonly Deed[];
}

export interface HudHandlers {
  /** Ends the turn, or skips the opponent's. */
  readonly advance: () => void;
  readonly nextReady: () => void;
  readonly attack: () => void;
  readonly cancel: () => void;
  /** Moves the view to where a deed was done. */
  readonly visit: (deed: Deed) => void;
  /** The same map again. */
  readonly playAgain: () => void;
  readonly newMap: () => void;
  readonly leave: () => void;
}

/** Room for a piece around the middle of its hex, in pixels. */
const PIECE_MARGIN = 50;

const units = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;
const picture = (kind: PieceKind) => `<img src="${PICTURES[kind]}" alt="" draggable="false">`;
const stat = (label: string, value: string | number, of?: number) =>
  `<div class="stat"><span class="label">${label}</span><span class="num">${value}${of === undefined ? "" : `<small>/${of}</small>`}</span></div>`;

const renderBar = ({ state, mode, viewer, rival, isOurTurn, progress }: HudModel) => {
  const { used, supply } = energyOf(state, viewer);
  const turn = mode === "hotseat" ? `Player ${state.active + 1}’s turn` : isOurTurn || state.active === viewer ? "Your turn"
    : mode === "ai" ? "Enemy turn" : `<span>${escapeHtml(rival)}</span>’s turn`;
  return `
    <div class="cell" title="Titanium pays for units and buildings">
      <span class="num">${icon("titanium")}<span>${state.titanium[viewer]}</span><span class="gain">+${incomeOf(state, viewer)}</span></span><span class="label">Titanium</span>
    </div>
    <div id="turn" class="cell mid" data-side="${sideOf(state.active, mode, viewer)}">
      <b>${turn}</b><span class="label">${progress ? `Move ${Math.max(1, progress.move)} of ${progress.of}` : `Turn ${state.turn}`}</span>
      ${progress ? `<div class="ticks" aria-hidden="true">${Array.from({ length: progress.of }, (_, index) => `<i class="${index < progress.move ? "is-done" : ""}"></i>`).join("")}</div>` : ""}
    </div>
    <div class="cell" title="Energy limits how large your force can grow. Solar Arrays add more.">
      <span class="num${used > supply ? " is-short" : ""}">${icon("energy")}<span>${used}<small>/${supply}</small></span></span><span class="label">Energy used</span>
    </div>`;
};

const renderCost = (kind: PieceKind, { state, viewer }: HudModel) => {
  const { titanium, energy } = pieceRules(kind);
  const { used, supply } = energyOf(state, viewer);
  return `<span class="cost">
    <span class="${titanium > state.titanium[viewer] ? "is-short" : ""}">${icon("titanium")}${titanium}</span>
    ${energy > 0 ? `<span class="${used + energy > supply ? "is-short" : ""}">${icon("energy")}${energy}</span>` : ""}</span>`;
};

/** Says once why buttons are off, instead of leaving it to tooltips. */
const blockerText = (actions: readonly PieceAction[]) => {
  const reasons = new Set(actions.map(({ blocker }) => blocker));
  const [reason] = reasons;
  return reasons.size === 1 ? reason : undefined;
};

const renderAction = (action: PieceAction, index: number, model: HudModel) => {
  const attributes = `data-action="${index}" aria-pressed="${action.isArmed ?? false}" ${action.blocker ? "disabled" : ""} title="${action.blocker ?? action.label}"`;
  const key = `<kbd>${index + 1}</kbd>`;
  if (action.icon === "hold") return `<button type="button" class="cmd" ${attributes}>${icon("hold")}<span>${action.label} ${key}</span></button>`;
  return `<button type="button" class="kind" ${attributes}>${action.makes ? picture(action.makes) : icon(action.icon!)}<b>${action.label}</b>${
    action.makes ? renderCost(action.makes, model) : `<span class="cost"></span>`}${key}</button>`;
};

const renderStrip = (piece: Piece, model: HudModel) => {
  const { state, actions, hint } = model;
  const rules = pieceRules(piece.kind);
  const supply = supplyOf(state, piece);
  const weapon = rules.weapon;
  const isBase = piece.kind === "command-center";
  const stats = [
    rules.category === "unit" ? stat("Units", piece.count, SQUAD_MAX) + stat("Moves", piece.moves, rules.moves) : "",
    weapon ? stat("Attack", piece.count * weapon.damage) + stat("Range", weapon.minRange === weapon.maxRange ? weapon.maxRange : `${weapon.minRange}–${weapon.maxRange}`) : "",
    piece.mining ? stat("Titanium", `+${miningIncomeOf(piece)}`) : isBase ? stat("Titanium", `+${ECONOMY.commandCenterIncome}`) : "",
    supply > 0 ? stat("Energy", `+${supply}`) : "",
  ].join("");
  const buttons = actions.map((action, index) => ({ action, html: renderAction(action, index, model) }));
  const kinds = buttons.filter(({ action }) => action.icon !== "hold");
  const makers = actions.filter(({ makes }) => makes);
  const text = kinds.length === 0 ? undefined : hint ?? (piece.mining ? "Mining every turn until it moves" : blockerText(makers) ?? rules.role);
  return `
    <div class="pic">${picture(piece.kind)}</div>
    <div class="who">
      <div class="row"><b>${rules.name}</b><span class="num">${piece.hp}<small>HP</small></span></div>
      <div class="hp"><i style="width:${(piece.hp / maxHpOf(piece)) * 100}%"></i></div>
      ${text ? `<p>${text}</p>` : ""}
    </div>
    ${isBase && kinds.length > 0 ? "" : `<div class="stats">${stats}</div>`}
    ${kinds.length > 0 ? `<div class="kinds">${kinds.map(({ html }) => html).join("")}</div>` : ""}
    ${buttons.filter(({ action }) => action.icon === "hold").map(({ html }) => html).join("")}`;
};

const lossText = (piece: Piece, hp: number, losses: number) =>
  hp === 0 ? "Destroyed" : !isUnit(piece) ? `${hp} HP left` : losses > 0 ? `${units(losses)} lost` : "No units lost";

const renderForecast = ({ attacker, target, result }: Forecast) => {
  const max = maxHpOf(target);
  const { counter } = result;
  const effects = result.modifiers.map(({ label, factor }) =>
    `<div class="facts"><span>${label}</span><span class="${factor > 1 ? "is-good" : "is-bad"}">${factor > 1 ? "+" : "−"}${Math.round(Math.abs(factor - 1) * 100)}%</span></div>`);
  return `<div class="cast pane">
    <header><span>${pieceRules(target.kind).name}</span>${isUnit(target) ? `<span class="num">${target.count}<small>${target.count === 1 ? "unit" : "units"}</small></span>` : ""}</header>
    <div class="body">
      <div class="big">
        <div><span class="label">HP left</span><span class="num">${result.targetHp}<small>/${max}</small></span></div>
        <div><span class="label">Damage</span><span class="num harm">${result.damage}</span></div>
      </div>
      <div class="toll"><i class="keep" style="width:${(result.targetHp / max) * 100}%"></i><i class="lose" style="width:${((target.hp - result.targetHp) / max) * 100}%"></i></div>
      <div class="facts"><span>${lossText(target, result.targetHp, result.losses)}</span>${counter ? "" : "<span>No return fire</span>"}</div>
      ${counter ? `<div class="facts"><span>Strikes back for ${counter.damage}</span><span class="${counter.losses > 0 ? "is-bad" : ""}">${lossText(attacker, counter.attackerHp, counter.losses)}</span></div>` : ""}
      ${effects.join("")}
    </div>
  </div>`;
};

/** Plain ground is worth no panel. */
const renderTile = ({ tile, titanium, piece, moveCost, joining }: TileInspection) => {
  const rules = terrainRules(tile.terrain);
  const facts: string[] = [];
  if (tile.feature === "deposit") facts.push(titanium ? `${titanium} titanium left` : "Mined out");
  else {
    if (rules.moveCost === undefined) facts.push("Blocks movement and sight");
    if (rules.moveCost !== undefined && rules.moveCost > 1) facts.push(`${rules.moveCost} moves to enter`);
    if (rules.elevation === 1) facts.push(`${CLIMB_COST} more move to climb`, `${HIGH_GROUND * 100}% more damage downhill, ${HIGH_GROUND * 100}% less from below`);
    if (rules.cover > 0) facts.push(`${rules.cover * 100}% less damage taken`);
    if (tile.feature === "vent") facts.push(`A Solar Array here gives ${ECONOMY.ventSupply} more energy`);
  }
  if (piece && joining) facts.push(`<span class="is-move">${units(joining)} can join, making ${piece.count + joining} of ${SQUAD_MAX}</span>`);
  else if (moveCost && facts.length > 0) facts.push(`<span class="is-move">Move here for ${moveCost}</span>`);
  if (facts.length === 0) return "";
  const title = tile.feature === "deposit" ? "Titanium Deposit" : tile.feature === "vent" ? "Solar vent" : rules.name;
  return `<b>${title}</b>${facts.map((fact) => (fact.startsWith("<") ? fact : `<span>${fact}</span>`)).join("")}`;
};

const renderDeed = (deed: Deed, index: number, { mode, viewer, isOurTurn }: HudModel) => {
  const other: Owner = deed.by === 0 ? 1 : 0;
  const name = (owner: Owner, text: string) => `<span data-side="${sideOf(owner, mode, viewer)}">${text}</span>`;
  const [sign, rest] = deed.type === "attacked"
    ? [icon("attack"), `${name(other, pieceRules(deed.targetKind).name)}<span>${deed.isDestroyed ? "Destroyed" : `−${deed.damage}`}</span>`]
    : deed.type === "moved" ? [icon("moves"), `<span>${deed.path.length - 1} ${deed.path.length === 2 ? "tile" : "tiles"}</span>`]
    : [icon("add"), `<span>${deed.type === "built" ? "Built" : "Trained"}</span>`];
  const who = deed.type === "attacked" && deed.attackers > 1 ? `${deed.attackers} attacks` : pieceRules(deed.kind).name;
  return `<button type="button" class="pane" data-deed="${index}" ${isOurTurn ? "" : "disabled"}>${name(deed.by, who)}${sign}${rest}</button>`;
};

/** Draws the interface around the board from one model, and reports what the player presses. */
export class Hud {
  private readonly root = requireElement("#hud");
  private readonly bar = requireElement("#bar");
  private readonly strip = requireElement("#strip");
  private readonly tile = requireElement("#tile");
  private readonly feed = requireElement("#feed");
  private readonly forecast = requireElement("#forecast");
  private readonly endTurn = requireElement<HTMLButtonElement>("#end-turn");
  private readonly nextReady = requireElement<HTMLButtonElement>("#next-ready");
  private readonly skip = requireElement<HTMLButtonElement>("#skip");
  private readonly cancelAttack = requireElement("#cancel-attack");
  private readonly confirmAttack = requireElement("#confirm-attack");
  private readonly waiting = requireElement("#waiting");
  private readonly outcome = requireElement("#outcome");
  private readonly viewResult = requireElement("#view-result");
  private readonly rendered = new Map<HTMLElement, string>();
  private actions: readonly PieceAction[] = [];
  private deeds: readonly Deed[] = [];

  constructor(handlers: HudHandlers) {
    this.endTurn.addEventListener("click", handlers.advance);
    this.skip.addEventListener("click", handlers.advance);
    this.nextReady.addEventListener("click", handlers.nextReady);
    this.confirmAttack.addEventListener("click", handlers.attack);
    this.cancelAttack.addEventListener("click", handlers.cancel);
    requireElement("#play-again").addEventListener("click", handlers.playAgain);
    requireElement("#play-new").addEventListener("click", handlers.newMap);
    requireElement("#leave-result").addEventListener("click", handlers.leave);
    requireElement("#view-board").addEventListener("click", () => this.look(true));
    this.viewResult.addEventListener("click", () => this.look(false));
    this.strip.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-action]");
      if (button) this.runAction(Number(button.dataset.action));
    });
    this.feed.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>("[data-deed]");
      if (button) handlers.visit(this.deeds[Number(button.dataset.deed)]!);
    });
  }

  runAction(index: number) {
    const action = this.actions[index];
    if (action && !action.blocker) action.run();
  }

  render(model: HudModel) {
    const { state, mode, isOurTurn, isConnected, hasPlayback, readyCount, selected, forecast } = model;
    const isAimed = forecast?.isAimed ?? false;
    const isOver = state.winner !== undefined;
    this.actions = model.actions;
    this.deeds = model.deeds;
    this.root.dataset.view = isOver ? "end" : "play";
    // On a phone what the player is choosing needs the room.
    this.root.classList.toggle("is-choosing", Boolean(selected) && isOurTurn);
    this.replace(this.bar, renderBar(model));
    this.replace(this.strip, selected && !isAimed ? renderStrip(selected, model) : "");
    this.strip.classList.toggle("is-wide", model.actions.some(({ icon: name }) => name !== "hold"));
    if (selected) this.strip.dataset.side = sideOf(selected.owner, mode, model.viewer);
    this.replace(this.tile, model.tile ? renderTile(model.tile) : "");
    this.replace(this.feed, model.deeds.map((deed, index) => renderDeed(deed, index, model)).join(""));
    this.replace(this.forecast, forecast ? renderForecast(forecast) : "");
    this.forecast.hidden = !forecast || isOver;
    this.forecast.classList.toggle("is-docked", isAimed);
    if (isAimed) this.forecast.style.transform = "";

    this.cancelAttack.hidden = this.confirmAttack.hidden = !isAimed;
    this.nextReady.hidden = this.endTurn.hidden = isAimed || !isOurTurn || !isConnected;
    this.nextReady.toggleAttribute("disabled", readyCount === 0);
    // Not `disabled`, which would hide further presses from the match.
    this.endTurn.setAttribute("aria-disabled", String(model.isPausing));
    this.replace(this.endTurn.querySelector("small")!, readyCount > 0 ? `${readyCount} ready` : "All done");
    this.skip.hidden = isOurTurn || !hasPlayback;
    this.waiting.hidden = isConnected && (isOurTurn || hasPlayback);
    this.waiting.lastElementChild!.textContent = isConnected ? `Waiting for ${model.rival}` : "Reconnecting";
    this.renderOutcome(model);
  }

  /** Puts the forecast beside its target, between the two points given on either side of it. */
  placeForecast(left: { x: number; y: number }, right: { x: number; y: number }) {
    const { width, height } = this.forecast.firstElementChild!.getBoundingClientRect();
    const x = right.x + width + 8 < window.innerWidth ? right.x : Math.max(8, left.x - width);
    const y = Math.max(76, Math.min(window.innerHeight - height - 100, right.y - height / 2));
    this.forecast.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }

  /** How many pixels of a point of the board the panel at the bottom hides. */
  hiddenBy({ x, y }: { x: number; y: number }) {
    const panel = this.forecast.classList.contains("is-docked") ? this.forecast : this.strip;
    const { right, top, height } = panel.getBoundingClientRect();
    return height > 0 && x < right + PIECE_MARGIN ? Math.max(0, y + PIECE_MARGIN - top) : 0;
  }

  private look(isLooking: boolean) {
    this.root.classList.toggle("is-looking", isLooking);
    this.viewResult.hidden = !isLooking;
    (isLooking ? this.viewResult : requireElement("#view-board")).focus({ preventScroll: true });
  }

  private renderOutcome({ state, mode, viewer, rival }: HudModel) {
    const { winner } = state;
    if (this.outcome.hidden === (winner === undefined)) return;
    this.outcome.hidden = winner === undefined;
    this.root.classList.remove("is-looking");
    this.viewResult.hidden = true;
    if (winner === undefined) return;
    const won = winner === viewer;
    const isForfeit = state.pieces.some(({ kind, owner }) => kind === "command-center" && owner !== winner);
    this.outcome.dataset.side = sideOf(winner, mode, viewer);
    this.root.classList.toggle("is-lost", !won && mode !== "hotseat");
    this.outcome.querySelector("h2")!.textContent = mode === "hotseat" ? `Player ${winner + 1} wins` : won ? "Victory" : "Defeat";
    const loser = mode === "hotseat" ? `Player ${2 - winner}’s` : mode === "ai" ? "Enemy" : `${rival}’s`;
    this.outcome.querySelector("p > span")!.textContent = isForfeit
      ? won ? `${rival} gave up the match` : `You were away for too long, so ${rival} won`
      : won || mode === "hotseat" ? `${loser} Command Center destroyed on turn ${state.turn}` : `Your Command Center fell on turn ${state.turn}`;
    // Online the lobby offers a rematch in place of these.
    requireElement("#play-again").hidden = requireElement("#play-new").hidden = mode === "online";
  }

  /** Skips unchanged regions, so hovering does not restart transitions, drop a press or lose the focus. */
  private replace(element: HTMLElement, html: string) {
    if (this.rendered.get(element) === html) return;
    this.rendered.set(element, html);
    const focused = element.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.action : undefined;
    element.innerHTML = html;
    if (focused !== undefined) element.querySelector<HTMLElement>(`[data-action="${focused}"]`)?.focus();
  }
}
