import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, openGame, screenPoint, snapshot, waitForSnapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/join-construction";

test("sending a second Scout Drone to a construction site marks the site", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openGame(page, 77, { render: "full", stockpile: 2_000 });
  const opening = await snapshot(page);
  const base = opening.buildings.find((building) => building.ownerId === "local-player")!;
  const first = opening.units.find((unit) => unit.kind === "scout-drone" && unit.ownerId === "local-player")!;
  await clickEntity(page, base.id);
  await page.keyboard.press("z");
  const trained = await waitForSnapshot(page, (snap) => snap.units.some((unit) =>
    unit.kind === "scout-drone" && unit.ownerId === "local-player" && unit.id !== first.id && !unit.moving), 60_000);
  const second = trained.units.find((unit) =>
    unit.kind === "scout-drone" && unit.ownerId === "local-player" && unit.id !== first.id)!;

  await clickEntity(page, first.id);
  await page.keyboard.press("b");
  await page.keyboard.press("c");
  const spot = { x: base.x + 16, z: base.z - 6 };
  await page.evaluate(([x, z]) => window.__dune77!.view(x, z, 1), [spot.x, spot.z] as const);
  await clickWorld(page, spot.x, spot.z, { y: 0 });
  const site = (await waitForSnapshot(page, (snap) => snap.buildings.some((building) => building.lifecycle === "constructing")))
    .buildings.find((building) => building.lifecycle === "constructing")!;
  await waitForSnapshot(page, (snap) => Boolean(snap.units.find((unit) => unit.id === first.id)?.buildingWork), 60_000);

  await clickEntity(page, second.id);
  const shoot = async (name: string) => {
    const middle = await screenPoint(page, site.x, site.z, 1);
    await page.screenshot({
      path: `${evidenceDir}/${name}.png`, timeout: 120_000,
      clip: { x: middle.x - 400, y: middle.y - 280, width: 800, height: 560 },
    });
  };
  await page.waitForTimeout(1_000);
  await shoot("1-before-click");
  await clickWorld(page, site.x, site.z, { y: 1, button: "right" });
  await page.mouse.move(300, 23);
  await shoot("2-just-clicked");
  const joined = await waitForSnapshot(page, (snap) =>
    snap.units.find((unit) => unit.id === second.id)?.constructionTargetId === site.id);
  expect(joined.units.find((unit) => unit.id === second.id)!.order).toBe("build");
  await waitForSnapshot(page, (snap) => Boolean(snap.units.find((unit) => unit.id === second.id)?.buildingWork), 60_000);
  await shoot("3-both-building");
});
