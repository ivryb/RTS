import {
  defaultConfig,
  type Applied,
  type Game,
  type GameTypes,
  type RoomConfig,
  type Seat,
  type Setup,
  type TickedMatch,
  type TurnGame,
} from "./game";
import { apply, diff } from "./patch";
import {
  CloseCode,
  RETRY_CLOSE,
  parseClientMessage,
  type ClientMessage,
  type ErrorCode,
  type Outcome,
  type Phase,
  type PublicRoom,
  type ServerMessage,
} from "./protocol";

/** Who a token belongs to. A `name` here overrides the one the player typed. */
export interface Identity {
  playerId: string;
  name?: string;
}

/** What a room needs from the platform it runs on. */
export interface RoomHost<T extends GameTypes> {
  now(): number;
  /** An unpredictable unsigned 32-bit integer. */
  seed(): number;
  /**
   * Checks a player's token, and returns undefined to turn them away. Without this method anyone may
   * play, and the token's hash is their identity.
   */
  identify?(token: string): Promise<Identity | undefined>;
  load(): RoomRecord<T> | undefined;
  /** Stores a copy; the room keeps changing the record it passed. */
  save(record: RoomRecord<T>): void;
  /** Deletes the stored room and its alarm. */
  clear(): void;
  /** Replaces the only alarm, which calls `room.alarm()` even if the room has left memory by then. */
  setAlarm(at: number): void;
  /** Runs once, and keeps the room in memory until then. Returns a function that cancels it. */
  setTimer(delayMs: number, callback: () => void): () => void;
  /** Ids of the open sockets. An id must survive the room leaving memory. */
  connections(): Iterable<string>;
  send(connectionId: string, text: string): void;
  close(connectionId: string, code: number, reason: string): void;
}

interface SeatRecord {
  seat: Seat;
  playerId: string;
  name: string;
  ready: boolean;
  /** Absent while disconnected. */
  connectionId?: string;
  disconnectedAt?: number;
  /** Disconnected time already spent in this match, so that repeated drops share one allowance. */
  graceUsedMs: number;
  /** Part in the current or last match; absent for someone who joined after it. */
  standing?: "active" | "out";
}

export interface RoomRecord<T extends GameTypes> {
  version: number;
  phase: Phase;
  options: T["Options"];
  /** In joining order, which decides who hosts. */
  seats: SeatRecord[];
  /** Turn-based games only. */
  state?: object;
  turn?: { key: string; seats: Seat[]; deadline?: number; remainingMs?: number };
  outcome?: Outcome<T>;
  /** Set while nobody is connected. */
  expiresAt?: number;
}

/** Gives a turn game's pure functions the same shape as a ticked match. */
class TurnMatch<T extends GameTypes> {
  constructor(private readonly game: TurnGame<T, object>, public state: object) {}

  apply(seat: Seat, command: T["Command"]): Applied {
    if (!this.turn().seats.includes(seat)) return { ok: false, reason: "not-your-turn" };
    let applied: ReturnType<typeof this.game.apply>;
    try {
      applied = this.game.apply(this.state, seat, command);
    } catch (error) {
      // The old state is still good, and a loser must not be able to void the match with a bad command.
      console.error("The game could not apply a command", error);
      return { ok: false, reason: "error" };
    }
    if (!applied.ok) return applied;
    this.state = applied.state;
    return { ok: true };
  }

  turn() {
    return this.game.turn(this.state);
  }

  timeout() {
    this.state = this.game.timeout(this.state);
  }

  view(seat: Seat) {
    return this.game.view(this.state, seat);
  }

  forfeit(seat: Seat) {
    this.state = this.game.forfeit(this.state, seat);
  }

  result() {
    return this.game.result(this.state);
  }
}

const isConnected = (seat: SeatRecord) => seat.connectionId !== undefined;

/** Input that makes the game's parser throw is as invalid as input it refuses. */
const parse = <Parsed>(parser: () => Parsed | undefined): Parsed | undefined => {
  try {
    return parser();
  } catch (error) {
    console.error("The game could not parse some input", error);
    return undefined;
  }
};

/** Frees a match that is already over, so a failure here must not change how it ended. */
const dispose = <T extends GameTypes>(match: TickedMatch<T> | TurnMatch<T>) => {
  if (match instanceof TurnMatch) return;
  try {
    match.dispose();
  } catch (error) {
    console.error("The game could not dispose of a match", error);
  }
};

