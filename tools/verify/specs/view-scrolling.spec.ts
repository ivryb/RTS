import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, openGame, screenPoint, snapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/view-scrolling";
const WIDTH = 1280;
const HEIGHT = 800;
const MIDDLE = [640, 300] as const;

test.use({ viewport: { width: WIDTH, height: HEIGHT } });
test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

const shoot = (page: Page, name: string) => page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
/** Where the middle of the map is on the screen, which moves against the view. */
const ground = (page: Page) => screenPoint(page, 0, 0);
const centre = (page: Page) => page.evaluate(() => window.__dune77!.view(0, 0));

/** How far the view goes, right and down the screen in pixels, while `act` runs. */
const travel = async (page: Page, act: () => Promise<unknown>) => {
  const before = await ground(page);
  await act();
  const after = await ground(page);
  return { x: before.x - after.x, y: before.y - after.y };
};
const rest = (page: Page, ms = 900) => travel(page, () => page.waitForTimeout(ms));
const STILL = { x: 0, y: 0 };

const inFullscreen = (page: Page) => page.evaluate(() => Boolean(document.fullscreenElement));
const barButton = (page: Page) => page.locator(".bar-button[data-fullscreen]");
const enterFullscreen = async (page: Page) => {
  await page.keyboard.press("f");
  await expect.poll(() => inFullscreen(page)).toBe(true);
  await page.mouse.move(...MIDDLE);
};

/** The colour drawn at a point of the page. Asking the page which element is there does not say what is painted. */
const paintedAt = async (page: Page, x: number, y: number) => {
  const picture = (await page.screenshot({ clip: { x, y, width: 1, height: 1 }, timeout: 120_000 })).toString("base64");
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = new OffscreenCanvas(1, 1).getContext("2d")!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, picture);
};
const DIALOG_COLOR = [0x16, 0x16, 0x16];
const expectPainted = async (page: Page, dialog: string) => {
  const box = (await page.locator(dialog).boundingBox())!;
  await expect.poll(() => paintedAt(page, Math.round(box.x) + 8, Math.round(box.y) + 8)).toEqual(DIALOG_COLOR);
};

const RIGHT = WIDTH - 1;
const BOTTOM = HEIGHT - 1;

test("in full screen every edge and corner scrolls the view, over the bar and the HUD too", async ({ page }) => {
  await openGame(page);
  await enterFullscreen(page);
  const minimap = (await page.locator(".minimap-panel").boundingBox())!;
  for (const [x, y, right, down] of [
    [0, 400, -1, 0], [RIGHT, 300, 1, 0], [640, 0, 0, -1], [640, BOTTOM, 0, 1],
    [0, 0, -1, -1], [RIGHT, 0, 1, -1], [0, BOTTOM, -1, 1], [RIGHT, BOTTOM, 1, 1],
    // Beside the minimap and under the selection panel.
    [RIGHT, minimap.y + 100, 1, 0], [200, BOTTOM, 0, 1],
  ] as const) {
    await centre(page);
    await page.mouse.move(x, y);
    const moved = await rest(page);
    expect([Math.sign(Math.round(moved.x / 20)), Math.sign(Math.round(moved.y / 20))], `at ${x}, ${y}: ${JSON.stringify(moved)}`)
      .toEqual([right, down]);
    await page.mouse.move(...MIDDLE);
    expect(await rest(page, 300)).toEqual(STILL);
  }

  // On a Mac the mouse goes on into the menu bar or the strip beside the camera, and waits there.
  await centre(page);
  await page.mouse.move(640, -20);
  await page.waitForTimeout(1_000);
  expect((await rest(page, 300)).y).toBeLessThan(-20);

  // A dialog opened by its key stops the push of a mouse that rests at the edge.
  await centre(page);
  await page.mouse.move(RIGHT, 300);
  await page.keyboard.press("r");
  await expect(page.locator("#restart-confirm")).toBeVisible();
  expect(await rest(page, 500)).toEqual(STILL);
});

