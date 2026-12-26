import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, minimapPoint, openGame, snapshot, waitForSnapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/fog-of-war";
const PLAYER = "local-player";
const SCOUT = "scout-drone-1";

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

const shoot = (page: Page, name: string) =>
  page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });

const look = (page: Page, x: number, z: number, zoom = 1) =>
  page.evaluate(([viewX, viewZ, viewZoom]) => window.__dune77!.view(viewX, viewZ, viewZoom), [x, z, zoom] as const);

/** How bright the minimap is at a point of the world, from 0 to 255. */
const minimapLight = async (page: Page, x: number, z: number) => {
  const point = await minimapPoint(page, x, z);
  return page.evaluate(([pageX, pageY]) => {
    const canvas = document.querySelector<HTMLCanvasElement>("#minimap")!;
    const box = canvas.getBoundingClientRect();
    const [red, green, blue] = canvas.getContext("2d")!.getImageData(
      (pageX - box.left) / box.width * canvas.width, (pageY - box.top) / box.height * canvas.height, 1, 1).data;
    return (red! + green! + blue!) / 3;
  }, [point.x, point.y] as const);
};

const sendScout = async (page: Page, x: number, z: number) => {
  const point = await minimapPoint(page, x, z);
  await page.mouse.click(point.x, point.y, { button: "right" });
};

test("the player sees and builds only near their own forces, scouts the enemy's base, and remembers it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // What there is to find, from the same match without fog.
  await openGame(page);
  const all = await snapshot(page);
  const theirBase = all.buildings.find(({ ownerId }) => ownerId !== PLAYER)!;
  const theirUnits = all.units.filter(({ ownerId }) => ownerId !== PLAYER).map(({ id }) => id);

  await openGame(page, 77, { fog: true, stockpile: 5_000 });
  const opening = await snapshot(page);
  const base = opening.buildings[0]!;
  expect(opening.buildings.map(({ ownerId }) => ownerId)).toEqual([PLAYER]);
  expect(opening.units.map(({ ownerId }) => ownerId)).toEqual(Array(4).fill(PLAYER));
  await page.waitForTimeout(1_000);
  await shoot(page, "opening");
  expect(await minimapLight(page, theirBase.x, theirBase.z)).toBeLessThan(25);

  // A turret placed in the dark is refused with the reason, and nothing is paid.
  const toEnemy = Math.hypot(theirBase.x - base.x, theirBase.z - base.z);
  const along = (metres: number) => ({
    x: base.x + (theirBase.x - base.x) / toEnemy * metres, z: base.z + (theirBase.z - base.z) / toEnemy * metres,
  });
  await clickEntity(page, SCOUT);
  await page.keyboard.press("b");
  await page.click('[data-build-kind="turret"]');
  const dark = along(48);
  await look(page, dark.x, dark.z);
  await clickWorld(page, dark.x, dark.z, { y: 0 });
  await expect(page.locator("#unit-status")).toContainText("Out of sight");
  await shoot(page, "build-refused");
  expect((await snapshot(page)).buildings).toHaveLength(1);
  await page.keyboard.press("Escape");

  // The Scout Drone flies up to the enemy's base.
  await clickEntity(page, SCOUT);
  const lookout = along(toEnemy - 20);
  await sendScout(page, lookout.x, lookout.z);
  const met = await waitForSnapshot(page, ({ units, buildings }) =>
    units.some(({ id }) => theirUnits.includes(id)) && buildings.some(({ id }) => id === theirBase.id), 90_000);
  expect(met.buildings.find(({ id }) => id === theirBase.id)).toMatchObject({ remembered: false });
  await waitForSnapshot(page, ({ units }) => !units.find(({ id }) => id === SCOUT)!.moving, 60_000);
  await look(page, theirBase.x, theirBase.z);
  await page.waitForTimeout(1_000);
  await shoot(page, "enemy-in-sight");
  const seenLight = await minimapLight(page, theirBase.x + 22, theirBase.z);

  // Once it has left, the base is a memory and its defenders are gone from view.
  await sendScout(page, base.x + 12, base.z);
  const left = await waitForSnapshot(page, ({ units, buildings }) =>
    !units.some(({ id }) => theirUnits.includes(id)) && Boolean(buildings.find(({ id }) => id === theirBase.id)?.remembered), 60_000);
  expect(left.units).toHaveLength(4);
  await page.waitForTimeout(1_000);
  await shoot(page, "enemy-remembered");
  const rememberedLight = await minimapLight(page, theirBase.x + 22, theirBase.z);
  expect(rememberedLight).toBeLessThan(seenLight * 0.8);
  expect(rememberedLight).toBeGreaterThan(20);
  expect(errors).toEqual([]);
});
