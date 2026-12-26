import {
  findPath, hexKey, LocalTurnSession, pathTo, sameHex, type Hex, type TurnSession, type TurnUpdate,
} from "./hex-core";
import { chooseAction } from "./dune77/ai";
import { forecastAttack } from "./dune77/combat";
import { tileAt } from "./dune77/map";
import { BUILDING_KINDS, pieceRules, UNIT_KINDS, type BuildingKind, type UnitKind } from "./dune77/pieces";
import { damageOf, deedsOf, recapOf, type Deed } from "./dune77/recap";
import {
  attackOptions, buildingBlocker, buildingSites, hexSkirmish, isReady, isUnit, maxHpOf, miningOptions, moveOptions, pieceAt,
  pieceById, stepCostFor, targetsFrom, trainingBlocker, trainingSites, transferSize,
} from "./dune77/rules";
import type { GameAction, GameEvent, GameState, Owner, Piece } from "./dune77/state";
import { COLORS } from "./dune77/view/look";
import { MatchView } from "./dune77/view/matchView";
import type { Models } from "./dune77/view/models";
import type { OverlayArea, OverlayMark } from "./hex-render";
import type { Forecast, Hud, PieceAction, TileInspection } from "./ui/hud";
import { PieceLabels } from "./ui/labels";
import { PRESS, sideOf, type LocalMode, type MatchMode } from "./ui/shared";
import type { Tips } from "./ui/tips";

export type MatchSession = TurnSession<GameState, GameAction, GameEvent>;

export const createLocalSession = (seed: number, mode: LocalMode): MatchSession => new LocalTurnSession({
  definition: hexSkirmish,
  setup: { seed },
  seats: mode === "hotseat" ? [0, 1] : [0],
  agents: mode === "hotseat" ? undefined : new Map([[1, chooseAction]]),
});

/** An order waiting for the player to pick a hex. */
type Targeting =
  | { readonly type: "train"; readonly kind: UnitKind }
  | { readonly type: "build"; readonly kind: BuildingKind };

/** The opponent's turn plays faster than the player's own actions. */
const OPPONENT_SPEED = 1.5;
/** With many actions waiting, all but attacks play faster still, so that late turns do not drag. */
const SPEED_PER_WAITING = 0.15;
const MAX_SPEED = 3;
/** Shows whose turn it is, also when nothing of it happens in view. */
const TURN_BEAT = 0.6;
/** A second press this soon, in milliseconds, belongs to a double click. */
const DOUBLE_PRESS_MS = 300;
/** The parts of the screen the interface covers while a turn is played, on a phone, on anything larger, and on a phone on its side. */
const PHONE_INSET = { top: 68, bottom: 170 };
const INSET = { top: 76, bottom: 100 };
const LOW_INSET = { top: 56, bottom: 64 };
/** What a tip under the bar takes on top of that. */
const TIP_HEIGHT = 80;
/** Ending a turn takes this long a pause first, in milliseconds, so presses meant for the opponent's turn cannot end the next one. */
const END_TURN_PAUSE_MS = 1000;

export interface MatchOptions {
  readonly session: MatchSession;
  readonly mode: MatchMode;
  readonly canvas: HTMLCanvasElement;
  readonly labels: HTMLElement;
  readonly models: Models;
  readonly hud: Hud;
  readonly tips: Tips;
  /** The online opponent's name. */
  readonly rival: string;
  /** Two players share the screen, and it is now this one's turn. */
  readonly onHandover: (owner: Owner) => void;
}

/**
 * One match on screen: turns pointer and keys into actions for the session, and plays the
 * session's updates back in order. It never works out results itself, so it does not matter
 * whether they come from this process or a server.
 */
