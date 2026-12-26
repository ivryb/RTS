import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { openGame, openMatchPage, screenPoint, snapshot, waitForSnapshot, zoomLevel } from "../helpers";

const evidenceDir = "art/workbench/verify/touch";
const HOME = "local-command-center";
const SCOUT = "scout-drone-1";

const SCREENS = {
  "ipad-pro-landscape": { width: 1366, height: 1024 },
  "ipad-landscape": { width: 1180, height: 820 },
  "ipad-portrait": { width: 820, height: 1180 },
  "ipad-mini-portrait": { width: 744, height: 1133 },
  "phone-portrait": { width: 390, height: 844 },
  "small-phone-landscape": { width: 667, height: 375 },
  "wide-touch-screen": { width: 1536, height: 900 },
  "phone-landscape": { width: 844, height: 390 },
};

test.use({ hasTouch: true, isMobile: true, viewport: SCREENS["ipad-landscape"] });

type Point = { x: number; y: number };

/** Real touches through the browser's own input path: Playwright itself only taps. */
const fingers = async (page: Page) => {
  const client = await page.context().newCDPSession(page);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: Point[]) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
  return {
    /** Moves every finger from its first point to its second, then lifts them all. */
    drag: async (paths: [Point, Point][], whileDown?: () => Promise<void>) => {
      const at = (share: number) => paths.map(([from, to]) => ({
        x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share,
      }));
      for (let count = 1; count <= paths.length; count += 1) await send("touchStart", at(0).slice(0, count));
      for (let step = 1; step <= 5; step += 1) await send("touchMove", at(step / 5));
      await whileDown?.();
      await send("touchEnd", []);
    },
  };
};

const tapEntity = async (page: Page, id: string, heights = [1.1, 2.5, 0.5, 4]) => {
  for (const height of heights) {
    const snap = await snapshot(page);
    const entity = [...snap.units, ...snap.buildings].find((candidate) => candidate.id === id)!;
    const point = await screenPoint(page, entity.x, entity.z, height);
    await page.touchscreen.tap(point.x, point.y);
    const { selected } = await snapshot(page);
    if ([...selected.unitIds, ...selected.buildingIds].includes(id)) return;
  }
  throw new Error(`tapEntity: could not select ${id}`);
};
const unitIn = async (page: Page, id: string) => (await snapshot(page)).units.find((unit) => unit.id === id)!;
const look = (page: Page, { x, z }: { x: number; z: number }) =>
  page.evaluate(([viewX, viewZ]) => window.__dune77!.view(viewX, viewZ), [x, z] as const);

