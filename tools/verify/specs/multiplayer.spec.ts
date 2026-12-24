import { expect, test, type Browser, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, clickWorld, minimapPoint, snapshot, waitForSnapshot } from "../helpers";

// Needs the Worker beside the dev server; the verify-dune77 skill has the command.
const evidenceDir = "art/workbench/verify/multiplayer";
const LOAD_MS = 120_000;

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

// A match left open keeps drawing in software and starves the page that the next test loads.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((context) => context.close())));

const shoot = (page: Page, name: string) =>
  page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });

/** A player with a browser of their own, which is what makes them someone else to the server. */
const enter = async (browser: Browser, query: string, viewport = { width: 1280, height: 720 }) => {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(`./rts/?verify=1&render=light&${query}`);
  return page;
};

const inMatch = async (page: Page) => {
  await expect(page.locator("body")).toHaveAttribute("data-match", "multiplayer", { timeout: LOAD_MS });
  await expect(page.locator("#loading")).toBeHidden({ timeout: LOAD_MS });
};

test("two players meet through an invite link, fight, drop out, return, and play again", async ({ browser }) => {
  // The room is opened from a skirmish, which waits behind the lobby.
  const ana = await enter(browser, "seed=77&ai=off");
  await ana.waitForFunction(() => Boolean(window.__dune77));
  await ana.evaluate(() => window.__dune77!.ready());
  await expect(ana.locator("#loading")).toBeHidden({ timeout: LOAD_MS });
  await ana.click("#open-multiplayer");
  await shoot(ana, "entry");
  await ana.fill("#player-name", "Ana");
  await ana.click("#create-room");
  await expect(ana.locator("#room-status")).toContainText("Send the link");
  const held = (await snapshot(ana)).tick;
  await shoot(ana, "lobby-alone");
  const invite = await ana.inputValue("#invite-link");
  const code = new URL(invite).searchParams.get("room")!;
  expect(ana.url()).toBe(invite);
  await expect(ana.locator("#room-code")).toHaveText(code);

  const bo = await enter(browser, `room=${code}`, { width: 390, height: 844 });
  await expect(bo.locator("#room-code-input")).toHaveValue(code);
  await shoot(bo, "invited-phone");
  await bo.fill("#player-name", "Bo");
  await bo.click("#join-button");
  await expect(bo.locator("#seats")).toContainText("Ana");
  await bo.click("#toggle-ready");
  await expect(ana.locator("#seats li", { hasText: "Bo" }).locator("b")).toHaveText("Ready");
  await shoot(ana, "lobby-opponent-ready");
  await shoot(bo, "lobby-phone");
  expect((await snapshot(ana)).tick).toBe(held);

  await ana.click("#toggle-ready");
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

  await bo.goto("about:blank");
  await expect(ana.locator("#match-notice")).toBeVisible({ timeout: 30_000 });
  await expect(ana.locator("#match-notice-countdown")).toHaveText(/0[01]:\d\d/);
  await shoot(ana, "opponent-away");
  await bo.goto(`./rts/?verify=1&render=light&room=${code}`);
  await inMatch(bo);
  await expect(ana.locator("#match-notice")).toBeHidden();

  await ana.click("#surrender-match");
  await shoot(ana, "surrender");
  await ana.click("#keep-fighting");
  await bo.click("#surrender-match");
  await bo.click("#confirm-surrender");
  await expect(ana.locator("#match-outcome-title")).toHaveText("Victory");
  await expect(ana.locator("#match-outcome-detail")).toHaveText("Your opponent left the match.");
  await expect(ana.locator("#rematch-status")).toHaveText("Bo has left the room.");
  await expect(ana.locator("#match-stats div")).toHaveCount(5);
  await shoot(ana, "victory");
  // The one who gave up goes back to a skirmish.
  await expect(bo.locator("body")).toHaveAttribute("data-match", "skirmish", { timeout: LOAD_MS });
  await expect(bo).toHaveURL(/\?seed=77$/);

  await ana.click("#rematch");
  await expect(ana.locator("#seats .is-you b")).toHaveText("Ready");
  await bo.goto(`./rts/?verify=1&render=light&room=${code}`);
  await bo.click("#toggle-ready");
  await expect(ana.locator("#match-outcome")).toBeHidden({ timeout: LOAD_MS });
  await Promise.all([inMatch(ana), inMatch(bo)]);
  expect((await snapshot(ana)).outcome).toBeUndefined();

  await ana.click("#surrender-match");
  await ana.click("#confirm-surrender");
  await expect(ana.locator("body")).toHaveAttribute("data-match", "skirmish", { timeout: LOAD_MS });
  await expect(ana.locator("#loading")).toBeHidden({ timeout: LOAD_MS });
  await waitForSnapshot(ana, ({ tick, units }) => tick > 5 && units.some(({ ownerId }) => ownerId === "local-player"));
  await expect(ana.locator("#pause-match")).toBeEnabled();
});

test("an attack-move and a rally onto ore work online, and the opponent does not see where they lead", async ({ browser }) => {
  const ana = await enter(browser, "seed=77&ai=off");
  await ana.waitForFunction(() => Boolean(window.__dune77));
  await expect(ana.locator("#loading")).toBeHidden({ timeout: LOAD_MS });
  await ana.click("#open-multiplayer");
  await ana.fill("#player-name", "Ana");
  await ana.click("#create-room");
  await expect(ana.locator("#room-status")).toContainText("Send the link");
  const bo = await enter(browser, `room=${new URL(ana.url()).searchParams.get("room")}`, { width: 390, height: 844 });
  await bo.fill("#player-name", "Bo");
  await bo.click("#join-button");
  await bo.click("#toggle-ready");
  await ana.click("#toggle-ready");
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

test("a room that does not exist says so, and the skirmish is one click away", async ({ browser }) => {
  const page = await enter(browser, "room=ABC234", { width: 390, height: 844 });
  await page.fill("#player-name", "Ana");
  await page.click("#join-button");
  await expect(page.locator("#multiplayer-error")).toContainText("There is no room with this code");
  await expect(page.locator("#create-room")).toBeVisible();
  await shoot(page, "room-not-found");
  await page.click("#close-multiplayer");
  await expect(page.locator("#loading")).toBeHidden({ timeout: LOAD_MS });
  await waitForSnapshot(page, ({ tick }) => tick > 5);
  await shoot(page, "skirmish-phone");
});
