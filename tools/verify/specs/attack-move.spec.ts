import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import {
  clickEntity, clickWorld, dragSelectUnits, minimapPoint, openGame, screenPoint, snapshot, waitForSnapshot,
  type MatchSnapshot,
} from "../helpers";

const evidenceDir = "art/workbench/verify/attack-move";
const BASE = "local-command-center";
const PLAYER = "local-player";

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

const look = (page: Page, { x, z }: { x: number; z: number }, zoom = 1) =>
  page.evaluate(([viewX, viewZ, viewZoom]) => window.__dune77!.view(viewX, viewZ, viewZoom), [x, z, zoom] as const);
const shoot = (page: Page, name: string) =>
  page.screenshot({ path: `${evidenceDir}/${name}.jpg`, type: "jpeg", quality: 90, timeout: 120_000 });
const soldiers = ({ units }: MatchSnapshot, ownerId: string) =>
  units.filter((unit) => unit.kind === "ghostrunner" && unit.ownerId === ownerId);
const centre = (units: { x: number; z: number }[]) => ({
  x: units.reduce((sum, { x }) => sum + x, 0) / units.length, z: units.reduce((sum, { z }) => sum + z, 0) / units.length,
});
const nearestOre = ({ titaniumDeposits, buildings }: MatchSnapshot) => {
  const base = buildings.find(({ id }) => id === BASE)!;
  return [...titaniumDeposits].sort((a, b) =>
    Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
};

test("one attack-move sends a crowd through an enemy crowd", async ({ page }) => {
  await openGame(page, 77, { army: 15 });
  const opening = await snapshot(page);
  const army = soldiers(opening, PLAYER);
  const enemy = centre(soldiers(opening, "enemy-player"));
  expect(army).toHaveLength(18);
  await look(page, centre(army));
  await dragSelectUnits(page, army.map(({ id }) => id));
  await look(page, enemy);
  await page.keyboard.press("a");
  // On the ground beside the crowd: a click on one of them would be an attack on that one.
  await clickWorld(page, enemy.x - 5, enemy.z + 5, { y: 0 });
  await page.mouse.move(300, 23);
  await waitForSnapshot(page, (snap) => soldiers(snap, PLAYER).every(({ order }) => order === "attack-move"));
  await shoot(page, "ordered");

  const fighting = await waitForSnapshot(page, (snap) =>
    soldiers(snap, PLAYER).filter(({ attacking }) => attacking).length >= 8, 90_000);
  await look(page, centre(soldiers(fighting, "enemy-player")));
  await shoot(page, "fighting");
  const won = await waitForSnapshot(page, (snap) => !soldiers(snap, "enemy-player").length, 60_000);
  expect(soldiers(won, PLAYER).length).toBeGreaterThan(0);
  // The enemy base is within sight, so the same order takes it on next.
  await waitForSnapshot(page, (snap) =>
    snap.buildings.find(({ id }) => id === "enemy-command-center")!.health < 2_500, 30_000);
  await shoot(page, "at-the-base");
});

test("a Scout trained at a Command Center rallied onto ore mines it untouched", async ({ page }) => {
  await openGame(page, 77, { render: "full" });
  const opening = await snapshot(page);
  const ore = nearestOre(opening);
  await clickEntity(page, BASE);
  await look(page, ore);
  await clickWorld(page, ore.x, ore.z, { button: "right" });
  await waitForSnapshot(page, (snap) =>
    snap.buildings.find(({ id }) => id === BASE)!.rallyPoint?.depositId === ore.id);
  await page.click('[data-train-kind="scout-drone"]');
  await page.click('[data-train-kind="ghostrunner"]');
  await page.mouse.move(300, 23);
  const known = new Set(opening.units.map(({ id }) => id));
  const recruit = (snap: MatchSnapshot, kind: string) =>
    snap.units.find((unit) => unit.kind === kind && !known.has(unit.id));
  await waitForSnapshot(page, (snap) => Boolean(recruit(snap, "scout-drone")?.miningLaser), 60_000);
  await shoot(page, "rallied-scout-mining");
  await waitForSnapshot(page, (snap) => recruit(snap, "ghostrunner")?.moving === false, 60_000);
  await shoot(page, "rallied-soldier-waiting");
  await waitForSnapshot(page, (snap) => (recruit(snap, "scout-drone")?.cargoTitanium ?? 0) > 0
    && recruit(snap, "scout-drone")?.harvest?.phase === "to-dropoff", 30_000);
});

test("the minimap takes the same orders", async ({ page }) => {
  await openGame(page, 77);
  const opening = await snapshot(page);
  const ore = nearestOre(opening);
  const unit = (snap: MatchSnapshot, id: string) => snap.units.find((candidate) => candidate.id === id)!;
  const click = async (x: number, z: number, button: "left" | "right") => {
    const point = await minimapPoint(page, x, z);
    await page.mouse.click(point.x, point.y, { button });
  };
  const viewed = () => screenPoint(page, ore.x, ore.z);

  await clickEntity(page, "ghostrunner-1");
  const before = await viewed();
  await page.keyboard.press("a");
  await click(0, 0, "left");
  await waitForSnapshot(page, (snap) => unit(snap, "ghostrunner-1").order === "attack-move");
  await click(ore.x + 12, ore.z, "right");
  await waitForSnapshot(page, (snap) => unit(snap, "ghostrunner-1").order === "move");
  expect(await viewed()).toEqual(before);

  await clickEntity(page, BASE);
  await click(ore.x, ore.z, "right");
  await waitForSnapshot(page, (snap) =>
    snap.buildings.find(({ id }) => id === BASE)!.rallyPoint?.depositId === ore.id);

  await clickEntity(page, "scout-drone-1");
  await click(ore.x, ore.z, "right");
  await waitForSnapshot(page, (snap) => unit(snap, "scout-drone-1").order === "gather");

  // With no order armed, a left click still moves the view.
  await click(0, 0, "left");
  await expect.poll(viewed).not.toEqual(before);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1180, height: 820 } });

  test("Attack then a tap attack-moves, and Set rally point then a tap on ore rallies there", async ({ page }) => {
    await openGame(page, 77);
    const opening = await snapshot(page);
    const ore = nearestOre(opening);
    const base = opening.buildings.find(({ id }) => id === BASE)!;
    const tap = async (at: { x: number; z: number }, y: number) => {
      const point = await screenPoint(page, at.x, at.z, y);
      await page.touchscreen.tap(point.x, point.y);
    };
    await tap(opening.units.find(({ id }) => id === "ghostrunner-1")!, 1.1);
    await page.tap('[data-action="attack"]');
    // Far enough to be caught on its way.
    const goal = { x: 0, z: 0 };
    await look(page, goal);
    await tap(goal, 0);
    await waitForSnapshot(page, (snap) => snap.units.find(({ id }) => id === "ghostrunner-1")!.order === "attack-move");
    await page.tap("[data-deselect]");
    await look(page, base);
    await tap(base, 2.5);
    await page.tap("[data-set-rally]");
    await look(page, ore);
    await tap(ore, 1);
    await waitForSnapshot(page, (snap) =>
      snap.buildings.find(({ id }) => id === BASE)!.rallyPoint?.depositId === ore.id);
  });
});
