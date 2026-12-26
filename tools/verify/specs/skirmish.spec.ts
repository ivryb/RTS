import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, dragSelectUnits, openGame, openMatchPage, snapshot, waitForSnapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/skirmish";
const HOME = "local-command-center";
const RUNNERS = ["ghostrunner-1", "ghostrunner-2", "ghostrunner-3"];

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

// The stills show the game as players see it, so these open the full render.
const shoot = async (page: Page, name: string) => {
  // A panel fades in, which takes a few of Boat's slow frames.
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
};
const titanium = (page: Page) => page.locator("#titanium-count");
const stat = (page: Page, label: string) =>
  page.locator("#match-stats div", { hasText: label }).locator("dd");

test("units and buildings show their price, take it, give it back, and say what is missing", async ({ page }) => {
  await openGame(page, 77, { render: "full" });
  await expect(titanium(page)).toHaveText("250");
  await clickEntity(page, HOME);
  await expect(page.locator("[data-train-kind] .cost > span")).toHaveText(["50", "60", "150", "400"]);
  await expect(page.locator("[data-train-kind] small")).toHaveText(["8s", "12s", "20s", "35s"]);
  const behemoth = page.locator('[data-train-kind="behemoth"]');
  await expect(behemoth).toHaveAttribute("aria-disabled", "true");
  await shoot(page, "command-center-costs");

  await page.click('[data-train-kind="hornet"]');
  await expect(titanium(page)).toHaveText("100");
  await page.keyboard.press("v");
  await expect(page.locator("#unit-status")).toHaveText("Behemoth needs 300 more Titanium");
  await shoot(page, "command-center-shortfall");
  await expect(page.locator("#unit-status")).toBeHidden({ timeout: 15_000 });
  await page.locator(".production-slot").first().click();
  await expect(titanium(page)).toHaveText("250");

  const drone = (await snapshot(page)).units.find(({ id }) => id === "scout-drone-1")!;
  await clickEntity(page, drone.id);
  await page.keyboard.press("b");
  await expect(page.locator("[data-build-kind] .cost > span")).toHaveText(["150", "600"]);
  await page.keyboard.press("c");
  await expect(page.locator("#unit-status")).toHaveText("Command Center needs 350 more Titanium");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  await shoot(page, "build-menu-shortfall");
  await page.keyboard.press("t");
  await expect(page.locator("#game")).toHaveClass(/is-targeting/);
  await clickWorld(page, drone.x + 5, drone.z + 5, { y: 0 });
  await expect(titanium(page)).toHaveText("100");
});

test("every panel over a match stops its clock at once, and closing it carries on", async ({ page }) => {
  await openGame(page);
  const panel = page.locator("dialog[open]");
  const stopped = async () => {
    await expect(panel).toHaveCount(1);
    // Frames on their way when the match stopped still arrive.
    await page.waitForTimeout(1_000);
    const { tick } = await snapshot(page);
    await page.waitForTimeout(1_000);
    expect((await snapshot(page)).tick).toBe(tick);
    return tick;
  };
  const running = async (from: number) => {
    await expect(panel).toHaveCount(0);
    // It carries on from where it stopped rather than catching up.
    expect((await snapshot(page)).tick - from).toBeLessThan(40);
    await waitForSnapshot(page, ({ tick }) => tick > from + 5);
  };
  const press = (key: string) => () => page.keyboard.press(key);
  const click = (selector: string) => () => page.click(selector);
  await waitForSnapshot(page, ({ tick }) => tick > 20);
  await dragSelectUnits(page, RUNNERS);

  await page.keyboard.press("p");
  const first = await stopped();
  await shoot(page, "menu-over-match");
  // Orders wait until the match goes on.
  await page.keyboard.press("m");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  await page.keyboard.press("p");
  await running(first);

  const ways: [name: string, open: () => Promise<void>, close: () => Promise<void>][] = [
    ["the menu's button", click("#open-menu"), click('[data-item="resume"]')],
    ["How to play by its key", press("?"), click("#close-page")],
    ["Settings", () => openMatchPage(page, "settings"), press("Escape")],
    ["the question before a restart", press("r"), () => page.getByRole("button", { name: "Keep playing" }).click()],
  ];
  for (const [name, open, close] of ways) {
    await test.step(name, async () => {
      await open();
      const at = await stopped();
      await close();
      await running(at);
    });
  }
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
  await expect(stat(page, "Units destroyed")).toHaveText("1");
  await expect(stat(page, "Time")).toHaveText((await page.locator("#match-clock").textContent())!);
  await shoot(page, "victory");
  // The board stays to be looked at, and the result comes back.
  await page.click("#view-board");
  await expect(page.locator("#match-outcome")).toBeHidden();
  await shoot(page, "victory-board");
  await page.click("#view-result");
  await expect(page.locator("#match-outcome")).toBeVisible();

  // Nothing is lost any more, so nobody asks.
  await page.click("#play-again");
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
