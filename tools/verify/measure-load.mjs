// Times a first load of the built game: what blocks the page, how far the loading screen gets and
// when, and where the match clock stands when the player first sees the game.
// Usage: node tools/verify/measure-load.mjs <label> [baseURL]   (default http://localhost:4173, `vite preview`)
// Writes load-<label>.json and screenshots of the loading screen and the ready game to
// art/workbench/verify/first-load/. VIEWPORT=390x844 changes the page size, and CAPTURE_STAGES=1
// also captures each loading stage, which slows the load it measures.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { chromiumArgs } from "../chromium.ts";

const [label = "run", baseURL = "http://localhost:4173"] = process.argv.slice(2);
const [width, height] = (process.env.VIEWPORT ?? "1440x900").split("x").map(Number);
const outputDirectory = "art/workbench/verify/first-load";
mkdirSync(outputDirectory, { recursive: true });

const browser = await chromium.launch({ args: chromiumArgs });
try {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const load = { longTasks: [], stages: [] };
    window.__load = load;
    new PerformanceObserver((list) => {
      for (const { startTime, duration } of list.getEntries()) {
        load.longTasks.push({ start: Math.round(startTime), ms: Math.round(duration) });
      }
    }).observe({ type: "longtask", buffered: true });
    const record = () => {
      const stage = document.querySelector("#loading")?.dataset.stage;
      if (stage && load.stages.at(-1)?.stage !== stage) load.stages.push({ stage, at: Math.round(performance.now()) });
    };
    new MutationObserver(record).observe(document, { subtree: true, childList: true, attributeFilter: ["data-stage"] });
  });
  // A screenshot waits for the main thread, so these are taken as the page allows.
  const capture = (name) => page.screenshot({
    path: `${outputDirectory}/${label}-${name}.png`, timeout: 120_000, animations: "allow",
  });
  await page.goto(`${baseURL}/rts/?seed=77&verify=1&ai=off`, { waitUntil: "commit" });
  const stageCaptures = (async () => {
    for (const stage of ["terrain", "assets", "navigation", "shaders"]) {
      const reached = await page.waitForFunction(
        (wanted) => document.querySelector("#loading")?.dataset.stage === wanted, stage, { timeout: 120_000, polling: 50 },
      ).then(() => true, () => false);
      if (reached && process.env.CAPTURE_STAGES) await capture(`loading-${stage}`);
    }
  })();
  if (!process.env.CAPTURE_STAGES) stageCaptures.catch(() => {});
  else await stageCaptures;
  await page.waitForFunction(() => Boolean(window.__dune77), undefined, { timeout: 120_000 });
  const ready = await page.evaluate(async () => {
    await window.__dune77.ready();
    const at = Math.round(performance.now());
    return {
      readyMs: at,
      clock: document.querySelector("#match-clock").textContent,
      tick: window.__dune77.inspect().tick,
      programs: window.__dune77.programs().length,
    };
  });
  await page.waitForTimeout(3_000);
  await capture("ready");
  const restartMs = await page.evaluate(async () => {
    const start = performance.now();
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyR" }));
    // The question before a restart answers itself.
    [...document.querySelectorAll("dialog[open] button")].at(-1).click();
    await new Promise((resolve) => setTimeout(resolve));
    await window.__dune77.ready();
    return Math.round(performance.now() - start);
  });
  const report = await page.evaluate((state) => {
    const loading = window.__load.longTasks.filter(({ start }) => start < state.readyMs);
    return {
      ...state,
      firstContentfulPaintMs: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1),
      longestBlockMs: Math.max(0, ...loading.map(({ ms }) => ms)),
      blockedMs: loading.reduce((sum, { ms }) => sum + ms, 0),
      longTasks: loading,
      stages: window.__load.stages,
      overlayGone: document.documentElement.dataset.screen === "match",
      transferredMB: Math.round(performance.getEntriesByType("resource").reduce((sum, { transferSize }) => sum + transferSize, 0) / 1e5) / 10,
    };
  }, ready);
  const result = { label, ...report, restartMs, errors };
  writeFileSync(`${outputDirectory}/load-${label}.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
  if (errors.length) process.exitCode = 1;
} finally {
  await browser.close();
}
