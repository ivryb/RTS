import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { clickEntity, clickWorld, dragSelectUnits, openGame, snapshot, waitForSnapshot, type MatchSnapshot } from "../helpers";

/**
 * How close a crew of Scout Drones works to its ore, in the full render at the default and the
 * closest camera. Writes art/workbench/verify/mining-distance/. Run it on main and on a branch and compare.
 */
const evidenceDir = "art/workbench/verify/mining-distance";
const CREW = 3;

test("a crew of Scout Drones mines close to the rock", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openGame(page, 77, { render: "full", stockpile: 1_000 });
  const opening = await snapshot(page);
  const base = opening.buildings.find((building) => building.ownerId === "local-player")!;
  const ore = [...opening.titaniumDeposits]
    .sort((a, b) => Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
  const crew = (snap: MatchSnapshot) =>
    snap.units.filter((unit) => unit.kind === "scout-drone" && unit.ownerId === "local-player");

  await clickEntity(page, base.id);
  for (let trained = 1; trained < CREW; trained += 1) await page.keyboard.press("z");
  const ready = await waitForSnapshot(page, (snap) =>
    crew(snap).length === CREW && crew(snap).every((unit) => !unit.moving), 60_000);
  await page.keyboard.press("Escape");
  const middle = crew(ready)[0]!;
  await page.evaluate(([x, z]) => window.__dune77!.view(x, z, 1), [middle.x, middle.z] as const);
  await dragSelectUnits(page, crew(ready).map(({ id }) => id));
  await page.evaluate(([x, z]) => window.__dune77!.view(x, z, 1), [ore.x, ore.z] as const);
  for (const height of [1.2, 0.5, 2]) {
    await clickWorld(page, ore.x, ore.z, { y: height, button: "right" });
    if (await waitForSnapshot(page, (snap) => crew(snap).every((unit) => unit.order === "gather"), 4_000)
      .then(() => true, () => false)) break;
  }
  await page.mouse.move(640, 40);

  const working = (snap: MatchSnapshot) =>
    crew(snap).every((unit) => unit.miningLaser && unit.cargoTitanium <= 6);
  const beams: number[] = [];
  for (const [name, zoom] of [["gameplay", 1], ["close", 2.6]] as const) {
    await page.evaluate(([x, z, scale]) => window.__dune77!.view(x, z, scale), [ore.x, ore.z, zoom] as const);
    const mining = await waitForSnapshot(page, working, 120_000);
    // The drones settle at the rock.
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
    beams.push(...crew(mining).map(({ miningLaser }) => Math.hypot(
      miningLaser!.to[0]! - miningLaser!.from[0]!, miningLaser!.to[2]! - miningLaser!.from[2]!)));
  }
  writeFileSync(`${evidenceDir}/beams.json`, JSON.stringify(beams));
  expect(beams).toHaveLength(CREW * 2);
});
