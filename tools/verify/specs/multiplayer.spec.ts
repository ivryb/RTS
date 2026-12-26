import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, minimapPoint, snapshot, waitForSnapshot } from "../helpers";

// Needs the Worker beside the dev server; the verify-dune77 skill has the command.
const evidenceDir = "art/workbench/verify/multiplayer";
const LOAD_MS = 120_000;

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

// A match left open keeps drawing in software and starves the page that the next test loads.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((context) => context.close())));

const shoot = async (page: Page, name: string) => {
  // A panel fades in, which takes a few of Boat's slow frames.
  await page.waitForTimeout(1_000);
  await page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
};

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** A player with a browser of their own, which is what makes them someone else to the server. */
const enter = async (browser: Browser, query: string, viewport = DESKTOP, name = "") => {
  const context = await browser.newContext({ viewport });
  await context.addInitScript((own) => {
    // As if they had played online here before. A page that is gone, about:blank, has no storage.
    if (own && location.origin !== "null") localStorage.setItem("dune77.player-name", own);
  }, name);
  const page = await context.newPage();
  await page.goto(`./rts/?verify=1&render=light&${query}`);
  return page;
};

const inMatch = async (page: Page) => {
  await expect(page.locator("#hud")).toBeVisible({ timeout: LOAD_MS });
};

/** Opens a room from the main menu and returns its code. */
const host = async (page: Page, name: string) => {
  await page.locator("#modes [value=online]").check();
  await page.fill("#player-name", name);
  await page.click("#create-match");
  await expect(page.locator("#room-status")).toHaveText("Send the link. You start the match once they are here.");
  return (await page.locator("#match-code").textContent())!;
};

const giveUp = async (page: Page) => {
  await page.click("#open-menu");
  await page.click("[data-item=leave]");
  await page.getByRole("dialog", { name: "Leave this match?" }).getByRole("button", { name: "Leave match" }).click();
};