for (const [name, viewport] of Object.entries(SCREENS)) {
  test(`${name}: nothing in the HUD overlaps and every button fits a finger`, async ({ page }) => {
    mkdirSync(evidenceDir, { recursive: true });
    await page.setViewportSize(viewport);
    await openGame(page, 77, { stockpile: 1_000 });
    await expect(page.locator("#loading")).toBeHidden();
    const shoot = (state: string) =>
      page.screenshot({ path: `${evidenceDir}/${name}-${state}.jpg`, type: "jpeg", quality: 90 });
    await shoot("opening");

    const layout = async () => page.evaluate(() => {
      const box = (element: Element) => {
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
        return { name: element.id || element.className || element.textContent!.trim(), left, right, top, bottom, width, height };
      };
      const shown = (selector: string) => [...document.querySelectorAll(selector)]
        .filter((element) => element.getClientRects().length).map(box);
      return {
        bar: shown("#open-menu, .bar .cell"),
        targets: shown("#open-menu, #unit-panel button"),
        panels: shown("#open-menu, .bar, #map, #unit-panel"),
        parts: shown("#unit-panel button, .summary"),
        labels: [...document.querySelectorAll("#unit-panel .cmd")]
          .filter((button) => button.getClientRects().length)
          .map((button) => ({
            icon: box(button.querySelector("svg")!), label: box(button.querySelector("span")!), button: box(button),
          })),
      };
    });
    const check = async () => {
      const { bar, targets, panels, parts, labels } = await layout();
      for (const group of [bar, panels, parts]) {
        for (const [index, a] of group.entries()) {
          expect(a.left, `${a.name} starts on screen`).toBeGreaterThanOrEqual(0);
          expect(a.right, `${a.name} ends on screen`).toBeLessThanOrEqual(viewport.width);
          for (const b of group.slice(index + 1)) {
            const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
            expect(apart, `${a.name} and ${b.name} do not overlap`).toBe(true);
          }
        }
      }
      for (const target of targets) {
        expect(target.width, `${target.name} is wide enough`).toBeGreaterThanOrEqual(44);
        expect(target.height, `${target.name} is tall enough`).toBeGreaterThanOrEqual(44);
      }
      for (const { icon, label, button } of labels) {
        expect(label.top, `${label.name} clears its icon`).toBeGreaterThanOrEqual(icon.bottom - 1);
        expect(label.bottom).toBeLessThanOrEqual(button.bottom);
      }
    };
    await check();
    await look(page, await unitIn(page, SCOUT));
    await tapEntity(page, SCOUT);
    await page.tap('[data-action="build"]');
    await expect(page.locator("[data-cancel]")).toBeVisible();
    await check();
    await shoot("scout-build-menu");
    await page.tap("[data-cancel]");
    await page.tap("[data-deselect]");
    await expect(page.locator("#unit-roster")).toBeHidden();
    await expect(page.locator("#box-select")).toBeVisible();
    await look(page, (await snapshot(page)).buildings.find(({ id }) => id === HOME)!);
    await tapEntity(page, HOME);
    const place = () => page.locator('[data-train-kind="ghostrunner"]').boundingBox();
    const placeBefore = await place();
    for (const kind of ["ghostrunner", "ghostrunner", "hornet"]) await page.tap(`[data-train-kind="${kind}"]`);
    await expect(page.locator(".production-slot").first()).toBeVisible();
    // Or the second tap of two would land on the queue and cancel what the first one ordered.
    expect(await place()).toEqual(placeBefore);
    await check();
    await shoot("command-center");
    await openMatchPage(page, "help");
    await expect(page.getByText("Double-tap")).toBeVisible();
    await expect(page.locator("#close-page")).toBeInViewport({ ratio: 1 });
    await shoot("controls");
  });
}

test("one finger pans, two pan and pinch, and Box select turns the drag into a selection", async ({ page }) => {
  await openGame(page);
  const touch = await fingers(page);
  const base = (await snapshot(page)).buildings.find(({ id }) => id === HOME)!;
  const at = () => screenPoint(page, base.x, base.z);
  const moved = async (action: () => Promise<void>) => {
    const from = await at();
    await action();
    const to = await at();
    return { x: to.x - from.x, y: to.y - from.y };
  };

  const one = await moved(() => touch.drag([[{ x: 500, y: 300 }, { x: 560, y: 390 }]]));
  expect(Math.abs(one.x - 60)).toBeLessThanOrEqual(2);
  expect(Math.abs(one.y - 90)).toBeLessThanOrEqual(2);
  expect((await snapshot(page)).selected.unitIds).toEqual([]);

  const two = await moved(() => touch.drag([
    [{ x: 500, y: 300 }, { x: 440, y: 250 }], [{ x: 600, y: 300 }, { x: 540, y: 250 }],
  ]));
  expect(Math.abs(two.x + 60)).toBeLessThanOrEqual(2);
  expect(Math.abs(two.y + 50)).toBeLessThanOrEqual(2);

  // Spreading the fingers around the base zooms in and leaves it between them.
  const middle = await at();
  const spread = await moved(() => touch.drag([
    [{ x: middle.x - 50, y: middle.y }, { x: middle.x - 100, y: middle.y }],
    [{ x: middle.x + 50, y: middle.y }, { x: middle.x + 100, y: middle.y }],
  ]));
  expect(Math.hypot(spread.x, spread.y)).toBeLessThanOrEqual(3);
  await expect.poll(() => zoomLevel(page)).toBeCloseTo(2, 2);
  expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);

  await look(page, base);
  await page.tap("#box-select");
  const units = (await snapshot(page)).units.filter(({ ownerId }) => ownerId === "local-player");
  const points = await Promise.all(units.map((unit) => screenPoint(page, unit.x, unit.z, 1.1)));
  const corner = (pick: (...values: number[]) => number, margin: number) => ({
    x: pick(...points.map(({ x }) => x)) + margin, y: pick(...points.map(({ y }) => y)) + margin,
  });
  const still = await moved(() => touch.drag([[corner(Math.min, -20), corner(Math.max, 20)]], async () => {
    await expect(page.locator("#selection-box")).toBeVisible();
    await page.screenshot({ path: `${evidenceDir}/box-select.jpg`, type: "jpeg", quality: 90 });
  }));
  expect(still).toEqual({ x: 0, y: 0 });
  expect((await snapshot(page)).selected.unitIds).toHaveLength(units.length);
});

