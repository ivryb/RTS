import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { clickEntity, minimapPoint, openGame, screenPoint, snapshot, waitForSnapshot, zoomLevel } from '../helpers';

const evidence = 'art/workbench/verify/hud';

test('minimap navigates without changing zoom and ignores its outside corners', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openGame(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await clickEntity(page, 'local-command-center');
  await expect(page.locator('#unit-roster img')).toHaveAttribute('src', /units\/command-center/);
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: `${evidence}/command-center.jpg`, type: 'jpeg', quality: 90 });
  const zoom = await zoomLevel(page);
  const map = page.locator('#minimap');
  const box = (await map.boundingBox())!;
  await map.click({ position: { x: box.width / 2, y: box.height / 2 } });
  const centered = await screenPoint(page, 0, 0);
  expect(Math.abs(centered.x - 720)).toBeLessThanOrEqual(2);
  expect(await zoomLevel(page)).toBe(zoom);
  await map.click({ position: { x: 2, y: 2 } });
  expect(await screenPoint(page, 0, 0)).toEqual(centered);
  await map.focus();
  await page.keyboard.down('ArrowRight');
  await expect.poll(async () => (await screenPoint(page, 0, 0)).x).toBeLessThan(centered.x);
  await page.keyboard.up('ArrowRight');
  expect(await zoomLevel(page)).toBe(zoom);
  await page.screenshot({ path: `${evidence}/minimap-navigation.jpg`, type: 'jpeg', quality: 90 });
  await page.setViewportSize({ width: 640, height: 720 });
  const panel = (await page.locator('#unit-panel').boundingBox())!;
  const minimap = (await page.locator('#map').boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(640);
  expect(minimap.y + minimap.height).toBeLessThanOrEqual(panel.y);
  await page.screenshot({ path: `${evidence}/compact.jpg`, type: 'jpeg', quality: 90 });
  expect(errors).toEqual([]);
});


test('right-clicking the minimap moves the selected unit to that world location', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openGame(page);
  await clickEntity(page, 'ghostrunner-1');
  const unit = (await snapshot(page)).units.find((unit) => unit.id === 'ghostrunner-1')!;
  const target = { x: unit.x - 10, z: unit.z + 10 };
  const point = await minimapPoint(page, target.x, target.z);
  // The minimap takes the focus, and command keys still work from there.
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press('m');
  await expect(page.locator('#game')).toHaveClass(/is-targeting/);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await waitForSnapshot(page, (state) => {
    const moved = state.units.find((unit) => unit.id === 'ghostrunner-1')!;
    return !moved.moving && Math.hypot(moved.x - target.x, moved.z - target.z) < 1;
  });
});


test('enemy selection shows inspection without command buttons or targeting hotkeys', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openGame(page);
  const enemy = (await snapshot(page)).units.find((unit) => unit.ownerId !== 'local-player')!;
  const point = await minimapPoint(page, enemy.x, enemy.z);
  await page.mouse.click(point.x, point.y);
  await clickEntity(page, enemy.id);
  await expect(page.locator('#unit-panel')).toBeVisible();
  await expect(page.locator('#unit-panel :is(.cmd, .kind):visible')).toHaveCount(0);
  await page.keyboard.press('a');
  await expect(page.locator('#game')).not.toHaveClass(/is-targeting/);
  await page.keyboard.press('m');
  await expect(page.locator('#game')).not.toHaveClass(/is-targeting/);
  await page.screenshot({ path: `${evidence}/enemy-inspection.jpg`, type: 'jpeg', quality: 90 });
});

test('an order stands in the same place whatever is selected, and only what the selection can do is offered', async ({ page }) => {
  await openGame(page, 77, { stockpile: 1_000 });
  const { units } = await snapshot(page);
  const mine = (kind: string) => units.find((unit) => unit.ownerId === 'local-player' && unit.kind === kind)!.id;
  const orders = page.locator('[data-action]:visible');
  const places = () => orders.evaluateAll((buttons) => Object.fromEntries(buttons.map((button) =>
    [(button as HTMLElement).dataset.action!, Math.round(button.getBoundingClientRect().left)])));

  for (const width of [1440, 1000, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(([x, z]) => window.__dune77!.view(x, z), [units[0]!.x, units[0]!.z] as const);
    await clickEntity(page, mine('ghostrunner'));
    const soldier = await places();
    expect(Object.keys(soldier)).toEqual(['attack', 'move', 'stop']);
    await clickEntity(page, mine('scout-drone'));
    const scout = await places();
    expect(Object.keys(scout)).toEqual(['attack', 'move', 'stop', 'attack-ground', 'build']);
    expect(scout).toMatchObject(soldier);
    await expect(page.locator('[data-action="attack"]')).toBeDisabled();
    await expect(page.locator('[data-action="build"]')).toBeEnabled();
    await page.keyboard.press('Escape');
  }
});

test('an armed order is named above the strip until it is given or cancelled', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openGame(page, 77, { stockpile: 1_000 });
  const { units } = await snapshot(page);
  const cancel = page.locator('[data-cancel]');
  await clickEntity(page, 'ghostrunner-1');
  await expect(cancel).toBeHidden();
  for (const [key, action, name] of [['a', 'attack', 'Attack'], ['m', 'move', 'Move']] as const) {
    await page.keyboard.press(key);
    await expect(page.locator(`[data-action="${action}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#unit-status b')).toHaveText(name);
    await cancel.click();
    await expect(page.locator(`[data-action="${action}"]`)).toHaveAttribute('aria-pressed', 'false');
    await expect(cancel).toBeHidden();
  }

  const scout = units.find(({ id }) => id === 'scout-drone-1')!;
  await clickEntity(page, scout.id);
  await page.keyboard.press('b');
  await expect(page.locator('[data-build-kind]:visible')).toHaveCount(2);
  await page.keyboard.press('t');
  await expect(page.locator('[data-build-kind="turret"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#unit-status b')).toHaveText('Turret');

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await clickEntity(page, 'local-command-center');
  await page.click('[data-set-rally]');
  await expect(page.locator('[data-set-rally]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#unit-status b')).toHaveText('Rally point');
});