export class Match {
  readonly view: MatchView;
  readonly session: MatchSession;
  /** The state on screen, which trails the session while updates play. */
  private shown: GameState;
  private readonly queue: TurnUpdate<GameState, GameEvent>[] = [];
  private isPlaying = false;
  /** How fast the update now on screen plays. */
  private speed = 1;
  /** When End turn was last pressed. */
  private pressedAt = -Infinity;
  /** When the turn was last ended here, or passed on screen. */
  private passedAt = -Infinity;
  /** Whether the interface shows that End turn ignores presses. */
  private showsPause = false;
  /** What has happened in the turn on screen, and what is happening right now. */
  private deeds: Deed[] = [];
  private underWay?: Deed;
  /** What the opponent did in the turn before this one, until the player gives an order. */
  private recap: readonly Deed[] = [];
  /** How far the opponent's turn has played, where its length is known. */
  private progress?: { move: number; readonly of: number };
  private isDisposed = false;
  /** The last order, which a server takes a moment to answer. It is settled once the session has moved past `version`. */
  private order?: { readonly version: number; readonly type: GameAction["type"] };
  private selectedId?: number;
  private targeting?: Targeting;
  /** The enemy a finger has picked, which is attacked only once the player confirms. */
  private aimedId?: number;
  private hovered?: Hex;
  private pointer?: { clientX: number; clientY: number };
  private readonly labels: PieceLabels;
  private readonly mode: MatchMode;
  private readonly hud: Hud;
  private readonly tips: Tips;
  private readonly rival: string;
  private readonly onHandover: MatchOptions["onHandover"];
  private readonly listeners = new AbortController();
  private readonly unsubscribe: () => void;

  constructor({ session, mode, canvas, labels, models, hud, tips, rival, onHandover }: MatchOptions) {
    this.session = session;
    this.mode = mode;
    this.hud = hud;
    this.tips = tips;
    this.rival = rival;
    this.onHandover = onHandover;
    this.shown = session.getSnapshot().state;
    labels.replaceChildren();
    this.labels = new PieceLabels(labels, (owner) => sideOf(owner, mode, this.viewer));
    const isLow = canvas.clientHeight <= 480;
    const { top, bottom } = canvas.clientWidth < 700 ? PHONE_INSET : isLow ? LOW_INSET : INSET;
    this.view = new MatchView({
      canvas, models, state: this.shown, home: this.viewer, inset: { top: tips.teaches && !isLow ? top + TIP_HEIGHT : top, bottom },
      onClick: (event) => this.click(this.view.pick(event, this.shown.pieces), event.pointerType !== "mouse"),
      onFloat: (text, at, tone) => this.labels.float(text, at, tone),
    });
    this.unsubscribe = session.subscribe((update) => {
      this.queue.push(update);
      void this.playQueue();
    });
    const { signal } = this.listeners;
    // A finger does not hover: what it last pressed stays marked.
    canvas.addEventListener("pointermove", ({ clientX, clientY, pointerType }) => {
      if (pointerType === "mouse") this.pointer = { clientX, clientY };
    }, { signal });
    canvas.addEventListener("pointerleave", ({ pointerType }) => {
      if (pointerType !== "mouse") return;
      this.pointer = undefined;
      this.hover(undefined);
    }, { signal });
    // The first tip is about this squad.
    if (tips.teaches === "move" && this.canAct) {
      this.selectedId = this.shown.pieces.find(({ owner, kind }) => owner === this.viewer && kind === "ghostrunner")?.id;
    }
    this.refresh();
  }

  /** Whether everything that has happened is on screen. */
  get isSettled() {
    return !this.isPlaying;
  }

  update(seconds: number) {
    this.view.update(seconds, this.speed);
    this.labels.update(this.view);
    if (this.isPausing !== this.showsPause) this.refresh();
    // Once per frame rather than per event: picking tests the ray against the whole board.
    if (this.pointer && !this.view.camera.isDragging) {
      this.hover(this.view.pick(this.pointer, this.shown.pieces));
      this.pointer = undefined;
    }
    const forecast = this.forecast;
    if (forecast && !forecast.isAimed) this.hud.placeForecast(...this.view.besidePoints(forecast.target));
  }

  /** Whether leaving now gives up anything: a match that is not decided, and that has begun or has someone else in it. */
  get isUnderWay() {
    const { state, version } = this.session.getSnapshot();
    return state.winner === undefined && (version > 0 || this.mode === "online");
  }

  /** The turn on screen. */
  get turn() {
    return this.shown.turn;
  }

