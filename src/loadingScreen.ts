import type { LoadingManager } from "three";
import { requireElement } from "./dom";

/** What a match waits for, in order, and where on the line each begins. The models take most of the time. */
const STAGES = {
  joining: { label: "Joining the match", from: 0 },
  terrain: { label: "Building terrain", from: 0 },
  assets: { label: "Loading models", from: 0.1 },
  navigation: { label: "Finding paths", from: 0.75 },
  replay: { label: "Restoring your match", from: 0.75 },
  shaders: { label: "Preparing the view", from: 0.82 },
  ready: { label: "Ready", from: 1 },
} as const;

type LoadingStage = keyof typeof STAGES;

/** Hands the main thread back until the browser has painted, so the screen keeps moving. */
export const nextPaint = () => new Promise<void>((resolve) => {
  // A hidden tab paints nothing, and a match opened in one still loads.
  if (document.hidden) setTimeout(resolve);
  else requestAnimationFrame(() => setTimeout(resolve));
});

/** The screen over a match that is being made ready. */
export const createLoadingScreen = () => {
  const screen = requireElement("#loading");
  const step = requireElement("#loading-step");
  const share = requireElement("#loading-share");
  const line = requireElement("#loading-line");
  const froms = Object.values(STAGES).map(({ from }) => from);

  /** `complete` is how much of the stage is done, from 0 to 1. */
  const show = (stage: LoadingStage, complete = 0) => {
    const { label, from } = STAGES[stage];
    const next = froms.find((other) => other > from) ?? 1;
    const done = from + (next - from) * complete;
    screen.dataset.stage = stage;
    step.textContent = label;
    share.textContent = `${Math.round(done * 100)}%`;
    line.style.scale = `${done} 1`;
  };
  return {
    /** `title` is empty until the map is known. */
    open(mode: string, title: string) {
      requireElement("#loading-mode").textContent = mode;
      requireElement("#loading-map").textContent = title;
    },
    show,
    /** Fades to the match behind it. */
    async close() {
      show("ready");
      await screen.animate({ opacity: [1, 0] }, { duration: 320, easing: "ease-out" }).finished;
    },
  };
};

/** Counts the files a loading manager fetches from its creation on; pictures packed inside a model are not files. */
export const trackDownloads = (manager: LoadingManager, onChange: (done: number, total: number) => void) => {
  const requested = new Set<string>(), finished = new Set<string>();
  let settle = () => {};
  const report = () => {
    onChange(finished.size, requested.size);
    if (finished.size === requested.size) settle();
  };
  manager.setURLModifier((url) => {
    if (!/^(blob|data):/.test(url) && !requested.has(url)) {
      requested.add(url);
      report();
    }
    return url;
  });
  // three.js also reports a failed file here, so a missing texture does not hold the match up.
  manager.onProgress = (url) => {
    if (!requested.has(url) || finished.has(url)) return;
    finished.add(url);
    report();
  };
  return {
    settled: () => new Promise<void>((resolve) => {
      settle = resolve;
      report();
    }),
    stop() {
      manager.setURLModifier(undefined);
      manager.onProgress = () => {};
    },
  };
};
