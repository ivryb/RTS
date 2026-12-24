import { DurableObject } from "cloudflare:workers";
import type { Applied, Game, GameTypes, RoomConfig } from "./game";
import { KEEPALIVE, ROOMS_PATH, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, parseRoomCode } from "./protocol";
import { RoomCore, type Identity, type RoomHost, type RoomRecord } from "./room";

export type { Identity };

export interface RoomOptions<Env> extends Partial<RoomConfig> {
  /**
   * Checks a player's token against your accounts, and returns undefined to turn them away. Without
   * it anyone may play, and the token's hash is their identity.
   */
  identify?(token: string, env: Env): Promise<Identity | undefined>;
}

/** What the router calls on a room's Durable Object. */
export interface RoomObject extends Rpc.DurableObjectBranded {
  create(options: unknown): Applied;
}

const RECORD = "room";

/** Runs a room on a Durable Object. Each socket's id is kept in its attachment, which survives hibernation. */
class DurableRoomHost<T extends GameTypes> implements RoomHost<T> {
  private readonly sockets = new Map<string, WebSocket>();

  constructor(private readonly ctx: DurableObjectState, readonly identify: RoomHost<T>["identify"]) {
    for (const socket of ctx.getWebSockets()) {
      // Sockets the room has closed are still listed until the other side answers.
      if (socket.readyState === WebSocket.OPEN) this.sockets.set(this.idOf(socket), socket);
    }
  }

  accept(socket: WebSocket) {
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment(id);
    this.sockets.set(id, socket);
  }

  idOf(socket: WebSocket) {
    return socket.deserializeAttachment() as string;
  }

  forget(socket: WebSocket) {
    const id = this.idOf(socket);
    this.sockets.delete(id);
    return id;
  }

  now() {
    return Date.now();
  }

  seed() {
    return crypto.getRandomValues(new Uint32Array(1))[0]!;
  }

  load() {
    return this.ctx.storage.kv.get<RoomRecord<T>>(RECORD);
  }

  save(record: RoomRecord<T>) {
    this.ctx.storage.kv.put(RECORD, record);
  }

  clear() {
    this.ctx.waitUntil(this.ctx.storage.deleteAll());
  }

  setAlarm(at: number) {
    this.ctx.waitUntil(this.ctx.storage.setAlarm(at));
  }

  setTimer(delayMs: number, callback: () => void) {
    const timer = setTimeout(callback, delayMs);
    return () => clearTimeout(timer);
  }

  connections() {
    return this.sockets.keys();
  }

  send(connectionId: string, text: string) {
    try {
      this.sockets.get(connectionId)?.send(text);
    } catch {
      // The socket has just died. Its close event follows, and must not cost the others their match.
    }
  }

  close(connectionId: string, code: number, reason: string) {
    this.sockets.get(connectionId)?.close(code, reason);
    this.sockets.delete(connectionId);
  }
}

/**
 * The Durable Object class that runs rooms of this game. Export it from the Worker, list it under
 * `new_sqlite_classes`, and use a compatibility date of 2026-04-07 or later, from which the platform
 * answers socket closes and deletes the alarm along with the storage.
 */
export const createRoom = <T extends GameTypes, Env = Cloudflare.Env>(
  game: Game<T>,
  { identify, ...config }: RoomOptions<Env> = {},
) =>
  class Room extends DurableObject<Env> implements RoomObject {
    private readonly host: DurableRoomHost<T>;
    private readonly room: RoomCore<T>;

    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(KEEPALIVE.ping, KEEPALIVE.pong));
      this.host = new DurableRoomHost<T>(ctx, identify && ((token) => identify(token, env)));
      this.room = new RoomCore(game, this.host, config);
    }

    create(options: unknown): Applied {
      return this.room.create(options);
    }

    override fetch() {
      const { 0: client, 1: server } = new WebSocketPair();
      this.host.accept(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer) {
      return this.room.message(this.host.idOf(socket), data);
    }

    override webSocketClose(socket: WebSocket) {
      this.room.close(this.host.forget(socket));
    }

    override webSocketError(socket: WebSocket) {
      this.room.close(this.host.forget(socket));
    }

    override alarm() {
      this.room.alarm();
    }
  };

// Any site may call this API: a player's identity is a token inside the socket, never a cookie.
const CORS = { "Access-Control-Allow-Origin": "*" };

const CREATE_ATTEMPTS = 5;
const MAX_BODY_BYTES = 16 * 1024;

const refuse = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers: { ...CORS, ...headers } });

const randomCode = () =>
  [...crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH))]
    .map((byte) => ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length])
    .join("");

/** Returns undefined for a body that is too large. Counts it on arrival, as Content-Length may be missing. */
const readBody = async (request: Request): Promise<string | undefined> => {
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BODY_BYTES) return undefined;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
};

type Rooms = Pick<DurableObjectNamespace<RoomObject>, "getByName">;

const openRoom = async (request: Request, rooms: Rooms) => {
  if (request.method === "OPTIONS") {
    const headers = { ...CORS, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" };
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "POST") return refuse(405, "method-not-allowed", { Allow: "POST, OPTIONS" });

  let options: unknown;
  try {
    const body = await readBody(request);
    if (body === undefined) return refuse(413, "too-large");
    options = body ? JSON.parse(body) : undefined;
  } catch {
    return refuse(400, "invalid-json");
  }
  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
    const code = randomCode();
    const created = await rooms.getByName(code).create(options);
    if (created.ok) return Response.json({ code }, { status: 201, headers: CORS });
    if (created.reason !== "exists") return refuse(400, created.reason);
  }
  return refuse(503, "no-free-code");
};

/**
 * Answers the room API, and returns undefined for any other path so the Worker can serve it. A Worker
 * with several games gives each its own `prefix`, which its clients pass to `joinRoom` too.
 * - `POST /api/rooms` opens a room. The body holds the game's options as JSON; without one the game
 *   gets undefined to parse. Answers `{ code }`.
 * - `GET /api/rooms/:code/ws` connects a player's WebSocket.
 */
export const routeRooms = async (
  request: Request,
  rooms: Rooms,
  prefix = ROOMS_PATH,
): Promise<Response | undefined> => {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(prefix)) return undefined;
  const path = pathname.slice(prefix.length);
  if (path === "") return openRoom(request, rooms);
  const input = path.match(/^\/([^/]+)\/ws$/)?.[1];
  if (input === undefined) return undefined;

  const code = parseRoomCode(input);
  if (!code) return refuse(404, "not-found");
  if (request.method !== "GET") return refuse(405, "method-not-allowed", { Allow: "GET" });
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return refuse(426, "expected-websocket", { Upgrade: "websocket" });
  }
  return rooms.getByName(code).fetch(request);
};
