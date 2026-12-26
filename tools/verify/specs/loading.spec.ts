import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { snapshot, waitForSnapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/first-load";

test("the match clock waits for loading, and a restart loads again from 00:00", async ({ page }) => {
  await page.goto("./rts/?seed=77&verify=1&render=light", { waitUntil: "commit" });
  const loading = page.locator("#loading");
  await expect(loading).toHaveAttribute("data-stage", "terrain");
  await page.waitForFunction(() => Boolean(window.__dune77));
  const atReady = () => page.evaluate(async () => {
    await window.__dune77!.ready();
    return { clock: document.querySelector("#match-clock")!.textContent, tick: window.__dune77!.inspect()!.tick };
  });
  expect(await atReady()).toEqual({ clock: "00:00", tick: 0 });
  await expect(loading).toBeHidden();
  await waitForSnapshot(page, ({ tick }) => tick > 15);

  // A restart in the middle of a match asks first.
  await page.keyboard.press("r");
  await page.getByRole("dialog").getByRole("button", { name: "New match" }).click();
  await expect(loading).toBeVisible();
  // A second restart while the first is loading is ignored rather than replacing its world.
  await page.keyboard.press("r");
  expect(await atReady()).toEqual({ clock: "00:00", tick: 0 });
  await expect(loading).toBeHidden();
  await waitForSnapshot(page, ({ tick }) => tick > 5);
  // The player's own; the enemy's stand in the fog.
  expect((await snapshot(page)).units).toHaveLength(4);
});

test("a match that cannot load says so and offers another try", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.route(/titanium-deposit.*\.glb/, (route) => route.abort());
  await page.goto("./rts/?seed=77&verify=1&render=light");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("dialog", { name: "The match did not load" })).toBeVisible();
  await page.screenshot({ path: `${evidenceDir}/loading-failed.png` });
  await page.unroute(/titanium-deposit.*\.glb/);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("#loading")).toBeHidden({ timeout: 60_000 });
});

test("an async match-worker failure surfaces the retry screen instead of hanging", async ({ context, page }) => {
  await context.route(/wasm-compat/, (route) => route.abort());
  await page.goto("./rts/?seed=77&verify=1&render=light");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("dialog", { name: "The match did not load" })).toBeVisible();
  await context.unroute(/wasm-compat/);
  // The other way out is the menu, from which a match loads again.
  await page.getByRole("button", { name: "Main menu" }).click();
  await expect(page.locator("#play")).toBeVisible();
  await page.click("#play");
  await expect(page.locator("#hud")).toBeVisible({ timeout: 60_000 });
});