test("reaching for a button does not move the view", async ({ page }) => {
  await openGame(page);
  await enterFullscreen(page);
  const settings = (await page.locator(".settings summary").boundingBox())!;
  const target = [settings.x + settings.width / 2, settings.y + settings.height / 2] as const;
  // Up through the band below the bar.
  await page.mouse.move(target[0], 200);
  const reach = await travel(page, async () => {
    await page.mouse.move(...target, { steps: 6 });
    await page.waitForTimeout(500);
  });
  // The software renderer stretches the move, so the last of it may count for a few pixels.
  expect(Math.hypot(reach.x, reach.y)).toBeLessThan(6);
  // Every control in the bar and beside the bottom edge holds still under a resting mouse.
  for (const button of await page.locator(".match-bar :is(button, summary):visible, #minimap, .empty-selection").all()) {
    await button.hover();
    expect(await rest(page, 300)).toEqual(STILL);
  }
});

test("a mouse that slips out of a window glides to a stop, and one that leaves on purpose does not scroll", async ({ page }) => {
  await openGame(page);
  for (const [name, x, y, right, down] of [
    ["left", -20, 400, -1, 0], ["right", WIDTH + 20, 300, 1, 0], ["bottom", 640, HEIGHT + 20, 0, 1],
  ] as const) {
    await centre(page);
    await page.mouse.move(...MIDDLE);
    // One jump across the whole band, as a flick of the hand makes.
    const glide = await travel(page, async () => {
      await page.mouse.move(x, y);
      await page.waitForTimeout(1_000);
    });
    expect([Math.sign(Math.round(glide.x / 20)), Math.sign(Math.round(glide.y / 20))], `${name}: ${JSON.stringify(glide)}`)
      .toEqual([right, down]);
    expect(await rest(page), `${name} stops`).toEqual(STILL);
    // Coming back through the band is a reach like any other.
    const back = await travel(page, () => page.mouse.move(...MIDDLE, { steps: 4 }));
    expect(Math.hypot(back.x, back.y), `${name} on the way back`).toBeLessThan(6);
  }

  // Up is where the browser's toolbar is.
  await page.mouse.move(...MIDDLE);
  expect(await travel(page, async () => {
    await page.mouse.move(640, -20);
    await page.waitForTimeout(900);
  })).toEqual(STILL);

  // A selection box that ends outside is a drag, not a scroll.
  await page.mouse.move(...MIDDLE);
  expect(await travel(page, async () => {
    await page.mouse.down();
    await page.mouse.move(WIDTH + 20, 300, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(900);
  })).toEqual(STILL);

  // Another app takes the focus while the edge scrolls.
  await page.mouse.move(...MIDDLE);
  await page.mouse.move(RIGHT, 300);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event("blur"));
  });
  expect(await rest(page)).toEqual(STILL);
  // The mouse crossing the game on its way elsewhere is not playing it.
  await page.mouse.move(RIGHT, 320);
  expect(await rest(page)).toEqual(STILL);
});

/** How fast the view goes to the right, in metres a second of the time the game counts: it skips part of a slow frame. */
const speed = (page: Page) => page.evaluate(async () => {
  const frame = () => new Promise<number>(requestAnimationFrame);
  let last = await frame();
  const from = window.__dune77!.project(0, 0).x;
  let seconds = 0;
  for (let count = 0; count < 12; count++) {
    const now = await frame();
    seconds += Math.min((now - last) / 1000, 0.05);
    last = now;
  }
  const metresPerPixel = 56 / 1.3 / window.innerHeight;
  return (from - window.__dune77!.project(0, 0).x) * metresPerPixel / seconds;
});

test("scroll speed changes the edge and the arrow keys at once, and is remembered", async ({ page }) => {
  await openGame(page);
  const slider = page.locator("#scroll-speed");
  const readout = page.locator("#scroll-speed-level");
  const setSpeed = async (value: string) => {
    await page.click(".settings summary");
    await slider.fill(value);
    await expect(readout).toHaveText(`${value}%`);
    await page.keyboard.press("Escape");
  };
  const expectSpeed = async (wanted: number) => {
    await page.mouse.move(...MIDDLE);
    await centre(page);
    await page.mouse.move(RIGHT, 300);
    await page.waitForTimeout(400);
    const edge = await speed(page);
    await page.mouse.move(...MIDDLE);
    await centre(page);
    await page.keyboard.down("ArrowRight");
    const keys = await speed(page);
    await page.keyboard.up("ArrowRight");
    for (const measured of [edge, keys]) expect(Math.abs(measured / wanted - 1)).toBeLessThan(0.1);
  };
  // 75 m/s at zoom 1, and the game opens at 1.3.
  const DEFAULT = 75 / 1.3;
  await expect(readout).toHaveText("100%");
  await expectSpeed(DEFAULT);
  await setSpeed("40");
  await expectSpeed(DEFAULT * 0.4);
  await setSpeed("200");
  // The minimap keeps the focus after a click, and the arrow keys their speed.
  await page.locator("#minimap").click();
  await expectSpeed(DEFAULT * 2);

  await openGame(page);
  await expect(readout).toHaveText("200%");
  await expectSpeed(DEFAULT * 2);
});

