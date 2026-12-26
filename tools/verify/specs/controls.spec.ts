import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, dragSelectUnits, minimapPoint, openGame, openMatchPage, screenPoint, snapshot, waitForSnapshot, zoomLevel } from "../helpers";

const evidenceDir = "art/workbench/verify/controls";
const HOME = "local-command-center";
const RUNNERS = ["ghostrunner-1", "ghostrunner-2", "ghostrunner-3"];

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
});

const home = async (page: Page) => (await snapshot(page)).buildings.find((building) => building.id === HOME)!;
/** Input is applied when it arrives, but the page may still be drawing the last frame. */
const settle = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const near = (value: number, wanted: number, tolerance = 2) =>
  expect(Math.abs(value - wanted), `${value} should be within ${tolerance} of ${wanted}`).toBeLessThanOrEqual(tolerance);

test("the opening shows the base in the middle, its units in front, and the ore in the clear", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  await openGame(page);
  const { units, titaniumDeposits } = await snapshot(page);
  const base = await home(page);
  const center = await screenPoint(page, base.x, base.z);
  near(center.x, 720);
  near(center.y, 450);

  for (const unit of units.filter(({ ownerId }) => ownerId === "local-player")) {
    expect((await screenPoint(page, unit.x, unit.z)).y).toBeGreaterThan(center.y + 90);
  }

  const deposit = [...titaniumDeposits].sort((a, b) =>
    Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
  const ore = await screenPoint(page, deposit.x, deposit.z);
  const bar = (await page.locator(".bar").boundingBox())!;
  expect(ore.y - 70).toBeGreaterThan(bar.y + bar.height);
  expect(ore.x).toBeGreaterThan(0);

  // The minimap marks the deposit in the ore's pale grey, #e1e6ea.
  const marker = await minimapPoint(page, deposit.x, deposit.z);
  const [red, green, blue] = await page.evaluate(({ x, y }) => {
    const map = document.querySelector<HTMLCanvasElement>("#minimap")!;
    const box = map.getBoundingClientRect();
    const scale = map.width / box.width;
    return [...map.getContext("2d")!.getImageData((x - box.left) * scale, (y - box.top) * scale, 1, 1).data];
  }, marker);
  near(red!, 0xe1, 12);
  near(green!, 0xe6, 12);
  near(blue!, 0xea, 12);
  await page.screenshot({ path: `${evidenceDir}/opening.jpg`, type: "jpeg", quality: 90 });
});

test("right-clicking the ground sets a selected Command Center's rally point", async ({ page }) => {
  await openGame(page);
  await clickEntity(page, HOME);
  const base = await home(page);
  const rally = { x: base.x + 12, z: base.z - 4 };
  await clickWorld(page, rally.x, rally.z, { y: 0, button: "right" });
  await waitForSnapshot(page, (snap) => {
    const point = snap.buildings.find((building) => building.id === HOME)!.rallyPoint;
    return Boolean(point && Math.hypot(point.x - rally.x, point.z - rally.z) < 0.5);
  });
});

test("Escape cancels an order first, then a panel, then the selection, and then opens the menu", async ({ page }) => {
  await openGame(page);
  await clickEntity(page, "ghostrunner-1");
  await page.keyboard.press("m");
  await expect(page.locator("#game")).toHaveClass(/is-targeting/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  expect((await snapshot(page)).selected.unitIds).toEqual(["ghostrunner-1"]);

  // The Cancel button does the same with the mouse.
  await page.keyboard.press("m");
  await page.click("[data-cancel]");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);

  await openMatchPage(page, "settings");
  await expect(page.locator("#scroll-speed")).toBeVisible();
  await expect(page.locator("#developer-settings")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  expect((await snapshot(page)).selected.unitIds).toEqual(["ghostrunner-1"]);

  await page.keyboard.press("Escape");
  expect((await snapshot(page)).selected.unitIds).toEqual([]);
  await expect(page.locator("#match-menu")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("#match-menu")).toBeVisible();
});

test("R asks before it restarts a match, and leaves the browser's reload alone", async ({ page }) => {
  await openGame(page);
  const dialog = page.getByRole("dialog", { name: "Start a new match?" });
  await page.keyboard.press("Control+Shift+KeyR");
  await page.evaluate(() => {
    for (const modifier of ["metaKey", "ctrlKey"]) {
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyR", key: "r", [modifier]: true }));
    }
  });
  await expect(dialog).toBeHidden();
  await waitForSnapshot(page, ({ tick }) => tick > 10);
  await page.keyboard.press("r");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await snapshot(page)).tick).toBeGreaterThan(10);
  await page.keyboard.press("r");
  await dialog.getByRole("button", { name: "New match" }).click();
  await expect(page.locator("#loading")).toBeVisible();
  await page.evaluate(() => window.__dune77!.ready());
  expect((await snapshot(page)).tick).toBeLessThan(10);
});

