import { createRoom, routeRooms, type RoomObject } from "./server";
import { nim, race } from "./testGames";

interface Env {
  /** Bound by each test server to one of the classes below. */
  ROOMS: DurableObjectNamespace<RoomObject>;
  BANNED_TOKEN: string;
}

export const Nim = createRoom(nim);

export const Race = createRoom(race().game, {
  silentDropMs: 1_500,
  identify: async (token, env: Env) => token === env.BANNED_TOKEN ? undefined : { playerId: token },
});

export default {
  async fetch(request, env) {
    // Lets a test make the first randomly chosen code collide with a room that exists.
    let taken = request.headers.get("X-First-Code");
    const rooms: Pick<typeof env.ROOMS, "getByName"> = {
      getByName(code) {
        const name = taken ?? code;
        taken = null;
        return env.ROOMS.getByName(name);
      },
    };
    return await routeRooms(request, rooms)
      ?? await routeRooms(request, rooms, "/api/games/other/rooms")
      ?? new Response("static page");
  },
} satisfies ExportedHandler<Env>;
