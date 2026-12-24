import { createRoom, routeRooms, type RoomObject } from "@dune77/multiplayer/server";
import { DUNE77_ROOMS_PATH } from "../src/multiplayer/protocol";
import { createDune77Game } from "./dune77";
import mapPool from "./maps.bin";
import { cloudflareNavigationModule } from "./navigation";

interface Env {
  DUNE77_ROOM: DurableObjectNamespace<RoomObject>;
  /** The built website. */
  ASSETS: Fetcher;
}

export class Dune77Room extends createRoom(createDune77Game(mapPool, cloudflareNavigationModule), {
  disconnectPolicy: "pause",
  disconnectGraceMs: 60_000,
}) {}

export default {
  async fetch(request, env) {
    return await routeRooms(request, env.DUNE77_ROOM, DUNE77_ROOMS_PATH)
      // Another game goes here, as `?? await routeRooms(request, env.HEX_ROOM, "/api/mp/hex/rooms")`. Export
      // its `HexRoom` class above, and add its binding and a new migration to `wrangler.jsonc`.
      ?? env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
