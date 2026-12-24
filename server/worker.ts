import { createRoom, routeRooms, type RoomObject } from "@dune77/multiplayer/server";
import { createDune77Game } from "./dune77";
import mapPool from "./maps.bin";
import { cloudflareNavigationModule } from "./navigation";

interface Env {
  ROOM: DurableObjectNamespace<RoomObject>;
  /** The built website, where the Worker serves it too. */
  ASSETS?: Fetcher;
}

export class Room extends createRoom(createDune77Game(mapPool, cloudflareNavigationModule), {
  disconnectPolicy: "pause",
  disconnectGraceMs: 60_000,
}) {}

export default {
  async fetch(request, env) {
    return await routeRooms(request, env.ROOM)
      ?? await env.ASSETS?.fetch(request)
      ?? new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
