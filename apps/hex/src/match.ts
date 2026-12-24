import {
  findPath, hexKey, LocalTurnSession, pathTo, sameHex, type Hex, type TurnSession, type TurnUpdate,
} from "./hex-core";
import { chooseAction } from "./dune77/ai";
import { forecastAttack } from "./dune77/combat";
import { tileAt } from "./dune77/map";
import { BUILDING_KINDS, pieceRules, UNIT_KINDS, type BuildingKind, type UnitKind } from "./dune77/pieces";
import {
  attackOptions, buildingBlocker, buildingSites, hexSkirmish, isReady, isUnit, maxHpOf, miningOptions, moveOptions, pieceAt,
  pieceById, stepCostFor, targetsFrom, trainingBlocker, trainingSites, transferSize,
} from "./dune77/rules";
import type { GameAction, GameEvent, GameState, Owner, Piece } from "./dune77/state";
import { COLORS } from "./dune77/view/look";
import { MatchView } from "./dune77/view/matchView";
import type { Models } from "./dune77/view/models";
import type { OverlayArea, OverlayMark } from "./hex-render";
import type { CardAction, Hud, Inspection, LocalMode, MatchMode } from "./ui/hud";
import { PieceLabels } from "./ui/labels";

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

export interface MatchOptions {
  readonly session: MatchSession;
  readonly mode: MatchMode;
  readonly canvas: HTMLCanvasElement;
  readonly labels: HTMLElement;
  readonly models: Models;
  readonly hud: Hud;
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
  private isSkipping = false;
  private isDisposed = false;
  /** The last order, which a server takes a moment to answer. It is settled once the session has moved past `version`. */
  private order?: { readonly version: number; readonly type: GameAction["type"] };
  private selectedId?: number;
  private targeting?: Targeting;
  private hovered?: Hex;
  private pointer?: { clientX: number; clientY: number };
  private readonly labels: PieceLabels;
  private readonly mode: MatchMode;
  private readonly hud: Hud;
  private readonly listeners = new AbortController();
  private readonly unsubscribe: () => void;

  constructor({ session, mode, canvas, labels, models, hud }: MatchOptions) {
    this.session = session;
    this.mode = mode;
    this.hud = hud;
    this.shown = session.getSnapshot().state;
    labels.replaceChildren();
    this.labels = new PieceLabels(labels);
    this.view = new MatchView({
      canvas, models, state: this.shown, home: this.viewer, inset: { top: 84, bottom: 26 },
      onClick: (event) => this.click(this.view.pick(event, this.shown.pieces)),
      onFloat: (text, at, tone) => this.labels.float(text, at, tone),
    });
    this.unsubscribe = session.subscribe((update) => {
      this.queue.push(update);
      void this.playQueue();
    });
    const { signal } = this.listeners;
    canvas.addEventListener("pointermove", ({ clientX, clientY }) => { this.pointer = { clientX, clientY }; }, { signal });
    canvas.addEventListener("pointerleave", () => { this.pointer = undefined; this.hover(undefined); }, { signal });
    this.refresh();
  }

  /** Whether everything that has happened is on screen. */
  get isSettled() {
    return !this.isPlaying;
  }

  update(seconds: number) {
    this.view.update(seconds, this.isOurTurn ? 1 : OPPONENT_SPEED);
    this.labels.update(this.view);
    // Once per frame rather than per event: picking tests the ray against the whole board.
    if (this.pointer && !this.view.camera.isDragging) {
      this.hover(this.view.pick(this.pointer, this.shown.pieces));
      this.pointer = undefined;
    }
  }

  /** Ends the turn, or while the opponent's plays, jumps to its end. */
  advance() {
    const { state } = this.session.getSnapshot();
    // The player's own last move may still be playing, which is no reason to make them wait. A
    // second press finds the session ahead by a turn, and skips instead of ending another one.
    if (this.isOurTurn && state.active === this.shown.active && state.turn === this.shown.turn) {
      if (this.awaited === "end-turn") return;
      this.targeting = undefined;
      this.dispatch({ type: "end-turn" });
    } else this.skip();
  }

