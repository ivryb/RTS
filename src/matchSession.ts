import type { Outcome } from "@dune77/multiplayer";
import type { RoomClient } from "@dune77/multiplayer/client";
import type { Dune77Types, Dune77View } from "./multiplayer/protocol";
import {
  LocalUnitSimulation,
  SIMULATION_TICK_SECONDS,
  type DispatchResult,
  type BuildingState,
  type MatchResult,
  type PlayerCommand,
  type SimulationOptions,
  type SimulationEvent,
  type GameSimulation,
  type UnitState,
} from "./sim/units";
import type { TitaniumDepositState } from "./sim/harvesting";
import type { ExploredRows } from "./sim/fogOfWar";
import type { ConstructionTerrain } from "./sim/construction";
import { digestOf, type MatchRecord, type RecordedCommand } from "./sim/matchRecord";

export interface MatchFrame {
  version: number;
  tick: number;
  full: boolean;
  units: readonly UnitState[];
  buildings: readonly BuildingState[];
  titaniumDeposits?: readonly TitaniumDepositState[];
  playerTitanium?: Readonly<Record<string, number>>;
  removedUnitIds?: readonly string[];
  removedBuildingIds?: readonly string[];
  /** What the player had explored, from a server that remembers more than a page just loaded. */
  explored?: ExploredRows;
  events: readonly SimulationEvent[];
  matchResult?: MatchResult;
}

export interface CommandSubmission {
  commandId: string;
  status: "accepted" | "rejected" | "queued";
  serverTick?: number;
  duplicate?: boolean;
}

type CommandResult = Pick<DispatchResult, "accepted">;

export interface MatchSession {
  /** Settles once the match can start. A session without it can start at once. */
  readonly ready?: Promise<void>;
  /** Starts the match clock, or lets it run on after a pause, for a session whose clock runs on its own. */
  start?(): void;
  /** Stops that clock. A session driven by `advance` pauses by not being advanced. */
  pause?(): void;
  submit(command: PlayerCommand): CommandSubmission;
  advance(deltaSeconds: number): void;
  readFrame(afterVersion: number): MatchFrame | undefined;
  commandResult?(commandId: string): CommandResult | undefined;
  /** All it takes to restore the match as it stands; undefined once it is decided. */
  readonly record?: MatchRecord;
  /** Reports how much of a restored match has been replayed, from 0 to 1. */
  onReplay?: (share: number) => void;
  dispose?(): void;
}

/** The game has changed since the match was saved, so it cannot be restored. */
export class OutdatedMatchError extends Error {}

export class LocalMatchSession implements MatchSession {
  private accumulator = 0;
  private sequence = 0;
  private version = 1;
  private cachedFrame?: MatchFrame;

  constructor(
    private readonly playerId: string,
    private readonly simulation: GameSimulation,
  ) {}

  submit(command: PlayerCommand): CommandSubmission {
    const commandId = command.commandId ?? `${this.playerId}:${++this.sequence}`;
    const result = this.simulation.dispatch(this.playerId, { ...command, commandId });
    if (result.accepted && !result.duplicate) this.invalidateFrame();
    return submission(commandId, result);
  }

  advance(deltaSeconds: number) {
    if (this.simulation.matchResult) {
      this.accumulator = 0;
      return;
    }
    this.accumulator += deltaSeconds;
    while (this.accumulator >= SIMULATION_TICK_SECONDS) {
      this.simulation.step();
      this.accumulator -= SIMULATION_TICK_SECONDS;
      this.invalidateFrame();
      if (this.simulation.matchResult) {
        this.accumulator = 0;
        break;
      }
    }
  }

  readFrame(afterVersion: number) {
    if (afterVersion >= this.version) return undefined;
    if (!this.cachedFrame) {
      this.cachedFrame = {
        version: this.version,
        tick: this.simulation.currentTick,
        full: true,
        ...this.simulation.viewOf(this.playerId),
        events: this.simulation.drainEvents().filter(({ hiddenFrom }) => !hiddenFrom?.includes(this.playerId)),
        matchResult: this.simulation.matchResult,
      };
    }
    return this.cachedFrame;
  }

  dispose() {
    this.simulation.dispose();
  }

  private invalidateFrame() {
    this.version += 1;
    this.cachedFrame = undefined;
  }
}

export type LocalWorkerReply =
  /** With the commands that came since the last one. */
  | { type: "frame"; frame: MatchFrame; commands: readonly RecordedCommand[] }
  | { type: "replaying"; share: number }
  /** The orders of the record are not orders of this game. */
  | { type: "outdated" }
  | { type: "command-result"; result: DispatchResult };