const identifyGuest = async (token: string): Promise<Identity> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const playerId = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return { playerId };
};

/**
 * All the rules of one room, for any game. The host forwards socket messages, socket closes and
 * alarms, and may drop and rebuild this object whenever no timer is pending.
 */
export class RoomCore<T extends GameTypes> {
  private readonly config: RoomConfig;
  private room?: RoomRecord<T>;
  private match?: TickedMatch<T> | TurnMatch<T>;
  /** The start in progress. A start that finishes after being superseded is thrown away. */
  private starting?: Setup<T>;
  private cancelTick?: () => void;
  private nextTickAt = 0;
  private lastTickAt = 0;
  /** What each seat's client currently holds; the next patch is computed against it. */
  private readonly sentViews = new Map<Seat, T["View"]>();
  private readonly joining = new Set<string>();
  /** The remaining message budget of each connection, and when it was last heard from. */
  private readonly traffic = new Map<string, { tokens: number; at: number; heardAt: number }>();

  constructor(
    private readonly game: Game<T>,
    private readonly host: RoomHost<T>,
    config: Partial<RoomConfig> = {},
  ) {
    this.config = { ...defaultConfig(game.mode), ...config };
    this.room = host.load();
    if (this.room) this.restore(this.room);
  }

  /** Opens the lobby. Until then, everyone who connects is told the room does not exist. */
  create(options: unknown): Applied {
    if (this.room) return { ok: false, reason: "exists" };
    const parsed = parse(() => this.game.parseOptions(options));
    if (!parsed) return { ok: false, reason: "invalid-options" };
    this.room = { version: this.game.version, phase: "lobby", options: parsed, seats: [] };
    this.expireWhenEmpty(this.room);
    this.commit();
    return { ok: true };
  }

  async message(connectionId: string, data: string | ArrayBuffer): Promise<void> {
    // An alarm can be late, and an overdue deadline must win over a message that arrives after it.
    if (this.settle()) this.commit();

    const message = parseClientMessage(data, this.config.maxMessageBytes);
    const seat = this.room?.seats.find((candidate) => candidate.connectionId === connectionId);
    if (seat) {
      this.receive(seat, connectionId, message);
      return;
    }
    if (message?.t !== "hello" || this.joining.has(connectionId)) {
      return this.reject(connectionId, "bad-message");
    }
    if (message.version !== this.game.version) return this.reject(connectionId, "version");

    this.joining.add(connectionId);
    let identity: Identity | undefined;
    try {
      identity = await (this.host.identify?.(message.token) ?? identifyGuest(message.token));
    } catch (error) {
      console.error("Could not identify a player", error);
      if (this.joining.delete(connectionId)) this.host.close(connectionId, RETRY_CLOSE, "unavailable");
      return;
    }
    // The socket can close while its token is being checked.
    if (!this.joining.delete(connectionId)) return;
    if (!identity) return this.reject(connectionId, "not-allowed");
    this.join(connectionId, identity.playerId, identity.name ?? message.name);
  }

  /** The socket closed. Safe to call for sockets the room closed itself. */
  close(connectionId: string) {
    this.joining.delete(connectionId);
    this.traffic.delete(connectionId);
    const seat = this.room?.seats.find((candidate) => candidate.connectionId === connectionId);
    if (!seat) return;
    this.disconnect(seat);
    this.settle();
    this.startOrCommit();
  }

  /** Safe to call early or more than once, because only stored deadlines decide what is due. */
  alarm() {
    if (this.settle()) this.commit();
    else this.armAlarm();
  }

  private get playing() {
    return this.room?.phase === "playing";
  }

  private get paused() {
    return this.playing && this.config.disconnectPolicy === "pause"
      && this.room!.seats.some((seat) => seat.standing === "active" && !isConnected(seat));
  }

  private restore(room: RoomRecord<T>) {
    if (room.version !== this.game.version) return this.expire();
    const open = new Set(this.host.connections());
    const dropped = room.seats.filter((seat) => isConnected(seat) && !open.has(seat.connectionId!));
    for (const seat of dropped) this.disconnect(seat);

    if (this.game.mode === "turns" && room.state) this.match = new TurnMatch(this.game, room.state);
    const lost = room.phase === "starting" || (room.phase === "playing" && !this.match);
    if (lost) this.finish({ type: "interrupted" });
    if (lost || dropped.length > 0) this.commit();
  }

