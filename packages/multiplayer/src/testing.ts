import type { Game, GameTypes, RoomConfig } from "./game";
import { apply } from "./patch";
import type { ClientMessage, ErrorCode, PublicRoom, ServerMessage } from "./protocol";
import { RoomCore, type RoomHost, type RoomRecord } from "./room";

/** Lets token hashing, async starts and their follow-ups finish. */
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A client socket that keeps the room and view up to date the way a real client would. */
export class TestSocket<T extends GameTypes> {
  readonly messages: ServerMessage<T>[] = [];
  readonly events: T["Event"][] = [];
  readonly errors: ErrorCode[] = [];
  room?: PublicRoom<T>;
  view?: T["View"];
  closed?: { code: number; reason: string };

  constructor(readonly id: string, private readonly host: TestRoomHost<T>) {}

  async send(message: ClientMessage) {
    await this.sendRaw(JSON.stringify(message));
  }

  async sendRaw(data: string | ArrayBuffer) {
    if (this.closed) throw new Error(`Socket ${this.id} is closed`);
    await this.host.room.message(this.id, data);
    await flush();
  }

  /** The connection drops without a goodbye. */
  async drop() {
    this.closed = { code: 1006, reason: "" };
    this.host.room.close(this.id);
    await flush();
  }

  receive(text: string) {
    const message = JSON.parse(text) as ServerMessage<T>;
    this.messages.push(message);
    if (message.t === "room") this.room = message.room;
    if (message.t === "error") this.errors.push(message.code);
    if (message.t === "view") this.view = message.view;
    if (message.t === "patch") {
      if (!this.view) throw new Error("Received a patch before any view");
      this.view = apply(this.view, message.patch);
      this.events.push(...message.events);
    }
  }

  received<Kind extends ServerMessage<T>["t"]>(kind: Kind) {
    return this.messages.filter(
      (message): message is Extract<ServerMessage<T>, { t: Kind }> => message.t === kind,
    );
  }
}

/**
 * Runs a room in memory on a manual clock. It behaves like a Durable Object: storage, the alarm and
 * socket ids outlive the room object, while timers and everything else in memory do not.
 */
export class TestRoomHost<T extends GameTypes> implements RoomHost<T> {
  stored?: RoomRecord<T>;
  alarmAt?: number;
  identify?: RoomHost<T>["identify"];
  private time = 1_000_000;
  private seeds = 0;
  private socketCount = 0;
  private timer?: { at: number; callback: () => void };
  private readonly sockets = new Map<string, TestSocket<T>>();
  private live?: RoomCore<T>;

  constructor(private readonly game: Game<T>, private readonly config: Partial<RoomConfig> = {}) {}

  /** The room object, rebuilt from storage if it left memory. */
  get room(): RoomCore<T> {
    return this.live ??= new RoomCore(this.game, this, this.config);
  }

  connect(): TestSocket<T> {
    const socket = new TestSocket(`socket-${++this.socketCount}`, this);
    this.sockets.set(socket.id, socket);
    return socket;
  }

  /** Moves the clock, running timers and alarms in order at the moments they are due. */
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const timerAt = this.timer?.at ?? Infinity;
      const alarmAt = this.alarmAt ?? Infinity;
      const next = Math.min(timerAt, alarmAt);
      if (next > end) break;
      this.time = Math.max(this.time, next);
      if (timerAt <= alarmAt) {
        const callback = this.timer?.callback;
        this.timer = undefined;
        callback?.();
      } else {
        this.alarmAt = undefined;
        this.room.alarm();
      }
      await flush();
    }
    this.time = end;
  }

  /** Moves the clock without running anything, as when the alarm is delivered late. */
  skip(ms: number) {
    this.time += ms;
  }

  /** The room leaves memory and its sockets stay open. A pending timer rules this out. */
  hibernate() {
    if (this.timer) throw new Error("A room with a pending timer cannot hibernate");
    this.live = undefined;
  }

  /** A deploy or crash: the room leaves memory and every socket drops without the room being told. */
  restart() {
    this.live = undefined;
    this.timer = undefined;
    for (const socket of this.sockets.values()) socket.closed ??= { code: 1006, reason: "" };
  }

  get hasTimer() {
    return this.timer !== undefined;
  }

  now() {
    return this.time;
  }

  seed() {
    return ++this.seeds;
  }

  load() {
    return structuredClone(this.stored);
  }

  save(record: RoomRecord<T>) {
    this.stored = structuredClone(record);
  }

  clear() {
    this.stored = undefined;
    this.alarmAt = undefined;
  }

  setAlarm(at: number) {
    this.alarmAt = at;
  }

  setTimer(delayMs: number, callback: () => void) {
    if (this.timer) throw new Error("The room set a second timer");
    const timer = { at: this.time + delayMs, callback };
    this.timer = timer;
    return () => {
      if (this.timer === timer) this.timer = undefined;
    };
  }

  *connections() {
    for (const socket of this.sockets.values()) if (!socket.closed) yield socket.id;
  }

  send(connectionId: string, text: string) {
    const socket = this.sockets.get(connectionId);
    if (!socket || socket.closed) throw new Error(`Sent to closed socket ${connectionId}`);
    socket.receive(text);
  }

  close(connectionId: string, code: number, reason: string) {
    const socket = this.sockets.get(connectionId);
    if (!socket || socket.closed) return;
    socket.closed = { code, reason };
    // The platform reports this close too, after the room has finished what it was doing.
    queueMicrotask(() => this.live?.close(connectionId));
  }
}
