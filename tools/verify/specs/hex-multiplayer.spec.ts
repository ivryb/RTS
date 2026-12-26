import { expect, test, type Browser, type Page, type WebSocketRoute } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { GAME_TITLE } from "@dune77/game-ui/title";
import { chooseAction } from "../../../apps/hex/src/dune77/ai";
import { attackOptions, hexSkirmish, moveOptions } from "../../../apps/hex/src/dune77/rules";
import type { GameAction, GameState } from "../../../apps/hex/src/dune77/state";
import { hexDistance, sameHex, type Hex } from "../../../apps/hex/src/hex-core";
import type { Match } from "../../../apps/hex/src/match";

// Needs the Worker beside the dev server; the verify-dune77 skill has the command.
const evidenceDir = "art/workbench/verify/hex-multiplayer";
const LOAD_MS = 120_000;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

declare global {
  interface Window {
    __hex?: { match: Match };
    __screens?: (string | undefined)[];
  }
}

test.beforeAll(() => mkdirSync(evidenceDir, { recursive: true }));

// A match left open keeps drawing in software and starves the page that the next test loads.
test.afterEach(({ browser }) => Promise.all(browser.contexts().map((context) => context.close())));

/**
 * Boat takes half a second to draw the board, and two pages at once starve each other, so it is drawn
 * for captures only. Clicks find their hex without it.
 */
const drawBoard = (page: Page, visible: boolean) => page.evaluate(async (isVisible) => {
  window.__hex!.match.view.scene.visible = isVisible;
  for (let frame = 0; frame < 2; frame += 1) await new Promise(requestAnimationFrame);
}, visible);

const shoot = async (page: Page, name: string) => {
  await drawBoard(page, true);
  await page.screenshot({ path: `${evidenceDir}/${name}.png`, timeout: 120_000 });
  await drawBoard(page, false);
};
/** Outside a match there is no board to draw. */
const shootMenu = (page: Page, name: string) => page.screenshot({ path: `${evidenceDir}/${name}.png` });

const openLobby = async (page: Page) => {
  await page.locator("#modes [value=online]").check();
  await expect(page.locator("#create-match")).toBeVisible();
};

/** A player with a browser of their own, which is what makes them someone else to the server. */
const enter = async (browser: Browser, query: string, viewport: typeof DESKTOP, errors: string[], name = "") => {
  const context = await browser.newContext({ viewport });
  await context.addInitScript((own) => {
    // A page that is gone, about:blank, has no storage.
    if (location.origin === "null") return;
    localStorage.setItem("hex.tips-seen", "1");
    // Every screen the page shows, in order.
    window.__screens = [];
    new MutationObserver(() => window.__screens!.push(document.documentElement?.dataset.screen))
      .observe(document, { attributes: true, attributeFilter: ["data-screen"], subtree: true });
    // As if they had played online here before.
    if (own) localStorage.setItem("dune77.player-name", own);
  }, name);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  await page.goto(`./hex/?verify&${query}`);
  return page;
};

const inMatch = async (page: Page) => {
  await page.waitForFunction(() => window.__hex?.match && document.documentElement.dataset.screen === "match", undefined, { timeout: LOAD_MS });
  await page.evaluate(() => { window.__hex!.match.view.timeline.speed = 8; });
  await drawBoard(page, false);
};

const snapshot = (page: Page) => page.evaluate(() => window.__hex!.match.session.getSnapshot());

/** Waits until a page has received the match up to this action, and has shown it. */
const reaches = (page: Page, version: number) => page.waitForFunction((wanted) => {
  const { match } = window.__hex!;
  return match.session.getSnapshot().version >= wanted && match.isSettled;
}, version, { timeout: 30_000 });

const press = async (page: Page, hex: Hex) => {
  const { x, y } = await page.evaluate((target) => {
    const { view } = window.__hex!.match;
    return view.project(view.groundPoint(target));
  }, { q: hex.q, r: hex.r });
  await page.mouse.click(x, y);
};

/** Centres the camera on a hex at once: easing takes seconds on Boat's software renderer. */
const look = (page: Page, hex: Hex, distance: number) => page.evaluate(([target, zoom]) => {
  const { view } = window.__hex!.match;
  view.focus(target, zoom);
  view.camera.snap();
}, [{ q: hex.q, r: hex.r }, distance] as const);