  private receive(seat: SeatRecord, connectionId: string, message: ClientMessage | undefined) {
    if (!this.spendBudget(connectionId)) {
      return this.send(connectionId, message?.t === "command"
        ? { t: "reply", id: message.id, result: { ok: false, reason: "rate-limited" } }
        : { t: "error", code: "rate-limited" });
    }
    if (!message || message.t === "hello") {
      return this.send(connectionId, { t: "error", code: "bad-message" });
    }
    switch (message.t) {
      case "ready":
        return this.setReady(seat, message.ready);
      case "options":
        return this.setOptions(seat, connectionId, message.options);
      case "command":
        return this.command(seat, connectionId, message.id, message.command);
      case "ping":
        return this.send(connectionId, { t: "pong", at: message.at, now: this.host.now() });
      case "leave":
        return this.leave(seat, connectionId);
    }
  }

  private join(connectionId: string, playerId: string, name: string) {
    const { room } = this;
    if (!room) return this.reject(connectionId, "not-found");

    let seat = room.seats.find((candidate) => candidate.playerId === playerId);
    if (!seat) {
      if (!this.betweenMatches(room)) return this.reject(connectionId, "in-progress");
      const number = this.freeSeat(room);
      if (number === undefined) return this.reject(connectionId, "full");
      seat = { seat: number, playerId, name, ready: false, graceUsedMs: 0 };
      room.seats.push(seat);
    }

    const replaced = seat.connectionId;
    if (seat.disconnectedAt !== undefined && this.playing) {
      seat.graceUsedMs += this.host.now() - seat.disconnectedAt;
    }
    seat.name = name;
    seat.connectionId = connectionId;
    seat.disconnectedAt = undefined;
    room.expiresAt = undefined;
    if (replaced !== undefined) {
      this.traffic.delete(replaced);
      this.host.close(replaced, CloseCode.replaced, "replaced");
    }

    this.traffic.set(connectionId, this.freshTraffic());
    this.send(connectionId, {
      t: "welcome",
      seat: seat.seat,
      now: this.host.now(),
      mode: this.game.mode,
    });
    this.attempt(() => this.sendView(seat));
    this.commit();
  }

  /** The lowest unused seat, or else one whose player is gone. */
  private freeSeat(room: RoomRecord<T>): Seat | undefined {
    for (let number = 0; number < this.game.seats.max; number += 1) {
      if (!room.seats.some((seat) => seat.seat === number)) return number;
    }
    const abandoned = room.seats.find((seat) => !isConnected(seat));
    if (!abandoned) return undefined;
    room.seats = room.seats.filter((seat) => seat !== abandoned);
    return abandoned.seat;
  }

  private setReady(seat: SeatRecord, ready: boolean) {
    if (!this.betweenMatches(this.room!)) return;
    seat.ready = ready;
    this.startOrCommit();
  }

  private setOptions(seat: SeatRecord, connectionId: string, input: unknown) {
    const room = this.room!;
    if (!this.betweenMatches(room) || this.hostSeat(room) !== seat.seat) {
      return this.send(connectionId, { t: "error", code: "not-allowed" });
    }
    const options = parse(() => this.game.parseOptions(input));
    if (!options) return this.send(connectionId, { t: "error", code: "bad-message" });
    room.options = options;
    // Nobody should start a match with options they did not agree to.
    for (const other of room.seats) other.ready = false;
    this.commit();
  }

  private command(seat: SeatRecord, connectionId: string, id: string, input: unknown) {
    const result = this.attempt(() => this.applyCommand(seat, id, input)) ?? { ok: false, reason: "error" };
    this.send(connectionId, { t: "reply", id, result });
    // A ticked match shows the effect on its next tick.
    if (!result.ok || !(this.match instanceof TurnMatch)) return;
    this.attempt(() => this.advance());
    this.commit();
  }

  private applyCommand(seat: SeatRecord, id: string, input: unknown): Applied {
    if (!this.playing || !this.match) return { ok: false, reason: "not-playing" };
    if (seat.standing !== "active") return { ok: false, reason: "forfeited" };
    if (this.paused) return { ok: false, reason: "paused" };
    const command = parse(() => this.game.parseCommand(input));
    if (!command) return { ok: false, reason: "invalid-command" };
    return this.match.apply(seat.seat, command, id);
  }