  /** Ends the turn, or while the opponent's plays, jumps to its end. */
  advance() {
    const now = performance.now();
    const { isPausing } = this;
    this.pressedAt = now;
    const { state } = this.session.getSnapshot();
    // The player's own last move may still be playing, which is no reason to make them wait. A
    // second press finds the session ahead by a turn, and skips instead of ending another one.
    if (this.isOurTurn && state.active === this.shown.active && state.turn === this.shown.turn) {
      if (isPausing || !this.session.isConnected) return;
      this.passedAt = now;
      this.dispatch({ type: "end-turn" });
    } else if (now - this.passedAt > DOUBLE_PRESS_MS) this.skip();
  }

  /** Shows the result of everything still waiting to play. */
  skip() {
    if (!this.isPlaying) return;
    this.view.timeline.finish();
  }

  /** Selects the next piece that waits for orders, after the selected one. */
  nextReady() {
    if (!this.canAct) return;
    const ready = this.shown.pieces.filter((piece) => isReady(this.shown, piece));
    const next = ready.find(({ id }) => id > (this.selectedId ?? 0)) ?? ready[0];
    if (!next) return;
    this.select(next);
    this.view.focus(next);
  }

  /** Steps back once: out of an attack or picking a hex, then out of the selection. False when there is nothing to step out of. */
  cancel() {
    if (this.aimedId !== undefined) this.aimedId = undefined;
    else if (this.targeting) this.targeting = undefined;
    else if (this.selectedId !== undefined) this.selectedId = undefined;
    else return false;
    this.refresh();
    return true;
  }

  /** Carries out the attack a finger has picked. */
  attack() {
    const forecast = this.forecast;
    if (forecast) this.dispatch({ type: "attack", piece: forecast.attacker.id, target: forecast.target.id });
  }

  /** Moves the view to where something happened. */
  visit(deed: Deed) {
    this.view.focus(deed.at);
  }

  select(piece: Piece | undefined) {
    this.selectedId = piece?.id;
    this.targeting = this.aimedId = undefined;
    this.refresh();
    if (piece) this.uncover(piece);
  }

  dispose() {
    this.isDisposed = true;
    this.unsubscribe();
    this.session.dispose();
    this.listeners.abort();
    this.view.dispose();
  }

  /** Whether the turn on screen is played here, even while its last action still plays. */
  private get isOurTurn() {
    return this.shown.winner === undefined && this.session.seats.includes(this.shown.active);
  }

  /** Whether End turn ignores presses: it waits for an answer, or they may still be meant for the opponent's turn. */
  private get isPausing() {
    return this.isOurTurn && (this.awaited === "end-turn"
      || performance.now() - Math.max(this.pressedAt, this.passedAt) < END_TURN_PAUSE_MS);
  }

  private get canAct() {
    return this.isSettled && this.isOurTurn && this.session.isConnected && !this.awaited;
  }

  /** The order still waiting for an answer. */
  private get awaited() {
    return this.order?.version === this.session.getSnapshot().version ? this.order.type : undefined;
  }

  /** Whose side of the match the interface takes. */
  private get viewer(): Owner {
    const [seat, other] = this.session.seats;
    return other !== undefined ? this.shown.active : seat === 1 ? 1 : 0;
  }

  private get selected() {
    return this.selectedId === undefined ? undefined : pieceById(this.shown, this.selectedId);
  }

  private dispatch(action: GameAction) {
    const order = { version: this.session.getSnapshot().version, type: action.type };
    this.order = order;
    this.targeting = this.aimedId = undefined;
    this.recap = [];
    this.tips.learn(action.type);
    void this.session.dispatch(action).then((result) => {
      if (result.ok) return;
      if (this.order === order) this.order = undefined;
      // The interface offers only legal actions, so a refusal is a bug worth seeing. A dropped connection is not.
      if (this.session.isConnected) console.error(`Refused ${action.type}: ${result.reason}`);
      if (!this.isDisposed) this.refresh();
    });
    // A server takes a moment to answer, in which nothing else can be ordered.
    this.refresh();
  }