/** This many frames waiting is a second's worth: nothing draws the match, as in a hidden tab or while it loads. */
const MAX_WAITING_FRAMES = 10;

interface RemoteFrame {
  version: number;
  view: Dune77View;
  events: SimulationEvent[];
  result?: Dune77Types["Result"];
}

/**
 * One match played in a multiplayer room, by the player this client is. The room outlasts the match,
 * so disposing of this does not leave the room, and a rematch gets a session of its own.
 */
export class RemoteMatchSession implements MatchSession {
  /** Owns this player's units and buildings. */
  readonly playerId: string;
  readonly seed: number;
  /** How the match ended. A room that is gone for good interrupts it too. */
  outcome?: Outcome<Dune77Types>;
  private view: Dune77View;
  private sequence = 0;
  private version = 0;
  private readonly frames: RemoteFrame[] = [];
  private readonly results = new Map<string, CommandResult>();
  private readonly unsubscribe: (() => void)[];

  /** The client must be in a running match. */
  constructor(private readonly client: RoomClient<Dune77Types>) {
    const { seat, view } = client.state;
    if (seat === undefined || !view) throw new Error("The room has no match to play");
    this.view = view;
    this.playerId = view.seats[seat]!;
    this.seed = view.seed;
    this.push(view);
    this.unsubscribe = [
      client.subscribe(() => this.follow()),
      // These belong to the view that has just arrived.
      client.onEvents((events) => this.frames.at(-1)?.events.push(...events)),
    ];
  }

  get status() {
    return this.client.state.status;
  }

  /** The match stands still until a player is back, this one or the opponent. */
  get waiting() {
    return !this.outcome && (this.status !== "connected" || Boolean(this.client.state.room?.paused));
  }

  /** Someone lost with a Command Center still standing: they left, or were away for too long. */
  get forfeited() {
    if (this.outcome?.type !== "completed") return false;
    const losers = this.outcome.result.defeated.map((seat) => this.view.seats[seat]);
    return Object.values(this.view.buildings).some(({ kind, ownerId, health }) =>
      kind === "command-center" && health > 0 && losers.includes(ownerId));
  }

  submit(command: PlayerCommand): CommandSubmission {
    const commandId = command.commandId ?? `remote:${++this.sequence}`;
    if (this.waiting) return { commandId, status: "rejected" };
    void this.client.send(command).then(({ ok }) => this.results.set(commandId, { accepted: ok }));
    return { commandId, status: "queued" };
  }

  advance(_deltaSeconds: number) {}

  readFrame(afterVersion: number) {
    while (this.frames[0] && this.frames[0].version <= afterVersion) this.frames.shift();
    const frame = this.frames.shift();
    return frame && toMatchFrame(frame);
  }

  commandResult(commandId: string) {
    return this.results.get(commandId);
  }

  dispose() {
    for (const stop of this.unsubscribe) stop();
  }

  private follow() {
    const { status, room, view } = this.client.state;
    if (view && view !== this.view) this.push(view);
    // The last view arrives before the room says that the match is over.
    if (status === "closed") this.finish({ type: "interrupted" });
    else if (room && room.phase !== "playing") this.finish(room.outcome ?? { type: "interrupted" });
  }

  private push(view: Dune77View, result?: Dune77Types["Result"]) {
    // Playing back all that was missed would freeze the page. Only the wrecks of what died are lost.
    if (this.frames.length >= MAX_WAITING_FRAMES) this.frames.length = 0;
    this.view = view;
    this.frames.push({ version: ++this.version, view, events: [], result });
  }

  private finish(outcome: Outcome<Dune77Types>) {
    this.outcome = outcome;
    this.dispose();
    if (outcome.type === "completed") this.push(this.view, outcome.result);
  }
}

const toMatchFrame = ({ version, view, events, result }: RemoteFrame): MatchFrame => ({
  version,
  tick: view.tick,
  full: true,
  units: Object.values(view.units).map((unit) => ({ ...unit, path: [], target: unit.target ?? unit.position })),
  buildings: Object.values(view.buildings),
  titaniumDeposits: Object.values(view.titaniumDeposits),
  playerTitanium: view.playerTitanium,
  explored: view.explored,
  events,
  matchResult: result && {
    winnerId: result.winner === undefined ? undefined : view.seats[result.winner],
    defeatedPlayerIds: result.defeated.map((seat) => view.seats[seat]!),
    resolvedTick: result.resolvedTick,
    stats: result.stats,
  },
});

export type LocalWorkerMessage =
  | {
    type: "init";
    playerId: string;
    units: readonly UnitState[];
    buildings: readonly BuildingState[];
    terrain?: ConstructionTerrain;
    options?: SimulationOptions;
    record?: MatchRecord;
  }
  | { type: "start" }
  | { type: "pause" }
  | { type: "command"; command: PlayerCommand };

