import type { GeneratedMap } from "./map";
import type { PlayerCount } from "./mapGenerators";
import type { MapWorkerRequest } from "./mapWorker";

const generateInWorker = (request: MapWorkerRequest) => new Promise<GeneratedMap>((resolve, reject) => {
  const worker = new Worker(new URL("./mapWorker.ts", import.meta.url), { type: "module" });
  worker.postMessage(request);
  worker.onmessage = ({ data }: MessageEvent<GeneratedMap>) => {
    worker.terminate();
    resolve(data);
  };
  worker.onerror = (event) => {
    worker.terminate();
    reject(new Error(`Map ${request.seed} failed to generate: ${event.message}`));
  };
});

let latest: MapWorkerRequest & { map: GeneratedMap } | undefined;

/**
 * Generates a match's map off the main thread, which it would block for seconds. The latest map
 * is kept, so a restart reuses it: a match reads its map and never changes it.
 */
export const loadMap = async (seed: number, players: PlayerCount = 6): Promise<GeneratedMap> => {
  if (latest?.seed !== seed || latest.players !== players) {
    latest = { seed, players, map: await generateInWorker({ seed, players }) };
  }
  return latest.map;
};
