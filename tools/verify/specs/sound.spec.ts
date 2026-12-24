import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { clickEntity, openGame, snapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/sound";

test("sound starts with the first click, and Settings and N turn it down or off for good", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  const problems: string[] = [];
  page.on("console", (message) => {
    if (/audio/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await page.addInitScript(() => {
    const counted = window as unknown as { __contexts: number; __starts: number };
    counted.__contexts = counted.__starts = 0;
    window.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        counted.__contexts += 1;
      }
    };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...when) {
      counted.__starts += 1;
      start.apply(this, when);
    };
  });
  const starts = () => page.evaluate(() => (window as unknown as { __starts: number }).__starts);
  await openGame(page);
  expect(await page.evaluate(() => (window as unknown as { __contexts: number }).__contexts)).toBe(0);

  // The first click opens the audio device; from then on a selection is heard.
  await page.mouse.click(300, 23);
  await page.waitForTimeout(500);
  const center = (await snapshot(page)).buildings.find(({ ownerId }) => ownerId === "local-player")!;
  await clickEntity(page, center.id);
  await expect.poll(starts).toBeGreaterThan(0);

  await page.click(".settings summary");
  const volume = page.getByRole("slider", { name: "Sound" });
  const mute = page.getByRole("button", { name: "Mute", exact: true });
  await volume.fill("30");
  await expect(page.locator("#sound-level")).toHaveText("30%");
  await page.screenshot({ path: `${evidenceDir}/settings-sound.png` });
  await mute.click();
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#sound-level")).toHaveText("Muted");
  await page.screenshot({ path: `${evidenceDir}/settings-muted.png` });

  const silent = await starts();
  await page.keyboard.press("Escape");
  await clickEntity(page, center.id);
  expect(await starts()).toBe(silent);

  await openGame(page);
  await page.click(".settings summary");
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(volume).toHaveValue("30");
  await page.keyboard.press("n");
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  expect(problems).toEqual([]);
});
