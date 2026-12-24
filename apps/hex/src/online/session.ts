import type { RoomClient } from "@dune77/multiplayer/client";
import { generateMap, type HexMap } from "../dune77/map";
import { hexSkirmish } from "../dune77/rules";
import type { GameAction, GameEvent, GameState } from "../dune77/state";
import type { Seat, Snapshot, TurnSession, TurnUpdate } from "../hex-core";
import type { HexTypes, HexView } from "./protocol";

type Listener = (update: TurnUpdate<GameState, GameEvent>) => void;

/** One match in a room, which the server runs. The room outlasts it, for rematches. */
export class OnlineSession implements TurnSession<GameState, GameAction, GameEvent> {
  readonly seats: readonly Seat[];
  private readonly map: HexMap;
  private readonly listeners = new Set<Listener>();
  private readonly unsubscribe: () => void;
  private snapshot: Snapshot<GameState>;

  /** The room must have sent a view of this match. */
  constructor(private readonly client: RoomClient<HexTypes>, view: HexView) {
    this.seats = [view.owner];
    this.map = generateMap(view.seed);
    this.snapshot = this.toSnapshot(view);
    this.unsubscribe = client.subscribe(() => this.receive());
  }

  get isConnected() {
    return this.client.state.status === "connected";
  }

  getSnapshot() {
    return this.snapshot;
  }

  getLegalActions() {
    const { state } = this.snapshot;
    const seat = hexSkirmish.seatToMove(state);
    return seat !== undefined && this.seats.includes(seat) ? hexSkirmish.legalActions(state) : [];
  }

  dispatch(action: GameAction) {
    return this.client.send(action);
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  dispose() {
    this.unsubscribe();
    this.listeners.clear();
  }

  private receive() {
    const { view } = this.client.state;
    // The room announces more than actions, and once this match is decided any later view belongs to a rematch.
    if (!view || this.snapshot.state.winner !== undefined || view.version <= this.snapshot.version) return;
    // After a lost connection the actions in between are gone, so only their result can be shown.
    const events = view.version === this.snapshot.version + 1 ? view.events : [];
    this.snapshot = this.toSnapshot(view);
    for (const listener of this.listeners) listener({ events, snapshot: this.snapshot });
  }

  private toSnapshot({ version, state }: HexView): Snapshot<GameState> {
    return { version, state: { ...state, map: this.map } };
  }
}
