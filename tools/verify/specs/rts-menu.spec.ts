import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { snapshot, waitForSnapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/rts-menu";
const LOAD_MS = 120_000;
const QUERY = "verify=1&render=light&ai=off";

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

const seedOf = (page: Page) => new URL(page.url()).searchParams.get("seed");
const inMatch = async (page: Page) => {
  await expect(page.locator("#hud")).toBeVisible({ timeout: LOAD_MS });
  await waitForSnapshot(page, ({ tick }) => tick > 5);
};

test("the page opens on its menu with no match behind it, and Play starts a new map each time", async ({ page }) => {
  await page.goto(`./rts/?${QUERY}`);
  await expect(page.locator("#play")).toBeVisible();
  await expect(page.locator("#modes [value=ai]")).toBeChecked();
  await page.click("#menu [data-page=help]");
  await expect(page.getByRole("region", { name: "How to play" })).toContainText("Destroy the enemy Command Center");
  await page.click("#menu [data-page=settings]");
  await expect(page.locator("#scroll-speed")).toBeVisible();
  await page.click("#menu [data-page=play]");
  await page.waitForTimeout(1_000);
  expect(await snapshot(page)).toBeNull();
  expect(new URL(page.url()).searchParams.has("seed")).toBe(false);

  await page.click("#play");
  await inMatch(page);
  const first = seedOf(page);
  expect(first).toMatch(/^\d+$/);

  // Leaving asks, because the match is lost with it, and Escape stays.
  const question = page.getByRole("dialog", { name: "Leave this match?" });
  await page.click("#open-menu");
  await page.click("[data-item=leave]");
  await expect(question).toContainText("Your match against AI will be lost.");
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(page.locator("#hud")).toBeVisible();
  await page.click("#open-menu");
  await page.click("[data-item=leave]");
  await question.getByRole("button", { name: "Leave match" }).click();
  await expect(page.locator("#play")).toBeVisible();
  expect(await snapshot(page)).toBeNull();
  expect(new URL(page.url()).searchParams.has("seed")).toBe(false);

  await page.click("#play");
  await inMatch(page);
  const second = seedOf(page);
  expect(second).not.toBe(first);

  // Restart plays the same map again, New map another.
  await page.keyboard.press("r");
  await page.getByRole("dialog").getByRole("button", { name: "Restart" }).click();
  await expect(page.locator("#loading")).toBeVisible();
  await inMatch(page);
  expect(seedOf(page)).toBe(second);
  // The menu's own key hints work while it is open.
  await page.click("#open-menu");
  await page.keyboard.press("?");
  await expect(page.locator("#match-page")).toContainText("Destroy the enemy Command Center");
  await page.keyboard.press("?");
  await page.click("#open-menu");
  await page.keyboard.press("r");
  await page.getByRole("button", { name: "Keep playing" }).click();

  await page.click("#open-menu");
  await page.click("[data-item=new-map]");
  await page.getByRole("dialog", { name: "Start a new match?" }).getByRole("button", { name: "New match" }).click();
  await expect(page.locator("#loading")).toBeVisible();
  await inMatch(page);
  expect(seedOf(page)).not.toBe(second);
});

test("an invite link without its code opens the menu", async ({ page }) => {
  await page.goto("./rts/?room=");
  await expect(page.locator("#play")).toBeVisible();
});

test("a setting changed in the menu holds in the match, where the same page shows it", async ({ page }) => {
  await page.goto(`./rts/?${QUERY}`);
  await page.click("#menu [data-page=settings]");
  await page.locator("#scroll-mode").getByText("Zoom").click();
  await page.locator("#scroll-speed").fill("150");
  await page.click("#menu [data-page=play]");
  await page.click("#play");
  await inMatch(page);
  await page.click("#open-menu");
  await page.click("[data-item=settings]");
  await expect(page.locator("#match-page #scroll-speed")).toHaveValue("150");
  await expect(page.locator("#match-page #scroll-mode [value=zoom]")).toBeChecked();
});

test("a match created too late does not take over what was started in the meantime", async ({ page }) => {
  let answer = () => {};
  const isAnswered = new Promise<void>((resolve) => { answer = resolve; });
  await page.route("**/api/mp/*/rooms", async (route) => {
    await isAnswered;
    await route.fulfill({ json: { code: "ABC234" } });
  });
  await page.goto(`./rts/?${QUERY}`);
  await page.locator("#modes [value=online]").check();
  await page.click("#create-match");
  await page.locator("#modes [value=ai]").check();
  await page.click("#play");
  await inMatch(page);
  const response = page.waitForResponse("**/api/mp/*/rooms");
  answer();
  await (await response).finished();
  await page.waitForTimeout(500);
  await expect(page.locator("#hud")).toBeVisible();
  expect(new URL(page.url()).searchParams.has("room")).toBe(false);
});

test("an invite link leads back to the menu when the server cannot be reached", async ({ page }) => {
  await page.routeWebSocket(/\/api\/mp\//, (route) => route.close({ code: 1013 }));
  await page.goto("./rts/?verify=1&room=ABC234");
  await expect(page.locator("#loading-step")).toHaveText("Joining the match");
  await expect(page.locator("#room-status")).toHaveText("Connecting…", { timeout: 15_000 });
  await page.click("#cancel-room");
  await expect(page.locator("#create-match")).toBeVisible();
});

for (const [name, width, height, touch] of [["desktop", 1280, 800, false], ["phone", 390, 844, true], ["phone-landscape", 844, 390, true]] as const) {
  test(`the loading screen names the map and its step, ${name}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    // Holds the load at its second step for the picture.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/\.glb/, async (route) => { await held; await route.continue(); });
    await page.goto(`./rts/?seed=77&${QUERY}`);
    await expect(page.locator("#loading")).toHaveAttribute("data-stage", "assets");
    await expect(page.locator("#loading-map")).toHaveText("Map 77");
    await expect(page.locator("#hud")).toBeHidden();
    await page.screenshot({ path: `${evidenceDir}/loading-${name}.png` });
    release();
    await inMatch(page);
    await context.close();
  });
}