  /** Shows the result of everything still waiting to play. */
  skip() {
    this.isSkipping = this.isPlaying;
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

  /** Steps back once: out of picking a hex, then out of the selection. */
  cancel() {
    if (this.targeting) this.targeting = undefined;
    else this.selectedId = undefined;
    this.refresh();
  }

  select(piece: Piece | undefined) {
    this.selectedId = piece?.id;
    this.targeting = undefined;
    this.refresh();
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
    void this.session.dispatch(action).then((result) => {
      if (result.ok) return;
      if (this.order === order) this.order = undefined;
      // The interface offers only legal actions, so a refusal is a bug worth seeing. A dropped connection is not.
      if (this.session.isConnected) console.error(`Refused ${action.type}: ${result.reason}`);
      if (!this.isDisposed) this.refresh();
    });
  }

  private async playQueue() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    for (let update = this.queue.shift(); update && !this.isDisposed; update = this.queue.shift()) {
      this.refresh();
      if (this.isSkipping) this.view.sync(update.snapshot.state);
      else await this.view.play(update, this.shown);
      const passedTurn = this.shown.active !== update.snapshot.state.active;
      this.shown = update.snapshot.state;
      if (passedTurn && this.mode === "hotseat") {
        this.selectedId = undefined;
        // The second player has not seen their own corner yet.
        if (this.shown.turn === 1) this.view.frameHome(this.shown, this.shown.active);
      }
    }
    this.isPlaying = this.isSkipping = false;
    if (!this.isDisposed) this.refresh();
  }

  private hover(hex: Hex | undefined) {
    if (hex === this.hovered || (hex && this.hovered && sameHex(hex, this.hovered))) return;
    this.hovered = hex;
    this.refresh();
  }