test("control groups are set, recalled and centred; a double click takes every unit of a kind", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  await openGame(page);
  await dragSelectUnits(page, RUNNERS);
  await page.keyboard.press("Control+Digit1");
  await expect(page.locator("#unit-activity")).toHaveText("Group 1");
  await page.screenshot({ path: `${evidenceDir}/control-group.jpg`, type: "jpeg", quality: 90 });
  await clickEntity(page, HOME);
  await page.keyboard.press("Control+Digit2");
  await page.keyboard.press("1");
  expect((await snapshot(page)).selected.unitIds.sort()).toEqual(RUNNERS);

  const base = await home(page);
  await page.evaluate(([x, z]) => window.__dune77!.view(x + 40, z + 40), [base.x, base.z] as const);
  await page.keyboard.press("2");
  expect((await snapshot(page)).selected.buildingIds).toEqual([HOME]);
  await page.keyboard.press("2");
  const center = await screenPoint(page, base.x, base.z);
  near(center.x, 720);
  near(center.y, 450);

  await page.keyboard.press("Escape");
  const runner = (await snapshot(page)).units.find((unit) => unit.id === "ghostrunner-2")!;
  const point = await screenPoint(page, runner.x, runner.z, 1.1);
  await page.mouse.dblclick(point.x, point.y);
  expect((await snapshot(page)).selected.unitIds.sort()).toEqual(RUNNERS);
});

test("Z, X, C and V train at the Command Center, and its buttons say so", async ({ page }) => {
  await openGame(page, 77, { stockpile: 1_000 });
  await clickEntity(page, HOME);
  await expect(page.locator("[data-train-kind] kbd")).toHaveText(["Z", "X", "C", "V"]);
  for (const key of ["x", "z", "c", "v"]) await page.keyboard.press(key);
  const queued = await waitForSnapshot(page, (snap) =>
    snap.buildings.find((building) => building.id === HOME)!.productionQueue?.length === 4);
  expect(queued.buildings.find((building) => building.id === HOME)!.productionQueue!.map(({ kind }) => kind))
    .toEqual(["ghostrunner", "scout-drone", "hornet", "behemoth"]);
});

test("the ground follows a middle drag and two fingers, and zoom holds the point under the cursor", async ({ page }) => {
  await openGame(page);
  const base = await home(page);
  const point = () => screenPoint(page, base.x, base.z);

  let before = await point();
  await page.mouse.move(900, 300);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(1000, 420, { steps: 4 });
  await page.mouse.up({ button: "middle" });
  let after = await point();
  near(after.x - before.x, 100);
  near(after.y - before.y, 120);

  // Playwright's wheel always reports whole notches, so a trackpad's scroll is dispatched by hand.
  before = after;
  await page.evaluate(() => document.querySelector("#game")!.dispatchEvent(
    new WheelEvent("wheel", { deltaX: 37, deltaY: 53, clientX: 700, clientY: 400, cancelable: true })));
  await settle(page);
  after = await point();
  near(after.x - before.x, -37);
  near(after.y - before.y, -53);
  expect(await zoomLevel(page)).toBe(1);

  await page.waitForTimeout(300);
  before = after;
  await page.mouse.move(before.x, before.y);
  await page.mouse.wheel(0, -240);
  await settle(page);
  expect(await zoomLevel(page)).toBeGreaterThan(1.2);
  after = await point();
  near(after.x, before.x);
  near(after.y, before.y);

  // A trackpad pinch reaches the page as a wheel event with Ctrl.
  const zoomed = await zoomLevel(page);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 25);
  await page.keyboard.up("Control");
  await settle(page);
  expect(await zoomLevel(page)).toBeLessThan(zoomed);
  after = await point();
  near(after.x, before.x);
  near(after.y, before.y);

  await page.waitForTimeout(300);
  await openMatchPage(page, "settings");
  await page.locator("#scroll-mode").getByText("Move the view").click();
  await page.click("#close-page");
  await page.mouse.move(before.x, before.y);
  await page.mouse.wheel(0, -120);
  await settle(page);
  near((await point()).y - after.y, 120);
});

test("a pan key held while Cmd goes down does not stick", async ({ page }) => {
  await openGame(page);
  const base = await home(page);
  const x = async () => (await screenPoint(page, base.x, base.z)).x;
  const start = await x();
  await page.keyboard.down("ArrowRight");
  await expect.poll(x).toBeLessThan(start - 10);
  await page.keyboard.down("Meta");
  await settle(page);
  const stopped = await x();
  await page.waitForTimeout(500);
  expect(await x()).toBe(stopped);
});

test("the screen's edge pans the view, and letters and the HUD do not", async ({ page }) => {
  await openGame(page);
  const base = await home(page);
  const point = () => screenPoint(page, base.x, base.z);
  const still = async () => {
    await settle(page);
    const before = await point();
    await page.waitForTimeout(400);
    expect(await point()).toEqual(before);
  };
  const start = await point();
  for (const [x, y, axis, sign] of [[1438, 300, "x", -1], [2, 300, "x", 1], [1000, 10, "y", 1], [720, 898, "y", -1]] as const) {
    const before = (await point())[axis];
    await page.mouse.move(x, y);
    await expect.poll(async () => ((await point())[axis] - before) * sign).toBeGreaterThan(15);
    await page.mouse.move(720, 300);
    await still();
  }

  // The bar at the top and a held button leave the view alone; so does a mouse that left the page.
  await page.mouse.move(720, 40);
  await still();
  await page.mouse.move(720, 300);
  await page.mouse.down();
  await page.mouse.move(1438, 300);
  await still();
  await page.mouse.up();
  await page.mouse.move(1438, 300);
  await page.evaluate(() => document.documentElement.dispatchEvent(new PointerEvent("pointerleave")));
  await still();
  await page.mouse.move(720, 300);

  await page.evaluate(([x, z]) => window.__dune77!.view(x, z), [base.x, base.z] as const);
  for (const key of ["w", "a", "s", "d"]) await page.keyboard.down(key);
  await still();
  near((await point()).x, start.x);
});