  private async playQueue() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    const { timeline } = this.view;
    for (let update = this.queue.shift(); update && !this.isDisposed; update = this.queue.shift()) {
      this.speed = this.isOurTurn ? 1
        : update.events.some(({ type }) => type === "attacked") ? OPPONENT_SPEED
        : Math.min(MAX_SPEED, OPPONENT_SPEED + this.queue.length * SPEED_PER_WAITING);
      const passesTurn = this.shown.active !== update.snapshot.state.active;
      if (this.progress && !passesTurn) this.progress.move += 1;
      const deeds = deedsOf(update.events, this.shown, update.snapshot.state);
      this.underWay = deeds.at(-1);
      this.refresh();
      if (timeline.isFinishing) this.view.sync(update.snapshot.state);
      else await this.view.play(update, this.shown, this.isOurTurn);
      this.deeds.push(...deeds);
      this.shown = update.snapshot.state;
      // Whatever was on screen, the match ends where it was decided.
      if (this.shown.winner !== undefined && deeds[0]) this.view.focus(deeds[0].at);
      if (!passesTurn) continue;
      this.passedAt = performance.now();
      this.recap = this.deeds;
      this.deeds = [];
      this.progress = undefined;
      if (!this.isOurTurn) {
        this.recap = [];
        // The AI has decided its whole turn by now. The last action only ends it.
        const moves = this.queue.filter(({ snapshot: { state } }) => state.active === this.shown.active).length;
        if (this.mode === "ai" && moves > 0) this.progress = { move: 0, of: moves };
        this.refresh();
        this.speed = OPPONENT_SPEED;
        await timeline.wait(TURN_BEAT);
        continue;
      }
      // What the opponent did comes first.
      if (this.recap.length > 0 || this.mode === "hotseat") this.selectedId = undefined;
      if (this.mode === "hotseat" && this.shown.winner === undefined) {
        // The second player has not seen their own corner yet.
        if (this.shown.turn === 1) this.view.frameHome(this.shown, this.shown.active);
        this.onHandover(this.shown.active);
      }
      // Whoever skipped has not been shown the attacks.
      const struck = this.recap.filter(({ type }) => type === "attacked");
      if (timeline.isFinishing && struck[0] && !struck.some(({ at }) => this.view.isInView(at))) this.view.focus(struck[0].at);
    }
    this.isPlaying = false;
    this.underWay = undefined;
    timeline.resume();
    if (!this.isDisposed) this.refresh();
  }

  /** Moves the view up when the panel about these hexes would cover them. */
  private uncover(...hexes: readonly Hex[]) {
    const hidden = Math.max(...hexes.map((hex) => this.hud.hiddenBy(this.view.project(this.view.groundPoint(hex)))));
    if (hidden > 0) this.view.camera.pan(0, hidden);
  }

  private hover(hex: Hex | undefined) {
    if (hex === this.hovered || (hex && this.hovered && sameHex(hex, this.hovered))) return;
    this.hovered = hex;
    this.refresh();
  }

  private click(hex: Hex | undefined, isTouch: boolean) {
    if (!hex) return this.select(undefined);
    this.hovered = hex;
    const piece = this.selected;
    const occupant = pieceAt(this.shown, hex);
    if (this.canAct && piece?.owner === this.shown.active) {
      if (this.targeting) {
        const { type, kind } = this.targeting;
        const isSite = this.targetingSites(piece).some((site) => sameHex(site, hex));
        if (!isSite) return void this.cancel();
        return this.dispatch(type === "train" ? { type, piece: piece.id, kind, at: hex } : { type, piece: piece.id, kind, at: hex });
      }
      if (occupant && attackOptions(this.shown, piece).some(({ id }) => id === occupant.id)) {
        if (!isTouch) return this.dispatch({ type: "attack", piece: piece.id, target: occupant.id });
        // A mouse shows the forecast on the way to the target. A finger has not seen it yet.
        this.aimedId = occupant.id;
        this.refresh();
        return this.uncover(piece, occupant);
      }
      if (moveOptions(this.shown, piece).has(hexKey(hex))) return this.dispatch({ type: "move", piece: piece.id, to: hex });
      if (miningOptions(this.shown, piece).some((deposit) => sameHex(deposit, hex))) {
        return this.dispatch({ type: "mine", piece: piece.id, deposit: hex });
      }
    }
    this.select(occupant);
  }

  private targetingSites(piece: Piece) {
    if (!this.targeting) return [];
    return this.targeting.type === "train"
      ? trainingSites(this.shown, piece, this.targeting.kind) : buildingSites(this.shown, piece);
  }

  private pieceActions(piece: Piece): PieceAction[] {
    if (!this.isOurTurn || piece.owner !== this.shown.active) return [];
    const order = (action: GameAction) => {
      if (this.canAct) this.dispatch(action);
    };
    const arm = (targeting: Targeting) => () => {
      if (!this.canAct) return;
      this.targeting = this.targeting?.kind === targeting.kind ? undefined : targeting;
      this.aimedId = undefined;
      this.refresh();
    };
    if (piece.kind === "command-center") {
      return UNIT_KINDS.map((kind) => ({
        label: pieceRules(kind).name, makes: kind, isArmed: this.targeting?.kind === kind,
        blocker: trainingBlocker(this.shown, piece, kind)
          ?? (trainingSites(this.shown, piece, kind).length === 0 ? "No room beside it" : undefined),
        run: arm({ type: "train", kind }),
      }));
    }
    if (!isUnit(piece)) return [];
    const actions: PieceAction[] = [];
    if (piece.kind === "scout-drone") {
      const [deposit] = miningOptions(this.shown, piece);
      actions.push({
        label: "Mine", icon: "mine",
        blocker: piece.mining ? "Mining already" : deposit ? undefined : piece.acted ? "Already acted this turn" : "Move beside a Titanium Deposit",
        run: () => deposit && order({ type: "mine", piece: piece.id, deposit }),
      });
      for (const kind of [...BUILDING_KINDS].reverse()) {
        actions.push({
          label: pieceRules(kind).name, makes: kind, isArmed: this.targeting?.kind === kind,
          blocker: buildingBlocker(this.shown, piece, kind)
            ?? (buildingSites(this.shown, piece).length === 0 ? "No open ground beside it" : undefined),
          run: arm({ type: "build", kind }),
        });
      }
    }
    const rules = pieceRules(piece.kind);
    const repairs = rules.category === "unit" && piece.moves === rules.moves && !piece.acted && piece.hp < maxHpOf(piece);
    actions.push({
      label: repairs ? "Repair" : "Hold", icon: "hold", blocker: piece.moves > 0 || !piece.acted ? undefined : "Nothing left to do this turn",
      run: () => order({ type: "hold", piece: piece.id }),
    });
    return actions;
  }

  /** What the selection would do to the enemy a finger has picked, or else to the one under the pointer. */
  private get forecast(): Forecast | undefined {
    const attacker = this.selected;
    if (!attacker || !this.canAct || this.targeting || attacker.owner !== this.shown.active) return undefined;
    const isAimed = this.aimedId !== undefined;
    const target = isAimed ? pieceById(this.shown, this.aimedId!) : this.hovered && pieceAt(this.shown, this.hovered);
    if (!target || !attackOptions(this.shown, attacker).some(({ id }) => id === target.id)) return undefined;
    return { attacker, target, result: forecastAttack(this.shown.map, attacker, target), isAimed };
  }

  private tile(piece: Piece | undefined): TileInspection | undefined {
    const hex = this.hovered;
    const tile = hex && tileAt(this.shown.map, hex);
    if (!tile) return undefined;
    const occupant = pieceAt(this.shown, hex);
    const moveCost = piece && this.canAct && piece.owner === this.shown.active && !this.targeting
      ? moveOptions(this.shown, piece).get(hexKey(hex))?.cost
      : undefined;
    const isTrainee = piece && this.targeting?.type === "train" && this.targetingSites(piece).some((site) => sameHex(site, hex));
    const joining = !piece || !occupant ? undefined : isTrainee ? 1 : moveCost !== undefined ? transferSize(piece, occupant) : undefined;
    return { tile, piece: occupant, titanium: this.shown.deposits[hexKey(hex)], moveCost, joining };
  }

  /** Redraws the overlay and interface from the shown state and the player's intent. */
  refresh() {
    const { shown } = this;
    this.showsPause = this.isPausing;
    const piece = this.selected;
    if (!piece) this.selectedId = undefined;
    const isOurs = this.canAct && piece?.owner === shown.active;
    const { forecast } = this;
    const areas: OverlayArea[] = [];
    const marks: OverlayMark[] = [];
    /** Enemies the selected piece can hit, from here or from the hex under the pointer. */
    const targets = new Set<number>();
    const light = (hexes: readonly Hex[], color: number) => areas.push({ hexes, color, fill: 0.18, outline: 0.7, feather: 0.24 });
    let path: readonly Hex[] | undefined;
    let hint: string | undefined;

    if (piece && isOurs && this.targeting) {
      const sites = this.targetingSites(piece);
      light(sites, COLORS.range);
      hint = `${PRESS} a lit tile to ${this.targeting.type === "train" ? "place" : "build"} the ${pieceRules(this.targeting.kind).name}`;
    } else if (piece && isOurs) {
      const moves = moveOptions(shown, piece);
      const reachable = [...moves.values()].map(({ hex }) => hex);
      const deposits = Object.values(shown.map.tiles).filter(({ feature }) => feature === "deposit");
      // Without light against occupied hexes, or everything inside the range would look ringed.
      areas.push({
        hexes: reachable.filter((hex) => !pieceAt(shown, hex)), color: COLORS.range, fill: 0.16, outline: 0.35, feather: 0.2,
        yieldsTo: [...shown.pieces, ...deposits],
      });
      for (const hex of [...reachable.filter((other) => pieceAt(shown, other)), ...miningOptions(shown, piece)]) light([hex], COLORS.offer);
      for (const { id } of attackOptions(shown, piece)) targets.add(id);
      const reached = this.hovered && moves.get(hexKey(this.hovered));
      if (forecast) path = [piece, forecast.target];
      else if (reached) {
        path = pathTo(reached);
        // What the unit could hit from there decides many moves.
        if (!piece.acted && !pieceAt(shown, reached.hex)) {
          for (const { id } of targetsFrom(shown, piece, reached.hex)) targets.add(id);
        }
      } else if (this.hovered && isUnit(piece) && !pieceAt(shown, this.hovered)) {
        // Beyond this turn's reach: the way there, in fewer or more turns.
        path = findPath(piece, this.hovered, stepCostFor(shown, piece))?.path;
      }
    }
    if (forecast) light([forecast.target], COLORS.foe);
    // The opponent's turn as it plays; then, until the player's first order, what it came to.
    const deeds = this.isOurTurn ? this.recap : this.deeds;
    const struck = this.recap.filter(({ type }) => type === "attacked");
    const moved = this.isOurTurn ? recapOf(deeds).filter(({ type }) => type === "moved").at(-1) : this.underWay;
    for (const { at } of this.isOurTurn ? struck : this.underWay ? [this.underWay] : []) marks.push({ hex: at, color: COLORS.foe, shape: "rim" });
    if (piece) marks.push({ hex: piece, color: COLORS.selected, shape: "rim" });
    if (this.hovered && !forecast && !(piece && sameHex(piece, this.hovered))) marks.push({ hex: this.hovered, color: COLORS.glow, shape: "glow" });
    this.view.setOverlay({ areas, marks });
    if (path || moved?.type !== "moved") this.view.showPath(path, forecast ? "attack" : "move");
    else this.view.showPath(moved.path, "came");

    const readyCount = this.isOurTurn ? shown.pieces.filter((other) => isReady(shown, other)).length : 0;
    this.labels.render({ state: shown, targets, selected: this.selectedId, damage: damageOf(this.recap) });
    this.tips.show(this.isOurTurn && this.session.isConnected);
    this.hud.render({
      state: shown, mode: this.mode, viewer: this.viewer, rival: this.rival, isOurTurn: this.isOurTurn, readyCount, isPausing: this.showsPause,
      isConnected: this.session.isConnected, hasPlayback: !this.isOurTurn && (this.mode === "ai" || this.queue.length > 0),
      progress: this.isOurTurn ? undefined : this.progress, selected: piece, actions: piece ? this.pieceActions(piece) : [], hint,
      forecast, tile: forecast ? undefined : this.tile(piece), deeds: recapOf(deeds),
    });
  }
}
