import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, dragSelectUnits, openGame, snapshot, waitForSnapshot } from "../helpers";

/**
 * Shift queues orders behind each other: a group's moves and attack-move, and a Scout Drone's buildings
 * and mining. Writes art/workbench/verify/order-queue/ in the full render at the default camera.
 */
const evidenceDir = "art/workbench/verify/order-queue";

const open = async (page: Page) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openGame(page, 77, { render: "full", stockpile: 2_000 });
  const snap = await snapshot(page);
  const own = snap.units.filter((unit) => unit.ownerId === "local-player");
  const base = snap.buildings.find((building) => building.ownerId === "local-player")!;
  const ore = [...snap.titaniumDeposits]
    .sort((a, b) => Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
  return { own, base, ore };
};
const look = (page: Page, x: number, z: number) =>
  page.evaluate(([viewX, viewZ]) => window.__dune77!.view(viewX, viewZ, 1), [x, z] as const);
const shoot = async (page: Page, name: string) => {
  await page.mouse.move(300, 23);
  await page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
};

test("a group walks a chain of moves that ends in an attack-move, and Stop clears it", async ({ page }) => {
  const { own, base } = await open(page);
  const group = own.filter((unit) => unit.kind !== "scout-drone").map(({ id }) => id);
  await look(page, base.x, base.z);
  await dragSelectUnits(page, group);
  const { selected } = await snapshot(page);
  // Back and forth round the base: a full render is slow, and the group walks on while it is clicked and drawn.
  const stop = (right: number, down: number) => ({ x: base.x + right + down, z: base.z - right + down });
  const [first, ...moves] = [stop(14, 4), stop(9, -13), stop(-14, -7), stop(14, -4), stop(-9, 7)] as const;
  const last = stop(-16, 1);
  await clickWorld(page, first.x, first.z, { y: 0, button: "right" });
  await page.keyboard.down("Shift");
  for (const { x, z } of moves) await clickWorld(page, x, z, { y: 0, button: "right" });
  await page.keyboard.press("a");
  await clickWorld(page, last.x, last.z, { y: 0 });
  await page.keyboard.up("Shift");
  const queued = await waitForSnapshot(page, (snap) =>
    snap.units.find(({ id }) => id === group[0])?.queuedOrders?.at(-1)?.type === "attack-move");
  for (const id of selected.unitIds.filter((unit) => group.includes(unit))) {
    expect(queued.units.find((unit) => unit.id === id)!.queuedOrders?.at(-1)?.type).toBe("attack-move");
  }
  await shoot(page, "1-group-chain");
  await waitForSnapshot(page, (snap) =>
    snap.units.find(({ id }) => id === group[0])?.order === "attack-move", 90_000);
  await shoot(page, "2-group-last-leg");
  await page.keyboard.press("s");
  await waitForSnapshot(page, (snap) => group.every((id) => {
    const unit = snap.units.find((other) => other.id === id);
    return unit?.order === "idle" && !unit.queuedOrders;
  }));
});

test("a Scout Drone builds two Turrets and then mines", async ({ page }) => {
  const { own, base, ore } = await open(page);
  const scout = own.find((unit) => unit.kind === "scout-drone")!.id;
  await clickEntity(page, scout);
  const away = Math.atan2(base.z - ore.z, base.x - ore.x);
  const beside = (offset: number) => ({
    x: ore.x + Math.cos(away + offset) * 12, z: ore.z + Math.sin(away + offset) * 12,
  });
  await look(page, ore.x, ore.z);
  await page.keyboard.press("b");
  await page.keyboard.press("t");
  await page.keyboard.down("Shift");
  let placed = 0;
  // The map decides which spots are free, so it tries some all round until two are taken.
  for (const offset of [0.7, -0.7, 1.4, -1.4, 0, 2.1, -2.1]) {
    if (placed === 2) break;
    const spot = beside(offset);
    await clickWorld(page, spot.x, spot.z, { y: 0 });
    await page.waitForTimeout(1_500);
    placed = (await snapshot(page)).buildings.filter(({ kind }) => kind === "turret").length;
  }
  expect(placed).toBe(2);
  // The building stays armed for as long as Shift is held.
  await page.mouse.move(800, 300);
  await page.screenshot({ path: `${evidenceDir}/3-placing.png`, timeout: 120_000 });
  await page.keyboard.up("Shift");
  await expect(page.locator('[data-build-kind="turret"]')).toBeHidden();

  await page.keyboard.down("Shift");
  await clickWorld(page, ore.x, ore.z, { y: 1.2, button: "right" });
  await page.keyboard.up("Shift");
  const queued = await waitForSnapshot(page, (snap) =>
    snap.units.find(({ id }) => id === scout)?.queuedOrders?.at(-1)?.type === "gather");
  expect(queued.units.find(({ id }) => id === scout)!.queuedOrders!.map(({ type }) => type).slice(-2)).toEqual(["build", "gather"]);
  await shoot(page, "4-scout-chain");
  await waitForSnapshot(page, (snap) => Boolean(snap.units.find(({ id }) => id === scout)?.miningLaser), 180_000);
  expect((await snapshot(page)).buildings.filter(({ kind }) => kind === "turret").map(({ lifecycle }) => lifecycle))
    .toEqual(["active", "active"]);
});

test("the chain stays readable over ground nobody has explored", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openGame(page, 77, { render: "full", fog: true });
  const { units, buildings: [base] } = await snapshot(page);
  const scout = units.find((unit) => unit.kind === "scout-drone")!.id;
  await clickEntity(page, scout);
  // Open ground past what the base and the Scout Drone see.
  const at = (metres: number, degrees: number) => ({
    x: base!.x + Math.cos(degrees * Math.PI / 180) * metres, z: base!.z + Math.sin(degrees * Math.PI / 180) * metres,
  });
  const middle = at(46, 100);
  await look(page, middle.x, middle.z);
  await page.keyboard.down("Shift");
  for (const { x, z } of [at(40, 100), at(48, 80), at(56, 100), at(48, 120)]) await clickWorld(page, x, z, { y: 0, button: "right" });
  await page.keyboard.up("Shift");
  await waitForSnapshot(page, (snap) => (snap.units.find(({ id }) => id === scout)?.queuedOrders?.length ?? 0) >= 2);
  await shoot(page, "5-chain-into-the-dark");
});
