import type {
  LocalWorkerMessage,
  LocalWorkerReply,
  MatchFrame,
} from "../matchSession";
import { replay, type RecordedCommand } from "./matchRecord";
import { LocalUnitSimulation, SIMULATION_TICK_SECONDS } from "./units";
import { initializeNavigation } from "./navigation";

type WorkerScope = {
  onmessage: ((event: MessageEvent<LocalWorkerMessage>) => void) | null;
  postMessage(message: LocalWorkerReply): void;
};

const scope = globalThis as unknown as WorkerScope;
// Surface rejections from async onmessage handlers to worker.onerror so loading fails instead of hanging.
globalThis.addEventListener("unhandledrejection", (event) => {
  throw (event as PromiseRejectionEvent).reason;
});
let simulation: LocalUnitSimulation | undefined;
let playerId = "";
let version = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let previousTime = performance.now();
let accumulator = 0;
/** Not reported yet. */
let commands: RecordedCommand[] = [];

const stopClock = () => {
  clearInterval(timer);
  timer = undefined;
};

const publishFrame = (change: Partial<MatchFrame> = {}) => {
  if (!simulation) return;
  const frame: MatchFrame = {
    version: ++version,
    tick: simulation.currentTick,
    full: true,
    ...simulation.viewOf(playerId),
    events: simulation.drainEvents().filter(({ hiddenFrom }) => !hiddenFrom?.includes(playerId)),
    matchResult: simulation.matchResult,
    ...change,
  };
  scope.postMessage({ type: "frame", frame, commands });
  commands = [];
};

const pump = () => {
  if (!simulation || simulation.matchResult) return;
  const now = performance.now();
  accumulator += Math.min((now - previousTime) / 1_000, 0.5);
  previousTime = now;
  let stepped = false;
  while (accumulator >= SIMULATION_TICK_SECONDS) {
    simulation.step();
    accumulator -= SIMULATION_TICK_SECONDS;
    stepped = true;
    if (simulation.matchResult) {
      accumulator = 0;
      break;
    }
  }
  if (stepped) publishFrame();
  if (simulation.matchResult) stopClock();
};

scope.onmessage = async ({ data }) => {
  if (data.type === "init") {
    await initializeNavigation();
    playerId = data.playerId;
    simulation?.dispose();
    simulation = new LocalUnitSimulation(data.units, data.buildings, data.terrain, data.options);
    const { record } = data;
    if (!record) return publishFrame();
    let reportedAt = performance.now();
    try {
      replay(simulation, playerId, record, (tick) => {
        if (performance.now() - reportedAt < 100) return;
        reportedAt = performance.now();
        scope.postMessage({ type: "replaying", share: tick / record.tick });
      });
    } catch (error) {
      console.error(error);
      scope.postMessage({ type: "outdated" });
      return;
    }
    // The page has not watched the match so far, so it has to be told where the player has been.
    publishFrame({ explored: simulation.exploredBy(playerId) });
    return;
  }
  if (!simulation) return;
  if (data.type === "start") {
    previousTime = performance.now();
    accumulator = 0;
    timer ??= setInterval(pump, 25);
    return;
  }
  if (data.type === "pause") {
    stopClock();
    return;
  }
  // Its id only tells this visit's commands apart. The next one numbers its own from 1.
  commands.push({ tick: simulation.currentTick, command: { ...data.command, commandId: undefined } });
  const result = simulation.dispatch(playerId, data.command);
  scope.postMessage({ type: "command-result", result });
  if (result.accepted && !result.duplicate) publishFrame();
};
