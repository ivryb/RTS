import type { ActionResult, Seat, TurnGameDefinition } from "./turnGame";

export interface Snapshot<State> {
  /** Actions applied since the start. A gap means updates were missed and the state must be replaced. */
  readonly version: number;
  readonly state: State;
}

/** One applied action: what happened, and the state afterwards. Without events, missed actions were caught up on. */
export interface TurnUpdate<State, Event> {
  readonly events: readonly Event[];
  readonly snapshot: Snapshot<State>;
}

export type DispatchResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * The seam between a match and everything that shows or plays it. The UI and renderer know only
 * this interface, so a session backed by a server can replace the local one unchanged:
 * `dispatch` is asynchronous because a server's answer is, and the opponent's actions arrive
 * through `subscribe` exactly like the player's own.
 */
export interface TurnSession<State, Action, Event> {
  /** The seats this client plays: one online or against an AI, both in hotseat. */
  readonly seats: readonly Seat[];
  /** Whether actions can be dispatched. A lost connection comes back by itself. */
  readonly isConnected: boolean;
  getSnapshot(): Snapshot<State>;
  /** What this client may do now; empty while another seat moves. */
  getLegalActions(): Action[];
  dispatch(action: Action): Promise<DispatchResult>;
  /** Updates arrive in version order. Returns the unsubscribe function. */
  subscribe(listener: (update: TurnUpdate<State, Event>) => void): () => void;
  dispose(): void;
}

/** Plays a seat: given a state in which it is to move, returns one legal action. */
export type TurnAgent<State, Action> = (state: State) => Action;

export interface LocalTurnSessionOptions<Setup, State, Action, Event> {
  readonly definition: TurnGameDefinition<Setup, State, Action, Event>;
  readonly setup: Setup;
  /** Where to go on from, instead of from the start. */
  readonly snapshot?: Snapshot<State>;
  /** The seats people play here. Every other seat needs an agent. */
  readonly seats: readonly Seat[];
  readonly agents?: ReadonlyMap<Seat, TurnAgent<State, Action>>;
}

/**
 * Runs the rules in this process. When a dispatched action hands the turn to an agent, the agent
 * plays until it hands it back, and each of its actions is published as its own update.
 */
export class LocalTurnSession<Setup, State, Action, Event> implements TurnSession<State, Action, Event> {
  readonly seats: readonly Seat[];
  readonly isConnected = true;
  private readonly definition: TurnGameDefinition<Setup, State, Action, Event>;
  private readonly agents: ReadonlyMap<Seat, TurnAgent<State, Action>>;
  private readonly listeners = new Set<(update: TurnUpdate<State, Event>) => void>();
  private snapshot: Snapshot<State>;

  constructor({ definition, setup, snapshot, seats, agents = new Map() }: LocalTurnSessionOptions<Setup, State, Action, Event>) {
    this.definition = definition;
    this.seats = seats;
    this.agents = agents;
    this.snapshot = snapshot ?? { version: 0, state: definition.create(setup) };
  }

  getSnapshot() {
    return this.snapshot;
  }

  getLegalActions() {
    return this.isOurTurn() ? this.definition.legalActions(this.snapshot.state) : [];
  }

  async dispatch(action: Action): Promise<DispatchResult> {
    if (!this.isOurTurn()) return { ok: false, reason: "It is not your turn." };
    const result = this.commit(action);
    if (!result.ok) return result;
    this.playAgents();
    return { ok: true };
  }

  subscribe(listener: (update: TurnUpdate<State, Event>) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose() {
    this.listeners.clear();
  }

  private isOurTurn() {
    const seat = this.definition.seatToMove(this.snapshot.state);
    return seat !== undefined && this.seats.includes(seat);
  }

  private commit(action: Action): ActionResult<State, Event> {
    const result = this.definition.apply(this.snapshot.state, action);
    if (result.ok) {
      this.snapshot = { version: this.snapshot.version + 1, state: result.state };
      for (const listener of this.listeners) listener({ events: result.events, snapshot: this.snapshot });
    }
    return result;
  }

  private playAgents() {
    for (;;) {
      const seat = this.definition.seatToMove(this.snapshot.state);
      const agent = seat === undefined ? undefined : this.agents.get(seat);
      if (!agent) return;
      const result = this.commit(agent(this.snapshot.state));
      if (!result.ok) throw new Error(`Agent for seat ${seat} chose an illegal action: ${result.reason}`);
    }
  }
}