  private leave(seat: SeatRecord, connectionId: string) {
    const room = this.room!;
    if (this.playing && seat.standing === "active") this.forfeit(seat);
    else if (room.phase === "starting") seat.standing = "out";
    this.disconnect(seat);
    // After the lobby the seat stays listed, so the others can still see who they played.
    if (room.phase === "lobby") room.seats = room.seats.filter((other) => other !== seat);
    this.traffic.delete(connectionId);
    this.host.close(connectionId, CloseCode.left, "left");
    this.startOrCommit();
  }

  private disconnect(seat: SeatRecord) {
    seat.connectionId = undefined;
    seat.disconnectedAt = this.host.now();
    seat.ready = false;
    this.sentViews.delete(seat.seat);
    if (!this.room!.seats.some(isConnected)) this.expireWhenEmpty(this.room!);
  }

  private startOrCommit() {
    const { room } = this;
    if (!room) return;
    const present = room.seats.filter(isConnected);
    const start = this.betweenMatches(room) && present.length >= this.game.seats.min
      && present.every((seat) => seat.ready);
    if (!start) return this.commit();

    room.seats = present;
    for (const seat of present) {
      seat.ready = false;
      seat.graceUsedMs = 0;
      seat.standing = "active";
    }
    room.phase = "starting";
    room.outcome = undefined;
    room.state = undefined;
    this.match = undefined;
    this.starting = {
      seed: this.host.seed(),
      seats: present.map((seat) => seat.seat).sort((a, b) => a - b),
      options: room.options,
    };
    this.commit();
    void this.begin(room, this.starting);
  }

  private async begin(room: RoomRecord<T>, setup: Setup<T>) {
    let match: TickedMatch<T> | TurnMatch<T>;
    try {
      match = this.game.mode === "ticked"
        ? await this.game.start(setup)
        : new TurnMatch(this.game, this.game.start(setup));
    } catch (error) {
      if (this.starting === setup) this.crash(error);
      return;
    }
    if (this.starting !== setup) return dispose(match);

    this.starting = undefined;
    this.match = match;
    room.phase = "playing";
    this.attempt(() => {
      // Otherwise the match would tick for nobody until the room expires.
      if (!room.seats.some(isConnected)) this.finish({ type: "interrupted" });
      else this.open(room, match);
      this.commit();
    });
    if (this.playing && this.game.mode === "ticked") {
      this.lastTickAt = this.host.now();
      this.nextTickAt = this.lastTickAt + this.game.tickMs;
      this.scheduleTick(this.game.tickMs);
    }
  }

  private open(room: RoomRecord<T>, match: TickedMatch<T> | TurnMatch<T>) {
    for (const seat of room.seats) {
      if (seat.standing === "out") match.forfeit(seat.seat);
      // Time spent loading does not count against a player who dropped meanwhile.
      else if (seat.connectionId === undefined) seat.disconnectedAt = this.host.now();
      // Lobby pings never reach the room, so silence only counts from here.
      else this.traffic.set(seat.connectionId, this.freshTraffic());
    }
    this.settle();
    if (this.playing) this.advance();
  }

  private scheduleTick(tickMs: number) {
    this.cancelTick = this.host.setTimer(this.nextTickAt - this.host.now(), () => this.tick(tickMs));
  }

  private tick(tickMs: number) {
    const now = this.host.now();
    const lateMs = now - this.nextTickAt;
    // Credit only new stall time since the previous tick, never lateness carried over from earlier ticks.
    const stallMs = Math.max(0, now - this.lastTickAt - tickMs);
    this.lastTickAt = now;
    // Ticks missed in a stall are skipped, because catching up would stall the match again.
    this.nextTickAt = lateMs < tickMs ? this.nextTickAt + tickMs : now + tickMs;
    this.attempt(() => {
      this.forgiveSilence(stallMs);
      this.dropSilent();
      // A paused match keeps its timer, or the host could drop the room and lose the match.
      if (!this.paused && this.match && !(this.match instanceof TurnMatch)) {
        this.match.step();
        this.advance();
      }
      if (!this.playing) this.commit();
    });
    if (this.playing) this.scheduleTick(tickMs);
  }

  /**
   * While the server was busy it could not hear anyone, and what they sent may still be waiting. This
   * covers a slow `start` too: Workers stop the clock during CPU work, so the time it took only shows
   * as a late first tick.
   */
  private forgiveSilence(stallMs: number) {
    if (stallMs <= 0) return;
    const now = this.host.now();
    for (const traffic of this.traffic.values()) {
      traffic.heardAt = Math.min(now, traffic.heardAt + stallMs);
    }
  }

