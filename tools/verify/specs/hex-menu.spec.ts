import { expect, test, type Page } from "@playwright/test";
import { chooseAction } from "../../../apps/hex/src/dune77/ai";
import { attackOptions, hexSkirmish } from "../../../apps/hex/src/dune77/rules";
import type { GameAction } from "../../../apps/hex/src/dune77/state";
import type { Match } from "../../../apps/hex/src/match";

declare global {
  interface Window {
    __hex?: { match: Match };
  }
}

const LOAD_MS = 120_000;
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

/** Waits for the match, and leaves its board undrawn, which takes Boat half a second a frame. */
const inMatch = async (page: Page) => {
  await page.waitForFunction(() => window.__hex?.match && document.documentElement.dataset.screen === "match", undefined, { timeout: LOAD_MS });
  await page.evaluate(() => { window.__hex!.match.view.scene.visible = false; });
};
const seedOf = (page: Page) => page.evaluate(() => window.__hex!.match.session.getSnapshot().state.map.seed);
const skipTips = (page: Page) => page.addInitScript(() => localStorage.setItem("hex.tips-seen", "1"));
const choose = async (page: Page, item: "leave" | "new-map") => {
  await page.click("#open-menu");
  await page.click(`[data-item=${item}]`);
};

// A match left open keeps drawing in software and starves the page that the next test loads.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((context) => context.close())));

test("the menu starts a new map each time, and only a match under way asks before another takes its place", async ({ page }) => {
  await skipTips(page);
  await page.goto("./hex/?verify");
  await expect(page.locator("#modes [value=ai]")).toBeChecked();
  await page.click("[data-tab=help]");
  await expect(page.getByRole("region", { name: "How to play" })).toContainText("Destroy the enemy Command Center");
  await page.click("[data-tab=play]");
  await page.click("#play");
  await inMatch(page);
  const first = await seedOf(page);
  expect(new URL(page.url()).searchParams.get("seed")).toBe(String(first));

  // Nothing has happened in it yet, so nothing is lost.
  await choose(page, "leave");
  await expect(page.locator("#play")).toBeVisible();
  expect(new URL(page.url()).searchParams.has("seed")).toBe(false);
  await page.click("#play");
  await inMatch(page);
  expect(await seedOf(page)).not.toBe(first);

  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.__hex!.match.turn === 2 && window.__hex!.match.isSettled);
  const second = await seedOf(page);
  await choose(page, "new-map");
  const question = page.getByRole("dialog");
  await expect(question).toContainText("Your match on turn 2 will be lost.");
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  expect(await seedOf(page)).toBe(second);
  await choose(page, "new-map");
  await question.getByRole("button", { name: "New match" }).click();
  await page.waitForFunction((seed) => {
    const match = window.__hex!.match;
    return match && match.session.getSnapshot().state.map.seed !== seed;
  }, second, { timeout: LOAD_MS });
});

test("a match created too late does not take over what was started in the meantime", async ({ page }) => {
  await skipTips(page);
  let answer = () => {};
  const isAnswered = new Promise<void>((resolve) => { answer = resolve; });
  await page.route("**/api/mp/hex/rooms", async (route) => {
    await isAnswered;
    await route.fulfill({ json: { code: "ABC234" } });
  });
  await page.goto("./hex/?verify");
  await page.locator("#modes [value=online]").check();
  await page.click("#create-match");
  await page.locator("#modes [value=ai]").check();
  await page.click("#play");
  await inMatch(page);
  const response = page.waitForResponse("**/api/mp/hex/rooms");
  answer();
  await (await response).finished();
  await page.waitForTimeout(500);
  await expect(page.locator("#hud")).toBeVisible();
  expect(new URL(page.url()).searchParams.has("room")).toBe(false);
});

test("an invite link leads back to the menu when the server cannot be reached", async ({ page }) => {
  await page.routeWebSocket(/\/api\/mp\/hex/, (route) => route.close({ code: 1013 }));
  await page.goto("./hex/?verify&room=ABC234");
  await expect(page.locator("#loading-step")).toHaveText("Joining the match");
  await expect(page.locator("#room-status")).toHaveText("Connecting…", { timeout: 15_000 });
  await page.click("#cancel-room");
  await expect(page.locator("#create-match")).toBeVisible();
});

test("Space ends the turn after a click on a command or the menu", async ({ page }) => {
  await skipTips(page);
  await page.goto("./hex/?verify&seed=77");
  await inMatch(page);
  await page.evaluate(() => {
    const { match } = window.__hex!;
    match.select(match.session.getSnapshot().state.pieces.find(({ owner, kind }) => owner === 0 && kind === "command-center"));
  });
  const command = page.locator("#strip [data-action='1']");
  await command.click();
  await expect(command).toHaveAttribute("aria-pressed", "true");
  await page.click("#open-menu");
  await page.keyboard.press("Escape");
  await expect(page.locator("#match-menu")).toBeHidden();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.__hex!.match.turn === 2 && window.__hex!.match.isSettled);
});

