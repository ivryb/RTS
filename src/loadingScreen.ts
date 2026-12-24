import type { LoadingManager } from "three";
import { UNIT_CATALOG, type UnitKind } from "./unitCatalog";

const STAGES = [
  ["terrain", "Generating terrain"],
  ["assets", "Downloading assets"],
  ["navigation", "Building navigation"],
  ["shaders", "Preparing shaders"],
] as const;

type LoadingStage = typeof STAGES[number][0];

/** Each is about a unit in the picture, which `rts/index.html` pins by the same id. It shows the first. */
const FIELD_NOTES: readonly { unit: UnitKind; text: string }[] = [
  { unit: "behemoth", text: "Its rockets cannot reach anything right beside it, and they do not spare your own units." },
  { unit: "ghostrunner", text: "For the same Titanium, Ghostrunners beat Hornets. Get them in close." },
  { unit: "hornet", text: "It shoots from well back. Keep your Ghostrunners in front of it." },
  { unit: "scout-drone", text: "You can have three. Keep them on Titanium until something needs building." },
  { unit: "behemoth", text: "It outranges Turrets. Let it break them before the rest of the army goes in." },
];
const NOTE_SECONDS = 7;

/** Hands the main thread back until the browser has painted, so the screen keeps moving. */
export const nextPaint = () => new Promise<void>((resolve) => {
  // A hidden tab paints nothing, and a match opened in one still loads.
  if (document.hidden) setTimeout(resolve);
  else requestAnimationFrame(() => setTimeout(resolve));
});

/** Drives the loading screen that `rts/index.html` paints before any script has run. */
export const createLoadingScreen = (root: HTMLElement) => {
  const label = root.querySelector<HTMLElement>("[data-label]")!;
  const count = root.querySelector<HTMLElement>("[data-count]")!;
  const plates = [...root.querySelectorAll<HTMLElement>(".track i")];
  const pin = root.querySelector<HTMLElement>(".pin")!;
  const note = root.querySelector<HTMLElement>(".note")!;
  const retry = root.querySelector<HTMLButtonElement>(".console button")!;
  let noteIndex = 0;
  let noteTimer: ReturnType<typeof setInterval> | undefined;
  retry.addEventListener("click", () => location.reload());

  const turnNote = () => {
    noteIndex = (noteIndex + 1) % FIELD_NOTES.length;
    const { unit, text } = FIELD_NOTES[noteIndex]!;
    pin.dataset.unit = unit;
    note.querySelector("strong")!.textContent = UNIT_CATALOG[unit].name;
    note.querySelector("p")!.textContent = text;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const options = { duration: 320, easing: "cubic-bezier(.23, 1, .32, 1)" };
    note.animate({ opacity: [0, 1] }, options);
    // The brackets close in on the unit, as a sight does.
    pin.animate({ opacity: [0, 1], transform: [still ? "none" : "scale(1.25)", "none"] }, options);
  };
  const stopNotes = () => {
    clearInterval(noteTimer);
    noteTimer = undefined;
  };

  /** `complete` is how much of the stage is done, from 0 to 1. */
  const show = (stage: LoadingStage, complete = 0, detail = "") => {
    const current = STAGES.findIndex(([id]) => id === stage);
    root.hidden = false;
    root.dataset.stage = stage;
    label.textContent = STAGES[current]![1];
    count.textContent = detail;
    const seated = Math.floor((current + complete) / STAGES.length * plates.length);
    for (const [index, plate] of plates.entries()) {
      plate.classList.toggle("is-seated", index < seated);
      plate.classList.toggle("is-next", index === seated);
    }
    noteTimer ??= setInterval(turnNote, NOTE_SECONDS * 1000);
  };

  /** Fades out to the match behind it. */
  const finish = async () => {
    show("shaders", 1);
    stopNotes();
    label.textContent = "Ready";
    root.dataset.stage = "ready";
    await Promise.allSettled(root.getAnimations().map((animation) => animation.finished));
    if (root.dataset.stage === "ready") root.hidden = true;
  };

  /** Only the picture, behind the multiplayer lobby until a match gives it something to load. */
  const idle = () => {
    root.dataset.stage = "lobby";
  };

  const fail = () => {
    stopNotes();
    root.dataset.stage = "failed";
    label.textContent = "The battlefield could not load. Check your connection, then try again.";
    count.textContent = "";
    retry.hidden = false;
    retry.focus();
  };

  return { show, idle, finish, fail };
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
