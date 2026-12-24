import type { Applied, Game, GameTypes, Seat } from "./game";
import { apply } from "./patch";
import {
  CloseCode,
  KEEPALIVE,
  ROOMS_PATH,
  parseRoomCode,
  type ClientMessage,
  type ErrorCode,
  type PublicRoom,
  type ServerMessage,
} from "./protocol";

export interface ClientState<T extends GameTypes> {
  /** `connecting` until the room first lets the player in, and `closed` for good. */
  status: "connecting" | "connected" | "reconnecting" | "closed";
  seat?: Seat;
  room?: PublicRoom<T>;
  /** Stays on screen while reconnecting and after the match. */
  view?: T["View"];
  /** Why the room closed the connection, or before that, the last thing it refused. */
  error?: ErrorCode | "replaced" | "left" | "expired";
}

export interface RoomClient<T extends GameTypes> {
  /** A new object after every change, and the same one until then. */
  readonly state: ClientState<T>;
  /** Smoothed round trip to the server. */
  readonly rttMs: number | undefined;
  /** The server's clock, for showing deadlines. */
  serverNow(): number;
  /** Returns a function that unsubscribes. */
  subscribe(listener: () => void): () => void;
  /** Ticked games only. Called after `state` holds the view the events belong to. */
  onEvents(listener: (events: T["Event"][]) => void): () => void;
  /**
   * Never rejects. The reason is `disconnected` if the connection is down or drops before the answer,
   * and then the command may or may not have taken effect. It is never sent again.
   */
  send(command: T["Command"]): Promise<Applied>;
  /** This and `setOptions` do nothing while disconnected, which clears the ready flag anyway. */
  setReady(ready: boolean): void;
  setOptions(options: T["Options"]): void;
  /**
   * Gives up the seat, forfeiting a running match. While reconnecting this happens once the connection
   * is back, and `close` stops waiting for that.
   */
  leave(): void;
  /** Disconnects and keeps the seat for a later return. */
  close(): void;
}

interface Socket {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code: number }) => void): void;
}

type TokenStorage = Pick<Storage, "getItem" | "setItem">;

export interface JoinOptions {
  code: string;
  name: string;
  /** The version of the game this client was built with. */
  version: number;
  /** The server's origin. Defaults to the page's. */
  url?: string | URL;
  /** Where that server mounts this game's rooms, as given to `routeRooms`. */
  prefix?: string;
  /** For servers with their own `identify`. Defaults to a guest token kept in `storage`. */
  token?: string;
  /** Defaults to `localStorage`, or memory where that is unavailable. */
  storage?: TokenStorage;
  /** Defaults to 5 seconds for ticked games and 30 for turn-based ones. */
  pingMs?: number;
  WebSocket?: new (url: string) => Socket;
}

/** The browser features used here, all of which may be missing in other runtimes. */
interface Page extends Partial<Pick<EventTarget, "addEventListener">> {
  document?: Pick<EventTarget, "addEventListener"> & { visibilityState: string };
  localStorage?: TokenStorage;
  location?: { origin: string };
}

const TOKEN_KEY = "multiplayer-token";
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;
/** A connection that leaves the hello or a ping unanswered for this long is dead. */
const ANSWER_TIMEOUT_MS = 10_000;
const PING_MS: Record<Game<GameTypes>["mode"], number> = { ticked: 5_000, turns: 30_000 };

const finalErrors: Record<number, ClientState<GameTypes>["error"]> = {
  [CloseCode.replaced]: "replaced",
  [CloseCode.left]: "left",
  [CloseCode.expired]: "expired",
};

// Unlike crypto.randomUUID, this also works on a page served over plain HTTP.
const randomId = () =>
  [...crypto.getRandomValues(new Uint32Array(4))].map((part) => part.toString(16).padStart(8, "0")).join("");

const guestToken = (storage?: TokenStorage) => {
  try {
    const store = storage ?? (globalThis as Page).localStorage;
    const known = store?.getItem(TOKEN_KEY);
    if (known) return known;
    const token = randomId();
    store?.setItem(TOKEN_KEY, token);
    return token;
  } catch {
    // Browsers can block storage. The player can still play, but not return after a reload.
    return randomId();
  }
};

const socketUrl = (code: string, { url: origin, prefix = ROOMS_PATH }: JoinOptions) => {
  const url = new URL(`${prefix}/${code}/ws`, origin ?? (globalThis as Page).location?.origin);
  url.protocol = url.protocol.replace("http", "ws");
  return url.href;
};

