import { mkdirSync } from "node:fs";
import { test } from "@playwright/test";

const outputDirectory = "art/workbench/renders/previews";
const scenes = ["buildings", "units", "teams"] as const;
const terrainSeeds = [77, 1234, 2026] as const;

mkdirSync(outputDirectory, { recursive: true });

for (const seed of terrainSeeds) {
  test(`capture terrain seed ${seed}`, async ({ page }) => {
    const started = Date.now();
    await page.setExtraHTTPHeaders({ "Cache-Control": "no-cache" });
    await page.goto(`/tools/preview/?scene=terrain&seed=${seed}&capture=${started}`);
    await page.waitForFunction(() => window.__previewReady === true);
    const filename = seed === terrainSeeds[0] ? "terrain.jpg" : `terrain-seed-${seed}.jpg`;
    await page.screenshot({ path: `${outputDirectory}/${filename}`, type: "jpeg", quality: 90 });
    console.log(`terrain seed ${seed}: ${Date.now() - started}ms`);
  });
}

for (const scene of scenes) {
  test(`capture ${scene}`, async ({ page }) => {
    const started = Date.now();
    await page.setExtraHTTPHeaders({ "Cache-Control": "no-cache" });
    await page.goto(`/tools/preview/?scene=${scene}&seed=77&capture=${started}`);
    await page.waitForFunction(() => window.__previewReady === true);
    await page.screenshot({ path: `${outputDirectory}/${scene}.jpg`, type: "jpeg", quality: 90 });
    console.log(`${scene}: ${Date.now() - started}ms`);
  });
}

test("capture units Behemoth barrage", async ({ page }) => {
  const started = Date.now();
  await page.setExtraHTTPHeaders({ "Cache-Control": "no-cache" });
  await page.goto(`/tools/preview/?scene=units&seed=77&effect=behemoth-barrage&capture=${started}`);
  await page.waitForFunction(() => window.__previewReady === true);
  await page.screenshot({
    path: `${outputDirectory}/behemoth-barrage.jpg`,
    type: "jpeg",
    quality: 92,
  });
  await page.evaluate(() => window.__previewStepEffect?.(0.95));
  await page.screenshot({
    path: `${outputDirectory}/behemoth-barrage-impact.jpg`,
    type: "jpeg",
    quality: 92,
  });
  await page.evaluate(() => window.__previewStepEffect?.(3));
  await page.screenshot({
    path: `${outputDirectory}/behemoth-barrage-aftermath.jpg`,
    type: "jpeg",
    quality: 92,
  });
  console.log(`Behemoth barrage: ${Date.now() - started}ms`);
});


test("capture units sustained Behemoth barrage", async ({ page }) => {
  await page.goto("/tools/preview/?scene=units&seed=77&effect=behemoth-barrage&volleys=15");
  await page.waitForFunction(() => window.__previewReady === true);
  await page.evaluate(() => window.__previewStepEffect?.(6));
  await page.screenshot({ path: `${outputDirectory}/behemoth-barrage-sustained.jpg`, type: "jpeg", quality: 92 });
});

test("capture unit order feedback", async ({ page }) => {
  await page.goto('/tools/preview/?scene=units&seed=77&effect=orders');
  await page.waitForFunction(() => window.__previewReady === true);
  await page.screenshot({ path: `${outputDirectory}/unit-orders.jpg`, type: 'jpeg', quality: 92 });
  await page.evaluate(() => window.__previewStepEffect?.(.5));
  await page.screenshot({ path: `${outputDirectory}/unit-orders-pulse.jpg`, type: 'jpeg', quality: 92 });
  await page.evaluate(() => window.__previewStepEffect?.(.85));
  await page.screenshot({ path: `${outputDirectory}/unit-orders-settled.jpg`, type: 'jpeg', quality: 92 });
});

for (const [name, drones] of [["mining-laser", 3], ["mining-laser-crowd", 20]] as const) {
  test(`capture ${name}`, async ({ page }) => {
    await page.goto(`/tools/preview/?scene=mining&seed=77&drones=${drones}`);
    await page.waitForFunction(() => window.__previewReady === true);
    await page.screenshot({ path: `${outputDirectory}/${name}.jpg`, type: "jpeg", quality: 92 });
    // The scene opens one second in; about half a sweep later the contact has moved along the rock.
    await page.evaluate(() => window.__previewStepEffect?.(1.9));
    await page.screenshot({ path: `${outputDirectory}/${name}-later.jpg`, type: "jpeg", quality: 92 });
  });
}

for (const effect of ["orders-hill", "orders-mountain", "attack-target", "health-bars", "ground-target", "range-terrain"]) {
  test(`capture ${effect} feedback`, async ({ page }) => {
    await page.goto(`/tools/preview/?scene=units&seed=77&effect=${effect}`);
    await page.waitForFunction(() => window.__previewReady === true);
    await page.screenshot({ path: `${outputDirectory}/${effect}.jpg`, type: 'jpeg', quality: 92 });
  });
}