test("the button and F enter and leave full screen, and Escape there cancels orders", async ({ page }) => {
  // Headless Chromium has no window whose Escape to lock; this records that the game asks.
  await page.addInitScript(() => {
    const locks: string[][] = [], escapes: boolean[] = [];
    Object.assign(window, { locks, escapes });
    window.addEventListener("keydown", (event) => {
      if (event.code === "Escape") setTimeout(() => escapes.push(event.defaultPrevented));
    }, true);
    (navigator as unknown as { keyboard: { lock: (codes: string[]) => Promise<void> } }).keyboard.lock =
      async (codes) => { locks.push(codes); };
  });
  await openGame(page);
  const button = barButton(page);
  await expect(button).toHaveAttribute("aria-label", "Full screen");
  await expect(page.locator("#loading")).toBeHidden();
  await shoot(page, "desktop-window");
  await button.click();
  await expect(button).toHaveAttribute("aria-label", "Leave full screen");
  expect(await inFullscreen(page)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { locks: string[][] }).locks)).toEqual([["Escape"]]);
  await page.mouse.move(...MIDDLE);
  await shoot(page, "desktop-fullscreen");

  await clickEntity(page, "ghostrunner-1");
  await page.keyboard.press("m");
  await expect(page.locator("#game")).toHaveClass(/is-targeting/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  // It closes a dialog and nothing behind it.
  await page.keyboard.press("p");
  await expect(page.locator("#pause-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#pause-menu")).toBeHidden();
  expect((await snapshot(page)).selected.unitIds).toEqual(["ghostrunner-1"]);
  expect(await inFullscreen(page)).toBe(true);
  // Safari leaves full screen on a press that the page has not prevented.
  await expect.poll(() => page.evaluate(() => (window as unknown as { escapes: boolean[] }).escapes)).toEqual([true, true]);

  await page.keyboard.press("f");
  await expect(button).toHaveAttribute("aria-label", "Full screen");
  expect(await inFullscreen(page)).toBe(false);

  // Going full screen behind the pause menu leaves the menu in front and the match paused.
  await page.keyboard.press("p");
  await page.keyboard.press("f");
  await expect.poll(() => inFullscreen(page)).toBe(true);
  await expectPainted(page, "#pause-menu");
  await shoot(page, "desktop-pause-fullscreen");
  const { tick } = await snapshot(page);
  await page.waitForTimeout(500);
  expect((await snapshot(page)).tick).toBe(tick);
  await page.keyboard.press("Escape");
  await expect(page.locator("#pause-menu")).toBeHidden();
  await page.keyboard.press("f");
  await expect(button).toHaveAttribute("aria-label", "Full screen");
  // The browser can end it too, and the button follows.
  await enterFullscreen(page);
  await page.evaluate(() => document.exitFullscreen());
  await expect(button).toHaveAttribute("aria-label", "Full screen");
});

test("a refused keyboard lock wish still enters full screen", async ({ page }) => {
  await page.addInitScript(() => {
    const request = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (options) {
      return options ? Promise.reject(new DOMException("", "NotSupportedError")) : request.call(this);
    };
  });
  await openGame(page);
  await enterFullscreen(page);
});

