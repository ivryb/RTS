// box 'bash prototypes/game-ux/capture.sh a'   then   box pull art/workbench/game-ux/a/
import { chromium } from "@playwright/test"; import { mkdirSync } from "node:fs"; import { chromiumArgs } from "../../tools/chromium.ts";
const [direction, port, only] = process.argv.slice(2), out = `art/workbench/game-ux/${direction}`; mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: chromiumArgs }); let failed = false;
await Promise.all([["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]].flatMap((kind) => [0, 1, 2].map((part) => [...kind, part])).map(async ([size, viewport, part]) => {
  const page = await browser.newPage({ viewport, deviceScaleFactor: size === "phone" ? 2 : 1, hasTouch: size === "phone" });
  page.on("pageerror", (e) => { failed = true; console.log("ERROR", size, e.message); });
  const url = `http://localhost:${port}/prototypes/game-ux/${direction}.html?clean`;
  await page.goto(url); await page.waitForSelector(".screen");
  const all = await page.evaluate(() => window.SCREENS);
  for (const id of all.filter((id) => !only || id.match(only)).filter((_, i) => i % 3 === part)) {
    await page.goto("about:blank"); await page.goto(`${url}#${id}`); await page.evaluate(() => document.fonts.ready); await page.waitForLoadState("networkidle"); await page.waitForTimeout(1500);
    const overflow = await page.evaluate(() => [...document.querySelectorAll("button, input, a, h1, h2, p, b")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && !e.closest(".overlay") && (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1 || r.top < -1); }).map((e) => (e.textContent || e.id).trim().slice(0, 30)));
    if (overflow.length) console.log("OFF SCREEN", size, id, overflow.join(" | "));
    await page.screenshot({ path: `${out}/${id.replace("/", "-")}-${size}.jpg`, quality: 90 });
  }
  console.log("done", size, part);
})); await browser.close(); if (failed) process.exit(1);
