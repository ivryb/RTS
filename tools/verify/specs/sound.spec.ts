import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { EFFECT_FILES } from "../../../src/audio";
import { VOICE_FILES } from "../../../src/unitVoices";
import { clickEntity, clickWorld, openGame, openMatchPage, snapshot } from "../helpers";

const evidenceDir = "art/workbench/verify/sound";

test("sound starts with the first click, units answer, and Settings and N turn it down or off for good", async ({ page }) => {
  mkdirSync(evidenceDir, { recursive: true });
  const problems: string[] = [];
  page.on("console", (message) => {
    if (/audio/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await page.addInitScript(() => {
    const counted = window as unknown as { __contexts: number; __starts: number; __spoken: number; __decoded: number };
    counted.__contexts = counted.__starts = counted.__spoken = counted.__decoded = 0;
    window.AudioContext = class extends AudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        counted.__contexts += 1;
      }
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...when) {
      counted.__starts += 1;
      // The interface's ticks are far shorter than any reply.
      if (this.buffer!.duration > 0.4) counted.__spoken += 1;
      start.apply(this, when);
    };
    const decode = OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData = async function (data) {
      const buffer = await decode.call(this, data);
      counted.__decoded += 1;
      return buffer;
    };
  });
  const starts = () => page.evaluate(() => (window as unknown as { __starts: number }).__starts);
  const spoken = () => page.evaluate(() => (window as unknown as { __spoken: number }).__spoken);
  await openGame(page);
  expect(await page.evaluate(() => (window as unknown as { __contexts: number }).__contexts)).toBe(0);

  // Sounds load behind the match, which does not wait for them.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __decoded: number }).__decoded), { timeout: 20_000 })
    .toBe(EFFECT_FILES.length + VOICE_FILES.length);
  // The first click opens the audio device; from then on a selection is heard.
  await page.mouse.click(640, 40);
  await page.waitForTimeout(500);
  const center = (await snapshot(page)).buildings.find(({ ownerId }) => ownerId === "local-player")!;
  await clickEntity(page, center.id);
  await expect.poll(starts).toBeGreaterThan(0);

  // A unit answers its selection, and its order without waiting for that answer to end.
  const scout = (await snapshot(page)).units.find(({ ownerId, kind }) => ownerId === "local-player" && kind === "scout-drone")!;
  await clickEntity(page, scout.id);
  await expect.poll(spoken).toBe(1);
  await page.keyboard.press("m");
  await clickWorld(page, scout.x + 4, scout.z + 4);
  await expect.poll(spoken).toBe(2);

  await openMatchPage(page, "settings");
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
  await openMatchPage(page, "settings");
  await expect(mute).toHaveAttribute("aria-pressed", "true");
  await expect(volume).toHaveValue("30");
  await page.keyboard.press("n");
  await expect(mute).toHaveAttribute("aria-pressed", "false");
  expect(problems).toEqual([]);
});