test("full screen is offered before a match, and stays on through loading", async ({ page }) => {
  await page.goto("./rts/?room=ABCDEF&verify=1&render=light");
  const lobby = page.locator("#multiplayer [data-fullscreen]");
  await expect(lobby).toBeVisible();
  await expect(page.locator("#player-name")).toBeFocused();
  await shoot(page, "desktop-lobby");
  await lobby.click();
  await expect(lobby).toHaveAttribute("aria-label", "Leave full screen");
  await expectPainted(page, "#multiplayer");
  await shoot(page, "desktop-lobby-fullscreen");
  await page.click("#close-multiplayer");
  const loading = page.locator("#loading [data-fullscreen]");
  await expect(loading).toHaveText("Leave full screen");
  await shoot(page, "desktop-loading-fullscreen");
  await page.waitForFunction(() => Boolean(window.__dune77));
  await page.evaluate(() => window.__dune77!.ready());
  expect(await inFullscreen(page)).toBe(true);
});

const PICTURED = [390, 768, 844, 1100, 1280];
const SCREENS = {
  touch: [[390, 844], [844, 390], [360, 740], [430, 900], [431, 900], [520, 900], [521, 900], [700, 900], [768, 1024], [820, 1180], [821, 1180]],
  mouse: [[390, 844], [1001, 768], [1100, 800], [1280, 800], [1440, 900]],
} as const;

for (const supported of [true, false]) for (const [pointer, sizes] of Object.entries(SCREENS)) {
  test(`the bar holds together on every ${pointer} screen ${supported ? "with" : "without"} full screen`, async ({ browser }) => {
    const touch = pointer === "touch";
    const context = await browser.newContext({ viewport: { width: sizes[0][0], height: sizes[0][1] }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    // An iPhone, whose Safari has no full screen for web pages.
    if (!supported) await page.addInitScript(() => Object.defineProperty(document, "fullscreenEnabled", { value: false }));
    await openGame(page, 77, { stockpile: 12_345 });
    await expect(page.locator("#loading")).toBeHidden();
    if (!supported) await expect(page.locator(":is([data-fullscreen], [data-fullscreen-hint]):not([hidden])")).toHaveCount(0);
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const name = `${supported ? "bar" : "unsupported"}-${pointer}-${width}x${height}`;
      await expect(barButton(page)).toBeVisible({ visible: supported && width > 430 });
      const boxes = await page.locator(".match-bar :is(.wordmark, #open-multiplayer, #match-clock, .titanium-stockpile, .force-count, #pause-match, summary, .bar-button[data-fullscreen]):visible")
        .evaluateAll((elements) => elements.map((element) => {
          const { left, right } = element.getBoundingClientRect();
          return { name: element.id || element.className || element.getAttribute("aria-label"), left, right };
        }));
      for (const [index, box] of boxes.entries()) {
        expect(box.right, `${name}: ${box.name} is on the screen`).toBeLessThanOrEqual(width);
        if (index) expect(box.left, `${name}: ${box.name} overlaps`).toBeGreaterThanOrEqual(boxes[index - 1]!.right - 0.5);
      }
      const picture = PICTURED.includes(width) ? shoot : async () => {};
      await picture(page, name);
      await page.click(".settings summary");
      await expect(page.locator("#scroll-speed")).toBeVisible({ visible: !touch });
      await expect(page.locator(".narrow-fullscreen")).toBeVisible({ visible: supported && width <= 430 });
      await picture(page, `${name}-settings`);
      await page.click(".help summary");
      await picture(page, `${name}-controls`);
      await page.click(".help summary");
    }
    if (supported && touch) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.click(".settings summary");
      await page.click(".narrow-fullscreen");
      await expect(page.locator(".narrow-fullscreen")).toHaveText("Leave full screen");
      await shoot(page, "bar-touch-390x844-settings-fullscreen");
    }
    await context.close();
  });
}

for (const [width, height, touch] of [[390, 844, true], [844, 390, true], [1280, 800, false]] as const) {
  test(`the loading screen and the lobby offer full screen, ${width} wide`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    // Holds the load at its second step for the picture.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/\.glb/, async (route) => { await held; await route.continue(); });
    await page.goto("./rts/?seed=77&verify=1&render=light");
    await expect(page.locator("#loading [data-fullscreen]")).toBeVisible();
    await shoot(page, `loading-${width}x${height}`);
    release();
    await page.evaluate(() => window.__dune77!.ready());
    await page.click("#open-multiplayer");
    await shoot(page, `lobby-${width}x${height}`);
    await context.close();
  });
}