  private dropSilent() {
    const now = this.host.now();
    for (const { connectionId } of this.room!.seats) {
      if (connectionId === undefined) continue;
      const { heardAt } = this.traffic.get(connectionId) ?? { heardAt: now };
      if (now - heardAt < this.config.silentDropMs) continue;
      this.host.close(connectionId, RETRY_CLOSE, "silent");
      this.close(connectionId);
    }
  }

  /** Shows everyone the changed match, then ends it or moves the turn clock on. */
  private advance() {
    const match = this.match!;
    const room = this.room!;
    if (match instanceof TurnMatch) for (const seat of room.seats) this.sendView(seat);
    else this.sendPatches(match, room);

    const result = match.result();
    if (result) return this.finish({ type: "completed", result });
    if (!(match instanceof TurnMatch)) return;
    const { key, seats, limitMs } = match.turn();
    const clock = key === room.turn?.key
      ? room.turn
      : { deadline: limitMs === undefined ? undefined : this.host.now() + limitMs };
    room.turn = { ...clock, key, seats };
  }

  private sendView({ seat, standing, connectionId }: SeatRecord) {
    if (!this.match || !standing || connectionId === undefined) return;
    const text = this.send(connectionId, { t: "view", view: this.match.view(seat) });
    if (this.match instanceof TurnMatch) return;
    // The game may reuse its view object, so keep what the client will decode, not a reference.
    this.sentViews.set(seat, (JSON.parse(text) as { view: T["View"] }).view);
  }

  private sendPatches(match: TickedMatch<T>, room: RoomRecord<T>) {
    const events = match.drainEvents();
    for (const seat of room.seats) {
      if (!this.sentViews.has(seat.seat)) this.sendView(seat);
      const sent = this.sentViews.get(seat.seat);
      if (!sent || seat.connectionId === undefined) continue;
      const patch = diff(sent, match.view(seat.seat));
      const seen = events.filter(({ seats }) => seats.includes(seat.seat)).map(({ event }) => event);
      if (Object.keys(patch).length === 0 && seen.length === 0) continue;
      const text = this.send(seat.connectionId, { t: "patch", patch, events: seen });
      this.sentViews.set(seat.seat, apply(sent, (JSON.parse(text) as { patch: typeof patch }).patch));
    }
  }

  private forfeit(seat: SeatRecord) {
    seat.standing = "out";
    this.attempt(() => {
      this.match!.forfeit(seat.seat);
      this.advance();
    });
  }

  private finish(outcome: Outcome<T>) {
    const room = this.room!;
    room.phase = "finished";
    room.outcome = outcome;
    room.turn = undefined;
    this.releaseMatch();
  }

  /** Runs code that calls into the match. If the game throws, that ends the match but not the room. */
  private attempt<Value>(work: () => Value): Value | undefined {
    try {
      return work();
    } catch (error) {
      this.crash(error);
      return undefined;
    }
  }

  private crash(error: unknown) {
    console.error("The match crashed", error);
    const room = this.room!;
    // A match that had already ended keeps its result.
    if (!this.betweenMatches(room)) this.finish({ type: "interrupted" });
    // Showing a broken match to players who return would only fail again.
    this.match = undefined;
    room.state = undefined;
    this.commit();
  }

  private releaseMatch() {
    this.starting = undefined;
    this.cancelTick?.();
    this.cancelTick = undefined;
    this.sentViews.clear();
    // A finished turn-based match stays, so that players who return can see how it ended.
    if (!this.match || this.match instanceof TurnMatch) return;
    dispose(this.match);
    this.match = undefined;
  }

  /** Applies every deadline that has passed. Returns whether anything changed. */
  private settle(): boolean {
    const { room } = this;
    if (!room) return false;
    const now = this.host.now();
    if (room.expiresAt !== undefined && room.expiresAt <= now) {
      this.expire();
      return true;
    }
    let changed = false;
    for (const seat of room.seats) {
      if (this.forfeitAt(seat) > now) continue;
      this.forfeit(seat);
      changed = true;
    }
    const { match } = this;
    if (match instanceof TurnMatch && (room.turn?.deadline ?? Infinity) <= now) {
      this.attempt(() => {
        match.timeout();
        // Even if the same turn goes on, it needs a new deadline.
        room.turn = undefined;
        this.advance();
      });
      changed = true;
    }
    return changed;
  }