test("taps select, move, attack, harvest, build and resume building", async ({ page }) => {
  await openGame(page);
  const touch = await fingers(page);
  const opening = await snapshot(page);
  const base = opening.buildings.find(({ id }) => id === HOME)!;

  await tapEntity(page, "ghostrunner-1");
  const ground = await screenPoint(page, base.x + 12, base.z + 2);
  await page.touchscreen.tap(ground.x, ground.y);
  await waitForSnapshot(page, (snap) => snap.units.find(({ id }) => id === "ghostrunner-1")!.order === "move");

  // A tap on another unit changes the selection instead of sending the first one there.
  await tapEntity(page, "ghostrunner-2");
  const enemy = opening.buildings.find(({ id }) => id === "enemy-command-center")!;
  await look(page, enemy);
  const target = await screenPoint(page, enemy.x, enemy.z, 2);
  await page.touchscreen.tap(target.x, target.y);
  await waitForSnapshot(page, (snap) => snap.units.find(({ id }) => id === "ghostrunner-2")!.order === "attack");

  // Building: a finger aims, sliding a second one in pans instead of placing, and lifting confirms.
  await look(page, await unitIn(page, SCOUT));
  await tapEntity(page, SCOUT);
  await page.tap('[data-action="build"]');
  await page.tap('[data-build-kind="turret"]');
  const scout = await unitIn(page, SCOUT);
  const spot = await screenPoint(page, scout.x + 5, scout.z + 5);
  await touch.drag([[spot, { x: spot.x, y: spot.y - 60 }], [{ x: spot.x + 90, y: spot.y }, { x: spot.x + 90, y: spot.y - 60 }]]);
  expect((await snapshot(page)).buildings).toHaveLength(opening.buildings.length);
  await expect(page.locator("[data-cancel]")).toBeVisible();
  const site = await screenPoint(page, scout.x + 5, scout.z + 5);
  await page.touchscreen.tap(site.x, site.y);
  const placed = await waitForSnapshot(page, (snap) => snap.buildings.some(({ lifecycle }) => lifecycle === "constructing"));
  const turret = placed.buildings.find(({ lifecycle }) => lifecycle === "constructing")!;

  // Harvest leaves the site unfinished; tapping it sends the Scout back.
  const deposit = [...opening.titaniumDeposits].sort((a, b) =>
    Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
  const scoutOrder = async () => (await unitIn(page, SCOUT)).order;
  const tapUntil = async (thing: { x: number; z: number }, order: string) => {
    await look(page, thing);
    for (const height of [0.5, 1.2, 2, 0.2]) {
      const point = await screenPoint(page, thing.x, thing.z, height);
      await page.touchscreen.tap(point.x, point.y);
      if (await expect.poll(scoutOrder, { timeout: 3_000 }).toBe(order).then(() => true, () => false)) return;
    }
    throw new Error(`the Scout Drone never got the order ${order}`);
  };
  await tapUntil(deposit, "gather");
  await tapUntil(turret, "build");
});