test("two players meet through an invite link, fight, drop out, return, and play again", async ({ browser }) => {
  const ana = await enter(browser, "");
  // Her unfinished match against the AI has to outlast this.
  await ana.evaluate(() => localStorage.setItem("dune77.match", JSON.stringify({
    version: 1, match: { seed: 77, focus: { x: 0, z: 0 }, record: { tick: 2_710, commands: [], digest: 1 } },
  })));
  await ana.locator("#modes [value=online]").check();
  await shoot(ana, "entry");
  const code = await host(ana, "Ana");
  await expect(ana.locator("#start-match")).toBeDisabled();
  await shoot(ana, "lobby-alone");
  expect(new URL(ana.url()).searchParams.get("room")).toBe(code);

  // The link is all Bo needs: nothing to type, and nobody to tell that they are ready.
  const bo = await enter(browser, `room=${code}`, PHONE, "Bo");
  await expect(bo.locator("#room-status")).toHaveText("Ana starts the match.");
  await expect(bo.locator("#start-match")).toBeHidden();
  await expect(ana.locator("#rival")).toContainText("Bo");
  await expect(ana.locator("#rival")).toContainText("Ready");
  await expect(ana.locator("#room-status")).toHaveText("Bo is here. Start when you are.");
  await shoot(ana, "lobby-opponent-here");
  await shoot(bo, "lobby-phone");
  // It is the host who starts, and nothing happens before.
  await ana.waitForTimeout(1_500);
  await expect(ana.locator("#hud")).toBeHidden();

  await ana.click("#start-match");
  await Promise.all([inMatch(ana), inMatch(bo)]);
  for (const [page, owner, name] of [[ana, "player-1", "seat-1"], [bo, "player-2", "seat-2"]] as const) {
    // The view opens on the player's own base.
    const { buildings } = await snapshot(page);
    const base = buildings.find(({ ownerId }) => ownerId === owner)!;
    const at = await page.evaluate(([x, z]) => window.__dune77!.project(x, z), [base.x, base.z] as const);
    const { width, height } = page.viewportSize()!;
    expect(Math.hypot(at.x - width / 2, at.y - height / 2)).toBeLessThan(120);
    await shoot(page, `match-${name}`);
  }

  // Seat 2 gives an order, and seat 1, whose base is far away, is told of neither the unit nor its base.
  const drone = "player-2-start-1";
  const before = (await snapshot(bo)).units.find(({ id }) => id === drone)!;
  await clickEntity(bo, drone);
  // Sideways, because the commands cover the lower part of a phone.
  await clickWorld(bo, before.x + 5, before.z - 5, { y: 0, button: "right" });
  await waitForSnapshot(bo, ({ units }) => {
    const now = units.find(({ id }) => id === drone)!;
    return Math.hypot(now.x - before.x, now.z - before.z) > 3;
  });
  const { units, buildings } = await snapshot(ana);
  expect(new Set([...units, ...buildings].map(({ ownerId }) => ownerId))).toEqual(new Set(["player-1"]));

  // The other player goes on, so a panel does not stop the clock here.
  await ana.click("#open-menu");
  await expect(ana.locator("[data-item=restart]")).toBeHidden();
  const { tick } = await snapshot(ana);
  await waitForSnapshot(ana, (later) => later.tick > tick + 10);
  await shoot(ana, "menu-online");
  await ana.keyboard.press("Escape");

  await bo.goto("about:blank");
  await expect(ana.locator("#match-notice")).toBeVisible({ timeout: 30_000 });
  await expect(ana.locator("#match-notice-title")).toHaveText("Bo disconnected");
  await expect(ana.locator("#match-notice-countdown")).toHaveText(/[01]:\d\d/);
  await shoot(ana, "opponent-away");
  await bo.goto(`./rts/?verify=1&render=light&room=${code}`);
  await inMatch(bo);
  await expect(ana.locator("#match-notice")).toBeHidden();

  await ana.click("#open-menu");
  await ana.click("[data-item=leave]");
  await expect(ana.getByRole("dialog")).toContainText("Leaving gives Bo the win.");
  await shoot(ana, "leave-question");
  await ana.getByRole("button", { name: "Keep playing" }).click();
  await giveUp(bo);
  await expect(ana.locator("#match-outcome-title")).toHaveText("Victory");
  await expect(ana.locator("#match-outcome-detail")).toHaveText("Bo left the match");
  await expect(ana.locator("#rematch-status")).toHaveText("Bo is not here for a rematch");
  await expect(ana.locator("#rematch")).toBeHidden();
  await expect(ana.locator("#match-stats div")).toHaveCount(5);
  await shoot(ana, "victory");
  // The one who gave up is back in the menu, with no match they did not ask for.
  await expect(bo.locator("#create-match")).toBeVisible();
  await bo.waitForTimeout(1_000);
  expect(await snapshot(bo)).toBeNull();
  expect(new URL(bo.url()).searchParams.has("room")).toBe(false);

  await bo.goto(`./rts/?verify=1&render=light&room=${code}`);
  await expect(ana.locator("#rematch")).toBeVisible();
  await ana.click("#rematch");
  await Promise.all([inMatch(ana), inMatch(bo)]);
  await expect(ana.locator("#match-outcome")).toBeHidden({ timeout: LOAD_MS });
  expect((await snapshot(ana)).outcome).toBeUndefined();

  await giveUp(ana);
  await expect(ana.locator("#create-match")).toBeVisible();
  await expect(ana.locator("#last-match")).toContainText("Against AI, 04:31");
  await expect(bo.locator("#match-outcome-title")).toHaveText("Victory");
  await shoot(bo, "victory-phone");
  await bo.click("#leave-result");
  await expect(bo.locator("#create-match")).toBeVisible();
  expect(await snapshot(bo)).toBeNull();
});

