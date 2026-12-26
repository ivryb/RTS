import { test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { generateMap, sampleHeight } from "../../../src/map";
import { clickEntity, clickWorld, openGame, screenPoint, snapshot } from "../helpers";

/**
 * Regression capture of the order markers in docs/ground_markers.md, in the full render at the
 * default camera: a move onto open sand, a slope, the ground beside ore and ore itself, a gather
 * order, an attack-move, and a Command Center's rally point on sand and on ore.
 * Writes art/workbench/verify/order-markers/<state>.jpg. Run it on main and on a branch and compare.
 */
const evidenceDir = "art/workbench/verify/order-markers";
const CROP = { width: 640, height: 420 };
const SEED = 77;

type Ground = { x: number; z: number };

/** The steepest ground within reach of the base that units can still stand on, with room around it. */
const findSlope = (base: Ground) => {
  const map = generateMap(SEED, 6);
  const row = map.segments + 1;
  const blocked = (x: number, z: number) => {
    const column = Math.round((x / map.size + 0.5) * map.segments);
    return map.mountainMask![Math.round((z / map.size + 0.5) * map.segments) * row + column]! > 0;
  };
  let best = { x: base.x, z: base.z, slope: 0 };
  for (let x = base.x - 50; x <= base.x + 50; x += 1) {
    for (let z = base.z - 50; z <= base.z + 50; z += 1) {
      if (Math.max(Math.abs(x), Math.abs(z)) > map.size / 2 - 12) continue;
      const near = [-3, 0, 3].flatMap((dx) => [-3, 0, 3].map((dz) => [x + dx, z + dz] as const));
      if (near.some(([nearX, nearZ]) => blocked(nearX, nearZ))) continue;
      const slope = Math.hypot(
        sampleHeight(map, x + 1.5, z) - sampleHeight(map, x - 1.5, z),
        sampleHeight(map, x, z + 1.5) - sampleHeight(map, x, z - 1.5),
      ) / 3;
      if (slope > best.slope && slope < 0.6) best = { x, z, slope };
    }
  }
  return best;
};

const look = (page: Page, { x, z }: Ground) =>
  page.evaluate(([viewX, viewZ]) => window.__dune77!.view(viewX, viewZ, 1), [x, z] as const);

const shoot = async (page: Page, name: string, centre: Ground) => {
  const middle = await screenPoint(page, centre.x, centre.z, 0.8);
  await page.screenshot({
    path: `${evidenceDir}/${name}.jpg`, type: "jpeg", quality: 92, timeout: 120_000,
    clip: { x: middle.x - CROP.width / 2, y: middle.y - CROP.height / 2, ...CROP },
  });
};

const openScene = async (page: Page) => {
  mkdirSync(evidenceDir, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openGame(page, SEED, { render: "full" });
  const snap = await snapshot(page);
  const base = snap.buildings.find((b) => b.kind === "command-center" && b.ownerId === "local-player")!;
  const ore = [...snap.titaniumDeposits]
    .sort((a, b) => Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
  const own = (kind: "ghostrunner" | "scout-drone") =>
    snap.units.find((unit) => unit.kind === kind && unit.ownerId === "local-player")!.id;
  /**
   * Orders the entity to `target` with a right click, or with an armed attack: one picture at once,
   * and one when any first motion is over.
   */
  const order = async (
    id: string, name: string, target: Ground, { y = 0, centre = target, attack = false } = {},
  ) => {
    const { units, buildings } = await snapshot(page);
    await page.keyboard.press("Escape");
    await look(page, [...units, ...buildings].find((entity) => entity.id === id)!);
    await clickEntity(page, id);
    await look(page, centre);
    if (attack) await page.keyboard.press("a");
    await clickWorld(page, target.x, target.z, { y, button: attack ? "left" : "right" });
    await page.mouse.move(640, 40);
    await shoot(page, `${name}-click`, centre);
    await page.waitForTimeout(4500);
    await shoot(page, name, centre);
  };
  /** Open sand that takes a unit a while to reach. */
  const sand = { x: base.x + 16, z: base.z - 4 };
  return { base, ore, sand, soldier: own("ghostrunner"), scout: own("scout-drone"), order };
};

test("order-markers on open ground", async ({ page }) => {
  const { base, sand, soldier, order } = await openScene(page);
  await order(soldier, "move-sand", sand);
  await order(soldier, "move-slope", findSlope(base));
  await order(soldier, "attack-move-sand", sand, { attack: true });
});

test("order-markers beside ore", async ({ page }) => {
  const { base, ore, order } = await openScene(page);
  const beside = (dx: number, dz: number) => {
    const reach = (ore.radius / 1000 + 1.3) / Math.hypot(dx, dz);
    return { x: ore.x + dx * reach, z: ore.z + dz * reach };
  };
  await order(base.id, "rally-beside-ore-left", beside(-1, 1), { centre: ore });
  await order(base.id, "rally-beside-ore-front", beside(1, 1), { centre: ore });
});

test("order-markers on ore", async ({ page }) => {
  const { ore, soldier, scout, order } = await openScene(page);
  await order(soldier, "move-ore", ore, { y: 1 });
  await order(scout, "gather-ore", ore, { y: 1 });
});

test("order-markers of a rally point", async ({ page }) => {
  const { base, ore, sand, order } = await openScene(page);
  await order(base.id, "rally-sand", sand);
  await order(base.id, "rally-ore", ore, { y: 1 });
  // The building stands between the camera and the flag, and hides what is behind it.
  await order(base.id, "rally-behind-building", { x: base.x - 5.6, z: base.z - 5 });
});
