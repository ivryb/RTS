import { expect, test, type Page } from "@playwright/test";
import type { Match } from "../../../apps/hex/src/match";

declare global {
  interface Window {
    __hex?: { match: Match };
  }
}

/** Opens a match on the whole board, past the tips. Boat takes half a second to draw it, so it is not drawn. */
const open = async (page: Page, mode: "ai" | "hotseat") => {
  await page.addInitScript(() => localStorage.setItem("hex.tips-seen", "1"));
  await page.goto(`./hex/?seed=77&mode=${mode}&verify`);
  await page.waitForFunction(() => window.__hex && document.documentElement.dataset.screen === "match", undefined, { timeout: 120_000 });
  await page.evaluate(() => {
    const { view } = window.__hex!.match;
    view.scene.visible = false;
    view.camera.frameBoard();
    view.camera.snap();
  });
};

const isSettled = (page: Page) => page.evaluate(() => window.__hex!.match.isSettled);
const settle = (page: Page) => page.waitForFunction(() => window.__hex!.match.isSettled);
const turn = (page: Page) => page.locator("#turn");
/** Longer than the pause a turn needs before it can be ended. */
const pause = (page: Page) => page.waitForTimeout(1100);

test("one press skips the rest of the enemy's turn, and no further ones end the player's", async ({ page }) => {
  await open(page, "ai");
  await page.click("#end-turn");
  await settle(page);
  await expect(turn(page)).toHaveText("Your turnTurn 2");
  await pause(page);

  // On turn 2 an enemy squad walks several hexes. Slowed down, the press lands in the middle of it.
  await page.evaluate(() => { window.__hex!.match.view.timeline.speed = 0.25; });
  await page.click("#end-turn");
  await expect(turn(page)).toContainText("Enemy turnMove");
  await expect(page.locator("#end-turn")).toBeHidden();
  const enemies = () => page.evaluate(() => {
    const { session, view } = window.__hex!.match;
    return session.getSnapshot().state.pieces.filter(({ owner }) => owner === 1)
      .map((piece) => view.labelPoint(piece.id, view.groundPoint(piece))?.x);
  });
  const before = await enemies();
  await expect.poll(enemies).not.toEqual(before);
  expect(await isSettled(page)).toBe(false);
  await page.click("#skip");
  expect(await isSettled(page)).toBe(true);
  await expect(turn(page)).toHaveText("Your turnTurn 3");
  // Everyone stands where the match has them.
  expect(await page.evaluate(() => {
    const { session, view } = window.__hex!.match;
    return session.getSnapshot().state.pieces.filter((piece) => {
      const at = view.groundPoint(piece);
      return Math.abs((view.labelPoint(piece.id, at.clone())?.x ?? Infinity) - at.x) > 0.01;
    });
  })).toEqual([]);

  for (let press = 0; press < 12; press += 1) {
    // Forced, or Playwright politely waits until the button takes presses again.
    await (press % 2 ? page.keyboard.press("Space") : page.click("#end-turn", { force: true }));
    await page.waitForTimeout(100);
  }
  await expect(turn(page)).toHaveText("Your turnTurn 3");
  await expect(page.locator("#end-turn")).toHaveAttribute("aria-disabled", "true");
  await pause(page);
  await expect(page.locator("#end-turn")).toHaveAttribute("aria-disabled", "false");
  await page.keyboard.press("Space");
  await settle(page);
  await expect(turn(page)).toHaveText("Your turnTurn 4");
});

test("the enemy's turn plays by itself after a double click", async ({ page }) => {
  await open(page, "ai");
  for (let round = 2; round <= 5; round += 1) {
    await page.dblclick("#end-turn");
    expect(await isSettled(page)).toBe(false);
    await settle(page);
    await expect(turn(page)).toHaveText(`Your turnTurn ${round}`);
    await pause(page);
  }
});

test("in hotseat a double click ends one player's turn, not both", async ({ page }) => {
  await open(page, "hotseat");
  await page.dblclick("#end-turn");
  await expect(turn(page)).toHaveText("Player 2’s turnTurn 1");
  await pause(page);
  await expect(turn(page)).toHaveText("Player 2’s turnTurn 1");
  // The device changes hands first, and the presses that ended the turn do not start the next one.
  const handover = page.locator("#handover");
  await expect(handover.getByRole("heading")).toHaveText("Player 2’s turn");
  await page.click("#start-turn");
  await expect(handover).toBeHidden();
  await page.click("#end-turn");
  await expect(turn(page)).toHaveText("Player 1’s turnTurn 2");
  await expect(handover.getByRole("heading")).toHaveText("Player 1’s turn");
  // Nobody gets past it by accident.
  await page.keyboard.press("Escape");
  await expect(handover).toBeVisible();
});