  private forfeitAt({ standing, disconnectedAt, graceUsedMs }: SeatRecord): number {
    if (!this.playing || standing !== "active" || disconnectedAt === undefined) return Infinity;
    const { disconnectPolicy, disconnectGraceMs } = this.config;
    if (disconnectPolicy === "forfeit") return disconnectedAt;
    return disconnectedAt + Math.max(0, disconnectGraceMs - graceUsedMs);
  }

  private expiryMs(room: RoomRecord<T>) {
    return room.phase === "playing" && this.game.mode === "turns"
      ? this.config.unfinishedTurnExpiryMs
      : this.config.idleExpiryMs;
  }

  private expireWhenEmpty(room: RoomRecord<T>) {
    room.expiresAt = this.host.now() + this.expiryMs(room);
  }

  private expire() {
    this.releaseMatch();
    this.match = undefined;
    this.room = undefined;
    this.joining.clear();
    for (const id of this.host.connections()) this.host.close(id, CloseCode.expired, "expired");
    this.host.clear();
  }

  /** Every change ends here: store it, set the next alarm, and tell everyone. */
  private commit() {
    const { room } = this;
    if (!room) return;
    this.syncTurnClock(room);
    if (this.match instanceof TurnMatch) room.state = this.match.state;
    this.host.save(room);
    this.armAlarm();
    const text = JSON.stringify({ t: "room", room: this.publicRoom(room) } satisfies ServerMessage<T>);
    for (const { connectionId } of room.seats) {
      if (connectionId !== undefined) this.host.send(connectionId, text);
    }
  }

  private syncTurnClock({ turn }: RoomRecord<T>) {
    if (!turn) return;
    const now = this.host.now();
    if (this.paused && turn.deadline !== undefined) {
      turn.remainingMs = Math.max(0, turn.deadline - now);
      turn.deadline = undefined;
    } else if (!this.paused && turn.remainingMs !== undefined) {
      turn.deadline = now + turn.remainingMs;
      turn.remainingMs = undefined;
    }
  }

  private armAlarm() {
    const { room } = this;
    if (!room) return;
    this.host.setAlarm(Math.min(
      // A server reset drops sockets without telling the room. Without this check, a room whose
      // players never came back would stay stored forever.
      room.expiresAt ?? this.host.now() + this.expiryMs(room),
      room.turn?.deadline ?? Infinity,
      ...room.seats.map((seat) => this.forfeitAt(seat)),
    ));
  }

  private publicRoom(room: RoomRecord<T>): PublicRoom<T> {
    return {
      phase: room.phase,
      options: room.options,
      hostSeat: this.hostSeat(room),
      seats: room.seats.map((seat) => {
        const forfeitAt = this.forfeitAt(seat);
        return {
          seat: seat.seat,
          name: seat.name,
          ready: seat.ready,
          connected: isConnected(seat),
          forfeitAt: Number.isFinite(forfeitAt) ? forfeitAt : undefined,
        };
      }).sort((a, b) => a.seat - b.seat),
      paused: this.paused,
      turn: room.turn && {
        seats: room.turn.seats,
        deadline: room.turn.deadline,
        remainingMs: room.turn.remainingMs,
      },
      outcome: room.outcome,
    };
  }

  /** The longest-present connected player, so a host who reloads the page gets the role back. */
  private hostSeat(room: RoomRecord<T>): Seat | undefined {
    return (room.seats.find(isConnected) ?? room.seats[0])?.seat;
  }

  private betweenMatches({ phase }: RoomRecord<T>) {
    return phase === "lobby" || phase === "finished";
  }

  private freshTraffic() {
    const now = this.host.now();
    return { tokens: this.config.maxCommandsPerSecond, at: now, heardAt: now };
  }

  private spendBudget(connectionId: string) {
    const now = this.host.now();
    const rate = this.config.maxCommandsPerSecond;
    const { tokens, at } = this.traffic.get(connectionId) ?? this.freshTraffic();
    const available = Math.min(rate, tokens + (now - at) / 1000 * rate);
    this.traffic.set(connectionId, {
      tokens: available < 1 ? available : available - 1,
      at: now,
      heardAt: now,
    });
    return available >= 1;
  }

  private send(connectionId: string, message: ServerMessage<T>) {
    const text = JSON.stringify(message);
    this.host.send(connectionId, text);
    return text;
  }

  private reject(connectionId: string, code: ErrorCode) {
    this.send(connectionId, { t: "error", code });
    this.host.close(connectionId, CloseCode.rejected, code);
  }
}
