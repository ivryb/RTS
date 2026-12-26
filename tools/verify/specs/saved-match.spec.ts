import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import type { Match } from "../../../apps/hex/src/match";
import { clickEntity, snapshot, waitForSnapshot, type MatchSnapshot } from "../helpers";

declare global {
  interface Window {
    __hex?: { match: Match };
  }
}

const evidenceDir = "art/workbench/verify/saved-match";
const LOAD_MS = 120_000;
const RTS = "verify=1&render=light&ai=off";
const SCREENS = [
  ["desktop", { viewport: { width: 1280, height: 800 } }],
  ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
] as const;

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

// A match left open keeps drawing in software and starves the page that the next test loads.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((context) => context.close())));

const seedOf = (page: Page) => new URL(page.url()).searchParams.get("seed");
const lastMatch = (page: Page) => page.locator("#last-match");
const question = (page: Page) => page.getByRole("dialog", { name: "Start a new match?" });
const shot = async (page: Page, name: string) => {
  await page.evaluate(() => document.fonts.ready);
  // A dialog fades in with the first frames drawn, which take Boat a while over a full board.
  await page.evaluate(() => Promise.all(document.getAnimations().filter(({ effect }) =>
    effect?.getComputedTiming().iterations !== Infinity).map(({ finished }) => finished.catch(() => {}))));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${evidenceDir}/${name}.jpg`, type: "jpeg", quality: 92, timeout: LOAD_MS });
};
const leave = async (page: Page) => {
  await page.click("#open-menu");
  await page.click("[data-item=leave]");
  await expect(page.locator("#play")).toBeVisible();
};

const inHex = async (page: Page) => {
  await page.waitForFunction(() => window.__hex?.match && document.documentElement.dataset.screen === "match", undefined, { timeout: LOAD_MS });
  // An undrawn board spares Boat half a second a frame.
  await page.evaluate(() => { window.__hex!.match.view.scene.visible = false; });
};
const hexState = (page: Page) => page.evaluate(() => window.__hex!.match.session.getSnapshot());
const endHexTurns = async (page: Page, turns: number) => {
  await page.evaluate(async (count) => {
    const { match } = window.__hex!;
    for (let turn = 0; turn < count; turn += 1) await match.session.dispatch({ type: "end-turn" });
    match.skip();
  }, turns);
  await page.waitForFunction(() => window.__hex!.match.isSettled);
};
const inRts = (page: Page) => expect(page.locator("#hud")).toBeVisible({ timeout: LOAD_MS });

for (const [screen, options] of SCREENS) {
  test(`Hex goes on after a reload and from the menu, and asks before it is replaced, ${screen}`, async ({ browser }) => {
    const page = await (await browser.newContext(options)).newPage();
    await page.addInitScript(() => localStorage.setItem("hex.tips-seen", "1"));
    await page.goto("./hex/?verify");
    await expect(lastMatch(page)).toBeHidden();
    await expect(page.locator("#play")).toHaveText("Play");
    await page.click("#play");
    await inHex(page);
    await endHexTurns(page, 5);
    const played = await hexState(page);
    expect(played.state.turn).toBe(6);

    await page.reload();
    await inHex(page);
    expect(await hexState(page)).toEqual(played);

    await leave(page);
    await expect(lastMatch(page)).toContainText("Against AI, turn 6");
    await expect(page.locator("#modes [value=last]")).toBeChecked();
    await expect(page.locator("#play")).toHaveText("Continue");
    await shot(page, `hex-continue-menu-${screen}`);

    // A new visit opens on the menu.
    await page.goto("./hex/?verify");
    await expect(page.locator("#play")).toHaveText("Continue");
    await page.click("#play");
    await inHex(page);
    expect(await hexState(page)).toEqual(played);
    await page.evaluate(() => { window.__hex!.match.view.scene.visible = true; });
    await page.click("#open-menu");
    await page.click("[data-item=new-map]");
    await expect(question(page)).toContainText("Your match on turn 6 will be lost.");
    await shot(page, `hex-replace-confirm-match-${screen}`);
    await question(page).getByRole("button", { name: "Keep playing" }).click();
    await page.evaluate(() => { window.__hex!.match.view.scene.visible = false; });

    await leave(page);
    await page.locator("#modes [value=hotseat]").check();
    await expect(page.locator("#play")).toHaveText("Play");
    await page.click("#play");
    await expect(question(page)).toContainText("Your match on turn 6 will be lost.");
    await shot(page, `hex-replace-confirm-${screen}`);
    await page.keyboard.press("Escape");
    await expect(question(page)).toBeHidden();
    await expect(lastMatch(page)).toBeVisible();
    await page.click("#play");
    await question(page).getByRole("button", { name: "New match" }).click();
    await inHex(page);
    expect((await hexState(page)).version).toBe(0);
    await leave(page);
    await expect(lastMatch(page)).toBeHidden();
    await page.context().close();
  });

  test(`the RTS goes on after a reload and from the menu, and asks before it is replaced, ${screen}`, async ({ browser }) => {
    const page = await (await browser.newContext(options)).newPage();
    await page.goto(`./rts/?${RTS}`);
    await expect(lastMatch(page)).toBeHidden();
    await page.click("#play");
    await inRts(page);
    await waitForSnapshot(page, ({ tick }) => tick > 45);
    const seed = seedOf(page);
    const before = await snapshot(page);

    await page.reload();
    await inRts(page);
    const after = await snapshot(page);
    expect(seedOf(page)).toBe(seed);
    expect(after.tick).toBeGreaterThanOrEqual(before.tick);
    await waitForSnapshot(page, ({ tick }) => tick > after.tick + 10);

    await leave(page);
    await expect(lastMatch(page)).toContainText(/Against AI, 00:\d\d/);
    await expect(page.locator("#modes [value=last]")).toBeChecked();
    await expect(page.locator("#play")).toHaveText("Continue");
    await shot(page, `rts-continue-menu-${screen}`);

    // A new visit opens on the menu.
    await page.goto(`./rts/?${RTS}`);
    await expect(page.locator("#play")).toHaveText("Continue");
    await page.click("#play");
    await inRts(page);
    expect((await snapshot(page)).tick).toBeGreaterThan(after.tick);
    expect(seedOf(page)).toBe(seed);

    await page.click("#open-menu");
    await page.click("[data-item=new-map]");
    await expect(question(page)).toContainText("Your match against AI will be lost.");
    await shot(page, `rts-replace-confirm-match-${screen}`);
    await question(page).getByRole("button", { name: "Keep playing" }).click();
    await expect(page.locator("#hud")).toBeVisible();

    await leave(page);
    await page.locator("#modes [value=ai]").check();
    await page.click("#play");
    await expect(question(page)).toBeVisible();
    await shot(page, `rts-replace-confirm-${screen}`);
    await question(page).getByRole("button", { name: "New match" }).click();
    await inRts(page);
    expect(seedOf(page)).not.toBe(seed);
    await page.context().close();
  });
}

test("orders and what they led to come back with the RTS match", async ({ page }) => {
  await page.goto(`./rts/?seed=77&${RTS}&fog=off&stockpile=1000`);
  await inRts(page);
  const own = ({ units }: MatchSnapshot) => units.filter(({ ownerId }) => ownerId === "local-player").map(({ id, kind }) => ({ id, kind }));
  const queue = ({ buildings }: MatchSnapshot) => buildings.find(({ id }) => id === "local-command-center")!.productionQueue!.map(({ kind }) => kind);
  await clickEntity(page, "local-command-center");
  await page.keyboard.press("z");
  await page.keyboard.press("v");
  const trained = await waitForSnapshot(page, (state) => own(state).length === 5, 60_000);
  await waitForSnapshot(page, ({ tick }) => tick > trained.tick + 5);
  const before = await snapshot(page);
  expect(queue(before)).toEqual(["behemoth"]);

  await page.reload();
  await inRts(page);
  const after = await snapshot(page);
  expect(after.tick).toBeGreaterThanOrEqual(before.tick);
  expect(own(after)).toEqual(own(before));
  expect(queue(after)).toEqual(queue(before));
  await shot(page, "rts-restored");
});

test("two players on one device go on with the same player's turn", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("hex.tips-seen", "1"));
  await page.goto("./hex/?verify&seed=77&mode=hotseat");
  await inHex(page);
  await page.evaluate(() => window.__hex!.match.session.dispatch({ type: "end-turn" }));
  const played = await hexState(page);
  expect(played.state.active).toBe(1);
  await page.reload();
  await inHex(page);
  expect(await hexState(page)).toEqual(played);
  await leave(page);
  await expect(lastMatch(page)).toContainText("Two players, turn 1");

  // The address of another map asks as well, over the menu.
  await page.goto("./hex/?verify&seed=78&mode=ai");
  await expect(question(page)).toContainText("Your match on turn 1 will be lost.");
  await question(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#play")).toHaveText("Continue");
});

test("a saved match that the game cannot play any more is let go", async ({ page }) => {
  await page.goto("./");
  await page.evaluate(() => {
    localStorage.setItem("hex.match", '{"version":1,"match":{"mode":"ai","snap');
  });
  await page.goto("./hex/?verify");
  await expect(page.locator("#play")).toHaveText("Play");
  await expect(lastMatch(page)).toBeHidden();

  // Its orders lead somewhere else now, or are no longer orders at all.
  for (const commands of [[], [{ tick: 3, command: { type: "patrol", unitIds: ["scout-drone-1"] } }]]) {
    await page.goto("./");
    await page.evaluate((orders) => localStorage.setItem("dune77.match", JSON.stringify({
      version: 1, match: { seed: 77, focus: { x: 0, z: 0 }, record: { tick: 30, commands: orders, digest: 1 } },
    })), commands);
    await page.goto(`./rts/?${RTS}`);
    await expect(lastMatch(page)).toContainText("Against AI, 00:03");
    await page.click("#play");
    const outdated = page.getByRole("dialog", { name: "This match cannot be continued" });
    await expect(outdated).toBeVisible({ timeout: LOAD_MS });
    await shot(page, "rts-outdated");
    await outdated.getByRole("button", { name: "Main menu" }).click();
    await expect(page.locator("#play")).toHaveText("Play");
    await expect(lastMatch(page)).toBeHidden();
  }
});

test("without storage a match is still kept for the visit, and asked about", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new Error("refused"); } }));
  await page.goto("./hex/?verify");
  await page.click("#play");
  await inHex(page);
  await endHexTurns(page, 1);
  const played = await hexState(page);
  await page.click("#open-menu");
  await page.click("[data-item=new-map]");
  await question(page).getByRole("button", { name: "Keep playing" }).click();
  await leave(page);
  await page.click("#play");
  await inHex(page);
  expect(await hexState(page)).toEqual(played);
});
