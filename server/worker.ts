import { createRoom, routeRooms, type RoomObject } from "@dune77/multiplayer/server";
import { HEX_ROOMS_PATH } from "../apps/hex/src/online/protocol";
import { DUNE77_ROOMS_PATH } from "../src/multiplayer/protocol";
import { createDune77Game } from "./dune77";
import { hexGame } from "./hex";
import mapPool from "./maps.bin";
import { cloudflareNavigationModule } from "./navigation";

interface Env {
  DUNE77_ROOM: DurableObjectNamespace<RoomObject>;
  HEX_ROOM: DurableObjectNamespace<RoomObject>;
  /** The built website. */
  ASSETS: Fetcher;
}

export class Dune77Room extends createRoom(createDune77Game(mapPool, cloudflareNavigationModule), {
  disconnectPolicy: "pause",
  disconnectGraceMs: 60_000,
}) {}

/** Longer than for the RTS, because players look away while the other one moves. Shared by all drops in a match. */
const HEX_GRACE_MS = 10 * 60_000;

export class HexRoom extends createRoom(hexGame, {
  disconnectGraceMs: HEX_GRACE_MS,
  // By then both players have forfeited.
  unfinishedTurnExpiryMs: HEX_GRACE_MS,
}) {}

export default {
  async fetch(request, env) {
    return await routeRooms(request, env.DUNE77_ROOM, DUNE77_ROOMS_PATH)
      // Another game goes here. Export its room class above, and add its binding and a new migration to
      // `wrangler.jsonc`.
      ?? await routeRooms(request, env.HEX_ROOM, HEX_ROOMS_PATH)
      ?? env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
