import { generateMap, type GeneratedMap } from "./map";
import type { PlayerCount } from "./mapGenerators";

export interface MapWorkerRequest {
  seed: number;
  players: PlayerCount;
}

type WorkerScope = {
  onmessage: ((event: MessageEvent<MapWorkerRequest>) => void) | null;
  postMessage(map: GeneratedMap): void;
};

const scope = globalThis as unknown as WorkerScope;

scope.onmessage = ({ data }) => scope.postMessage(generateMap(data.seed, data.players));