const after = (state: GameState, action: GameAction) => {
  const result = hexSkirmish.apply(state, action);
  if (!result.ok) throw new Error(result.reason);
  return result.state;
};

/** Sends a whole turn at once: orders arrive in the order they were given. */
const playTurn = async (page: Page, state: GameState, choose: (state: GameState) => GameAction) => {
  const orders: GameAction[] = [];
  let next = state;
  while (next.winner === undefined && next.active === state.active) {
    orders.push(choose(next));
    next = after(next, orders.at(-1)!);
  }
  await page.evaluate(async (actions) => {
    const { session } = window.__hex!.match;
    for (const action of actions) {
      // The room allows 20 messages a second, and short turns follow each other without a pause.
      await new Promise((resolve) => setTimeout(resolve, 60));
      void session.dispatch(action).then((result) => { if (!result.ok) console.error(`Refused ${action.type}: ${result.reason}`); });
    }
  }, orders);
  return { state: next, count: orders.length };
};

test("two players meet through an invite link, take turns, drop out, return, finish, and play again", async ({ browser }) => {
  const errors: string[] = [];
  const ana = await enter(browser, "", DESKTOP, errors);
  // Her unfinished match on this device has to outlast this.
  await ana.evaluate((state) => localStorage.setItem("hex.match", JSON.stringify({
    version: 1, match: { mode: "hotseat", snapshot: { version: 9, state } },
  })), { ...hexSkirmish.create({ seed: 77 }), turn: 8 });
  await openLobby(ana);
  await shootMenu(ana, "entry-desktop");
  await ana.locator("#player-name").pressSequentially("Ana");
  await ana.click("#create-match");
  await expect(ana.locator("#room-status")).toHaveText("The match starts when they join.");
  await expect(ana.locator("#own-name")).toHaveText("Ana");
  await shootMenu(ana, "waiting-desktop");
  const code = (await ana.locator("#match-code").textContent())!;
  expect(new URL(ana.url()).searchParams.get("room")).toBe(code);

  // The link is all Bo needs: nothing to type, and nobody to tell that they are ready.
  const bo = await enter(browser, `room=${code}`, PHONE, errors, "Bo");
  await Promise.all([inMatch(ana), inMatch(bo)]);
  expect(new URL(bo.url()).searchParams.get("room")).toBe(code);
  // The lobby is for waiting, and Bo had nobody to wait for.
  expect(await bo.evaluate(() => window.__screens)).not.toContain("menu");
  expect(await snapshot(ana)).toEqual(await snapshot(bo));

  const anaMovesFirst = await ana.evaluate(() => window.__hex!.match.session.seats[0] === 0);
  const [first, second] = anaMovesFirst ? [ana, bo] : [bo, ana];
  const [firstSize, secondSize] = anaMovesFirst ? ["desktop", "phone"] : ["phone", "desktop"];
  // Each sees their own side in the same colour.
  const colorOf = (page: Page, owner: number) => page.evaluate((side) => {
    const { match } = window.__hex!;
    const piece = match.session.getSnapshot().state.pieces.find((other) => other.owner === side)!;
    const { x, y } = match.view.project(match.view.labelPoint(piece.id, match.view.groundPoint(piece))!);
    const distance = (label: Element) => { const at = new DOMMatrix(getComputedStyle(label).transform); return Math.hypot(at.e - x, at.f - y); };
    const [nearest] = [...document.querySelectorAll(".piece-label")].sort((a, b) => distance(a) - distance(b));
    return getComputedStyle(nearest!.querySelector(".count")!).backgroundColor;
  }, owner);
  expect(await colorOf(first, 0)).toBe(await colorOf(second, 1));
  expect(await colorOf(first, 1)).toBe(await colorOf(second, 0));
  expect(await colorOf(first, 0)).not.toBe(await colorOf(first, 1));
  const firstName = anaMovesFirst ? "Ana" : "Bo";
  await expect(first.locator("#turn b")).toHaveText("Your turn");
  await expect(first).toHaveTitle(`Your turn · ${GAME_TITLE} Hex`);
  await expect(second.locator("#turn b")).toHaveText(`${firstName}’s turn`);
  await expect(second).toHaveTitle(`${GAME_TITLE} Hex`);
  await expect(second.locator("#end-turn")).toBeHidden();
  await expect(second.locator("#waiting")).toHaveText(`Waiting for ${firstName}`);
  await shoot(first, `your-turn-${firstSize}`);
  await shoot(second, `opponents-turn-${secondSize}`);

  // While one moves, the other can look but not act.
  let { state } = await snapshot(first);
  const squadOf = (owner: number) => state.pieces.find((piece) => piece.owner === owner && piece.kind === "ghostrunner")!;
  /** Towards the camera, where no model stands in front of it. */
  const stepFrom = (owner: number) => [...moveOptions(state, squadOf(owner)).values()].map(({ hex }) => hex)
    .filter((hex) => hexDistance(hex, squadOf(owner)) === 1 && !state.pieces.some((piece) => sameHex(piece, hex)))
    .sort((a, b) => b.r - a.r)[0]!;
  await look(second, squadOf(1), 34);
  await press(second, squadOf(1));
  await expect(second.locator("#strip .who b")).toHaveText("Ghostrunner");
  await press(second, stepFrom(1));
  await second.keyboard.press("Space");

  const step = stepFrom(0);
  await look(first, squadOf(0), 34);
  await press(first, squadOf(0));
  await expect(first.locator("#strip .who b")).toHaveText("Ghostrunner");
  await press(first, step);
  await Promise.all([reaches(first, 1), reaches(second, 1)]);
  await first.click("#end-turn");
  await Promise.all([reaches(first, 2), reaches(second, 2)]);
  ({ state } = await snapshot(second));
  expect(await snapshot(first)).toEqual({ version: 2, state });
  expect(squadOf(0)).toMatchObject({ q: step.q, r: step.r });
  await expect(second.locator("#turn b")).toHaveText("Your turn");
  await expect(first.locator("#end-turn")).toBeHidden();

  // One side lets the other come, until there is someone to shoot at.
  let version = 2;
  const playOn = async (isDone: (state: GameState) => boolean) => {
    while (!isDone(state)) {
      const isFirst = state.active === 0;
      const turn = await playTurn(isFirst ? first : second, state, isFirst ? chooseAction : () => ({ type: "end-turn" }));
      version += turn.count;
      ({ state } = turn);
      await Promise.all([first, second].map(async (page) => {
        await page.waitForFunction((wanted) => window.__hex!.match.session.getSnapshot().version >= wanted, version, { timeout: 60_000 });
        await page.evaluate(() => window.__hex!.match.skip());
        await reaches(page, version);
      }));
    }
  };
  const shot = () => state.pieces.filter(({ owner }) => owner === 0)
    .flatMap((attacker) => attackOptions(state, attacker).map((target) => ({ attacker, target })))[0];
  await playOn(() => state.winner !== undefined || (state.active === 0 && shot() !== undefined));
  const { attacker, target } = shot()!;
  await look(first, target, 34);
  await press(first, attacker);
  await press(first, target);
  version += 1;
  await Promise.all([reaches(first, version), reaches(second, version)]);
  const expected = after(state, { type: "attack", piece: attacker.id, target: target.id });
  ({ state } = await snapshot(second));
  expect(state).toEqual(JSON.parse(JSON.stringify(expected)));
  expect((await snapshot(first)).state).toEqual(state);

  // Bo's page is gone, and comes back to the same match.
  await bo.goto("about:blank");
  await expect(ana.locator("#notice")).toBeVisible({ timeout: 30_000 });
  await expect(ana.locator("#notice-title")).toHaveText("Bo disconnected");
  await expect(ana.locator("#notice-countdown")).toHaveText(/^(10|9):\d\d$/);
  await shoot(ana, "opponent-away-desktop");
  await bo.goto(`./hex/?verify&room=${code}`);
  await inMatch(bo);
  await expect(ana.locator("#notice")).toBeHidden();
  expect(await snapshot(bo)).toEqual({ version, state });

  await playOn(() => state.winner !== undefined);
  await expect(first.locator("#outcome h2")).toHaveText("Victory");
  await expect(second.locator("#outcome h2")).toHaveText("Defeat");
  await expect(second.locator("#outcome p > span")).toContainText("Your Command Center fell");
  await ana.click("#rematch");
  await expect(ana.locator("#rematch")).toHaveText("Waiting for Bo");
  await expect(bo.locator("#rematch-status")).toHaveText("Ana wants a rematch");
  await shoot(ana, "outcome-desktop");
  await shoot(bo, "outcome-phone");
  // Ana's page forgets what it asked for, and the match still finds it.
  await ana.goto(`./hex/?verify&room=${code}`);
  await inMatch(ana);
  await expect(ana.locator("#outcome h2")).toBeVisible();
  if (await ana.locator("#rematch").isEnabled()) await ana.click("#rematch");
  // Ana's menu, left open over the result, does not follow her into the rematch.
  await ana.keyboard.press("Escape");
  await expect(ana.locator("#match-menu")).toBeVisible();
  await bo.click("#rematch");
  for (const page of [ana, bo]) {
    await page.waitForFunction(() => window.__hex!.match?.session.getSnapshot().version === 0, undefined, { timeout: LOAD_MS });
    await inMatch(page);
    await expect(page.locator("#outcome")).toBeHidden();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  }

  const askToLeave = async () => {
    await ana.click("#open-menu");
    await ana.click("[data-item=leave]");
  };
  await askToLeave();
  await expect(ana.getByRole("dialog")).toContainText("Leaving gives Bo the win.");
  await shoot(ana, "leave-desktop");
  await ana.getByRole("button", { name: "Keep playing" }).click();
  await askToLeave();
  await ana.getByRole("dialog").getByRole("button", { name: "Leave match" }).click();
  await expect(bo.locator("#outcome h2")).toHaveText("Victory");
  await expect(bo.locator("#outcome p > span")).toHaveText("Ana gave up the match");
  await expect(bo.locator("#rematch-status")).toHaveText("Ana has left");
  await expect(bo.locator("#rematch")).toBeHidden();
  await shoot(bo, "opponent-left-phone");
  await expect(ana.locator("#create-match")).toBeVisible();
  await expect(ana.locator("#last-match")).toContainText("Two players, turn 8");
  expect(new URL(ana.url()).searchParams.has("room")).toBe(false);
  // The match is decided, so leaving it costs nothing and nobody asks.
  await bo.keyboard.press("Escape");
  await bo.click("[data-item=leave]");
  await expect(bo.locator("#create-match")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a wrong code says so, and a lost connection comes back by itself", async ({ browser }) => {
  const errors: string[] = [];
  const cy = await enter(browser, "room=ABC234", PHONE, errors, "Cy");
  await expect(cy.locator("#online-error")).toContainText("There is no match with this code");
  await expect(cy.locator("#code-input")).toHaveValue("ABC234");
  await shootMenu(cy, "wrong-code-phone");
  await cy.click("#create-match");
  await expect(cy.locator("#room-status")).toHaveText("The match starts when they join.");
  await shootMenu(cy, "waiting-phone");
  const code = await cy.locator("#match-code").textContent();

  let isDown = false;
  let wire: WebSocketRoute | undefined;
  const context = await browser.newContext({ viewport: PHONE });
  await context.addInitScript(() => localStorage.setItem("dune77.player-name", "Di"));
  await context.routeWebSocket(/\/api\/mp\/hex/, (route) => {
    if (isDown) return void route.close({ code: 1013 });
    wire = route;
    route.connectToServer();
  });
  const di = await context.newPage();
  await di.goto(`./hex/?verify&room=${code}`);
  await Promise.all([inMatch(cy), inMatch(di)]);
  isDown = true;
  await wire!.close({ code: 1013 });
  await expect(di.locator("#notice-title")).toHaveText("Connection lost");
  await expect(cy.locator("#notice-title")).toHaveText("Di disconnected");
  await expect(di.locator("#end-turn")).toBeHidden();
  await expect(di.locator("#waiting")).toHaveText("Reconnecting");
  await shoot(di, "connection-lost-phone");
  await shoot(cy, "opponent-away-phone");
  isDown = false;
  await expect(di.locator("#notice")).toBeHidden({ timeout: 30_000 });
  await expect(cy.locator("#notice")).toBeHidden();
  expect(errors).toEqual([]);
});