  private click(hex: Hex | undefined) {
    if (!hex) return this.select(undefined);
    this.hovered = hex;
    const piece = this.selected;
    const occupant = pieceAt(this.shown, hex);
    if (this.canAct && piece?.owner === this.shown.active) {
      if (this.targeting) {
        const { type, kind } = this.targeting;
        const isSite = this.targetingSites(piece).some((site) => sameHex(site, hex));
        this.targeting = undefined;
        if (!isSite) return this.refresh();
        return this.dispatch(type === "train" ? { type, piece: piece.id, kind, at: hex } : { type, piece: piece.id, kind, at: hex });
      }
      if (occupant && attackOptions(this.shown, piece).some(({ id }) => id === occupant.id)) {
        return this.dispatch({ type: "attack", piece: piece.id, target: occupant.id });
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

  private cardActions(piece: Piece): CardAction[] {
    if (!this.isOurTurn || piece.owner !== this.shown.active) return [];
    const order = (action: GameAction) => {
      if (this.canAct) this.dispatch(action);
    };
    const arm = (targeting: Targeting) => () => {
      if (!this.canAct) return;
      this.targeting = this.targeting?.kind === targeting.kind ? undefined : targeting;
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
    const actions: CardAction[] = [];
    if (piece.kind === "scout-drone") {
      const [deposit] = miningOptions(this.shown, piece);
      if (!piece.mining) {
        actions.push({
          label: "Mine", icon: "mine",
          blocker: deposit ? undefined : piece.acted ? "Already acted this turn" : "Move next to a Titanium Deposit",
          run: () => deposit && order({ type: "mine", piece: piece.id, deposit }),
        });
      }
      for (const kind of [...BUILDING_KINDS].reverse()) {
        actions.push({
          label: pieceRules(kind).name, makes: kind, isArmed: this.targeting?.kind === kind,
          blocker: buildingBlocker(this.shown, piece, kind)
            ?? (buildingSites(this.shown, piece).length === 0 ? "No open ground beside it" : undefined),
          run: arm({ type: "build", kind }),
        });
      }
    }
    if (piece.moves > 0 || !piece.acted) {
      const rules = pieceRules(piece.kind);
      const repairs = rules.category === "unit" && piece.moves === rules.moves && !piece.acted && piece.hp < maxHpOf(piece);
      actions.push({
        label: repairs ? "Hold and repair" : "Hold", icon: "hold",
        run: () => order({ type: "hold", piece: piece.id }),
      });
    }
    return actions;
  }

  private inspection(piece: Piece | undefined): Inspection | undefined {
    const hex = this.hovered;
    const tile = hex && tileAt(this.shown.map, hex);
    if (!tile) return undefined;
    const occupant = pieceAt(this.shown, hex);
    if (piece && occupant && this.canAct && piece.owner === this.shown.active
      && attackOptions(this.shown, piece).some(({ id }) => id === occupant.id)) {
      return { type: "combat", attacker: piece, target: occupant, forecast: forecastAttack(this.shown.map, piece, occupant) };
    }
    const moveCost = piece && this.canAct && piece.owner === this.shown.active && !this.targeting
      ? moveOptions(this.shown, piece).get(hexKey(hex))?.cost
      : undefined;
    const isTrainee = piece && this.targeting?.type === "train" && this.targetingSites(piece).some((site) => sameHex(site, hex));
    const joining = !piece || !occupant ? undefined : isTrainee ? 1 : moveCost !== undefined ? transferSize(piece, occupant) : undefined;
    return { type: "tile", tile, piece: occupant, titanium: this.shown.deposits[hexKey(hex)], moveCost, joining };
  }

  /** Redraws the overlay and interface from the shown state and the player's intent. */
  refresh() {
    const { shown } = this;
    const piece = this.selected;
    if (!piece) this.selectedId = undefined;
    const isOurs = this.canAct && piece?.owner === shown.active;
    const areas: OverlayArea[] = [];
    const marks: OverlayMark[] = [];
    /** Enemies the selected piece can hit, from here or from the hex under the pointer. */
    const targets = new Set<number>();
    /** Marks hexes that do something other than let a squad stand there. */
    const offer = (hexes: readonly Hex[]) => areas.push({ hexes, color: COLORS.offer, fill: 0.2, outline: 0.7, feather: 0.24 });
    let path: readonly Hex[] | undefined;
    let hint: string | undefined;

    if (piece && isOurs && this.targeting) {
      offer(this.targetingSites(piece));
      const { type, kind } = this.targeting;
      hint = type === "train" ? `Pick open ground for the ${pieceRules(kind).name}, or a squad to join.` : `Pick where to build the ${pieceRules(kind).name}.`;
    } else if (piece && isOurs) {
      const moves = moveOptions(shown, piece);
      const reachable = [...moves.values()].map(({ hex }) => hex);
      const deposits = Object.values(shown.map.tiles).filter(({ feature }) => feature === "deposit");
      // Without light against occupied hexes, or everything inside the range would look ringed.
      areas.push({
        hexes: reachable.filter((hex) => !pieceAt(shown, hex)), color: COLORS.range, fill: 0.16, outline: 0.35, feather: 0.2,
        yieldsTo: [...shown.pieces, ...deposits],
      });
      for (const hex of [...reachable.filter((other) => pieceAt(shown, other)), ...miningOptions(shown, piece)]) offer([hex]);
      for (const { id } of attackOptions(shown, piece)) targets.add(id);
      const reached = this.hovered && moves.get(hexKey(this.hovered));
      if (reached) {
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
    if (piece) marks.push({ hex: piece, color: COLORS.sunlit, shape: "rim" });
    if (this.hovered && !(piece && sameHex(piece, this.hovered))) marks.push({ hex: this.hovered, color: COLORS.glow, shape: "glow" });
    this.view.setOverlay({ areas, marks });
    this.view.showPath(path);

    const ready = new Set(this.isOurTurn ? shown.pieces.filter((other) => isReady(shown, other)).map(({ id }) => id) : []);
    this.labels.render(shown, targets, this.selectedId);
    this.hud.render({
      state: shown, mode: this.mode, viewer: this.viewer, isOurTurn: this.isOurTurn, readyCount: ready.size,
      isConnected: this.session.isConnected, hasPlayback: this.mode === "online" ? this.queue.length > 0 : !this.isOurTurn,
      selected: piece, actions: piece ? this.cardActions(piece) : [], hint, inspection: this.inspection(piece),
    });
  }
}
