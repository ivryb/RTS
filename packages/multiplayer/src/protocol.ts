import type { Applied, Game, GameTypes, Seat } from "./game";
import type { Patch } from "./patch";

export type ClientMessage<Command = unknown, Options = unknown> =
  /** Must come first. The token is the player's secret identity, and the room never stores it. */
  | { t: "hello"; version: number; token: string; name: string }
  | { t: "ready"; ready: boolean }
  /** Host only, between matches. Clears everyone's ready flag. */
  | { t: "options"; options: Options }
  | { t: "command"; id: string; command: Command }
  /** Needed at least every `silentDropMs` during a ticked match. Otherwise `KEEPALIVE` is cheaper. */
  | { t: "ping"; at: number }
  /** Gives up the seat, forfeiting a running match. Closing the socket only disconnects. */
  | { t: "leave" };

export type ErrorCode =
  | "version"
  | "not-found"
  | "full"
  | "in-progress"
  | "bad-message"
  | "not-allowed"
  | "rate-limited";

export type ServerMessage<T extends GameTypes> =
  /** `mode` tells the client how to keep the connection alive. */
  | { t: "welcome"; seat: Seat; now: number; mode: Game<T>["mode"] }
  | { t: "room"; room: PublicRoom<T> }
  /** The complete view. Turn-based games send it on every change, ticked games on joining a match. */
  | { t: "view"; view: T["View"] }
  /** Ticked games only: changes since the previous `view` or `patch` on this socket. */
  | { t: "patch"; patch: Patch; events: T["Event"][] }
  | { t: "reply"; id: string; result: Applied }
  | { t: "pong"; at: number; now: number }
  | { t: "error"; code: ErrorCode };

/**
 * Clients send this fixed text instead of a `ping` message unless a ticked match is running, so that
 * the platform can answer without waking the room.
 */
export const KEEPALIVE = { ping: "ping", pong: "pong" } as const;

/** Final close codes: a client must not reconnect by itself after one. */
export const CloseCode = {
  replaced: 4001,
  left: 4002,
  rejected: 4003,
  expired: 4004,
} as const;

/** "Try again later": the room gave up on the connection, and the client should make a new one. */
export const RETRY_CLOSE = 1013;

/** Where the room API lives unless a Worker mounts it elsewhere. */
export const ROOMS_PATH = "/api/rooms";

/** Leaves out 0, O, 1, I and L, which people mix up when they read a code aloud. */
export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ROOM_CODE_LENGTH = 6;

const roomCode = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

/** Accepts a code as a person might type it. Returns undefined if it cannot be one. */
export const parseRoomCode = (input: string): string | undefined => {
  const code = input.trim().toUpperCase();
  return roomCode.test(code) ? code : undefined;
};

export type Phase = "lobby" | "starting" | "playing" | "finished";

export type Outcome<T extends GameTypes> =
  | { type: "completed"; result: T["Result"] }
  /** The server lost the match, so nobody won. */
  | { type: "interrupted" };

export interface PublicSeat {
  seat: Seat;
  name: string;
  ready: boolean;
  connected: boolean;
  /** When this disconnected player will forfeit. */
  forfeitAt?: number;
}

export interface PublicRoom<T extends GameTypes> {
  phase: Phase;
  options: T["Options"];
  hostSeat?: Seat;
  seats: PublicSeat[];
  /** The match is waiting for a disconnected player. */
  paused: boolean;
  /** `deadline` while the turn clock runs, `remainingMs` while it is paused, neither if untimed. */
  turn?: { seats: Seat[]; deadline?: number; remainingMs?: number };
  outcome?: Outcome<T>;
}

const encoder = new TextEncoder();

const isText = (value: unknown, min: number, max: number): value is string =>
  typeof value === "string" && value.length >= min && value.length <= max;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Checks everything except `options` and `command`, which stay unknown for the game to parse.
 * Returns undefined for anything malformed or larger than `maxBytes`.
 */
export const parseClientMessage = (
  data: string | ArrayBuffer,
  maxBytes: number,
): ClientMessage | undefined => {
  if (typeof data !== "string" || data.length > maxBytes) return undefined;
  if (encoder.encode(data).byteLength > maxBytes) return undefined;
  const input = parseJson(data);
  if (typeof input !== "object" || input === null) return undefined;
  const fields: Record<string, unknown> = { ...input };

  switch (fields.t) {
    case "hello": {
      const { version, token } = fields;
      const name = typeof fields.name === "string" ? fields.name.trim() : undefined;
      return typeof version === "number" && Number.isSafeInteger(version)
        && isText(token, 16, 4_096) && isText(name, 1, 32)
        ? { t: "hello", version, token, name }
        : undefined;
    }
    case "ready":
      return typeof fields.ready === "boolean" ? { t: "ready", ready: fields.ready } : undefined;
    case "options":
      return "options" in fields ? { t: "options", options: fields.options } : undefined;
    case "command":
      return isText(fields.id, 1, 64) && "command" in fields
        ? { t: "command", id: fields.id, command: fields.command }
        : undefined;
    case "ping":
      return typeof fields.at === "number" && Number.isFinite(fields.at)
        ? { t: "ping", at: fields.at }
        : undefined;
    case "leave":
      return { t: "leave" };
    default:
      return undefined;
  }
};