/**
 * Runs the match in a Worker. Its clock stands still until `start`, so loading costs no match time.
 * With a record it goes on from there, and has no frame to show before it is ready.
 */
export class WorkerMatchSession implements MatchSession {
  readonly ready: Promise<void>;
  onReplay?: (share: number) => void;
  private sequence = 0;
  private readonly frames: MatchFrame[];
  private latestVersion: number;
  private latestFrame?: MatchFrame;
  private readonly commands: RecordedCommand[];
  private readonly results = new Map<string, DispatchResult>();
  private readonly worker = new Worker(new URL("./sim/matchWorker.ts", import.meta.url), {
    type: "module",
  });

  constructor(
    playerId: string,
    units: readonly UnitState[],
    buildings: readonly BuildingState[],
    terrain?: ConstructionTerrain,
    options?: SimulationOptions,
    record?: MatchRecord,
  ) {
    const known = ({ ownerId }: UnitState | BuildingState) => !options?.fogOfWar || ownerId === playerId;
    this.latestVersion = record ? 0 : 1;
    this.commands = [...record?.commands ?? []];
    this.frames = record ? [] : [{
      version: 1, tick: 0, full: true, units: units.filter(known), buildings: buildings.filter(known), events: [],
      titaniumDeposits: options?.titaniumDeposits ?? [],
      playerTitanium: options?.startingTitanium ?? {},
    }];
    let settleReady = () => {};
    let failReady = (_error: Error) => {};
    this.ready = new Promise((resolve, reject) => {
      settleReady = resolve;
      failReady = reject;
      this.worker.onerror = (event) => reject(new Error(`The match failed to start: ${event.message}`));
    });
    this.worker.onmessage = ({ data }: MessageEvent<LocalWorkerReply>) => {
      if (data.type === "replaying") return this.onReplay?.(data.share);
      if (data.type === "outdated") return failReady(new OutdatedMatchError("The saved match cannot be replayed"));
      if (data.type === "frame") {
        if (record && !this.latestFrame && digestOf(data.frame) !== record.digest) {
          return failReady(new OutdatedMatchError("Replaying the saved match led elsewhere"));
        }
        this.latestFrame = data.frame;
        this.commands.push(...data.commands);
        // The Worker reports its first frame once it has built the navigation mesh, and replayed the record.
        settleReady();
        if (data.frame.version > this.latestVersion) {
          this.latestVersion = data.frame.version;
          this.frames.push(data.frame);
        }
      }
      if (data.type === "command-result" && data.result.commandId) {
        this.results.set(data.result.commandId, data.result);
      }
    };
    this.worker.postMessage({
      type: "init",
      playerId,
      units,
      buildings,
      terrain,
      options,
      record,
    } satisfies LocalWorkerMessage);
  }

  start() {
    this.worker.postMessage({ type: "start" } satisfies LocalWorkerMessage);
  }

  pause() {
    this.worker.postMessage({ type: "pause" } satisfies LocalWorkerMessage);
  }

  submit(command: PlayerCommand): CommandSubmission {
    const commandId = command.commandId ?? `local:${++this.sequence}`;
    this.worker.postMessage({
      type: "command",
      command: { ...command, commandId },
    } satisfies LocalWorkerMessage);
    return { commandId, status: "queued" };
  }

  advance(_deltaSeconds: number) {}

  readFrame(afterVersion: number) {
    while (this.frames[0] && this.frames[0].version <= afterVersion) this.frames.shift();
    return this.frames.shift();
  }

  commandResult(commandId: string) {
    return this.results.get(commandId);
  }

  get record(): MatchRecord | undefined {
    const frame = this.latestFrame;
    if (!frame || frame.matchResult) return undefined;
    return { tick: frame.tick, commands: this.commands, digest: digestOf(frame) };
  }

  dispose() {
    this.worker.terminate();
  }
}

export const createLocalMatchSession = (
  playerId: string,
  units: readonly UnitState[],
  buildings: readonly BuildingState[],
  terrain?: ConstructionTerrain,
  options?: SimulationOptions,
  record?: MatchRecord,
): MatchSession => !("window" in globalThis)
  ? new LocalMatchSession(playerId, new LocalUnitSimulation(units, buildings, terrain, options))
  : new WorkerMatchSession(playerId, units, buildings, terrain, options, record);

const submission = (commandId: string, result: DispatchResult): CommandSubmission => ({
  commandId,
  status: result.accepted ? "accepted" : "rejected",
  serverTick: result.serverTick,
  duplicate: result.duplicate,
});
