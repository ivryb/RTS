import type { LoadingManager } from "three";

const STAGES = [
  ["terrain", "Generating terrain"],
  ["assets", "Downloading assets"],
  ["navigation", "Building navigation"],
  ["shaders", "Preparing shaders"],
] as const;

type LoadingStage = typeof STAGES[number][0];

/** Hands the main thread back until the browser has painted, so the screen keeps moving. */
export const nextPaint = () => new Promise<void>((resolve) => {
  // A hidden tab paints nothing, and a match opened in one still loads.
  if (document.hidden) setTimeout(resolve);
  else requestAnimationFrame(() => setTimeout(resolve));
});

/** Drives the loading screen that `index.html` paints before any script has run. */
export const createLoadingScreen = (root: HTMLElement) => {
  const label = root.querySelector<HTMLElement>("[data-label]")!;
  const count = root.querySelector<HTMLElement>("[data-count]")!;
  const segments = [...root.querySelectorAll<HTMLElement>("[data-segment]")];
  const retry = root.querySelector<HTMLButtonElement>("button")!;
  retry.addEventListener("click", () => location.reload());

  /** `complete` is how much of the stage is done, from 0 to 1. */
  const show = (stage: LoadingStage, complete = 0, detail = "") => {
    const current = STAGES.findIndex(([id]) => id === stage);
    root.hidden = false;
    root.dataset.stage = stage;
    label.textContent = STAGES[current]![1];
    count.textContent = detail;
    root.style.setProperty("--progress", String((current + complete) / STAGES.length));
    for (const [index, segment] of segments.entries()) {
      segment.style.setProperty("--complete", String(index < current ? 1 : index === current ? complete : 0));
      segment.classList.toggle("is-current", index === current);
    }
  };

  /** Fades out to the match behind it. */
  const finish = async () => {
    show("shaders", 1);
    label.textContent = "Ready";
    root.dataset.stage = "ready";
    await Promise.allSettled(root.getAnimations().map((animation) => animation.finished));
    if (root.dataset.stage === "ready") root.hidden = true;
  };

  const fail = () => {
    root.dataset.stage = "failed";
    label.textContent = "The battlefield could not load. Check your connection, then try again.";
    count.textContent = "";
    retry.hidden = false;
    retry.focus();
  };

  return { show, finish, fail };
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
