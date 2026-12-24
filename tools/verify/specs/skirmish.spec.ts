import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, dragSelectUnits, openGame, snapshot, waitForSnapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/skirmish";
const HOME = "local-command-center";
const RUNNERS = ["ghostrunner-1", "ghostrunner-2", "ghostrunner-3"];

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

// The stills show the game as players see it, so these open the full render.
const shoot = (page: Page, name: string) =>
  page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
const titanium = (page: Page) => page.locator("#titanium-count");
const stat = (page: Page, label: string) =>
  page.locator("#match-stats div", { hasText: label }).locator("dd");

test("units and buildings show their price, take it, give it back, and say what is missing", async ({ page }) => {
  await openGame(page, 77, { render: "full" });
  await expect(titanium(page)).toHaveText("250");
  await clickEntity(page, HOME);
  await expect(page.locator("[data-train-kind] b")).toHaveText(["50 Ti", "60 Ti", "150 Ti", "400 Ti"]);
  await expect(page.locator("[data-train-kind] small")).toHaveText(["8s", "12s", "20s", "35s"]);
  const behemoth = page.locator('[data-train-kind="behemoth"]');
  await expect(behemoth).toHaveAttribute("aria-disabled", "true");
  await shoot(page, "command-center-costs");

  await page.click('[data-train-kind="hornet"]');
  await expect(titanium(page)).toHaveText("100");
  await page.keyboard.press("v");
  await expect(page.locator("#unit-status")).toHaveText("Behemoth needs 300 more Titanium");
  await shoot(page, "command-center-shortfall");
  await expect(page.locator("#unit-status")).toHaveText("", { timeout: 15_000 });
  await page.locator(".production-slot").first().click();
  await expect(titanium(page)).toHaveText("250");

  const drone = (await snapshot(page)).units.find(({ id }) => id === "scout-drone-1")!;
  await clickEntity(page, drone.id);
  await page.keyboard.press("b");
  await expect(page.locator("[data-build-kind] b")).toHaveText(["150 Ti", "600 Ti"]);
  await page.keyboard.press("c");
  await expect(page.locator("#unit-status")).toHaveText("Command Center needs 350 more Titanium");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  await shoot(page, "build-menu-shortfall");
  await page.keyboard.press("t");
  await expect(page.locator("#game")).toHaveClass(/is-targeting/);
  await clickWorld(page, drone.x + 5, drone.z + 5, { y: 0 });
  await expect(titanium(page)).toHaveText("100");
});

test("P and the Pause button stop the match, and P, Escape and Resume carry on", async ({ page }) => {
  await openGame(page, 77, { render: "full" });
  const menu = page.locator("#pause-menu");
  const stopped = async () => {
    await expect(menu).toBeVisible();
    // Frames on their way when the match stopped still arrive, slowly in the full render.
    await page.waitForTimeout(3_000);
    const { tick } = await snapshot(page);
    await page.waitForTimeout(1_500);
    expect((await snapshot(page)).tick).toBe(tick);
    return tick;
  };
  const running = async (from: number) => {
    await expect(menu).toBeHidden();
    // It carries on from where it stopped rather than catching up.
    expect((await snapshot(page)).tick - from).toBeLessThan(40);
    await waitForSnapshot(page, ({ tick }) => tick > from + 5);
  };
  await waitForSnapshot(page, ({ tick }) => tick > 20);
  await dragSelectUnits(page, RUNNERS);
  await page.keyboard.press("p");
  const first = await stopped();
  await shoot(page, "paused");
  // Orders and restarts wait until the match goes on.
  await page.keyboard.press("m");
  await page.keyboard.press("r");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  await expect(page.locator("#restart-confirm")).toBeHidden();
  await page.keyboard.press("p");
  await running(first);

  await page.click("#pause-match");
  const second = await stopped();
  await page.click("#resume-match");
  await running(second);

  await page.click("#pause-match");
  const third = await stopped();
  await page.keyboard.press("Escape");
  await running(third);
  expect((await snapshot(page)).selected.unitIds.sort()).toEqual(RUNNERS);
});

test("destroying the enemy Command Center shows the victory and its numbers, and Play again starts over", async ({ page }) => {
  await openGame(page, 77, { render: "full" });
  const { buildings, units, titaniumDeposits } = await snapshot(page);
  const home = buildings.find(({ id }) => id === HOME)!;
  const enemy = buildings.find(({ id }) => id === "enemy-command-center")!;
  const ore = [...titaniumDeposits].sort((a, b) =>
    Math.hypot(a.x - home.x, a.z - home.z) - Math.hypot(b.x - home.x, b.z - home.z))[0]!;
  const look = (at: { x: number; z: number }) =>
    page.evaluate(([x, z]) => window.__dune77!.view(x, z), [at.x, at.z] as const);

  await clickEntity(page, "scout-drone-1");
  await look(ore);
  await clickWorld(page, ore.x, ore.z, { y: 0.5, button: "right" });
  await look(home);
  await clickEntity(page, HOME);
  await page.keyboard.press("x");

  await dragSelectUnits(page, RUNNERS);
  const guard = units.find(({ id }) => id === "enemy-ghostrunner-1")!;
  await look(guard);
  await clickWorld(page, guard.x, guard.z, { button: "right" });
  await waitForSnapshot(page, (snap) => !snap.units.some(({ id }) => id === guard.id), 120_000);
  await clickWorld(page, enemy.x, enemy.z, { y: 2, button: "right" });
  await waitForSnapshot(page, (snap) => snap.outcome === "victory", 240_000);
  await expect(page.locator("#match-outcome-title")).toHaveText("Victory");
  await expect(stat(page, "Titanium mined")).not.toHaveText("0");
  await expect(stat(page, "Units trained")).toHaveText("1");
  await expect(stat(page, "Units lost")).toHaveText("0");
  await expect(stat(page, "Enemy units destroyed")).toHaveText("1");
  await expect(stat(page, "Match time")).toHaveText((await page.locator("#match-clock").textContent())!);
  await expect(page.locator("#pause-match")).toBeDisabled();
  await page.keyboard.press("p");
  await expect(page.locator("#pause-menu")).toBeHidden();
  await shoot(page, "victory");

  await page.click("#restart-match");
  await expect(page.locator("#loading")).toBeVisible();
  await page.evaluate(() => window.__dune77!.ready());
  await expect(page.locator("#match-outcome")).toBeHidden();
  expect((await snapshot(page)).buildings).toHaveLength(2);
  await expect(titanium(page)).toHaveText("250");
});

test("the enemy AI builds an army and beats a player who does nothing", async ({ page }) => {
  test.setTimeout(480_000);
  await openGame(page, 77, { render: "full", ai: true });
  const grown = await waitForSnapshot(page, (snap) =>
    snap.units.filter((unit) => unit.ownerId === "enemy-player").length >= 10, 200_000);
  expect(grown.units.filter((unit) => unit.ownerId === "enemy-player" && unit.kind === "scout-drone")).toHaveLength(3);
  await waitForSnapshot(page, (snap) => snap.outcome === "defeat", 360_000);
  await expect(page.locator("#match-outcome-title")).toHaveText("Defeat");
  await expect(stat(page, "Units lost")).toHaveText("4");
  await shoot(page, "defeat");
});
