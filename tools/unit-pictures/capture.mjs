// Renders the pictures of units and buildings that the games' interfaces show, from the models themselves:
//   box 'bun run dev >/tmp/vite.log 2>&1 & sleep 5; bun tools/unit-pictures/capture.mjs [name…]'
//   box pull art/workbench/renders/unit-pictures/
// Copy the accepted ones to assets/ui/units/.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromiumArgs } from "../chromium.ts";

/** The way each one faces, and how far from above it is seen, in radians. */
const VIEWS = {
  behemoth: [0.75, 0.32],
  hornet: [0.75, 0.35],
  ghostrunner: [0.45, 0.12],
  "scout-drone": [0.7, 0.3],
  turret: [0.7, 0.35],
  "command-center": [0.7, 0.42],
  "solar-array": [0.6, 0.5],
};

const out = "art/workbench/renders/unit-pictures";
const wanted = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: chromiumArgs });
const page = await browser.newPage();
page.on("pageerror", (error) => { throw error; });
await page.goto(`${process.env.VERIFY_BASE_URL ?? "http://localhost:5173"}/tools/unit-pictures/index.html`);
await page.waitForFunction(() => window.takePicture);
for (const [name, [yaw, pitch]] of Object.entries(VIEWS)) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  const picture = await page.evaluate((view) => window.takePicture(...view), [name, yaw, pitch]);
  writeFileSync(`${out}/${name}.webp`, Buffer.from(picture.split(",")[1], "base64"));
  console.log(`rendered ${name}`);
}
await browser.close();