test("an attack-move and a rally onto ore work online, and the opponent does not see where they lead", async ({ browser }) => {
  const ana = await enter(browser, "");
  const code = await host(ana, "Ana");
  const bo = await enter(browser, `room=${code}`, PHONE, "Bo");
  await ana.click("#start-match");
  await Promise.all([inMatch(ana), inMatch(bo)]);

  // Seat 1 sends a soldier on an attack-move and rallies onto its ore, and a new Scout mines there
  // by itself. Seat 2 sees the soldier once it is near, but not where it is headed.
  const opening = await snapshot(ana);
  const base = opening.buildings.find(({ ownerId }) => ownerId === "player-1")!;
  const ore = [...opening.titaniumDeposits].sort((a, b) =>
    Math.hypot(a.x - base.x, a.z - base.z) - Math.hypot(b.x - base.x, b.z - base.z))[0]!;
  const soldier = opening.units.find(({ ownerId, kind }) => ownerId === "player-1" && kind === "ghostrunner")!.id;
  await clickEntity(ana, soldier);
  await ana.keyboard.press("a");
  // Where seat 2's drone stands: on any map a place that can be reached.
  const drone = (await snapshot(bo)).units.find(({ id }) => id === "player-2-start-1")!;
  const door = await minimapPoint(ana, drone.x, drone.z);
  await ana.mouse.click(door.x, door.y);
  await waitForSnapshot(ana, ({ units }) => Boolean(units.find(({ id }) => id === soldier)?.attackMoveTarget));
  expect((await snapshot(bo)).units.some(({ id }) => id === soldier)).toBe(false);
  const theirs = await waitForSnapshot(bo, ({ units }) => units.some(({ id }) => id === soldier), 60_000);
  expect(theirs.units.find(({ id }) => id === soldier)).toMatchObject({ order: "attack-move" });
  expect(theirs.units.find(({ id }) => id === soldier)!.attackMoveTarget).toBeUndefined();
  await clickEntity(ana, base.id);
  const triangle = await minimapPoint(ana, ore.x, ore.z);
  await ana.mouse.click(triangle.x, triangle.y, { button: "right" });
  await waitForSnapshot(ana, ({ buildings }) =>
    buildings.find(({ id }) => id === base.id)!.rallyPoint?.depositId === ore.id);
  await ana.click('[data-train-kind="scout-drone"]');
  const seen = new Set(opening.units.map(({ id }) => id));
  await waitForSnapshot(ana, ({ units }) => units.some(({ id, ownerId, harvest }) =>
    ownerId === "player-1" && !seen.has(id) && harvest?.phase === "extracting"), 60_000);
  expect((await snapshot(bo)).buildings.some(({ id }) => id === base.id)).toBe(false);
});

test("a code that leads nowhere says so in the menu, where it can be corrected", async ({ browser }) => {
  const page = await enter(browser, "room=ABC234", PHONE);
  await expect(page.locator("#online-error")).toContainText("There is no match with this code");
  await expect(page.locator("#code-input")).toHaveValue("ABC234");
  await expect(page.locator("#create-match")).toBeVisible();
  await shoot(page, "match-not-found");
  await page.fill("#code-input", "XYZ789");
  await expect(page.locator("#online-error")).toBeHidden();
  await page.click("#join-match");
  await expect(page.locator("#online-error")).toContainText("There is no match with this code");
});

test("a guest who hosts only while the host is away does not start the match", async ({ browser }) => {
  const ana = await enter(browser, "");
  const code = await host(ana, "Ana");
  const bo = await enter(browser, `room=${code}`, PHONE, "Bo");
  await expect(ana.locator("#start-match")).toBeEnabled();
  await ana.goto("about:blank");
  await expect(bo.locator("#room-status")).toHaveText("Ana is away. The match can start once they return.", { timeout: 30_000 });
  await expect(bo.locator("#start-match")).toBeDisabled();
  await shoot(bo, "host-away");
  await ana.goto(`./rts/?verify=1&render=light&room=${code}`);
  await expect(ana.locator("#start-match")).toBeEnabled({ timeout: 30_000 });
  await ana.waitForTimeout(1_500);
  await expect(ana.locator("#hud")).toBeHidden();
  await ana.click("#start-match");
  await Promise.all([inMatch(ana), inMatch(bo)]);
});