/** Joins a room and stays connected to it until `close`, `leave`, or a refusal that retrying cannot fix. */
export const joinRoom = <T extends GameTypes>(options: JoinOptions): RoomClient<T> => {
  const page = globalThis as Page;
  const SocketClass: NonNullable<JoinOptions["WebSocket"]> = options.WebSocket ?? WebSocket;
  const code = parseRoomCode(options.code);
  const url = code === undefined ? "" : socketUrl(code, options);
  const token = options.token ?? guestToken(options.storage);
  /** Keeps command ids from repeating those of a page that has just been reloaded. */
  const session = randomId();

  let state: ClientState<T> = { status: "connecting" };
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(events: T["Event"][]) => void>();
  const pending = new Map<string, (result: Applied) => void>();
  const pageListeners = new AbortController();

  let socket: Socket | undefined;
  let mode: Game<T>["mode"] = "ticked";
  /** The player left while the connection was down, and the room does not know yet. */
  let leaving = false;
  let commands = 0;
  let attempts = 0;
  let sentAt = 0;
  let clockOffset: number | undefined;
  let rttMs: number | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setTimeout> | undefined;
  let answerTimer: ReturnType<typeof setTimeout> | undefined;

  const update = (change: Partial<ClientState<T>>) => {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  };

  const transmit = (message: ClientMessage<T["Command"], T["Options"]>) =>
    socket?.send(JSON.stringify(message));

  const transmitIfConnected: typeof transmit = (message) => {
    if (state.status === "connected") transmit(message);
  };

  const pingMs = () => options.pingMs ?? PING_MS[mode];

  const expectAnswer = () => {
    answerTimer ??= setTimeout(retry, ANSWER_TIMEOUT_MS);
  };

  const ping = () => {
    sentAt = Date.now();
    // A running ticked match has to hear from each player. Any other room can sleep through this.
    if (mode === "ticked" && state.room?.phase === "playing") transmit({ t: "ping", at: sentAt });
    else socket?.send(KEEPALIVE.ping);
    expectAnswer();
    clearTimeout(pingTimer);
    pingTimer = setTimeout(ping, pingMs());
  };

  const smooth = (previous: number | undefined, sample: number) =>
    previous === undefined ? sample : previous + (sample - previous) * 0.2;

  /** Assumes the server read its clock halfway through the round trip. */
  const measure = (startedAt: number, serverTime?: number) => {
    const now = Date.now();
    const rtt = now - startedAt;
    rttMs = smooth(rttMs, rtt);
    if (serverTime !== undefined) clockOffset = smooth(clockOffset, serverTime + rtt / 2 - now);
  };

  const receive = (message: ServerMessage<T>) => {
    switch (message.t) {
      case "welcome":
        if (leaving) {
          transmit({ t: "leave" });
          return finish();
        }
        mode = message.mode;
        attempts = 0;
        // The device may have slept or changed its clock since the last connection.
        clockOffset = undefined;
        measure(sentAt, message.now);
        clearTimeout(pingTimer);
        pingTimer = setTimeout(ping, pingMs());
        return update({ status: "connected", seat: message.seat, error: undefined });
      case "room":
        return update({ room: message.room });
      case "view":
        return update({ view: message.view });
      case "patch":
        if (!state.view) return;
        update({ view: apply(state.view, message.patch) });
        if (message.events.length > 0) {
          for (const listener of [...eventListeners]) listener(message.events);
        }
        return;
      case "reply":
        pending.get(message.id)?.(message.result);
        pending.delete(message.id);
        return;
      case "pong":
        return measure(message.at, message.now);
      case "error":
        return update({ error: message.code });
    }
  };

  /** Lets go of the socket, whose later events are ignored. */
  const disconnect = () => {
    clearTimeout(retryTimer);
    clearTimeout(pingTimer);
    clearTimeout(answerTimer);
    retryTimer = pingTimer = answerTimer = undefined;
    const old = socket;
    socket = undefined;
    old?.close();
    for (const resolve of pending.values()) resolve({ ok: false, reason: "disconnected" });
    pending.clear();
  };

  const finish = (error?: ClientState<T>["error"]) => {
    if (state.status === "closed") return;
    disconnect();
    pageListeners.abort();
    update({ status: "closed", error });
  };

  const retry = () => {
    disconnect();
    const longest = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** (attempts += 1));
    retryTimer = setTimeout(connect, RETRY_MIN_MS + Math.random() * (longest - RETRY_MIN_MS));
    const status = state.seat === undefined ? "connecting" : "reconnecting";
    if (state.status !== status) update({ status });
  };

  const connect = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    const current = new SocketClass(url);
    socket = current;
    expectAnswer();
    current.addEventListener("open", () => {
      if (socket !== current) return;
      sentAt = Date.now();
      transmit({ t: "hello", version: options.version, token, name: options.name });
    });
    current.addEventListener("message", ({ data }) => {
      if (socket !== current || typeof data !== "string") return;
      clearTimeout(answerTimer);
      answerTimer = undefined;
      if (data === KEEPALIVE.pong) measure(sentAt);
      else receive(JSON.parse(data) as ServerMessage<T>);
      // Browsers hold back a background tab's timers, but not its messages.
      if (state.status === "connected" && Date.now() - sentAt >= pingMs()) ping();
    });
    current.addEventListener("close", (event) => {
      if (socket !== current) return;
      if (event.code === CloseCode.rejected) finish(state.error);
      else if (event.code in finalErrors) finish(finalErrors[event.code]);
      else retry();
    });
  };

  /** The network or the page came back, so a wait is pointless and an open socket may be dead. */
  const wake = () => {
    if (retryTimer !== undefined) connect();
    else if (state.status === "connected") ping();
  };

  const listen = <Listener>(set: Set<Listener>, listener: Listener) => {
    set.add(listener);
    return () => void set.delete(listener);
  };

  if (code === undefined) state = { status: "closed", error: "not-found" };
  else {
    const { signal } = pageListeners;
    page.addEventListener?.("online", wake, { signal });
    page.document?.addEventListener("visibilitychange", () => {
      if (page.document?.visibilityState === "visible") wake();
    }, { signal });
    connect();
  }

  return {
    get state() {
      return state;
    },
    get rttMs() {
      return rttMs;
    },
    serverNow: () => Date.now() + (clockOffset ?? 0),
    subscribe: (listener) => listen(listeners, listener),
    onEvents: (listener) => listen(eventListeners, listener),
    send: (command) => new Promise((resolve) => {
      if (state.status !== "connected") return resolve({ ok: false, reason: "disconnected" });
      const id = `${session}-${commands += 1}`;
      pending.set(id, resolve);
      transmit({ t: "command", id, command });
    }),
    setReady: (ready) => transmitIfConnected({ t: "ready", ready }),
    setOptions: (next) => transmitIfConnected({ t: "options", options: next }),
    leave() {
      if (state.status === "reconnecting") {
        leaving = true;
        return;
      }
      transmitIfConnected({ t: "leave" });
      finish();
    },
    close: () => finish(),
  };
};
