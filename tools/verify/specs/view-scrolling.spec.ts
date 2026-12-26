import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, openGame, openMatchPage, screenPoint, snapshot } from "../helpers";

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
/** Runs `act` and expects the dialog still painted on top after it, where it was before. */
const expectStillPainted = async (page: Page, dialog: string, act: () => Promise<unknown>) => {
  const box = (await page.locator(dialog).boundingBox())!;
  const color = () => paintedAt(page, Math.round(box.x) + 60, Math.round(box.y) + 8);
  // Its entrance has to be over for the two colours to compare.
  await page.waitForTimeout(400);
  const before = await color();
  await act();
  await expect.poll(async () => Math.max(...(await color()).map((channel, index) => Math.abs(channel - before[index]!)))).toBeLessThan(6);
};

const RIGHT = WIDTH - 1;
const BOTTOM = HEIGHT - 1;

test("in full screen every edge and corner scrolls the view, over the bar and the HUD too", async ({ page }) => {
  await openGame(page);
  await enterFullscreen(page);
  const minimap = (await page.locator("#map").boundingBox())!;
  for (const [x, y, right, down] of [
    [0, 400, -1, 0], [RIGHT, 300, 1, 0], [640, 0, 0, -1], [640, BOTTOM, 0, 1],
    [0, 0, -1, -1], [RIGHT, 0, 1, -1], [0, BOTTOM, -1, 1], [RIGHT, BOTTOM, 1, 1],
    // Beside the minimap and under it.
    [0, minimap.y + 100, -1, 0], [200, BOTTOM, 0, 1],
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
  await expect(page.getByRole("dialog", { name: "Restart this match?" })).toBeVisible();
  expect(await rest(page, 500)).toEqual(STILL);
});

test("reaching for a button does not move the view", async ({ page }) => {
  await openGame(page);
  await enterFullscreen(page);
  const menu = (await page.locator("#open-menu").boundingBox())!;
  const target = [menu.x + menu.width / 2, menu.y + menu.height / 2] as const;
  // Up along the left edge, clear of its band.
  await page.mouse.move(target[0] + 60, 200);
  const reach = await travel(page, async () => {
    await page.mouse.move(...target, { steps: 6 });
    await page.waitForTimeout(500);
  });
  // The software renderer stretches the move, so the last of it may count for a few pixels.
  expect(Math.hypot(reach.x, reach.y)).toBeLessThan(6);
  await clickEntity(page, "ghostrunner-1");
  // Every control at the top and beside the bottom edge holds still under a resting mouse.
  for (const button of await page.locator("#open-menu, .bar, #minimap, #unit-panel .cmd:visible").all()) {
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
    await openMatchPage(page, "settings");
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
  // In a match it stands beside the settings.
  const button = page.locator("#match-page [data-fullscreen]");
  await openMatchPage(page, "settings");
  await expect(button).toHaveAttribute("aria-label", "Full screen");
  await button.click();
  await expect(button).toHaveAttribute("aria-label", "Leave full screen");
  expect(await inFullscreen(page)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { locks: string[][] }).locks)).toEqual([["Escape"]]);
  await expect(page.locator("#match-page")).toBeVisible();
  await page.click("#close-page");
  await page.mouse.move(...MIDDLE);
  await shoot(page, "desktop-fullscreen");

  await clickEntity(page, "ghostrunner-1");
  await page.keyboard.press("m");
  await expect(page.locator("#game")).toHaveClass(/is-targeting/);
  await page.keyboard.press("Escape");
  await expect(page.locator("#game")).not.toHaveClass(/is-targeting/);
  // It closes a dialog and nothing behind it.
  await page.keyboard.press("p");
  await expect(page.locator("#match-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#match-menu")).toBeHidden();
  expect((await snapshot(page)).selected.unitIds).toEqual(["ghostrunner-1"]);
  expect(await inFullscreen(page)).toBe(true);
  // Safari leaves full screen on a press that the page has not prevented.
  await expect.poll(() => page.evaluate(() => (window as unknown as { escapes: boolean[] }).escapes)).toEqual([true, true]);

  await page.keyboard.press("f");
  await expect(button).toHaveAttribute("aria-label", "Full screen");
  expect(await inFullscreen(page)).toBe(false);

  // Going full screen behind the pause menu leaves the menu in front and the match paused.
  await page.keyboard.press("p");
  await expectStillPainted(page, "#match-menu", async () => {
    await page.keyboard.press("f");
    await expect.poll(() => inFullscreen(page)).toBe(true);
  });
  await shoot(page, "desktop-pause-fullscreen");
  const { tick } = await snapshot(page);
  await page.waitForTimeout(500);
  expect((await snapshot(page)).tick).toBe(tick);
  await page.keyboard.press("Escape");
  await expect(page.locator("#match-menu")).toBeHidden();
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

test("full screen is offered in the main menu, and stays on through loading and the match", async ({ page }) => {
  await page.goto("./rts/?verify=1&render=light");
  const button = page.locator("#menu [data-fullscreen]");
  await button.click();
  await expect(button).toHaveAttribute("aria-label", "Leave full screen");
  await shoot(page, "menu-fullscreen");
  await page.click("#play");
  await expect(page.locator("#loading")).toBeVisible();
  await page.evaluate(() => window.__dune77!.ready());
  expect(await inFullscreen(page)).toBe(true);
});

const PICTURED = [390, 768, 844, 1100, 1280];
const SCREENS = {
  touch: [[390, 844], [844, 390], [360, 740], [430, 900], [520, 900], [699, 900], [700, 900], [768, 1024], [820, 1180]],
  mouse: [[390, 844], [1001, 768], [1100, 800], [1280, 800], [1440, 900]],
} as const;

for (const supported of [true, false]) for (const [pointer, sizes] of Object.entries(SCREENS)) {
  test(`the bar and Settings hold together on every ${pointer} screen ${supported ? "with" : "without"} full screen`, async ({ browser }) => {
    const touch = pointer === "touch";
    const context = await browser.newContext({ viewport: { width: sizes[0][0], height: sizes[0][1] }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    // An iPhone, whose Safari has no full screen for web pages.
    if (!supported) await page.addInitScript(() => Object.defineProperty(document, "fullscreenEnabled", { value: false }));
    await openGame(page, 77, { stockpile: 12_345 });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const name = `${supported ? "bar" : "unsupported"}-${pointer}-${width}x${height}`;
      const inRow = async (selector: string) => {
        const boxes = await page.locator(selector).evaluateAll((elements) => elements.map((element) => {
          const { left, right } = element.getBoundingClientRect();
          return { name: element.id || element.textContent!.trim() || element.getAttribute("aria-label"), left, right, spills: element.scrollWidth > element.clientWidth + 1 };
        }));
        for (const [index, box] of boxes.entries()) {
          expect(box.spills, `${name}: ${box.name} fits`).toBe(false);
          expect(box.right, `${name}: ${box.name} is on the screen`).toBeLessThanOrEqual(width);
          if (index) expect(box.left, `${name}: ${box.name} overlaps`).toBeGreaterThanOrEqual(boxes[index - 1]!.right - 0.5);
        }
      };
      const picture = PICTURED.includes(width) ? shoot : async () => {};
      await inRow("#open-menu, .bar .cell");
      await picture(page, name);
      await openMatchPage(page, "settings");
      await inRow("#match-page .tab:visible");
      await expect(page.locator("#scroll-speed")).toBeVisible({ visible: !touch });
      await expect(page.locator("#match-page [data-fullscreen]")).toBeVisible({ visible: supported });
      await picture(page, `${name}-settings`);
      await page.click("#match-page [data-page=help]");
      await picture(page, `${name}-help`);
      await page.click("#close-page");
    }
    await context.close();
  });
}