test("Tab walks the buttons, and N the units that wait for orders", async ({ page }) => {
  await skipTips(page);
  await page.goto("./hex/?verify&seed=77");
  await inMatch(page);
  await expect(page.locator("#strip")).toBeEmpty();
  await page.keyboard.press("Tab");
  await expect(page.locator("#open-menu")).toBeFocused();
  await expect(page.locator("#strip")).toBeEmpty();
  await page.keyboard.press("n");
  const name = page.locator("#strip .who b");
  const first = await name.textContent();
  await page.keyboard.press("n");
  await expect(name).not.toHaveText(first!);
});

test("the tips teach one order at a time, and only in the first match", async ({ page }) => {
  await page.goto("./hex/?verify&seed=77");
  await inMatch(page);
  const tip = page.locator("#tip");
  await expect(tip).toContainText("1 / 4");
  // The Ghostrunners it speaks of are selected, so the next press can move them.
  await expect(page.locator("#strip .who b")).toHaveText("Ghostrunner");
  const [runner, step] = await page.evaluate(() => {
    const { session, view } = window.__hex!.match;
    const piece = session.getSnapshot().state.pieces.find(({ owner, kind }) => owner === 0 && kind === "ghostrunner")!;
    return [{ q: piece.q, r: piece.r }, view.project(view.groundPoint({ q: piece.q + 1, r: piece.r }))] as const;
  });
  await page.mouse.click(step.x, step.y);
  await expect(tip).toContainText("2 / 4");
  expect(await page.evaluate(() => {
    const piece = window.__hex!.match.session.getSnapshot().state.pieces.find(({ owner, kind }) => owner === 0 && kind === "ghostrunner")!;
    return { q: piece.q, r: piece.r };
  })).toEqual({ q: runner.q + 1, r: runner.r });
  await page.click("#skip-tips");
  await expect(tip).toBeHidden();
  await page.goto("./hex/?verify&seed=77");
  await inMatch(page);
  await expect(tip).toBeHidden();
});

test("a finger sees the forecast first, and attacks with the button", async ({ browser }) => {
  // As far as the first shot the player has, worked out here.
  let state = hexSkirmish.create({ seed: 77 });
  const orders: GameAction[] = [];
  const shot = () => state.active !== 0 ? undefined : state.pieces.filter(({ owner, kind }) => owner === 0 && kind !== "turret")
    .flatMap((attacker) => attackOptions(state, attacker).map((target) => ({ attacker, target })))[0];
  while (!shot()) {
    const action = chooseAction(state);
    if (state.active === 0) orders.push(action);
    const result = hexSkirmish.apply(state, action);
    if (!result.ok || result.state.winner !== undefined) throw new Error("Nobody ever had a shot");
    ({ state } = result);
  }
  const { attacker, target } = shot()!;

  const page = await (await browser.newContext(PHONE)).newPage();
  await skipTips(page);
  await page.goto("./hex/?verify&seed=77");
  await inMatch(page);
  await page.evaluate(async (actions) => {
    const match = window.__hex!.match;
    for (const action of actions) await match.session.dispatch(action);
    match.skip();
  }, orders);
  await page.waitForFunction(() => window.__hex!.match.isSettled);
  const tap = async (id: number) => {
    const at = await page.evaluate((wanted) => {
      const { session, view } = window.__hex!.match;
      const piece = session.getSnapshot().state.pieces.find((other) => other.id === wanted)!;
      return view.project(view.groundPoint(piece));
    }, id);
    await page.touchscreen.tap(at.x, at.y);
  };
  const hpOf = (id: number) => page.evaluate((wanted) => window.__hex!.match.session.getSnapshot().state.pieces.find((piece) => piece.id === wanted)?.hp, id);
  await page.evaluate((hex) => {
    const { view } = window.__hex!.match;
    // Far enough out for both, clear of what covers the bottom of the screen.
    view.focus(hex, 50);
    view.camera.snap();
  }, { q: target.q, r: target.r });

  await tap(attacker.id);
  await expect(page.locator("#strip")).not.toBeEmpty();
  await tap(target.id);
  await expect(page.locator("#forecast")).toContainText("Damage");
  expect(await hpOf(target.id)).toBe(target.hp);
  await page.tap("#cancel-attack");
  await expect(page.locator("#forecast")).toBeHidden();
  await expect(page.locator("#end-turn")).toBeVisible();

  await tap(target.id);
  await page.tap("#confirm-attack");
  await expect.poll(() => hpOf(target.id)).not.toBe(target.hp);
});
